/**
 * Faro 1.16 A, "New problems", over the sandbox in lab.ts. Agents often say "those errors were
 * already there". This runs the repo's own type checker and linters twice, each in a throwaway
 * copy: on the old code (where the branch forked, or the checkpoint before the agent's last turn)
 * and on your files as they are now (the old code with every change laid over it, the way
 * coverage's run and Prove's second run are). shared/problems.ts reads what they print, carries
 * the old lines through the diff and says which problems are new, which are fixed and which were
 * already there. The copies are always removed. Your own files are never written.
 *
 * Which commands: `problems` in the trusted `.faro/config.json` (up to four, each read by every
 * known reader), else what the repo's own files show: tsconfig.json, an ESLint config, ruff,
 * mypy, a pyright config, go.mod, Cargo.toml. The daemon finds them on your folder and shows them
 * before you tap; a client never sends one. Nothing is installed or fetched: every `npx` says
 * `--no-install`, and Go and Cargo are told to stay offline.
 *
 * It starts only from a tap, one run per repository through the lab's gate. A tool that can't run
 * on one side says nothing about what is new: the result is "Couldn't compare", never a guess.
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import {
  chunkCommand,
  compareRuns,
  configuredTools,
  detectProblems,
  lintFiles,
  MAX_PROBLEMS,
  parseMoves,
  problemsMessage,
  problemsVerdict,
  problemsWhy,
  readOutput,
  tsconfigInfo,
  withHunks,
  type FileMove,
  type Problem,
  type ProblemFacts,
  type ProblemsVerdict,
  type ProblemTool,
  type Skipped,
  type SideRun,
  type ToolOutcome,
  type ToolRun,
} from "../shared/problems";
import { problemsRecord, problemsRun, problemsState, problemsStop, problemsTell, type ProblemsResult } from "../shared/problems-contracts";
import { failureTail, overlayOf, type Change } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { git } from "./git";
import { checkpointAlive } from "./guard";
import { baseRef } from "./hardchecks";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, repoTop, type Sandbox } from "./lab";
import { Stopped, changesSince } from "./lab-run";
import { projectConfig } from "./project";
import { fixDepsOf } from "./review-wire";
import { runShell } from "./shell";
import { faroState } from "./state";
import { trustState } from "./trust";

export type ProblemsRecord = ProblemsResult;

/** One tool, on one side, may take this long. */
export const TOOL_TIMEOUT_MS = Math.min(RUN_TIMEOUT_MS, 3 * 60_000);
/** All of a run, both sides, may take this long. */
export const TOTAL_TIMEOUT_MS = 15 * 60_000;
/** More changed files than this aren't copied into a throwaway folder (Prove's limit too). */
const MAX_CHANGES = 2000;
const FRESH_KEPT = 150;
const FIXED_KEPT = 60;
/** How much a tool may print before the end of it is dropped. */
const KEEP_BYTES = 24 * 1024 * 1024;
/** Go and Cargo fetch what they lack unless told not to; Faro fetches nothing. */
const OFFLINE = { GOPROXY: "off", CARGO_NET_OFFLINE: "true" };

// ── The tools ──────────────────────────────────────────────────────────────────────────────────

async function text(path: string, max = 512 * 1024): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const isFile = (path: string): Promise<boolean> => stat(path).then((s) => s.isFile(), () => false);

/** `node_modules/.bin/<name>` in the folder or any folder above it up to the repository's top. */
async function nodeBin(cwd: string, top: string | null, name: string): Promise<boolean> {
  const seen = new Set<string>();
  for (let dir = cwd; ; ) {
    if (seen.has(dir)) return false;
    seen.add(dir);
    for (const file of [name, `${name}.cmd`]) if (await isFile(join(dir, "node_modules", ".bin", file))) return true;
    const up = join(dir, "..");
    if (up === dir || !top || normPath(dir) === normPath(top)) return false;
    dir = up;
  }
}

/** A path that goes on a command line with no quoting, on any shell. */
const BARE = /^[A-Za-z0-9_@.+\\/:-]+$/;
const exeMemo = new Map<string, { at: number; found: boolean }>();
const EXE_MEMO_MS = 15_000;

/**
 * The directories of a PATH value. A Win32 entry may be quoted because it has spaces
 * (`"C:\Program Files\nodejs"`), and the quotes are not part of the path; a quoted root
 * (`"C:\"`) keeps its trailing separator. Splitting respects quotes, so a semicolon inside
 * one entry never starts another. Exported for tests.
 */
