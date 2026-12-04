/**
 * Faro 1.16 B, "Tests for this change", on the daemon: the import graph of a folder, the files a change
 * touched, and one run of the tests that reach it in a throwaway copy. `shared/affected.ts` does the reading
 * and the walking; this file lists the folder's files with git, reads them, keeps the graph between looks and
 * runs the command. No model, no network; every `npx` says `--no-install`.
 *
 * The graph is built from `git ls-files` (tracked files and untracked ones git doesn't ignore) in the folder
 * and kept per folder, keyed by the commit and by what git says is changed, each with its size and time. A look
 * with the same key costs three git calls; when only a few files changed, only those are read again; a file
 * over 2 MB isn't read; a folder with more than 20,000 source files is "too big to map".
 *
 * The run is the lab's: a copy of the repository at HEAD with every change laid over it (so the files are as
 * they are in your folder), the command run there once, the copy removed. Your own files and index are never
 * written. The command is Faro's own argv built from what it found in the repo (`commandsFor`), never text a
 * client sent. It runs through `runLine` here, not `runShell`, because `runShell` refuses lines over 400
 * characters and a command over several test files is longer.
 */
import { createHash } from "node:crypto";
import { lstat, readFile, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import {
  MAX_FILES,
  MAX_FILE_BYTES,
  affectedWhy,
  answerFor,
  argvLine,
  detectRunners,
  extractImports,
  buildGraph,
  isNamedTest,
  pathLiterals,
  langOf,
  readsConfig,
  tooBigWhy,
  type Answer,
  type Command,
  type Graph,
  type Imp,
  type Runner,
  type TooBig,
} from "../shared/affected";
import { cleanOutput } from "../shared/clean";
import { isTestFile } from "../shared/hardchecks";
import { overlayOf, safeRel, tailLines, type Change } from "../shared/lab";
import { normPath } from "../shared/path";
import { git, gitCommonDir, HotTree, parseStatus } from "./git";
import { baseRef } from "./hardchecks";
import { RUN_TIMEOUT_MS, createSandbox, repoTop } from "./lab";
import { Stopped, changesSince } from "./lab-run";

// ── What is in the folder ──────────────────────────────────────────────────────────────────────

/** Mapping that takes longer than this is given up on, and the folder is "too big to map". */
const BUDGET_MS = 60_000;
const CONFIG_MAX_BYTES = 256 * 1024;
const FACT_MAX_BYTES = 512 * 1024;
/** More paths than this changed between two commits and the graph is built again instead of patched. */
const PATCH_MAX = 400;
/** 1.27: repositories (`${commonDir}@${head}` and folder) whose base graph is kept, shared by all their worktrees. */
const BASE_MAX = 6;
/** Folders remembered: most only point at a shared base and cost nothing of their own. */
const VIEW_MAX = 64;
/** Folders whose graph is their own (uncommitted changes laid over the base), at most. */
const OWN_MAX = 6;

/** What the graph needs of a source file: its imports and, for a test, the paths it names. No source text is kept. */
type Spec = { imports: Imp[]; literals: string[] };
const NO_IMPORTS: Imp[] = [];
const NO_LITERALS: string[] = [];

type Entry = {
  /** The commit and the changed files with their sizes and times, hashed. */
  key: string;
  head: string;
  /** What git said was changed when this was built: path to size and time. */
  dirty: Map<string, string>;
  /** The folder's files; the graph's own set when there is a graph (one Set, not two). */
  files: Set<string>;
  specs: Map<string, Spec>;
  /** Only the few config files `readsConfig` names (package.json, tsconfig...), each under 256 KB: never source text. */
  configs: Map<string, string>;
  graph: Graph | null;
  runners: Runner[];
  tooBig: TooBig | null;
};

/**
 * 1.27: the immutable graph of a commit, keyed by `${commonDir}@${head}` and the folder inside the repository, so
 * 20 linked worktrees of one repository at one commit share ONE graph (a clean worktree's view IS the base object).
 * A worktree with uncommitted changes gets its own entry: the base with only its changed files read again.
 */
const bases = new Map<string, Entry>();
/** Each folder's current entry: usually a base shared with other worktrees, else one of its own. */
const views = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
/**
 * 1.25: the state key each folder's graph was last checked against, for a couple of seconds (bounded,
 * dropped when a turn ends or an edit is allowed): a burst of asks (the open hook's three `wants`, a
 * tool call right after) reuses the graph without another `git status` and a stat per dirty file.
 */
const hot = new HotTree<string>();

/** Runs `job` over `items`, at most `n` at once. */
async function pool<T>(items: readonly T[], n: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await job(items[next++]!);
    }),
  );
}

