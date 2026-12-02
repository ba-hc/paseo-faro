import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { GitFile } from "../shared/contracts";
import { run } from "./faro";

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
  const hit = tops.get(cwd);
  if (hit && now - hit.at < TOP_MS) return hit.top;
  let top: string | null = null;
  if (await stat(cwd).then((s) => s.isDirectory(), () => false)) {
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
  tops.set(cwd, { at: now, top });
  return top;
}

/**
 * Git commands that only read. The same one asked again while it still runs (the Changes tab's cards
 * poll together, and most start with `rev-parse`) gets that run's answer instead of a process of its
 * own: it would have read the same repository at the same moment.
 */
const READS = new Set(["rev-parse", "status", "for-each-ref", "diff", "log", "ls-files", "show", "merge-base", "cat-file", "ls-tree", "symbolic-ref", "rev-list", "describe", "name-rev", "blame", "shortlog", "grep"]);
const reading = new Map<string, Promise<string>>();

export function git(cwd: string, args: string[], opts: { timeout?: number } = {}): Promise<string> {
  const timeout = opts.timeout ?? 8000;
  if (!READS.has(args[0] ?? "")) return runGit(cwd, args, timeout);
  const key = `${timeout}\0${cwd}\0${args.join("\0")}`;
  const running = reading.get(key);
  if (running) return running;
  const started = runGit(cwd, args, timeout).finally(() => {
    if (reading.get(key) === started) reading.delete(key);
  });
  reading.set(key, started);
  return started;
}

async function runGit(cwd: string, args: string[], timeout: number): Promise<string> {
  // Paths as they are (no octal escapes for "diseño.ts"), and no pager or colour. A read such as
  // `status` doesn't rewrite your index (or take its lock while you run git yourself).
  const { stdout } = await run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 4 * 1024 * 1024,
    timeout,
    windowsHide: true,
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
    const info = await stat(full);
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

/** The current commit, or null in a repo with none yet or outside a repo. */
export async function gitHead(cwd: string): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    return (await git(cwd, ["rev-parse", "--short=12", "HEAD"])).trim() || null;
  } catch {
    return null;
  }
}

/** Paths with uncommitted changes, untracked included. Empty outside a repo. */
export async function dirtyPaths(cwd: string): Promise<string[]> {
  if (!isAbsolute(cwd)) return [];
  try {
    return parseStatus(await git(cwd, ["status", "--porcelain=v1", "-z", "-unormal"])).entries.map((e) => e.path);
  } catch {
    return [];
  }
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
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return EMPTY;
  }

  // A repo made by "New" has no commit yet: compare against the empty tree instead of HEAD.
  const base = (await hasHead(cwd)) ? "HEAD" : EMPTY_TREE;
  // -unormal: an untracked folder is one line ("dist/"), not every file in it. With -uall a
  // missing .gitignore for a build or dataset folder made status walk it until the timeout.
  const [status, numstat, log] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]).catch(() => ""),
    git(cwd, ["diff", base, "--numstat", "-z", "-M"]).catch(() => ""),
    base === "HEAD" ? git(cwd, ["log", "-6", "--pretty=format:%h%x1f%s%x1f%cr"]).catch(() => "") : Promise.resolve(""),
  ]);

  const { head, entries: listed } = parseStatus(status);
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

  return {
    isRepo: true,
    branch: head.branch,
    upstream: head.upstream,
    ahead: head.ahead,
    behind: head.behind,
    files: files.slice(0, 500),
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    commits,
  };
}

type Summary = Awaited<ReturnType<typeof gitSummary>>;
const SHARED_MS = 2000;
const shared = new Map<string, { value: Promise<Summary>; doneAt: number | null }>();

/**
 * gitSummary for the panels. Several screens and devices poll the same folder: asks while a read
 * runs share it, and a finished read serves for 2 s. Anything that acts on the answer (archiving,
 * committing) calls gitSummary itself, fresh.
 */
export function sharedGitSummary(cwd: string): Promise<Summary> {
  const hit = shared.get(cwd);
  if (hit && (hit.doneAt === null || Date.now() - hit.doneAt < SHARED_MS)) return hit.value;
  const entry: { value: Promise<Summary>; doneAt: number | null } = { value: gitSummary(cwd), doneAt: null };
  shared.set(cwd, entry);
  if (shared.size > 100) shared.delete(shared.keys().next().value as string);
  entry.value.then(
    () => {
      entry.doneAt = Date.now();
    },
    () => {
      if (shared.get(cwd) === entry) shared.delete(cwd);
    },
  );
  return entry.value;
}

/** Faro's own scratch, at any depth: screenshots, Restart fresh notes, a captain's ledger. */
export const SCRATCH_PATTERNS = [".faro/shots/", ".faro/progress.md", ".faro/progress-*.md", ".faro/ledger.md"];
const excluded = new Set<string>();

/**
 * Keeps Faro's scratch out of `git status` and `git add -A` for this clone only, through
 * `.git/info/exclude` (never a .gitignore you'd have to commit). Adds only the lines it lacks,
 * once per folder per daemon run.
 */
export async function excludeScratch(cwd: string): Promise<void> {
  if (!isAbsolute(cwd) || excluded.has(cwd)) return;
  excluded.add(cwd);
  try {
    // --git-path follows worktrees to the shared info/exclude.
    const rel = (await git(cwd, ["rev-parse", "--git-path", "info/exclude"])).trim();
    if (!rel) return;
    const file = isAbsolute(rel) ? rel : join(cwd, rel);
    const current = await readFile(file, "utf8").catch(() => "");
    const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
    const missing = SCRATCH_PATTERNS.filter((p) => !have.has(p));
    if (missing.length === 0) return;
    await mkdir(dirname(file), { recursive: true });
    const lead = current && !current.endsWith("\n") ? "\n" : "";
    await appendFile(file, `${lead}# Faro scratch (local only)\n${missing.join("\n")}\n`);
  } catch {
    // Not a repo, or read-only: nothing to keep out.
  }
}
