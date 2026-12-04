import { createHash } from "node:crypto";
import { appendFile, lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { GitFile } from "../shared/contracts";
import { normPath } from "../shared/path";
import { run } from "./faro";
import { nativeCall } from "./native";

const EMPTY = {
  isRepo: false,
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [] as GitFile[],
  additions: 0,
  deletions: 0,
  commits: [] as { hash: string; subject: string; relative: string }[],
};

/** Git's empty tree: what a repo with no commit yet is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** How long a commit may take: it runs the repo's own hooks (lint, tests), which can be slow. */
export const COMMIT_TIMEOUT_MS = 10 * 60_000;

const TOP_MS = 60_000;
const tops = new Map<string, { at: number; top: string | null }>();

/**
 * The folder at or above `cwd` that holds `.git` (a folder, or a file in a linked worktree): what
 * `git rev-parse --show-toplevel` answers for an ordinary checkout, read from the file system alone and
 * kept a minute. For quick "is this a project?" questions on hot paths, such as opening an agent, where
 * three git processes cost ~180 ms on Windows. Anything that runs git afterwards still finds out for itself.
 */
export async function gitTopOf(cwd: string, now = Date.now()): Promise<string | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const key = normPath(cwd);
  const hit = tops.get(key);
  if (hit && now - hit.at < TOP_MS) return hit.top;
  let top: string | null = null;
  // The sidecar answers from the repository it already has open: a folder, or null for "not in a
  // repository" (1.24: that answer stands; no walk up the parents with a stat per level). The file
  // walk below is the answer only when the sidecar is off, missing or failed.
  const native = await nativeCall<{ top: string | null }>("top", cwd).catch(() => null);
  if (native && typeof native.top === "string" && native.top) top = native.top;
  else if (native && native.top === null) top = null;
  else if (await stat(cwd).then((s) => s.isDirectory(), () => false)) {
    for (let dir = resolve(cwd); ; ) {
      if (await stat(join(dir, ".git")).then(() => true, () => false)) {
        top = dir;
        break;
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  if (tops.size >= 500) tops.clear();
  tops.set(key, { at: now, top });
  return top;
}

/**
 * Git commands that only read. The same one asked again while it still runs (the Changes tab's cards
 * poll together, and most start with `rev-parse`) gets that run's answer instead of a process of its
 * own: it would have read the same repository at the same moment.
 */
const READS = new Set(["rev-parse", "status", "for-each-ref", "diff", "log", "ls-files", "show", "merge-base", "cat-file", "ls-tree", "symbolic-ref", "rev-list", "describe", "name-rev", "blame", "shortlog", "grep"]);
const reading = new Map<string, Promise<string>>();

export function git(cwd: string, args: string[], opts: { timeout?: number; signal?: AbortSignal } = {}): Promise<string> {
  const timeout = opts.timeout ?? 8000;
  // An aborted read must not be shared: its rejection would answer the next caller too.
  if (!READS.has(args[0] ?? "") || opts.signal) return runGit(cwd, args, timeout, opts.signal);
  const key = `${timeout}\0${cwd}\0${args.join("\0")}`;
  const running = reading.get(key);
  if (running) return running;
  const started = runGit(cwd, args, timeout).finally(() => {
    if (reading.get(key) === started) reading.delete(key);
  });
  reading.set(key, started);
  return started;
}

async function runGit(cwd: string, args: string[], timeout: number, signal?: AbortSignal): Promise<string> {
  // Paths as they are (no octal escapes for "diseño.ts"), and no pager or colour. A read such as
  // `status` doesn't rewrite your index (or take its lock while you run git yourself).
  const { stdout } = await run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 4 * 1024 * 1024,
    timeout,
    windowsHide: true,
    ...(signal ? { signal } : {}),
  });
  return stdout;
}

export type StatusEntry = { path: string; code: string };
export type StatusHead = { branch: string | null; upstream: string | null; ahead: number; behind: number };

/**
 * Parses `git status --porcelain=v1 --branch -z`. NUL-separated, so spaces, quotes and accents in
 * paths need no unescaping; a rename carries its old path as the next field, which is skipped.
 */
export function parseStatus(raw: string): { head: StatusHead; entries: StatusEntry[] } {
  const head: StatusHead = { branch: null, upstream: null, ahead: 0, behind: 0 };
  const entries: StatusEntry[] = [];
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    if (field.startsWith("## ")) {
      const line = field.slice(3);
      const match = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(line);
      head.branch = match?.[1] && !match[1].startsWith("HEAD (no branch)") ? match[1] : null;
      head.upstream = match?.[2] ?? null;
      const info = match?.[3] ?? "";
      head.ahead = Number(/ahead (\d+)/.exec(info)?.[1] ?? 0);
      head.behind = Number(/behind (\d+)/.exec(info)?.[1] ?? 0);
      continue;
    }
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    const path = field.slice(3);
    entries.push({ path, code: code.trim() || "M" });
    // Renames and copies: the original path follows as its own field.
    if (code[0] === "R" || code[0] === "C") i++;
  }
  return { head, entries };
}

