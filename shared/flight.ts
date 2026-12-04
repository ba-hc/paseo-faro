/**
 * Flight class (1.24): how a task should fly before any model is picked. A small, one-file change
 * goes solo; a coupled change across a handful of files gets an oracle (one model, a second opinion
 * on the plan); a multi-file build with checks gets an orchestrator; a large decomposable spec (or
 * one you asked to swarm) becomes a swarm. Each class also carries a thinking ceiling, raised one
 * step on a retry, so a cheap first try never burns the top effort.
 *
 * Pure: no `node:*`, no model calls.
 */

export type FlightMode = "solo" | "oracle" | "orchestrator" | "swarm";
export type ThinkingCeiling = "low" | "medium" | "high" | "xhigh";

export type FlightInput = {
  /** Size of the spec or prompt, in bytes. */
  specBytes: number;
  /** The router's task kind ("plan", "build", "debug", …), when known. */
  kind?: string | null;
  /** Files the task is expected to touch. */
  touchedFiles?: number;
  /** How fragile the touched area is (0..1, higher is more fragile). */
  fragileScore?: number;
  /** 1 for the first try, 2 and up for retries. */
  attempt?: number;
  /** A mode you asked for: "solo", "oracle", "orchestrator", "swarm" or "hive". */
  explicitMode?: string | null;
};

export type Flight = { mode: FlightMode; thinkingCeiling: ThinkingCeiling; reason: string };

/** Up to this many bytes and one file, a spec is small. */
export const SOLO_MAX_BYTES = 1700;
/** More files than this and the work is split into a swarm. */
export const SWARM_MIN_FILES = 7;
/** A spec this large is multi-file work even when no file count is known. */
const LARGE_SPEC_BYTES = 6000;
/** Kinds whose work ends in a build and a check. */
const CHECKED_KINDS = new Set(["build", "plan", "debug", "ui"]);

const n = (v: number | undefined | null, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

export function classifyFlight(input: FlightInput): Flight {
  const bytes = Math.max(0, n(input.specBytes, 0));
  const attempt = Math.max(1, Math.floor(n(input.attempt, 1)));
  const retry = attempt >= 2;
  const kind = (input.kind ?? "").toLowerCase();
  const plan = kind === "plan";
  const explicit = (input.explicitMode ?? "").trim().toLowerCase() || null;
  const files = input.touchedFiles;
  const fragile = Math.min(1, Math.max(0, n(input.fragileScore, 0)));

  const swarm = (reason: string): Flight => ({ mode: "swarm", thinkingCeiling: plan || retry ? "xhigh" : "medium", reason });
  const orchestrator = (reason: string): Flight => ({ mode: "orchestrator", thinkingCeiling: plan || retry ? "xhigh" : "high", reason });
  const oracle = (reason: string): Flight => ({ mode: "oracle", thinkingCeiling: plan || retry ? "xhigh" : "high", reason });
  const solo = (reason: string): Flight => ({ mode: "solo", thinkingCeiling: retry ? "high" : "medium", reason });

  if (explicit === "swarm" || explicit === "hive") return swarm(`you asked for a ${explicit}`);
  if (n(files, 0) >= SWARM_MIN_FILES) return swarm(`${files} files: split into parallel steps`);
  if (explicit === "orchestrator") return orchestrator("you asked for an orchestrator");
  if (explicit === "oracle") return oracle("you asked for an oracle");
  if (explicit === "solo") return solo("you asked for a single agent");

  const fileCount = n(files, 1);
  if (bytes <= SOLO_MAX_BYTES && fileCount <= 1) {
    // A fragile spot gets a second opinion even when the change is small.
    if (fragile >= 0.7) return oracle("a small change in a fragile spot: a second opinion first");
    return solo(retry ? "a small change, retried: one agent, more thinking" : "a small, one-file change: one agent");
  }
  const multi = fileCount >= 4 || bytes > LARGE_SPEC_BYTES;
  if (multi && (CHECKED_KINDS.has(kind) || !kind)) return orchestrator(`${fileCount > 1 ? `${fileCount} files` : `a ${Math.round(bytes / 1000)} KB spec`} with a build and checks: one lead, helpers for checks`);
  return oracle(fileCount > 1 ? `${fileCount} coupled files: one model with a second opinion` : "a medium spec: one model with a second opinion");
}

/** Effort ids from least to most; anything not listed is unknown and never picked. */
const EFFORT_RANK: Readonly<Record<string, number>> = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };

/** The highest thinking option a lane offers at or below `ceiling`, or null when none is. */
export function capThinkingOption(available: readonly string[], ceiling: ThinkingCeiling): string | null {
  const cap = EFFORT_RANK[ceiling]!;
  let best: string | null = null;
  let bestRank = -1;
  for (const option of available) {
    const rank = EFFORT_RANK[String(option).trim().toLowerCase()];
    if (rank === undefined || rank > cap || rank <= bestRank) continue;
    best = option;
    bestRank = rank;
  }
  return best;
}