type Loaded = { imports: Imp[]; literals: string[]; text: string | null };

/** One file: its imports, and its text when it is a config. Null when it is gone. A link or a folder is a file with nothing read from it. */
async function loadFile(cwd: string, path: string): Promise<Loaded | null> {
  const full = join(cwd, path);
  const info = await lstat(full).catch(() => null);
  if (!info) return null;
  if (!info.isFile()) return { imports: NO_IMPORTS, literals: NO_LITERALS, text: null };
  const config = readsConfig(path);
  if (info.size > MAX_FILE_BYTES || (config && info.size > CONFIG_MAX_BYTES)) return { imports: NO_IMPORTS, literals: NO_LITERALS, text: null };
  let text: string;
  try {
    text = await readFile(full, "utf8");
  } catch {
    return { imports: NO_IMPORTS, literals: NO_LITERALS, text: null };
  }
  // A test that names a file by its path depends on it too: only test files are read for that.
  const found = langOf(path) ? extractImports(path, text) : NO_IMPORTS;
  const imports = found.length ? found : NO_IMPORTS;
  const named = new Set(imports.map((i) => i.spec));
  const paths = langOf(path) === "js" && (isTestFile(path) || isNamedTest(path)) ? pathLiterals(text).filter((l) => !named.has(l)) : NO_LITERALS;
  // The source text goes out of scope here: only a config's text is handed back.
  return { imports, literals: paths.length ? paths : NO_LITERALS, text: config ? text : null };
}

/** A path from git (relative to the repository's top) as the folder knows it, or null when it is outside the folder. */
function inside(path: string, prefix: string): string | null {
  if (!prefix) return path;
  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : null;
}

type State = { head: string; dirty: Map<string, string>; key: string };

/** The commit and the changed files with their sizes and times: a cheap fingerprint of everything the graph reads. */
async function stateOf(cwd: string, top: { top: string; prefix: string }, run: typeof git): Promise<State> {
  const [head, raw] = await Promise.all([
    run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], { timeout: 8_000 }).then((s) => s.trim(), () => ""),
    run(cwd, ["status", "--porcelain=v1", "-z", "-uall", "--no-renames"], { timeout: 60_000 }),
  ]);
  const dirty = new Map<string, string>();
  const listed = parseStatus(raw).entries;
  // One stat per dirty file, a few at a time: on a big uncommitted change this is the slow part of a look.
  await pool(listed, 24, async (e) => {
    const rel = inside(e.path, top.prefix);
    if (rel === null) return;
    const info = await lstat(join(top.top, e.path)).catch(() => null);
    dirty.set(rel, info ? `${info.size}:${info.mtimeMs}` : "gone");
  });
  const hash = createHash("sha1").update(`${head}\u0000`);
  for (const [path, sig] of [...dirty].sort((a, b) => (a[0] < b[0] ? -1 : 1))) hash.update(`${path}\u0000${sig}\n`);
  return { head, dirty, key: hash.digest("hex") };
}

