/**
 * Breaking for clients (Faro 1.17 C), read with git and nothing else: no model, no network. The contract files the
 * branch changed (OpenAPI or Swagger, GraphQL schemas, protobuf) are found in the diff since the branch forked and in
 * what isn't committed yet; each is read as it was at the base (`git show`) and as it is now, and
 * `shared/breaking.ts` says which differences break a client built for the old one. A file that moved is followed.
 *
 * The answer is kept per commit and per state of the changed contract files (the commit, the branches the base is taken
 * from, and the size and time of each file git lists that could be a contract), so a Changes tab that polls doesn't
 * read again until something changes. At most 50 files, 2 MB each, 10 seconds in all; what wasn't reached is said.
 */
import { createHash } from "node:crypto";
import { lstat, open, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { git, parseStatus } from "./git";
import { normPath } from "../shared/path";
import {
  BUDGET_MS,
  MAX_BYTES,
  MAX_FILES,
  assemble,
  compareGraphql,
  compareOpenApi,
  compareProto,
  contractKind,
  emptyView,
  isSpecName,
  redactView,
  sniffOpenApi,
  summaryLine,
  type BreakingView,
  type FileResult,
  type Format,
  type Skipped,
} from "../shared/breaking";

/** NUL, written as an escape so this file stays text. */
const NUL = "\u0000";
const CACHE_MAX = 20;
const READ_TIMEOUT_MS = 6_000;
/**
 * The GraphQL and protobuf readers are synchronous, so a pathological schema can't be interrupted
 * once it starts. Give each parse pass a 5 s budget and a cap on the text it may see; a file that
 * would go over is reported as skipped instead of stalling the daemon.
 */
const PARSE_BUDGET_MS = 5_000;
const PARSE_MAX_CHARS = 512 * 1024;
const PARSE_TOTAL_CHARS = 2 * 1024 * 1024;

type Changed = { path: string; was: string | null; status: "A" | "M" | "D" | "R" };
type Candidate = Changed & { format: Format; sniff: boolean };
type Texts = { path: string; was: string | null; before: string | null; after: string | null };

const cache = new Map<string, Promise<BreakingView>>();
const running = new Map<string, Promise<BreakingView>>();
/** The last view read for each folder, for the places that must not wait for git. */
const lastRead = new Map<string, { view: BreakingView; state: string }>();

const slash = (p: string): string => p.replace(/\\/g, "/");

/** The repository a folder is in: its top, and the folder's path under it (empty at the top). Null outside a repository. */
async function repoTop(cwd: string, run: typeof git): Promise<{ top: string; prefix: string } | null> {
  try {
    const [top = "", prefix = ""] = (await run(cwd, ["rev-parse", "--show-toplevel", "--show-prefix"])).split(/\r?\n/);
    return top.trim() ? { top: resolve(top.trim()), prefix: prefix.trim().replace(/\/+$/, "") } : null;
  } catch {
    return null;
  }
}

/**
 * Where the branch forked from the default branch, found the way the hard checks find it (`baseRef` in
 * `server/hardchecks.ts`): the first of origin/HEAD, origin/main, origin/master, main, master that shares history with
 * HEAD. Null when there is none. Kept here so reading a contract doesn't load the hold machinery.
 */
async function baseRef(cwd: string, run: typeof git): Promise<string | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    try {
      const sha = (await run(cwd, ["merge-base", "HEAD", ref])).trim();
      if (/^[0-9a-f]{40}$/i.test(sha)) return sha;
    } catch {
      // This one isn't there; try the next.
    }
  }
  return null;
}

/** Runs `job` over `items`, at most `n` at once. */
async function pool<T>(items: readonly T[], n: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await job(items[next++]!);
    }),
  );
}