/**
 * Parses `git diff --numstat -z`. A plain entry is "add\tdel\tpath"; a rename is "add\tdel\t"
 * followed by the old and the new path as separate fields, so `src/{old => new}/a.ts` is never
 * folded into a path.
 */
export function parseNumstat(raw: string): Map<string, { additions: number; deletions: number }> {
  const counts = new Map<string, { additions: number; deletions: number }>();
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    const parts = field.split("\t");
    if (parts.length < 3) continue;
    const [add, del] = parts;
    let path = parts.slice(2).join("\t");
    if (!path) {
      // Rename: old path, then new path.
      path = fields[i + 2] ?? "";
      i += 2;
    }
    if (!path) continue;
    // Binary files show "-": no line counts.
    counts.set(path, { additions: Number(add) || 0, deletions: Number(del) || 0 });
  }
  return counts;
}

/** Lines in a new, untracked text file, so it doesn't show as +0. Large or binary files count 0. */
async function lineCount(cwd: string, path: string): Promise<number> {
  try {
    const full = join(cwd, path);
    // lstat: an untracked symlink shouldn't make the line count (or the read) follow it.
    const info = await lstat(full);
    if (!info.isFile() || info.size > 512 * 1024) return 0;
    const data = await readFile(full);
    if (data.includes(0)) return 0;
    let n = 0;
    for (const byte of data) if (byte === 10) n++;
    return data.length && data[data.length - 1] !== 10 ? n + 1 : n;
  } catch {
    return 0;
  }
}