export function pathDirs(raw: string, win = process.platform === "win32"): string[] {
  const sep = win ? ";" : delimiter;
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (ch === sep && !quoted) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((dir) => dir.trim()).filter(Boolean);
}

/** Whether a program is on PATH. The answer is kept a few seconds: the panel asks every couple of seconds while a run is under way. */
export async function onPath(name: string): Promise<boolean> {
  const hit = exeMemo.get(name);
  if (hit && Date.now() - hit.at < EXE_MEMO_MS) return hit.found;
  const win = process.platform === "win32";
  const exts = win ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  let found = false;
  for (const dir of pathDirs(process.env.PATH ?? "", win)) {
    for (const ext of exts) {
      if (await isFile(join(dir, `${name}${ext}`))) {
        found = true;
        break;
      }
    }
    if (found) break;
  }
  exeMemo.set(name, { at: Date.now(), found });
  return found;
}

/**
 * The word that starts a program here: a path into the folder's virtual environment (which the copy
 * links in), or its bare name when it is on PATH. Null when it is neither.
 */
async function findExe(cwd: string, top: string | null, name: string, venv: boolean): Promise<string | null> {
  if (venv) {
    const win = process.platform === "win32";
    for (const base of [cwd, top].filter((d): d is string => !!d)) {
      for (const dir of [".venv", "venv"]) {
        const abs = join(base, dir, win ? "Scripts" : "bin", win ? `${name}.exe` : name);
        if (!(await isFile(abs))) continue;
        const rel = relative(cwd, abs);
        if (BARE.test(rel)) return rel;
      }
    }
  }
  return (await onPath(name)) ? name : null;
}

const PYTHON_FILES = ["pyproject.toml", "setup.cfg", "tox.ini", "mypy.ini", ".mypy.ini", "Pipfile"];

/** What the repo's own files say about which tools it uses. Read the way `detectProblems` wants them. */
export async function problemFacts(cwd: string): Promise<ProblemFacts> {
  const names = await readdir(cwd).catch(() => [] as string[]);
  const have = new Set(names);
  const top = (await repoTop(cwd))?.top ?? null;
  const packageJson = have.has("package.json") ? await text(join(cwd, "package.json")) : null;

  let tsconfig: ProblemFacts["tsconfig"] = null;
  if (have.has("tsconfig.json")) {
    const body = await text(join(cwd, "tsconfig.json"));
    if (body !== null) {
      const refs: string[] = [];
      for (const ref of tsconfigInfo(body).refs) if (await isFile(join(cwd, ...ref.split("/")))) refs.push(ref);
      tsconfig = { text: body, refs };
    }
  }

  const python: Array<{ name: string; text: string }> = [];
  const pythonNames = [...PYTHON_FILES.filter((n) => have.has(n)), ...names.filter((n) => /^requirements[\w.-]*\.(?:txt|in)$/i.test(n)).slice(0, 8)];
  const pythonTexts = await Promise.all(
    pythonNames.map(async (name) => {
      const body = await text(join(cwd, name));
      return body === null ? null : { name, text: body };
    }),
  );
  for (const found of pythonTexts) if (found) python.push(found);

  const bins = (await Promise.all(["tsc", "eslint", "pyright"].map(async (name) => ((await nodeBin(cwd, top, name)) ? name : null)))).filter((n): n is string => n !== null);

  const exe: Record<string, string> = {};
  const wanted: Array<[string, boolean, boolean]> = [
    ["ruff", python.length > 0 || have.has("ruff.toml") || have.has(".ruff.toml"), true],
    ["mypy", python.length > 0 || have.has("mypy.ini") || have.has(".mypy.ini"), true],
    ["go", have.has("go.mod"), false],
    ["cargo", have.has("Cargo.toml"), false],
  ];
  // Looking a program up walks PATH and each virtualenv; the four don't wait for one another.
  const exes = await Promise.all(wanted.map(async ([name, needed, venv]) => (needed ? [name, await findExe(cwd, top, name, venv)] as const : null)));
  for (const hit of exes) if (hit && hit[1]) exe[hit[0]] = hit[1];
  return { names, packageJson, tsconfig, python, bins, exe };
}

