/**
 * Faro 1.15 A, "Lines no test ran", over the sandbox in lab.ts. It makes one copy of your files as
 * they are (the old code with every change laid over it, the way Prove's second run and the probe
 * do), runs your coverage command there, reads the report it leaves and says which of the lines the
 * change added never ran in any test (shared/coverage.ts has the reading and the counting). The copy
 * is always removed. Your own files are never written.
 *
 * Which command: `coverage` in the trusted `.faro/config.json`, else a setup found in the repo's own
 * files (vitest with a coverage provider, jest, c8 around the check, pytest-cov, Go, `cargo llvm-cov`
 * where it is mentioned). The daemon finds it on your folder and shows it before you tap; a client
 * never sends one. Nothing is installed or fetched: every `npx` says `--no-install`.
 *
 * It starts only from a tap, one run per repository through the lab's gate. A command that fails
 * can still leave a report: that is used, and the result says the run failed.
 */
import { lstat, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import {
  coverTell,
  coverVerdict,
  coverWhy,
  codeLines,
  detectCoverage,
  isCoverageSource,
  looksGenerated,
  measure,
  parseReport,
  repoPathMapper,
  type AddedFile,
  type CoverSetup,
  type CoverVerdict,
  type DetectFacts,
  type FileCover,
} from "../shared/coverage";
import { coverageRecord, coverageRun, coverageState, coverageStop, coverageTell, type CoverageResult } from "../shared/coverage-contracts";
import { parseDiff } from "../shared/hardchecks";
import { failureTail, overlayOf, type Change } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { checkCommand } from "./check";
import { git } from "./git";
import { checkpointAlive } from "./guard";
import { baseRef } from "./hardchecks";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, repoTop } from "./lab";
import { Stopped, changesSince, halt, type RunCtx } from "./lab-run";
import { insideRepo, projectConfig } from "./project";
import { fixDepsOf } from "./review-wire";
import { faroState } from "./state";
import { trustState } from "./trust";

export type CoverageRecord = CoverageResult;

/** A coverage run may take as long as the lab's runs do. */
export const COVER_TIMEOUT_MS = RUN_TIMEOUT_MS;
/** More changed files than this aren't copied into a throwaway folder (Prove's limit too). */
const MAX_CHANGES = 2000;
const MAX_FILES = 300;
const MAX_FILE_BYTES = 1_500_000;
const MAX_REPORT_BYTES = 40 * 1024 * 1024;
const FILES_KEPT = 80;
const RANGES_KEPT = 40;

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

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** The files that may say a project uses pytest-cov. */
async function pythonFiles(cwd: string): Promise<Array<{ name: string; text: string }>> {
  const names = ["pyproject.toml", "setup.cfg", "tox.ini", "pytest.ini", "Pipfile", "requirements.txt", "requirements-dev.txt", "requirements_dev.txt", "requirements-test.txt", "requirements_test.txt", "dev-requirements.txt", "test-requirements.txt"];
  for (const name of await readdir(join(cwd, "requirements")).catch(() => [] as string[])) {
    if (/\.(?:txt|in)$/.test(name) && names.length < 24) names.push(`requirements/${name}`);
  }
  const out: Array<{ name: string; text: string }> = [];
  for (const name of names) {
    const body = await text(join(cwd, name));
    if (body !== null) out.push({ name, text: body });
  }
  return out;
}

/** The files that may say `cargo llvm-cov` is how a Rust project measures coverage. */
async function rustNotes(cwd: string): Promise<Array<{ name: string; text: string }>> {
  const names = ["Cargo.toml", "Makefile", "makefile", "justfile", "Justfile", "Taskfile.yml", "README.md", ".cargo/config.toml"];
  for (const name of (await readdir(join(cwd, ".github", "workflows")).catch(() => [] as string[])).slice(0, 12)) {
    if (/\.ya?ml$/.test(name)) names.push(`.github/workflows/${name}`);
  }
  const out: Array<{ name: string; text: string }> = [];
  for (const name of names) {
    const body = await text(join(cwd, name));
    if (body !== null) out.push({ name, text: body });
  }
  return out;
}

