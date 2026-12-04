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

/** `items` with the one at `from` moved to `to`; out-of-range indexes leave it as it was. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  // NaN and 1.5 slip past the range checks and `splice` would read them as 0 and 1: not an index, no move.
  if (!Number.isInteger(from) || !Number.isInteger(to)) return [...items];
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items];
  const next = [...items];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it!);
  return next;
}

/** The metadata value for a queue: null clears it. A `kick` tag is dropped on every daemon write. */
export const queueValue = (q: QueueState): QueueState | null => (q.items.length || q.paused ? { items: q.items, paused: q.paused } : null);

/** The value a composer writes: the queue plus a one-off tag the daemon finds its agent by. */
export const kickedValue = (q: QueueState, kick: string): QueueState & { kick: string } => ({ items: q.items, paused: q.paused, kick });

/** The tag on an agent's queue, if a composer just wrote one. */
export function queueKick(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const raw = metadata?.[QUEUE_META] as { kick?: unknown } | null | undefined;
  return typeof raw?.kick === "string" ? raw.kick : null;
}