/**
 * What New problems would run here, and why there is nothing when there isn't. The same rule as the
 * project check: `.faro` files you haven't trusted mean no command at all (a detected one would run
 * something other than what the trust card shows). A trusted config's `problems` beats detection.
 */
export async function problemsSetup(cwd: string): Promise<{ tools: ProblemTool[]; skipped: Skipped[]; why: string | null }> {
  if (!cwd || !isAbsolute(cwd)) return { tools: [], skipped: [], why: problemsWhy.noTools };
  const state = await trustState(cwd);
  if ((state.files.length || state.oversized.length) && !state.trusted) return { tools: [], skipped: [], why: problemsWhy.untrusted };
  const config = await projectConfig(cwd);
  if (config?.problems.length) return { tools: configuredTools(config.problems), skipped: [], why: null };
  const found = detectProblems(await problemFacts(cwd));
  return { tools: found.tools, skipped: found.skipped, why: found.tools.length ? null : problemsWhy.noTools };
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────

export type ProblemsCore = {
  verdict: ProblemsVerdict;
  why: string;
  base: string;
  /** How long the whole run took, in seconds. */
  secs: number;
  tools: ToolOutcome[];
  fresh: Problem[];
  fixed: Problem[];
  kept: number;
  /** The id of the files it ran on (your files now). */
  tree: string | null;
};

export type ProblemsCtx = {
  cwd: string;
  /** The commit to compare with: where the branch forked, or the checkpoint before a turn. */
  base: string;
  tools: readonly ProblemTool[];
  /** What the job is doing now, as a code the client words, with which tool of how many. */
  step?: (code: string, n?: number, of?: number, label?: string) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the run in progress is killed at once instead of being waited for. */
  signal?: AbortSignal;
  toolTimeoutMs?: number;
  totalTimeoutMs?: number;
  /** The changes since `base`, when the caller read them already. */
  changes?: readonly Change[];
};

const halt = (ctx: Pick<ProblemsCtx, "stopped" | "signal">): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

/** Every way a tool may print the copy's folder: as made, and as the system spells it for real. */
async function rootsOf(sandbox: Sandbox): Promise<string[]> {
  const roots = [sandbox.dir, sandbox.repo];
  for (const dir of [sandbox.dir, sandbox.repo]) {
    const real = await realpath(dir).catch(() => "");
    if (real && !roots.includes(real)) roots.push(real);
  }
  return roots;
}

/** One tool, on one side: its commands in the copy, and what it printed read. */
async function runTool(ctx: ProblemsCtx, tool: ProblemTool, sandbox: Sandbox, files: readonly string[], at: { roots: string[]; prefix: string; deadline: number }): Promise<SideRun> {
  const started = Date.now();
  const secs = (): number => Math.max(0, Math.round((Date.now() - started) / 1000));
  const fail = (why: string, tail = ""): SideRun => ({ problems: [], failed: why, secs: secs(), tail });
  const commands = tool.files ? chunkCommand(tool.command, files) : [tool.command];
  // A linter has nothing to lint on this side (every changed file is new, or gone): it has nothing to say.
  if (!commands.length) return { problems: [], failed: null, secs: 0, tail: "" };
  const toolEnd = started + (ctx.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
  const found: Problem[] = [];
  for (const command of commands) {
    halt(ctx);
    const left = Math.min(toolEnd, at.deadline) - Date.now();
    if (left <= 0) return fail(problemsWhy.slow);
    const r = await runShell(sandbox.runDir, command, { timeoutMs: Math.max(1, Math.floor(left)), keep: KEEP_BYTES, tail: KEEP_BYTES, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(tool.offline ? { env: OFFLINE } : {}) });
    if (r.stopped) throw new Stopped();
    const read = readOutput(tool.parser, r, { roots: at.roots, prefix: at.prefix });
    if (!read.ok) return fail(read.why, failureTail(r.output, 600));
    found.push(...read.problems);
    if (found.length > MAX_PROBLEMS) return fail(problemsWhy.tooManyProblems);
  }
  return { problems: found.map((p) => ({ ...p, tool: tool.id })), failed: null, secs: secs(), tail: "" };
}

/** Every tool, in order, on one side. */
async function runSide(ctx: ProblemsCtx, side: "old" | "new", sandbox: Sandbox, files: readonly string[], deadline: number): Promise<SideRun[]> {
  const roots = await rootsOf(sandbox);
  const prefix = relative(sandbox.dir, sandbox.runDir).split(sep).join("/");
  const out: SideRun[] = [];
  for (const [i, tool] of ctx.tools.entries()) {
    halt(ctx);
    ctx.step?.(side === "old" ? "run-old" : "run-new", i + 1, ctx.tools.length, tool.label);
    out.push(await runTool(ctx, tool, sandbox, files, { roots, prefix, deadline }));
  }
  return out;
}

const HASH = /^[0-9a-f]{7,64}$/i;

/**
 * What the change did to the files that had problems on the old code: which were renamed or
 * deleted and, for the rest, which lines moved where. Null when the change can't be read (then lines
 * are matched by nearness only). Only the files that matter are diffed, so a huge change stays small.
 */
async function movesOf(cwd: string, base: string, tree: string | null, runs: readonly ToolRun[]): Promise<FileMove[] | null> {
  if (!tree || !HASH.test(base) || !HASH.test(tree)) return null;
  let moves: FileMove[];
  try {
    moves = parseMoves(await git(cwd, ["diff", "--name-status", "-z", "--find-renames", "--no-color", "--no-ext-diff", base, tree, "--"], { timeout: 60_000 }));
  } catch {
    return null;
  }
  const had = new Set<string>();
  for (const r of runs) if (!r.old.failed) for (const p of r.old.problems) had.add(p.path);
  const wanted = moves.filter((m) => (m.status === "M" || m.status === "R") && had.has(m.from ?? m.path));
  const unsure = new Set<string>();
  const groups: Array<typeof wanted> = [];
  for (let i = 0; i < wanted.length; i += 20) groups.push(wanted.slice(i, i + 20));
  // Up to four of the groups' git reads at a time: they don't wait for one another, and a huge change doesn't start a process per group.
  const diffs: string[] = [];
  for (let i = 0; i < groups.length; i += 4) {
    const batch = groups.slice(i, i + 4);
    diffs.push(
      ...(await Promise.all(
        batch.map(async (group) => {
          const paths = group.flatMap((m) => (m.from ? [m.from, m.path] : [m.path]));
          // The prefixes are named so a git set to `diff.mnemonicPrefix` or `diff.noprefix` reads the same as any other.
          const args = ["--literal-pathspecs", "diff", "-U0", "--find-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, tree, "--", ...paths];
          try {
            return await git(cwd, args, { timeout: 60_000 });
          } catch {
            for (const m of group) unsure.add(m.path);
            return "";
          }
        }),
      )),
    );
  }
  return withHunks(moves, diffs.filter(Boolean).join("\n"), unsure);
}

/** The answer that needs no run, or the one a run couldn't make. */
function answer(base: string, verdict: ProblemsVerdict, why: string, more: Partial<ProblemsCore> = {}): ProblemsCore {
  return { verdict, why, base, secs: 0, tools: [], fresh: [], fixed: [], kept: 0, tree: null, ...more };
}

/**
 * The old code and your files, each in a copy of its own, each tool in each. The tools come from
 * the caller (detected on your folder, never from a client), so a test can bypass trust and a caller can't.
 */
export async function problemsWith(ctx: ProblemsCtx): Promise<ProblemsCore> {
  const base = ctx.base.slice(0, 12);
  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  if (!changes.length) return answer(base, "clean", problemsWhy.noChanges);
  if (changes.length > MAX_CHANGES) return answer(base, "unknown", problemsWhy.tooMany);
  if (!ctx.tools.length) return answer(base, "unknown", problemsWhy.noTools);

  halt(ctx);
  const started = Date.now();
  const deadline = started + (ctx.totalTimeoutMs ?? TOTAL_TIMEOUT_MS);
  const lint = lintFiles(changes, (await repoTop(ctx.cwd))?.prefix ?? "");

  // The old code, as it was.
  ctx.step?.("copy-old");
  let before: SideRun[];
  const old = await createSandbox(ctx.cwd, ctx.base);
  try {
    before = await runSide(ctx, "old", old, lint.old, deadline);
  } finally {
    await old.dispose();
  }

  // Your files as they are: the old code with every change laid over it.
  halt(ctx);
  ctx.step?.("copy-new");
  let after: SideRun[];
  let tree: string | null = null;
  const now = await createSandbox(ctx.cwd, ctx.base);
  try {
    await now.overlay(overlayOf(changes));
    // Its id is taken before anything runs, so what a tool writes into the copy isn't in it.
    tree = await now.tree();
    after = await runSide(ctx, "new", now, lint.now, deadline);
  } finally {
    await now.dispose();
  }

  halt(ctx);
  ctx.step?.("read");
  const runs: ToolRun[] = ctx.tools.map((t, i) => ({ id: t.id, label: t.label, command: t.command, source: t.source, old: before[i]!, now: after[i]! }));
  const moves = await movesOf(ctx.cwd, ctx.base, tree, runs);
  const compared = compareRuns(runs, moves);
  const { verdict, why } = problemsVerdict({ fresh: compared.fresh.length, tools: compared.tools });
  return { verdict, why, base, secs: Math.max(1, Math.round((Date.now() - started) / 1000)), ...compared, tree };
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "problemsResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last compared. */
export function noteProblems(cwd: string, record: ProblemsRecord): void {
  const all = stored();
  all[normPath(cwd)] = record;
  const keys = Object.keys(all);
  if (keys.length > FOLDERS_KEPT) {
    const at = (key: string): string => String((all[key] as { at?: unknown } | undefined)?.at ?? "");
    for (const key of keys.sort((a, b) => (at(a) < at(b) ? -1 : 1)).slice(0, keys.length - FOLDERS_KEPT)) delete all[key];
  }
  faroState.set(RESULTS_KEY, JSON.parse(JSON.stringify(all)));
}

/**
 * The last result for a folder, with `tree`: the id of the files it ran on (`treeOf` in lab.ts). The
 * result is about those files; compare `tree` with `treeOf(cwd)` to know whether they are still the
 * ones. `verdict` is "clean" (no new problems), "new" (`freshTotal` of them, listed in `fresh`) or
 * "unknown" (a tool couldn't run on one side); `fixedTotal` and `kept` say what is gone and what was already there.
 */
export function latestProblems(cwd: string): ProblemsRecord | null {
  const parsed = problemsRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; scope: "turn" | "branch"; step: { code: string; n: number; of: number; label: string }; stopRequested: boolean; abort: AbortController };

export type ProblemsDeps = {
  /** The lab's gate, so a run here and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type ProblemsWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

const item = (p: Problem) => ({
  path: redactSecrets(p.path).slice(0, 400),
  line: Math.max(1, p.line),
  ...(p.col ? { col: p.col } : {}),
  ...(p.code ? { code: p.code.slice(0, 60) } : {}),
  severity: p.severity,
  message: redactSecrets(p.message).slice(0, 300),
  ...(p.tool ? { tool: p.tool.slice(0, 120) } : {}),
});

export function registerProblems(server: PluginServerContext, deps: ProblemsDeps = {}): ProblemsWire {
  const gate = deps.gate ?? new LabGate(1);
  const jobs = new Map<string, Job>();
  let disposed = false;

  type Snap = { status?: string; metadata?: Record<string, unknown> | null };
  const read = async (paseo: PaseoApi, agentId: string): Promise<Snap | null> => ((await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined) ?? null;

  /** The turns Faro kept for this folder that are still on disk (a restore marks the rest). */
  const keptTurns = (meta: Record<string, unknown> | null | undefined, cwd: string): RingEntry[] => readRing(meta).filter((e) => !e.r && normPath(e.cwd) === normPath(cwd));

  type From = { base: string; turn: number | null };

  /** Where the old code is: the checkpoint before the lead's last turn, or where the branch forked. A string says why there is none. */
  const findFrom = async (paseo: PaseoApi, cwd: string, agentId: string | null, scope: "turn" | "branch"): Promise<From | string> => {
    if (scope === "turn") {
      if (agentId) {
        const e = keptTurns((await read(paseo, agentId))?.metadata, cwd).at(-1);
        if (e && (await checkpointAlive({ at: e.at, head: e.head, stash: e.stash, cwd: e.cwd, branch: e.branch }))) return { base: e.stash ?? e.head, turn: e.n };
      }
      return problemsWhy.noTurn;
    }
    const base = await baseRef(cwd);
    return base ? { base, turn: null } : problemsWhy.noMain;
  };

  /** Runs `work` as the folder's job: one per repository through the lab's gate, polled by the panel. */
  const start = async (cwd: string, scope: "turn" | "branch", work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already comparing here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), scope, step: { code: "copy-old", n: 0, of: 0, label: "" }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: problems:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Running your checks on the old code and on your files, in throwaway copies. Your files aren't touched." };
  };

  /** A result, kept within the card's own limits so a long path or message can't make it unreadable. */
  const keep = (cwd: string, o: { scope: "turn" | "branch"; from: From | null; at: string }, core: ProblemsCore): void => {
    const record: ProblemsRecord = {
      at: o.at,
      scope: o.scope,
      turn: o.from?.turn ?? null,
      base: core.base,
      verdict: core.verdict,
      why: core.why.slice(0, 400),
      secs: core.secs,
      tools: core.tools.slice(0, 8).map((t) => ({
        id: t.id.slice(0, 120),
        label: t.label.slice(0, 80),
        command: redactSecrets(t.command).slice(0, 400),
        source: t.source.slice(0, 200),
        status: t.status,
        side: t.side,
        why: t.why.slice(0, 400),
        tail: redactSecrets(t.tail).slice(0, 800),
        base: t.base,
        now: t.now,
        fresh: t.fresh,
        fixed: t.fixed,
        kept: t.kept,
        secs: t.secs,
      })),
      fresh: core.fresh.slice(0, FRESH_KEPT).map(item),
      freshTotal: core.fresh.length,
      fixed: core.fixed.slice(0, FIXED_KEPT).map(item),
      fixedTotal: core.fixed.length,
      kept: core.kept,
      tree: core.tree,
      canTell: false,
    };
    record.canTell = problemsMessage(record) !== null;
    try {
      noteProblems(cwd, problemsRecord.parse(record));
    } catch (error) {
      console.error("Faro: problems result:", error);
    }
  };

  const ctxOf = (cwd: string, job: Job) => ({
    cwd,
    step: (code: string, n = 0, of = 0, label = "") => void (job.step = { code, n, of, label }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the tool in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  server.handle(problemsRun, async ({ cwd, agentId, scope }, { paseo }) => {
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    // You tapped Compare with the tools in view on the Checks tab: they are found again here, on the daemon.
    const { tools, why } = await problemsSetup(cwd).catch(() => ({ tools: [] as ProblemTool[], why: problemsWhy.noTools as string | null }));
    if (!tools.length) return { ok: false, message: why ?? problemsWhy.noTools };
    const from = await findFrom(paseo, cwd, agentId ?? null, scope);
    if (typeof from === "string") return { ok: false, message: from };
    return start(cwd, scope, async (job) => {
      const meta = { scope, from, at: new Date().toISOString() };
      try {
        keep(cwd, meta, await problemsWith({ ...ctxOf(cwd, job), tools, base: from.base }));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, meta, answer("", "unknown", `Faro couldn't finish: ${firstLine(error) || problemsWhy.noCopy}`));
        throw error;
      }
    });
  });

  server.handle(problemsStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The tool in progress is killed now, its copy removed, and the run ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(problemsState, async ({ cwd, agentId }, { paseo }) => {
    const found = await problemsSetup(cwd).catch(() => ({ tools: [] as ProblemTool[], skipped: [] as Skipped[], why: problemsWhy.noTools as string | null }));
    const snap = agentId ? await read(paseo, agentId) : null;
    const job = jobs.get(normPath(cwd)) ?? null;
    return {
      tools: found.tools.map((t) => ({ id: t.id, label: t.label, command: t.command, source: t.source, files: t.files, recompiles: t.recompiles })),
      skipped: found.skipped,
      why: found.tools.length ? null : found.why,
      turns: snap ? keptTurns(snap.metadata, cwd).length : 0,
      job: job ? { startedAt: job.startedAt, scope: job.scope, step: job.step, stopping: job.stopRequested } : null,
      result: latestProblems(cwd),
    };
  });

  // Tell the agent: the new problems, sent now or queued for the end of its turn, once.
  server.handle(problemsTell, async ({ cwd, agentId }, { paseo }) => {
    const result = latestProblems(cwd);
    if (!result) return { ok: false, message: "There is no result to send.", queued: false };
    const text = problemsMessage(result);
    if (!text) return { ok: false, message: "This result has nothing to tell the agent.", queued: false };
    // Through the same send and queue Fix and the lab's Tell use.
    const via = fixDepsOf(paseo);
    const message = redactSecrets(text);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  return {
    dispose() {
      disposed = true;
      for (const job of jobs.values()) {
        job.stopRequested = true;
        job.abort.abort();
      }
    },
  };
}
