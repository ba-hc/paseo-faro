/**
 * Build a plan in parallel, and split what was built into pull requests.
 *
 * Both start only from your tap, and "Build in parallel" only with the setting on. A build makes
 * one worktree for the whole build (where finished steps are merged locally as they pass) and one
 * worktree per step, branched from it, so a step starts only after the steps it needs are merged.
 * A step is merged only after the project check passes in its own worktree. Nothing is pushed, and
 * nothing touches your branch: "Split into PRs" is the only part that goes to a remote, as draft
 * PRs, and only from its own tap.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { LIMIT_CONTINUE_TEXT, LIMIT_RETRIES, LIMIT_RETRY_MS } from "../shared/hive";
import { normPath } from "../shared/path";
import { planSteps, tickTask, type PlanStep } from "../shared/plan";
import { buildDag, criticalWeights, nextReady, type Dag } from "../shared/dag";
import { laneLabel, pickConfig, type Pick } from "../shared/router";
import { stageTask } from "./autorun";
import { changesIn, computeAffected, runLine } from "./affected";
import { runCheck, runnableCheck } from "./check";
import { routeMeta, routeNow } from "./fleet";
import { PRSPLIT_KIND } from "../shared/contract-rpc";
import { COMMIT_TIMEOUT_MS, dirtyPaths, git } from "./git";
import { isLimitError } from "./limits";
import { openDraftPr } from "./pr";
import { faroState } from "./state";
import { markLaneExhausted } from "./swarm/exhaust";

const KEY = "pbuild";
const AGENT_WAIT_MS = 60 * 60_000;

/** A timer that never keeps the process up on its own. */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as { unref?: () => void }).unref?.();
  });

type TurnEnd = { status: string; error?: string | null };

export type StepRun = { state: "wait" | "run" | "ok" | "failed"; agentId: string | null; branch: string | null; cwd: string | null; note: string | null };
type StepOutcome = Partial<StepRun> & { state: StepRun["state"] };
export type BuildState = {
  cwd: string;
  workspaceId: string;
  /** The chat that asked for the build: where the "Split into PRs" card is added when it is done. */
  agentId: string | null;
  state: "running" | "done" | "stopped" | "failed";
  /** The user's branch when the build started: the first PR's base. */
  baseBranch: string | null;
  baseSha: string | null;
  /** Step indexes (0-based) per topological level, in the order they may run. */
  batches: number[][];
  /** The earliest topo level with work left, for the card's "Batch X of Y". */
  batch: number;
  steps: StepRun[];
  integration: { cwd: string; branch: string; workspaceId: string } | null;
  /** Where the integration branch stood after each wave: what a stacked PR is cut at. */
  waveHeads: Array<{ wave: number; sha: string; steps: number[] }>;
  message: string;
  startedAt: string;
  prs: PrPart[] | null;
};

export type PrPart = { number: number | null; title: string; branch: string; base: string; url: string | null; added: number; removed: number; draft: boolean };

/** The open steps of a plan as a graph and its topo levels. Done and HUMAN lines are satisfied. */
export type BuildSchedule = {
  /** Original plan indexes of the steps this build will run, in plan order. */
  indexes: number[];
  /** Those steps, with `needs` remapped to positions in this list. */
  steps: Array<{ needs: number[]; files: string[]; minutes: number | null }>;
  /** Original index -> position in `steps`, or -1 for a step this run skips. */
  positions: number[];
  dag: Dag;
  /** Longest chain of dependencies before each position, from 0. */
  levels: number[];
  /** One batch per topological level, as original plan indexes. */
  batches: number[][];
  weights: number[];
};

/**
 * The plan as the DAG scheduler sees it: only open steps, with edges to the done/HUMAN steps
 * dropped (they are checkpoints, not work this run does). `batches` is kept for the existing UI,
 * but it is now derived from topo levels rather than used as a run barrier.
 */
export function buildSchedule(steps: ReadonlyArray<PlanStep>): BuildSchedule {
  const indexes: number[] = [];
  for (let index = 0; index < steps.length; index++) if (!steps[index]!.done && !steps[index]!.human) indexes.push(index);
  const positions = steps.map(() => -1);
  indexes.forEach((original, position) => (positions[original] = position));
  const nodes = indexes.map((original) => {
    const step = steps[original]!;
    const needs = step.needs
      .filter((needed) => {
        const position = positions[needed];
        return Number.isInteger(needed) && position !== undefined && position >= 0;
      })
      .map((needed) => positions[needed]!);
    return { needs, files: [...step.files], minutes: step.minutes };
  });
  const dag = buildDag(nodes);
  const levels = dag.nodes.map(() => 0);
  for (const index of dag.order) {
    for (const needed of dag.nodes[index]!.needs) levels[index] = Math.max(levels[index]!, levels[needed]! + 1);
  }
  const batches: number[][] = [];
  const top = Math.max(-1, ...levels);
  for (let level = 0; level <= top; level++) {
    const batch = dag.order.filter((index) => levels[index] === level).map((index) => indexes[index]!);
    if (batch.length) batches.push(batch);
  }
  return { indexes, steps: nodes, positions, dag, levels, batches, weights: criticalWeights(nodes) };
}

