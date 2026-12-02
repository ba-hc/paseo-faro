/**
 * Build a plan in parallel, and split what was built into pull requests.
 *
 * Both start only from your tap, and "Build in parallel" only with the setting on. A build makes
 * one worktree for the whole build (where the finished steps are merged, locally, in wave order)
 * and one worktree per step, branched from it, so a later wave sees what an earlier one built. A
 * step is merged only after the project check passes in its own worktree. Nothing is pushed, and
 * nothing touches your branch: "Split into PRs" is the only part that goes to a remote, as draft
 * PRs, and only from its own tap.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { normPath } from "../shared/path";
import { planBatches, planSteps, tickTask, wavesOf, type PlanStep } from "../shared/plan";
import { laneLabel, pickConfig } from "../shared/router";
import { stageTask } from "./autorun";
import { runCheck, runnableCheck } from "./check";
import { routeMeta, routeNow } from "./fleet";
import { PRSPLIT_KIND } from "../shared/contract-rpc";
import { COMMIT_TIMEOUT_MS, dirtyPaths, git } from "./git";
import { openDraftPr } from "./pr";
import { faroState } from "./state";

const KEY = "pbuild";
const AGENT_WAIT_MS = 60 * 60_000;

export type StepRun = { state: "wait" | "run" | "ok" | "failed"; agentId: string | null; branch: string | null; cwd: string | null; note: string | null };
export type BuildState = {
  cwd: string;
  workspaceId: string;
  /** The chat that asked for the build: where the "Split into PRs" card is added when it is done. */
  agentId: string | null;
  state: "running" | "done" | "stopped" | "failed";
  /** The user's branch when the build started: the first PR's base. */
  baseBranch: string | null;
  baseSha: string | null;
  /** Step indexes (0-based) per batch, in the order they run. */
  batches: number[][];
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

// ── Pure pieces ───────────────────────────────────────────────────────────────────────────────

