/**
 * Follow-up queue: up to three messages that wait for the agent's turn to end well. When a turn
 * completes without asking you anything, the first one goes; a question or a failed turn pauses
 * the queue until you resume it. Stored on the agent's metadata, so every device sees it.
 *
 * Two paths send from it: the composer's RPC (an agent with no turn under way gets the message
 * now) and the turn-end hook. Per agent they run one at a time and read fresh metadata, and the
 * RPC holds off while a turn-end hook for that agent is still on its way, so a message is never
 * sent twice and a newer one is never written over.
 */
import type { PaseoApi } from "./paseo";
import { QUEUE_META } from "../shared/contracts";
import { QUEUE_MAX, afterTurn, kickedValue, moveItem, queueKick, queueValue, readQueue, type QueueState } from "../shared/queue";
import { budgetStopped } from "../shared/turns";

export { afterTurn, readQueue };

/** Writes the queue; a composer's kick tag still waiting for its RPC is kept, so the RPC finds its agent. */
async function write(paseo: PaseoApi, agentId: string, q: QueueState, kick: string | null = null): Promise<void> {
  const value = kick && (q.items.length || q.paused) ? kickedValue(q, kick) : queueValue(q);
  await paseo.agents.ref(agentId).setMetadata({ [QUEUE_META]: value });
}

/** No turn under way, so nothing will end and send the next message. */
const idle = (status: string | undefined) => status !== "running" && status !== "initializing";

/** One queue operation at a time per agent. */
const chains = new Map<string, Promise<unknown>>();
function serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
  const run = (chains.get(agentId) ?? Promise.resolve()).then(job, job);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  chains.set(agentId, tail);
  void tail.then(() => {
    if (chains.get(agentId) === tail) chains.delete(agentId);
  });
  return run;
}

/**
 * Agents whose turn just ended and whose turn-end hook hasn't reached the queue yet (it reads the
 * timeline first). The hook will send; the RPC only writes meanwhile. Expires on its own in case
 * the hook never gets there.
 */
const ending = new Map<string, ReturnType<typeof setTimeout>>();
const ENDING_MAX_MS = 30_000;

export function markTurnEnding(agentId: string): void {
  const old = ending.get(agentId);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => ending.delete(agentId), ENDING_MAX_MS);
  (timer as { unref?: () => void }).unref?.();
  ending.set(agentId, timer);
}

export function clearTurnEnding(agentId: string): void {
  const timer = ending.get(agentId);
  if (timer) clearTimeout(timer);
  ending.delete(agentId);
}

/** When the queue last sent to an agent: its status can lag a moment behind the new turn. */
const sentAt = new Map<string, number>();
const SEND_SETTLE_MS = 8_000;

function canSend(agentId: string, status: string | undefined, now = Date.now()): boolean {
  const at = sentAt.get(agentId);
  // The settle window is short: a timestamp older than it can be forgotten, so the map can't grow
  // with every agent the daemon has ever sent a queued message to.
  if (at !== undefined && now - at > SEND_SETTLE_MS) sentAt.delete(agentId);
  return idle(status) && !ending.has(agentId) && now - (at ?? 0) > SEND_SETTLE_MS;
}

async function sendFirst(paseo: PaseoApi, agentId: string, q: QueueState): Promise<QueueState> {
  const [first, ...rest] = q.items;
  await paseo.agents.ref(agentId).send(first!);
  sentAt.set(agentId, Date.now());
  return { ...q, items: rest };
}

const sameItems = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Puts the first message back after a failed turn-end send. A composer writes the queue directly,
 * so the daemon re-reads it first: if something newer landed meanwhile, the failed message goes in
 * front of it instead of writing the old queue over the top.
 */
async function restoreFirst(paseo: PaseoApi, agentId: string, before: QueueState, after: QueueState, sent: string): Promise<void> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh().catch(() => null);
  const snap = handle.current();
  if (!snap) return;
  if (snap.archivedAt) {
    forgetQueue(agentId);
    return;
  }
  const metadata = (snap.metadata ?? null) as Record<string, unknown> | null;
  const current = readQueue(metadata);
  const untouched = sameItems(current.items, before.items) || sameItems(current.items, after.items);
  const items = untouched ? before.items : current.items.includes(sent) ? current.items : [sent, ...current.items];
  await write(paseo, agentId, { items: items.slice(0, QUEUE_MAX), paused: current.paused }, queueKick(metadata)).catch(() => undefined);
}

/**
 * The queue held back only because the last send was a moment ago: look again once its status has
 * caught up. A turn still running then is left to its turn-end hook.
 */
const drains = new Map<string, ReturnType<typeof setTimeout>>();

/** Drops an archived agent's queue bookkeeping, so no timer or entry outlives it. */
export function forgetQueue(agentId: string): void {
  clearTurnEnding(agentId);
  const drain = drains.get(agentId);
  if (drain) clearTimeout(drain);
  drains.delete(agentId);
  sentAt.delete(agentId);
}