async function hasHead(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * 1.25: how many commits HEAD has, at most `max` (`git rev-list --max-count=<max> --count HEAD`). The
 * faro-native sidecar answers it without a git process (`rev_count`); when the sidecar is off, lacks
 * the op or answers oddly, the CLI does. 0 outside a repository, before the first commit, or on any error.
 */
export async function gitRevCount(cwd: string, max = 2, opts: { timeout?: number; run?: typeof git } = {}): Promise<number> {
  if (!cwd || !isAbsolute(cwd)) return 0;
  const limit = Math.max(0, Math.floor(Number.isFinite(max) ? max : 2));
  const native = await nativeCall<{ count?: unknown }>("rev_count", cwd, [`--max-count=${limit}`]).catch(() => null);
  if (native && typeof native.count === "number" && Number.isFinite(native.count) && native.count >= 0) return Math.min(limit, Math.floor(native.count));
  const run = opts.run ?? git;
  return run(cwd, ["rev-list", `--max-count=${limit}`, "--count", "HEAD"], { timeout: opts.timeout ?? 5_000 }).then(
    (out) => Number(out.trim()) || 0,
    () => 0,
  );
}

// ── 1.27: one key per repository, however many worktrees ──────────────────────────────────────

/** How long a folder's common git dir is remembered: it only changes if the folder is re-cloned. */
const COMMON_MS = 10 * 60_000;
const COMMON_MAX = 512;
const commons = new Map<string, { at: number; dir: Promise<string | null> }>();

async function readCommonDir(cwd: string, run: typeof git): Promise<string | null> {
  const native = await nativeCall<{ common_dir?: unknown }>("common_dir", cwd).catch(() => null);
  if (native && typeof native.common_dir === "string" && native.common_dir) return normPath(native.common_dir);
  try {
    const out = (await run(cwd, ["rev-parse", "--git-common-dir"], { timeout: 5_000 })).trim();
    if (!out) return null;
    const full = resolve(cwd, out);
    // The CLI prints `.git` from the main checkout and an absolute path from a linked worktree:
    // the real path makes both (and a symlinked or 8.3-named spelling) one key.
    return normPath(await realpath(full).catch(() => full));
  } catch {
    return null;
  }
}

/**
 * The repository's shared git folder (`git rev-parse --git-common-dir`, absolute and normalized):
 * the same for the main checkout and every linked worktree, so 50 subagents in 50 worktrees of one
 * repository resolve to ONE key and share one index. The faro-native `common_dir` op answers with no
 * git process; an older sidecar (unknown op), or none, falls back to the CLI. Remembered per folder
 * (bounded, 10 minutes; asks while one runs share it). Null outside a repository.
 */
export function gitCommonDir(cwd: string, opts: { run?: typeof git; now?: number } = {}): Promise<string | null> {
  if (!cwd || !isAbsolute(cwd)) return Promise.resolve(null);
  const key = normPath(cwd);
  const now = opts.now ?? Date.now();
  const hit = commons.get(key);
  if (hit && now - hit.at < COMMON_MS) return hit.dir;
  const entry = { at: now, dir: readCommonDir(cwd, opts.run ?? git) };
  commons.delete(key);
  commons.set(key, entry);
  while (commons.size > COMMON_MAX) commons.delete(commons.keys().next().value as string);
  // A failure isn't worth remembering: the next ask tries again.
  void entry.dir.then((dir) => {
    if (dir === null && commons.get(key) === entry) commons.delete(key);
  });
  return entry.dir;
}

/** Tests, and the idle pruner: forget every remembered common dir (or only those older than `maxAgeMs`). */
export function resetCommonDirs(maxAgeMs?: number, now = Date.now()): number {
  let n = 0;
  for (const [k, v] of [...commons]) {
    if (maxAgeMs === undefined || now - v.at >= maxAgeMs) {
      commons.delete(k);
      n++;
    }
  }
  return n;
}

/** The current commit, or null in a repo with none yet or outside a repo. */
export async function gitHead(cwd: string): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  const native = await nativeCall<{ head: string | null }>("head", cwd).catch(() => null);
  if (native && (native.head === null || typeof native.head === "string")) return native.head?.trim().slice(0, 12) || null;
  try {
    return (await git(cwd, ["rev-parse", "--short=12", "HEAD"])).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Paths with uncommitted changes, untracked included. Null when git failed or timed out: a caller
 * that reads "nothing changed" must not act on a read it doesn't have. Empty for a clean tree.
 */
export async function dirtyPathsOrNull(cwd: string): Promise<string[] | null> {
  if (!isAbsolute(cwd)) return null;
  const native = await nativeCall<{ entries: StatusEntry[] }>("status", cwd).catch(() => null);
  if (Array.isArray(native?.entries) && native.entries.every((entry) => typeof entry?.path === "string")) {
    return native.entries.map((entry) => entry.path);
  }
  try {
    return parseStatus(await git(cwd, ["status", "--porcelain=v1", "-z", "-unormal"])).entries.map((e) => e.path);
  } catch {
    return null;
  }
}

/**
 * The indexed files under `cwd`, relative to it (`git ls-files -z`): the sidecar first, the CLI
 * when it is off or failed. Null when neither could read them.
 */
export async function gitLsFiles(cwd: string): Promise<string[] | null> {
  if (!isAbsolute(cwd)) return null;
  const native = await nativeCall<{ files: string[] }>("ls_files", cwd).catch(() => null);
  if (Array.isArray(native?.files) && native.files.every((f) => typeof f === "string")) return native.files;
  try {
    return (await git(cwd, ["ls-files", "-z"], { timeout: 15_000 })).split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * SHA-256 of each file's content (paths relative to `cwd`), null for a missing or unreadable file:
 * the sidecar hashes them in parallel; without it, Node reads them one at a time.
 */
export async function fileHashes(cwd: string, paths: readonly string[]): Promise<Record<string, string | null>> {
  if (!isAbsolute(cwd) || !paths.length) return {};
  const native = await nativeCall<{ hashes: Record<string, string | null> }>("hash_files", cwd, [...paths]).catch(() => null);
  const hashes = native?.hashes;
  if (hashes && typeof hashes === "object" && paths.every((p) => hashes[p] === null || typeof hashes[p] === "string")) {
    return Object.fromEntries(paths.map((p) => [p, hashes[p] ?? null]));
  }
  const out: Record<string, string | null> = {};
  for (const p of paths) {
    try {
      out[p] = createHash("sha256").update(await readFile(resolve(cwd, p))).digest("hex");
    } catch {
      out[p] = null;
    }
  }
  return out;
}

export type GitStatusSummary = { branch: string | null; upstream: string | null; ahead: number; behind: number; dirty: number; head: string | null; hasHead: boolean };

/**
 * Branch, divergence, how many paths are dirty and the current commit, in one read: the sidecar's
 * `summary` first, `git status` and `git rev-parse` when it is off. Null outside a repository.
 */
export async function gitStatusSummary(cwd: string): Promise<GitStatusSummary | null> {
  if (!isAbsolute(cwd)) return null;
  const native = await nativeCall<Partial<GitStatusSummary>>("summary", cwd).catch(() => null);
  if (
    native &&
    (native.branch === null || typeof native.branch === "string") &&
    typeof native.ahead === "number" &&
    typeof native.behind === "number" &&
    typeof native.dirty === "number"
  ) {
    const head = typeof native.head === "string" ? native.head : null;
    return {
      branch: native.branch ?? null,
      upstream: typeof native.upstream === "string" ? native.upstream : null,
      ahead: native.ahead,
      behind: native.behind,
      dirty: native.dirty,
      head,
      hasHead: typeof native.hasHead === "boolean" ? native.hasHead : head !== null,
    };
  }
  try {
    const parsed = parseStatus(await git(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]));
    const head = (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
    return { ...parsed.head, dirty: parsed.entries.length, head, hasHead: head !== null };
  } catch {
    return null;
  }
}

/** Paths with uncommitted changes, untracked included. Empty outside a repo or when the read fails. */
export async function dirtyPaths(cwd: string): Promise<string[]> {
  return (await dirtyPathsOrNull(cwd)) ?? [];
}

const EXPAND_DIRS = 10;
const EXPAND_FILES = 200;

/**
 * An untracked folder's files, so a new `src/feature/` shows what's in it instead of one line.
 * At most 10 folders and 200 files, each listing capped at 3 s: a build or dataset folder with no
 * .gitignore stays one line rather than walking until the timeout.
 */
async function expandUntracked<E extends { path: string; code: string }>(cwd: string, entries: E[]): Promise<E[]> {
  const out: E[] = [];
  let budget = EXPAND_FILES;
  let dirs = 0;
  for (const e of entries) {
    if (e.code !== "??" || !e.path.endsWith("/") || dirs >= EXPAND_DIRS || budget <= 0) {
      out.push(e);
      continue;
    }
    dirs++;
    // Status paths are from the repo's top; so are these, wherever in it `cwd` is.
    const raw = await git(cwd, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", `:(top)${e.path}`], { timeout: 3000 }).catch(() => null);
    const paths = raw ? raw.split("\0").filter(Boolean) : [];
    if (paths.length === 0 || paths.length > budget) {
      out.push(e);
      continue;
    }
    budget -= paths.length;
    out.push(...paths.map((path) => ({ ...e, path })));
  }
  return out;
}

/** Branch, divergence, changed files with line counts, and the latest commits of `cwd`. */
export async function gitSummary(cwd: string) {
  if (!isAbsolute(cwd)) return EMPTY;
  try {
    if (!(await stat(cwd)).isDirectory()) return EMPTY;
  } catch {
    return EMPTY;
  }

  // One native read gives the repository check, the branch line and the entries; when it is off
  // or failed, the same git calls answer exactly as before.
  let head: StatusHead | null = null;
  let listed: StatusEntry[] | null = null;
  let has: boolean | null = null;
  const native = await nativeCall<{ head: StatusHead; entries: StatusEntry[]; hasHead?: boolean }>("status", cwd, ["--branch"]).catch(() => null);
  const nativeHead = native?.head;
  if (
    nativeHead &&
    typeof nativeHead === "object" &&
    (nativeHead.branch === null || typeof nativeHead.branch === "string") &&
    (nativeHead.upstream === null || typeof nativeHead.upstream === "string") &&
    typeof nativeHead.ahead === "number" &&
    typeof nativeHead.behind === "number" &&
    Array.isArray(native.entries) &&
    native.entries.every((entry) => typeof entry?.path === "string" && typeof entry.code === "string")
  ) {
    head = nativeHead;
    listed = native.entries.map(({ path, code }) => ({ path, code }));
    has = typeof native.hasHead === "boolean" ? native.hasHead : null;
  }
  if (!head || !listed) {
    try {
      await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    } catch {
      return EMPTY;
    }
    const raw = await git(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]).catch(() => "");
    const parsed = parseStatus(raw);
    head = parsed.head;
    listed = parsed.entries;
  }

  // A repo made by "New" has no commit yet: compare against the empty tree instead of HEAD.
  const base = (has ?? (await hasHead(cwd))) ? "HEAD" : EMPTY_TREE;
  // -unormal: an untracked folder is one line ("dist/"), not every file in it. With -uall a
  // missing .gitignore for a build or dataset folder made status walk it until the timeout.
  const [numstat, log] = await Promise.all([
    git(cwd, ["diff", base, "--numstat", "-z", "-M"]).catch(() => ""),
    base === "HEAD" ? git(cwd, ["log", "-6", "--pretty=format:%h%x1f%s%x1f%cr"]).catch(() => "") : Promise.resolve(""),
  ]);

  const entries = await expandUntracked(cwd, listed);
  const counts = parseNumstat(numstat);
  const untracked = entries.filter((e) => e.code === "??" && !counts.has(e.path)).slice(0, 40);
  await Promise.all(untracked.map(async (e) => counts.set(e.path, { additions: await lineCount(cwd, e.path), deletions: 0 })));

  const files: GitFile[] = entries.map(({ path, code }) => ({
    path,
    status: code === "??" ? "A" : code[0] ?? "M",
    additions: counts.get(path)?.additions ?? 0,
    deletions: counts.get(path)?.deletions ?? 0,
  }));
  files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));

  const commits = log
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = "", subject = "", relative = ""] = line.split("\x1f");
      return { hash, subject, relative };
    });
  // The totals describe the files that are actually returned, not rows the panel never sees.
  const shown = files.slice(0, 500);

  return {
    isRepo: true,
    branch: head.branch,
    upstream: head.upstream,
    ahead: head.ahead,
    behind: head.behind,
    files: shown,
    additions: shown.reduce((sum, f) => sum + f.additions, 0),
    deletions: shown.reduce((sum, f) => sum + f.deletions, 0),
    commits,
  };
}

