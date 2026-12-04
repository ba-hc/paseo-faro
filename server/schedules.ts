/**
 * Scheduled agents: Settings → Schedules lists recurring jobs (days, time in your zone, folder,
 * prompt, kind). Each run gets its own worktree and a routed workhorse. When it ends Faro looks
 * at what it did: no change → the worktree is archived and nobody hears about it; changes → the
 * project check runs, the verdict goes on the agent, and the morning digest lists it. No push.
 */
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { pickConfig, laneLabel } from "../shared/router";
import { routeMeta, routeNow } from "./fleet";
import { dirtyPathsOrNull, git } from "./git";
import { runCheck } from "./check";
import { failureExcerpt } from "../shared/clean";
import { normPath } from "../shared/path";
import { faroState } from "./state";
import { isSha } from "./handback";

export const SCHEDULE_META = "faro.schedule";
export const SCHEDULE_RESULT_META = "faro.schedule.result";
const STATE_KEY = "schedules.lastRun";

export type Schedule = FaroValues["schedules"][number];

/** Day of week (0 = Sunday), date and HH:MM in a zone. Exported for tests. */
export function localClock(now: number, timeZone: string): { day: number; date: string; time: string } {
  // A bad zone in settings must not make every tick throw: fall back to the host's zone.
  const parts = (() => {
    const base: Intl.DateTimeFormatOptions = { weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
    try {
      return new Intl.DateTimeFormat("en-CA", { ...base, ...(timeZone ? { timeZone } : {}) }).formatToParts(new Date(now));
    } catch {
      return new Intl.DateTimeFormat("en-CA", base).formatToParts(new Date(now));
    }
  })();
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return { day: days.indexOf(get("weekday")), date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Due now and not run today. A daemon asleep at the time catches up within two hours. Exported for tests. */
export function isDue(s: Schedule, now: number, timeZone: string, lastRun: string | undefined): boolean {
  if (!s.enabled || !s.cwd || !s.prompt.trim()) return false;
  const c = localClock(now, timeZone);
  if (!s.days.includes(c.day) || lastRun === c.date) return false;
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const late = mins(c.time) - mins(s.time);
  return late >= 0 && late < 120;
}

export function schedulePrompt(s: Schedule): string {
  return [
    `Scheduled job "${s.name || "untitled"}". You run unattended in your own worktree; nobody is watching.`,
    "",
    s.prompt.trim(),
    "",
    "If there is nothing worth changing, change nothing and say so in one line.",
    "If you change code, run the project check, and commit on this branch with a clear message once it passes. Never push.",
  ].join("\n");
}

type WorkspaceEntry = { id: string; projectId?: string; projectRootPath?: string; directory?: string; cwd?: string; workspaceKind?: string; archivedAt?: string | null };

export async function projectFor(paseo: PaseoApi, cwd: string): Promise<string | null> {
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

/** A start that failed (no quota, the daemon busy) is tried again this often, inside the 2 h window. */
export const SCHEDULE_RETRY_MS = 10 * 60_000;

export class Schedules {
  private running = false;
  /** Schedule id → when a failed start may be tried again. In memory: a restart retries at once. */
  private retryAt = new Map<string, number>();

  private lastRuns(): Record<string, string> {
    return { ...((faroState.get(STATE_KEY) as unknown as Record<string, string> | undefined) ?? {}) };
  }

  /**
   * Every minute from the timer. The day is marked as run only once the agent started; a failed
   * start is retried every 10 minutes while the schedule is still inside its window.
   */
  async tick(paseo: PaseoApi, values: FaroValues | null, now = Date.now()): Promise<void> {
    if (this.running) return;
    // A schedule removed or turned off shouldn't keep its retry entry in memory for ever. A
    // settings read that failed says nothing about which schedules still exist: leave the map.
    if (values) {
      const ids = new Set(values.schedules.map((s) => s.id));
      for (const id of this.retryAt.keys()) if (!ids.has(id)) this.retryAt.delete(id);
    }
    if (!values?.schedules.length) return;
    this.running = true;
    try {
      const last = this.lastRuns();
      for (const s of values.schedules) {
        if (!isDue(s, now, values.timeZone, last[s.id])) continue;
        if ((this.retryAt.get(s.id) ?? 0) > now) continue;
        try {
          await this.run(paseo, values, s);
        } catch (error) {
          this.retryAt.set(s.id, now + SCHEDULE_RETRY_MS);
          console.error(`Faro: schedule "${s.name}": will retry in 10 min:`, error);
          continue;
        }
        this.retryAt.delete(s.id);
        last[s.id] = localClock(now, values.timeZone).date;
        faroState.set(STATE_KEY, JSON.parse(JSON.stringify(last)));
      }
    } finally {
      this.running = false;
    }
  }

  async run(paseo: PaseoApi, values: FaroValues | null, s: Schedule): Promise<{ agentId: string; lane: string }> {
    const projectId = await projectFor(paseo, s.cwd);
    if (!projectId) throw new Error(`${s.cwd} isn't a Paseo project yet: open it once in Paseo.`);
    const pick = (await routeNow(paseo, values, { kind: s.kind }, s.cwd)).picks[0];
    if (!pick || pick.score <= -5) throw new Error("No model has quota for it now.");
    const ws = await paseo.workspaces.create({
      source: { kind: "worktree", cwd: s.cwd, projectId, action: "branch-off" },
      title: `⏰ ${s.name || "Scheduled"}`.slice(0, 70),
    } as never);
    const wsId = (ws as { id: string }).id;
    // Read the base from the worktree it just made: reading s.cwd after the fact can pick up a
    // commit the user made meanwhile and make the run's own commits count as zero.
    const wsDir = (ws as { directory?: string | null }).directory || s.cwd;
    const head = (await git(wsDir, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    let agent: { id: string };
    try {
      agent = await (ws as { agents: { create(o: unknown): Promise<{ id: string }> } }).agents.create({
        config: pickConfig(pick),
        prompt: schedulePrompt(s),
        title: `⏰ ${s.name || "Scheduled"}`.slice(0, 70),
        metadata: { ...routeMeta(pick, s.kind), [SCHEDULE_META]: { id: s.id, name: s.name, base: head, workspaceId: wsId } },
      });
    } catch (error) {
      // No agent, no use for the worktree: a retry makes a fresh one instead of piling them up.
      await paseo.workspaces.archive(wsId).catch((e: unknown) => console.error("Faro: schedule cleanup:", e));
      throw error;
    }
    return { agentId: agent.id, lane: laneLabel(pick) };
  }

  /** From `agent.turn.after` for a scheduled agent: archive a no-op, check a change. */
  async settle(paseo: PaseoApi, agent: { id: string; cwd?: string | null; metadata?: Readonly<Record<string, unknown>> | null }): Promise<void> {
    const meta = agent.metadata?.[SCHEDULE_META] as { id?: string; base?: string; workspaceId?: string } | undefined;
    if (!meta || !agent.cwd || agent.metadata?.[SCHEDULE_RESULT_META]) return;
    // Null, not []: a git that failed or timed out says nothing about the tree, and archiving a run
    // with uncommitted work would lose it from the digest and remove its worktree.
    const dirty = await dirtyPathsOrNull(agent.cwd);
    // Only archive as a no-op when the base is known and git could count: a failed read must not
    // hide a run that committed its work.
    const count = isSha(meta.base) ? await git(agent.cwd, ["rev-list", "--count", `${meta.base}..HEAD`]).catch(() => null) : null;
    const commits = count === null ? 0 : Number(count.trim()) || 0;
    if (dirty && !dirty.length && count !== null && !commits) {
      if (meta.workspaceId) await paseo.workspaces.archive(meta.workspaceId).catch((error: unknown) => console.error("Faro: schedule archive:", error));
      else await paseo.agents.ref(agent.id).archive().catch(() => undefined);
      return;
    }
    const run = await runCheck(agent.cwd).catch(() => null);
    const verdict = !run?.command ? "no check" : run.ok ? "check passes" : "check fails";
    await paseo.agents.ref(agent.id).setMetadata({
      [SCHEDULE_RESULT_META]: {
        at: new Date().toISOString(),
        commits,
        ...(dirty ? { dirty: dirty.length } : {}),
        verdict,
        excerpt: run && !run.ok ? failureExcerpt(run.output, 800) : null,
      },
    });
  }
}