/** A branch-safe name from a title: lower case, dashes, short. */
export function slug(text: string, max = 28): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "") || "plan";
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
    await git(cwd, ["merge", "--no-ff", "-m", message, branch], { timeout: COMMIT_TIMEOUT_MS });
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
  const raw = await git(cwd, ["diff", "--shortstat", `${base}...${head}`]).catch(() => "");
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
  private readonly stops = new Set<string>();
  private readonly notify: (note: BuildNotice) => Promise<void>;

  constructor(notify: (note: BuildNotice) => Promise<void>) {
    this.notify = notify;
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
    faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  private patch(cwd: string, change: Partial<BuildState> | ((s: BuildState) => Partial<BuildState>)): BuildState | null {
    const cur = this.status(cwd);
    if (!cur) return null;
    const next = { ...cur, ...(typeof change === "function" ? change(cur) : change) };
    this.put(next);
    return next;
  }

  stop(cwd: string): boolean {
    if (!this.live.has(normPath(cwd))) return false;
    this.stops.add(normPath(cwd));
    this.patch(cwd, { message: "Stopping after this batch." });
    return true;
  }

  /** After a daemon restart nothing is running: a "running" build is stale. */
  recover(): void {
    const all = this.all();
    let changed = false;
    for (const [k, s] of Object.entries(all)) {
      if (s.state === "running" && !this.live.has(k)) {
        all[k] = { ...s, state: "stopped", message: "The daemon restarted. The worktrees are still there." };
        changed = true;
      }
    }
    if (changed) faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  /** Starts the build in the background; throws when it can't start. Needs `parallelBuild` on, and your tap. */
  async start(paseo: PaseoApi, values: FaroValues | null, cwd: string, workspaceId: string, agentId: string | null = null): Promise<BuildState> {
    const key = normPath(cwd);
    const cap = values?.parallelBuild ?? 0;
    if (cap < 2) throw new Error("Build in parallel is off. Turn it on in Settings → Long work.");
    if (this.live.has(key)) throw new Error("A build is already running here.");
    const check = await runnableCheck(cwd);
    if (!check) throw new Error("A parallel build needs a project check you allowed: it decides when a step may be merged. Allow it on the repo's card first.");
    const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
    const steps = plan ? planSteps(plan) : [];
    const open = steps.filter((s) => !s.done && !s.human);
    if (!plan || !open.length) throw new Error("There are no open steps in .faro/plan.md.");
    const dirty = (await dirtyPaths(cwd)).filter((p) => !p.startsWith(".faro/"));
    if (dirty.length) throw new Error(`Commit or stash your ${dirty.length} changed file${dirty.length === 1 ? "" : "s"} first: each step's worktree starts from your last commit.`);
    const projectId = await projectFor(paseo, cwd);
    if (!projectId) throw new Error(`${cwd} isn't a Paseo project yet: open it once in Paseo.`);
    const batches = planBatches(
      steps.map((s) => ({ needs: s.needs, files: s.files })),
      cap,
    ).map((b) => b.filter((i) => !steps[i]!.done && !steps[i]!.human)).filter((b) => b.length);
    const state: BuildState = {
      cwd,
      workspaceId,
      agentId,
      state: "running",
      baseBranch: await currentBranch(cwd),
      baseSha: (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null,
      batches,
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
    void this.run(paseo, values, cwd, projectId, plan, steps, check.command)
      .catch((error) => {
        this.patch(cwd, { state: "failed", message: error instanceof Error ? error.message : String(error) });
        void this.notify({ title: "Parallel build stopped", body: error instanceof Error ? error.message : String(error), key: `pbuild:${key}:error` });
      })
      .finally(() => {
        this.live.delete(key);
        this.stops.delete(key);
      });
    return state;
  }

  private async run(paseo: PaseoApi, values: FaroValues | null, cwd: string, projectId: string, plan: string, steps: PlanStep[], check: string): Promise<void> {
    const key = normPath(cwd);
    const title = (steps[0]?.text ?? "plan").slice(0, 40);
    // One worktree holds the whole build; steps branch from it and merge back, so your branch stays as it was.
    const int = await paseo.workspaces.create({ source: { kind: "worktree", cwd, projectId, action: "branch-off" }, title: `Build · ${title}`.slice(0, 70) } as never);
    const intCwd = (int as { directory?: string | null }).directory;
    if (!intCwd) throw new Error("The build's worktree has no folder.");
    const intBranch = (await currentBranch(intCwd)) ?? `faro/${slug(title)}`;
    this.patch(cwd, { integration: { cwd: intCwd, branch: intBranch, workspaceId: (int as { id: string }).id }, message: "Building." });
    const planPath = join(cwd, ".faro", "plan.md");
    const waves = wavesOf(steps);
    const batches = this.status(cwd)!.batches;
    for (const [b, batch] of batches.entries()) {
      if (this.stops.has(key)) {
        this.patch(cwd, { state: "stopped", message: "Stopped. The worktrees are still there." });
        return;
      }
      this.patch(cwd, (s) => ({ batch: b, message: `Batch ${b + 1} of ${batches.length}: ${batch.length} agent${batch.length === 1 ? "" : "s"} at once.`, steps: s.steps.map((x, i) => (batch.includes(i) ? { ...x, state: "run" as const } : x)) }));
      const results = await Promise.all(batch.map((i) => this.step(paseo, values, cwd, projectId, intCwd, plan, steps[i]!, check)));
      for (const [j, i] of batch.entries()) {
        const r = results[j]!;
        this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === i ? { ...x, ...r } : x)) }));
      }
      const failed = batch.filter((_, j) => results[j]!.state === "failed");
      // Merge what passed even when a sibling failed: its work is not lost, and the run stops after this batch.
      for (const [j, i] of batch.entries()) {
        const r = results[j]!;
        if (r.state !== "ok" || !r.branch) continue;
        if (r.branch === intBranch) continue;
        const merged = await mergeBranch(intCwd, r.branch, `Build: ${steps[i]!.text}`.slice(0, 200));
        if (!merged.ok) {
          this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === i ? { ...x, state: "failed" as const, note: `Conflicts with the build: ${merged.conflict}` } : x)) }));
          failed.push(i);
          continue;
        }
        const fresh = await readFile(planPath, "utf8").catch(() => null);
        if (fresh) await writeFile(planPath, tickTask(fresh, steps[i]!.line), "utf8").catch(() => undefined);
      }
      const head = (await git(intCwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
      const wave = waves[batch[0]!]!;
      if (head) {
        this.patch(cwd, (s) => {
          const last = s.waveHeads.at(-1);
          const done = batch.filter((i) => !failed.includes(i));
          return { waveHeads: last && last.wave === wave ? [...s.waveHeads.slice(0, -1), { wave, sha: head, steps: [...last.steps, ...done] }] : [...s.waveHeads, { wave, sha: head, steps: done }] };
        });
      }
      if (failed.length) {
        const note = this.status(cwd)!.steps[failed[0]!]?.note ?? "A step didn't pass.";
        this.patch(cwd, { state: "failed", message: `Step ${failed[0]! + 1} didn't make it: ${note}` });
        await this.notify({ title: "Parallel build stopped", body: `Step ${failed[0]! + 1}: ${note}`.slice(0, 200), key: `pbuild:${key}:step` });
        return;
      }
    }
    this.patch(cwd, { state: "done", message: `Built ${steps.filter((s) => !s.done).length} steps in ${new Set(waves).size} waves.` });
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
  private async step(paseo: PaseoApi, values: FaroValues | null, cwd: string, projectId: string, intCwd: string, plan: string, step: PlanStep, check: string): Promise<Partial<StepRun> & { state: StepRun["state"] }> {
    try {
      const pick = (await routeNow(paseo, values, { kind: "build" }, cwd)).picks[0];
      if (!pick || pick.score <= -5) return { state: "failed", note: "No model has quota for it." };
      const ws = await paseo.workspaces.create({ source: { kind: "worktree", cwd: intCwd, projectId, action: "branch-off" }, title: `Step ${step.index + 1} · ${step.text}`.slice(0, 70) } as never);
      const dir = (ws as { directory?: string | null }).directory;
      if (!dir) return { state: "failed", note: "Its worktree has no folder." };
      const branch = await currentBranch(dir);
      const agent = await (ws as { agents: { create(o: unknown): Promise<{ id: string }> } }).agents.create({
        config: pickConfig(pick),
        prompt: buildPrompt(plan, step, check),
        title: `▦ ${step.text}`.slice(0, 70),
        metadata: { ...routeMeta(pick, "build"), "faro.build": { step: step.index, cwd } },
      });
      this.patch(cwd, (s) => ({ steps: s.steps.map((x, k) => (k === step.index ? { ...x, agentId: agent.id, branch, cwd: dir } : x)) }));
      const handle = paseo.agents.ref(agent.id);
      let done = await handle.waitForFinish(AGENT_WAIT_MS);
      while (done.status === "timeout" && !this.stops.has(normPath(cwd))) done = await handle.waitForFinish(AGENT_WAIT_MS);
      if (done.status === "permission") return { state: "failed", agentId: agent.id, branch, cwd: dir, note: `Waiting for a permission (${laneLabel(pick)}). Answer it, then build again.` };
      if (done.status !== "idle") return { state: "failed", agentId: agent.id, branch, cwd: dir, note: `The agent stopped: ${(done.error ?? done.status).split("\n")[0]!.slice(0, 160)}` };
      const run = await runCheck(dir);
      if (!run.ok) return { state: "failed", agentId: agent.id, branch, cwd: dir, note: `The check failed: ${failureExcerpt(run.output, 300).split("\n")[0] ?? ""}` };
      const { staged } = await stageTask(dir);
      if (staged) await git(dir, ["commit", "-q", "-m", `Step ${step.index + 1}: ${step.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
      return { state: "ok", agentId: agent.id, branch, cwd: dir, note: null };
    } catch (error) {
      return { state: "failed", note: error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error) };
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
    const open = deps.open ?? openDraftPr;
    for (const [i, p] of planned.entries()) {
      // The branch for a wave is cut where the build stood after it; the one-PR branch is the build's own.
      if (mode === "stack") await git(int.cwd, ["branch", "-f", p.branch, state.waveHeads[i]!.sha]);
      const res = await open({ cwd: int.cwd, base: parts[i]!.base, head: p.branch, title: p.title, body: p.body, push: true });
      parts[i] = { ...parts[i]!, number: res.number, url: res.url };
      this.patch(cwd, { prs: parts });
    }
    return { parts, message: parts.length === 1 ? `Opened draft #${parts[0]!.number}.` : `Opened ${parts.length} draft PRs, stacked.`, opened: true };
  }
}
