/** 1.25 Swimlane: reads the host's agents and builds the 3-layer Gantt of orchestrated jobs (shared/swimlane.ts). */

import type { PaseoApi } from "./paseo";
import { SWIMLANE_RECENT_MAX, buildSwimlane, recentSwimlanes, type SwimlaneAgent, type SwimlaneSnapshot } from "../shared/swimlane";

/** Pages read at most: a swimlane is about recent jobs, not the whole history of a busy host. */
const MAX_PAGES = 5;

/** The host's agents (archived too: a finished job's workers are often archived), optionally one workspace's. */
async function listAgents(paseo: PaseoApi, workspaceId?: string): Promise<SwimlaneAgent[]> {
  const out: SwimlaneAgent[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries as Array<Record<string, unknown>>) {
      const agent = (entry.agent ?? entry) as SwimlaneAgent;
      if (!agent || typeof agent.id !== "string") continue;
      if (workspaceId && agent.workspaceId !== workspaceId) continue;
      out.push(agent);
    }
    const info = (page as { pageInfo?: { hasMore?: boolean; nextCursor?: string | null } }).pageInfo;
    const next = info?.hasMore ? (info.nextCursor ?? undefined) : undefined;
    cursor = next && next !== cursor ? next : undefined;
  } while (cursor && ++pages < MAX_PAGES);
  return out;
}

/** One job's swimlane (`rootId`, or the newest) and the recent ones. */
export async function readSwimlane(
  paseo: PaseoApi,
  input: { workspaceId?: string; rootId?: string },
  now = Date.now(),
): Promise<{ snapshot: SwimlaneSnapshot | null; recent: SwimlaneSnapshot[] }> {
  const agents = await listAgents(paseo, input.workspaceId);
  return { snapshot: buildSwimlane(agents, now, input.rootId ?? null), recent: recentSwimlanes(agents, now, SWIMLANE_RECENT_MAX) };
}
