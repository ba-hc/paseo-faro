/**
 * Faro 1.18 A, "Faster or slower", over the sandbox in lab.ts. Agents change code that used to be fast,
 * and no test says so. This runs the repo's benchmarks on the old code (where the branch forked, or the
 * checkpoint before the agent's last turn) and on your files as they are now (the old code with every
 * change laid over it, the way coverage's run and "New problems" do), each in a throwaway copy that is
 * kept for the whole run, and shared/bench.ts says which benchmarks got slower, which got faster and
 * which stayed the same, with the noise taken into account. Both copies are always removed. Your own
 * files are never written.
 *
 * How it measures: one untimed run in each copy first (it warms the caches, shows the command works on
 * both sides, and says how its output is read), then rounds of old, new, new, old, so that a computer
 * that speeds up or slows down during a round does it to both sides. Each run adds one timing of each
 * benchmark to its side. Rounds are 5 unless the config says otherwise (3 to 15), a run may take 5
 * minutes, and all the runs together 15 (counted from when both copies are ready): when the limit comes,
 * the rounds already done are kept and a round that was cut short is dropped, since it wouldn't be balanced. A command that fails on either side claims
 * nothing, and says which.
 *
 * Which command: `bench` in the trusted `.faro/config.json` (its output is read as Go, criterion or
 * JSON when it looks like one, else the whole command is timed), else what the repo's own files show:
 * Go benchmarks, criterion, pytest-benchmark, vitest bench, or a package.json `bench` script, each with
 * Faro's own fixed argv. The daemon finds it on your folder and shows it before you tap; a client never
 * sends one. Nothing is installed or fetched: every `npx` says `--no-install`, and Go and Cargo are told
 * to stay offline. It starts only from a tap, one job per repository through the lab's gate.
 */
import { lstat, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import {
  benchTell,
  benchWhy,
  compareSeries,
  countRows,
  detectBench,
  configSetup,
  addSamples,
  newSeries,
  parseBenchOutput,
  rowsVerdict,
  samplesOf,
  type BenchCounts,
  type BenchFacts,
  type BenchFormat,
  type BenchRow,
  type BenchSample,
  type BenchSetup,
  type BenchSkipped,
  type BenchVerdict,
} from "../shared/bench";
import { benchRecord, benchRun, benchState, benchStop, benchTell as benchTellRpc, type BenchResult } from "../shared/bench-contracts";
import { failureTail, overlayOf, safeRel, type Change } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { git } from "./git";
import { checkpointAlive } from "./guard";
import { baseRef } from "./hardchecks";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, repoTop, treeOf, type Sandbox } from "./lab";
import { Stopped, changesSince } from "./lab-run";
import { projectConfig } from "./project";
import { fixDepsOf } from "./review-wire";
import { runShell } from "./shell";
import { faroState } from "./state";
import { trustState } from "./trust";

export type BenchRecord = BenchResult;

/** One run of the command may take this long: the lab's limit. */
export const RUN_LIMIT_MS = RUN_TIMEOUT_MS;
/** All the runs of a job, both sides, may take this long, counted from when both copies are ready. */
export const TOTAL_TIMEOUT_MS = 15 * 60_000;
/** More changed files than this aren't copied into a throwaway folder (coverage's and Prove's limit too). */
const MAX_CHANGES = 2000;
const ROWS_KEPT = 200;
const NAMES_KEPT = 20;
/** How much a command may print before the start of it is dropped. */
const KEEP_BYTES = 8 * 1024 * 1024;
/** What a JSON file a command writes may weigh. */
const FILE_MAX = 32 * 1024 * 1024;
/** Go and Cargo fetch what they lack unless told not to; Faro fetches nothing. */
const OFFLINE = { GOPROXY: "off", CARGO_NET_OFFLINE: "true" };

const halt = (ctx: { stopped?: () => boolean; signal?: AbortSignal }): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

// ── The command ────────────────────────────────────────────────────────────────────────────────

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
const isDir = (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);