/** The cycle as plan step numbers, for a message a person can act on. */
function cycleText(schedule: BuildSchedule): string {
  const cycle = (schedule.dag.cycle ?? []).map((position) => schedule.indexes[position]! + 1);
  return [...cycle, cycle[0] ?? 1].join(" → ");
}

// ── Pure pieces ───────────────────────────────────────────────────────────────────────────────

/** A branch-safe name from a title: lower case, dashes, short, and never a Windows device name. */
export function slug(text: string, max = 28): string {
  const name = text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "") || "plan";
  // Windows reserves CON, PRN, AUX, NUL, COM1-9 and LPT1-9 as file names, and a branch name
  // becomes a path under .git/refs: "faro/con/wave-1" cannot be created there.
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name) ? `plan-${name}` : name;
}

/** What one step's agent is told: its step, the plan for context, and the rules of the build. */
export function buildPrompt(plan: string, step: PlanStep, check: string): string {
  return [
    "You are building one step of a plan that other agents build in parallel, each in its own worktree. Faro runs the check and merges your branch when it passes.",
    "",
    "## The plan (context only)",
    plan.length > 6000 ? `${plan.slice(0, 6000)}\n…` : plan,
    "",
    "## Your step",
    step.text,
    ...(step.files.length ? ["", `Work in: ${step.files.join(", ")}. Don't touch files outside what this step needs: another agent may be editing them.`] : []),
    "",
    `Do only this step. Run the project check (\`${check}\`) before you finish and fix what fails. Commit nothing, don't edit the checklist, don't push. Faro commits for you.`,
  ].join("\n");
}

/** 1.24: the most of a failure a micro-repair turn is shown. Short on purpose: the cause, not the log. */
export const MICRO_REPAIR_EXCERPT = 1200;

/**
 * 1.24: the micro-repair turn. The same cheap model, its context still warm, is shown only a short
 * excerpt of what failed and asked for the smallest fix, before the step is given up.
 */
export function microRepairPrompt(step: { text: string; files: readonly string[] }, check: string, failure: string): string {
  const scope = step.files.length ? ` Stay inside your step (${step.files.join(", ")}).` : " Stay inside your step.";
  return [
    `Faro ran the project check (\`${check}\`) on your step "${step.text}" and it failed. The part that matters:`,
    "```",
    failureExcerpt(failure, MICRO_REPAIR_EXCERPT),
    "```",
    `Make the smallest change that fixes it, then run the check again.${scope} Commit nothing.`,
    "End with two lines: what you changed, and what you checked.",
  ].join("\n");
}

/** A check command that runs tests, so an affected-only test run can speak for part of it. */
export function checkRunsTests(check: string | null | undefined): boolean {
  return !!check && /\b(?:test|tests|vitest|jest|mocha|ava|pytest|unittest|go\s+test|cargo\s+(?:test|nextest)|rspec|phpunit|dotnet\s+test)\b/i.test(check);
}

export type AffectedRun = { ok: boolean; output: string; command: string; ms: number };

/**
 * 1.24, the affected-only inner loop: after a repair turn, the tests that reach what changed since
 * `base` (server/affected.ts), run in the worktree itself, before the whole check. A failure there
 * sends the step back without spending the full check; a pass is never the last word: the full
 * project check always runs after it. Null when it can't say (no base, nothing changed, a config
 * change that reaches every test, a graph too big, no runner, a time-out). Never throws.
 */
export async function affectedFirst(dir: string, base: string | null, opts: { timeoutMs?: number; maxCommands?: number } = {}): Promise<AffectedRun | null> {
  if (!base || !/^[0-9a-f]{40,64}$/i.test(base)) return null;
  try {
    const changes = await changesIn(dir, base);
    if (!changes.length) return null;
    const answer = await computeAffected(dir, changes);
    if (answer.everything || answer.tooBig || !answer.commands.length || answer.commands.length > (opts.maxCommands ?? 3)) return null;
    let ms = 0;
    for (const c of answer.commands) {
      const run = await runLine(c.dir ? join(dir, c.dir) : dir, c.text, { timeoutMs: opts.timeoutMs ?? 5 * 60_000 });
      ms += run.ms;
      if (run.timedOut || run.stopped) return null;
      if (!run.ok) return { ok: false, output: run.output, command: c.text, ms };
    }
    return { ok: true, output: "", command: answer.commands.map((c) => c.text).join(" && "), ms };
  } catch {
    return null;
  }
}

