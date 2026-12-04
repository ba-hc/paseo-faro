/**
 * Auto-Run: the daemon works through `.faro/plan.md` itself, with no model in the control loop.
 * For each open `- [ ]` task it starts a fresh agent with a clean context, waits for it, runs the
 * project check, and on a pass commits and ticks the line. A failing task gets a new agent with
 * the failure, up to the retry limit; then the run pauses and pushes. `[HUMAN]` lines pause it too.
 */
import type { PaseoApi } from "./paseo";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { nextTask, planProgress, tickTask, type PlanTask } from "../shared/plan";
import { pickConfig, laneLabel } from "../shared/router";
import { checkCommand, runCheck, runnableCheck } from "./check";
import { routeMeta, routeNow } from "./fleet";
import { COMMIT_TIMEOUT_MS, dirtyPaths, git } from "./git";
import { faroState } from "./state";
import { normPath } from "../shared/path";

export const AUTORUN_META = "faro.autorun";
const STATE_KEY = "autorun";
const AGENT_WAIT_MS = 60 * 60_000;

export type AutoRunState = {
  cwd: string;
  workspaceId: string;
  state: "running" | "paused" | "done" | "stopped" | "failed";
  task: string | null;
  agentId: string | null;
  attempt: number;
  done: number;
  total: number;
  message: string;
  log: Array<{ at: string; text: string }>;
  startedAt: string;
};

export type AutoRunNotice = { title: string; body: string; key: string; agentId: string | null };

const norm = normPath;

/** How a failed attempt's note starts when the agent itself stopped (quota, a crash), not the check. */
const AGENT_ERROR = "The agent stopped with an error";

/**
 * Why a task is stuck after its last attempt, for the panel and the push: the check still fails,
 * or the agent errored before the check could run. Exported for tests.
 */
export function stuckNote(task: string, failure: string | null, tries: number): { message: string; body: string } {
  const errored = !!failure?.startsWith(AGENT_ERROR);
  const times = `${tries} time${tries === 1 ? "" : "s"}`;
  return errored
    ? { message: `"${task}" didn't finish ${times}. It needs you.`, body: `${task}: the agent stopped with an error.` }
    : { message: `"${task}" failed the check ${times}. It needs you.`, body: `${task}: the check still fails.` };
}

/** The brief one task's agent gets. Exported for tests. */
export function autorunPrompt(plan: string, task: PlanTask, check: string, failure: string | null): string {
  return [
    "You are running one task of an automated plan (.faro/plan.md). A fresh agent does each task; Faro runs the check and commits when it passes.",
    "",
    "## The plan (context only)",
    plan.length > 6000 ? `${plan.slice(0, 6000)}\n…` : plan,
    "",
    "## Your task",
    task.text,
    "",
    `Do only this task. Don't edit the checklist, don't commit, don't push. Run the project check (\`${check}\`) before you finish and fix what fails.`,
    ...(failure
      ? failure.startsWith(AGENT_ERROR)
        ? ["", "## The last attempt didn't finish", failure, "Start from what is there: look at what it left before changing anything else."]
        : ["", "## The last attempt failed the check", "```", failure, "```", "Start from what is there: find why it fails before changing anything else."]
      : []),
  ].join("\n");
}

/** Faro's own scratch under any .faro/ in the repository: screenshots, Restart fresh notes and a captain's ledger. The plan and config are kept. */
export const SCRATCH_PATHSPECS = [":(top,exclude,glob)**/.faro/shots/**", ":(top,exclude,glob)**/.faro/progress-*.md", ":(top,exclude,glob)**/.faro/progress.md", ":(top,exclude,glob)**/.faro/ledger.md"];

/** Git matches pathspecs case-sensitively even on Windows; `.FARO` is the same folder there. */
const scratchPathspecs = (): string[] => (process.platform === "win32" ? SCRATCH_PATHSPECS.map((s) => s.replace(/^:\(/, ":(icase,")) : SCRATCH_PATHSPECS);

/**
 * Files Auto-Run never commits for you: env files (not their .example/.sample/.template), private
 * keys, and credential or secret *data* files. Code named after secrets (src/lib/secrets.ts) is
 * the task's work and goes in. Narrower than the drift warning's list on purpose: a file left out
 * here leaves the commit without it. Exported for tests.
 */
const COMMIT_SECRET =
  /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$|defaults$)[\w.-]+)?$|(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.[\w]+)?$|\.(?:pem|p12|pfx)$|(?:^|\/)[^/]*private[^/]*\.key$|(?:^|\/)(?:credentials|secrets?)(?:\.(?:json|ya?ml|toml|ini|txt|env))?$/i;