/** The files git knows in the folder (tracked, and untracked that it doesn't ignore) that match, relative to the folder. */
async function listed(cwd: string, patterns: readonly string[]): Promise<string[]> {
  try {
    const out = await git(cwd, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns], { timeout: 15_000 });
    return out.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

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

/** Whether a program is on PATH. The answer is kept a few seconds: the panel asks every couple of seconds while a job is under way. */
async function onPath(name: string): Promise<boolean> {
  const hit = exeMemo.get(name);
  if (hit && Date.now() - hit.at < EXE_MEMO_MS) return hit.found;
  const win = process.platform === "win32";
  const exts = win ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""];
  let found = false;
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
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

/** What starts pytest here: the folder's virtual environment (which the copy links in), `pytest`, or a Python on PATH with `-m pytest`. */
async function pytestCommand(cwd: string, top: string | null): Promise<string | null> {
  const win = process.platform === "win32";
  for (const base of [cwd, top].filter((d): d is string => !!d)) {
    for (const dir of [".venv", "venv"]) {
      const abs = join(base, dir, win ? "Scripts" : "bin", win ? "python.exe" : "python");
      if (!(await isFile(abs))) continue;
      const rel = relative(cwd, abs);
      if (BARE.test(rel)) return `${rel} -m pytest`;
    }
  }
  if (await onPath("pytest")) return "pytest";
  for (const python of win ? ["python", "py"] : ["python3", "python"]) if (await onPath(python)) return `${python} -m pytest`;
  return null;
}

const PYTHON_FILES = ["pyproject.toml", "setup.cfg", "tox.ini", "Pipfile"];
const GO_BENCHMARK = /^func Benchmark(?![a-z])\w*\s*\(\s*\w+\s+\*testing\.B\s*\)/m;

/** What the repo's own files say about its benchmarks. Read the way `detectBench` wants them. */
export async function benchFacts(cwd: string): Promise<BenchFacts> {
  const names = await readdir(cwd).catch(() => [] as string[]);
  const have = new Set(names);
  const top = (await repoTop(cwd))?.top ?? null;
  const packageJson = have.has("package.json") ? await text(join(cwd, "package.json")) : null;

  // A monorepo's lockfile is at the top, not in the package's folder.
  const lockfilesIn = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]) if (await isFile(join(dir, name))) found.push(name);
    return found;
  };
  let lockfiles = await lockfilesIn(cwd);
  if (!lockfiles.length && top && normPath(top) !== normPath(cwd)) lockfiles = await lockfilesIn(top);

  let goBenchmarks = false;
  if ((await isFile(join(cwd, "go.mod"))) || (top && (await isFile(join(top, "go.mod"))))) {
    for (const rel of (await listed(cwd, ["*_test.go"])).slice(0, 400)) {
      const body = await text(join(cwd, ...rel.split("/")), 256 * 1024);
      if (body && GO_BENCHMARK.test(body)) {
        goBenchmarks = true;
        break;
      }
    }
  }

  const cargoToml = have.has("Cargo.toml") ? await text(join(cwd, "Cargo.toml")) : null;
  const benchesDir = have.has("benches") && (await isDir(join(cwd, "benches")));

  const python: Array<{ name: string; text: string }> = [];
  for (const name of [...PYTHON_FILES.filter((n) => have.has(n)), ...names.filter((n) => /^requirements[\w.-]*\.(?:txt|in)$/i.test(n)).slice(0, 8)]) {
    const body = await text(join(cwd, name));
    if (body !== null) python.push({ name, text: body });
  }

  const benchFiles = packageJson ? (await listed(cwd, ["*.bench.*"])).length > 0 : false;
  const bins: string[] = [];
  if (packageJson && (await nodeBin(cwd, top, "vitest"))) bins.push("vitest");

  const exe: NonNullable<BenchFacts["exe"]> = {};
  if (goBenchmarks) exe.go = await onPath("go");
  if (cargoToml && benchesDir) exe.cargo = await onPath("cargo");
  if (python.some((p) => /pytest[-_.]benchmark/i.test(p.text))) exe.pytest = await pytestCommand(cwd, top);
  return { packageJson, lockfiles, goBenchmarks, cargoToml, benchesDir, python, benchFiles, bins, exe };
}

export type BenchSetupAnswer = { setup: BenchSetup | null; also: Array<{ command: string; source: string }>; skipped: BenchSkipped[]; why: string | null };

/**
 * What Compare would run here, and why there is nothing when there isn't. The same rule as the project
 * check, coverage and Build size: `.faro` files you haven't trusted mean no command at all (a detected
 * one would run something other than what the trust card shows). A trusted config's `bench` beats
 * detection, and a `bench` the config has but Faro refused means nothing runs. Nothing is guessed.
 */
