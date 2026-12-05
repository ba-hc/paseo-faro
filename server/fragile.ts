/**
 * Handle with care (Faro 1.16 D), read with git and nothing else: no model, no network. One `git log` of the
 * last year per repository (20 s at most, 5000 commits at most, names and statuses only, no patches), turned
 * into counts by `shared/fragile.ts`. The answer is kept per repository and per commit it was read at, in
 * memory and (the files that matter, 200 at most) in Faro's state file. Faro 2.0 dropped the card, the note and
 * "Tell the agent"; what stays is `latestFragile`, which the project capsule reads to rank files.
 */
import { isAbsolute } from "node:path";
import { normPath } from "../shared/path";
import {
  LOG_FORMAT,
  WINDOW_DAYS,
  buildFragile,
  calmFile,
  evidenceLine,
  pack,
  parseLog,
  sortFiles,
  unpack,
  type FragileFile,
} from "../shared/fragile";
import { git } from "./git";
import { repoTop } from "./lab";
import { faroState } from "./state";

type Run = typeof git;

/** The log may take this long in all, retries included. */
const LOG_BUDGET_MS = 20_000;
const MAX_COMMITS = 5000;
/** A repository that moves on is read again at most this often; in between, the last reading stands. */
const REFRESH_MS = 60_000;
/** A log that failed or ran out of time isn't tried again for this long. */
const FAIL_MS = 10 * 60_000;
/** A folder's repository top is kept this long: card polls and notes repeat the same git answer. */
const TOP_MS = 60_000;
/** An agent opening in a folder starts a read for it at most this often. */
const WARM_MS = 5 * 60_000;
const STATE_KEY = "fragile";
const REPOS_KEPT = 6;
const FILES_KEPT = 200;

type Entry = {
  top: string;
  head: string;
  /** When it was read, in ms. */
  at: number;
  /** Sorted, fragile first. Whole when just read; only the fragile and watch ones when it came back from disk. */
  files: FragileFile[];
  byPath: Map<string, FragileFile>;
};

/** By `normPath` of the repository's top. */
const memory = new Map<string, Entry>();
const running = new Map<string, Promise<Entry | null>>();
const failed = new Map<string, number>();
/** A folder to the repository it was found to be in, for folders reached by another name than git's. */
const via = new Map<string, string>();
const warming = new Map<string, number>();
/** `repoTop` answers by folder, kept a minute: a card that polls doesn't spawn git for the same top each time. */
const tops = new Map<string, { at: number; top: string }>();

const entryOf = (top: string, head: string, at: number, files: FragileFile[]): Entry => ({ top, head, at, files, byPath: new Map(files.map((f) => [f.path, f])) });

function trim<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) map.delete(map.keys().next().value as K);
}

// ── What is kept on disk ───────────────────────────────────────────────────────────────────────

type Stored = { v: 1; top: string; head: string; at: number; files: unknown[] };

