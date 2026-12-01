/**
 * A working thread that has said nothing for a minute (3.8): "No output for 1:05" with a Nudge,
 * on the sidebar's rows and the peek (never inside Paseo's own transcript). A tool that runs a
 * long time on purpose (npm test) or a background shell is not a stall: those read as "running
 * `npm test` 2:10" and never offer a Nudge. Pure, so the tests can run it.
 */

/** Silence this long, with nothing running, reads as stuck. */
export const STALL_AFTER_S = 60;
/** What a Nudge sends: a steer, so it joins at the next step instead of interrupting. */
export const NUDGE_TEXT = "Status? If you're stuck, say what blocks you.";
/** A second Nudge waits this long after the first. */
export const NUDGE_GAP_MS = 60_000;

export type Stall =
  /** Nothing new for `secs`, and nothing running that explains it. */
  | { kind: "stuck"; secs: number }
  /** A tool runs; this is how long it has. */
  | { kind: "running"; text: string; secs: number }
  /** A shell or monitor the agent left running; the turn waits on it. */
  | { kind: "background"; n: number };

export type StallInput = {
  working: boolean;
  /** Faro knows what this thread is doing (its pulse arrived). A row without that says nothing. */
  known: boolean;
  lastOutputAt: string | null;
  tool: string | null;
  toolSince: string | null;
  backgroundWork: number;
  now: number;
};

const secsSince = (iso: string | null, now: number): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : null;
};

export function stallOf(s: StallInput): Stall | null {
  if (!s.working || !s.known) return null;
  if (s.tool) return { kind: "running", text: s.tool, secs: secsSince(s.toolSince ?? s.lastOutputAt, s.now) ?? 0 };
  if (s.backgroundWork > 0) return { kind: "background", n: s.backgroundWork };
  const quiet = secsSince(s.lastOutputAt, s.now);
  return quiet !== null && quiet >= STALL_AFTER_S ? { kind: "stuck", secs: quiet } : null;
}

/** 65 → "1:05", 3725 → "62:05": minutes can pass an hour, as on the step clock. */
export function mmss(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const canNudge = (lastAt: number, now: number): boolean => now - lastAt >= NUDGE_GAP_MS;
