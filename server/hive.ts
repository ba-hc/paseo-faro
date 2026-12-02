/**
 * The swarm runner (see `shared/hive.ts`). From your tap on Home:
 *
 * 1. a worktree for the swarm, branched off the project, and a planner in it (one tier down from a
 *    planning model) that writes `.faro/swarm.md`. Meanwhile Faro runs the check on your branch, so
 *    a check that is already red stops the swarm before any worker starts;
 * 2. the plan's lint, with no model: a step with no files, waits in a circle, paths that don't
 *    exist. The planner, still warm, fixes them once;
 * 3. the steps, rolling (shared/plan.ts rollingStarts): a step starts as soon as the steps it needs
 *    are merged and no running step shares a file with it, up to the swarm's size. Each is routed
 *    when it starts, built by a cheap model in its own worktree off the swarm's, checked against its
 *    own files, its diff's holds and the check, committed, and merged as soon as it passes, one
 *    merge at a time. A step that misses goes up a ladder first (shared/hive.ts HiveRung): one more
 *    turn for its model with what Faro saw, then a model one tier up in the same worktree. A turn
 *    that runs past its budget (three times its merged siblings' median) is stopped and the ladder
 *    takes over. Only then is a step failed, and a step that needs it is skipped; the others carry on;
 * 4. the check on the merged whole, and one push.
 *
 * Nothing touches your branch and nothing is pushed. Stop archives the models at work.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, ROLE_HIVE, type FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import {
  HIVE_MAX_STEPS,
  HIVE_META,
  HIVE_PLAN,
  escalatePrompt,
  escalationsAllowed,
  hiveId,
  hiveLine,
  hiveSpend,
  laterSpend,
  ladderNote,
  lintGates,
  lintNeedsFix,
  lintPlan,
  lintPrompt,
  outOfScope,
  pathKnown,
  plannerPrompt,
  repairPrompt,
  repoPaths,
  stepBudgetMs,
  stepHolds,
  widestRun,
  workerPrompt,
  type HiveGate,
  type HiveMiss,
  type HiveRung,
  type HiveStep,
  type HiveView,
  type PlanLint,
} from "../shared/hive";
import { doomedSteps, planSteps, rollOrder, rollingStarts, wavesOf, type PlanStep } from "../shared/plan";
import { pickConfig, type Pick } from "../shared/router";
import { knownRun } from "../shared/together";
import { trackLane } from "../shared/track";
import { readUsageTotals } from "../shared/turns";
import { stageTask } from "./autorun";
import { runCheck, runnableCheck } from "./check";
import { currentBranch, mergeBranch } from "./contract-build";
import { routeMeta, routeNow } from "./fleet";
import { COMMIT_TIMEOUT_MS, git } from "./git";
import { readHardChecks } from "./hardchecks";
import { runsOf, treeOf } from "./lab";
import { faroState } from "./state";

const KEY = "hive";
const PLANNER_WAIT_MS = 30 * 60_000;
/** The planner's one turn to fix what the lint found. */
const LINT_FIX_MS = 10 * 60_000;
/** How often a running turn is held against its budget. */
const POLL_MS = 60_000;
/** Kept so Overview can show a finished swarm; the oldest go first. */
const KEEP = 20;
/** The last tally waits this long after a swarm ends, so its last turns have written their totals. */
const TALLY_DELAY_MS = 8_000;

type Hive = HiveView & { projectId: string; root: string };

/** Seconds since the swarm started: how long its planner has taken. */
const sinceStart = (h: Hive): number => Math.max(0, Math.round((Date.now() - Date.parse(h.startedAt)) / 1000));
export type HiveNotice = { title: string; body: string; key: string; agentId: string | null };
/** What Faro's own look said about a lane's work on a step: the router learns from it (1.21). */
export type HiveLearn = { lane: string; signal: "verified" | "failed"; agentId: string };

type Created = { id: string; directory?: string | null; agents: { create(o: unknown): Promise<{ id: string }> } };
/** How a worker's turn ended, as Paseo reports it. */
type TurnEnd = { status: string; error?: string | null };
/** A turn as Faro saw it end: Paseo's status, "stopped" for Stop, and `overran` when Faro stopped it at its budget. */
type Settled = TurnEnd & { overran?: boolean };
type Handle = {
  waitForFinish(ms: number): Promise<TurnEnd>;
  run(text: string, opts: { timeoutMs: number }): Promise<TurnEnd>;
  reload(): Promise<unknown>;
  archive(): Promise<unknown>;
};
/** What Faro sees in a step's worktree once its model stops. */
type Verdict = { ok: true } | { ok: false; kind: HiveMiss; failure: string | null; note: string };
type Step = { index: number; text: string; files: string[] };

