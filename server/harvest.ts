/**
 * Quota harvest on the daemon (the arithmetic is `shared/harvest.ts`). Someday is a short list of
 * small tasks kept in `~/.paseo/faro-someday.json`; every minute, with the setting on, Faro looks at
 * the usage Paseo already reports. When a plan's window is about to reset with plenty left and its
 * longer windows can spare it, the oldest task starts in its own worktree on that plan, unattended,
 * exactly as a scheduled job does. It settles the same way: no change archives the workspace, a
 * change gets the project check and a verdict the digest lists. Nothing is pushed, nothing is sent
 * off the machine, and only models your plan includes are used.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { laneLabel, pickConfig, subscriptionOf } from "../shared/router";
import { normPath } from "../shared/path";
import { failureExcerpt } from "../shared/clean";
import { redactSecrets } from "../shared/redact";
import {
  DEFAULTS,
  MAX_DONE,
  MAX_WAITING,
  STALE_RUN_MS,
  TEXT_MAX,
  assess,
  capReason,
  floorOf,
  harvestPrompt,
  harvestable,
  kindFor,
  nextTask,
  pickLane,
  readTask,
  startsWithin,
  verdictOf,
  type Assessment,
  type HarvestOpts,
  type SomedayKind,
  type SomedayRun,
  type SomedayTask,
  type Verdict,
} from "../shared/harvest";
import { writeFileAtomic } from "./atomic";
import { routeMeta, routeNow, readFleet } from "./fleet";
import { git, parseStatus } from "./git";
import { runCheck } from "./check";
import { isSha } from "./handback";
import { projectFor } from "./schedules";

export const HARVEST_META = "faro.harvest";
export const HARVEST_RESULT_META = "faro.harvest.result";

type Meta = { taskId?: string; base?: string; workspaceId?: string; window?: string };

/** The settings a look at the quota reads, with the defaults when they can't be read. */
export function optsOf(values: FaroValues | null): HarvestOpts {
  return { minutes: values?.harvestMinutes ?? DEFAULTS.minutes, minLeft: values?.harvestMinLeft ?? DEFAULTS.minLeft, reserve: values?.routeReserve ?? DEFAULTS.reserve };
}

