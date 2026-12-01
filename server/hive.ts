/**
 * The swarm runner (see `shared/hive.ts`). From your tap on Home:
 *
 * 1. a worktree for the swarm, branched off the project, and a planner in it (one tier down from a
 *    planning model) that writes `.faro/swarm.md`;
 * 2. the plan's steps in batches as wide as the swarm, each built by a cheap model in its own
 *    worktree branched off the swarm's, spread across subscriptions;
 * 3. each finished step checked in its worktree, committed and merged into the swarm's worktree;
 *    a step whose step it needs failed is skipped, the others carry on;
 * 4. the check on the merged whole, and one push.
 *
 * Nothing touches your branch, nothing is pushed, and Stop ends it after the batch that is running.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, ROLE_HIVE, type FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { HIVE_MAX_STEPS, HIVE_META, HIVE_PLAN, blockedBy, hiveId, hiveLine, plannerPrompt, workerPrompt, type HiveStep, type HiveView } from "../shared/hive";
import { planBatches, planSteps, wavesOf } from "../shared/plan";
import { pickConfig, type Pick } from "../shared/router";
import { stageTask } from "./autorun";
import { runCheck, runnableCheck } from "./check";
import { currentBranch, mergeBranch } from "./contract-build";
import { routeMeta, routeNow } from "./fleet";
import { COMMIT_TIMEOUT_MS, git } from "./git";
import { faroState } from "./state";

const KEY = "hive";
const PLANNER_WAIT_MS = 30 * 60_000;
const WORKER_WAIT_MS = 45 * 60_000;
/** Kept so Overview can show a finished swarm; the oldest go first. */
const KEEP = 20;

type Hive = HiveView & { projectId: string; root: string };

/** Seconds since the swarm started: how long its planner has taken. */
const sinceStart = (h: Hive): number => Math.max(0, Math.round((Date.now() - Date.parse(h.startedAt)) / 1000));
export type HiveNotice = { title: string; body: string; key: string; agentId: string | null };

type Created = { id: string; directory?: string | null; agents: { create(o: unknown): Promise<{ id: string }> } };

export class Hives {
  private readonly live = new Set<string>();
  private readonly stops = new Set<string>();
  private readonly notify: (note: HiveNotice) => Promise<void>;

