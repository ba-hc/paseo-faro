/**
 * Group actions on the agent tree (Captain → workers → critics, council chair → seats, judge →
 * candidates). Paseo has no cancel, so "stop a subtree" archives it; "archive finished" keeps
 * whatever is still running or waiting on you.
 */
import type { PaseoApi } from "./paseo";
import { COUNCIL_META, SWARM_META } from "../shared/contracts";

type Node = { id: string; parent: string | null; status: string; pending: boolean; councilChair: string | null; swarm: string | null; judgeOf: string | null };

async function allAgents(paseo: PaseoApi): Promise<Node[]> {
  const out: Node[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const a of page.entries as Array<Record<string, unknown>>) {
      const agent = (a.agent ?? a) as { id: string; parentAgentId?: string | null; status?: string; pendingPermissions?: unknown[]; metadata?: Record<string, unknown> | null };
      const m = agent.metadata ?? {};
      out.push({
        id: agent.id,
        parent: agent.parentAgentId ?? null,
        status: agent.status ?? "idle",
        pending: (agent.pendingPermissions?.length ?? 0) > 0,
        councilChair: typeof m[COUNCIL_META.chair] === "string" ? (m[COUNCIL_META.chair] as string) : null,
        swarm: typeof m[SWARM_META.id] === "string" ? (m[SWARM_META.id] as string) : null,
        judgeOf: typeof m["faro.arena"] === "string" ? (m["faro.arena"] as string) : null,
      });
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

/** The root and everything under it, deepest first. Pure, exported for tests. */
export function subtree(nodes: readonly Node[], rootId: string): Node[] {
  const kids = new Map<string, Node[]>();
  const add = (parent: string, n: Node) => kids.set(parent, [...(kids.get(parent) ?? []), n]);
  for (const n of nodes) {
    if (n.parent) add(n.parent, n);
    // Council seats hang off their chair, arena candidates off their judge, when no parent links them.
    else if (n.councilChair && n.councilChair !== n.id) add(n.councilChair, n);
  }
  const root = nodes.find((n) => n.id === rootId);
  if (root?.judgeOf) for (const n of nodes) if (n.swarm === root.judgeOf && !n.parent) add(root.id, n);
  const order: Node[] = [];
  const seen = new Set<string>();
  const walk = (n: Node) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    for (const k of kids.get(n.id) ?? []) walk(k);
    order.push(n);
  };
  if (root) walk(root);
  return order;
}

export async function archiveTree(paseo: PaseoApi, rootId: string, finishedOnly: boolean): Promise<{ archived: number; kept: number }> {
  const nodes = subtree(await allAgents(paseo), rootId);
  if (!nodes.length) throw new Error("Agent not found.");
  let archived = 0;
  let kept = 0;
  for (const n of nodes) {
    const live = n.status === "running" || n.status === "initializing" || n.pending;
    if (finishedOnly && live) {
      kept++;
      continue;
    }
    try {
      await paseo.agents.ref(n.id).archive();
      archived++;
    } catch (error) {
      console.error("Faro: archive tree:", error);
      kept++;
    }
  }
  return { archived, kept };
}