/** A coverage setup from the repo's own files, or null. The files are read in the order of `detectCoverage`, and no more than it needs. */
export async function detectedCoverage(cwd: string): Promise<CoverSetup | null> {
  const packageJson = await text(join(cwd, "package.json"));
  const check = packageJson && /"c8"/.test(packageJson) ? ((await checkCommand(cwd).catch(() => null))?.command ?? null) : null;
  const facts: DetectFacts = { packageJson, check };
  const js = detectCoverage(facts);
  if (js) return js;
  const python = await pythonFiles(cwd);
  const goMod = await exists(join(cwd, "go.mod"));
  const next = detectCoverage({ python, goMod });
  if (next) return next;
  const cargo = await exists(join(cwd, "Cargo.toml"));
  return cargo ? detectCoverage({ cargo, rustNotes: await rustNotes(cwd) }) : null;
}

/**
 * What Measure would run here, and why there is nothing when there isn't. The same rule as the
 * project check: `.faro` files you haven't trusted mean no command at all (a detected one would run
 * something other than what the trust card shows). A trusted config's `coverage` beats a detected setup.
 */
export async function coverageSetup(cwd: string): Promise<{ setup: CoverSetup | null; why: string | null }> {
  if (!cwd || !isAbsolute(cwd)) return { setup: null, why: coverWhy.noSetup };
  const state = await trustState(cwd);
  if ((state.files.length || state.oversized.length) && !state.trusted) return { setup: null, why: coverWhy.untrusted };
  const config = await projectConfig(cwd);
  if (config?.coverage) return { setup: { command: config.coverage.command, report: config.coverage.report, source: ".faro/config.json → coverage" }, why: null };
  const found = await detectedCoverage(cwd);
  return found ? { setup: found, why: null } : { setup: null, why: coverWhy.noSetup };
}

// ── The lines a change added ───────────────────────────────────────────────────────────────────

/** Added line numbers per file, from the diff of the copy against the commit it was made at. */
async function addedLines(dir: string, paths: readonly string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  for (let i = 0; i < paths.length; i += 25) {
    // The prefixes are named so a git set to `diff.mnemonicPrefix` or `diff.noprefix` reads the same as any other.
    const args = ["--literal-pathspecs", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "HEAD", "--"];
    const raw = await git(dir, [...args, ...paths.slice(i, i + 25)], { timeout: 30_000 }).catch(() => "");
    for (const f of parseDiff(raw)) out.set(f.path, f.added.map((l) => l.line));
  }
  return out;
}

/**
 * The source files a change touched, as they are in the copy, with the lines it added and which of
 * those are code. Read from the copy, so the line numbers are those of the files the command ran on.
 */
async function sourcesOf(dir: string, changes: readonly Change[]): Promise<AddedFile[]> {
  const wanted = changes.filter((c) => c.status !== "D" && isCoverageSource(c.path)).slice(0, MAX_FILES);
  if (!wanted.length) return [];
  const diffed = await addedLines(dir, wanted.map((c) => c.path));
  const out: AddedFile[] = [];
  for (const c of wanted) {
    // A link isn't followed: what it leads to isn't this file.
    const file = join(dir, ...c.path.split("/"));
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const content = await readFile(file, "utf8").catch(() => null);
    if (content === null || looksGenerated(content)) continue;
    // A file git has no diff for is new to the copy (untracked there): all of it was added.
    const added = diffed.get(c.path) ?? (c.status === "A" ? Array.from({ length: content.split("\n").length }, (_, i) => i + 1) : []);
    if (added.length) out.push({ path: c.path, added, code: codeLines(c.path, content, added) });
  }
  return out;
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────

export type CoverageCore = {
  verdict: CoverVerdict;
  why: string;
  base: string;
  /** How long the command took, in seconds. */
  secs: number;
  /** The command ended with an error or ran out of time. */
  failed: boolean;
  ran: number;
  never: number;
  unmeasured: number;
  lines: number;
  files: FileCover[];
  /** What the command printed when it failed. */
  tail: string;
  /** The id of the files the command ran on. */
  tree: string | null;
};

export type CoverageCtx = RunCtx & {
  base: string;
  /** The report the command leaves, relative to the folder it runs in. */
  report: string;
  /** The changes since `base`, when the caller read them already. */
  changes?: readonly Change[];
};

/** The path under `base`, or null when a part of it that exists is a link: in a copy a link can lead into your folder. */
async function plainPath(base: string, rel: string): Promise<string | null> {
  if (isAbsolute(rel)) return null;
  let at = base;
  let gone = false;
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    // A report path is inside the copy: `..` would read your folder instead of it.
    if (seg === "..") return null;
    at = join(at, seg);
    if (gone) continue;
    const info = await lstat(at).catch(() => null);
    if (!info) gone = true;
    else if (info.isSymbolicLink()) return null;
  }
  return at;
}