export const isCommitSecret = (path: string): boolean => COMMIT_SECRET.test(path.replace(/\\/g, "/"));

/**
 * Stages a passed task's work for its commit: the whole repository (as `git add -A` always did,
 * even when the project is a subfolder) except Faro's scratch files and secret files, which stay in
 * the tree for you to look at. Paths go to git from the repository's top, so a project in a
 * subfolder unstages the right files. Exported for tests.
 */
export async function stageTask(cwd: string): Promise<{ staged: number; held: string[] }> {
  // Staging the whole repository can take longer than a quick git read on a big Windows tree.
  await git(cwd, ["add", "-A", "--", ":/", ...scratchPathspecs()], { timeout: COMMIT_TIMEOUT_MS });
  const names = (await git(cwd, ["diff", "--cached", "--name-only", "-z"], { timeout: COMMIT_TIMEOUT_MS })).split("\0").filter(Boolean);
  const held = names.filter(isCommitSecret);
  if (held.length) {
    // A secret that can't be unstaged must stop the commit, never ride along in it. Pathspecs are
    // batched: Windows caps a process command line, and a repository can hold many such files.
    const specs = held.map((name) => `:(top,literal)${name}`);
    for (let i = 0; i < specs.length; i += 100) {
      await git(cwd, ["reset", "-q", "--", ...specs.slice(i, i + 100)], { timeout: COMMIT_TIMEOUT_MS });
    }
  }
  return { staged: names.length - held.length, held };
}

/** Any path under `.faro/` (whatever its case on a case-insensitive file system), for the dirty check. */
const faroScratch = (path: string): boolean => {
  const p = norm(path);
  return p === ".faro" || p.startsWith(".faro/");
};

/** Asked before the first step: may the run go ahead? (The critic, when "Critic before Auto-Run" is on.) */
export type AutoRunGate = (paseo: PaseoApi, values: FaroValues | null, cwd: string, workspaceId: string) => Promise<{ proceed: boolean; message: string | null }>;

export class AutoRun {
  private stops = new Set<string>();
  private live = new Set<string>();
  /** A start that is still checking the repository: a second tap must not start a second loop. */
  private starting = new Set<string>();
  private gate: AutoRunGate | null = null;

  private readonly notify: (note: AutoRunNotice) => Promise<void>;

  constructor(notify: (note: AutoRunNotice) => Promise<void>) {
    this.notify = notify;
  }

  /** The check that runs once before the first step. Set once at start-up, so the constructor stays as it was. */
  setGate(gate: AutoRunGate | null): void {
    this.gate = gate;
  }

  status(cwd: string): AutoRunState | null {
    return this.all()[norm(cwd)] ?? null;
  }

  stop(cwd: string): boolean {
    if (!this.live.has(norm(cwd))) return false;
    this.stops.add(norm(cwd));
    this.update(cwd, { message: "Stopping after the current task." });
    return true;
  }

  /**
   * Starts the run in the background; throws when it can't start. `skipGate`: you already answered
   * the critic ("Apply and run", "Run as is"), so it isn't asked again.
   */
  async start(paseo: PaseoApi, values: FaroValues | null, cwd: string, workspaceId: string, retries: number, opts: { skipGate?: boolean } = {}): Promise<AutoRunState> {
    const key = norm(cwd);
    if (this.live.has(key) || this.starting.has(key)) throw new Error("Auto-Run is already running here.");
    this.starting.add(key);
    try {
      const found = await checkCommand(cwd);
      if (!found) throw new Error("Auto-Run needs a project check: it decides when a task is done.");
      // Auto-Run runs the check after every task with nobody watching: only one you trusted or allowed.
      const check = await runnableCheck(cwd);
      if (!check) throw new Error(`Auto-Run runs \`${found.command}\` after every task. Allow it first on the repo's card in Faro's panel.`);
      const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
      if (!plan || !nextTask(plan)) throw new Error("No open tasks in .faro/plan.md (lines like - [ ] …).");
      // Faro's own plan and notes don't block the start: it rewrites the plan after every task.
      const dirty = (await dirtyPaths(cwd)).filter((p) => !faroScratch(p));
      if (dirty.length) throw new Error(`Commit or stash your ${dirty.length} changed file${dirty.length === 1 ? "" : "s"} first: Auto-Run commits after each task.`);
      const { done, total } = planProgress(plan);
      const state: AutoRunState = { cwd, workspaceId, state: "running", task: null, agentId: null, attempt: 0, done, total, message: "Starting.", log: [], startedAt: new Date().toISOString() };
      this.put(key, state);
      this.live.add(key);
      this.stops.delete(key);
      void this.loop(paseo, values, cwd, workspaceId, check.command, Math.max(0, Math.min(5, retries)), !opts.skipGate && !!values?.criticBeforeAutorun)
        .catch((error) => {
          this.update(cwd, { state: "failed", message: error instanceof Error ? error.message : String(error) });
          // A notification can fail (no push service); that must not become an unhandled rejection.
          void this.notify({ title: "Auto-Run stopped", body: error instanceof Error ? error.message : String(error), key: `autorun:${key}:error`, agentId: null }).catch(() => undefined);
        })
        .finally(() => {
          this.live.delete(key);
          this.stops.delete(key);
        });
      return state;
    } finally {
      this.starting.delete(key);
    }
  }