const storedAll = (): Record<string, unknown> => {
  const value: unknown = faroState.get(STATE_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

function persist(entry: Entry): void {
  const all = storedAll();
  // Only what says something: a calm file is whatever isn't listed.
  const files = entry.files.filter((f) => f.level !== "calm").slice(0, FILES_KEPT).map(pack);
  all[normPath(entry.top)] = { v: 1, top: entry.top, head: entry.head, at: entry.at, files } satisfies Stored;
  const keys = Object.keys(all);
  if (keys.length > REPOS_KEPT) {
    const at = (key: string): number => Number((all[key] as { at?: unknown } | undefined)?.at) || 0;
    for (const key of keys.sort((a, b) => at(a) - at(b)).slice(0, keys.length - REPOS_KEPT)) delete all[key];
  }
  faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
}

function restore(key: string): Entry | null {
  const raw = storedAll()[key] as Partial<Stored> | undefined;
  if (!raw || raw.v !== 1 || typeof raw.top !== "string" || typeof raw.head !== "string" || typeof raw.at !== "number" || !Array.isArray(raw.files)) return null;
  const files = sortFiles(raw.files.flatMap((p) => unpack(p) ?? []));
  const entry = entryOf(raw.top, raw.head, raw.at, files);
  memory.set(key, entry);
  trim(memory, 8);
  return entry;
}

// ── Paths ──────────────────────────────────────────────────────────────────────────────────────

const slashed = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");
const win = process.platform === "win32";
const startsWithPath = (path: string, lead: string): boolean => (win ? path.toLowerCase().startsWith(lead.toLowerCase()) : path.startsWith(lead));

/** The folder's path inside the repository ("" at the top, "packages/app" in a monorepo). */
function prefixOf(top: string, cwd: string): string {
  const t = slashed(top);
  const c = slashed(cwd);
  return startsWithPath(c, `${t}/`) ? c.slice(t.length + 1) : "";
}

/** The ways a path can be written in the log: from the top as git prints it, or from the folder. */
function spellings(top: string, cwd: string, path: string): string[] {
  const s = slashed(path.trim()).replace(/^\.\//, "");
  if (/^(?:[a-z]:\/|\/)/i.test(s)) {
    const t = slashed(top);
    return startsWithPath(s, `${t}/`) ? [s.slice(t.length + 1)] : [];
  }
  const prefix = prefixOf(top, cwd);
  return prefix && !startsWithPath(s, `${prefix}/`) ? [s, `${prefix}/${s}`] : [s];
}

function lookup(entry: Entry, cwd: string, path: string): FragileFile {
  const names = spellings(entry.top, cwd, path);
  for (const name of names) {
    const hit = entry.byPath.get(name);
    if (hit) return hit;
  }
  return calmFile(names[0] ?? slashed(path));
}

// ── Reading the history ────────────────────────────────────────────────────────────────────────

export type ReadOptions = {
  /** Git, for tests. */
  run?: Run;
  /** Now in ms, for tests. */
  now?: number;
  /** Read again even if the commit is the one that was read. */
  fresh?: boolean;
};

async function compute(top: string, head: string, run: Run, now: number): Promise<Entry | null> {
  const deadline = Date.now() + LOG_BUDGET_MS;
  let log: string | null = null;
  // A monorepo with huge commits can overflow git's output buffer: try again with fewer, inside the same time.
  for (const n of [MAX_COMMITS, 1500, 400]) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    try {
      log = await run(top, ["-c", "log.showSignature=false", "log", "--no-merges", `--max-count=${n}`, `--since=${WINDOW_DAYS}.days.ago`, "-M", "--name-status", "-z", `--format=${LOG_FORMAT}`], { timeout: left });
      break;
    } catch {
      log = null;
    }
  }
  if (log === null) return null;
  const index = buildFragile(parseLog(log), { now: Math.floor(now / 1000) });
  const entry = entryOf(top, head, now, index.files);
  memory.set(normPath(top), entry);
  trim(memory, 8);
  persist(entry);
  return entry;
}

/**
 * The repository a folder is in, kept a minute. `repoTop` spawns git; the Changes tab and the note ask
 * about the same folder repeatedly, and a folder doesn't move between repositories that fast.
 */
async function topOf(cwd: string, now: number): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  const key = normPath(cwd);
  const hit = tops.get(key);
  if (hit && now - hit.at < TOP_MS) return hit.top;
  const at = await repoTop(cwd).catch(() => null);
  if (!at) return null;
  tops.set(key, { at: now, top: at.top });
  trim(tops, 200);
  return at.top;
}

/**
 * What the repository's history says, for the repository `cwd` is in, at its current commit. Null outside a
 * repository, with no commit, or when git couldn't answer in time. Kept per commit; a repository that moves on
 * is read again at most once a minute, and one that failed isn't tried again for ten.
 */
async function history(cwd: string, opts: ReadOptions = {}): Promise<Entry | null> {
  if (!isAbsolute(cwd)) return null;
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  const top = await topOf(cwd, now);
  if (!top) return null;
  const key = normPath(top);
  via.set(normPath(cwd), key);
  trim(via, 200);
  const head = await run(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => "");
  if (!/^[0-9a-f]{40,64}$/i.test(head)) return null;
  const have = memory.get(key) ?? restore(key);
  if (have && !opts.fresh && (have.head === head || now - have.at < REFRESH_MS)) return have;
  const lastFail = failed.get(key);
  if (!opts.fresh && lastFail !== undefined && now - lastFail < FAIL_MS) return have ?? null;
  // Asks that arrive while one is being read share it.
  const same = `${key}\0${head}`;
  let pending = running.get(same);
  if (!pending) {
    pending = compute(top, head, run, now)
      .catch(() => null)
      .finally(() => running.delete(same));
    running.set(same, pending);
  }
  const entry = await pending;
  if (entry) failed.delete(key);
  else {
    failed.set(key, now);
    trim(failed, 50);
  }
  return entry ?? have ?? null;
}

/** The kept reading for a folder, without asking git anything: null when there is none. */
function cachedFor(cwd: string): Entry | null {
  if (!isAbsolute(cwd)) return null;
  const here = normPath(cwd);
  const hop = via.get(here);
  if (hop) {
    const e = memory.get(hop) ?? restore(hop);
    if (e) return e;
  }
  let best: string | null = null;
  for (const key of new Set([...memory.keys(), ...Object.keys(storedAll())])) {
    if ((here === key || here.startsWith(`${key}/`)) && (best === null || key.length > best.length)) best = key;
  }
  return best ? (memory.get(best) ?? restore(best)) : null;
}

/** Starts reading a folder's history in the background, at most once in five minutes for each folder. */
export function warmFragile(cwd: string, now = Date.now()): void {
  if (!isAbsolute(cwd)) return;
  const key = normPath(cwd);
  const last = warming.get(key);
  if (last !== undefined && now - last < WARM_MS) return;
  warming.set(key, now);
  trim(warming, 200);
  void history(cwd).catch(() => undefined);
}

export type LatestFragile = {
  /** The commit the history was read at. */
  head: string;
  at: string;
  /** The given paths that are fragile or on watch, fragile first. */
  files: FragileFile[];
  /** "Touches 2 fragile files: src/auth.ts (fixed 9 times this year), ..." or null when none is fragile. */
  line: string | null;
};

/**
 * What is kept about these paths (from the repository's top, or absolute), with no call to git and no waiting:
 * for the line Checked by Faro writes. Null when the history of this folder's repository hasn't been read yet
 * (`warmFragile` starts that; `fragileEvidence` reads it and waits).
 */
export function latestFragile(cwd: string, paths: readonly string[]): LatestFragile | null {
  const entry = cachedFor(cwd);
  if (!entry) return null;
  const files = sortFiles(
    [...new Set(paths)].map((p) => lookup(entry, cwd, p)).filter((f) => f.level !== "calm"),
  );
  return { head: entry.head, at: new Date(entry.at).toISOString(), files, line: evidenceLine(files) };
}