/** "… merged (2 fixed after the check, 1 by a stronger model)." */
const withLadder = (message: string, steps: ReadonlyArray<HiveStep>): string => {
  const extra = ladderNote(steps);
  return extra ? `${message.replace(/\.$/, "")} (${extra}).` : message;
};

/** A timer that never keeps the process up on its own. */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    (t as { unref?: () => void }).unref?.();
  });

/** The step's note for the second rung, by what Faro saw. */
const repairNote = (kind: HiveMiss, overran: boolean): string => {
  const late = overran ? "Past its time budget, stopped. " : "";
  if (kind === "empty") return `${late}It changed nothing: asked once more.`;
  if (kind === "scope") return `${late}It edited files outside its step: asked to undo them.`;
  if (kind === "hold") return `${late}Its diff weakens a test or holds a secret: asked to put it right.`;
  return `${late}The check failed: it's fixing that.`;
};

export class Hives {
  private readonly live = new Set<string>();
  private readonly stops = new Set<string>();
  /** Wakes a running swarm when Stop is pressed, so nothing waits on a model that is being archived. */
  private readonly wakes = new Map<string, { promise: Promise<void>; wake: () => void }>();
  /** Steps of each running swarm handed a tier up so far, against escalationsAllowed. */
  private readonly escalated = new Map<string, number>();
  /** Each swarm's merges (and worktrees branched off it), one at a time. */
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly notify: (note: HiveNotice) => Promise<void>;
  /** Tests: a turn's budget and how often it is looked at, and the last tally's wait, instead of minutes. */
  private readonly clock: { budget?: (finishedSecs: number[]) => number; pollMs?: number; tallyMs?: number };
  /** Each swarm's models (planner, workers, a tier up), for its spend: agent → its step (null for the planner). */
  private readonly crew = new Map<string, Map<string, number | null>>();
  /** Each swarm's tallies, one at a time, so an older read never lands after a newer one. */
  private readonly tallies = new Map<string, Promise<void>>();
  private readonly learn: ((outcome: HiveLearn) => void) | null;

  constructor(
    notify: (note: HiveNotice) => Promise<void>,
    clock: { budget?: (finishedSecs: number[]) => number; pollMs?: number; tallyMs?: number } = {},
    learn: ((outcome: HiveLearn) => void) | null = null,
  ) {
    this.notify = notify;
    this.clock = clock;
    this.learn = learn;
  }

  private join(id: string, agentId: string, step: number | null): void {
    (this.crew.get(id) ?? this.crew.set(id, new Map()).get(id)!).set(agentId, step);
  }

  /**
   * What the swarm's models spent, from the totals Faro writes on each one at every turn's end: one
   * small read per model, after each step and once more when the swarm ends.
   */
  private tally(paseo: PaseoApi, id: string, delayMs = 0): Promise<void> {
    const job = async () => {
      if (delayMs > 0) await sleep(delayMs);
      const crew = [...(this.crew.get(id) ?? [])];
      if (!crew.length) return;
      const reads = await Promise.all(
        crew.map(([agentId]) =>
          Promise.resolve()
            .then(() => paseo.agents.ref(agentId).refresh())
            .then((r) => readUsageTotals((r?.agent as { metadata?: Record<string, unknown> | null } | undefined)?.metadata))
            .catch(() => null),
        ),
      );
      const spend = hiveSpend(reads);
      if (!spend) return;
      const byStep = new Map<number, Array<(typeof reads)[number]>>();
      crew.forEach(([, step], i) => {
        if (step !== null) byStep.set(step, [...(byStep.get(step) ?? []), reads[i]]);
      });
      this.patch(id, (h) => ({
        spend: laterSpend(h.spend ?? null, spend),
        steps: h.steps.map((s, i) => (byStep.has(i) ? { ...s, spend: laterSpend(s.spend ?? null, hiveSpend(byStep.get(i)!)) } : s)),
      }));
    };
    const next = (this.tallies.get(id) ?? Promise.resolve()).then(job).catch(() => undefined);
    this.tallies.set(id, next);
    return next;
  }

  /** What Faro's look said about a lane's turn on a step, for the router. Never once Stop was pressed. */
  private judged(id: string, pick: Pick, agentId: string | null, ok: boolean): void {
    if (!this.learn || !agentId || this.halted(id)) return;
    try {
      this.learn({ lane: trackLane(pick.lane.provider, pick.lane.model), signal: ok ? "verified" : "failed", agentId });
    } catch {
      // Learning is best effort.
    }
  }

  private all(): Record<string, Hive> {
    return { ...((faroState.get(KEY) as unknown as Record<string, Hive> | undefined) ?? {}) };
  }