  private async loop(paseo: PaseoApi, values: FaroValues | null, cwd: string, workspaceId: string, check: string, retries: number, gated = false): Promise<void> {
    const key = norm(cwd);
    const planPath = join(cwd, ".faro", "plan.md");
    // A critic of another vendor reads the plan first; an open risk holds the run until you answer.
    if (gated && this.gate) {
      this.update(cwd, { message: "A critic is reading the plan first." });
      const verdict = await this.gate(paseo, values, cwd, workspaceId);
      if (!verdict.proceed) {
        this.update(cwd, { state: "paused", agentId: null, message: verdict.message ?? "Auto-Run waits on the critic." });
        await this.notify({ title: "Auto-Run waits on the critic", body: verdict.message ?? "A risk in the plan is still open.", key: `autorun:${key}:critic`, agentId: null });
        return;
      }
      if (verdict.message) this.log(cwd, verdict.message);
    }
    for (;;) {
      if (this.stops.has(key)) {
        this.update(cwd, { state: "stopped", agentId: null, message: "Stopped." });
        return;
      }
      const plan = await readFile(planPath, "utf8");
      const task = nextTask(plan);
      const { done, total } = planProgress(plan);
      if (!task) {
        this.update(cwd, { state: "done", task: null, agentId: null, done, total, message: `All ${total} tasks done.` });
        await this.notify({ title: "Auto-Run finished", body: `${total} tasks done in ${basename(cwd) || cwd}.`, key: `autorun:${key}:done`, agentId: null });
        return;
      }
      if (task.human) {
        this.update(cwd, { state: "paused", task: task.text, agentId: null, done, total, message: "Waiting for you at a [HUMAN] checkpoint. Tick it and start again." });
        await this.notify({ title: "Auto-Run needs you", body: task.text, key: `autorun:${key}:human:${task.line}`, agentId: null });
        return;
      }
      let failure: string | null = null;
      let passed = false;
      for (let attempt = 1; attempt <= retries + 1 && !passed; attempt++) {
        const pick = (await routeNow(paseo, values, { kind: "build", escalate: attempt >= 3 }, cwd)).picks[0];
        if (!pick || pick.score <= -5) throw new Error("No model has quota for the next task.");
        const agent = await paseo.workspaces.ref(workspaceId).agents.create({
          config: pickConfig(pick),
          prompt: autorunPrompt(plan, task, check, failure),
          title: `▶ ${task.text}`.slice(0, 70),
          metadata: { ...routeMeta(pick, "build"), [AUTORUN_META]: cwd },
        });
        this.update(cwd, { task: task.text, agentId: agent.id, attempt, done, total, message: `Task ${done + 1}/${total} on ${laneLabel(pick)}${attempt > 1 ? `, attempt ${attempt}` : ""}.` });
        this.log(cwd, `${task.text}: started on ${laneLabel(pick)}${attempt > 1 ? ` (attempt ${attempt})` : ""}`);
        const handle = paseo.agents.ref(agent.id);
        let result = await handle.waitForFinish(AGENT_WAIT_MS);
        while (result.status === "timeout" && !this.stops.has(key)) result = await handle.waitForFinish(AGENT_WAIT_MS);
        // Stopped while the agent was still working: leave its work uncommitted for you to look at.
        if (result.status === "timeout") {
          this.update(cwd, { state: "stopped", message: "Stopped. The last task's agent was still working; nothing was committed." });
          return;
        }
        if (result.status === "permission") {
          this.update(cwd, { state: "paused", message: "The agent is waiting for a permission. Answer it, then start Auto-Run again." });
          await this.notify({ title: "Auto-Run waits on a permission", body: task.text, key: `autorun:${key}:perm`, agentId: agent.id });
          return;
        }
        // The agent itself failed (quota, a crash): the tree may be untouched, so a passing check
        // proves nothing about this task. A failed attempt, never a tick.
        if (result.status !== "idle") {
          failure = `${AGENT_ERROR} before finishing: ${(result.error ?? result.status).slice(0, 400)}`;
          this.log(cwd, `${task.text}: the agent failed (attempt ${attempt}): ${(result.error ?? result.status).split("\n")[0]!.slice(0, 120)}`);
          continue;
        }
        const run = await runCheck(cwd);
        if (run.ok) {
          const fresh = await readFile(planPath, "utf8");
          await writeFile(planPath, tickTask(fresh, task.line), "utf8");
          let stagedInfo: { staged: number; held: string[] };
          try {
            stagedInfo = await stageTask(cwd);
          } catch (error) {
            // Staging failed (a locked index, a secret that couldn't be unstaged): the task was not
            // committed, so its plan line goes back to open and nothing hides from you.
            await writeFile(planPath, fresh, "utf8").catch(() => undefined);
            await git(cwd, ["reset", "-q"]).catch(() => undefined);
            throw new Error(`The check passed but git couldn't stage the work, so the task stays open: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
          }
          const { staged, held } = stagedInfo;
          if (held.length) this.log(cwd, `${task.text}: left out of the commit: ${held.slice(0, 5).join(", ")}${held.length > 5 ? "…" : ""}`);
          if (!staged) {
            passed = true;
            this.log(cwd, `${task.text}: check passed, nothing to commit`);
            continue;
          }
          try {
            // The repo's pre-commit hooks run here and may take minutes.
            await git(cwd, ["commit", "-q", "-m", `Auto-Run: ${task.text}`.slice(0, 200)], { timeout: COMMIT_TIMEOUT_MS });
          } catch (error) {
            // Not committed, so not done: the plan goes back to unticked and the work stays in the
            // tree, unstaged, for you to look at.
            await writeFile(planPath, fresh, "utf8").catch(() => undefined);
            await git(cwd, ["reset", "-q"]).catch(() => undefined);
            throw new Error(`The check passed but git couldn't commit, so the task stays open: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
          }
          passed = true;
          this.log(cwd, `${task.text}: check passed, committed`);
        } else {
          failure = failureExcerpt(run.output, 2500);
          this.log(cwd, `${task.text}: check failed (attempt ${attempt})`);
        }
      }
      if (!passed) {
        // The last attempt decides what the push blames: the check, or an agent that errored.
        const stuck = stuckNote(task.text, failure, retries + 1);
        this.update(cwd, { state: "paused", message: stuck.message });
        await this.notify({ title: "Auto-Run is stuck", body: stuck.body, key: `autorun:${key}:stuck:${task.line}`, agentId: this.status(cwd)?.agentId ?? null });
        return;
      }
    }
  }

  private all(): Record<string, AutoRunState> {
    return { ...((faroState.get(STATE_KEY) as unknown as Record<string, AutoRunState> | undefined) ?? {}) };
  }

  private put(key: string, state: AutoRunState): void {
    const all = this.all();
    all[key] = state;
    faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
  }

  private update(cwd: string, patch: Partial<AutoRunState>): void {
    const cur = this.status(cwd);
    if (cur) this.put(norm(cwd), { ...cur, ...patch });
  }

  private log(cwd: string, text: string): void {
    const cur = this.status(cwd);
    if (cur) this.put(norm(cwd), { ...cur, log: [...cur.log, { at: new Date().toISOString(), text }].slice(-20) });
  }

  /** After a daemon restart nothing is running: a "running" record is stale. */
  recover(): void {
    const all = this.all();
    let changed = false;
    for (const [k, s] of Object.entries(all)) {
      if (s.state === "running" && !this.live.has(k)) {
        all[k] = { ...s, state: "stopped", message: "The daemon restarted. Start it again to continue." };
        changed = true;
      }
    }
    if (changed) faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
  }
}