/** The files that tell which test runner a folder uses: a few config files, read only when they exist. */
async function readFacts(cwd: string, files: ReadonlySet<string>, configs: ReadonlyMap<string, string>): Promise<{ packageJson: string | null; python: Array<{ name: string; text: string }> }> {
  const names = ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini", "Pipfile"];
  for (const f of files) if (/^(?:requirements[\w.-]*\.txt|requirements\/[\w.-]+\.(?:txt|in))$/.test(f) && names.length < 20) names.push(f);
  const python = (
    await Promise.all(
      names.map(async (name) => {
        if (!files.has(name)) return null;
        const info = await stat(join(cwd, name)).catch(() => null);
        if (!info?.isFile() || info.size > FACT_MAX_BYTES) return null;
        const text = await readFile(join(cwd, name), "utf8").catch(() => null);
        return text === null ? null : { name, text };
      }),
    )
  ).filter((p): p is { name: string; text: string } => p !== null);
  return { packageJson: configs.get("package.json") ?? null, python };
}

async function assemble(cwd: string, state: State, files: Set<string>, specs: Map<string, Spec>, configs: Map<string, string>): Promise<Entry> {
  const imports = new Map<string, Imp[]>();
  const literals = new Map<string, string[]>();
  for (const [path, spec] of specs) {
    imports.set(path, spec.imports);
    if (spec.literals.length) literals.set(path, spec.literals);
  }
  const graph = buildGraph({ files: [...files], imports, configs, literals });
  const facts = await readFacts(cwd, files, configs);
  const runners = detectRunners({ ...facts, paths: [...files] });
  // The graph made its own Set of the same paths: the entry keeps that one instead of a second copy.
  const own = graph.files instanceof Set && graph.files.size === files.size ? (graph.files as Set<string>) : files;
  return { key: state.key, head: state.head, dirty: state.dirty, files: own, specs, configs, graph, runners, tooBig: null };
}

const tooBig = (state: State, key: string, n = 0): Entry => ({ key: state.key, head: state.head, dirty: state.dirty, files: new Set(), specs: new Map(), configs: new Map(), graph: null, runners: [], tooBig: { key, n } });

/** Reads the whole folder: every source file once, a few at a time. */
async function build(cwd: string, state: State, run: typeof git): Promise<Entry> {
  const deadline = Date.now() + BUDGET_MS;
  let tracked: string;
  let others: string;
  let deleted: string;
  try {
    [tracked, others, deleted] = await Promise.all([
      run(cwd, ["ls-files", "--cached", "-z"], { timeout: 60_000 }),
      run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: 60_000 }),
      run(cwd, ["ls-files", "--deleted", "-z"], { timeout: 60_000 }),
    ]);
  } catch {
    // Past git's own buffer for a listing: far more files than a map is made for.
    return tooBig(state, tooBigWhy.list);
  }
  const gone = new Set(deleted.split("\0").filter(Boolean));
  const files = new Set<string>();
  for (const p of [...tracked.split("\0"), ...others.split("\0")]) if (p && !gone.has(p)) files.add(p);
  const sources = [...files].filter((p) => langOf(p) !== null);
  if (sources.length > MAX_FILES) return tooBig(state, tooBigWhy.files, MAX_FILES);

  const specs = new Map<string, Spec>();
  const configs = new Map<string, string>();
  let slow = false;
  await pool([...sources, ...[...files].filter((p) => readsConfig(p) && langOf(p) === null)], 24, async (path) => {
    if (slow || Date.now() > deadline) {
      slow = true;
      return;
    }
    const loaded = await loadFile(cwd, path);
    if (!loaded) {
      files.delete(path);
      return;
    }
    if (langOf(path)) specs.set(path, { imports: loaded.imports, literals: loaded.literals });
    if (loaded.text !== null) configs.set(path, loaded.text);
  });
  if (slow) return tooBig(state, tooBigWhy.slow);
  return assemble(cwd, state, files, specs, configs);
}

