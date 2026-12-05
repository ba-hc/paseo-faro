/** Runtime state shared by hooks: thread cards, cwd stamps, workhorse names and boot cleanup. */

import { isAbsolute } from "node:path";
import type { FaroValues } from "../../shared/contracts";
import { CWD_META, ROLE_BTW } from "../../shared/contracts";
import { currentLanes, horseEffort, isWorkhorse, usableLanes } from "../../shared/router";
import { prefsOf, readProviders } from "../fleet";
import type { PaseoApi } from "../paseo";
import type { FaroContext } from "./context";
import type { FaroServices } from "./services";

export type ThreadState = "running" | "done" | "failed";

export type FaroRuntime = ReturnType<typeof createRuntime>;

/** 1.25: per-agent entries the runtime keeps at most; archive prunes them sooner. */
export const RUNTIME_AGENTS_MAX = 5_000;

/**
 * A Map that never holds more than `max` keys: a set moves its key to the end, and past the cap the
 * oldest goes first. Same API as Map, so hooks that `get`/`set`/`delete` it are unchanged (24/7: a
 * daemon that sees thousands of agents keeps a fixed footprint even if an archive hook is missed).
 */
export class BoundedMap<K, V> extends Map<K, V> {
  readonly max: number;
  constructor(max: number) {
    super();
    this.max = Math.max(1, Math.floor(max));
  }
  set(key: K, value: V): this {
    if (this.max !== undefined && super.has(key)) super.delete(key);
    super.set(key, value);
    if (this.max !== undefined) while (this.size > this.max) super.delete(this.keys().next().value as K);
    return this;
  }
}

/** A Set with the same cap: an add moves the value to the end, the oldest goes past `max`. */
export class BoundedSet<V> extends Set<V> {
  readonly max: number;
  constructor(max: number) {
    super();
    this.max = Math.max(1, Math.floor(max));
  }
  add(value: V): this {
    if (this.max !== undefined && super.has(value)) super.delete(value);
    super.add(value);
    if (this.max !== undefined) while (this.size > this.max) super.delete(this.values().next().value as V);
    return this;
  }
}