/** The module path in the nearest go.mod from `from` up to `top`, and the folder that holds it relative to `top`. */
async function goModule(from: string, top: string): Promise<{ module: string; moduleDir: string } | null> {
  for (let dir = from; ; dir = dirname(dir)) {
    const body = await text(join(dir, "go.mod"), 64 * 1024);
    const module = body ? /^\s*module\s+("?)([^\s"]+)\1/m.exec(body)?.[2] : undefined;
    if (module) return { module, moduleDir: relative(top, dir).split(sep).join("/") };
    if (dir === top || dirname(dir) === dir) return null;
  }
}

export async function measureWith(ctx: CoverageCtx): Promise<CoverageCore> {
  const base = ctx.base.slice(0, 12);
  const none = (verdict: CoverVerdict, why: string, more: Partial<CoverageCore> = {}): CoverageCore => ({ verdict, why, base, secs: 0, failed: false, ran: 0, never: 0, unmeasured: 0, lines: 0, files: [], tail: "", tree: null, ...more });
  if (!insideRepo(ctx.report)) return none("inconclusive", coverWhy.noReport);

  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  if (!changes.length) return none("no-lines", coverWhy.noChanges);
  if (changes.length > MAX_CHANGES) return none("inconclusive", coverWhy.tooMany);
  // Nothing that could count: no need for a copy, or a run.
  if (!changes.some((c) => c.status !== "D" && isCoverageSource(c.path))) return none("no-lines", coverWhy.noLines);

  halt(ctx);
  ctx.step?.("copy");
  const sandbox = await createSandbox(ctx.cwd, ctx.base);
  try {
    // Your files as they are: the old code with every change laid over it, the way Prove's second run is.
    await sandbox.overlay(overlayOf(changes));
    const tree = await sandbox.tree();
    const added = await sourcesOf(sandbox.dir, changes);
    if (!added.some((f) => f.code.length)) return none("no-lines", coverWhy.noLines, { tree });

    // A report the commit carries must not stand in for the one the command writes.
    const file = await plainPath(sandbox.runDir, ctx.report);
    if (file) await rm(file, { force: true }).catch(() => undefined);

    halt(ctx);
    ctx.step?.("run");
    const r = await sandbox.run(ctx.command, ctx.timeoutMs ?? COVER_TIMEOUT_MS, ctx.signal);
    if (r.stopped) throw new Stopped();
    const secs = Math.max(1, Math.round(r.ms / 1000));
    const failed = !r.ok;
    const tail = failed ? failureTail(r.output) : "";

    ctx.step?.("read");
    const written = file ? await plainPath(sandbox.runDir, ctx.report) : null;
    const info = written ? await lstat(written).catch(() => null) : null;
    if (!written || !info?.isFile()) {
      if (r.timedOut) return none("inconclusive", coverWhy.slow, { secs, failed, tree });
      return none("not-measured", failed ? coverWhy.failedNoReport : coverWhy.noReport, { secs, failed, tail, tree, lines: added.reduce((n, f) => n + f.code.length, 0) });
    }
    if (info.size > MAX_REPORT_BYTES) return none("not-measured", coverWhy.tooBig, { secs, failed, tail, tree });
    const report = parseReport(await readFile(written, "utf8"));
    if (!report) return none("not-measured", coverWhy.unreadable, { secs, failed, tail, tree, lines: added.reduce((n, f) => n + f.code.length, 0) });

    // Report paths may start with the copy's folder, or with the repository's own, or the Go module's.
    const roots = [sandbox.dir, sandbox.repo];
    for (const dir of [sandbox.dir, sandbox.repo]) {
      const real = await realpath(dir).catch(() => "");
      if (real) roots.push(real);
    }
    const prefix = relative(sandbox.dir, sandbox.runDir).split(sep).join("/");
    const mod = report.format === "go" ? await goModule(sandbox.runDir, sandbox.dir) : null;
    const covered = measure(added, report, repoPathMapper({ roots, prefix, module: mod?.module ?? null, moduleDir: mod?.moduleDir ?? prefix }, added.map((f) => f.path)));
    const { verdict, why } = coverVerdict(covered, true);
    return { verdict, why, base, secs, failed, ran: covered.ran, never: covered.never, unmeasured: covered.unmeasured, lines: covered.lines, files: covered.files, tail, tree };
  } finally {
    await sandbox.dispose();
  }
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "coverageResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last measured. */
export function noteCoverage(cwd: string, record: CoverageRecord): void {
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
 * result is about those files; compare `tree` with `treeOf(cwd)` to know whether they are still the ones.
 */
export function latestCoverage(cwd: string): CoverageRecord | null {
  const parsed = coverageRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; step: { code: string; n: number; of: number }; stopRequested: boolean; abort: AbortController };

export type CoverageDeps = {
  /** The lab's gate, so a coverage run and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type CoverageWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerCoverage(server: PluginServerContext, deps: CoverageDeps = {}): CoverageWire {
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
      return coverWhy.noTurn;
    }
    const base = await baseRef(cwd);
    return base ? { base, turn: null } : coverWhy.noMain;
  };

  /** Runs `work` as the folder's job: one per repository through the lab's gate, polled by the panel. */
  const start = async (cwd: string, work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already measuring here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), step: { code: "copy", n: 0, of: 0 }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: coverage:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Running your coverage command in a throwaway copy. Your files aren't touched." };
  };

  /** A result, kept within the card's own limits so a long command or path can't make it unreadable. */
  const keep = (cwd: string, o: { scope: "turn" | "branch"; from: From | null; command: string; source: string; at: string }, core: CoverageCore): void => {
    const files = core.files.slice(0, FILES_KEPT).map((f) => ({
      path: redactSecrets(f.path).slice(0, 400),
      measured: f.measured,
      ran: f.ran,
      never: f.never,
      unmeasured: f.unmeasured,
      ranges: f.ranges.slice(0, RANGES_KEPT),
    }));
    const record: CoverageRecord = {
      at: o.at,
      scope: o.scope,
      turn: o.from?.turn ?? null,
      base: core.base,
      command: redactSecrets(o.command).slice(0, 400),
      source: o.source.slice(0, 200),
      verdict: core.verdict,
      why: core.why.slice(0, 400),
      failed: core.failed,
      secs: core.secs,
      lines: core.lines,
      ran: core.ran,
      never: core.never,
      unmeasured: core.unmeasured,
      files,
      filesTotal: core.files.length,
      tail: redactSecrets(core.tail).slice(0, 3000),
      tree: core.tree,
      canTell: false,
    };
    record.canTell = coverTell(record) !== null;
    try {
      noteCoverage(cwd, coverageRecord.parse(record));
    } catch (error) {
      console.error("Faro: coverage result:", error);
    }
  };

  const ctxOf = (cwd: string, command: string, job: Job) => ({
    cwd,
    command,
    step: (code: string, n = 0, of = 0) => void (job.step = { code, n, of }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the run in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  server.handle(coverageRun, async ({ cwd, agentId, scope }, { paseo }) => {
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    // You tapped Measure with the command in view on the Checks tab: it is found again here, on the daemon.
    const { setup, why } = await coverageSetup(cwd).catch(() => ({ setup: null, why: coverWhy.noSetup }));
    if (!setup) return { ok: false, message: why ?? coverWhy.noSetup };
    const from = await findFrom(paseo, cwd, agentId ?? null, scope);
    if (typeof from === "string") return { ok: false, message: from };
    return start(cwd, async (job) => {
      const meta = { scope, from, command: setup.command, source: setup.source, at: new Date().toISOString() };
      try {
        keep(cwd, meta, await measureWith({ ...ctxOf(cwd, setup.command, job), report: setup.report, base: from.base }));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, meta, { verdict: "inconclusive", why: `Faro couldn't finish: ${firstLine(error)}`, base: "", secs: 0, failed: false, ran: 0, never: 0, unmeasured: 0, lines: 0, files: [], tail: "", tree: null });
        throw error;
      }
    });
  });

  server.handle(coverageStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The command in progress is killed now, its copy removed, and the run ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(coverageState, async ({ cwd, agentId }, { paseo }) => {
    const found = await coverageSetup(cwd).catch(() => ({ setup: null as CoverSetup | null, why: coverWhy.noSetup as string | null }));
    const snap = agentId ? await read(paseo, agentId) : null;
    const job = jobs.get(normPath(cwd)) ?? null;
    return {
      setup: found.setup,
      why: found.setup ? null : found.why,
      turns: snap ? keptTurns(snap.metadata, cwd).length : 0,
      job: job ? { startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null,
      result: latestCoverage(cwd),
    };
  });

  // Tell the agent: the lines that never ran, sent now or queued for the end of its turn.
  server.handle(coverageTell, async ({ cwd, agentId }, { paseo }) => {
    const result = latestCoverage(cwd);
    if (!result) return { ok: false, message: "There is no result to send.", queued: false };
    const text = coverTell(result);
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