/** `git diff --name-status -z`: `M\0path\0`, `R100\0old\0new\0`. */
export function parseNameStatus(raw: string): Changed[] {
  const out: Changed[] = [];
  const fields = raw.split(NUL);
  for (let i = 0; i < fields.length; i++) {
    const code = fields[i]!;
    if (!code) continue;
    const kind = code[0]!;
    if (kind === "R" || kind === "C") {
      const from = fields[i + 1] ?? "";
      const to = fields[i + 2] ?? "";
      i += 2;
      if (!to) continue;
      // A copy leaves the old file where it is: the new one is an addition.
      out.push(kind === "R" ? { path: slash(to), was: slash(from), status: "R" } : { path: slash(to), was: null, status: "A" });
      continue;
    }
    const path = fields[++i] ?? "";
    if (!path) continue;
    if (kind === "A" || kind === "M" || kind === "D") out.push({ path: slash(path), was: null, status: kind });
    else if (kind === "T") out.push({ path: slash(path), was: null, status: "M" });
  }
  return out;
}

/** The files this branch changed, relative to the folder: since it forked, plus what isn't committed, plus new files git doesn't track yet. */
async function changedFiles(cwd: string, target: string | null, run: typeof git): Promise<Changed[]> {
  const found = new Map<string, Changed>();
  if (target) {
    const raw = await run(cwd, ["diff", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--name-status", "-z", "-M", "--relative", target, "--"], { timeout: 20_000 }).catch(() => "");
    for (const c of parseNameStatus(raw)) found.set(c.path, c);
  }
  const fresh = await run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: 10_000 }).catch(() => "");
  for (const path of fresh.split(NUL).filter(Boolean)) if (!found.has(slash(path))) found.set(slash(path), { path: slash(path), was: null, status: "A" });
  return [...found.values()];
}

/**
 * A fingerprint of the folder's state as far as contracts go: the commit, the branches the base is taken from, and the
 * size and time of every changed or new file whose name could be a contract. Null when git can't say.
 */
async function fingerprint(cwd: string, run: typeof git): Promise<string | null> {
  const [at, head, refs, status] = await Promise.all([
    repoTop(cwd, run),
    run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => ""),
    run(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]).catch(() => ""),
    run(cwd, ["status", "--porcelain=v1", "-z", "-uall"], { timeout: 10_000 }).catch(() => null),
  ]);
  if (!at || status === null) return null;
  const hash = createHash("sha1").update(`${head}${NUL}${refs}${NUL}`);
  const entries = parseStatus(status).entries.filter((e) => contractKind(e.path));
  const shown = entries.slice(0, 200);
  // One stat per contract file at once: this is what a Changes tab polls, so the wait is the slowest stat, not their sum.
  const infos = await Promise.all(shown.map((e) => stat(join(at.top, e.path)).catch(() => null)));
  shown.forEach((e, i) => {
    const info = infos[i];
    hash.update(`${e.code}${NUL}${e.path}${NUL}${info ? `${info.size}:${info.mtimeMs}` : "gone"}\n`);
  });
  return hash.digest("hex");
}

type Read = { ok: true; texts: Texts; format: Format } | { ok: false; skipped: Skipped } | { ok: false; skipped: null };