const firstLine = (text: string) => (text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim();
const lastRun = (task: SomedayTask): SomedayRun | undefined => task.runs[task.runs.length - 1];
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ── The list ──────────────────────────────────────────────────────────────────────────────────

/**
 * The tasks that wait and the ones that ran. Small and rewritten whole, atomically, on every change
 * (a change is a tap or a start, never more than a few a day). Until `enable` runs (tests) it is memory only.
 */
export class Someday {
  private waitingList: SomedayTask[] = [];
  private doneList: SomedayTask[] = [];
  /** When automatic runs started in the last two days, so removing a finished task can't hand back its share of the daily cap. */
  private starts: string[] = [];
  private file: string | null = null;
  private loaded: Promise<void> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();

  enable(file: string): Promise<void> {
    this.file = file;
    this.loaded = (async () => {
      try {
        const text = (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
        const raw = JSON.parse(text) as { waiting?: unknown; done?: unknown; starts?: unknown };
        const read = (list: unknown) => (Array.isArray(list) ? list : []).map(readTask).filter((t): t is SomedayTask => !!t);
        // What was added before the file was read stays.
        this.waitingList = [...read(raw.waiting), ...this.waitingList].sort((a, b) => a.addedAt.localeCompare(b.addedAt)).slice(0, MAX_WAITING);
        this.doneList = [...read(raw.done), ...this.doneList].slice(-MAX_DONE);
        const times = (Array.isArray(raw.starts) ? raw.starts : []).filter((x): x is string => typeof x === "string" && Number.isFinite(Date.parse(x)));
        this.starts = [...times, ...this.starts].slice(-100);
      } catch {
        // No file yet, or unreadable: start from here.
      }
    })();
    return this.loaded;
  }

  ready(): Promise<void> {
    return this.loaded;
  }

  /** Resolves when the last write has landed (tests). */
  flush(): Promise<void> {
    return this.saving;
  }

  private save(): void {
    if (!this.file) return;
    const body = JSON.stringify({ v: 1, waiting: this.waitingList, done: this.doneList, starts: this.starts });
    this.saving = writeFileAtomic(this.file, body).catch((error) => console.error("Faro: someday save:", error));
  }

  /** Waiting tasks, oldest first: the order they are taken in. */
  waiting(): SomedayTask[] {
    return this.waitingList.slice();
  }

  /** Tasks that ran, newest first. */
  done(): SomedayTask[] {
    return this.doneList.slice().sort((a, b) => (lastRun(b)?.at ?? "").localeCompare(lastRun(a)?.at ?? ""));
  }

  find(id: string): SomedayTask | undefined {
    return this.waitingList.find((t) => t.id === id);
  }

  /** A task typed or sent by a client: the words are kept with secrets masked, and the same words in the same folder are one task. */
  add(input: { text: string; cwd: string; kind?: SomedayKind }, now = Date.now()): SomedayTask {
    const text = redactSecrets(input.text.trim()).slice(0, TEXT_MAX);
    if (!text) throw new Error("Say what you'd like done.");
    // Windows treats C:\Repo and c:/repo as one folder; the same words there are one task.
    const cwd = normPath(input.cwd);
    const same = this.waitingList.find((t) => normPath(t.cwd) === cwd && t.text === text);
    if (same) return same;
    if (this.waitingList.length >= MAX_WAITING) throw new Error(`Someday holds up to ${MAX_WAITING} tasks. Remove one first.`);
    const task: SomedayTask = { id: randomUUID().replace(/-/g, "").slice(0, 12), text, cwd: input.cwd, kind: input.kind ?? kindFor(text), addedAt: new Date(now).toISOString(), runs: [] };
    this.waitingList.push(task);
    this.save();
    return task;
  }

  remove(id: string): boolean {
    const before = this.waitingList.length + this.doneList.length;
    this.waitingList = this.waitingList.filter((t) => t.id !== id);
    this.doneList = this.doneList.filter((t) => t.id !== id);
    const gone = this.waitingList.length + this.doneList.length < before;
    if (gone) this.save();
    return gone;
  }

  /** A start that failed: the task waits two hours (an automatic start only), and says why. */
  tried(id: string, error: string, now = Date.now()): void {
    const task = this.find(id);
    if (!task) return;
    task.triedAt = new Date(now).toISOString();
    task.error = redactSecrets(error).slice(0, 300);
    this.save();
  }

  /** A tap that failed: the reason stays on the task, but the next automatic try isn't delayed by it. */
  failed(id: string, error: string): void {
    const task = this.find(id);
    if (!task) return;
    task.error = redactSecrets(error).slice(0, 300);
    this.save();
  }

  /** The task ran: it moves to the done list with this run, and an automatic one counts against the daily cap. */
  started(id: string, run: SomedayRun, now = Date.now()): void {
    const task = this.find(id);
    if (run.auto) {
      const floor = now - 2 * 86_400_000;
      this.starts = [...this.starts.filter((at) => Date.parse(at) >= floor), run.at].slice(-100);
    }
    if (task) {
      this.waitingList = this.waitingList.filter((t) => t.id !== id);
      const { triedAt: _t, error: _e, ...rest } = task;
      this.doneList = [...this.doneList, { ...rest, runs: [...task.runs, run].slice(-5) }]
        .sort((a, b) => (lastRun(a)?.at ?? "").localeCompare(lastRun(b)?.at ?? ""))
        .slice(-MAX_DONE);
    }
    this.save();
  }

  /** What a run came to. False when the task is gone (removed meanwhile, or trimmed from the done list). */
  verdict(agentId: string, patch: { verdict: Verdict; commits?: number; dirty?: number }): boolean {
    for (const task of this.doneList) {
      const run = task.runs.find((r) => r.agentId === agentId);
      if (!run) continue;
      Object.assign(run, patch);
      this.save();
      return true;
    }
    return false;
  }

  /** Runs that have no verdict yet, with their task. */
  open(): Array<{ task: SomedayTask; run: SomedayRun }> {
    const out: Array<{ task: SomedayTask; run: SomedayRun }> = [];
    for (const task of this.doneList) {
      const run = lastRun(task);
      if (run && !run.verdict) out.push({ task, run });
    }
    return out;
  }

  /** Runs working per subscription. A run open for hours is stuck (a permission nobody answered) and no longer holds its plan. */
  running(now = Date.now()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const { run } of this.open()) {
      if (now - Date.parse(run.at) > STALE_RUN_MS) continue;
      const plan = run.plan ?? "";
      out[plan] = (out[plan] ?? 0) + 1;
    }
    return out;
  }

  startsToday(now = Date.now()): number {
    return startsWithin(this.starts, now);
  }

  /** Tests. */
  reset(): void {
    this.waitingList = [];
    this.doneList = [];
    this.starts = [];
    this.file = null;
    this.loaded = Promise.resolve();
  }
}

// ── Starting and settling ─────────────────────────────────────────────────────────────────────

type AgentRow = { id: string; cwd?: string | null; status?: string; archivedAt?: string | null; metadata?: Record<string, unknown> | null };

async function listAgents(paseo: PaseoApi): Promise<AgentRow[]> {
  const out: AgentRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) out.push((entry as { agent: unknown }).agent as AgentRow);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

/** An idle run nobody settled (the daemon restarted mid-turn) is settled after this long. */
const UNSETTLED_MS = 20 * 60_000;
/** A run whose agent is gone from the list is closed after this long. */
const GONE_MS = 10 * 60_000;

export class Harvest {
  readonly store = new Someday();
  private ticking = false;
  private settling = new Set<string>();
  /** Tasks with a start in flight: a tap and the minute tick must not make two worktrees for one task. */
  private readonly starting = new Set<string>();

  /**
   * Every minute from the timer, only with the setting on. Reads the usage Paseo already holds
   * (cached for a minute: no request of its own), and starts at most one task per plan that is
   * worth harvesting, inside the caps. A start that fails marks the task and moves on.
   */
  async tick(paseo: PaseoApi, values: FaroValues | null, now = Date.now()): Promise<number> {
    if (!values?.harvest || this.ticking) return 0;
    this.ticking = true;
    try {
      await this.store.ready();
      await this.reconcile(paseo, now);
      if (!nextTask(this.store.waiting(), now)) return 0;
      const opts = optsOf(values);
      const fleet = await readFleet(paseo);
      let started = 0;
      for (const found of harvestable(fleet.quotas, now, opts)) {
        const task = nextTask(this.store.waiting(), now);
        if (!task) break;
        const why = capReason(found.subscription, { running: this.store.running(now), startsToday: this.store.startsToday(now) }, values.harvestDaily);
        if (why) continue;
        let pick: ReturnType<typeof pickLane>;
        try {
          pick = pickLane(await routeNow(paseo, values, { kind: task.kind }, task.cwd), found.subscription, { window: found.reset.label, floor: floorOf(opts), costPct: DEFAULTS.costPct });
        } catch (error) {
          console.error("Faro: harvest: routing:", error);
          continue;
        }
        // Nothing on this plan that it includes for this kind of work: another plan may do.
        if (!pick) continue;
        try {
          const run = await this.start(paseo, task, pick, { window: found.reset.label, auto: true });
          started++;
          console.log(`Faro: harvest: "${firstLine(task.text).slice(0, 60)}" started on ${run.lane}. ${found.reason}.`);
        } catch (error) {
          this.store.tried(task.id, message(error), now);
          console.error(`Faro: harvest: "${firstLine(task.text).slice(0, 60)}": will retry in 2 h:`, error);
        }
      }
      return started;
    } finally {
      this.ticking = false;
    }
  }

  /** Your tap on Run now: the best model your plan includes, whatever the quota says. */
  async run(paseo: PaseoApi, values: FaroValues | null, id: string): Promise<{ agentId: string; lane: string }> {
    await this.store.ready();
    const task = this.store.find(id);
    if (!task) throw new Error("That task isn't waiting any more.");
    try {
      const pick = pickLane(await routeNow(paseo, values, { kind: task.kind }, task.cwd), null);
      if (!pick) throw new Error("No model your plan includes has quota for it now.");
      return await this.start(paseo, task, pick, { window: null, auto: false });
    } catch (error) {
      this.store.failed(task.id, message(error));
      throw error;
    }
  }

  /** The same start a scheduled job makes: its own worktree off the folder's branch, then the agent in it. */
  private async start(paseo: PaseoApi, task: SomedayTask, pick: NonNullable<ReturnType<typeof pickLane>>, how: { window: string | null; auto: boolean }): Promise<{ agentId: string; lane: string }> {
    if (this.starting.has(task.id)) throw new Error("That task is already starting.");
    this.starting.add(task.id);
    try {
      return await this.begin(paseo, task, pick, how);
    } finally {
      this.starting.delete(task.id);
    }
  }

  private async begin(paseo: PaseoApi, task: SomedayTask, pick: NonNullable<ReturnType<typeof pickLane>>, how: { window: string | null; auto: boolean }): Promise<{ agentId: string; lane: string }> {
    const projectId = await projectFor(paseo, task.cwd);
    if (!projectId) throw new Error(`${task.cwd} isn't a Paseo project yet: open it once in Paseo.`);
    // Without a base commit the run's own commits can't be counted later, and a clean worktree would
    // look like a no-op and be archived. Read it before making anything to clean up.
    const head = (await git(task.cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    if (!isSha(head)) throw new Error("Couldn't read the commit this task would start from.");
    const title = `Someday · ${firstLine(task.text)}`.slice(0, 70);
    const ws = await paseo.workspaces.create({ source: { kind: "worktree", cwd: task.cwd, projectId, action: "branch-off" }, title } as never);
    const wsId = (ws as { id: string }).id;
    let agent: { id: string };
    try {
      agent = await (ws as { agents: { create(o: unknown): Promise<{ id: string }> } }).agents.create({
        config: pickConfig(pick),
        prompt: harvestPrompt(task.text, how.auto),
        title,
        metadata: { ...routeMeta(pick, task.kind), [HARVEST_META]: { taskId: task.id, base: head, workspaceId: wsId, ...(how.window ? { window: how.window } : {}) } },
      });
    } catch (error) {
      // No agent, no use for the worktree: a retry makes a fresh one instead of piling them up.
      await paseo.workspaces.archive(wsId).catch((e: unknown) => console.error("Faro: harvest cleanup:", e));
      throw error;
    }
    const lane = laneLabel(pick);
    this.store.started(task.id, { at: new Date().toISOString(), agentId: agent.id, lane, auto: how.auto, window: how.window, plan: subscriptionOf(pick.lane.provider) });
    return { agentId: agent.id, lane };
  }

  /** From `agent.turn.after` for a harvest agent: archive a no-op, check a change. */
  async settle(paseo: PaseoApi, agent: { id: string; cwd?: string | null; metadata?: Readonly<Record<string, unknown>> | null }): Promise<void> {
    const meta = agent.metadata?.[HARVEST_META] as Meta | undefined;
    if (!meta || !agent.cwd || agent.metadata?.[HARVEST_RESULT_META] || this.settling.has(agent.id)) return;
    this.settling.add(agent.id);
    try {
      await this.store.ready();
      if (!isAbsolute(agent.cwd)) {
        console.error("Faro: harvest: the run has no folder to read; leaving it as it is:", agent.id);
        return;
      }
      // A git that times out or fails is not the same as a clean worktree. `dirtyPaths` answers [] for
      // both, which would archive work that is still there; keep the run open for the next look instead.
      const status = await git(agent.cwd, ["status", "--porcelain=v1", "-z", "-unormal"], { timeout: 30_000 }).then(parseStatus, () => null);
      const counted = isSha(meta.base)
        ? await git(agent.cwd, ["rev-list", "--count", `${meta.base}..HEAD`], { timeout: 15_000 }).then(
            (raw) => {
              const n = Number(raw.trim());
              return Number.isSafeInteger(n) && n >= 0 ? n : null;
            },
            () => null,
          )
        : null;
      if (!status) {
        console.error("Faro: harvest: couldn't read the worktree; leaving it for the next look:", agent.id);
        return;
      }
      const dirty = status.entries;
      const commits = counted ?? 0;
      if (!dirty.length && !commits) {
        if (counted === null) {
          // Its base was never recorded (an older run, a read that failed): the commits can't be
          // counted, so it is not a no-op. Close it without touching the worktree.
          console.error("Faro: harvest: the run has no usable base commit; leaving its worktree as it is:", agent.id);
          this.store.verdict(agent.id, { verdict: "stopped" });
          return;
        }
        // The verdict first: the list shows it even if the archive fails.
        this.store.verdict(agent.id, { verdict: "no change", commits: 0, dirty: 0 });
        if (meta.workspaceId) await paseo.workspaces.archive(meta.workspaceId).catch((error: unknown) => console.error("Faro: harvest archive:", error));
        else await paseo.agents.ref(agent.id).archive().catch(() => undefined);
        return;
      }
      const run = await runCheck(agent.cwd).catch(() => null);
      const verdict = verdictOf({ commits, dirty: dirty.length }, run);
      await paseo.agents.ref(agent.id).setMetadata({
        [HARVEST_RESULT_META]: { at: new Date().toISOString(), commits, dirty: dirty.length, verdict, excerpt: run?.command && !run.ok ? redactSecrets(failureExcerpt(run.output, 800)) : null },
      });
      this.store.verdict(agent.id, { verdict, commits, dirty: dirty.length });
    } finally {
      this.settling.delete(agent.id);
    }
  }

  /**
   * Closes runs that can't settle by themselves: an agent that failed, one that is gone, and an idle
   * one the turn hook never reached (the daemon restarted mid-turn). Reads the agent list only when
   * a run is open.
   */
  private async reconcile(paseo: PaseoApi, now: number): Promise<void> {
    const open = this.store.open();
    if (!open.length) return;
    const agents = new Map((await listAgents(paseo)).map((a) => [a.id, a]));
    for (const { run } of open) {
      const agent = agents.get(run.agentId);
      const age = now - Date.parse(run.at);
      if (!agent) {
        if (age > GONE_MS) this.store.verdict(run.agentId, { verdict: "stopped" });
      } else if (agent.status === "error") {
        // The worktree stays: whatever it got to is there to look at.
        this.store.verdict(run.agentId, { verdict: "failed" });
      } else if (agent.status === "idle" && age > UNSETTLED_MS && !agent.metadata?.[HARVEST_RESULT_META]) {
        void this.settle(paseo, agent).catch((error) => console.error("Faro: harvest settle:", error));
      }
    }
  }

  /** What the quota says now, for Settings and the Someday list. Reads the cached fleet, never the network. */
  async status(paseo: PaseoApi, values: FaroValues | null, now = Date.now()): Promise<{ on: boolean; waiting: number; running: number; startsToday: number; daily: number; sources: Assessment[] }> {
    await this.store.ready();
    const fleet = await readFleet(paseo).catch(() => null);
    return {
      on: !!values?.harvest,
      waiting: this.store.waiting().length,
      running: Object.values(this.store.running(now)).reduce((a, b) => a + b, 0),
      startsToday: this.store.startsToday(now),
      daily: values?.harvestDaily ?? 6,
      sources: fleet ? assess(fleet.quotas, now, optsOf(values)) : [],
    };
  }
}