type Summary = Awaited<ReturnType<typeof gitSummary>>;
const SHARED_MS = 2000;
/** 1.25: at most this many folders in the 2 s summary cache (a 24/7 daemon sees many). */
const SHARED_MAX = 32;
const shared = new Map<string, { value: Promise<Summary>; doneAt: number | null }>();

/**
 * gitSummary for the panels. Several screens and devices poll the same folder: asks while a read
 * runs share it, and a finished read serves for 2 s. Anything that acts on the answer (archiving,
 * committing) calls gitSummary itself, fresh.
 */
export function sharedGitSummary(cwd: string): Promise<Summary> {
  const key = normPath(cwd);
  const hit = shared.get(key);
  if (hit && (hit.doneAt === null || Date.now() - hit.doneAt < SHARED_MS)) return hit.value;
  const entry: { value: Promise<Summary>; doneAt: number | null } = { value: gitSummary(cwd), doneAt: null };
  shared.set(key, entry);
  while (shared.size > SHARED_MAX) shared.delete(shared.keys().next().value as string);
  entry.value.then(
    () => {
      entry.doneAt = Date.now();
    },
    () => {
      if (shared.get(key) === entry) shared.delete(key);
    },
  );
  return entry.value;
}

// ── 1.25: hot tree caches ──────────────────────────────────────────────────────────────────────