/** The cached entry brought up to date by reading only the files that changed, or null when a full read is needed. */
async function patch(cwd: string, old: Entry, state: State, run: typeof git): Promise<Entry | null> {
  if (old.tooBig) {
    // Over the cap stays over it until the commit changes: a read that took a minute isn't repeated for each file edited.
    return old.head === state.head ? { ...old, key: state.key, dirty: state.dirty } : null;
  }
  if (!old.graph) return null;
  const paths = new Set<string>();
  for (const p of new Set([...old.dirty.keys(), ...state.dirty.keys()])) if ((old.dirty.get(p) ?? "clean") !== (state.dirty.get(p) ?? "clean")) paths.add(p);
  if (old.head !== state.head) {
    if (!old.head || !state.head) return null;
    // `--relative` keeps this to the folder and in its terms.
    let raw: string;
    try {
      raw = await run(cwd, ["diff", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--name-only", "-z", "--no-renames", "--relative", old.head, state.head, "--"], { timeout: 30_000 });
    } catch {
      return null;
    }
    for (const p of raw.split("\0")) if (p) paths.add(p);
  }
  if (paths.size > PATCH_MAX) return null;
  // What git lists depends on .gitignore: a change to one is a new listing.
  for (const p of paths) if (p === ".gitignore" || p.endsWith("/.gitignore")) return null;
  // Nothing differs (another worktree's base, the same files): that graph as is, under this folder's key.
  if (!paths.size && old.head === state.head) return { ...old, key: state.key, dirty: state.dirty };
  const files = new Set(old.files);
  const specs = new Map(old.specs);
  const configs = new Map(old.configs);
  for (const path of paths) {
    const loaded = await loadFile(cwd, path);
    if (!loaded) {
      files.delete(path);
      specs.delete(path);
      configs.delete(path);
      continue;
    }
    files.add(path);
    if (langOf(path)) specs.set(path, { imports: loaded.imports, literals: loaded.literals });
    if (readsConfig(path)) {
      if (loaded.text !== null) configs.set(path, loaded.text);
      else configs.delete(path);
    }
  }
  return assemble(cwd, state, files, specs, configs);
}

/** Remembers `entry` as the folder's view: bounded, and at most `OWN_MAX` views that aren't a shared base. */
function remember(id: string, entry: Entry): void {
  views.delete(id);
  views.set(id, entry);
  while (views.size > VIEW_MAX) views.delete(views.keys().next().value as string);
  const shared = new Set(bases.values());
  let own = 0;
  for (const v of views.values()) if (!shared.has(v)) own++;
  for (const [k, v] of [...views]) {
    if (own <= OWN_MAX) break;
    if (shared.has(v) || k === id) continue;
    views.delete(k);
    own--;
  }
}

/** Keeps `entry` as the base of `baseKey` when there is none, when asked fresh, or when it is clean and the one there isn't. */
function offerBase(baseKey: string, entry: Entry, fresh: boolean): void {
  const there = bases.get(baseKey);
  const keep = there && there !== entry && !fresh && !(entry.dirty.size === 0 && there.dirty.size > 0);
  bases.delete(baseKey);
  bases.set(baseKey, keep ? there : entry);
  while (bases.size > BASE_MAX) bases.delete(bases.keys().next().value as string);
}

/** The folder's graph, the test runners found in it, or why it can't be mapped. Never throws; null outside a repository. */
export async function folderGraph(cwd: string, opts: { run?: typeof git; fresh?: boolean } = {}): Promise<Pick<Entry, "graph" | "runners" | "tooBig" | "files"> | null> {
  const run = opts.run ?? git;
  const id = normPath(cwd);
  if (!opts.fresh) {
    const key = hot.get(cwd);
    const warm = key !== undefined ? views.get(id) : undefined;
    if (warm && warm.key === key) return warm;
  }
  const top = await repoTop(cwd);
  if (!top) return null;
  let state: State;
  try {
    state = await stateOf(cwd, top, run);
  } catch {
    return { graph: null, runners: [], tooBig: { key: tooBigWhy.list, n: 0 }, files: new Set() };
  }
  const hit = views.get(id);
  if (hit && !opts.fresh && hit.key === state.key) {
    remember(id, hit);
    hot.set(cwd, hit.key);
    return hit;
  }
  // One key per repository, whichever of its worktrees asks: the main checkout and every linked one agree.
  const common = (await gitCommonDir(cwd).catch(() => null)) ?? `top:${normPath(top.top)}`;
  const baseKey = `${common}@${state.head}\u0000${top.prefix}`;
  const same = `${id}\u0000${state.key}`;
  let pending = inflight.get(same);
  if (!pending) {
    pending = (async () => {
      let entry: Entry | null = null;
      if (!opts.fresh) {
        const base = bases.get(baseKey);
        // A worktree in the very state the base was built in (every clean checkout of the commit) shares it as is.
        if (base && base.key === state.key) entry = base;
        else if (base) entry = await patch(cwd, base, state, run);
        if (!entry) {
          const old = views.get(id);
          if (old) entry = await patch(cwd, old, state, run);
        }
      }
      entry ??= await build(cwd, state, run);
      offerBase(baseKey, entry, opts.fresh === true);
      remember(id, entry);
      return entry;
    })().finally(() => inflight.delete(same));
    inflight.set(same, pending);
  }
  try {
    const entry = await pending;
    hot.set(cwd, entry.key);
    return entry;
  } catch {
    return { graph: null, runners: [], tooBig: { key: tooBigWhy.list, n: 0 }, files: new Set() };
  }
}

/** 1.27: what the cache holds, for the swarm bench and tests: shared bases, folders, and folders with a graph of their own. */
export function affectedCacheStats(): { bases: number; views: number; own: number } {
  const shared = new Set(bases.values());
  let own = 0;
  for (const v of views.values()) if (!shared.has(v)) own++;
  return { bases: bases.size, views: views.size, own };
}

// ── What changed ───────────────────────────────────────────────────────────────────────────────

/** The changes since `base` (a commit), as paths relative to the folder: tracked ones and files git doesn't track yet. Never throws. */
export async function changesIn(cwd: string, base: string): Promise<Change[]> {
  const top = await repoTop(cwd);
  if (!top) return [];
  try {
    const out: Change[] = [];
    for (const c of await changesSince(cwd, base)) {
      const rel = inside(c.path, top.prefix);
      if (rel !== null) out.push({ status: c.status, path: rel });
    }
    return out;
  } catch {
    return [];
  }
}

/** HEAD in full, or null before the first commit. */
export async function headOf(cwd: string, run: typeof git = git): Promise<string | null> {
  const sha = (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
}

export type Changed = { changes: Change[]; base: string | null; /** A sentence for why there is nothing or why this is narrower than asked. */ note: string | null };

/** The branch's changes: since it forked from the main branch, plus what isn't committed. Without a main branch, only what isn't committed. */
export async function branchChanges(cwd: string): Promise<Changed> {
  const base = await baseRef(cwd);
  const head = base ?? (await headOf(cwd));
  if (!head) return { changes: [], base: null, note: affectedWhy.noCommit };
  return { changes: await changesIn(cwd, head), base: head, note: base ? null : affectedWhy.noMain };
}

/** A list of paths an agent named (relative to the project) as changes: those the folder has are modified, the others deleted. */
export async function pathChanges(cwd: string, paths: readonly string[]): Promise<Change[]> {
  const folder = await folderGraph(cwd);
  return paths.map((raw) => {
    const path = raw.replace(/\\/g, "/");
    return { status: folder?.files.has(path) ? ("M" as const) : ("D" as const), path };
  });
}

// ── The answer ─────────────────────────────────────────────────────────────────────────────────

/** Where an executable is on PATH, with the extensions Windows adds. */
async function onPath(name: string): Promise<boolean> {
  const exts = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").toLowerCase().split(";")] : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) if (await stat(join(dir, name + ext)).then((s) => s.isFile(), () => false)) return true;
  }
  return false;
}

let pythonName: Promise<string> | null = null;

/** What starts Python here: `python`, else `python3`, else (Windows) the `py` launcher. */
export function pythonExe(): Promise<string> {
  pythonName ??= (async () => {
    for (const name of process.platform === "win32" ? ["python", "py"] : ["python", "python3"]) if (await onPath(name)) return name;
    return "python";
  })();
  return pythonName;
}

/** Tests: forget what was found on PATH. */
export function resetPython(): void {
  pythonName = null;
}

/** The commands with the Python this machine has: the shared ones say `python`. */
async function adapt(commands: readonly Command[]): Promise<Command[]> {
  if (!commands.some((c) => c.runner === "pytest")) return [...commands];
  const python = await pythonExe();
  return commands.map((c) => {
    if (c.runner !== "pytest" || c.argv[0] === python) return c;
    const argv = [python, ...c.argv.slice(1)];
    return { ...c, argv, text: argvLine(argv) };
  });
}

/** Which test files reach `changes` (paths relative to the folder), and the command for them. Never throws. */
export async function computeAffected(cwd: string, changes: readonly Change[], opts: { run?: typeof git; fresh?: boolean } = {}): Promise<Answer> {
  const folder = await folderGraph(cwd, opts);
  if (!folder) return { changed: changes.length, tests: [], everything: null, tooBig: null, commands: [], noCommand: null, none: affectedWhy.noGit };
  const answer = answerFor({ graph: folder.graph, tooBig: folder.tooBig, changes, runners: folder.runners });
  return { ...answer, commands: await adapt(answer.commands) };
}

/** Tests. */
export function resetAffected(): void {
  bases.clear();
  views.clear();
  inflight.clear();
  hot.clear();
}

// ── One run in a throwaway copy ────────────────────────────────────────────────────────────────

export type LineRun = { ok: boolean; code: number | null; output: string; ms: number; timedOut: boolean; stopped: boolean };

function killTree(pid: number | undefined, win: boolean): void {
  if (!pid) return;
  if (win) {
    void import("node:child_process")
      .then(({ spawn }) => spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined))
      .catch(() => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

const KEEP = 256 * 1024;
const STOP_WAIT_MS = 2500;

/**
 * Runs one command line in `dir`: its own process tree, stopped whole on a timeout or an abort, the last
 * 256 KB of its output kept. The line is Faro's (`argvLine` over what `commandsFor` made), with every path
 * checked by `safeArg`, so nothing a repository names reaches a shell unquoted.
 */
export async function runLine(dir: string, line: string, opts: { timeoutMs?: number; signal?: AbortSignal; env?: Record<string, string> } = {}): Promise<LineRun> {
  const started = Date.now();
  if (opts.signal?.aborted) return { ok: false, code: null, output: "Stopped.", ms: 0, timedOut: false, stopped: true };
  const { spawn } = await import("node:child_process");
  const win = process.platform === "win32";
  return await new Promise<LineRun>((done) => {
    // A `node --test` started from inside another one (a daemon run under a test runner, or these tests) would report to
    // that parent instead of exiting with its own result, so the copy's run never inherits the parent's test context.
    const { NODE_TEST_CONTEXT: _parent, ...inherited } = process.env;
    const child = spawn(line, { cwd: dir, shell: true, detached: !win, windowsHide: true, env: { ...inherited, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", ...opts.env } });
    let raw = "";
    const add = (chunk: Buffer): void => {
      raw += chunk.toString("utf8");
      if (raw.length > KEEP) raw = raw.slice(-KEEP);
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    let settled = false;
    let stopping = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const finish = (code: number | null, timedOut: boolean, failure?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      opts.signal?.removeEventListener("abort", stop);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const clean = cleanOutput(raw);
      const ok = code === 0 && !timedOut && !failure && !stopping;
      const output = stopping ? "Stopped." : clean.trim() || failure || (ok ? "(no output)" : `Exited with code ${code ?? "?"}`);
      done({ ok, code: stopping ? null : code, output, ms: Date.now() - started, timedOut: timedOut && !stopping, stopped: stopping });
    };
    const timer = setTimeout(() => {
      killTree(child.pid, win);
      finish(null, true);
    }, opts.timeoutMs ?? RUN_TIMEOUT_MS);
    // A stop kills the tree the way a timeout does, then waits a moment for it to go, so the copy can be removed right after.
    const stop = (): void => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      killTree(child.pid, win);
      if (grace) clearTimeout(grace);
      grace = setTimeout(() => finish(null, false), STOP_WAIT_MS);
    };
    opts.signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (error) => finish(null, false, error.message));
    child.on("exit", (code) => {
      if (grace) clearTimeout(grace);
      grace = setTimeout(() => finish(code, false), stopping ? 50 : 500);
    });
    child.on("close", (code) => finish(code, false));
  });
}

export type RunCtx = {
  cwd: string;
  commands: readonly Command[];
  /** What the job is doing now, as a code the client words: "copy", "run". */
  step?: (code: string, n?: number, of?: number) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the run in progress is killed at once. */
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type RunCore = {
  /** Every command passed. */
  ok: boolean;
  timedOut: boolean;
  secs: number;
  /** The last 40 lines of what the failing command (or else the last one) printed, secrets masked. */
  tail: string;
  /** The id of the files it ran on. */
  tree: string | null;
  files: number;
};

const TAIL_LINES = 40;

const halt = (ctx: RunCtx): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

/**
 * Runs `commands` once each, in order, in a copy of the repository: HEAD with every change laid over it, so the
 * files are as they are in your folder (ignored files like .env aren't copied). The copy is always removed.
 * Throws `Stopped` when a Stop was asked.
 */
export async function runAffectedWith(ctx: RunCtx): Promise<RunCore> {
  halt(ctx);
  ctx.step?.("copy");
  const head = await headOf(ctx.cwd);
  if (!head) throw new Error(affectedWhy.noCommit);
  const changes = await changesSince(ctx.cwd, head);
  const sandbox = await createSandbox(ctx.cwd, head);
  const started = Date.now();
  try {
    await sandbox.overlay(overlayOf(changes));
    const tree = await sandbox.tree();
    let ok = true;
    let timedOut = false;
    let failedTail: string | null = null;
    let lastTail = "";
    const limit = ctx.timeoutMs ?? RUN_TIMEOUT_MS;
    let i = 0;
    for (const command of ctx.commands) {
      halt(ctx);
      ctx.step?.("run", ++i, ctx.commands.length);
      if (command.dir && !safeRel(command.dir)) continue;
      const dir = command.dir ? join(sandbox.runDir, ...command.dir.split("/")) : sandbox.runDir;
      const left = limit - (Date.now() - started);
      if (left <= 0) {
        ok = false;
        timedOut = true;
        break;
      }
      // Nothing is fetched: `go test` would download a module or a newer toolchain it is missing; with these it fails instead.
      const env = command.runner === "go" ? { GOPROXY: "off", GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly" } : undefined;
      const r = await runLine(dir, command.text, { timeoutMs: left, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(env ? { env } : {}) });
      if (r.stopped) throw new Stopped();
      // Masked here: what a failing test printed can hold a key.
      lastTail = tailLines(r.output, TAIL_LINES, 300);
      if (!r.ok) {
        ok = false;
        failedTail ??= lastTail;
      }
      if (r.timedOut) timedOut = true;
    }
    return { ok, timedOut, secs: Math.max(1, Math.round((Date.now() - started) / 1000)), tail: failedTail ?? lastTail, tree, files: ctx.commands.reduce((n, c) => n + c.files.length, 0) };
  } finally {
    await sandbox.dispose();
  }
}