/** One stacked PR per wave: which steps it holds and where it is cut. Pure, for tests. */
export function wavePrs(steps: ReadonlyArray<{ text: string; needs: readonly number[] }>, heads: ReadonlyArray<{ wave: number; steps: number[] }>, name: string, baseBranch: string): Array<{ branch: string; base: string; title: string; body: string; steps: number[] }> {
  const out: Array<{ branch: string; base: string; title: string; body: string; steps: number[] }> = [];
  const n = heads.length;
  heads.forEach((h, k) => {
    const texts = h.steps.map((i) => steps[i]?.text ?? `Step ${i + 1}`);
    const branch = `faro/${name}/wave-${h.wave}`;
    const base = k === 0 ? baseBranch : out[k - 1]!.branch;
    const title = (k === 0 && n === 1 ? texts.join("; ") : `Wave ${h.wave} of ${n}: ${texts.join("; ")}`).slice(0, 120);
    out.push({
      branch,
      base,
      title,
      body: [`Part ${k + 1} of ${n}, built in parallel by Faro.`, ...(k > 0 ? [`Stacked on \`${base}\`: review that one first.`] : []), "", "Steps:", ...h.steps.map((i) => `- ${steps[i]?.text ?? `Step ${i + 1}`}`)].join("\n"),
      steps: h.steps,
    });
  });
  return out;
}

// ── Git, on the worktrees Faro made ───────────────────────────────────────────────────────────

/** Merges `branch` into the worktree's branch with a merge commit; a conflict is undone and reported. */
export async function mergeBranch(cwd: string, branch: string, message: string): Promise<{ ok: true; head: string } | { ok: false; conflict: string }> {
  try {
    // `--` keeps a ref whose name begins with "-" from being read as a git option.
    await git(cwd, ["merge", "--no-ff", "-m", message, "--", branch], { timeout: COMMIT_TIMEOUT_MS });
    return { ok: true, head: (await git(cwd, ["rev-parse", "HEAD"])).trim() };
  } catch (error) {
    // The conflicting files are only listed while the merge is still open: read them, then undo it.
    const files = (await git(cwd, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "")).split("\n").map((l) => l.trim()).filter(Boolean);
    await git(cwd, ["merge", "--abort"]).catch(() => undefined);
    const text = error instanceof Error ? error.message : String(error);
    return { ok: false, conflict: files.length ? files.slice(0, 6).join(", ") : text.split("\n")[0]!.slice(0, 160) };
  }
}

export async function currentBranch(cwd: string): Promise<string | null> {
  const name = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
  return name && name !== "HEAD" ? name : null;
}

async function shortstat(cwd: string, base: string, head: string): Promise<{ added: number; removed: number }> {
  const raw = await git(cwd, ["diff", "--shortstat", "--", `${base}...${head}`]).catch(() => "");
  return { added: Number(/(\d+) insertion/.exec(raw)?.[1] ?? 0), removed: Number(/(\d+) deletion/.exec(raw)?.[1] ?? 0) };
}

type WorkspaceEntry = { id: string; projectId?: string; projectRootPath?: string; directory?: string; cwd?: string };

async function projectFor(paseo: PaseoApi, cwd: string): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const ws of page.entries as unknown as WorkspaceEntry[]) {
      const dirs = [ws.projectRootPath, ws.directory, ws.cwd].filter((d): d is string => !!d).map(normPath);
      if (ws.projectId && dirs.includes(normPath(cwd))) return ws.projectId;
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return null;
}

export type BuildNotice = { title: string; body: string; key: string };

export class Builds {
  private readonly live = new Set<string>();
  /** Builds still in preflight: a second tap must not start the same folder twice. */
  private readonly starting = new Set<string>();
  private readonly stops = new Set<string>();
  /** Wakes a running step when Stop is pressed, so it doesn't wait up to an hour for its model. */
  private readonly wakes = new Map<string, { promise: Promise<void>; wake: () => void }>();
  /** Folders whose PRs are being pushed/opened: two taps must not open the same stack twice. */
  private readonly splitting = new Set<string>();
  private readonly notify: (note: BuildNotice) => Promise<void>;
  /** Tests: the quota cooldown between a rate-limited turn and its retry, and how many retries. */
  private readonly clock: { limitMs?: number; limitTries?: number; crossVendorFallback?: boolean };

  constructor(notify: (note: BuildNotice) => Promise<void>, clock: { limitMs?: number; limitTries?: number; crossVendorFallback?: boolean } = {}) {
    this.notify = notify;
    this.clock = clock;
  }

  /** Resolves when Stop is pressed, or at once when this build is no longer live. */
  private stopSignal(key: string): Promise<void> {
    if (!this.live.has(key)) return Promise.resolve();
    let entry = this.wakes.get(key);
    if (!entry) {
      let wake = () => undefined as void;
      const promise = new Promise<void>((resolve) => (wake = resolve));
      entry = { promise, wake };
      this.wakes.set(key, entry);
    }
    return entry.promise;
  }

  /** Waits out a provider's quota after a rate limit; true when Stop cut the wait short. */
  private async coolDown(key: string, stopped: Promise<unknown>): Promise<boolean> {
    if (this.stops.has(key)) return true;
    const wait = Math.max(0, this.clock.limitMs ?? LIMIT_RETRY_MS);
    if (!wait) return false;
    const woke = await Promise.race([sleep(wait).then(() => false), stopped.then(() => true)]);
    return woke || this.stops.has(key);
  }

