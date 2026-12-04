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
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, ROLE_HIVE, type FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import {
  HIVE_MAX_STEPS,
  HIVE_META,
  HIVE_PLAN,
  LIMIT_CONTINUE_TEXT,
  LIMIT_RETRIES,
  LIMIT_RETRY_MS,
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
import { releaseOwner, claimFiles, type Ownership } from "../shared/ownership";
import { pickConfig, type Pick } from "../shared/router";
import { knownRun } from "../shared/together";
import { trackLane } from "../shared/track";
import { readUsageTotals } from "../shared/turns";
import { stageTask } from "./autorun";
import { runCheck, runnableCheck } from "./check";
import { affectedFirst, checkRunsTests, currentBranch, mergeBranch, MICRO_REPAIR_EXCERPT } from "./contract-build";
import { routeMeta, routeNow } from "./fleet";
import { COMMIT_TIMEOUT_MS, git, parseNumstat } from "./git";
import { readHardChecks } from "./hardchecks";
import { runsOf, treeOf } from "./lab";
import { isLimitError } from "./limits";
import { faroState } from "./state";
import { backoffDelay, isRateLimitFailure, microOutcome, microPlan, nextRateLimitAction, BACKOFF_MAX_MS, RETRY_AFTER_CAP_MS } from "./swarm/backoff";
import { SwarmBudget } from "./swarm/budget";
import { LaneBroker, laneKey, type LanePermit, type SwarmLane } from "./swarm/lanes";
import { HIVE_LEASE_KEY, LeaseBook, LEASE_TTL_MS, type StepLease } from "./swarm/leases";
import { copyLeases, markLaneExhausted } from "./swarm/exhaust";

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
/** A step diff names at most this many files, and carries at most this much patch (120 KB). */
const DIFF_MAX_FILES = 50;
const DIFF_MAX_BYTES = 120 * 1024;
/** How long a step-diff git read may take; a huge generated file must not hang the card. */
const DIFF_TIMEOUT_MS = 20_000;

/**
 * Where a step's worktree was, kept after its turn ends so the DAG can show its diff and Retry can
 * go on in the same tree. `base` is the commit it forked from: diffs are against that, not HEAD.
 */
export type StepWorktree = { dir: string; branch: string | null; base: string | null; workspaceId: string | null };

type Hive = HiveView & { projectId: string; root: string; worktrees?: Record<string, StepWorktree> };

export type HiveStepDiff = {
  stepIndex: number;
  title: string;
  files: Array<{ path: string; adds: number; dels: number }>;
  patch: string;
  truncated?: boolean;
};

export type HiveDiffResult = { ok: boolean; diff: HiveStepDiff | null; message: string };
export type HiveRetryResult = { ok: boolean; retried: number[]; message: string };

/** A worktree folder that is really there (a deleted one reads as gone, not as an error). */
const dirExists = (dir: string): Promise<boolean> => stat(dir).then((s) => s.isDirectory(), () => false);

/** Seconds since the swarm started: how long its planner has taken. */
const sinceStart = (h: Hive, now = Date.now()): number => Math.max(0, Math.round((now - Date.parse(h.startedAt)) / 1000));
export type HiveNotice = { title: string; body: string; key: string; agentId: string | null };
/** What Faro's own look said about a lane's work on a step: the router learns from it (1.21). */
export type HiveLearn = { lane: string; signal: "verified" | "failed"; agentId: string; /** 1.24: how long the step had run when it was judged. */ durationMs?: number };

/** The swarm runtime's knobs (1.23), nested to leave the older clock fields where they were. */
export type SwarmClock = {
  /** Per-subscription caps; see `swarmSubCaps` in server/swarm/lanes.ts. */
  caps?: Record<string, number>;
  /** Whole-swarm ceiling. A running step always finishes. */
  maxTokens?: number | null;
  maxUsd?: number | null;
  leaseTtlMs?: number;
  backoff?: { baseMs?: number; maxMs?: number; jitter?: number; retryAfterCapMs?: number | null; random?: () => number };
};

/** Tests: minutes become milliseconds, and clocks/timers are injected so nothing really sleeps. */
export type HiveClock = {
  budget?: (finishedSecs: number[]) => number;
  pollMs?: number;
  tallyMs?: number;
  limitMs?: number;
  limitTries?: number;
  /** After a provider's quota retries run out, hand the step to another vendor at the same tier. */
  crossVendorFallback?: boolean;
  swarm?: SwarmClock;
  /** The same knobs at the top level, for a caller that does not want a nested object. */
  caps?: Record<string, number>;
  maxTokens?: number | null;
  maxUsd?: number | null;
  leaseTtlMs?: number;
  backoff?: SwarmClock["backoff"];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};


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
  /** What a swarm's models spent, for the token/cost ceiling (1.23). */
  private readonly budgets = new Map<string, SwarmBudget>();
  /** Files claimed by each running step of a swarm (1.23): a second writer is refused. */
  private readonly owners = new Map<string, Ownership>();
  /** Permits and queues per subscription, shared by every swarm in this daemon. */
  private readonly laneBroker: LaneBroker;
  /** Running-step leases, persisted beside the hive records so a restart can re-queue them. */
  private readonly leases: LeaseBook;
  /** `hive:step` → lease id, for the heartbeat and the release. */
  private readonly stepLeases = new Map<string, string>();
  /** `hive:step` → the workspace handle a step's worktree belongs to, for a Retry in this process. */
  private readonly stepSpaces = new Map<string, Created>();
  /** Stop also cancels a step still waiting for a subscription slot. */
  private readonly aborters = new Map<string, AbortController>();
  private readonly nowMs: () => number;
  private readonly nap: (ms: number) => Promise<void>;
  /** Tests: a turn's budget and how often it is looked at, the last tally's wait, quota retries and the swarm runtime knobs, instead of minutes. */
  private readonly clock: HiveClock;
  /** Each swarm's models (planner, workers, a tier up), for its spend: agent → its step (null for the planner). */
  private readonly crew = new Map<string, Map<string, number | null>>();
  /** Each swarm's tallies, one at a time, so an older read never lands after a newer one. */
  private readonly tallies = new Map<string, Promise<void>>();
  /** Swarms whose last turn has ended, so the tally that finishes last can clear the crew. */
  private readonly ended = new Set<string>();
  /**
   * Each swarm's models whose totals can no longer move (1.24): finished on two tallies in a row
   * with the same totals, or archived. A tally reads only the others, so a swarm of N steps costs
   * O(N) reads over its life instead of O(N²). Retry thaws the agents of the steps it runs again.
   */
  private readonly settled = new Map<string, Map<string, { totals: ReturnType<typeof readUsageTotals>; frozen: boolean }>>();
  /** The latest API seen, for a Retry call that names only its swarm. */
  private lastPaseo: PaseoApi | null = null;
  private readonly learn: ((outcome: HiveLearn) => void) | null;

  constructor(notify: (note: HiveNotice) => Promise<void>, clock: HiveClock = {}, learn: ((outcome: HiveLearn) => void) | null = null) {
    this.notify = notify;
    this.clock = clock;
    this.learn = learn;
    this.nowMs = clock.now ?? (() => Date.now());
    this.nap = clock.sleep ?? sleep;
    this.laneBroker = new LaneBroker(clock.caps ?? clock.swarm?.caps ?? {}, this.nowMs);
    const store = {
      read: () => faroState.get<Record<string, StepLease>>(HIVE_LEASE_KEY) ?? {},
      // A shallow copy of each lease (flat records): a heartbeat every minute must not round-trip the
      // whole map through JSON.
      write: (all: Record<string, StepLease>) => faroState.set(HIVE_LEASE_KEY, copyLeases(all) as never),
    };
    this.leases = new LeaseBook({
      now: this.nowMs,
      ttlMs: clock.leaseTtlMs ?? clock.swarm?.leaseTtlMs ?? LEASE_TTL_MS,
      store,
    });
  }

  private join(id: string, agentId: string, step: number | null): void {
    (this.crew.get(id) ?? this.crew.set(id, new Map()).get(id)!).set(agentId, step);
  }

  /**
   * What the swarm's models spent, from the totals Faro writes on each one at every turn's end: one
   * small read per model, after each step and once more when the swarm ends.
   */
  private tally(paseo: PaseoApi, id: string, delayMs = 0): Promise<void> {
    // A worker winding down after Stop may tally one last time after the final tally cleared the
    // crew. A swarm that is neither live nor ended has nothing left to read: don't leave a new
    // entry in `tallies` for it.
    if (!this.live.has(id) && !this.ended.has(id)) return Promise.resolve();
    const job = async () => {
      if (delayMs > 0) await this.nap(delayMs);
      const crew = [...(this.crew.get(id) ?? [])];
      if (!crew.length) return;
      const seen = this.settled.get(id) ?? this.settled.set(id, new Map()).get(id)!;
      const record = this.all()[id];
      /** A step (or the planner) Faro is done with: its model gets no new turn unless Retry thaws it. */
      const stepDone = (step: number | null): boolean => {
        if (!record) return false;
        if (step === null) return record.planner.state !== "run";
        const state = record.steps[step]?.state;
        return state === "ok" || state === "failed" || state === "skipped";
      };
      const reads = await Promise.all(
        crew.map(([agentId, step]) => {
          const kept = seen.get(agentId);
          if (kept?.frozen) return Promise.resolve(kept.totals);
          return Promise.resolve()
            .then(() => paseo.agents.ref(agentId).refresh())
            .then((r) => {
              const agent = r?.agent as { metadata?: Record<string, unknown> | null; status?: string; archivedAt?: string | null } | undefined;
              const totals = readUsageTotals(agent?.metadata);
              const idle = !!agent && agent.status !== "running" && agent.status !== "initializing";
              const finished = !!agent?.archivedAt || (idle && stepDone(step));
              if (!finished) seen.delete(agentId);
              else {
                // Frozen on the second finished read with unchanged totals: the turn-end write has landed.
                const same = !!kept && (kept.totals?.tokens ?? 0) === (totals?.tokens ?? 0) && (kept.totals?.usd ?? null) === (totals?.usd ?? null);
                seen.set(agentId, { totals, frozen: same });
              }
              return totals;
            })
            .catch(() => kept?.totals ?? null);
        }),
      );
      const spend = hiveSpend(reads);
      if (!spend) return;
      this.budgets.get(id)?.observe(spend);
      const byStep = new Map<number, Array<(typeof reads)[number]>>();
      crew.forEach(([, step], i) => {
        if (step !== null) byStep.set(step, [...(byStep.get(step) ?? []), reads[i]]);
      });
      this.patch(id, (h) => ({
        spend: laterSpend(h.spend ?? null, spend),
        steps: h.steps.map((s, i) => (byStep.has(i) ? { ...s, spend: laterSpend(s.spend ?? null, hiveSpend(byStep.get(i)!)) } : s)),
      }));
    };
    const marker: { promise?: Promise<void> } = {};
    const next = (this.tallies.get(id) ?? Promise.resolve())
      .then(job)
      .catch(() => undefined)
      .finally(() => {
        // A turn that ended just after the last tally queued one more read: it clears the crew instead.
        if (this.tallies.get(id) === marker.promise && this.ended.has(id)) {
          this.crew.delete(id);
          this.settled.delete(id);
          this.tallies.delete(id);
          this.ended.delete(id);
        }
      });
    marker.promise = next;
    this.tallies.set(id, next);
    return next;
  }

  /** What Faro's look said about a lane's turn on a step, for the router. Never once Stop was pressed. */
  private judged(id: string, pick: Pick, agentId: string | null, ok: boolean, since?: number): void {
    if (!this.learn || !agentId || this.halted(id)) return;
    try {
      const durationMs = since !== undefined ? Math.max(0, this.nowMs() - since) : undefined;
      this.learn({ lane: trackLane(pick.lane.provider, pick.lane.model), signal: ok ? "verified" : "failed", agentId, ...(durationMs !== undefined ? { durationMs } : {}) });
    } catch {
      // Learning is best effort.
    }
  }

  /** The swarm's token/cost ceiling: created for every swarm, unlimited unless configured. */
  private budgetOf(id: string): SwarmBudget {
    let budget = this.budgets.get(id);
    if (!budget) {
      budget = new SwarmBudget({
        // An explicit null at the top level turns a nested ceiling off, rather than falling through.
        maxTokens: this.clock.maxTokens !== undefined ? this.clock.maxTokens : (this.clock.swarm?.maxTokens ?? null),
        maxUsd: this.clock.maxUsd !== undefined ? this.clock.maxUsd : (this.clock.swarm?.maxUsd ?? null),
      });
      this.budgets.set(id, budget);
    }
    return budget;
  }

  /** Feeds the spend Faro already stored, then says why no new step may start. */
  private budgetReason(id: string): string | null {
    const budget = this.budgetOf(id);
    budget.observe(this.all()[id]?.spend ?? null);
    return budget.stopReason();
  }

  /** Why a step may not write its files now, or null after claiming them. */
  private claimStep(id: string, index: number, files: readonly string[]): string | null {
    const owner = `step-${index}`;
    const claim = claimFiles(this.owners.get(id) ?? {}, owner, files);
    if (!claim.ok) return `Another running step owns ${claim.conflicts[0]!.path}.`;
    this.owners.set(id, claim.ownership);
    return null;
  }

  private releaseStep(id: string, index: number): void {
    const owner = `step-${index}`;
    const ownership = this.owners.get(id);
    if (ownership) this.owners.set(id, releaseOwner(ownership, owner));
  }

  /** Opens a lease for a step that is about to get its worktree, before any model starts. */
  private leaseStart(id: string, step: number, dir: string | null, branch: string | null): void {
    const lease = this.leases.start({ hiveId: id, step, dir, branch });
    this.stepLeases.set(`${id}:${step}`, lease.id);
  }

  /** Points an open lease at the worktree once Paseo has made it. */
  private leasePlace(id: string, step: number, dir: string, branch: string | null): void {
    const lease = this.stepLeases.get(`${id}:${step}`);
    if (lease) this.leases.update(lease, { dir, branch });
  }

  /** A running step's heartbeat; called on every poll and around its check. */
  private leaseBeat(id: string, step: number | undefined): void {
    if (step === undefined) return;
    const lease = this.stepLeases.get(`${id}:${step}`);
    if (lease) this.leases.heartbeat(lease);
  }

  private leaseDone(id: string, step: number): void {
    const key = `${id}:${step}`;
    const lease = this.stepLeases.get(key);
    if (!lease) return;
    this.leases.release(lease);
    this.stepLeases.delete(key);
  }

  /** Keeps a step's worktree in the swarm record, so a diff or a retry outlives its turn. */
  private rememberWorktree(id: string, step: number, info: StepWorktree): void {
    this.patch(id, (h) => ({ worktrees: { ...(h.worktrees ?? {}), [String(step)]: info } }));
  }

  /** A step's preserved worktree: what the runner recorded, else a live lease (records from before). */
  private worktreeFor(id: string, step: number): StepWorktree | null {
    const saved = this.all()[id]?.worktrees?.[String(step)];
    if (saved) return saved;
    const lease = this.leases.list().find((l) => l.hiveId === id && l.step === step && !!l.dir);
    return lease?.dir ? { dir: lease.dir, branch: lease.branch, base: null, workspaceId: null } : null;
  }

  /**
   * The commit a step forked from. The runner records it when it makes the worktree; for a lease
   * from before that, the merge base with the swarm's branch is the same point.
   */
  private async diffBase(h: Hive, step: number, wt: StepWorktree): Promise<string | null> {
    if (wt.base) return wt.base;
    const branch = wt.branch ?? (await currentBranch(wt.dir));
    const target = (await git(h.cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    const raw = branch && target ? await git(wt.dir, ["merge-base", branch, target]).catch(() => "") : "";
    const base = raw.trim();
    if (base) this.rememberWorktree(h.id, step, { ...wt, base });
    return base || null;
  }

  /** A worker in a preserved worktree: the workspace that owns it, a global agent at its cwd, or the last agent. */
  private async spawnInWorktree(paseo: PaseoApi, dir: string, workspaceId: string | null, agent: Record<string, unknown>): Promise<{ id: string }> {
    if (workspaceId) {
      const workspaces = paseo.workspaces as unknown as { ref?: (workspace: string) => { agents?: { create?: (o: unknown) => Promise<{ id: string }> } } };
      if (typeof workspaces.ref === "function") {
        try {
          const ws = workspaces.ref(workspaceId);
          const create = ws?.agents?.create;
          if (create) return await create.call(ws!.agents, agent);
        } catch {
          // A workspace archived with the swarm: fall back to the folder itself.
        }
      }
    }
    const agents = paseo.agents as unknown as { create?: (o: Record<string, unknown>) => Promise<{ id: string }> };
    if (typeof agents.create === "function") return agents.create.call(paseo.agents, { ...agent, cwd: dir });
    throw new Error("Paseo can't open the step's preserved worktree.");
  }

  /** A run's maps are dropped once its last turn ends; a retry may start before the last tally lands. */
  private windDown(paseo: PaseoApi, id: string): void {
    this.live.delete(id);
    this.stops.delete(id);
    this.escalated.delete(id);
    this.wakes.delete(id);
    this.queues.delete(id);
    this.aborters.get(id)?.abort();
    this.aborters.delete(id);
    this.budgets.delete(id);
    this.owners.delete(id);
    this.leases.releaseHive(id);
    for (const key of this.stepLeases.keys()) if (key.startsWith(`${id}:`)) this.stepLeases.delete(key);
    this.ended.add(id);
    void this.tally(paseo, id, this.clock.tallyMs ?? TALLY_DELAY_MS);
  }

  private all(): Record<string, Hive> {
    return { ...((faroState.get(KEY) as unknown as Record<string, Hive> | undefined) ?? {}) };
  }

  private put(h: Hive): void {
    const all = this.all();
    all[h.id] = h;
    const ids = Object.keys(all).sort((a, b) => (all[b]!.startedAt ?? "").localeCompare(all[a]!.startedAt ?? ""));
    for (const old of ids.slice(KEEP)) {
      if (this.live.has(old)) continue;
      delete all[old];
      for (const key of this.stepSpaces.keys()) if (key.startsWith(`${old}:`)) this.stepSpaces.delete(key);
    }
    faroState.set(KEY, all as never);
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
    // A worker winding down after the swarm ended must not create a wake entry nobody will delete.
    if (!this.live.has(id)) return Promise.resolve();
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
    // A turn that raced Stop may ask for one last merge after the queue was dropped; run it, but
    // don't recreate the queue map entry for a swarm that is no longer live.
    if (!this.live.has(id)) return job();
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
    const { projectId: _p, root: _r, worktrees: _w, ...view } = h;
    return view;
  }

  /**
   * Stops a running swarm now: the models at work (and a planner still planning) are archived,
   * best effort, and the swarm ends Stopped. Merged steps and every worktree stay.
   */
  async stop(paseo: PaseoApi | null, id: string): Promise<boolean> {
    if (paseo) this.lastPaseo = paseo;
    const state = this.all()[id]?.state;
    if (!this.live.has(id) || !state || !["planning", "building", "checking"].includes(state)) return false;
    this.stops.add(id);
    const h = this.patch(id, { message: "Stopping: archiving the models at work." });
    this.stopSignal(id);
    this.wakes.get(id)?.wake();
    this.aborters.get(id)?.abort();
    // Stop is final: no restart will resume these steps, so their leases have nothing left to guard.
    this.leases.releaseHive(id);
    for (const key of this.stepLeases.keys()) if (key.startsWith(`${id}:`)) this.stepLeases.delete(key);
    if (paseo && h) {
      const ids = h.steps.filter((s) => s.state === "run" || s.state === "check").flatMap((s) => (s.agentId ? [s.agentId] : []));
      if (h.planner.state === "run" && h.planner.agentId) ids.push(h.planner.agentId);
      await Promise.allSettled(ids.map((agentId) => paseo.agents.ref(agentId).archive()));
    }
    return true;
  }

  /**
   * One step's worktree against the commit it forked from: the files git counted and a unified
   * patch, cut at 50 files and 120 KB so the drawer never has to chew a generated tree. Binary
   * files are listed with zero lines and never make this throw.
   */
  async stepDiff(id: string, stepIndex: number): Promise<HiveDiffResult> {
    const h = this.all()[id];
    if (!h) return { ok: false, diff: null, message: "No such swarm." };
    const step = h.steps[stepIndex];
    if (!step) return { ok: false, diff: null, message: "No such step." };
    const wt = this.worktreeFor(id, stepIndex);
    if (!wt || !(await dirExists(wt.dir))) return { ok: false, diff: null, message: "Its worktree is gone." };
    const base = await this.diffBase(h, stepIndex, wt);
    if (!base) return { ok: false, diff: null, message: "Its base commit is unknown." };
    // A step that ended may have left new files untracked: intent-to-add makes them part of the diff
    // without touching what they hold. A running step keeps its index as its model left it.
    if (step.state !== "run" && step.state !== "check") await git(wt.dir, ["add", "-N", "-A", "--", "."], { timeout: DIFF_TIMEOUT_MS }).catch(() => undefined);
    const raw = await git(wt.dir, ["diff", "--no-ext-diff", "--no-textconv", base, "--numstat", "-z", "-M"], { timeout: DIFF_TIMEOUT_MS }).catch(() => null);
    if (raw === null) return { ok: false, diff: null, message: "Its worktree can't be read." };
    const all = [...parseNumstat(raw).entries()].map(([path, n]) => ({ path, adds: n.additions, dels: n.deletions }));
    const files = all.slice(0, DIFF_MAX_FILES);
    let truncated = all.length > files.length;
    let patch = "";
    if (files.length) {
      const specs = files.map((f) => `:(top,literal)${f.path}`);
      const text = await git(wt.dir, ["diff", "--no-ext-diff", "--no-textconv", base, "--", ...specs], { timeout: DIFF_TIMEOUT_MS }).catch(() => null);
      if (text === null) {
        // A patch git refused or could not buffer is still a diff we found: say it was trimmed.
        truncated = true;
      } else {
        const bytes = Buffer.from(text, "utf8");
        if (bytes.length > DIFF_MAX_BYTES) {
          // Cut on a byte boundary, then step back off a split code point so the re-encoded text
          // never grows past the cap.
          patch = bytes.subarray(0, DIFF_MAX_BYTES).toString("utf8");
          while (Buffer.byteLength(patch, "utf8") > DIFF_MAX_BYTES) patch = patch.slice(0, -1);
          truncated = true;
        } else {
          patch = text;
        }
      }
    }
    return { ok: true, diff: { stepIndex, title: step.text, files, patch, truncated }, message: "" };
  }

  /**
   * Runs only the failed steps of a finished swarm again, each in its preserved worktree, within
   * its subscription's lane and the swarm's budget. Refuses while the swarm is still at work or
   * stopping, and once every step has merged. Returns as soon as the retry is queued.
   */
  async retry(paseo: PaseoApi, values: FaroValues | null, id: string, steps?: number[]): Promise<HiveRetryResult>;
  async retry(paseo: PaseoApi, id: string, steps?: number[]): Promise<HiveRetryResult>;
  async retry(id: string, steps?: number[]): Promise<HiveRetryResult>;
  async retry(first: PaseoApi | string, second?: FaroValues | null | string | number[], third?: string | number[], fourth?: number[]): Promise<HiveRetryResult> {
    let paseo: PaseoApi | null;
    let values: FaroValues | null = null;
    let id: string;
    let steps: number[] | undefined;
    if (typeof first === "string") {
      paseo = this.lastPaseo;
      id = first;
      steps = Array.isArray(second) ? second : undefined;
    } else {
      paseo = first;
      this.lastPaseo = first;
      if (typeof second === "string") {
        id = second;
        steps = Array.isArray(third) ? third : undefined;
      } else {
        values = (second ?? null) as FaroValues | null;
        id = typeof third === "string" ? third : "";
        steps = Array.isArray(fourth) ? fourth : undefined;
      }
    }
    const h = this.all()[id];
    if (!h) return { ok: false, retried: [], message: "No such swarm." };
    if (this.stops.has(id)) return { ok: false, retried: [], message: "The swarm is stopping." };
    if (this.live.has(id) || ["planning", "building", "checking"].includes(h.state)) {
      return { ok: false, retried: [], message: "The swarm is still running: let it finish or stop it first." };
    }
    if (h.state === "done") return { ok: false, retried: [], message: "Every step already merged: there is nothing to retry." };
    // A stopped swarm may also hold steps a restart queued again (their lease expired) or that
    // never started: they resume with the failed ones, instead of staying "wait" forever.
    const failed = h.steps.flatMap((s, i) => (s.state === "failed" || (h.state === "stopped" && s.state === "wait") ? [i] : []));
    if (!failed.length) return { ok: false, retried: [], message: "No step failed: there is nothing to retry." };
    let chosen = failed;
    if (steps) {
      const asked = new Set(steps.filter((n) => Number.isInteger(n) && n >= 0));
      chosen = failed.filter((i) => asked.has(i));
      if (!chosen.length) return { ok: false, retried: [], message: "Only failed steps can be retried." };
    }
    // The models of the steps run again may take new turns: their totals are live again.
    const thawed = this.settled.get(id);
    if (thawed) for (const [agentId, step] of this.crew.get(id) ?? []) if (step !== null && chosen.includes(step)) thawed.delete(agentId);
    const budget = this.budgetReason(id);
    if (budget) return { ok: false, retried: [], message: `The swarm's budget was reached: ${budget}.` };
    if (!paseo) return { ok: false, retried: [], message: "The swarm has no daemon to retry with." };
    const prior = new Map(chosen.map((i) => [i, h.steps[i]?.note ?? null]));
    this.patch(id, (x) => ({
      state: "building",
      message: `Retrying ${chosen.length} failed step${chosen.length === 1 ? "" : "s"}.`,
      endedAt: null,
      final: null,
      steps: x.steps.map((s, i) => (chosen.includes(i) ? { ...s, state: "wait" as const, note: "Queued again by Retry.", secs: null, at: null, rate: null } : s)),
    }));
    this.live.add(id);
    this.stops.delete(id);
    this.ended.delete(id);
    this.budgetOf(id);
    this.aborters.set(id, new AbortController());
    void this.runRetry(paseo, values, id, chosen, prior, this.aborters.get(id)!.signal)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        if (this.stops.has(id)) {
          this.patch(id, { state: "stopped", message: "Stopped. The worktrees are still there.", endedAt: new Date(this.nowMs()).toISOString() });
          return;
        }
        this.patch(id, { state: "failed", message: text.split("\n")[0]!.slice(0, 200), endedAt: new Date(this.nowMs()).toISOString() });
        void this.notify({ title: "Swarm stopped", body: text.slice(0, 200), key: `hive:${id}:retry`, agentId: null });
      })
      .finally(() => this.windDown(paseo, id));
    return { ok: true, retried: chosen, message: `Retrying ${chosen.length} failed step${chosen.length === 1 ? "" : "s"}.` };
  }

  /**
   * After a daemon restart nothing runs: a live swarm is stale. Its leases tell the difference
   * between a step that died mid-turn (expired lease: queued again, worktree kept) and one whose
   * heartbeat says it was still current (failed, as before).
   */
  recover(): void {
    const all = this.all();
    let changed = false;
    const expired = new Map<string, Set<number>>();
    // A live hive's step is still beating in this process: recover only the dead process's leases.
    for (const lease of this.leases.expired()) {
      if (this.live.has(lease.hiveId)) continue;
      this.leases.release(lease.id);
      const steps = expired.get(lease.hiveId) ?? new Set<number>();
      steps.add(lease.step);
      expired.set(lease.hiveId, steps);
    }
    for (const [k, h] of Object.entries(all)) {
      if (["planning", "building", "checking"].includes(h.state) && !this.live.has(k)) {
        const again = expired.get(k) ?? new Set<number>();
        const queued = h.steps.filter((s, i) => (s.state === "run" || s.state === "check") && again.has(i)).length;
        all[k] = {
          ...h,
          state: "stopped",
          message: queued
            ? `The daemon restarted. ${queued === 1 ? "A step was" : `${queued} steps were`} queued again (their leases had expired); the worktrees are still there.`
            : "The daemon restarted. The worktrees are still there.",
          endedAt: new Date(this.nowMs()).toISOString(),
          planner: h.planner.state === "run" ? { ...h.planner, state: "failed" } : h.planner,
          steps: h.steps.map((s, i) => {
            if ((s.state === "run" || s.state === "check") && again.has(i)) {
              return { ...s, state: "wait" as const, agentId: null, note: "Queued again after a restart: its lease expired. Its worktree is kept.", rate: null };
            }
            return s.state === "run" || s.state === "check" ? { ...s, state: "failed" as const, note: "Stopped by a restart.", rate: null } : s;
          }),
        };
        changed = true;
        // Any lease of a stale swarm is meaningless now, fresh or not: a new run makes its own.
        this.leases.releaseHive(k);
      }
    }
    if (changed) faroState.set(KEY, all as never);
  }

  /**
   * The plugin is unloading: cancel every wait for a subscription slot and wake every swarm's
   * waits, so nothing in this instance keeps a promise or a permit queue alive.
   */
  dispose(): void {
    // As a Stop would: a step whose slot wait is cancelled reads "Stopped", not "never got a slot".
    for (const id of this.live) this.stops.add(id);
    for (const entry of this.wakes.values()) entry.wake();
    for (const aborter of this.aborters.values()) aborter.abort();
    this.laneBroker.dispose();
  }

  /** Makes the swarm's worktree and starts the planner; the rest runs in the background. */
  async start(paseo: PaseoApi, values: FaroValues | null, input: { cwd: string; projectId: string; task: string; size: number }): Promise<{ id: string; workspaceId: string }> {
    this.lastPaseo = paseo;
    const size = Math.max(2, Math.min(8, Math.round(input.size)));
    const task = input.task.trim();
    const title = task.split("\n")[0]!.slice(0, 54);
    const planPick = (await routeNow(paseo, values, { kind: "plan", cheap: true }, input.cwd, false, undefined, this.nowMs())).picks[0];
    if (!planPick || planPick.score <= -5) throw new Error("No model has quota to plan the swarm.");
    const check = await runnableCheck(input.cwd).catch(() => null);
    const ws = (await paseo.workspaces.create({ source: { kind: "worktree", cwd: input.cwd, projectId: input.projectId, action: "branch-off" }, title: `Swarm · ${title}` } as never)) as unknown as Created;
    const dir = ws.directory;
    if (!dir) {
      // No folder to work in: archive the workspace instead of leaving a worktree nobody can use.
      await Promise.resolve(paseo.workspaces.archive?.(ws.id)).catch(() => undefined);
      throw new Error("The swarm's worktree has no folder.");
    }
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
      startedAt: new Date(this.nowMs()).toISOString(),
      endedAt: null,
      gates: [],
      spend: null,
      projectId: input.projectId,
      root: input.cwd,
    };
    this.put(hive);
    let planner: { id: string };
    try {
      planner = await ws.agents.create({
        config: pickConfig(planPick),
        prompt: plannerPrompt(task, size),
        title: `⬡ Plan · ${title}`.slice(0, 70),
        labels: { [LABEL_ROLE]: ROLE_HIVE },
        metadata: { ...routeMeta(planPick, "plan"), [HIVE_META]: { id, role: "planner" } },
      });
    } catch (error) {
      // The worktree exists but no planner does: archive it, and don't leave the card "planning" for ever.
      await Promise.resolve(paseo.workspaces.archive?.(ws.id)).catch(() => undefined);
      const text = error instanceof Error ? error.message : String(error);
      this.patch(id, { state: "failed", message: text.split("\n")[0]!.slice(0, 200), endedAt: new Date(this.nowMs()).toISOString() });
      throw error;
    }
    this.patch(id, (h) => ({ planner: { ...h.planner, agentId: planner.id } }));
    this.join(id, planner.id, null);
    this.live.add(id);
    this.stops.delete(id);
    this.ended.delete(id);
    this.budgetOf(id);
    this.aborters.set(id, new AbortController());
    void this.run(paseo, values, id, planner.id)
      .catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        // Stop may archive a planner whose wait then rejects: the user's stop wins over the error.
        if (this.stops.has(id)) {
          this.patch(id, { state: "stopped", message: "Stopped. The worktrees are still there.", endedAt: new Date(this.nowMs()).toISOString() });
          return;
        }
        this.patch(id, { state: "failed", message: text.split("\n")[0]!.slice(0, 200), endedAt: new Date(this.nowMs()).toISOString() });
        void this.notify({ title: "Swarm stopped", body: text.slice(0, 200), key: `hive:${id}:error`, agentId: planner.id });
      })
      .finally(() => this.windDown(paseo, id));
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
    let done = await Promise.race([planner.waitForFinish(PLANNER_WAIT_MS), stopped]);
    if (this.stops.has(id)) return stop();
    // A quota limit before the plan exists is not a bad plan: let the planner continue after a cooldown.
    for (let tries = 0; done.status !== "idle" && done.status !== "stopped" && isLimitError(done.error) && tries < (this.clock.limitTries ?? LIMIT_RETRIES); tries++) {
      this.patch(id, { message: "The planner's provider is rate-limited: waiting for the quota to cool down." });
      if (await this.coolDown(id)) return stop();
      done = await Promise.race([
        planner.run(LIMIT_CONTINUE_TEXT, { timeoutMs: PLANNER_WAIT_MS }).catch((error: unknown): TurnEnd => ({ status: "error", error: error instanceof Error ? error.message : String(error) })),
        stopped,
      ]);
      if (this.stops.has(id)) return stop();
    }
    if (done.status !== "idle") {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h, this.nowMs()) } }));
      throw new Error(done.status === "permission" ? "The planner waits for a permission: answer it in its chat, then start the swarm again." : `The planner stopped: ${(done.error ?? done.status).split("\n")[0]!.slice(0, 160)}`);
    }
    let { plan, steps } = await this.readSteps(h0.cwd);
    if (!steps.length) {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h, this.nowMs()) } }));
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
      planner: { ...h.planner, state: "ok", secs: sinceStart(h, this.nowMs()) },
      steps: steps.map((s, i) => ({ text: s.text, files: s.files, needs: s.needs, wave: waves[i] ?? 1, state: "wait" as const, agentId: null, model: null, vendor: null, note: null, secs: null, at: null, rung: "first" as const, spend: null })),
      gates,
      message: h0.check ? `Checking your branch before the workers start: ${h0.check}` : `${steps.length} steps.`,
    }));
    // What the planner spent is already tracked: let the ceiling see it before a worker starts.
    await this.tally(paseo, id);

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
      let permit: LanePermit;
      try {
        permit = await this.laneBroker.acquire(pick.lane, this.aborters.get(id)?.signal ?? null, id);
      } catch {
        dead.add(i);
        this.step(id, i, this.halted(id) ? { state: "failed", note: "Stopped.", rate: null } : { state: "failed", note: "Waited for a free slot on its subscription and never got one.", rate: null });
        return;
      }
      lanes.set(pick.lane.key, (lanes.get(pick.lane.key) ?? 0) + 1);
      // A step that moves to another vendor needs a slot there too; the same account is already
      // covered by the permit above. Not waiting keeps a step from holding one lane while queued
      // for another; if the other lane is full, the step stays on its first lane and fails.
      const extra: LanePermit[] = [];
      const covered = new Set([permit.lane]);
      const reserve = (lane: SwarmLane): boolean => {
        if (covered.has(laneKey(lane))) return true;
        const granted = this.laneBroker.tryAcquire(lane, id);
        if (!granted) return false;
        extra.push(granted);
        covered.add(granted.lane);
        return true;
      };
      try {
        // A step owns its files while it runs: a stale plan with two writers is refused here too.
        const overlap = this.claimStep(id, i, step.files);
        if (overlap) {
          dead.add(i);
          this.step(id, i, { state: "failed", note: overlap });
          return;
        }
        try {
          const r = await this.build(paseo, values, id, plan, step, pick, reserve);
          if (!r.ok || !r.branch || this.halted(id)) {
            dead.add(i);
            return;
          }
          // The merge belongs to the step: keep its lease warm until it lands.
          this.leaseBeat(id, i);
          const m = await this.serial(id, () => mergeBranch(h0.cwd, r.branch!, `Swarm step ${i + 1}: ${step.text}`.slice(0, 200)));
          this.leaseBeat(id, i);
          if (!m.ok) {
            dead.add(i);
            this.step(id, i, { state: "failed", note: `Conflicts with the merged steps: ${m.conflict}` });
          } else {
            merged.add(i);
            this.step(id, i, { state: "ok" });
          }
        } finally {
          this.releaseStep(id, i);
        }
      } finally {
        for (const granted of extra) granted.release();
        permit.release();
        lanes.set(pick.lane.key, Math.max(0, (lanes.get(pick.lane.key) ?? 1) - 1));
        // The step is fully over only after its merge: its lease covered the checks and the merge.
        this.leaseDone(id, i);
        await this.tally(paseo, id);
      }
    };
    for (;;) {
      if (this.stops.has(id)) break;
      const budget = this.budgetReason(id);
      const state = { started, running, merged, dead };
      for (let doom = doomedSteps(order, state); doom.length; doom = doomedSteps(order, state)) {
        for (const i of doom) {
          dead.add(i);
          const dep = order.needs[i]!.find((d) => dead.has(d)) ?? 0;
          this.step(id, i, { state: "skipped", note: `Step ${dep + 1} didn't make it.` });
        }
      }
      // A ceiling stops new steps; the ones already at work finish and merge.
      if (!budget) {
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
      }
      if (!work.size) break;
      this.patch(id, { message: budget ? `Budget reached: ${budget}. ${running.size} still at work.` : `${running.size} at work, ${merged.size} of ${steps.length} merged.` });
      await Promise.race([...work.values(), stopped]);
    }
    if (this.stops.has(id)) {
      for (const i of running) this.step(id, i, { state: "failed", note: "Stopped.", rate: null });
      return stop();
    }
    const budgetStop = this.budgetReason(id);
    if (budgetStop) {
      for (const [i, s] of this.all()[id]!.steps.entries()) {
        if (s.state === "wait" && !started.has(i)) this.step(id, i, { state: "skipped", note: `The swarm's budget was reached: ${budgetStop}.` });
      }
    }
    // Never started (it shouldn't happen: a step left waiting always becomes startable).
    for (const [i, s] of this.all()[id]!.steps.entries()) if (s.state === "wait") this.step(id, i, { state: "skipped", note: "It never started." });

    // 5. The whole, checked.
    const hive = this.all()[id]!;
    const line = hiveLine(hive.steps);
    if (line.done === 0) {
      return this.finish(id, "failed", budgetStop ? `No step made it before the swarm's budget was reached: ${budgetStop}.` : "No step made it.", plannerId);
    }
    if (hive.check) {
      this.patch(id, { state: "checking", message: `Checking the merged work: ${hive.check}` });
      // Stop ends the wait at once; the check itself has no cancel.
      const run = await Promise.race([runCheck(hive.cwd).catch((e: unknown) => ({ ok: false, output: e instanceof Error ? e.message : String(e), command: null })), stopped.then(() => null)]);
      if (!run || this.stops.has(id)) return stop();
      this.patch(id, { final: { ok: run.ok, output: failureExcerpt(run.output ?? "", 1200) } });
      if (!run.ok) return this.finish(id, "partial", withLadder(`${line.done} of ${line.total} merged, but the check fails on the whole.${budgetStop ? ` Budget: ${budgetStop}.` : ""}`, hive.steps), plannerId);
    }
    if (line.failed) return this.finish(id, "partial", withLadder(`${line.done} of ${line.total} merged; ${line.failed} didn't make it.${budgetStop ? ` Budget: ${budgetStop}.` : ""}`, hive.steps), plannerId);
    return this.finish(id, "done", withLadder(hive.check ? `All ${line.total} steps merged and the check passes.` : `All ${line.total} steps merged. The repo has no check Faro may run: review it.`, hive.steps), plannerId);
  }

  private async finish(id: string, state: Hive["state"], message: string, agentId: string | null = null): Promise<void> {
    // A finish that was already under way when Stop was pressed must not overwrite it.
    if (state !== "stopped" && this.stops.has(id)) {
      state = "stopped";
      message = "Stopped. The worktrees are still there.";
    }
    const h = this.patch(id, { state, message, endedAt: new Date(this.nowMs()).toISOString() });
    if (!h || state === "stopped") return;
    const title = state === "done" ? "Swarm finished" : state === "partial" ? "Swarm finished, with gaps" : "Swarm stopped";
    await this.notify({ title, body: `${h.task.split("\n")[0]!.slice(0, 60)}: ${message}`.slice(0, 200), key: `hive:${id}:${state}`, agentId });
  }

  /**
   * The cheap lanes, best first: one per vendor, and only the fast ones when any has quota. Asking
   * for three vendors used to pull a mid-tier model in for a third of the steps.
   */
  private async cheapPicks(paseo: PaseoApi, values: FaroValues | null, cwd: string, n: number): Promise<Pick[]> {
    const r = await routeNow(paseo, values, { kind: "build", cheap: true, count: Math.min(3, Math.max(1, n)) }, cwd, false, undefined, this.nowMs());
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

  /**
   * Another vendor's lane at the same tier as `failed`, with quota as it is now. A hive worker is
   * pinned for the auto-handoff in limits.ts, so a long quota window would otherwise stall the step:
   * this is the same-rung hop Hives takes after its own retries run out.
   */
  private async fallbackPick(paseo: PaseoApi, values: FaroValues | null, cwd: string, failed: Pick, tried: ReadonlySet<string>): Promise<Pick | null> {
    const r = await routeNow(paseo, values, { kind: "build", cheap: true, count: 6 }, cwd, { fresh: true }, undefined, this.nowMs()).catch(() => null);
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

  /** How long one turn of this swarm's steps may run: from the steps merged so far (stepBudgetMs). */
  private budget(id: string): number {
    const secs = (this.all()[id]?.steps ?? []).filter((s) => s.state === "ok").map((s) => s.secs ?? 0);
    return (this.clock.budget ?? stepBudgetMs)(secs);
  }

  /** How long a rate-limited turn waits before its continuation, in ms (0: no wait). */
  private coolDownMs(attempt: number, message: string | null): number {
    const base = this.clock.limitMs ?? LIMIT_RETRY_MS;
    if (base <= 0) return 0;
    const cfg = this.clock.backoff ?? this.clock.swarm?.backoff;
    // An injected clock compresses the whole wait, including a provider's retry-after, so tests
    // never sleep through a real quota window. An explicit null means "honour it whole".
    const retryAfterCapMs =
      this.clock.limitMs !== undefined
        ? Math.max(1, Math.round(this.clock.limitMs * 2))
        : cfg?.retryAfterCapMs === undefined
          ? RETRY_AFTER_CAP_MS
          : cfg.retryAfterCapMs;
    return backoffDelay({
      attempt,
      baseMs: base,
      maxMs: cfg?.maxMs ?? Math.max(base * 8, BACKOFF_MAX_MS),
      jitter: cfg?.jitter,
      random: cfg?.random,
      message,
      now: this.nowMs(),
      retryAfterCapMs,
    });
  }

  /**
   * Waits out a provider's quota after it cut a turn with a rate limit: exponential with jitter,
   * honouring a retry-after. Stop cuts the wait short; true means the swarm was stopped.
   */
  private async coolDown(id: string, attempt = 0, message: string | null = null, planned?: number): Promise<boolean> {
    if (this.halted(id)) return true;
    const wait = planned ?? this.coolDownMs(attempt, message);
    if (!wait) return false;
    const stopped = this.stopSignal(id).then(() => true);
    const woke = await Promise.race([this.nap(wait).then(() => false), stopped]);
    return woke || this.halted(id);
  }

  /**
   * Waits out a worker's turn, looking at it every minute: past its budget Faro stops the turn
   * (the agent stays, so the ladder can still talk to it), and Stop ends the wait at once.
   * `failover` lets a rate-limited provider hand the same step to another vendor at the same tier.
   */
  private async settle(
    id: string,
    handle: Handle,
    first?: Promise<TurnEnd>,
    stepIndex?: number,
    failover?: { pick: Pick; hop: (failed: Pick) => Promise<{ handle: Handle; pick: Pick; first?: Promise<TurnEnd> } | null> },
  ): Promise<Settled> {
    const began = this.nowMs();
    /** A turn Faro sent (run), else the agent's own wait: one at a time, kept across looks. */
    let turn = first ?? null;
    let wait: Promise<TurnEnd> | null = null;
    let active = handle;
    let lane = failover?.pick ?? null;
    let limits = 0;
    const tries = this.clock.limitTries ?? LIMIT_RETRIES;
    const stopped = this.stopSignal(id).then(() => ({ from: "stop" as const }));
    for (;;) {
      if (this.halted(id)) return { status: "stopped" };
      this.leaseBeat(id, stepIndex);
      const left = began + this.budget(id) - this.nowMs();
      if (left <= 0) {
        await active.reload().catch(() => undefined);
        return { status: "idle", overran: true };
      }
      const slice = Math.max(1, Math.min(left, this.clock.pollMs ?? POLL_MS));
      const pending = turn ?? (wait ??= active.waitForFinish(slice));
      const r = await Promise.race([pending.then((end) => ({ from: "turn" as const, end })), this.nap(slice).then(() => ({ from: "clock" as const })), stopped]);
      if (r.from === "stop") return { status: "stopped" };
      if (r.from === "clock") continue;
      if (r.end.status === "timeout") {
        // That wait ran out on its own: start another (a run() that timed out hands over to the agent's wait).
        if (turn) turn = null;
        else wait = null;
        continue;
      }
      if (this.halted(id)) return { status: "stopped" };
      // A provider quota/rate limit is not the step missing: let the same model continue after a
      // cooldown, without spending a repair rung or an escalation on it. Once its retries are gone,
      // a pinned hive step may hop to another vendor at the same tier instead of stalling.
      if (isRateLimitFailure(r.end)) {
        if (limits >= tries) {
          // The gateway is out, not only this step: siblings route around it from now on.
          if (lane) markLaneExhausted(lane, r.end.error ?? null, this.nowMs());
          const next = this.clock.crossVendorFallback !== false && failover && lane ? await failover.hop(lane).catch(() => null) : null;
          if (next) {
            await active.archive().catch(() => undefined);
            active = next.handle;
            lane = next.pick;
            turn = next.first ?? null;
            wait = null;
            limits = 0;
            continue;
          }
          return r.end;
        }
        limits++;
        const cooldown = this.coolDownMs(limits - 1, r.end.error ?? null);
        if (stepIndex !== undefined) {
          const lastError = (r.end.error ?? "").split("\n")[0]?.slice(0, 300) || null;
          this.step(id, stepIndex, {
            note: "Its provider is rate-limited: waiting for the quota to cool down.",
            rate:
              cooldown > 0
                ? { attempt: limits, maxAttempts: tries, until: new Date(this.nowMs() + cooldown).toISOString(), lastError }
                : null,
          });
        }
        if (await this.coolDown(id, limits - 1, r.end.error, cooldown)) return { status: "stopped" };
        // The chip is only for the wait: the continuation runs without it.
        if (stepIndex !== undefined) this.step(id, stepIndex, { rate: null });
        turn = active.run(LIMIT_CONTINUE_TEXT, { timeoutMs: 2 * 60 * 60_000 }).catch((error: unknown): TurnEnd => ({ status: "error", error: error instanceof Error ? error.message : String(error) }));
        wait = null;
        continue;
      }
      return r.end;
    }
  }

  /**
   * Faro's own look at a step's worktree, cheapest first and with no model: anything changed at
   * all, only its own files (`files:`), nothing in its diff that would hold a merge (a skipped,
   * removed or loosened test, a secret), then the check. Leaves the worktree staged when it passes,
   * unstaged when it doesn't, so the next model sees its changes in `git diff`.
   */
  private async verdict(id: string, step: Step, dir: string, fork: string | null, check: string | null, opts: { affectedFirst?: boolean } = {}): Promise<Verdict> {
    this.leaseBeat(id, step.index);
    const { staged } = await stageTask(dir);
    if (!staged) return { ok: false, kind: "empty", failure: null, note: "It changed nothing." };
    const miss = async (v: Verdict): Promise<Verdict> => {
      await git(dir, ["reset", "-q"]).catch(() => undefined);
      return v;
    };
    let changed: string[] = [];
    let outside: string[] = [];
    let holds: string[] = [];
    if (fork) {
      changed = (await git(dir, ["diff", "--cached", "--name-only", "-z", fork]).catch(() => "")).split("\0").filter(Boolean);
      outside = outOfScope(changed, step.files);
      if (!outside.length) holds = stepHolds(await readHardChecks(dir, { fresh: true, holdsOnly: true, base: fork }), step.text);
    }
    // Scope stays exactly the rule the normal rung uses (files, lockfiles, tests): ownership is
    // enforced where concurrent writers are claimed, not by making the micro rung stricter.
    let result = microOutcome({ staged, changed, outside, holds, check: null });
    if (!result.ok) return miss(result);
    if (check) {
      this.step(id, step.index, { state: "check" });
      this.leaseBeat(id, step.index);
      // 1.24, the affected-only inner loop: after a repair turn, the tests that reach the change run
      // first; a failure there sends the step on without the full check. A pass is never enough:
      // the full check below is always the gate.
      if (opts.affectedFirst && checkRunsTests(check)) {
        const fast = await affectedFirst(dir, fork);
        this.leaseBeat(id, step.index);
        if (fast && !fast.ok) return miss(microOutcome({ staged, changed, outside, holds, check: { ok: false, command: fast.command, failure: failureExcerpt(fast.output, MICRO_REPAIR_EXCERPT) } }));
      }
      const run = await runCheck(dir);
      this.leaseBeat(id, step.index);
      result = microOutcome({
        staged,
        changed,
        outside,
        holds,
        check: { ok: run.ok, command: run.command, failure: run.ok ? null : failureExcerpt(run.output, 2500) },
      });
    }
    return result.ok ? { ok: true } : miss(result);
  }

  /** The selective re-run behind `retry`: rolling, lane-capped, budget-aware, in kept worktrees. */
  private async runRetry(paseo: PaseoApi, values: FaroValues | null, id: string, chosen: number[], prior: ReadonlyMap<number, string | null>, signal: AbortSignal): Promise<void> {
    const h0 = this.all()[id]!;
    const plan =
      (await readFile(join(h0.cwd, HIVE_PLAN), "utf8").catch(() => "")) ||
      h0.steps.map((s) => `- [ ] ${s.text}${s.files.length ? ` (files: ${s.files.join(", ")})` : ""}`).join("\n");
    const subs = chosen.map((original, index) => ({
      index,
      original,
      text: h0.steps[original]!.text,
      files: h0.steps[original]!.files,
      needs: h0.steps[original]!.needs.map((n) => chosen.indexOf(n)).filter((n) => n >= 0),
    }));
    const order = rollOrder(subs, h0.size, { strict: true });
    const started = new Set<number>();
    const running = new Set<number>();
    const merged = new Set<number>();
    const dead = new Set<number>();
    const work = new Map<number, Promise<void>>();
    const lanes = new Map<string, number>();
    let mergedCount = 0;

    const one = async (pos: number): Promise<void> => {
      const sub = subs[pos]!;
      const original = sub.original;
      const pick = await this.pickFor(paseo, values, h0.root, lanes);
      if (!pick) {
        dead.add(pos);
        this.step(id, original, { state: "failed", note: "No cheap model has quota left.", rate: null });
        return;
      }
      let permit: LanePermit;
      try {
        permit = await this.laneBroker.acquire(pick.lane, signal, id);
      } catch {
        dead.add(pos);
        this.step(id, original, this.halted(id) ? { state: "failed", note: "Stopped.", rate: null } : { state: "failed", note: "Waited for a free slot on its subscription and never got one.", rate: null });
        return;
      }
      lanes.set(pick.lane.key, (lanes.get(pick.lane.key) ?? 0) + 1);
      const extra: LanePermit[] = [];
      const covered = new Set([permit.lane]);
      const reserve = (lane: SwarmLane): boolean => {
        if (covered.has(laneKey(lane))) return true;
        const granted = this.laneBroker.tryAcquire(lane, id);
        if (!granted) return false;
        extra.push(granted);
        covered.add(granted.lane);
        return true;
      };
      try {
        const overlap = this.claimStep(id, original, sub.files);
        if (overlap) {
          dead.add(pos);
          this.step(id, original, { state: "failed", note: overlap, rate: null });
          return;
        }
        try {
          const saved = this.worktreeFor(id, original);
          const reuse = saved && (await dirExists(saved.dir)) ? saved : null;
          const was = prior.get(original);
          const retryNote = `This step failed before${was ? `: ${was}` : "."} Its worktree is kept with whatever the last attempt left: read \`git diff\` first, keep what is right and finish the step.`;
          const r = await this.build(paseo, values, id, plan, { index: original, text: sub.text, files: sub.files }, pick, reserve, reuse, retryNote);
          if (!r.ok || !r.branch || this.halted(id)) {
            dead.add(pos);
            return;
          }
          // The merge belongs to the step: keep its lease warm until it lands.
          this.leaseBeat(id, original);
          const m = await this.serial(id, () => mergeBranch(h0.cwd, r.branch!, `Swarm step ${original + 1}: ${sub.text}`.slice(0, 200)));
          this.leaseBeat(id, original);
          if (!m.ok) {
            dead.add(pos);
            this.step(id, original, { state: "failed", note: `Conflicts with the merged steps: ${m.conflict}`, rate: null });
          } else {
            merged.add(pos);
            mergedCount += 1;
            this.step(id, original, { state: "ok", rate: null });
          }
        } finally {
          this.releaseStep(id, original);
        }
      } finally {
        for (const granted of extra) granted.release();
        permit.release();
        lanes.set(pick.lane.key, Math.max(0, (lanes.get(pick.lane.key) ?? 1) - 1));
        this.leaseDone(id, original);
        await this.tally(paseo, id);
      }
    };

    for (;;) {
      if (this.stops.has(id)) break;
      const budget = this.budgetReason(id);
      const state = { started, running, merged, dead };
      for (let doom = doomedSteps(order, state); doom.length; doom = doomedSteps(order, state)) {
        for (const pos of doom) {
          dead.add(pos);
          this.step(id, subs[pos]!.original, { state: "skipped", note: "A step it needs didn't make it.", rate: null });
        }
      }
      if (!budget) {
        for (const pos of rollingStarts(subs, h0.size, state, order)) {
          started.add(pos);
          running.add(pos);
          work.set(
            pos,
            one(pos)
              .catch((error: unknown) => {
                dead.add(pos);
                this.step(id, subs[pos]!.original, { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error), rate: null });
              })
              .finally(() => {
                running.delete(pos);
                work.delete(pos);
              }),
          );
        }
      }
      if (!work.size) break;
      this.patch(id, { message: budget ? `Budget reached: ${budget}. ${running.size} still at work.` : `Retrying: ${running.size} at work, ${merged.size} of ${chosen.length} merged.` });
      await Promise.race([...work.values(), this.stopSignal(id)]);
    }
    if (this.stops.has(id)) {
      for (const pos of running) this.step(id, subs[pos]!.original, { state: "failed", note: "Stopped.", rate: null });
      return this.finish(id, "stopped", "Stopped. The worktrees are still there.");
    }
    const budgetStop = this.budgetReason(id);
    for (const sub of subs) {
      if (this.all()[id]?.steps[sub.original]?.state !== "wait") continue;
      this.step(id, sub.original, { state: "failed", note: budgetStop ? `The swarm's budget was reached: ${budgetStop}.` : "It never started.", rate: null });
    }

    const hive = this.all()[id]!;
    const line = hiveLine(hive.steps);
    if (!mergedCount) {
      return this.finish(id, line.done === 0 ? "failed" : "partial", `Retried ${chosen.length} failed step${chosen.length === 1 ? "" : "s"}; none made it.`, null);
    }
    if (hive.check) {
      this.patch(id, { state: "checking", message: `Checking the merged work: ${hive.check}` });
      const run = await Promise.race([runCheck(hive.cwd).catch((e: unknown) => ({ ok: false, output: e instanceof Error ? e.message : String(e), command: null })), this.stopSignal(id).then(() => null)]);
      if (!run || this.stops.has(id)) return this.finish(id, "stopped", "Stopped. The worktrees are still there.");
      this.patch(id, { final: { ok: run.ok, output: failureExcerpt(run.output ?? "", 1200) } });
      if (!run.ok) return this.finish(id, "partial", `${line.done} of ${line.total} merged, but the check fails on the whole.`, null);
    }
    if (line.failed) return this.finish(id, "partial", `${line.done} of ${line.total} merged; ${line.failed} didn't make it.`, null);
    return this.finish(id, "done", withLadder(hive.check ? `All ${line.total} steps merged and the check passes.` : `All ${line.total} steps merged. The repo has no check Faro may run: review it.`, hive.steps), null);
  }

  /**
   * One step: a worktree off the swarm's, a cheap model, Faro's gates and check, a commit. A miss
   * goes up the ladder before it fails: the same model once more with what Faro saw, then a model a
   * tier up (within the swarm's share). A permission wait, an error or a stop ends it at once: no
   * rung fixes those. `reserve` asks the lane broker for a slot before a hop or an escalation takes
   * the step to another subscription. `reuse` goes on in a retried step's preserved worktree.
   */
  private async build(
    paseo: PaseoApi,
    values: FaroValues | null,
    id: string,
    plan: string,
    step: Step,
    pick: Pick,
    reserve?: (lane: SwarmLane) => boolean,
    reuse: StepWorktree | null = null,
    retryNote: string | null = null,
  ): Promise<{ ok: boolean; branch: string | null }> {
    if (this.halted(id)) return { ok: false, branch: null };
    const h = this.all()[id]!;
    const previousAgent = h.steps[step.index]?.agentId ?? null;
    const started = this.nowMs();
    const secs = () => Math.round((this.nowMs() - started) / 1000);
    const named = (p: Pick) => p.lane.model ?? p.lane.provider;
    this.step(id, step.index, { state: "run", model: named(pick), vendor: pick.lane.vendor, note: null, rung: "first", at: new Date(started).toISOString(), agentId: null, secs: null, rate: null });
    // A restart during the worktree's creation must find the step too, not a phantom `run`.
    this.leaseStart(id, step.index, null, null);
    let branch: string | null = reuse?.branch ?? null;
    let dir: string | null = reuse?.dir ?? null;
    let fork: string | null = reuse?.base ?? null;
    const ended = (end: TurnEnd) => {
      const note =
        end.status === "stopped"
          ? "Stopped."
          : end.status === "permission"
            ? "It waits for a permission: answer it in its chat."
            : isLimitError(end.error)
              ? "Its provider is out of quota: paused, retried after a cooldown, and still could not run. Its worktree is kept."
              : `It stopped: ${(end.error ?? end.status).split("\n")[0]!.slice(0, 140)}`;
      this.step(id, step.index, { state: "failed", note, secs: secs(), rate: null });
      return { ok: false, branch };
    };
    try {
      let ws: Created | null = null;
      if (reuse && dir) {
        // The worktree is kept from the failed turn: go on where it stopped.
        branch = reuse.branch ?? (await currentBranch(dir));
        fork = reuse.base ?? (await this.diffBase(h, step.index, { ...reuse, dir, branch }));
        this.leasePlace(id, step.index, dir, branch);
        // A worktree found through a lease becomes part of the record from now on.
        if (!this.all()[id]?.worktrees?.[String(step.index)]) this.rememberWorktree(id, step.index, { ...reuse, dir, branch, base: fork });
      } else {
        // Branched off the swarm's worktree between two merges, never during one.
        ws = await this.serial(id, async () => (await paseo.workspaces.create({ source: { kind: "worktree", cwd: h.cwd, projectId: h.projectId, action: "branch-off" }, title: `⬡ ${step.index + 1} · ${step.text}`.slice(0, 70) } as never)) as unknown as Created);
        dir = ws.directory ?? null;
        if (!dir) throw new Error("Its worktree has no folder.");
        branch = await currentBranch(dir);
        // Where the step forked: its scope and its holds are read from here, not from your default branch.
        fork = (await git(dir, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
        this.leasePlace(id, step.index, dir, branch);
        this.stepSpaces.set(`${id}:${step.index}`, ws);
        this.rememberWorktree(id, step.index, { dir, branch, base: fork, workspaceId: ws.id });
      }
      /** The agent on the step now, for what the router learns. */
      let current: string | null = null;
      const context = (p: Pick) => [workerPrompt(h.task, plan, step, h.check), ...(retryNote ? ["", "## Retrying a failed step", retryNote] : [])].join("\n");
      /** `first`: a preserved agent was already sent its prompt, so there is a turn to watch. */
      const begin = async (p: Pick, prompt: string, rung: HiveRung): Promise<{ handle: Handle; first?: Promise<TurnEnd> }> => {
        const agentOpts = {
          config: pickConfig(p),
          prompt,
          title: `⬡ ${step.text}`.slice(0, 70),
          labels: { [LABEL_ROLE]: ROLE_HIVE },
          metadata: { ...routeMeta(p, "build"), [HIVE_META]: { id, role: "worker", step: step.index, rung } },
        };
        let agent: { id: string };
        let first: Promise<TurnEnd> | undefined;
        if (ws) {
          agent = await ws.agents.create(agentOpts);
        } else {
          const space = this.stepSpaces.get(`${id}:${step.index}`);
          try {
            agent = space ? await space.agents.create(agentOpts) : await this.spawnInWorktree(paseo, dir!, reuse?.workspaceId ?? null, agentOpts);
          } catch (error) {
            // A host that can't open a preserved worktree can still continue its last agent there.
            if (!previousAgent) throw error;
            const handle = paseo.agents.ref(previousAgent) as unknown as Handle;
            this.join(id, previousAgent, step.index);
            current = previousAgent;
            const lease = this.stepLeases.get(`${id}:${step.index}`);
            if (lease) this.leases.update(lease, { agentId: previousAgent });
            if (this.halted(id)) await handle.archive().catch(() => undefined);
            else this.step(id, step.index, { agentId: previousAgent });
            return { handle, first: handle.run(prompt, { timeoutMs: 2 * 60 * 60_000 }) };
          }
        }
        const handle = paseo.agents.ref(agent.id) as unknown as Handle;
        this.join(id, agent.id, step.index);
        current = agent.id;
        const lease = this.stepLeases.get(`${id}:${step.index}`);
        if (lease) this.leases.update(lease, { agentId: agent.id });
        // Stop came while it was being made: it goes with the rest.
        if (this.halted(id)) await handle.archive().catch(() => undefined);
        else this.step(id, step.index, { agentId: agent.id });
        return { handle };
      };

      // Rung 1: the cheap model, from the plan.
      let lanePick = pick;
      let handle: Handle;
      const tried = new Set([pick.lane.key]);
      /** A long quota window on the step's vendor: another vendor at the same tier takes the same worktree. */
      const hop = async (failed: Pick): Promise<{ handle: Handle; pick: Pick; first?: Promise<TurnEnd> } | null> => {
        const next = await this.fallbackPick(paseo, values, h.root, failed, tried).catch(() => null);
        if (!next || this.halted(id) || (reserve && !reserve(next.lane))) return null;
        tried.add(next.lane.key);
        lanePick = next;
        this.step(id, step.index, {
          state: "run",
          rung: "first",
          model: named(next),
          vendor: next.lane.vendor,
          note: `Its provider is rate-limited: handed to ${named(next)}.`,
          rate: null,
        });
        const began = await begin(next, context(next), "first");
        return { handle: began.handle, pick: next, ...(began.first ? { first: began.first } : {}) };
      };
      const opened = await begin(pick, context(pick), "first");
      handle = opened.handle;
      let end = await this.settle(id, handle, opened.first, step.index, { pick: lanePick, hop });
      let v: Verdict;
      if (end.status === "idle") {
        v = await this.verdict(id, step, dir, fork, h.check);
      } else {
        if (this.halted(id)) return ended(end);
        const tries = this.clock.limitTries ?? LIMIT_RETRIES;
        const micro = isRateLimitFailure(end) ? microPlan(!!branch) : null;
        const action = nextRateLimitAction({ attempts: tries, maxAttempts: tries, microTried: false, canMicro: !!micro, canEscalate: false });
        if (action.kind !== "micro" || !micro) return ended(end);
        // 0-token rung: the model was cut short, but its worktree may already be done.
        this.step(id, step.index, { state: "run", note: micro.reason, rate: null });
        v = await this.verdict(id, step, dir, fork, h.check);
        if (v.ok) {
          await git(dir, ["commit", "-q", "-m", `Swarm step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
          this.judged(id, lanePick, current, true, started);
          this.step(id, step.index, { secs: secs(), note: "Checked and merged from its worktree with no new tokens." });
          return { ok: true, branch };
        }
        this.judged(id, lanePick, current, false, started);
      }

      // Rung 2: the same model once more, its context still warm, with what Faro saw.
      if (!v.ok && end.status === "idle" && !this.halted(id)) {
        this.step(id, step.index, { state: "run", rung: "repair", note: repairNote(v.kind, !!end.overran), rate: null });
        // 1.24 micro-repair: a failed check is shown as a short excerpt (the cause, not the log).
        const failure = v.kind === "check" && v.failure ? failureExcerpt(v.failure, MICRO_REPAIR_EXCERPT) : v.failure;
        end = await this.settle(id, handle, handle.run(repairPrompt(step, h.check, failure, v.kind, !!end.overran), { timeoutMs: 2 * 60 * 60_000 }), step.index, { pick: lanePick, hop });
        if (end.status !== "idle") return ended(end);
        v = await this.verdict(id, step, dir, fork, h.check, { affectedFirst: true });
      }
      // The cheap lane's record: it passed Faro's look on its own (once more counts), or it didn't.
      if (end.status === "idle") this.judged(id, lanePick, current, v.ok, started);

      // Rung 3: a model one tier up takes over the same worktree, within the swarm's share.
      let up: Pick | null = null;
      if (!v.ok && !this.halted(id) && (this.escalated.get(id) ?? 0) < escalationsAllowed(h.steps.length)) {
        const r = await routeNow(paseo, values, { kind: "build", cheap: true, escalate: true, count: 2 }, h.root, false, undefined, this.nowMs()).catch(() => null);
        up = r?.picks.find((p) => p.score > -5 && p.lane.key !== lanePick.lane.key) ?? null;
        if (up && reserve && !reserve(up.lane)) up = null;
        if (up) {
          this.escalated.set(id, (this.escalated.get(id) ?? 0) + 1);
          tried.add(up.lane.key);
          this.step(id, step.index, { state: "run", rung: "escalate", model: named(up), vendor: up.lane.vendor, note: `${named(lanePick)} missed: handed one tier up.`, rate: null });
          const began = await begin(up, escalatePrompt(h.task, plan, step, h.check, v.failure, named(lanePick), v.kind), "escalate");
          handle = began.handle;
          lanePick = up;
          end = await this.settle(id, handle, began.first, step.index, { pick: lanePick, hop });
          if (end.status !== "idle") return ended(end);
          v = await this.verdict(id, step, dir, fork, h.check);
          this.judged(id, lanePick, current, v.ok, started);
        }
      }

      if (this.halted(id)) return ended({ status: "stopped" });
      if (!v.ok) {
        const quota = isRateLimitFailure(end) ? " Its provider stayed rate-limited; its worktree is kept." : "";
        this.step(id, step.index, { state: "failed", note: `${end.overran ? `${v.note} (stopped at its time budget)` : v.note}${quota}`, secs: secs(), rate: null });
        return { ok: false, branch };
      }
      await git(dir, ["commit", "-q", "-m", `Swarm step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
      const rung = this.all()[id]?.steps[step.index]?.rung ?? "first";
      const note = rung === "repair" ? "Fixed after Faro's check." : rung === "escalate" && up ? `Done by ${named(up)} after ${named(pick)} missed.` : null;
      this.step(id, step.index, { secs: secs(), note });
      return { ok: true, branch };
    } catch (error) {
      this.step(id, step.index, { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error), secs: secs(), rate: null });
      return { ok: false, branch };
    }
  }
}