/** How long a hot entry answers without asking git again. Turn ends and allowed edits drop it sooner. */
export const HOT_MS = 2000;
/** Folders kept per hot cache. */
export const HOT_MAX = 32;

let hotOn = false;
const hotTrees = new Set<HotTree<unknown>>();

/**
 * Turns the hot layers of affected, twice and cochange on (the live daemon) or off (the default, and
 * what the unit tests of those modules expect: every read re-checks the tree). `sharedGitSummary`'s
 * 2 s cache is always on, as before.
 */
export function setHotCaches(on: boolean): void {
  hotOn = on;
  if (!on) for (const tree of hotTrees) tree.clear();
}

export function hotCachesOn(): boolean {
  return hotOn;
}

/** Whether `a` and `b` are the same folder or one holds the other (both normalized). */
function related(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * A small LRU keyed by folder: an answer that was checked against the tree in the last `ttlMs`
 * is served without asking git again. Bounded (`max` folders), dropped by `invalidateGitCache`.
 */
export class HotTree<V> {
  private readonly map = new Map<string, { at: number; value: V }>();
  readonly max: number;
  readonly ttlMs: number;
  private readonly now: () => number;

  constructor(max = HOT_MAX, ttlMs = HOT_MS, now: () => number = Date.now) {
    this.max = Math.max(1, Math.floor(max));
    this.ttlMs = ttlMs;
    this.now = now;
    hotTrees.add(this as HotTree<unknown>);
  }

  get(cwd: string): V | undefined {
    if (!hotOn) return undefined;
    const key = normPath(cwd);
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at >= this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(cwd: string, value: V): void {
    if (!hotOn) return;
    const key = normPath(cwd);
    this.map.delete(key);
    this.map.set(key, { at: this.now(), value });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }

  /** Drops the folder, any folder inside it and any folder holding it; every folder without one. */
  invalidate(cwd?: string | null): void {
    if (!cwd) {
      this.map.clear();
      return;
    }
    const key = normPath(cwd);
    for (const k of [...this.map.keys()]) if (related(k, key)) this.map.delete(k);
  }

  clear(): void {
    this.map.clear();
  }

  /** 1.27: drops only the entries past their TTL (what an idle pruner may take); returns how many went. */
  pruneStale(now = this.now()): number {
    let n = 0;
    for (const [k, v] of [...this.map]) {
      if (now - v.at >= this.ttlMs) {
        this.map.delete(k);
        n++;
      }
    }
    return n;
  }

  get size(): number {
    return this.map.size;
  }
}

/**
 * The tree under `cwd` may have changed (a turn ended, an edit was allowed): the 2 s summary and
 * every hot layer forget that folder, so the next read asks git. Without `cwd`, every folder.
 */
export function invalidateGitCache(cwd?: string | null): void {
  if (!cwd) shared.clear();
  else {
    const key = normPath(cwd);
    for (const k of [...shared.keys()]) if (related(k, key)) shared.delete(k);
  }
  for (const tree of hotTrees) tree.invalidate(cwd);
}

/**
 * 1.27: the idle pruner's git share: only what has already gone stale (finished summaries older than
 * their 2 s, hot entries past their TTL, repository tops and common dirs past their lifetime). Nothing
 * live or in flight is dropped. Returns how many entries went.
 */
export function pruneGitCache(now = Date.now()): number {
  let n = 0;
  for (const [k, v] of [...shared]) {
    if (v.doneAt !== null && now - v.doneAt >= SHARED_MS) {
      shared.delete(k);
      n++;
    }
  }
  for (const tree of hotTrees) n += tree.pruneStale(now);
  for (const [k, v] of [...tops]) {
    if (now - v.at >= TOP_MS) {
      tops.delete(k);
      n++;
    }
  }
  return n + resetCommonDirs(COMMON_MS, now);
}

/** Faro's own scratch, at any depth: screenshots, Restart fresh notes, a captain's ledger. */
export const SCRATCH_PATTERNS = [".faro/shots/", ".faro/progress.md", ".faro/progress-*.md", ".faro/ledger.md"];
const excluded = new Set<string>();
const EXCLUDED_MAX = 500;
const EXCLUDE_MAX_BYTES = 1024 * 1024;

/**
 * Keeps Faro's scratch out of `git status` and `git add -A` for this clone only, through
 * `.git/info/exclude` (never a .gitignore you'd have to commit). Adds only the lines it lacks,
 * once per folder per daemon run. A failed read is retried later; a filter that isn't a regular
 * file is left alone, so a symlink in the repository can't redirect the append outside it.
 */
export async function excludeScratch(cwd: string): Promise<void> {
  if (!isAbsolute(cwd)) return;
  const key = normPath(cwd);
  if (excluded.has(key)) return;
  if (excluded.size >= EXCLUDED_MAX) excluded.delete(excluded.values().next().value as string);
  excluded.add(key);
  try {
    // --git-path follows worktrees to the shared info/exclude.
    const rel = (await git(cwd, ["rev-parse", "--git-path", "info/exclude"])).trim();
    if (!rel) {
      excluded.delete(key);
      return;
    }
    const file = isAbsolute(rel) ? rel : join(cwd, rel);
    const info = await lstat(file).catch(() => null);
    // Never append through a symlink, and leave a surprising file alone. Missing is fine: it will be created.
    if (info && (!info.isFile() || info.size > EXCLUDE_MAX_BYTES)) return;
    const current = await readFile(file, "utf8").catch(() => "");
    const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
    const missing = SCRATCH_PATTERNS.filter((p) => !have.has(p));
    if (missing.length === 0) return;
    await mkdir(dirname(file), { recursive: true });
    const lead = current && !current.endsWith("\n") ? "\n" : "";
    await appendFile(file, `${lead}# Faro scratch (local only)\n${missing.join("\n")}\n`);
  } catch {
    // Not a repo, or read-only: retry on the next call instead of forgetting it for this run.
    excluded.delete(key);
  }
}