  constructor(notify: (note: HiveNotice) => Promise<void>) {
    this.notify = notify;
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

  private step(id: string, index: number, change: Partial<HiveStep>): void {
    this.patch(id, (h) => ({ steps: h.steps.map((s, i) => (i === index ? { ...s, ...change } : s)) }));
  }

  /** The swarm whose worktree is this workspace. */
  byWorkspace(workspaceId: string): HiveView | null {
    const h = Object.values(this.all()).find((x) => x.workspaceId === workspaceId);
    if (!h) return null;
    const { projectId: _p, root: _r, ...view } = h;
    return view;
  }

  stop(id: string): boolean {
    if (!this.live.has(id)) return false;
    this.stops.add(id);
    this.patch(id, { message: "Stopping after the models at work finish." });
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
      });
    return { id, workspaceId: ws.id };
  }

  private async run(paseo: PaseoApi, values: FaroValues | null, id: string, plannerId: string): Promise<void> {
    const h0 = this.all()[id]!;
    // 1. The plan.
    const done = await paseo.agents.ref(plannerId).waitForFinish(PLANNER_WAIT_MS);
    if (done.status !== "idle") {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h) } }));
      throw new Error(done.status === "permission" ? "The planner waits for a permission: answer it in its chat, then start the swarm again." : `The planner stopped: ${(done.error ?? done.status).split("\n")[0]!.slice(0, 160)}`);
    }
    const plan = await readFile(join(h0.cwd, HIVE_PLAN), "utf8").catch(() => "");
    const parsed = planSteps(plan).filter((s) => !s.done && !s.human).slice(0, HIVE_MAX_STEPS);
    if (!parsed.length) {
      this.patch(id, (h) => ({ planner: { ...h.planner, state: "failed", secs: sinceStart(h) } }));
      throw new Error(`The planner wrote no steps to ${HIVE_PLAN}.`);
    }
    // Indexes are the plan's own (needs point at them); renumber to the open steps we keep.
    const keep = new Map(parsed.map((s, i) => [s.index, i]));
    const steps = parsed.map((s, i) => ({ ...s, index: i, needs: s.needs.map((n) => keep.get(n)).filter((n): n is number => n !== undefined) }));
    const waves = wavesOf(steps);
    // A planner that edited code anyway: keep it, so the merges below start from a clean tree.
    await stageTask(h0.cwd);
    await git(h0.cwd, ["reset", "-q", "--", HIVE_PLAN]).catch(() => undefined);
    const left = (await git(h0.cwd, ["diff", "--cached", "--name-only"]).catch(() => "")).trim();
    if (left) await git(h0.cwd, ["commit", "-q", "-m", "Swarm: the planner's changes"], { timeout: COMMIT_TIMEOUT_MS }).catch(() => undefined);
    this.patch(id, (h) => ({
      state: "building",
      planner: { ...h.planner, state: "ok", secs: sinceStart(h) },
      steps: steps.map((s, i) => ({ text: s.text, files: s.files, needs: s.needs, wave: waves[i] ?? 1, state: "wait" as const, agentId: null, model: null, vendor: null, note: null, secs: null, at: null })),
      message: `${steps.length} steps in ${Math.max(...waves)} wave${Math.max(...waves) === 1 ? "" : "s"}.`,
    }));

    // 2. The steps, a batch at a time.
    const batches = planBatches(steps, h0.size);
    const bad = new Set<number>();
    for (const [b, batch] of batches.entries()) {
      if (this.stops.has(id)) return this.finish(id, "stopped", "Stopped. The worktrees are still there.");
      const go: number[] = [];
      for (const i of batch) {
        const dep = blockedBy(steps[i]!.needs, bad);
        if (dep === null) go.push(i);
        else {
          bad.add(i);
          this.step(id, i, { state: "skipped", note: `Step ${dep + 1} didn't make it.` });
        }
      }
      if (!go.length) continue;
      this.patch(id, { message: `Batch ${b + 1} of ${batches.length}: ${go.length} model${go.length === 1 ? "" : "s"} at once.` });
      const picks = await this.cheapPicks(paseo, values, h0.root, go.length);
      if (!picks.length) throw new Error("No cheap model has quota left for the swarm.");
      const results = await Promise.all(go.map((i, j) => this.build(paseo, id, plan, steps[i]!, picks[j % picks.length]!)));
      for (const [j, i] of go.entries()) {
        const r = results[j]!;
        if (!r.ok || !r.branch) {
          bad.add(i);
          continue;
        }
        const merged = await mergeBranch(h0.cwd, r.branch, `Swarm step ${i + 1}: ${steps[i]!.text}`.slice(0, 200));
        if (!merged.ok) {
          bad.add(i);
          this.step(id, i, { state: "failed", note: `Conflicts with the merged steps: ${merged.conflict}` });
        } else this.step(id, i, { state: "ok" });
      }
    }

    // 3. The whole, checked.
    const hive = this.all()[id]!;
    const line = hiveLine(hive.steps);
    if (line.done === 0) return this.finish(id, "failed", "No step made it.", plannerId);
    if (hive.check) {
      this.patch(id, { state: "checking", message: `Checking the merged work: ${hive.check}` });
      const run = await runCheck(hive.cwd).catch((e: unknown) => ({ ok: false, output: e instanceof Error ? e.message : String(e), command: null }));
      this.patch(id, { final: { ok: run.ok, output: failureExcerpt(run.output ?? "", 1200) } });
      if (!run.ok) return this.finish(id, "partial", `${line.done} of ${line.total} merged, but the check fails on the whole.`, plannerId);
    }
    if (line.failed) return this.finish(id, "partial", `${line.done} of ${line.total} merged; ${line.failed} didn't make it.`, plannerId);
    return this.finish(id, "done", hive.check ? `All ${line.total} steps merged and the check passes.` : `All ${line.total} steps merged. The repo has no check Faro may run: review it.`, plannerId);
  }

  private async finish(id: string, state: Hive["state"], message: string, agentId: string | null = null): Promise<void> {
    const h = this.patch(id, { state, message, endedAt: new Date().toISOString() });
    if (!h || state === "stopped") return;
    const title = state === "done" ? "Swarm finished" : state === "partial" ? "Swarm finished, with gaps" : "Swarm stopped";
    await this.notify({ title, body: `${h.task.split("\n")[0]!.slice(0, 60)}: ${message}`.slice(0, 200), key: `hive:${id}:${state}`, agentId });
  }

  /** The cheap lanes to spread a batch over: one per vendor, best first. */
  private async cheapPicks(paseo: PaseoApi, values: FaroValues | null, cwd: string, n: number): Promise<Pick[]> {
    const r = await routeNow(paseo, values, { kind: "build", cheap: true, count: Math.min(3, Math.max(1, n)) }, cwd);
    return r.picks.filter((p) => p.score > -5);
  }

  /** One step: a worktree off the swarm's, a cheap model, the check, a commit. */
  private async build(paseo: PaseoApi, id: string, plan: string, step: { index: number; text: string; files: string[] }, pick: Pick): Promise<{ ok: boolean; branch: string | null }> {
    const h = this.all()[id]!;
    const started = Date.now();
    const secs = () => Math.round((Date.now() - started) / 1000);
    this.step(id, step.index, { state: "run", model: pick.lane.model ?? pick.lane.provider, vendor: pick.lane.vendor, note: null, at: new Date(started).toISOString() });
    try {
      const ws = (await paseo.workspaces.create({ source: { kind: "worktree", cwd: h.cwd, projectId: h.projectId, action: "branch-off" }, title: `⬡ ${step.index + 1} · ${step.text}`.slice(0, 70) } as never)) as unknown as Created;
      const dir = ws.directory;
      if (!dir) throw new Error("Its worktree has no folder.");
      const branch = await currentBranch(dir);
      const agent = await ws.agents.create({
        config: pickConfig(pick),
        prompt: workerPrompt(h.task, plan, step, h.check),
        title: `⬡ ${step.text}`.slice(0, 70),
        labels: { [LABEL_ROLE]: ROLE_HIVE },
        metadata: { ...routeMeta(pick, "build"), [HIVE_META]: { id, role: "worker", step: step.index } },
      });
      this.step(id, step.index, { agentId: agent.id });
      const handle = paseo.agents.ref(agent.id);
      let end = await handle.waitForFinish(WORKER_WAIT_MS);
      while (end.status === "timeout" && !this.stops.has(id)) end = await handle.waitForFinish(WORKER_WAIT_MS);
      if (end.status === "permission") {
        this.step(id, step.index, { state: "failed", note: "It waits for a permission: answer it in its chat.", secs: secs() });
        return { ok: false, branch };
      }
      if (end.status !== "idle") {
        this.step(id, step.index, { state: "failed", note: `It stopped: ${(end.error ?? end.status).split("\n")[0]!.slice(0, 140)}`, secs: secs() });
        return { ok: false, branch };
      }
      if (h.check) {
        this.step(id, step.index, { state: "check" });
        const run = await runCheck(dir);
        // A check the worktree may not run counts as no check, not as a failure.
        if (!run.ok && run.command) {
          this.step(id, step.index, { state: "failed", note: `The check failed: ${failureExcerpt(run.output, 300).split("\n")[0] ?? ""}`, secs: secs() });
          return { ok: false, branch };
        }
      }
      const { staged } = await stageTask(dir);
      if (staged) await git(dir, ["commit", "-q", "-m", `Swarm step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
      else {
        this.step(id, step.index, { state: "failed", note: "It changed nothing.", secs: secs() });
        return { ok: false, branch };
      }
      this.step(id, step.index, { secs: secs() });
      return { ok: true, branch };
    } catch (error) {
      this.step(id, step.index, { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error), secs: secs() });
      return { ok: false, branch: null };
    }
  }
}