function drainLater(paseo: PaseoApi, agentId: string): void {
  const wait = SEND_SETTLE_MS - (Date.now() - (sentAt.get(agentId) ?? 0)) + 250;
  if (wait <= 0 || drains.has(agentId)) return;
  const timer = setTimeout(() => {
    drains.delete(agentId);
    void serial(agentId, async () => {
      const handle = paseo.agents.ref(agentId);
      await handle.refresh();
      const snap = handle.current();
      if (!snap) return;
      if (snap.archivedAt) {
        forgetQueue(agentId);
        return;
      }
      const metadata = snap.metadata as Record<string, unknown> | null;
      const q = readQueue(metadata);
      if (q.paused || !q.items.length || !canSend(agentId, snap.status)) return;
      await write(paseo, agentId, await sendFirst(paseo, agentId, q), queueKick(metadata));
    }).catch((error) => console.error("Faro: queue:", error));
  }, wait);
  (timer as { unref?: () => void }).unref?.();
  drains.set(agentId, timer);
}

/** Sends the first message if nothing will end a turn to send it; else leaves it queued. */
async function sendIfFree(paseo: PaseoApi, agentId: string, status: string | undefined, q: QueueState): Promise<QueueState> {
  if (q.paused || !q.items.length) return q;
  if (canSend(agentId, status)) return sendFirst(paseo, agentId, q);
  if (idle(status) && !ending.has(agentId)) drainLater(paseo, agentId);
  return q;
}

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
  return serial(agentId, async () => {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    let q = readQueue(snap.metadata as Record<string, unknown> | null);
    if (snap.archivedAt) {
      // An archived thread can still be read by a stale window, but nothing may be sent from it or
      // leave a turn-ending marker waiting behind.
      forgetQueue(agentId);
      if (input.action === "read") return q;
      throw new Error("This agent is archived.");
    }
    if (input.action === "read") return q;
    if (input.action === "kick") {
      // Written by the composer a moment ago: send now if nothing will end a turn to send it.
      q = await sendIfFree(paseo, agentId, snap.status, q);
    } else if (input.action === "add") {
      const text = input.text?.trim();
      if (!text) throw new Error("Nothing to queue.");
      if (q.items.length >= QUEUE_MAX) throw new Error(`The queue holds ${QUEUE_MAX} messages.`);
      q = { ...q, items: [...q.items, text] };
      // An idle agent has no turn to wait for: the first message goes now (one left behind earlier
      // goes before the new one).
      q = await sendIfFree(paseo, agentId, snap.status, q);
    } else if (input.action === "remove") {
      q = { ...q, items: q.items.filter((_, i) => i !== input.index) };
    } else if (input.action === "move") {
      q = { ...q, items: moveItem(q.items, input.index ?? -1, input.to ?? -1) };
    } else if (input.action === "clear") {
      q = { items: [], paused: null };
    } else if (input.action === "resume") {
      q = { ...q, paused: null };
      q = await sendIfFree(paseo, agentId, snap.status, q);
    }
    await write(paseo, agentId, q);
    return q;
  });
}

/**
 * From `agent.turn.after`, once the turn is read. Works from the agent's metadata as it is now,
 * not as the hook saw it: the composer may have queued (or the RPC sent) in between.
 */
export async function onQueueTurn(
  paseo: PaseoApi,
  agent: { id: string; metadata?: Readonly<Record<string, unknown>> | null },
  outcome: "completed" | "failed" | "canceled",
  asks: boolean,
): Promise<void> {
  return serial(agent.id, async () => {
    try {
      const handle = paseo.agents.ref(agent.id);
      await handle.refresh();
      const snap = handle.current();
      if (!snap) return;
      if (snap.archivedAt) {
        forgetQueue(agent.id);
        return;
      }
      const metadata = (snap.metadata ?? agent.metadata ?? null) as Record<string, unknown> | null;
      const q = readQueue(metadata);
      if (!q.items.length || q.paused) return;
      // A mission stopped at its budget sends nothing more on its own.
      if (budgetStopped(metadata)) return;
      // Something already started a new turn (the RPC, or you): the next turn end sends.
      if (!idle(snap.status)) return;
      const { next, send } = afterTurn(q, outcome, asks);
      const kick = queueKick(metadata);
      if (!send) {
        await write(paseo, agent.id, next, kick);
        return;
      }
      // The queue sent a moment ago and the status may not show that turn yet: look again shortly.
      const sent = sentAt.get(agent.id);
      if (sent !== undefined && Date.now() - sent <= SEND_SETTLE_MS) {
        drainLater(paseo, agent.id);
        return;
      }
      // Take it off the queue for delivery, then put it back if the send failed: a failed send must
      // not take the message with it, and a message that did go is never sent a second time.
      await write(paseo, agent.id, next, kick);
      try {
        await handle.send(send);
      } catch (error) {
        await restoreFirst(paseo, agent.id, q, next, send);
        throw error;
      }
      sentAt.set(agent.id, Date.now());
    } finally {
      clearTurnEnding(agent.id);
    }
  });
}
