/**
 * Follow-up queue: up to three messages that wait for the agent's turn to end well. When a turn
 * completes without asking you anything, the first one goes; a question or a failed turn pauses
 * the queue until you resume it. Stored on the agent's metadata, so every device sees it.
 */
import type { PaseoApi } from "./paseo";
import { QUEUE_META } from "../shared/contracts";
import { QUEUE_MAX, afterTurn, queueValue, readQueue, type QueueState } from "../shared/queue";

export { afterTurn, readQueue };

async function write(paseo: PaseoApi, agentId: string, q: QueueState): Promise<void> {
  await paseo.agents.ref(agentId).setMetadata({ [QUEUE_META]: queueValue(q) });
}

export async function queueAct(
  paseo: PaseoApi,
  input: { agentId: string; action: "add" | "remove" | "clear" | "resume" | "read"; text?: string; index?: number },
): Promise<QueueState> {
  const handle = paseo.agents.ref(input.agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  let q = readQueue(snap.metadata as Record<string, unknown> | null);
  if (input.action === "read") return q;
  if (input.action === "add") {
    const text = input.text?.trim();
    if (!text) throw new Error("Nothing to queue.");
    if (q.items.length >= QUEUE_MAX) throw new Error(`The queue holds ${QUEUE_MAX} messages.`);
    q = { ...q, items: [...q.items, text] };
    // An idle agent has no turn to wait for: the message goes now.
    if (snap.status !== "running" && !q.paused && q.items.length === 1) {
      await handle.send(text);
      q = { ...q, items: [] };
    }
  } else if (input.action === "remove") {
    q = { ...q, items: q.items.filter((_, i) => i !== input.index) };
  } else if (input.action === "clear") {
    q = { items: [], paused: null };
  } else if (input.action === "resume") {
    q = { ...q, paused: null };
    if (snap.status !== "running" && q.items.length) {
      const [first, ...rest] = q.items;
      await handle.send(first!);
      q = { items: rest, paused: null };
    }
  }
  await write(paseo, input.agentId, q);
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
