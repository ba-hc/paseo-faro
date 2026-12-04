/**
 * Handle with care (Faro 1.16 D), read with git and nothing else: no model, no network. One `git log` of the
 * last year per repository (20 s at most, 5000 commits at most, names and statuses only, no patches), turned
 * into counts by `shared/fragile.ts`. The answer is kept per repository and per commit it was read at, in
 * memory and (the files that matter, 200 at most) in Faro's state file, so opening an agent never waits for it:
 * the note for an agent is read from what is kept, and a cold repository starts a read in the background and
 * gets no note this time. The Changes tab's card and "Tell the agent" read the same answer.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { READ_ONLY_ROLES } from "../shared/contracts";
import { fragileRead, fragileTell } from "../shared/fragile-contracts";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import {
  LOG_FORMAT,
  WINDOW_DAYS,
  buildFragile,
  calmFile,
  evidenceLine,
  noteText,
  pack,
  parseLog,
  signatureOf,
  sortFiles,
  tellText,
  topFragile,
  unpack,
  withLine,
  type FragileFile,
} from "../shared/fragile";
import { git } from "./git";
import { baseRef } from "./hardchecks";
import { repoTop } from "./lab";
import { fixDepsOf } from "./review-wire";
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
/** A card waits this long for a first reading before it says "not yet". */
const WAIT_MS = 5_000;
/** An agent opening in a folder starts a read for it at most this often. */
const WARM_MS = 5 * 60_000;
const STATE_KEY = "fragile";
const REPOS_KEPT = 6;
const FILES_KEPT = 200;
/** Files a card lists; the rest are counted. */
const LISTED = 40;
const TOLD_META = "faro.fragile.told";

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