export function createRuntime(ctx: FaroContext, services: FaroServices) {
  // ── Threads: a card in the parent's chat, and a push when the whole swarm is done ──
  // 1.25: every per-agent map is capped (BoundedMap/BoundedSet) and pruned on archive.
  const threads = new BoundedMap<string, Map<string, ThreadState>>(RUNTIME_AGENTS_MAX);
  const parentOf = new BoundedMap<string, string>(RUNTIME_AGENTS_MAX);
  const titles = new BoundedMap<string, string>(RUNTIME_AGENTS_MAX);
  // 1.24: when each agent's last turn ended, so a session reopened within five minutes keeps the
  // 5-minute prompt cache (claudeEnv's idleMinutes). Pruned on archive.
  const lastTurnAt = new BoundedMap<string, number>(RUNTIME_AGENTS_MAX);
  // 1.24: leads whose checks track was already decided: turns 2..N never refresh the agent again.
  const checksEvaluated = new BoundedSet<string>(RUNTIME_AGENTS_MAX);
  // A question is closed once per turn id, even if the hook fires twice for the same turn.
  const closedQuestionFor = new BoundedMap<string, string | null>(RUNTIME_AGENTS_MAX);
  // 1.24: `git rev-list --count` per folder. Once a repo has two commits it always will, so it is
  // never asked again; a younger one is asked again after a minute. Bounded.
  const commitCounts = new BoundedMap<string, { count: number; at: number }>(500);
  const COMMIT_COUNTS_MAX = 500;

  /** Notes that an agent's turn just ended (bounded: the oldest entry goes first). */
  function turnEnded(agentId: string, at = Date.now()): void {
    lastTurnAt.set(agentId, at);
  }

  /** Minutes since this agent's last turn ended: 0 for a new session, undefined when Faro never saw one. */
  function idleMinutes(agentId: string, fresh: boolean, now = Date.now()): number | undefined {
    if (fresh) return 0;
    const last = lastTurnAt.get(agentId);
    return last === undefined ? undefined : Math.max(0, (now - last) / 60_000);
  }

  /** A folder's commit count, capped at 2, read once for a deep repo. */
  async function commitCount(cwd: string, read: () => Promise<number>): Promise<number> {
    const hit = commitCounts.get(cwd);
    if (hit && (hit.count >= 2 || Date.now() - hit.at < 60_000)) return hit.count;
    const count = await read();
    commitCounts.delete(cwd);
    commitCounts.set(cwd, { count, at: Date.now() });
    if (commitCounts.size > COMMIT_COUNTS_MAX) commitCounts.delete(commitCounts.keys().next().value as string);
    return count;
  }

  /** Every per-agent entry the hooks keep, for the archive hook. */
  function forgetAgent(agentId: string): void {
    titles.delete(agentId);
    lastTurnAt.delete(agentId);
    checksEvaluated.delete(agentId);
    closedQuestionFor.delete(agentId);
    parentOf.delete(agentId);
    threads.delete(agentId);
    for (const siblings of threads.values()) siblings.delete(agentId);
  }

  /** Sizes of every per-agent map, for tests and diagnostics. */
  function sizes(): Record<"threads" | "parentOf" | "titles" | "lastTurnAt" | "checksEvaluated" | "closedQuestionFor" | "commitCounts", number> {
    return {
      threads: threads.size,
      parentOf: parentOf.size,
      titles: titles.size,
      lastTurnAt: lastTurnAt.size,
      checksEvaluated: checksEvaluated.size,
      closedQuestionFor: closedQuestionFor.size,
      commitCounts: commitCounts.size,
    };
  }

  /** The composer has no cwd; the folder on the agent's metadata lets Tools find its repo. */
  function stampCwd(paseo: PaseoApi, agent: { id: string; cwd?: string | null; metadata?: Record<string, unknown> | null; background?: boolean }): void {
    if (agent.background || !agent.cwd || !isAbsolute(agent.cwd) || agent.metadata?.[CWD_META] === agent.cwd) return;
    void paseo.agents
      .ref(agent.id)
      .setMetadata({ [CWD_META]: agent.cwd })
      .catch(() => undefined);
  }

  /** "Sonnet 5.5 (Claude)" for each workhorse the host can run now, newest of each family. */
  async function workhorseNames(paseo: PaseoApi, current: FaroValues | null): Promise<string[]> {
    try {
      const prefs = prefsOf(current);
      // Models only, no quotas: a new agent's prompt never waits for the daemon's slow usage read.
      return currentLanes(usableLanes(await readProviders(paseo), prefs), prefs.workhorses)
        .filter((l) => isWorkhorse(l, prefs.workhorses))
        .map((l) => {
          const effort = horseEffort(l, prefs.workhorses);
          return `${l.modelLabel ?? l.model ?? l.key} (${l.providerLabel}${effort ? `, ${effort} effort` : ""})`;
        });
    } catch {
      return [];
    }
  }

  let btwRecovered = false;
  /**
   * Helpers a previous daemon left behind: hidden, with no panel that could close them and no
   * idle timer in this process. Archived once, when the first API reaches Faro at boot.
   */
  async function recoverOrphanBtw(paseo: PaseoApi): Promise<void> {
    if (btwRecovered) return;
    btwRecovered = true;
    try {
      if (typeof paseo.agents.list !== "function") return;
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of page.entries as Array<Record<string, unknown>>) {
          const a = (entry.agent ?? entry) as { id: string; archivedAt?: string | null; metadata?: Record<string, unknown> | null };
          if (!a?.id || a.archivedAt || a.metadata?.["faro.role"] !== ROLE_BTW) continue;
          await paseo.agents.ref(a.id).archive().catch(() => undefined);
        }
        const next = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
        cursor = next && next !== cursor ? next : undefined;
      } while (cursor);
    } catch (error) {
      console.error("Faro: side chat helpers:", error);
    }
  }

  // The first API warms routing and the boot connection; orphan side chats are housekeeping.
  ctx.onWarm((paseo) => {
    void recoverOrphanBtw(paseo);
  });

  return {
    threads,
    parentOf,
    titles,
    lastTurnAt,
    checksEvaluated,
    closedQuestionFor,
    turnEnded,
    idleMinutes,
    commitCount,
    forgetAgent,
    sizes,
    stampCwd,
    workhorseNames,
    recoverOrphanBtw,
    services,
  };
}