export async function benchSetup(cwd: string): Promise<BenchSetupAnswer> {
  const none = (why: string, skipped: BenchSkipped[] = []): BenchSetupAnswer => ({ setup: null, also: [], skipped, why });
  if (!cwd || !isAbsolute(cwd)) return none(benchWhy.noBench);
  const state = await trustState(cwd);
  if ((state.files.length || state.oversized.length) && !state.trusted) return none(benchWhy.untrusted);
  const config = await projectConfig(cwd);
  if (config?.bench) return { setup: configSetup(config.bench), also: [], skipped: [], why: null };
  if (config?.refused.some((r) => r.startsWith("bench."))) return none(benchWhy.badConfig);
  const found = detectBench(await benchFacts(cwd));
  const [first, ...rest] = found.setups;
  if (!first) return none(benchWhy.noBench, found.skipped);
  return { setup: first, also: rest.slice(0, 5).map((s) => ({ command: s.command, source: s.source })), skipped: found.skipped, why: null };
}

// ── One run ────────────────────────────────────────────────────────────────────────────────────

export type BenchCtx = {
  cwd: string;
  /** The commit to compare with: where the branch forked, or the checkpoint before a turn. */
  base: string;
  /** What runs, found on your folder, never sent by a client. */
  setup: BenchSetup;
  /** What the job is doing now, as a code the client words: copy-old, copy-new, warm-old, warm-new, round (n of), read. */
  step?: (code: string, n?: number, of?: number) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the run in progress is killed at once instead of being waited for. */
  signal?: AbortSignal;
  /** Each run's time limit, and the whole job's. */
  runTimeoutMs?: number;
  totalTimeoutMs?: number;
  /** The changes since `base`, when the caller read them already. */
  changes?: readonly Change[];
};

type Exec = { ok: true; run: { output: string; file: string | null; ms: number } } | { ok: false; kind: "failed" | "slow" | "cap"; tail: string };

/** Where the copy was, in what the command printed, as `<copy>`: the lines say what failed, not where Faro put the copy. */
async function withoutCopy(output: string, dirs: readonly string[]): Promise<string> {
  const forms = new Set<string>();
  for (const dir of dirs) {
    const real = await realpath(dir).catch(() => "");
    for (const d of [dir, real]) {
      if (d.length < 4) continue;
      forms.add(d);
      forms.add(d.replace(/\\/g, "/"));
      forms.add(d.replace(/\//g, "\\"));
    }
  }
  let out = output;
  // The longest first: the folder it ran in is inside the copy's.
  for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), process.platform === "win32" ? "gi" : "g"), "<copy>");
  return out;
}

