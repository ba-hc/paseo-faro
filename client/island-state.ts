/**
 * The status companion's rules (6.1 to 6.4), without React: what its summary says, when it shows,
 * and how events arrive in it one at a time instead of as toasts: they queue, three finishes
 * merge into one line, "+N" waits behind the one on show, and a hold keeps one up while you read.
 */
import type { IslandMode } from "../shared/attention";

// ── The summary ───────────────────────────────────────────────────────────────────────────────

export type Counts = { needs: number; working: number; reviewLines: number };

/** A line of the summary as an English template for `t()` and its numbers. */
export type Line = { text: string; vars?: Record<string, string | number> };

/**
 * "2 need you · 1 working", "3 working", or "All quiet", then "· 1,240 lines to review" when you
 * owe some. Returned as parts so the screen can translate and style each.
 */
export function summaryParts(c: Counts, grouped: (n: number) => string = String): Line[] {
  const parts: Line[] = [];
  if (c.needs > 0) {
    parts.push(c.needs === 1 ? { text: "1 needs you" } : { text: "{n} need you", vars: { n: c.needs } });
    if (c.working > 0) parts.push({ text: "{n} working", vars: { n: c.working } });
  } else if (c.working > 0) parts.push({ text: "{n} working", vars: { n: c.working } });
  else parts.push({ text: "All quiet" });
  if (c.reviewLines > 0) parts.push({ text: "{n} lines to review", vars: { n: grouped(c.reviewLines) } });
  return parts;
}

/** What the glyph at its left says: something needs you (red when a failure leads), something works, or it is quiet. */
export function summaryGlyph(c: { needs: number; failedFirst: boolean; working: number }): "wait" | "bad" | "run" | "calm" {
  if (c.needs > 0) return c.failedFirst ? "bad" : "wait";
  return c.working > 0 ? "run" : "calm";
}

// ── Whether it shows ──────────────────────────────────────────────────────────────────────────

/**
 * Whether the island is on screen. `present`: a workspace header is where it would sit (a screen of
 * Faro's own has none, and Mission already shows all of it). Off never shows; "when needed" shows
 * while something needs you or an event is on; "always" shows always. An event shows even on a
 * quiet day, because that is what "arrives in the island" means.
 */
export function islandShows(s: { mode: IslandMode; present: boolean; needs: number; event: boolean }): boolean {
  if (s.mode === "off" || !s.present) return false;
  if (s.event) return true;
  return s.mode === "always" || s.needs > 0;
}

/**
 * Whether a finish or a question goes to the island rather than a toast: the island is on, and it
 * would be on screen. Otherwise the toast speaks as it always did, so a notice is never lost.
 */
export const takesEvents = (s: { mode: IslandMode; present: boolean }): boolean => s.mode !== "off" && s.present;

// ── Events, one at a time ─────────────────────────────────────────────────────────────────────

export type IslandEvent = {
  id: string;
  kind: "ask" | "done" | "ok" | "since";
  /** An English template for `t()`; `vars` fills it. */
  title: string;
  vars?: Record<string, string | number>;
  body?: string | null;
  /** The thread it is about, to open it. */
  agentId?: string | null;
  /** A merged finish stands for this many. */
  count?: number;
  /** How long it stays, in ms (default 5.2 s, at most 9 s). */
  ttl?: number;
};

export type Queue = { current: IslandEvent | null; waiting: readonly IslandEvent[]; held: boolean };
export const EMPTY: Queue = { current: null, waiting: [], held: false };

const DEFAULT_TTL = 5_200;
const MAX_TTL = 9_000;
/** More than two waiting, and three or more of them finishes: they become one line. */
const MERGE_OVER = 2;

export const dwell = (e: IslandEvent): number => Math.min(e.ttl ?? DEFAULT_TTL, MAX_TTL);

/** The finishes waiting behind the current event, merged into one when there are three or more. */
export function mergeDone(waiting: readonly IslandEvent[]): IslandEvent[] {
  if (waiting.length <= MERGE_OVER) return [...waiting];
  const done = waiting.filter((e) => e.kind === "done");
  if (done.length <= 2) return [...waiting];
  const total = done.reduce((n, e) => n + (e.count ?? 1), 0);
  const merged: IslandEvent = {
    id: `merged:${done[0]!.id}`,
    kind: "done",
    title: "{n} threads finished",
    vars: { n: total },
    body: done.map((e) => e.body ?? e.title).join(" · "),
    count: total,
  };
  return [...waiting.filter((e) => e.kind !== "done"), merged];
}

/** An event arrives: it goes on show if nothing is, else it waits (merging finishes). A held event stays. */
export function enqueue(q: Queue, event: IslandEvent): Queue {
  if (q.waiting.some((e) => e.id === event.id) || q.current?.id === event.id) return q;
  if (!q.current) return { ...q, current: event };
  return { ...q, waiting: mergeDone([...q.waiting, event]) };
}

/** The current event's time is up (or it was dismissed): the next one comes on, or the summary returns. */
export function advance(q: Queue): Queue {
  const [next, ...rest] = q.waiting;
  return { current: next ?? null, waiting: rest, held: false };
}

/** Hovering or focusing the island holds the event on show; leaving lets its clock go on. */
export const hold = (q: Queue, held: boolean): Queue => (q.held === held ? q : { ...q, held });

/** "+N" for the events waiting behind the one on show, or null. */
export const behind = (q: Queue): number | null => (q.current && q.waiting.length ? q.waiting.length : null);

/** An event's title for a header button: short enough to sit beside the title. */
export function clip(text: string, max = 34): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