  /**
   * Another vendor's lane at the same tier as `failed`, with quota as it is now. A build step is
   * pinned for the auto-handoff in limits.ts, so a long quota window needs this same-rung hop.
   */
  private async fallbackPick(paseo: PaseoApi, values: FaroValues | null, cwd: string, failed: Pick, tried: ReadonlySet<string>): Promise<Pick | null> {
    const r = await routeNow(paseo, values, { kind: "build", count: 6 }, cwd, { fresh: true }).catch(() => null);
    if (!r) return null;
    return (
      r.ranked.find(
        (p) =>
          p.score > -5 &&
          p.lane.key !== failed.lane.key &&
          !tried.has(p.lane.key) &&
          p.lane.tier === failed.lane.tier &&
          p.lane.vendor !== failed.lane.vendor,
      ) ?? null
    );
  }

  private all(): Record<string, BuildState> {
    return { ...((faroState.get(KEY) as unknown as Record<string, BuildState> | undefined) ?? {}) };
  }

  status(cwd: string): BuildState | null {
    return this.all()[normPath(cwd)] ?? null;
  }

  private put(state: BuildState): void {
    const all = this.all();
    all[normPath(state.cwd)] = state;
    // `all` is a fresh map and each state is replaced, never edited in place: no JSON round-trip needed.
    faroState.set(KEY, all as never);
  }

  private patch(cwd: string, change: Partial<BuildState> | ((s: BuildState) => Partial<BuildState>)): BuildState | null {
    const cur = this.status(cwd);
    if (!cur) return null;
    const next = { ...cur, ...(typeof change === "function" ? change(cur) : change) };
    this.put(next);
    return next;
  }

  stop(cwd: string, paseo: PaseoApi | null = null): boolean {
    const key = normPath(cwd);
    if (!this.live.has(key) || this.status(cwd)?.state !== "running") return false;
    this.stops.add(key);
    this.patch(cwd, { message: "Stopping after this batch." });
    this.stopSignal(key);
    this.wakes.get(key)?.wake();
    // Archive the models at work now, the way a swarm's Stop does, so a stuck turn doesn't hold
    // the build for its full hour. Best effort: the state is what says it stopped.
    if (paseo) {
      const active = (this.status(cwd)?.steps ?? []).filter((s) => s.state === "run" && s.agentId).map((s) => s.agentId!);
      if (active.length) void Promise.allSettled(active.map((agentId) => paseo.agents.ref(agentId).archive())).catch(() => undefined);
    }
    return true;
  }

  /** After a daemon restart nothing is running: a "running" build is stale. */
  recover(): void {
    const all = this.all();
    let changed = false;
    for (const [k, s] of Object.entries(all)) {
      if (s.state === "running" && !this.live.has(k)) {
        all[k] = {
          ...s,
          state: "stopped",
          message: "The daemon restarted. The worktrees are still there.",
          // The step rows are read by the card: a row left "run" would show work that no longer exists.
          steps: s.steps.map((x) => (x.state === "run" ? { ...x, state: "failed" as const, note: "Stopped by a restart." } : x)),
        };
        changed = true;
      }
    }
    if (changed) faroState.set(KEY, all as never);
  }

  /**
   * The plugin is unloading: wake every running build's waits as a Stop would, so no step of the
   * old instance keeps waiting up to an hour on a model or a cooldown.
   */
  dispose(): void {
    for (const key of this.live) this.stops.add(key);
    for (const entry of this.wakes.values()) entry.wake();
  }

