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

export function createRuntime(ctx: FaroContext, services: FaroServices) {
  // ── Threads: a card in the parent's chat, and a push when the whole swarm is done ──
  const threads = new Map<string, Map<string, ThreadState>>();
  const parentOf = new Map<string, string>();
  const titles = new Map<string, string>();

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
      return currentLanes(usableLanes(await readProviders(paseo), prefs))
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

  return { threads, parentOf, titles, stampCwd, workhorseNames, recoverOrphanBtw, services };
}
