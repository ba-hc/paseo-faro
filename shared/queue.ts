/** The follow-up queue on an agent's metadata, shared by the daemon and the composer. */
import { QUEUE_META } from "./contracts";

export const QUEUE_MAX = 3;
export type QueueState = { items: string[]; paused: string | null };

export function readQueue(metadata: Readonly<Record<string, unknown>> | null | undefined): QueueState {
  const raw = metadata?.[QUEUE_META] as Partial<QueueState> | null | undefined;
  const items = Array.isArray(raw?.items) ? raw.items.filter((x): x is string => typeof x === "string") : [];
  return { items: items.slice(0, QUEUE_MAX), paused: typeof raw?.paused === "string" ? raw.paused : null };
}

/** What a finished turn does to the queue. Pure, exported for tests. */
export function afterTurn(q: QueueState, outcome: "completed" | "failed" | "canceled", asks: boolean): { next: QueueState; send: string | null } {
  if (!q.items.length || q.paused) return { next: q, send: null };
  if (outcome === "failed") return { next: { ...q, paused: "The last turn failed." }, send: null };
  if (outcome === "canceled") return { next: { ...q, paused: "The last turn was stopped." }, send: null };
  if (asks) return { next: { ...q, paused: "It asked you something." }, send: null };
  const [first, ...rest] = q.items;
  return { next: { items: rest, paused: null }, send: first ?? null };
}

/** The metadata value for a queue: null clears it. */
export const queueValue = (q: QueueState): QueueState | null => (q.items.length || q.paused ? q : null);
