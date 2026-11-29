/**
 * Follow-up queue: up to three messages that wait for the agent's turn to end well. When a turn
 * completes without asking you anything, the first one goes; a question or a failed turn pauses
 * the queue until you resume it. Stored on the agent's metadata, so every device sees it.
 */
import type { PaseoApi } from "./paseo";
import { QUEUE_META } from "../shared/contracts";
import { QUEUE_MAX, afterTurn, moveItem, queueKick, queueValue, readQueue, type QueueState } from "../shared/queue";

export { afterTurn, readQueue };

async function write(paseo: PaseoApi, agentId: string, q: QueueState): Promise<void> {
  await paseo.agents.ref(agentId).setMetadata({ [QUEUE_META]: queueValue(q) });
}

/** No turn under way, so nothing will end and send the next message. */
const idle = (status: string | undefined) => status !== "running" && status !== "initializing";

/** The agent whose queue carries `kick`, the tag a composer writes since it can't name its agent. */
export async function agentByKick(paseo: PaseoApi, kick: string): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const e of page.entries as Array<Record<string, unknown>>) {
      const a = (e.agent ?? e) as { id: string; metadata?: Record<string, unknown> | null };
      if (queueKick(a.metadata) === kick) return a.id;
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return null;
}

export async function queueAct(
  paseo: PaseoApi,
  input: { agentId?: string; action: "add" | "remove" | "clear" | "resume" | "read" | "move" | "kick"; text?: string; index?: number; to?: number; kick?: string },
): Promise<QueueState> {
  const agentId = input.agentId ?? (input.action === "kick" && input.kick ? await agentByKick(paseo, input.kick) : null);
  if (!agentId) throw new Error(input.action === "kick" ? "The queue's agent wasn't found." : "Which agent?");
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  let q = readQueue(snap.metadata as Record<string, unknown> | null);
  if (input.action === "read") return q;
  if (input.action === "kick") {
    // Written by the composer a moment ago: send now if nothing will end a turn to send it.
    if (idle(snap.status) && !q.paused && q.items.length) {
      const [first, ...rest] = q.items;
      await handle.send(first!);
      q = { ...q, items: rest };
    }
  } else if (input.action === "add") {
    const text = input.text?.trim();
    if (!text) throw new Error("Nothing to queue.");
    if (q.items.length >= QUEUE_MAX) throw new Error(`The queue holds ${QUEUE_MAX} messages.`);
    q = { ...q, items: [...q.items, text] };
    // An idle agent has no turn to wait for: the first message goes now (one left behind earlier
    // goes before the new one).
    if (idle(snap.status) && !q.paused) {
      const [first, ...rest] = q.items;
      await handle.send(first!);
      q = { ...q, items: rest };
    }
  } else if (input.action === "remove") {
    q = { ...q, items: q.items.filter((_, i) => i !== input.index) };
  } else if (input.action === "move") {
    q = { ...q, items: moveItem(q.items, input.index ?? -1, input.to ?? -1) };
  } else if (input.action === "clear") {
    q = { items: [], paused: null };
  } else if (input.action === "resume") {
    q = { ...q, paused: null };
    if (idle(snap.status) && q.items.length) {
      const [first, ...rest] = q.items;
      await handle.send(first!);
      q = { items: rest, paused: null };
    }
  }
  await write(paseo, agentId, q);
  return q;
}

/** From `agent.turn.after`. */
export async function onQueueTurn(
  paseo: PaseoApi,
  agent: { id: string; metadata?: Readonly<Record<string, unknown>> | null },
  outcome: "completed" | "failed" | "canceled",
  asks: boolean,
): Promise<void> {
  const q = readQueue(agent.metadata ?? null);
  if (!q.items.length || q.paused) return;
  const { next, send } = afterTurn(q, outcome, asks);
  await write(paseo, agent.id, next);
  if (send) await paseo.agents.ref(agent.id).send(send);
}