  /** Starts the build in the background; throws when it can't start. Needs `parallelBuild` on, and your tap. */
  async start(paseo: PaseoApi, values: FaroValues | null, cwd: string, workspaceId: string, agentId: string | null = null): Promise<BuildState> {
    const key = normPath(cwd);
    const cap = values?.parallelBuild ?? 0;
    if (cap < 2) throw new Error("Build in parallel is off. Turn it on in Settings → Long work.");
    // Reserve the folder before any await: two taps used to pass this check together and start two
    // builds (two integration worktrees, two sets of agents) over each other's state.
    if (this.live.has(key) || this.starting.has(key)) throw new Error("A build is already running here.");
    this.starting.add(key);
    try {
      const check = await runnableCheck(cwd);
      if (!check) throw new Error("A parallel build needs a project check you allowed: it decides when a step may be merged. Allow it on the repo's card first.");
      const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
      const steps = plan ? planSteps(plan) : [];
      const open = steps.filter((s) => !s.done && !s.human);
      if (!plan || !open.length) throw new Error("There are no open steps in .faro/plan.md.");
      const schedule = buildSchedule(steps);
      if (schedule.dag.cycle?.length) throw new Error(`The plan's steps wait on each other in a circle: ${cycleText(schedule)}.`);
      const dirty = (await dirtyPaths(cwd)).filter((p) => !p.startsWith(".faro/"));
      if (dirty.length) throw new Error(`Commit or stash your ${dirty.length} changed file${dirty.length === 1 ? "" : "s"} first: each step's worktree starts from your last commit.`);
      const projectId = await projectFor(paseo, cwd);
      if (!projectId) throw new Error(`${cwd} isn't a Paseo project yet: open it once in Paseo.`);
      const state: BuildState = {
        cwd,
        workspaceId,
        agentId,
        state: "running",
        baseBranch: await currentBranch(cwd),
        baseSha: (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null,
        batches: schedule.batches,
        batch: 0,
        steps: steps.map(() => ({ state: "wait" as const, agentId: null, branch: null, cwd: null, note: null })),
        integration: null,
        waveHeads: [],
        message: "Starting.",
        startedAt: new Date().toISOString(),
        prs: null,
      };
      this.put(state);
      this.live.add(key);
      this.stops.delete(key);
      void this.run(paseo, values, cwd, projectId, plan, steps, check.command, cap)
        .catch((error) => {
          this.patch(cwd, { state: "failed", message: error instanceof Error ? error.message : String(error) });
          void this.notify({ title: "Parallel build stopped", body: error instanceof Error ? error.message : String(error), key: `pbuild:${key}:error` });
        })
        .finally(() => {
          this.live.delete(key);
          this.starting.delete(key);
          this.stops.delete(key);
          this.wakes.delete(key);
        });
      return state;
    } finally {
      this.starting.delete(key);
    }
  }

  private async run(paseo: PaseoApi, values: FaroValues | null, cwd: string, projectId: string, plan: string, steps: PlanStep[], check: string, cap: number): Promise<void> {
    const key = normPath(cwd);
    const title = (steps[0]?.text ?? "plan").slice(0, 40);
    // One worktree holds the whole build; steps branch from it and merge back, so your branch stays as it was.
    const int = await paseo.workspaces.create({ source: { kind: "worktree", cwd, projectId, action: "branch-off" }, title: `Build · ${title}`.slice(0, 70) } as never);
    const intCwd = (int as { directory?: string | null }).directory;
    if (!intCwd) {
      // No folder to build in: archive the empty worktree so a retry doesn't pile another one up.
      await Promise.resolve(paseo.workspaces.archive?.((int as { id: string }).id)).catch(() => undefined);
      throw new Error("The build's worktree has no folder.");
    }
    const intBranch = (await currentBranch(intCwd)) ?? `faro/${slug(title)}`;
    this.patch(cwd, { integration: { cwd: intCwd, branch: intBranch, workspaceId: (int as { id: string }).id }, message: "Building." });
    const planPath = join(cwd, ".faro", "plan.md");
    const schedule = buildSchedule(steps);
    if (schedule.dag.cycle?.length) throw new Error(`The plan's steps wait on each other in a circle: ${cycleText(schedule)}.`);
    const width = Number.isFinite(cap) ? Math.max(1, Math.floor(cap)) : 1;
    /** The lanes with an agent at work, so starters spread instead of all taking the first pick. */
    const lanes = new Map<string, number>();
    /** Positions in `schedule.steps`, not plan indexes. */
    const done = new Set<number>();
    const running = new Set<number>();
    const failed = new Set<number>();
    const jobs = new Map<number, Promise<{ position: number; result: StepOutcome }>>();
    /** Plan indexes merged per topo level, for one stacked PR per wave. */
    const pending: number[][] = schedule.batches.map(() => []);
    let wave = (this.status(cwd)?.waveHeads.at(-1)?.wave ?? 0) + 1;
    let firstFailure: number | null = null;
    let stopLaunching = false;

    /** The earliest topo level with work left, or `batches.length` when everything is settled. */
    const frontier = (): number => {
      for (let level = 0; level < schedule.batches.length; level++) {
        const finished = schedule.batches[level]!.every((original) => {
          const position = schedule.positions[original]!;
          return position < 0 || done.has(position) || failed.has(position);
        });
        if (!finished) return level;
      }
      return schedule.batches.length;
    };
    const batchNumber = (): number => Math.min(frontier(), Math.max(0, schedule.batches.length - 1));

    /** Cut a stacked PR for every topo level that has settled; `force` takes what is left. */
    const flushWave = async (force = false): Promise<void> => {
      const upTo = force ? pending.length : frontier();
      if (!pending.slice(0, upTo).some((list) => list.length)) return;
      const head = (await git(intCwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
      if (!head) return;
      const merged: number[] = [];
      for (let level = 0; level < upTo; level++) {
        if (!pending[level]!.length) continue;
        merged.push(...pending[level]!.sort((a, b) => a - b));
        pending[level] = [];
      }
      if (!merged.length) return;
      const at = wave++;
      this.patch(cwd, (s) => ({ waveHeads: [...s.waveHeads, { wave: at, sha: head, steps: merged }] }));
    };

    /** One finished agent: merge its branch before its dependents may start. */
    const settle = async (position: number, result: StepOutcome): Promise<void> => {
      running.delete(position);
      const original = schedule.indexes[position]!;
      this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === original ? { ...x, ...result } : x)) }));
      let ok = result.state === "ok" && !!result.branch;
      if (result.state === "ok" && !result.branch) {
        this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === original ? { ...x, state: "failed" as const, note: "Its branch is missing." } : x)) }));
      }
      if (ok && result.branch !== intBranch) {
        const merged = await mergeBranch(intCwd, result.branch!, `Build: ${steps[original]!.text}`.slice(0, 200));
        if (!merged.ok) {
          this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === original ? { ...x, state: "failed" as const, note: `Conflicts with the build: ${merged.conflict}` } : x)) }));
          ok = false;
        }
      }
      if (!ok) {
        // A Stop is the user's call, not a failed step: let the final state be "stopped".
        if (!this.stops.has(key)) {
          failed.add(position);
          firstFailure ??= original;
          stopLaunching = true;
        }
        return;
      }
      const fresh = await readFile(planPath, "utf8").catch(() => null);
      if (fresh) await writeFile(planPath, tickTask(fresh, steps[original]!.line), "utf8").catch(() => undefined);
      pending[schedule.levels[position]!]!.push(original);
      done.add(position);
    };

    /** Start every step the graph allows now, never more than `cap` agents at once. */
    const startReady = (): void => {
      const picks = nextReady({ steps: schedule.steps, done, running, failed, weights: schedule.weights }, width);
      if (!picks.length) return;
      const batch = batchNumber();
      const originals = new Set(picks.map((position) => schedule.indexes[position]!));
      const atOnce = running.size + picks.length;
      this.patch(cwd, (s) => ({
        batch,
        message: `Batch ${batch + 1} of ${Math.max(1, schedule.batches.length)}: ${atOnce} agent${atOnce === 1 ? "" : "s"} at once.`,
        steps: s.steps.map((x, k) => (originals.has(k) ? { ...x, state: "run" as const } : x)),
      }));
      for (const position of picks) {
        running.add(position);
        const original = schedule.indexes[position]!;
        const job = this.step(paseo, values, cwd, projectId, intCwd, plan, steps[original]!, check, lanes).then((result) => ({ position, result }));
        jobs.set(position, job);
      }
    };

    for (;;) {
      if (this.stops.has(key)) stopLaunching = true;
      if (!stopLaunching) startReady();
      if (!running.size) {
        await flushWave(true);
        break;
      }
      const { position, result } = await Promise.race(jobs.values());
      jobs.delete(position);
      await settle(position, result);
      await flushWave();
      this.patch(cwd, { batch: batchNumber() });
    }

    // A Stop pressed while steps ran wins over a step that failed alongside them: the user asked
    // to stop, not to see the build's failure as its outcome.
    if (this.stops.has(key)) {
      this.patch(cwd, { state: "stopped", message: "Stopped. The worktrees are still there." });
      return;
    }
    if (firstFailure !== null) {
      const note = this.status(cwd)!.steps[firstFailure]?.note ?? "A step didn't pass.";
      this.patch(cwd, { state: "failed", message: `Step ${firstFailure + 1} didn't make it: ${note}` });
      await this.notify({ title: "Parallel build stopped", body: `Step ${firstFailure + 1}: ${note}`.slice(0, 200), key: `pbuild:${key}:step` });
      return;
    }
    this.patch(cwd, { state: "done", message: `Built ${schedule.indexes.length} steps in ${schedule.batches.length} batches.` });
    const asker = this.status(cwd)?.agentId;
    if (asker) {
      await paseo.agents
        .ref(asker)
        .timeline.append({ type: "plugin", id: `prsplit-${Date.now()}`, kind: PRSPLIT_KIND, version: 1, data: { at: new Date().toISOString(), cwd } })
        .catch((error: unknown) => console.error("Faro: split card:", error));
    }
    await this.notify({ title: "Parallel build finished", body: "Every step passed its check and is merged in the build's worktree. Split it into PRs when you are ready.", key: `pbuild:${key}:done` });
  }

  /** One step: its own worktree off the build, an agent, the check, a commit. */
  private async step(paseo: PaseoApi, values: FaroValues | null, cwd: string, projectId: string, intCwd: string, plan: string, step: PlanStep, check: string, lanes: Map<string, number>): Promise<StepOutcome> {
    let lane: string | null = null;
    try {
      // Route as the step starts, and take the best lane this batch has fewest agents on: three
      // steps at once used to herd onto the same provider.
      const picks = (await routeNow(paseo, values, { kind: "build", count: 3 }, cwd)).picks.filter((p) => p.score > -5);
      let pick = [...picks].sort((a, b) => (lanes.get(a.lane.key) ?? 0) - (lanes.get(b.lane.key) ?? 0))[0];
      if (!pick) return { state: "failed", note: "No model has quota for it." };
      const tried = new Set([pick.lane.key]);
      lane = pick.lane.key;
      lanes.set(lane, (lanes.get(lane) ?? 0) + 1);
      const ws = await paseo.workspaces.create({ source: { kind: "worktree", cwd: intCwd, projectId, action: "branch-off" }, title: `Step ${step.index + 1} · ${step.text}`.slice(0, 70) } as never);
      const dir = (ws as { directory?: string | null }).directory;
      if (!dir) {
        // A workspace with no folder is of no use to anyone: don't leave it behind in the sidebar.
        const wsId = (ws as { id?: string | null }).id;
        if (wsId) await Promise.resolve().then(() => paseo.workspaces.archive(wsId)).catch((error: unknown) => console.error("Faro: build cleanup:", error));
        return { state: "failed", note: "Its worktree has no folder." };
      }
      const branch = await currentBranch(dir);
      // Where the step forked: the affected-only loop reads its changes from here.
      const fork = (await git(dir, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
      const startAgent = async (chosen: Pick) =>
        (ws as { agents: { create(o: unknown): Promise<{ id: string }> } }).agents.create({
          config: pickConfig(chosen),
          prompt: buildPrompt(plan, step, check),
          title: `▦ ${step.text}`.slice(0, 70),
          metadata: { ...routeMeta(chosen, "build"), "faro.build": { step: step.index, cwd } },
        });
      const agent = await startAgent(pick);
      let activeAgent = agent.id;
      this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, agentId: activeAgent, branch, cwd: dir } : x)) }));
      let handle = paseo.agents.ref(agent.id);
      const key = normPath(cwd);
      // Stop landed while this worktree's agent was being made: it must go with the rest.
      if (this.stops.has(key)) {
        await handle.archive().catch(() => undefined);
        return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: "Stopped." };
      }
      const stopped = this.stopSignal(key).then(() => true);
      const waitTurn = (pending: Promise<TurnEnd>): Promise<TurnEnd> => Promise.race([pending, stopped.then((): TurnEnd => ({ status: "stopped" }))]);
      let done = await waitTurn(handle.waitForFinish(AGENT_WAIT_MS));
      let limits = 0;
      const tries = this.clock.limitTries ?? LIMIT_RETRIES;
      for (;;) {
        if (done.status === "timeout") {
          if (this.stops.has(key)) {
            done = { status: "stopped" };
            break;
          }
          done = await waitTurn(handle.waitForFinish(AGENT_WAIT_MS));
          continue;
        }
        if (this.stops.has(key)) {
          done = { status: "stopped" };
          break;
        }
        // A provider quota/rate limit is a cooldown, not a failed step: let the same agent continue
        // after a short wait before this batch is told the step didn't make it. Once its retries
        // are gone, a pinned build step may hop to another vendor at the same tier.
        if (isLimitError(done.error) && done.status !== "permission" && done.status !== "stopped") {
          if (limits >= tries) {
            // The gateway is out, not only this step: the other steps of the batch route around it now.
            markLaneExhausted(pick, done.error ?? null);
            const next = this.clock.crossVendorFallback !== false ? await this.fallbackPick(paseo, values, cwd, pick, tried).catch(() => null) : null;
            if (next) {
              await handle.archive().catch(() => undefined);
              tried.add(next.lane.key);
              if (lane) lanes.set(lane, Math.max(0, (lanes.get(lane) ?? 1) - 1));
              lanes.set(next.lane.key, (lanes.get(next.lane.key) ?? 0) + 1);
              lane = next.lane.key;
              pick = next;
              const hopped = await startAgent(pick);
              activeAgent = hopped.id;
              // Stop landed while the new agent was being made: it goes with the rest.
              if (this.stops.has(key)) {
                await paseo.agents.ref(hopped.id).archive().catch(() => undefined);
                done = { status: "stopped" };
                break;
              }
              this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, agentId: activeAgent, note: `Its provider is rate-limited: handed to ${laneLabel(pick)}.` } : x)) }));
              handle = paseo.agents.ref(hopped.id);
              limits = 0;
              done = await waitTurn(handle.waitForFinish(AGENT_WAIT_MS));
              continue;
            }
            break;
          }
          limits++;
          this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, note: "Its provider is rate-limited: waiting for the quota to cool down." } : x)) }));
          if (await this.coolDown(key, stopped)) {
            done = { status: "stopped" };
            break;
          }
          done = await waitTurn(handle.run(LIMIT_CONTINUE_TEXT, { timeoutMs: AGENT_WAIT_MS }).catch((error: unknown): TurnEnd => ({ status: "error", error: error instanceof Error ? error.message : String(error) })));
          continue;
        }
        break;
      }
      if (done.status === "permission") return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: `Waiting for a permission (${laneLabel(pick)}). Answer it, then build again.` };
      if (done.status !== "idle") {
        const why = isLimitError(done.error) ? "Its provider is out of quota: paused, retried after a cooldown, and still could not run." : `The agent stopped: ${(done.error ?? done.status).split("\n")[0]!.slice(0, 160)}`;
        return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: why };
      }
      // An empty step is not a built step: stage first, so no check is spent on nothing.
      const { staged } = await stageTask(dir);
      if (!staged) return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: "It changed nothing." };
      let run: { ok: boolean; output: string } = await runCheck(dir);
      // 1.24, micro-repair: a failed check gets one quick turn on the same model, shown only the
      // failure's excerpt, before the step is given up. The tests that reach the change run first;
      // the full check is always the gate that merges it.
      const ran = run as { command?: string | null; timedOut?: boolean };
      if (!run.ok && ran.command != null && !ran.timedOut && !this.stops.has(key)) {
        this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, note: "The check failed: one quick fix on the same model." } : x)) }));
        const fixed = await waitTurn(
          handle.run(microRepairPrompt(step, check, run.output), { timeoutMs: AGENT_WAIT_MS }).catch((error: unknown): TurnEnd => ({ status: "error", error: error instanceof Error ? error.message : String(error) })),
        );
        if (fixed.status === "idle" && !this.stops.has(key)) {
          await stageTask(dir);
          const fast = checkRunsTests(check) ? await affectedFirst(dir, fork) : null;
          run = fast && !fast.ok ? { ok: false, output: fast.output } : await runCheck(dir);
          if (run.ok) this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, note: "Fixed after Faro's check." } : x)) }));
        }
      }
      if (this.stops.has(key)) return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: "Stopped." };
      if (!run.ok) return { state: "failed", agentId: activeAgent, branch, cwd: dir, note: `The check failed: ${failureExcerpt(run.output, 300).split("\n")[0] ?? ""}` };
      await git(dir, ["commit", "-q", "-m", `Step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
      return { state: "ok", agentId: activeAgent, branch, cwd: dir, note: null };
    } catch (error) {
      return { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error) };
    } finally {
      if (lane) lanes.set(lane, Math.max(0, (lanes.get(lane) ?? 1) - 1));
    }
  }

  /**
   * Split what was built into draft PRs: one per wave, each on top of the one below, or a single
   * one. `preview` only plans it. Without it this pushes branches and opens drafts, so it runs
   * only from your tap on "Open N draft PRs".
   */
  async split(paseo: PaseoApi, cwd: string, mode: "stack" | "one", preview: boolean, deps: { open?: typeof openDraftPr } = {}): Promise<{ parts: PrPart[]; message: string; opened: boolean }> {
    const state = this.status(cwd);
    if (!state || state.state !== "done" || !state.integration) throw new Error("There is no finished parallel build here to split.");
    if (state.prs?.length) return { parts: state.prs, message: "Already opened.", opened: true };
    if (!state.baseBranch) throw new Error("The branch the build started from is unknown: open the PR from the build's worktree instead.");
    const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => "");
    const steps = planSteps(plan);
    const int = state.integration;
    const name = slug(int.branch.replace(/^.*\//, "") || "build");
    const planned =
      mode === "one"
        ? [{ branch: int.branch, base: state.baseBranch, title: steps.filter((s) => state.steps[s.index]?.state === "ok").map((s) => s.text).join("; ").slice(0, 120) || "Parallel build", body: ["Built in parallel by Faro.", "", "Steps:", ...steps.filter((s) => state.steps[s.index]?.state === "ok").map((s) => `- ${s.text}`)].join("\n"), steps: [] as number[] }]
        : wavePrs(steps, state.waveHeads, name, state.baseBranch);
    const parts: PrPart[] = [];
    for (const [i, p] of planned.entries()) {
      const head = mode === "one" ? "HEAD" : state.waveHeads[i]!.sha;
      const base = i === 0 || mode === "one" ? state.baseBranch : planned[i - 1]!.branch;
      const stat = await shortstat(int.cwd, i === 0 || mode === "one" ? (state.baseSha ?? state.baseBranch) : state.waveHeads[i - 1]!.sha, head);
      parts.push({ number: null, title: p.title, branch: p.branch, base, url: null, ...stat, draft: true });
    }
    if (preview) return { parts, message: "", opened: false };
    const key = normPath(cwd);
    // A second tap (or two clients together) must not push the same branches or open the same
    // stack twice. Re-read the state inside the lock: the first call may have just finished.
    if (this.splitting.has(key)) throw new Error("This build's PRs are already being opened.");
    this.splitting.add(key);
    try {
      const already = this.status(cwd);
      if (already?.prs?.length) return { parts: already.prs, message: "Already opened.", opened: true };
      const open = deps.open ?? openDraftPr;
      for (const [i, p] of planned.entries()) {
        // The branch for a wave is cut where the build stood after it; the one-PR branch is the build's own.
        if (mode === "stack") await git(int.cwd, ["branch", "-f", p.branch, state.waveHeads[i]!.sha]);
        const res = await open({ cwd: int.cwd, base: parts[i]!.base, head: p.branch, title: p.title, body: p.body, push: true });
        parts[i] = { ...parts[i]!, number: res.number, url: res.url };
        this.patch(cwd, { prs: parts });
      }
      return { parts, message: parts.length === 1 ? `Opened draft #${parts[0]!.number}.` : `Opened ${parts.length} draft PRs, stacked.`, opened: true };
    } finally {
      this.splitting.delete(key);
    }
  }
}
