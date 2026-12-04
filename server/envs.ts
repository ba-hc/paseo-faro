/**
 * Settings the change needs (Faro 1.18 C), read with git and nothing else: no model, no network. One `git grep` at the commit where the
 * branch forked from the default branch, and the same one on the files as they are now (the ones git doesn't track yet too), with a fixed
 * set of strings and no pattern built from a name, bring back the lines where code might read an environment variable;
 * `shared/envs.ts` says which of them do, and whether the code gives a default. A name read now and not at the fork is new; one read at
 * the fork and not now is no longer read, and is reported only when a file that declares settings (an example .env file, compose, a
 * Dockerfile, CI, deploy files, the docs) still has it. Tests aren't counted: they set and read variables for their own sake.
 *
 * The answer is kept per commit and per state of the changed files, so a Changes tab that polls doesn't read again until something
 * changes. Your own `.env` files are looked at after that, every time, and only for names: each line is read up to its `=` and the
 * rest is never kept (`localNames`), so a value is never stored, logged or sent.
 */
import { createHash } from "node:crypto";
import { lstat, open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { FaroValues } from "../shared/contracts";
import { envsRead, envsTell } from "../shared/envs-contracts";
import {
  DECLARATION_GLOBS,
  LOCAL_ENV_FILES,
  MAX_NAMES,
  SOURCE_GLOBS,
  assemble,
  collectDecls,
  countsAsCode,
  declKind,
  envsShipText,
  envsSignature,
  envsTellText,
  langOf,
  localNames,
  readEnvReads,
  withLocal,
  type DeclFile,
  type EnvFound,
  type EnvMode,
  type EnvPlace,
  type EnvsView,
} from "../shared/envs";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { git, parseStatus } from "./git";
import { baseRef } from "./hardchecks";
import { repoTop } from "./lab";
import { fixDepsOf } from "./review-wire";

type Run = typeof git;

/** NUL, written as an escape so this file stays text. */
const NUL = "\u0000";
const CACHE_MAX = 20;
/** A file bigger than this isn't read: it is generated, or isn't code. */
const MAX_FILE_BYTES = 256 * 1024;
/** Places kept for one name: enough to say where it is read and how many places. */
const MAX_PLACES = 200;
const MAX_DECL_FILES = 50;
const MAX_DOC_FILES = 30;
/** Files with a destructuring that spans lines are read whole, at most this many on each side. */
const MAX_WHOLE_FILES = 40;
/** File stats run this many at a time, so a large branch's fingerprint doesn't cost one round trip a file. */
const STAT_BATCH = 32;
const TOLD_META = "faro.envs.told";

/** Other people's code and build output: their reads aren't this repository's settings. */
const EXCLUDES: readonly string[] = ["**/node_modules/**", "**/vendor/**", "**/dist/**", "**/*.min.js"].map((p) => `:(exclude,glob)${p}`);

const slash = (p: string): string => p.replace(/\\/g, "/");

/** The real path of each repository top, so a symlinked checkout (`/tmp` on macOS) compares equal. */
const realRoots = new Map<string, string>();

async function realRootOf(root: string): Promise<string | null> {
  const key = normPath(root);
  const hit = realRoots.get(key);
  if (hit !== undefined) return hit;
  const real = await realpath(root).catch(() => null);
  if (!real) return null;
  realRoots.set(key, real);
  while (realRoots.size > 20) realRoots.delete(realRoots.keys().next().value as string);
  return real;
}

/** Whether `path` is `root` or inside it. `normPath` makes Windows' case-insensitive spelling one. */
function inside(root: string, path: string): boolean {
  const r = normPath(root);
  const p = normPath(path);
  return p === r || p.startsWith(`${r}/`);
}

/**
 * The file's real path when it is inside `root`, else null. A declaration file or a source file reached
 * through a symlinked folder can point anywhere on the disk; reading it would take Faro outside the
 * repository it was asked about. `realpath` also resolves a final symlink, so a link to a file inside
 * the repository is still read.
 */
async function realInside(root: string, path: string): Promise<string | null> {
  const base = await realRootOf(root);
  if (!base) return null;
  const real = await realpath(isAbsolute(path) ? path : join(root, path)).catch(() => null);
  return real && inside(base, real) ? real : null;
}

const emptyView = (at: string, partial = false): EnvsView => ({ added: [], gone: [], kinds: [], example: null, more: 0, partial, base: null, at });

/** A file as text, or null when it is missing, outside `root`, too big, or not text. */
async function textOf(root: string, path: string): Promise<string | null> {
  try {
    const real = await realInside(root, path);
    if (!real) return null;
    const info = await stat(real);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    const text = await readFile(real, "utf8");
    return text.includes(NUL) ? null : text;
  } catch {
    return null;
  }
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

// ── Whether the repository reads a name ────────────────────────────────────────────────────────

type Reads = Map<string, Array<EnvPlace & { mode: EnvMode }>>;

const add = (reads: Reads, name: string, place: EnvPlace & { mode: EnvMode }): void => {
  const list = reads.get(name) ?? [];
  if (list.length < MAX_PLACES && !list.some((p) => p.path === place.path && p.line === place.line)) list.push(place);
  reads.set(name, list);
};

/**
 * Whether the branch changed any code Faro reads (since it forked, plus what isn't committed or tracked yet). Just the file names, so a
 * branch that changed only docs or config never pays for a search. True when git can't say.
 */
async function changedCode(root: string, target: string, run: Run): Promise<boolean> {
  const raw = await run(root, ["diff", "--name-only", "-z", "-M", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", target, "--", ...SOURCE_GLOBS, ...EXCLUDES], { timeout: 20_000 }).catch(() => null);
  if (raw === null || raw.split(NUL).some((p) => p && countsAsCode(p))) return true;
  const fresh = await run(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...SOURCE_GLOBS, ...EXCLUDES], { timeout: 10_000 }).catch(() => null);
  return fresh === null || fresh.split(NUL).some((p) => p && countsAsCode(p));
}

/**
 * Fixed strings that every way of reading a variable, in the languages Faro reads, has in it. `git grep` looks for these and nothing
 * else (no pattern is built from a name, so nothing a repository holds can turn into one); `readEnvReads` then says which of the lines it
 * brings back really read a variable, so a mention in a comment, a string or a README is not one.
 */
const MARKERS: readonly string[] = ["process.env", "import.meta.env", "Bun.env", "Deno.env", "environ", "getenv", "Getenv", "LookupEnv", "env::var", "env!", "ENV[", "ENV.fetch", "GetEnvironmentVariable", "get_env", "fetch_env", "_ENV", "env("];

/** The closing line of a destructuring that began lines above: `} = process.env;`. */
const CLOSER = /^\s*\}[^{}]*=\s*(?:process\.env|import\.meta\.env|Bun\.env)(?![\w$.])/;

/**
 * Every place where code reads a variable in the repository at `ref`, or in the files as they are now (tracked, and untracked ones git
 * doesn't ignore) when `ref` is null. A search that comes back too big or too slow leaves what it had and says so.
 */
async function grepReads(root: string, run: Run, ref: string | null): Promise<{ reads: Reads; partial: boolean }> {
  const reads: Reads = new Map();
  let partial = false;
  const args = ["grep", "-n", "-I", "-F", "-z", ...(ref ? [] : ["--untracked"]), ...MARKERS.flatMap((m) => ["-e", m]), ...(ref ? [ref] : []), "--", ...SOURCE_GLOBS, ...EXCLUDES];
  let out = "";
  try {
    out = await run(root, args, { timeout: 30_000 });
  } catch (error) {
    const e = error as { code?: unknown; stdout?: unknown };
    // 1 is git grep's "found nothing"; anything else (too much output, too slow) leaves what came back, and says so.
    if (!(e.code === 1 && !e.stdout)) partial = true;
    out = typeof e.stdout === "string" ? e.stdout.slice(0, e.stdout.lastIndexOf("\n") + 1) : "";
  }
  const whole = new Set<string>();
  const prefix = ref ? `${ref}:` : "";
  for (const row of out.split("\n")) {
    if (!row) continue;
    const [head = "", no = "", ...rest] = row.split(NUL);
    const path = slash(prefix && head.startsWith(prefix) ? head.slice(prefix.length) : head);
    const line = Number(no);
    if (!path || !Number.isInteger(line) || !countsAsCode(path)) continue;
    const text = rest.join(NUL).replace(/\r$/, "");
    for (const r of readEnvReads(path, text)) add(reads, r.name, { path, line, mode: r.mode });
    // A destructuring over several lines has its names above the line the search found: that file is read whole.
    if (CLOSER.test(text) && langOf(path) === "js") whole.add(path);
  }
  await pool([...whole].slice(0, MAX_WHOLE_FILES), 4, async (path) => {
    const text = ref ? await run(root, ["show", `${ref}:${path}`], { timeout: 8_000 }).catch(() => null) : await textOf(root, path);
    if (text === null || text.length > MAX_FILE_BYTES) return;
    for (const r of readEnvReads(path, text)) add(reads, r.name, { path, line: r.line, mode: r.mode });
  });
  if (whole.size > MAX_WHOLE_FILES) partial = true;
  return { reads, partial };
}

// ── Where the repository declares its settings ─────────────────────────────────────────────────

async function declarations(root: string, run: Run): Promise<{ files: DeclFile[]; partial: boolean }> {
  const raw = await run(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...DECLARATION_GLOBS], { timeout: 10_000 }).catch(() => "");
  const listed = [...new Set(raw.split(NUL).filter(Boolean).map(slash))].filter((p) => declKind(p));
  const rank = (p: string): number => p.split("/").length;
  const byDepth = (a: string, b: string): number => rank(a) - rank(b) || (a < b ? -1 : 1);
  const docs = listed.filter((p) => declKind(p) === "docs").sort(byDepth);
  const rest = listed.filter((p) => declKind(p) !== "docs").sort(byDepth);
  const chosen = [...rest.slice(0, MAX_DECL_FILES), ...docs.slice(0, MAX_DOC_FILES)];
  const files: DeclFile[] = [];
  await pool(chosen, 8, async (path) => {
    const text = await textOf(root, path);
    if (text !== null) files.push({ path, text });
  });
  return { files, partial: rest.length > MAX_DECL_FILES || docs.length > MAX_DOC_FILES };
}

// ── Your own .env, names only ──────────────────────────────────────────────────────────────────

/**
 * The names your local `.env`, `.env.local` and `.env.development(.local)` set, or null when none of those files is there. Read up to 64 KB
 * of each, and only `localNames` ever looks at the text: it returns the names and nothing else, and the bytes are wiped after.
 */
async function localSet(root: string): Promise<Set<string> | null> {
  let found = false;
  const names = new Set<string>();
  for (const file of LOCAL_ENV_FILES) {
    try {
      const real = await realInside(root, join(root, file));
      if (!real) continue;
      const handle = await open(real, "r");
      try {
        const buf = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        found = true;
        for (const n of localNames(buf.subarray(0, bytesRead).toString("utf8"))) names.add(n);
        buf.fill(0);
      } finally {
        await handle.close();
      }
    } catch {
      // Not there, or not readable: nothing is said about it.
    }
  }
  return found ? names : null;
}

// ── Putting it together ────────────────────────────────────────────────────────────────────────

type Core = { view: EnvsView; top: string | null };

async function compute(cwd: string, run: Run, now: number): Promise<Core> {
  const at = new Date(now).toISOString();
  const found = await repoTop(cwd);
  if (!found) return { view: emptyView(at), top: null };
  const root = found.top;
  const base = await baseRef(root, run);
  // Without a default branch to fork from, the branch is compared with its own last commit.
  const target = base ?? ((await run(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim() || null);
  if (!target) return { view: emptyView(at), top: root };

  if (!(await changedCode(root, target, run))) return { view: { ...emptyView(at), base }, top: root };

  // The same search at the fork and now: what is read now and wasn't is new; what was read and isn't is no longer read.
  const [current, was] = await Promise.all([grepReads(root, run, null), grepReads(root, run, target)]);
  const fresh = [...current.reads.keys()].filter((n) => !was.reads.has(n)).sort();
  // What the search of today couldn't finish can't say that something is no longer read.
  const lost = current.partial ? [] : [...was.reads.keys()].filter((n) => !current.reads.has(n)).sort();
  if (!fresh.length && !lost.length) return { view: { ...emptyView(at, current.partial || was.partial), base }, top: root };

  const decl = await declarations(root, run);
  const decls = collectDecls(decl.files);
  const added: EnvFound[] = fresh.slice(0, MAX_NAMES).map((name) => {
    const places = current.reads.get(name) ?? [];
    return { name, places, modes: places.map((p) => p.mode) };
  });
  const view = assemble({ added, gone: lost, decls, base, more: Math.max(0, fresh.length - MAX_NAMES), partial: current.partial || was.partial || decl.partial, at });
  return { view: { ...view, gone: view.gone.slice(0, MAX_NAMES), added: view.added.map((a) => ({ ...a, first: { ...a.first, path: a.first.path.slice(0, 400) } })) }, top: root };
}

// ── Kept per commit and per state of the files ─────────────────────────────────────────────────

const cache = new Map<string, Promise<Core>>();
const running = new Map<string, Promise<Core>>();

/**
 * A fingerprint of the folder's state as far as this goes: the commit, the branches the base is taken from, and the size and time of
 * every file git lists as changed or new (any of them could have gained a read or a declaration). Null when git can't say.
 */
async function fingerprint(cwd: string, run: Run): Promise<string | null> {
  const [at, head, refs, status] = await Promise.all([
    repoTop(cwd),
    run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => ""),
    run(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]).catch(() => ""),
    run(cwd, ["status", "--porcelain=v1", "-z", "-uall"], { timeout: 10_000 }).catch(() => null),
  ]);
  if (!at || status === null) return null;
  const hash = createHash("sha1").update(`${head}${NUL}${refs}${NUL}`);
  const entries = parseStatus(status).entries;
  hash.update(`${entries.length}${NUL}`);
  const checked = entries.slice(0, 400);
  const infos: Array<{ size: number; mtimeMs: number } | null> = [];
  for (let i = 0; i < checked.length; i += STAT_BATCH) {
    const batch = checked.slice(i, i + STAT_BATCH);
    // lstat: a changed symlink is the link itself, not whatever it points at outside the repository.
    const found = await Promise.all(batch.map((e) => lstat(join(at.top, e.path)).catch(() => null)));
    for (let k = 0; k < found.length; k++) infos[i + k] = found[k] ?? null;
  }
  for (let i = 0; i < checked.length; i++) {
    const info = infos[i];
    hash.update(`${checked[i]!.code}${NUL}${checked[i]!.path}${NUL}${info ? `${info.size}:${info.mtimeMs}` : "gone"}\n`);
  }
  return hash.digest("hex");
}

async function core(cwd: string, opts: { run?: Run; fresh?: boolean; now?: number }): Promise<Core> {
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  const state = opts.fresh ? null : await fingerprint(cwd, run);
  const key = state ? `${normPath(cwd)}${NUL}${state}` : null;
  let pending = key ? cache.get(key) : undefined;
  if (key && pending) {
    // Most recently used goes last.
    cache.delete(key);
    cache.set(key, pending);
    return pending;
  }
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
  return pending;
}

/**
 * The settings this folder's branch starts or stops reading, and where each is declared. Never throws: a folder that isn't a repository,
 * or a git that fails, has nothing to say. Kept per commit and per state of the changed files; `fresh` reads again. With `localNames`, a new
 * name that has no default is also checked against the names in your own `.env` files (read each time, never kept).
 */
export async function readEnvs(cwd: string, opts: { run?: Run; fresh?: boolean; localNames?: boolean; now?: number } = {}): Promise<EnvsView> {
  const now = opts.now ?? Date.now();
  if (!isAbsolute(cwd)) return emptyView(new Date(now).toISOString());
  try {
    const kept = await core(cwd, opts);
    const wantsLocal = opts.localNames === true && kept.top !== null && kept.view.added.some((a) => a.need === "required");
    return withLocal(kept.view, wantsLocal ? await localSet(kept.top!) : null);
  } catch {
    return emptyView(new Date(now).toISOString());
  }
}

/**
 * "New settings: STRIPE_KEY (not in .env.example), SENTRY_DSN" for the pull request's description, or null when the branch starts or stops
 * reading none. Names only, never a value, and nothing about your own `.env`. Read from the folder as it is now (kept per state of the
 * folder). Never throws.
 */
export async function envsEvidence(cwd: string, opts: { run?: Run } = {}): Promise<string | null> {
  try {
    return envsShipText(await readEnvs(cwd, { run: opts.run, localNames: false }));
  } catch {
    return null;
  }
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => redactSecrets(String(error instanceof Error ? error.message : error).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

export type EnvsDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export type EnvsWire = { dispose(): void };

export function registerEnvs(server: PluginServerContext, deps: EnvsDeps): EnvsWire {
  // The card's answer. Reading your own .env for names is a setting (on by default).
  server.handle(envsRead, async ({ cwd, fresh }) => {
    const localNames = ((await deps.values().catch(() => null))?.envsLocalNames ?? true) !== false;
    return readEnvs(cwd, { fresh: fresh === true, localNames });
  });

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue Fix uses. The text is built
  // here from a fresh read; the client sends only whom to tell. Once for each list.
  server.handle(envsTell, async ({ cwd, agentId }, { paseo }) => {
    const via = fixDepsOf(paseo);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      const view = await readEnvs(cwd, { fresh: true, localNames: false });
      const text = envsTellText(view);
      if (!text) return { ok: false, message: "Nothing to send: no setting is missing and none is left over.", queued: false };
      const sig = createHash("sha1").update(envsSignature(view)).digest("hex").slice(0, 16);
      if (agent.metadata?.[TOLD_META] === sig) return { ok: true, queued: false, message: "The agent already has this list." };
      const mark = (): Promise<void> => paseo.agents.ref(agentId).setMetadata({ [TOLD_META]: sig } as never).then(() => undefined, () => undefined);
      const message = redactSecrets(text);
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        await mark();
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      await mark();
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  return {
    dispose() {
      // The handlers live as long as the daemon's plugin does; there is nothing of its own to stop.
    },
  };
}

/** Tests. */
export function resetEnvs(): void {
  cache.clear();
  running.clear();
  realRoots.clear();
}