function within<T>(job: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    (timer as { unref?: () => void }).unref?.();
    job.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

// ── What this branch changes ───────────────────────────────────────────────────────────────────

/** A file the change touches, and the name it had when the change renamed it and the rename isn't in the history yet. */
export type Change = { path: string; from: string | null };

/**
 * The files a branch changes that still exist, from the repository's top: since it forked from the default
 * branch plus what isn't committed (or only the latter, for `uncommitted`), as `baseRef` reads it for the hard
 * checks. A file renamed in the change is listed under its new name, with the old one in `from`.
 */
export async function changedFiles(cwd: string, scope: "branch" | "uncommitted" = "branch", run: Run = git): Promise<Change[]> {
  const head = await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null);
  const base = scope === "branch" ? await baseRef(cwd, run) : null;
  const target = base ?? head;
  if (!target) return [];
  const raw = await run(cwd, ["diff", "--name-status", "-z", "-M", "--diff-filter=ACMRT", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", target, "--", "."], { timeout: 15_000 }).catch(() => "");
  const tokens = raw.split("\0");
  const out: Change[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    // A rename or a copy names two paths, the old one first.
    if (status[0] === "R" || status[0] === "C") {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (to) out.push({ path: to, from: status[0] === "R" && from ? from : null });
    } else {
      const path = tokens[++i];
      if (path) out.push({ path, from: null });
    }
  }
  return out;
}

/** The paths of `changedFiles`. */
export async function changedPaths(cwd: string, scope: "branch" | "uncommitted" = "branch", run: Run = git): Promise<string[]> {
  return [...new Set((await changedFiles(cwd, scope, run)).map((c) => c.path))];
}

/** What the history says about each of these paths (from the repository's top, or absolute), in the order given. A path it has nothing on is calm. */
export async function fragileFor(cwd: string, paths: readonly string[], opts: ReadOptions = {}): Promise<FragileFile[]> {
  const entry = await history(cwd, opts);
  return entry ? paths.map((p) => lookup(entry, cwd, p)) : [];
}

/** The repository's worst five fragile files. */
export async function repoFragile(cwd: string, opts: ReadOptions = {}): Promise<FragileFile[]> {
  const entry = await history(cwd, opts);
  return entry ? topFragile(entry.files, 5) : [];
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

/** The same line for the branch's own changed files, reading the history if it isn't kept yet. Null when none is fragile. */
export async function fragileEvidence(cwd: string, opts: ReadOptions = {}): Promise<string | null> {
  try {
    const paths = await changedPaths(cwd, "branch", opts.run ?? git);
    if (!paths.length) return null;
    return evidenceLine((await fragileFor(cwd, paths, opts)).filter((f) => f.level !== "calm"));
  } catch {
    return null;
  }
}

export type FragileView = { files: Array<FragileFile & { line: string }>; more: number; calm: number; ready: boolean; at: string };

/** The changed files whose history says they break often. `all` holds every changed file with its stats. */
async function changedFragile(cwd: string, scope: "branch" | "uncommitted", opts: ReadOptions): Promise<{ ready: boolean; at: string; all: FragileFile[] }> {
  const iso = new Date(opts.now ?? Date.now()).toISOString();
  if (!isAbsolute(cwd)) return { ready: false, at: iso, all: [] };
  const run = opts.run ?? git;
  // The branch's files and its history are independent: read them together, waiting no longer than the card may.
  const changesP = changedFiles(cwd, scope, run).catch((): Change[] => []);
  const entryP = within(history(cwd, opts), WAIT_MS);
  const changes = await changesP;
  const entry = await entryP;
  if (!entry) return { ready: false, at: iso, all: [] };
  const seen = new Set<string>();
  const all: FragileFile[] = [];
  for (const ch of changes) {
    let f = lookup(entry, cwd, ch.path);
    // A rename that isn't committed yet: the file is what it was called before.
    if (!f.commits && ch.from) f = { ...lookup(entry, cwd, ch.from), path: f.path };
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    all.push(f);
  }
  return { ready: true, at: new Date(entry.at).toISOString(), all };
}

/**
 * The files this branch changes that the history says are fragile or on watch, fragile first (40 at most; the
 * rest are counted). Never throws: a folder that isn't a repository has none.
 */
export async function readFragile(cwd: string, scope: "branch" | "uncommitted" = "branch", opts: ReadOptions = {}): Promise<FragileView> {
  try {
    const { ready, at, all } = await changedFragile(cwd, scope, opts);
    const worth = sortFiles(all.filter((f) => f.level !== "calm"));
    return { files: worth.slice(0, LISTED).map(withLine), more: Math.max(0, worth.length - LISTED), calm: all.length - worth.length, ready, at };
  } catch {
    return { files: [], more: 0, calm: 0, ready: false, at: new Date().toISOString() };
  }
}

// ── The note an agent gets ─────────────────────────────────────────────────────────────────────

/**
 * The one note for an agent opening in `cwd`, from what is kept only: no git call, no waiting. A folder whose
 * history isn't kept yet gets no note this time and a read starts in the background, so the next agent has it.
 * A repository that has moved on is read again in the background, and the note stands on what was read.
 * Paths are from the folder the agent works in. Null when no file there is fragile.
 */
export function fragileNote(cwd: string, now = Date.now()): string | null {
  const entry = cachedFor(cwd);
  if (!entry) {
    warmFragile(cwd, now);
    return null;
  }
  if (now - entry.at > REFRESH_MS) warmFragile(cwd, now);
  const prefix = prefixOf(entry.top, cwd);
  const lead = prefix ? `${prefix}/` : "";
  const files = lead ? entry.files.filter((f) => startsWithPath(f.path, lead)).map((f) => ({ ...f, path: f.path.slice(lead.length) })) : entry.files;
  return noteText(files);
}

/**
 * Whether an agent opening like this gets the note: not a chat with no project, not a council seat or another
 * read-only helper, not a quick look or an explore task. Delegated builders and the lead do.
 */
export function wantsFragileNote(a: { role: unknown; kind: string | null; plainChat: boolean }): boolean {
  if (a.plainChat) return false;
  if (typeof a.role === "string" && READ_ONLY_ROLES.has(a.role)) return false;
  return a.kind !== "explore" && a.kind !== "quick";
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => String(error instanceof Error ? error.message : error).split(/\r?\n/)[0]!.trim();

export type FragileWire = {
  /** The note for an agent opening in this folder (cache only), or null. The caller checks the `fragileNote` setting. */
  note(cwd: string): string | null;
  wants(a: { role: unknown; kind: string | null; plainChat: boolean }): boolean;
  dispose(): void;
};

export function registerFragile(server: PluginServerContext): FragileWire {
  // The card always reads, whatever the note's setting says.
  server.handle(fragileRead, async ({ cwd, scope }) => readFragile(cwd, scope ?? "branch"));

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue Fix
  // uses. Built here from the history, never taken from the client; once for each list of files.
  server.handle(fragileTell, async ({ cwd, agentId }, { paseo }) => {
    const send = fixDepsOf(paseo);
    try {
      const agent = await send.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      const { all } = await changedFragile(cwd, "branch", {});
      const files = all.filter((f) => f.level !== "calm");
      const text = tellText(files);
      if (!text) return { ok: false, message: "Nothing to send: no changed file is known to break often.", queued: false };
      const sig = createHash("sha1").update(signatureOf(files)).digest("hex").slice(0, 16);
      if (agent.metadata?.[TOLD_META] === sig) return { ok: true, queued: false, message: "The agent already has this list." };
      const mark = (): Promise<void> => paseo.agents.ref(agentId).setMetadata({ [TOLD_META]: sig } as never).then(() => undefined, () => undefined);
      const message = redactSecrets(text);
      if (!busy(agent.status)) {
        await send.send(agentId, message);
        await mark();
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await send.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await send.queue.add(agentId, message);
      await mark();
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  return {
    note: (cwd) => fragileNote(cwd),
    wants: wantsFragileNote,
    dispose() {
      // The handlers live as long as the daemon's plugin does; a read that is still running ends by itself.
    },
  };
}

/** Waits for the reads in progress (tests). */
export async function fragileIdle(): Promise<void> {
  await Promise.allSettled([...running.values()]);
}

/** Tests. */
export function resetFragile(): void {
  memory.clear();
  running.clear();
  failed.clear();
  via.clear();
  warming.clear();
  tops.clear();
}