/** The first 2 KB of a file: enough to tell whether it is a spec without reading all of it. */
async function head(full: string): Promise<string> {
  const handle = await open(full, "r");
  try {
    const buf = Buffer.alloc(2048);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

const tooBig = (path: string): Skipped => ({ path, why: { kind: "skipped-big", d: { file: path, mb: MAX_BYTES / (1024 * 1024) } } });

/**
 * One file as it was at the base and as it is now, or why it wasn't read. A file that is only under `api/` or `spec/`
 * and doesn't look like a spec is dropped without a word, however big it is; one that is named like a spec, or is a
 * GraphQL or protobuf file, and is too big is said to be.
 */
async function readTexts(cwd: string, prefix: string, target: string | null, c: Candidate, run: typeof git): Promise<Read> {
  const old = c.was ?? c.path;
  const named = !c.sniff || isSpecName(c.path) || (c.was !== null && isSpecName(c.was));
  let before: string | null = null;
  let after: string | null = null;
  try {
    if (c.status !== "D") {
      const full = join(cwd, c.path);
      // lstat: a symlink is a path in the repository, not permission to read what it points at.
      const info = await lstat(full);
      if (!info.isFile()) return { ok: false, skipped: null };
      if (c.sniff && !sniffOpenApi(await head(full))) return { ok: false, skipped: null };
      if (info.size > MAX_BYTES) return { ok: false, skipped: tooBig(c.path) };
      after = await readFile(full, "utf8");
    }
    if (c.status !== "A") {
      if (!target) return { ok: false, skipped: null };
      const rev = `${target}:${prefix ? `${prefix}/` : ""}${old}`;
      const size = Number((await run(cwd, ["cat-file", "-s", rev], { timeout: READ_TIMEOUT_MS })).trim());
      if (size > MAX_BYTES) return { ok: false, skipped: c.status === "D" && !named ? null : tooBig(c.path) };
      before = await run(cwd, ["show", rev], { timeout: READ_TIMEOUT_MS });
    }
  } catch {
    // A path git doesn't know at the base, or a file that went away since git listed it.
    return { ok: false, skipped: { path: c.path, why: { kind: "skipped-unreadable", d: { file: c.path } } } };
  }
  if ((before ?? "").includes(NUL) || (after ?? "").includes(NUL)) return { ok: false, skipped: null };
  // A deleted file is looked at for the first time here; one that is still there was looked at already.
  if (c.sniff && after === null && !sniffOpenApi(before ?? "")) return { ok: false, skipped: null };
  return { ok: true, format: c.format, texts: { path: c.path, was: c.was, before, after } };
}

async function compute(cwd: string, run: typeof git, now: number): Promise<BreakingView> {
  const at = new Date(now).toISOString();
  const top = await repoTop(cwd, run);
  if (!top) return emptyView(at);
  const started = Date.now();
  const base = await baseRef(cwd, run);
  // Without a default branch to fork from, the branch is compared with its own last commit.
  const target = base ?? ((await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim() || null);
  const changes = await changedFiles(cwd, target, run);
  const candidates: Candidate[] = [];
  for (const c of changes) {
    // A file is judged by its name; one that moved, by the name it has now or the one it had.
    const k = contractKind(c.path) ?? (c.was ? contractKind(c.was) : null);
    if (k) candidates.push({ ...c, format: k.format, sniff: k.sniff });
  }
  candidates.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const skipped: Skipped[] = [];
  const queue = candidates.slice(0, MAX_FILES);
  for (const extra of candidates.slice(MAX_FILES, MAX_FILES + 20)) skipped.push({ path: extra.path, why: { kind: "skipped-limit", d: { n: MAX_FILES, file: extra.path } } });

  const read: Array<Extract<Read, { ok: true }>> = [];
  await pool(queue, 4, async (c) => {
    if (Date.now() - started > BUDGET_MS) {
      skipped.push({ path: c.path, why: { kind: "skipped-time", d: { file: c.path } } });
      return;
    }
    const r = await readTexts(cwd, top.prefix, target, c, run);
    if (r.ok) read.push(r);
    else if (r.skipped) skipped.push(r.skipped);
  });
  read.sort((a, b) => (a.texts.path < b.texts.path ? -1 : 1));

  const results: FileResult[] = [];
  for (const r of read) {
    if (r.format !== "openapi") continue;
    const done = compareOpenApi(r.texts.path, r.texts.was, r.texts.before, r.texts.after, started + BUDGET_MS);
    // A spec that took too long is said to have, not left out.
    if (done.status === "skipped" && done.why?.kind === "skipped-time") skipped.push({ path: done.path, why: done.why });
    else results.push(done);
  }
  // A schema pass gets its own 5 s and text budget: the synchronous parsers can't be timed out,
  // so what they are given is bounded before they start.
  const parseable = (format: "graphql" | "proto"): Texts[] => {
    const passStart = Date.now();
    let chars = 0;
    const out: Texts[] = [];
    for (const r of read) {
      if (r.format !== format) continue;
      const size = (r.texts.before?.length ?? 0) + (r.texts.after?.length ?? 0);
      if (Date.now() - passStart > PARSE_BUDGET_MS || size > PARSE_MAX_CHARS || chars + size > PARSE_TOTAL_CHARS) {
        skipped.push({ path: r.texts.path, why: { kind: "skipped-time", d: { file: r.texts.path } } });
        continue;
      }
      chars += size;
      out.push(r.texts);
    }
    return out;
  };
  const graphql = parseable("graphql");
  if (graphql.length) results.push(...compareGraphql(graphql));
  const proto = parseable("proto");
  if (proto.length) results.push(...compareProto(proto));
  // The reads finish in whatever order the disk answers; the card always lists the skipped ones by path.
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return redactView(assemble(results, skipped, base, at));
}

/**
 * What this folder's branch changed in the API contracts that a client could feel. Never throws: a folder that isn't a
 * repository, or a git that fails, has no changed contract. Kept per commit and per state of the contract files;
 * `fresh` reads again.
 */
export async function readBreaking(cwd: string, opts: { run?: typeof git; fresh?: boolean; now?: number } = {}): Promise<BreakingView> {
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  if (!isAbsolute(cwd)) return emptyView(new Date(now).toISOString());
  try {
    const state = opts.fresh ? null : await fingerprint(cwd, run);
    const key = state ? `${normPath(cwd)}${NUL}${state}` : null;
    let pending = key ? cache.get(key) : undefined;
    if (key && pending) {
      // Most recently used goes last.
      cache.delete(key);
      cache.set(key, pending);
    } else {
      // Asks that arrive while one is being read share it.
      const same = `${normPath(cwd)}${NUL}${key ?? "fresh"}`;
      pending = running.get(same);
      if (!pending) {
        pending = compute(cwd, run, now).finally(() => running.delete(same));
        running.set(same, pending);
        if (key) {
          cache.set(key, pending);
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
          // A failure isn't worth remembering.
          pending.catch(() => cache.delete(key));
        }
      }
    }
    const view = await pending;
    const folder = normPath(cwd);
    // Most recently read goes last, so the 20 kept folders are the 20 last read.
    lastRead.delete(folder);
    lastRead.set(folder, { view, state: state ?? "" });
    while (lastRead.size > CACHE_MAX) lastRead.delete(lastRead.keys().next().value as string);
    return view;
  } catch {
    return emptyView(new Date(now).toISOString());
  }
}

/** What the lead's "Checked by Faro" needs, from the last read of the folder. */
export type BreakingLatest = {
  /** How many changes break a client, how many don't, and the contract files that have breaking ones. */
  breaking: number;
  safe: number;
  files: string[];
  /** "API contract: 2 breaking changes (GET /users/{id} removed; User.email removed)". */
  line: string;
  /** When it was read, and the fingerprint of the folder's contract files then. */
  at: string;
  state: string;
};

/**
 * The last answer for a folder, from what is kept: it never waits for git. Null when nothing has been read yet, or the
 * branch has changed no contract file. `state` is the folder's fingerprint when it was read; `breakingEvidence` reads (or
 * takes from the cache) as of now.
 */
export function latestBreaking(cwd: string): BreakingLatest | null {
  const kept = lastRead.get(normPath(cwd));
  const line = kept ? summaryLine(kept.view) : null;
  if (!kept || !line) return null;
  return {
    breaking: kept.view.breaking,
    safe: kept.view.safe,
    files: kept.view.files.filter((f) => f.findings.some((x) => x.breaking)).map((f) => f.path),
    line,
    at: kept.view.at,
    state: kept.state,
  };
}

/** The same line, read as of now (from the cache when no contract file changed since). Null when this branch changed none. */
export async function breakingEvidence(cwd: string, opts: { run?: typeof git } = {}): Promise<string | null> {
  return summaryLine(await readBreaking(cwd, opts));
}

/** Tests. */
export function resetBreaking(): void {
  cache.clear();
  running.clear();
  lastRead.clear();
}