  private put(h: Hive): void {
    const all = this.all();
    all[h.id] = h;
    const ids = Object.keys(all).sort((a, b) => (all[b]!.startedAt ?? "").localeCompare(all[a]!.startedAt ?? ""));
    for (const old of ids.slice(KEEP)) if (!this.live.has(old)) delete all[old];
    faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  private patch(id: string, change: Partial<Hive> | ((h: Hive) => Partial<Hive>)): Hive | null {
    const cur = this.all()[id];
    if (!cur) return null;
    const next = { ...cur, ...(typeof change === "function" ? change(cur) : change) };
    this.put(next);
    return next;
  }

  /** A step's record. Once the swarm reads Stopped, a worker still winding down changes nothing. */
  private step(id: string, index: number, change: Partial<HiveStep>): void {
    if (this.all()[id]?.state === "stopped") return;
    this.patch(id, (h) => ({ steps: h.steps.map((s, i) => (i === index ? { ...s, ...change } : s)) }));
  }

  /** Stop was pressed (or the swarm already ended that way). */
  private halted(id: string): boolean {
    return this.stops.has(id) || this.all()[id]?.state === "stopped";
  }

  /** Resolves when Stop is pressed. */
  private stopSignal(id: string): Promise<void> {
    let entry = this.wakes.get(id);
    if (!entry) {
      let wake = () => undefined as void;
      const promise = new Promise<void>((resolve) => (wake = resolve));
      entry = { promise, wake };
      this.wakes.set(id, entry);
    }
    return entry.promise;
  }

  /** One at a time per swarm: merges into its worktree, and new worktrees branched off it. */
  private serial<T>(id: string, job: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(job);
    this.queues.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  /** The swarm whose worktree is this workspace. */
  byWorkspace(workspaceId: string): HiveView | null {
    const h = Object.values(this.all()).find((x) => x.workspaceId === workspaceId);
    if (!h) return null;
    const { projectId: _p, root: _r, ...view } = h;
    return view;
  }

  /**
   * Stops a running swarm now: the models at work (and a planner still planning) are archived,
   * best effort, and the swarm ends Stopped. Merged steps and every worktree stay.
   */
  async stop(paseo: PaseoApi | null, id: string): Promise<boolean> {
    const state = this.all()[id]?.state;
    if (!this.live.has(id) || !state || !["planning", "building", "checking"].includes(state)) return false;
    this.stops.add(id);
    const h = this.patch(id, { message: "Stopping: archiving the models at work." });
    this.stopSignal(id);
    this.wakes.get(id)?.wake();
    if (paseo && h) {
      const ids = h.steps.filter((s) => s.state === "run" || s.state === "check").flatMap((s) => (s.agentId ? [s.agentId] : []));
      if (h.planner.state === "run" && h.planner.agentId) ids.push(h.planner.agentId);
      await Promise.allSettled(ids.map((agentId) => paseo.agents.ref(agentId).archive()));
    }
    return true;
  }

  /** After a daemon restart nothing runs: a live swarm is stale. */
  recover(): void {
    const all = this.all();
    let changed = false;
    for (const [k, h] of Object.entries(all)) {
      if (["planning", "building", "checking"].includes(h.state) && !this.live.has(k)) {
        all[k] = { ...h, state: "stopped", message: "The daemon restarted. The worktrees are still there.", endedAt: new Date().toISOString(), steps: h.steps.map((s) => (s.state === "run" || s.state === "check" ? { ...s, state: "failed", note: "Stopped by a restart." } : s)) };
        changed = true;
      }
    }
    if (changed) faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  /** Makes the swarm's worktree and starts the planner; the rest runs in the background. */
  async start(paseo: PaseoApi, values: FaroValues | null, input: { cwd: string; projectId: string; task: string; size: number }): Promise<{ id: string; workspaceId: string }> {
    const size = Math.max(2, Math.min(8, Math.round(input.size)));
    const task = input.task.trim();
    const title = task.split("\n")[0]!.slice(0, 54);
    const planPick = (await routeNow(paseo, values, { kind: "plan", cheap: true }, input.cwd)).picks[0];
    if (!planPick || planPick.score <= -5) throw new Error("No model has quota to plan the swarm.");
    const check = await runnableCheck(input.cwd).catch(() => null);
    const ws = (await paseo.workspaces.create({ source: { kind: "worktree", cwd: input.cwd, projectId: input.projectId, action: "branch-off" }, title: `Swarm · ${title}` } as never)) as unknown as Created;
    const dir = ws.directory;
    if (!dir) throw new Error("The swarm's worktree has no folder.");
    const id = hiveId();
    const hive: Hive = {
      id,
      task,
      state: "planning",
      message: "The planner is splitting the task.",
      size,
      workspaceId: ws.id,
      cwd: dir,
      branch: await currentBranch(dir),
      planner: { agentId: null, model: planPick.lane.model ?? planPick.lane.provider, vendor: planPick.lane.vendor, state: "run", secs: null },
      steps: [],
      check: check?.command ?? null,
      final: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      gates: [],
      spend: null,
      projectId: input.projectId,
      root: input.cwd,
    };
    this.put(hive);
    const planner = await ws.agents.create({
      config: pickConfig(planPick),
      prompt: plannerPrompt(task, size),
      title: `⬡ Plan · ${title}`.slice(0, 70),
      labels: { [LABEL_ROLE]: ROLE_HIVE },
      metadata: { ...routeMeta(planPick, "plan"), [HIVE_META]: { id, role: "planner" } },
    });
    this.patch(id, (h) => ({ planner: { ...h.planner, agentId: planner.id } }));
    this.join(id, planner.id, null);
    this.live.add(id);
    this.stops.delete(id);
    void this.run(paseo, values, id, planner.id)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        this.patch(id, { state: "failed", message: text.split("\n")[0]!.slice(0, 200), endedAt: new Date().toISOString() });
        void this.notify({ title: "Swarm stopped", body: text.slice(0, 200), key: `hive:${id}:error`, agentId: planner.id });
      })
      .finally(() => {
        this.live.delete(id);
        this.stops.delete(id);
        this.escalated.delete(id);
        this.wakes.delete(id);
        this.queues.delete(id);
        void this.tally(paseo, id, this.clock.tallyMs ?? TALLY_DELAY_MS).finally(() => {
          this.crew.delete(id);
          this.tallies.delete(id);
        });
      });
    return { id, workspaceId: ws.id };
  }

  /** The open steps of the plan file, renumbered (needs point at the plan's own indexes). */
  private async readSteps(cwd: string): Promise<{ plan: string; steps: PlanStep[] }> {
    const plan = await readFile(join(cwd, HIVE_PLAN), "utf8").catch(() => "");
    const parsed = planSteps(plan).filter((s) => !s.done && !s.human).slice(0, HIVE_MAX_STEPS);
    const keep = new Map(parsed.map((s, i) => [s.index, i]));
    return { plan, steps: parsed.map((s, i) => ({ ...s, index: i, needs: s.needs.map((n) => keep.get(n)).filter((n): n is number => n !== undefined) })) };
  }

  /**
   * The check on your branch, before any worker spends anything: when it already fails, every step
   * would fail it too. A pass on this exact tree from before counts without running it again; a
   * failure is run twice, and a check that flips doesn't stop the swarm.
   */
  private async baseCheck(h: Hive): Promise<{ ok: boolean; flaky: boolean; output: string }> {
    const fine = { ok: true, flaky: false, output: "" };
    if (!h.check) return fine;
    const tree = await treeOf(h.cwd).catch(() => null);
    if (tree && [h.root, h.cwd].some((dir) => knownRun(runsOf(dir), tree, h.check!) === "pass")) return fine;
    const once = () => runCheck(h.cwd).catch((e: unknown) => ({ ok: false, command: null, output: e instanceof Error ? e.message : String(e), timedOut: false }));
    const first = await once();
    // No check Faro may run, or one that ran out of time: nothing to say about the branch.
    if (first.ok || !first.command || first.timedOut) return fine;
    const second = await once();
    if (second.ok) return { ok: true, flaky: true, output: "" };
    return { ok: false, flaky: false, output: failureExcerpt(second.output || first.output, 1200) };
  }

  private async run(paseo: PaseoApi, values: FaroValues | null, id: string, plannerId: string): Promise<void> {
    const h0 = this.all()[id]!;
    const stopped = this.stopSignal(id).then(() => ({ status: "stopped" }) as TurnEnd);
    const stop = () => this.finish(id, "stopped", "Stopped. The worktrees are still there.");
    // The branch's own check runs while the planner plans: both take minutes, neither needs the other.
    const base = this.baseCheck(h0);

    // 1. The plan.
    const planner = paseo.agents.ref(plannerId) as unknown as Handle;
    const done = await Promise.race([planner.waitForFinish(PLANNER_WAIT_MS), stopped]);
    if (this.stops.has(id)) return stop();
    if (done.status !== "idle") {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h) } }));
      throw new Error(done.status === "permission" ? "The planner waits for a permission: answer it in its chat, then start the swarm again." : `The planner stopped: ${(done.error ?? done.status).split("\n")[0]!.slice(0, 160)}`);
    }
    let { plan, steps } = await this.readSteps(h0.cwd);
    if (!steps.length) {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h) } }));
      throw new Error(`The planner wrote no steps to ${HIVE_PLAN}.`);
    }

    // 2. The plan's lint: no model. What it finds goes back to the planner once, while it is warm.
    const repo = repoPaths((await git(h0.cwd, ["ls-files", "-z"]).catch(() => "")).split("\0"));
    const lintOf = (list: PlanStep[]): PlanLint => lintPlan(list, (p) => pathKnown(p, repo));
    const issues = (l: PlanLint) => l.unscoped.length + l.cycle.length + l.unknown.length;
    let lint = lintOf(steps);
    let fixed = 0;
    if (lintNeedsFix(lint)) {
      this.patch(id, { message: "Faro's lint found gaps in the plan: the planner is fixing them." });
      const end = await Promise.race([planner.run(lintPrompt(lint), { timeoutMs: LINT_FIX_MS }).catch((): TurnEnd => ({ status: "error" })), stopped]);
      if (this.stops.has(id)) return stop();
      if (end.status === "idle") {
        const again = await this.readSteps(h0.cwd);
        const after = again.steps.length ? lintOf(again.steps) : null;
        if (after && issues(after) < issues(lint)) {
          fixed = issues(lint) - issues(after);
          ({ plan, steps } = again);
          lint = after;
        }
      }
    }
    const gates: HiveGate[] = [...lintGates(lint, fixed)];
    if (steps.length > 1 && widestRun(steps, h0.size) <= 1) gates.push({ k: "serial", n: steps.length });
    const waves = wavesOf(steps);
    // A planner that edited code anyway: keep it, so the merges below start from a clean tree.
    await stageTask(h0.cwd);
    await git(h0.cwd, ["reset", "-q", "--", HIVE_PLAN]).catch(() => undefined);
    const left = (await git(h0.cwd, ["diff", "--cached", "--name-only"]).catch(() => "")).trim();
    if (left) await git(h0.cwd, ["commit", "-q", "-m", "Swarm: the planner's changes"], { timeout: COMMIT_TIMEOUT_MS }).catch(() => undefined);
    this.patch(id, (h) => ({
      planner: { ...h.planner, state: "ok", secs: sinceStart(h) },
      steps: steps.map((s, i) => ({ text: s.text, files: s.files, needs: s.needs, wave: waves[i] ?? 1, state: "wait" as const, agentId: null, model: null, vendor: null, note: null, secs: null, at: null, rung: "first" as const, spend: null })),
      gates,
      message: h0.check ? `Checking your branch before the workers start: ${h0.check}` : `${steps.length} steps.`,
    }));

    // 3. The base: a branch whose check already fails would fail every step.
    const onBase = await Promise.race([base, stopped.then(() => null)]);
    if (this.stops.has(id) || !onBase) return stop();
    if (!onBase.ok) {
      this.patch(id, (h) => ({ final: { ok: false, output: onBase.output }, gates: [...h.gates, { k: "base-red", n: 1 }] }));
      return this.finish(id, "failed", "The check already fails on your branch, before any step. Fix it, then start the swarm again.", plannerId);
    }
    if (onBase.flaky) this.patch(id, (h) => ({ gates: [...h.gates, { k: "base-flaky", n: 1 }] }));
    this.patch(id, { state: "building", message: `${steps.length} steps.` });

    // 4. The steps, rolling: each starts when it can, each merges when it passes.
    const order = rollOrder(steps, h0.size, { strict: true });
    const started = new Set<number>();
    const running = new Set<number>();
    const merged = new Set<number>();
    const dead = new Set<number>();
    const work = new Map<number, Promise<void>>();
    /** This swarm's workers per lane right now: the router's own count is up to 8 s old. */
    const lanes = new Map<string, number>();
    const one = async (i: number): Promise<void> => {
      const step = steps[i]!;
      const pick = await this.pickFor(paseo, values, h0.root, lanes);
      if (!pick) {
        dead.add(i);
        this.step(id, i, { state: "failed", note: "No cheap model has quota left." });
        return;
      }
      lanes.set(pick.lane.key, (lanes.get(pick.lane.key) ?? 0) + 1);
      try {
        const r = await this.build(paseo, values, id, plan, step, pick);
        if (!r.ok || !r.branch || this.halted(id)) {
          dead.add(i);
          return;
        }
        const m = await this.serial(id, () => mergeBranch(h0.cwd, r.branch!, `Swarm step ${i + 1}: ${step.text}`.slice(0, 200)));
        if (!m.ok) {
          dead.add(i);
          this.step(id, i, { state: "failed", note: `Conflicts with the merged steps: ${m.conflict}` });
        } else {
          merged.add(i);
          this.step(id, i, { state: "ok" });
        }
      } finally {
        lanes.set(pick.lane.key, Math.max(0, (lanes.get(pick.lane.key) ?? 1) - 1));
        void this.tally(paseo, id);
      }
    };
    for (;;) {
      if (this.stops.has(id)) break;
      const state = { started, running, merged, dead };
      for (let doom = doomedSteps(order, state); doom.length; doom = doomedSteps(order, state)) {
        for (const i of doom) {
          dead.add(i);
          const dep = order.needs[i]!.find((d) => dead.has(d)) ?? 0;
          this.step(id, i, { state: "skipped", note: `Step ${dep + 1} didn't make it.` });
        }
      }
      for (const i of rollingStarts(steps, h0.size, state, order)) {
        started.add(i);
        running.add(i);
        work.set(
          i,
          one(i)
            .catch((error: unknown) => {
              dead.add(i);
              this.step(id, i, { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error) });
            })
            .finally(() => {
              running.delete(i);
              work.delete(i);
            }),
        );
      }
      if (!work.size) break;
      this.patch(id, { message: `${running.size} at work, ${merged.size} of ${steps.length} merged.` });
      await Promise.race([...work.values(), stopped]);
    }
    if (this.stops.has(id)) {
      for (const i of running) this.step(id, i, { state: "failed", note: "Stopped." });
      return stop();
    }
    // Never started (it shouldn't happen: a step left waiting always becomes startable).
    for (const [i, s] of this.all()[id]!.steps.entries()) if (s.state === "wait") this.step(id, i, { state: "skipped", note: "It never started." });

    // 5. The whole, checked.
    const hive = this.all()[id]!;
    const line = hiveLine(hive.steps);
    if (line.done === 0) return this.finish(id, "failed", "No step made it.", plannerId);
    if (hive.check) {
      this.patch(id, { state: "checking", message: `Checking the merged work: ${hive.check}` });
      const run = await runCheck(hive.cwd).catch((e: unknown) => ({ ok: false, output: e instanceof Error ? e.message : String(e), command: null }));
      this.patch(id, { final: { ok: run.ok, output: failureExcerpt(run.output ?? "", 1200) } });
      if (!run.ok) return this.finish(id, "partial", withLadder(`${line.done} of ${line.total} merged, but the check fails on the whole.`, hive.steps), plannerId);
    }
    if (line.failed) return this.finish(id, "partial", withLadder(`${line.done} of ${line.total} merged; ${line.failed} didn't make it.`, hive.steps), plannerId);
    return this.finish(id, "done", withLadder(hive.check ? `All ${line.total} steps merged and the check passes.` : `All ${line.total} steps merged. The repo has no check Faro may run: review it.`, hive.steps), plannerId);
  }

  private async finish(id: string, state: Hive["state"], message: string, agentId: string | null = null): Promise<void> {
    const h = this.patch(id, { state, message, endedAt: new Date().toISOString() });
    if (!h || state === "stopped") return;
    const title = state === "done" ? "Swarm finished" : state === "partial" ? "Swarm finished, with gaps" : "Swarm stopped";
    await this.notify({ title, body: `${h.task.split("\n")[0]!.slice(0, 60)}: ${message}`.slice(0, 200), key: `hive:${id}:${state}`, agentId });
  }

  /**
   * The cheap lanes, best first: one per vendor, and only the fast ones when any has quota. Asking
   * for three vendors used to pull a mid-tier model in for a third of the steps.
   */
  private async cheapPicks(paseo: PaseoApi, values: FaroValues | null, cwd: string, n: number): Promise<Pick[]> {
    const r = await routeNow(paseo, values, { kind: "build", cheap: true, count: Math.min(3, Math.max(1, n)) }, cwd);
    const usable = r.picks.filter((p) => p.score > -5);
    const fast = usable.filter((p) => p.lane.tier === "fast");
    return fast.length ? fast : usable;
  }

  /**
   * The lane for one step, routed as it starts (quota and load as they are now, not as they were
   * when the batch began): the best cheap lane with the fewest of this swarm's workers on it.
   */
  private async pickFor(paseo: PaseoApi, values: FaroValues | null, cwd: string, lanes: ReadonlyMap<string, number>): Promise<Pick | null> {
    const picks = await this.cheapPicks(paseo, values, cwd, 3).catch((): Pick[] => []);
    // A stable sort: on a tie the router's order stands.
    return [...picks].sort((a, b) => (lanes.get(a.lane.key) ?? 0) - (lanes.get(b.lane.key) ?? 0))[0] ?? null;
  }

  /** How long one turn of this swarm's steps may run: from the steps merged so far (stepBudgetMs). */
  private budget(id: string): number {
    const secs = (this.all()[id]?.steps ?? []).filter((s) => s.state === "ok").map((s) => s.secs ?? 0);
    return (this.clock.budget ?? stepBudgetMs)(secs);
  }

  /**
   * Waits out a worker's turn, looking at it every minute: past its budget Faro stops the turn
   * (the agent stays, so the ladder can still talk to it), and Stop ends the wait at once.
   */
  private async settle(id: string, handle: Handle, first?: Promise<TurnEnd>): Promise<Settled> {
    const began = Date.now();
    /** A turn Faro sent (run), else the agent's own wait: one at a time, kept across looks. */
    let turn = first ?? null;
    let wait: Promise<TurnEnd> | null = null;
    const stopped = this.stopSignal(id).then(() => ({ from: "stop" as const }));
    for (;;) {
      if (this.halted(id)) return { status: "stopped" };
      const left = began + this.budget(id) - Date.now();
      if (left <= 0) {
        await handle.reload().catch(() => undefined);
        return { status: "idle", overran: true };
      }
      const slice = Math.max(1, Math.min(left, this.clock.pollMs ?? POLL_MS));
      const pending = turn ?? (wait ??= handle.waitForFinish(slice));
      const r = await Promise.race([pending.then((end) => ({ from: "turn" as const, end })), sleep(slice).then(() => ({ from: "clock" as const })), stopped]);
      if (r.from === "stop") return { status: "stopped" };
      if (r.from === "clock") continue;
      if (r.end.status !== "timeout") return r.end;
      // That wait ran out on its own: start another (a run() that timed out hands over to the agent's wait).
      if (turn) turn = null;
      else wait = null;
    }
  }

  /**
   * Faro's own look at a step's worktree, cheapest first and with no model: anything changed at
   * all, only its own files (`files:`), nothing in its diff that would hold a merge (a skipped,
   * removed or loosened test, a secret), then the check. Leaves the worktree staged when it passes,
   * unstaged when it doesn't, so the next model sees its changes in `git diff`.
   */
  private async verdict(id: string, step: Step, dir: string, fork: string | null, check: string | null): Promise<Verdict> {
    const { staged } = await stageTask(dir);
    if (!staged) return { ok: false, kind: "empty", failure: null, note: "It changed nothing." };
    const miss = async (v: Verdict): Promise<Verdict> => {
      await git(dir, ["reset", "-q"]).catch(() => undefined);
      return v;
    };
    if (fork) {
      const changed = (await git(dir, ["diff", "--cached", "--name-only", "-z", fork]).catch(() => "")).split("\0").filter(Boolean);
      const out = outOfScope(changed, step.files);
      if (out.length) return miss({ ok: false, kind: "scope", failure: out.slice(0, 20).join("\n"), note: `It edited files outside its step: ${out.slice(0, 3).join(", ")}${out.length > 3 ? ", …" : ""}` });
      const holds = stepHolds(await readHardChecks(dir, { fresh: true, holdsOnly: true, base: fork }), step.text);
      if (holds.length) return miss({ ok: false, kind: "hold", failure: holds.join("\n"), note: `Held before merging: ${holds[0]}` });
    }
    if (check) {
      this.step(id, step.index, { state: "check" });
      const run = await runCheck(dir);
      if (!run.ok && run.command) return miss({ ok: false, kind: "check", failure: failureExcerpt(run.output, 2500), note: `The check failed: ${failureExcerpt(run.output, 300).split("\n")[0] ?? ""}` });
    }
    return { ok: true };
  }

  /**
   * One step: a worktree off the swarm's, a cheap model, Faro's gates and check, a commit. A miss
   * goes up the ladder before it fails: the same model once more with what Faro saw, then a model a
   * tier up (within the swarm's share). A permission wait, an error or a stop ends it at once: no
   * rung fixes those.
   */
  private async build(paseo: PaseoApi, values: FaroValues | null, id: string, plan: string, step: Step, pick: Pick): Promise<{ ok: boolean; branch: string | null }> {
    const h = this.all()[id]!;
    const started = Date.now();
    const secs = () => Math.round((Date.now() - started) / 1000);
    const named = (p: Pick) => p.lane.model ?? p.lane.provider;
    this.step(id, step.index, { state: "run", model: named(pick), vendor: pick.lane.vendor, note: null, rung: "first", at: new Date(started).toISOString() });
    let branch: string | null = null;
    const ended = (end: TurnEnd) => {
      const note = end.status === "stopped" ? "Stopped." : end.status === "permission" ? "It waits for a permission: answer it in its chat." : `It stopped: ${(end.error ?? end.status).split("\n")[0]!.slice(0, 140)}`;
      this.step(id, step.index, { state: "failed", note, secs: secs() });
      return { ok: false, branch };
    };
    try {
      // Branched off the swarm's worktree between two merges, never during one.
      const ws = await this.serial(id, async () => (await paseo.workspaces.create({ source: { kind: "worktree", cwd: h.cwd, projectId: h.projectId, action: "branch-off" }, title: `⬡ ${step.index + 1} · ${step.text}`.slice(0, 70) } as never)) as unknown as Created);
      const dir = ws.directory;
      if (!dir) throw new Error("Its worktree has no folder.");
      branch = await currentBranch(dir);
      // Where the step forked: its scope and its holds are read from here, not from your default branch.
      const fork = (await git(dir, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
      /** The agent on the step now, for what the router learns. */
      let current: string | null = null;
      const begin = async (p: Pick, prompt: string, rung: HiveRung): Promise<Handle> => {
        const agent = await ws.agents.create({
          config: pickConfig(p),
          prompt,
          title: `⬡ ${step.text}`.slice(0, 70),
          labels: { [LABEL_ROLE]: ROLE_HIVE },
          metadata: { ...routeMeta(p, "build"), [HIVE_META]: { id, role: "worker", step: step.index, rung } },
        });
        const handle = paseo.agents.ref(agent.id) as unknown as Handle;
        this.join(id, agent.id, step.index);
        current = agent.id;
        // Stop came while it was being made: it goes with the rest.
        if (this.halted(id)) await handle.archive().catch(() => undefined);
        else this.step(id, step.index, { agentId: agent.id });
        return handle;
      };

      // Rung 1: the cheap model, from the plan.
      let handle = await begin(pick, workerPrompt(h.task, plan, step, h.check), "first");
      let end = await this.settle(id, handle);
      if (end.status !== "idle") return ended(end);
      let v = await this.verdict(id, step, dir, fork, h.check);

      // Rung 2: the same model once more, its context still warm, with what Faro saw.
      if (!v.ok && !this.halted(id)) {
        this.step(id, step.index, { state: "run", rung: "repair", note: repairNote(v.kind, !!end.overran) });
        end = await this.settle(id, handle, handle.run(repairPrompt(step, h.check, v.failure, v.kind, !!end.overran), { timeoutMs: 2 * 60 * 60_000 }));
        if (end.status !== "idle") return ended(end);
        v = await this.verdict(id, step, dir, fork, h.check);
      }
      // The cheap lane's record: it passed Faro's look on its own (once more counts), or it didn't.
      this.judged(id, pick, current, v.ok);

      // Rung 3: a model one tier up takes over the same worktree, within the swarm's share.
      let up: Pick | null = null;
      if (!v.ok && !this.halted(id) && (this.escalated.get(id) ?? 0) < escalationsAllowed(h.steps.length)) {
        const r = await routeNow(paseo, values, { kind: "build", cheap: true, escalate: true, count: 2 }, h.root).catch(() => null);
        up = r?.picks.find((p) => p.score > -5 && p.lane.key !== pick.lane.key) ?? null;
        if (up) {
          this.escalated.set(id, (this.escalated.get(id) ?? 0) + 1);
          this.step(id, step.index, { state: "run", rung: "escalate", model: named(up), vendor: up.lane.vendor, note: `${named(pick)} missed: handed one tier up.` });
          handle = await begin(up, escalatePrompt(h.task, plan, step, h.check, v.failure, named(pick), v.kind), "escalate");
          end = await this.settle(id, handle);
          if (end.status !== "idle") return ended(end);
          v = await this.verdict(id, step, dir, fork, h.check);
          this.judged(id, up, current, v.ok);
        }
      }

      if (this.halted(id)) return ended({ status: "stopped" });
      if (!v.ok) {
        this.step(id, step.index, { state: "failed", note: end.overran ? `${v.note} (stopped at its time budget)` : v.note, secs: secs() });
        return { ok: false, branch };
      }
      await git(dir, ["commit", "-q", "-m", `Swarm step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
      const rung = this.all()[id]?.steps[step.index]?.rung ?? "first";
      const note = rung === "repair" ? "Fixed after Faro's check." : rung === "escalate" && up ? `Done by ${named(up)} after ${named(pick)} missed.` : null;
      this.step(id, step.index, { secs: secs(), note });
      return { ok: true, branch };
    } catch (error) {
      this.step(id, step.index, { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error), secs: secs() });
      return { ok: false, branch };
    }
  }
}