/** The command once in a copy, with its output (and the JSON file it was told to write). A Stop throws `Stopped`. */
async function execIn(ctx: BenchCtx, sandbox: Sandbox, deadline: number): Promise<Exec> {
  halt(ctx);
  // Only a path inside the folder the command runs in: setup comes from the daemon, but a report
  // path that climbs out would make `rm` and `readFile` touch the wrong file.
  const file = ctx.setup.file && safeRel(ctx.setup.file) ? ctx.setup.file : null;
  // A file left by an earlier run would be read as this one's.
  if (file) await rm(join(sandbox.runDir, file), { force: true }).catch(() => undefined);
  const left = deadline - Date.now();
  const limit = ctx.runTimeoutMs ?? RUN_LIMIT_MS;
  if (left <= 0) return { ok: false, kind: "cap", tail: "" };
  const r = await runShell(sandbox.runDir, ctx.setup.command, { timeoutMs: Math.max(1, Math.min(limit, left)), env: OFFLINE, keep: KEEP_BYTES, tail: KEEP_BYTES, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  if (r.stopped) throw new Stopped();
  // A run that was cut at the job's own limit isn't a slow command: the time was up.
  if (r.timedOut) return { ok: false, kind: left <= limit ? "cap" : "slow", tail: "" };
  if (!r.ok) return { ok: false, kind: "failed", tail: await withoutCopy(failureTail(r.output), [sandbox.runDir, sandbox.dir]) };
  // lstat: a report the command left as a link is not read: it could point out of the copy.
  const info = file ? await lstat(join(sandbox.runDir, file)).catch(() => null) : null;
  const body = file && info?.isFile() && info.size <= FILE_MAX ? await readFile(join(sandbox.runDir, file), "utf8").catch(() => null) : null;
  return { ok: true, run: { output: r.output, file: body, ms: r.ms } };
}

// ── The comparison ─────────────────────────────────────────────────────────────────────────────

export type BenchCore = {
  verdict: BenchVerdict;
  why: string;
  /** The commit the old code was read from (12 characters). */
  base: string;
  format: BenchFormat;
  rounds: { done: number; planned: number };
  endedEarly: boolean;
  /** How long the whole job took, in seconds. */
  secs: number;
  /** The benchmarks both sides have, the slower first. */
  benchmarks: BenchRow[];
  counts: BenchCounts;
  added: string[];
  removed: string[];
  failedOn: "old" | "now" | null;
  tail: string;
  /** The id of the files it ran on (your files). */
  tree: string | null;
};

const zero = (): BenchCounts => ({ slower: 0, faster: 0, same: 0, noisy: 0 });

const FAILED = {
  old: { failed: benchWhy.oldFailed, slow: benchWhy.oldSlow },
  now: { failed: benchWhy.nowFailed, slow: benchWhy.nowSlow },
} as const;

const namesOf = (samples: readonly BenchSample[]): Set<string> => new Set(samples.map((s) => s.name));

/**
 * The old code and your files, each in a copy of its own, both kept until the job is done. The setup
 * is the caller's (found on your folder, never from a client), so a test can bypass trust and a caller
 * can't. A command that fails on either side, or prints no benchmarks to compare, says so and claims nothing.
 */
export async function benchWith(ctx: BenchCtx): Promise<BenchCore> {
  const base = ctx.base.slice(0, 12);
  const started = Date.now();
  const planned = ctx.setup.rounds;
  const answer = (verdict: BenchVerdict, why: string, more: Partial<BenchCore> = {}): BenchCore => ({ verdict, why, base, format: "whole", rounds: { done: 0, planned }, endedEarly: false, secs: Math.max(1, Math.round((Date.now() - started) / 1000)), benchmarks: [], counts: zero(), added: [], removed: [], failedOn: null, tail: "", tree: null, ...more });
  halt(ctx);
  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  if (!changes.length) return answer("same", benchWhy.noChanges, { tree: await treeOf(ctx.cwd) });
  if (changes.length > MAX_CHANGES) return answer("failed", benchWhy.tooMany);

  // The old code, as it was; it stays until the end, because the two sides take turns.
  ctx.step?.("copy-old");
  const old = await createSandbox(ctx.cwd, ctx.base);
  try {
    // Your files as they are: the old code with every change laid over it.
    halt(ctx);
    ctx.step?.("copy-new");
    const now = await createSandbox(ctx.cwd, ctx.base);
    try {
      await now.overlay(overlayOf(changes));
      // Its id is taken before anything runs, so what the command writes into the copy isn't in it.
      const tree = await now.tree();
      return await measure(ctx, old, now, { answer: (verdict, why, more) => answer(verdict, why, { tree, ...more }), budgetMs: ctx.totalTimeoutMs ?? TOTAL_TIMEOUT_MS, planned });
    } finally {
      await now.dispose();
    }
  } finally {
    await old.dispose();
  }
}

type Measure = { answer: (verdict: BenchVerdict, why: string, more?: Partial<BenchCore>) => BenchCore; budgetMs: number; planned: number };

async function measure(ctx: BenchCtx, old: Sandbox, now: Sandbox, at: Measure): Promise<BenchCore> {
  const { setup } = ctx;
  const sides = { old, now } as const;
  // The time for the runs starts now, with both copies made: how long a copy takes depends on the repo, not on the code.
  const deadline = Date.now() + at.budgetMs;
  const failed = (side: "old" | "now", e: Extract<Exec, { ok: false }>): BenchCore => (e.kind === "cap" ? at.answer("stopped", benchWhy.timeUp) : at.answer("failed", FAILED[side][e.kind], { failedOn: side, tail: e.tail }));

  // One run in each copy that isn't timed: the caches are warm, the command is known to work on both
  // sides, and what the old side printed says how to read it.
  ctx.step?.("warm-old");
  const coldOld = await execIn(ctx, old, deadline);
  if (!coldOld.ok) return failed("old", coldOld);
  ctx.step?.("warm-new");
  const coldNow = await execIn(ctx, now, deadline);
  if (!coldNow.ok) return failed("now", coldNow);
  const format: BenchFormat = setup.format === "auto" ? (parseBenchOutput(coldOld.run.output)?.format ?? "whole") : setup.format;
  const warmOld = samplesOf(format, coldOld.run, setup.label);
  const warmNow = samplesOf(format, coldNow.run, setup.label);
  const [oldNames, nowNames] = [namesOf(warmOld), namesOf(warmNow)];
  const only = (a: Set<string>, b: Set<string>): string[] => [...a].filter((n) => !b.has(n)).sort();
  const names = { added: only(nowNames, oldNames), removed: only(oldNames, nowNames) };
  if (!warmOld.length || !warmNow.length) return at.answer("no-benchmarks", !warmOld.length && !warmNow.length ? benchWhy.noneBoth : !warmOld.length ? benchWhy.noneOld : benchWhy.noneNow, { format, ...names });
  if (!warmOld.some((s) => nowNames.has(s.name))) return at.answer("no-benchmarks", benchWhy.noneShared, { format, ...names });

  // Two rounds are the least that say anything. When the time left after the untimed runs can't hold them, say so now, instead of spending
  // the time on a first round and having nothing to show for it. (The untimed runs were cold, so this leans to caution.)
  const round = 1.5 * (coldOld.run.ms + coldNow.run.ms);
  if (deadline - Date.now() < 2 * round * 1.1 && at.planned >= 2) return at.answer("stopped", benchWhy.tooSlow, { format, ...names });

  const timedOld = newSeries();
  const timedNow = newSeries();
  let done = 0;
  let endedEarly = false;
  let lastRoundMs = 0;
  for (let n = 1; n <= at.planned; n++) {
    // Another round only when it would fit before the limit: the first is guessed from the untimed runs
    // (which were cold), the rest from the round before.
    const need = n === 1 ? round : lastRoundMs;
    if (deadline - Date.now() < need * 1.1) {
      endedEarly = true;
      break;
    }
    halt(ctx);
    ctx.step?.("round", n, at.planned);
    const began = Date.now();
    const got: Array<{ side: "old" | "now"; samples: BenchSample[] }> = [];
    // Old, new, new, old: a steady drift in the computer's speed costs both sides the same.
    for (const side of ["old", "now", "now", "old"] as const) {
      const e = await execIn(ctx, sides[side], deadline);
      if (!e.ok) {
        if (e.kind !== "cap") return failed(side, e);
        endedEarly = true;
        break;
      }
      got.push({ side, samples: samplesOf(format, e.run, setup.label) });
    }
    // A round the limit cut short has more of one side than the other: it isn't used.
    if (endedEarly) break;
    for (const { side, samples } of got) addSamples(side === "old" ? timedOld : timedNow, samples);
    done++;
    lastRoundMs = Date.now() - began;
  }
  const rounds = { done, planned: at.planned };
  // Two rounds give 4 timings a side; one gives 2, which says nothing.
  if (done < 2 && endedEarly) return at.answer("stopped", benchWhy.timeUp, { format, rounds, endedEarly, ...names });

  ctx.step?.("read");
  const compared = compareSeries(timedOld, timedNow, setup.minChange);
  const counts = countRows(compared.rows);
  const verdict = rowsVerdict(counts);
  const why = verdict === "no-benchmarks" ? benchWhy.noneShared : benchWhy[verdict];
  return at.answer(verdict, why, { format, rounds, endedEarly, benchmarks: compared.rows, counts, added: compared.added, removed: compared.removed });
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "benchResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last compared. */
export function noteBench(cwd: string, record: BenchRecord): void {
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
 * ones. For a "Checked by Faro" line: `verdict` is "slower", "faster", "same", "noisy", "failed",
 * "no-benchmarks" or "stopped", `counts` how many benchmarks of each kind, `benchmarks` the rows (the
 * slower ones first), and `benchSummary(record)` in shared/bench.ts is the line, or null when the
 * result proves nothing (then there is no line to show).
 */
export function latestBench(cwd: string): BenchRecord | null {
  const parsed = benchRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; scope: "turn" | "branch"; setup: BenchSetup; step: { code: string; n: number; of: number }; stopRequested: boolean; abort: AbortController };

export type BenchDeps = {
  /** The lab's gate, so a job here and a lab job share its limits. Without one, one job at a time. */
  gate?: LabGate;
};

export type BenchWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerBench(server: PluginServerContext, deps: BenchDeps = {}): BenchWire {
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
      return benchWhy.noTurn;
    }
    const base = await baseRef(cwd);
    return base ? { base, turn: null } : benchWhy.noMain;
  };

  /** Runs `work` as the folder's job: one per repository through the lab's gate, polled by the panel. */
  const start = async (cwd: string, scope: "turn" | "branch", setup: BenchSetup, work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already timing benchmarks here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), scope, setup, step: { code: "copy-old", n: 0, of: 0 }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: bench:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Timing your benchmarks on the old code and on your files, in throwaway copies. Your files aren't touched." };
  };

  /** A result, kept within the card's own limits so a long name or command can't make it unreadable. */
  const keep = (cwd: string, o: { setup: BenchSetup; scope: "turn" | "branch"; from: From | null; at: string }, core: BenchCore): void => {
    const names = (list: readonly string[]): string[] => list.slice(0, NAMES_KEPT).map((n) => redactSecrets(n).slice(0, 200));
    const record: BenchRecord = {
      at: o.at,
      scope: o.scope,
      turn: o.from?.turn ?? null,
      base: core.base,
      command: redactSecrets(o.setup.command).slice(0, 400),
      source: o.setup.source.slice(0, 200),
      format: core.format,
      verdict: core.verdict,
      why: core.why.slice(0, 400),
      minChange: o.setup.minChange,
      rounds: core.rounds,
      endedEarly: core.endedEarly,
      secs: core.secs,
      benchmarks: core.benchmarks.slice(0, ROWS_KEPT).map((row) => ({ ...row, name: redactSecrets(row.name).slice(0, 200) })),
      total: core.benchmarks.length,
      counts: core.counts,
      added: names(core.added),
      addedTotal: core.added.length,
      removed: names(core.removed),
      removedTotal: core.removed.length,
      failedOn: core.failedOn,
      tail: redactSecrets(core.tail).slice(0, 3000),
      tree: core.tree,
      canTell: false,
    };
    record.canTell = benchTell(record) !== null;
    try {
      noteBench(cwd, benchRecord.parse(record));
    } catch (error) {
      console.error("Faro: bench result:", error);
    }
  };

  const ctxOf = (cwd: string, job: Job) => ({
    cwd,
    step: (code: string, n = 0, of = 0) => void (job.step = { code, n, of }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the command in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  server.handle(benchRun, async ({ cwd, agentId, scope }, { paseo }) => {
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    // You tapped Compare with the command in view on the Checks tab: it is found again here, on the daemon.
    const { setup, why } = await benchSetup(cwd).catch(() => ({ setup: null as BenchSetup | null, why: benchWhy.noBench as string | null }));
    if (!setup) return { ok: false, message: why ?? benchWhy.noBench };
    const from = await findFrom(paseo, cwd, agentId ?? null, scope);
    if (typeof from === "string") return { ok: false, message: from };
    return start(cwd, scope, setup, async (job) => {
      const meta = { setup, scope, from, at: new Date().toISOString() };
      try {
        keep(cwd, meta, await benchWith({ ...ctxOf(cwd, job), setup, base: from.base }));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, meta, { verdict: "failed", why: `Faro couldn't finish: ${firstLine(error) || benchWhy.noCopy}`, base: from.base.slice(0, 12), format: "whole", rounds: { done: 0, planned: setup.rounds }, endedEarly: false, secs: 0, benchmarks: [], counts: zero(), added: [], removed: [], failedOn: null, tail: "", tree: null });
        throw error;
      }
    });
  });

  server.handle(benchStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The command in progress is killed now (its whole process tree), the copies removed, and the job ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(benchState, async ({ cwd, agentId }, { paseo }) => {
    const job = jobs.get(normPath(cwd)) ?? null;
    // While it runs, what is running is what is shown: the repo isn't read again every couple of seconds.
    const found: BenchSetupAnswer = job ? { setup: job.setup, also: [], skipped: [], why: null } : await benchSetup(cwd).catch(() => ({ setup: null, also: [], skipped: [], why: benchWhy.noBench as string | null }));
    const snap = agentId ? await read(paseo, agentId) : null;
    return {
      setup: found.setup ? { command: found.setup.command, format: found.setup.format, source: found.setup.source, rounds: found.setup.rounds, minChange: found.setup.minChange } : null,
      also: found.also,
      skipped: found.skipped,
      why: found.setup ? null : found.why,
      turns: snap ? keptTurns(snap.metadata, cwd).length : 0,
      job: job ? { startedAt: job.startedAt, scope: job.scope, step: job.step, stopping: job.stopRequested } : null,
      result: latestBench(cwd),
    };
  });

  // Tell the agent: the benchmarks that got slower, sent now or queued for the end of its turn, once.
  server.handle(benchTellRpc, async ({ cwd, agentId }, { paseo }) => {
    const result = latestBench(cwd);
    if (!result) return { ok: false, message: "There is no result to send.", queued: false };
    const body = benchTell(result);
    if (!body) return { ok: false, message: "This result has nothing to tell the agent.", queued: false };
    // Through the same send and queue Fix and the lab's Tell use.
    const via = fixDepsOf(paseo);
    const message = redactSecrets(body);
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
