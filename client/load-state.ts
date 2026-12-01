/**
 * What you owe in review (8.1) and what happened while you were away (8.2a), without React, so the
 * tests can run it: lines to review and the time they take, a thread taken off the load by "Done
 * reviewing" until it changes again, the soft brake on Home's send, and the three lines of "Since
 * you looked". Lines come from each workspace's own diff stat, so nothing here runs git.
 */

// ── Review load ───────────────────────────────────────────────────────────────────────────────

/** About how many lines a person reviews in an hour, as the prototype counts. */
export const LINES_PER_HOUR = 400;
/** The soft brake starts at this many lines owed (Settings can move it, or turn it off). */
export const BRAKE_LINES = 600;

export type DiffStat = { additions: number; deletions: number };

/** A thread's change signature: the same while nothing new lands, so "Done reviewing" holds until it does. */
export const statKey = (stat: DiffStat | null | undefined): string => (stat ? `${stat.additions}:${stat.deletions}` : "");

/** Metadata on a thread's lead: the stat it was marked reviewed at. */
export const REVIEWED_META = "faro.reviewed";
export type Reviewed = { key: string; at: string };

export function readReviewed(metadata: Readonly<Record<string, unknown>> | null | undefined): Reviewed | null {
  const raw = metadata?.[REVIEWED_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { key?: unknown; at?: unknown };
  return typeof r.key === "string" && typeof r.at === "string" ? { key: r.key, at: r.at } : null;
}

/**
 * The lines a thread adds to your queue: its additions and deletions, none once you marked it
 * reviewed at this very stat. New changes change the stat and put it back.
 */
export function linesOwed(stat: DiffStat | null | undefined, reviewed: Reviewed | null): number {
  if (!stat) return 0;
  const lines = Math.max(0, stat.additions) + Math.max(0, stat.deletions);
  if (lines === 0) return 0;
  return reviewed && reviewed.key === statKey(stat) ? 0 : lines;
}

export type LoadThread = { id: string; workspaceKey: string; title: string; lines: number; since: string };
export type Load = { lines: number; threads: LoadThread[] };

/** The queue: threads with something to review, the oldest first (it is the one waiting longest). */
export function loadOf(threads: readonly LoadThread[]): Load {
  const owed = threads.filter((t) => t.lines > 0).sort((a, b) => a.since.localeCompare(b.since) || b.lines - a.lines);
  return { lines: owed.reduce((n, t) => n + t.lines, 0), threads: owed };
}

/** The time those lines take: "~25 min" under three quarters of an hour (in fives), else "~3 h" (in halves). */
export function reviewTime(lines: number): { text: "~{n} min" | "~{n} h"; n: number } {
  const h = lines / LINES_PER_HOUR;
  if (h < 0.75) return { text: "~{n} min", n: Math.max(5, Math.round(h * 12) * 5) };
  return { text: "~{n} h", n: Math.round(h * 2) / 2 };
}

/** Numbers as a person reads them: 1,240 (1.240 in Spanish), and 2.5 (2,5). */
export function groupDigits(n: number, lang: "en" | "es" = "en"): string {
  const [whole = "", frac] = String(n).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, lang === "es" ? "." : ",");
  return frac ? `${grouped}${lang === "es" ? "," : "."}${frac}` : grouped;
}

/** Minutes to answer what waits: a minute and a half each, as the prototype counts. */
export const answerMinutes = (n: number): number => Math.max(1, Math.round(n * 1.5));

// ── The soft brake on Home ────────────────────────────────────────────────────────────────────

/**
 * Whether Home offers to hold a new task: you owe at least `threshold` lines (0 turns the brake
 * off), and either you are writing something or this one is already set to wait.
 */
export function braking(s: { lines: number; threshold: number; typed: boolean; queueOn: boolean }): boolean {
  return s.threshold > 0 && s.lines >= s.threshold && (s.typed || s.queueOn);
}

/** Queued tasks start being offered once the load drops under the threshold. */
export const caughtUp = (lines: number, threshold: number): boolean => threshold > 0 && lines < threshold;

export type QueuedTask = { id: string; text: string; at: string; setup?: Record<string, unknown> };
export const QUEUE_MAX = 12;

/** One more task waiting. The newest goes last; past the cap the oldest drops. */
export function enqueueTask(queue: readonly QueuedTask[], task: QueuedTask): QueuedTask[] {
  return [...queue.filter((q) => q.id !== task.id), task].slice(-QUEUE_MAX);
}

export const dropTask = (queue: readonly QueuedTask[], id: string): QueuedTask[] => queue.filter((q) => q.id !== id);

// ── Since you looked ──────────────────────────────────────────────────────────────────────────

/** You count as back after this long away from a thread. */
export const AWAY_MS = 5 * 60_000;

/** When you last had a thread open, and its stat then, kept per device. */
export type Looked = { at: number; stat: DiffStat | null };

export type SinceInput = {
  looked: Looked | null;
  now: number;
  /** The thread's last activity, and its stat now. */
  activityAt: string;
  stat: DiffStat | null;
  /** The question it ended on, or what it asks permission for; null when nothing waits. */
  waits: string | null;
  failed: string | null;
  next: string | null;
  working: boolean;
};

export type Since = {
  /** How long you were away, in milliseconds. */
  away: number;
  /** Lines added and removed since, when both stats are known. */
  changed: { add: number; del: number } | null;
  /** The thread is still working, or finished (its last turn ended while you were away). */
  working: boolean;
  waits: string | null;
  failed: string | null;
  next: string | null;
};

/**
 * Three lines for a thread you come back to after 5 minutes or more, when something happened in
 * between: what changed, what waits on you, what comes next. Null when you were not away long, did
 * not look at it before, or nothing moved.
 */
export function sinceCue(s: SinceInput): Since | null {
  if (!s.looked) return null;
  const away = s.now - s.looked.at;
  if (away < AWAY_MS) return null;
  const moved = Date.parse(s.activityAt);
  if (!Number.isFinite(moved) || moved <= s.looked.at) return null;
  const changed = s.stat && s.looked.stat ? { add: Math.max(0, s.stat.additions - s.looked.stat.additions), del: Math.max(0, s.stat.deletions - s.looked.stat.deletions) } : null;
  return { away, changed: changed && (changed.add || changed.del) ? changed : null, working: s.working, waits: s.waits, failed: s.failed, next: s.next };
}

/** "under a minute", "12 min", "3 h": the time away, for a line of text. */
export function awayText(ms: number): { text: "under a minute" | "{n} min" | "{n} h"; n: number } {
  const s = Math.round(ms / 1000);
  if (s < 60) return { text: "under a minute", n: 0 };
  if (s < 3600) return { text: "{n} min", n: Math.round(s / 60) };
  return { text: "{n} h", n: Math.round(s / 3600) };
}
