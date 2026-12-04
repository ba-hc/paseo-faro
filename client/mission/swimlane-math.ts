/**
 * 1.25 Swimlane layout math (client/mission/Swimlane.tsx draws it): pure, no React, so
 * tests/swimlane-ui.test.mjs checks every bar lands inside [0%, 100%].
 */
import type { SwimlanePhase, SwimlaneSnapshot, SwimlaneSpan } from "../../shared/swimlane";

// ── Pure layout math ─────────────────────────────────────────────────────────────────────────────

/** A finished job stays on the board this long; a live one always shows. */
export const SWIMLANE_FRESH_MS = 24 * 60 * 60 * 1000;
/** Worker rows drawn before the rest fold into "+N more". */
export const SWIMLANE_WORKER_ROWS = 8;
/** The narrowest a bar gets, as a fraction of the track, so a one-second worker is still a mark. */
export const MIN_BAR = 0.006;

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** The time window a snapshot spans: its start and a positive length (never 0, so nothing divides by it). */
export function swimlaneWindow(s: Pick<SwimlaneSnapshot, "startedAt" | "elapsedMs">): { t0: number; total: number } {
  return { t0: s.startedAt, total: Math.max(1, s.elapsedMs) };
}

/** Where a span sits on the track: left and width as fractions, both inside [0, 1] and left + width <= 1. */
export function barFrac(startMs: number, endMs: number | null, t0: number, total: number, now = t0 + total): { left: number; width: number } {
  const span = Math.max(1, total);
  const left = clamp01((startMs - t0) / span);
  const right = clamp01(((endMs ?? now) - t0) / span);
  let width = Math.max(MIN_BAR, right - left);
  let l = left;
  if (l + width > 1) {
    width = Math.min(width, 1);
    l = Math.max(0, 1 - width);
  }
  return { left: l, width };
}

/** A fraction as a CSS percentage, rounded to a hundredth so a poll that changes nothing moves nothing. */
export function pct(x: number): `${number}%` {
  return `${Math.round(clamp01(x) * 10000) / 100}%`;
}

/** A duration for the axis and the pills: "42 s", "20 min", "1 h 05". */
export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, "0")}`;
}

/** What a worker did, even once it finished (a done span forgets its phase): its kind, then its title. */
export function workerRole(span: Pick<SwimlaneSpan, "phase" | "kind" | "label">): Exclude<SwimlanePhase, "wait" | "done" | "brief"> {
  if (span.phase === "build" || span.phase === "check" || span.phase === "review" || span.phase === "fix") return span.phase;
  const title = span.label.toLowerCase();
  if (span.kind === "review" || /\breview/.test(title)) return "review";
  if (/\bfix(es|ing)?\b|\brepair\b/.test(title)) return "fix";
  if (/\bchecks?\b|\btests?\b|\bverify\b/.test(title)) return "check";
  return "build";
}

export type OrchSegment = { phase: "brief" | "wait" | "check" | "review" | "fix"; startMs: number; endMs: number };

/**
 * The orchestrator's one open turn, split by what it was doing: briefing before its first worker, then the
 * strongest role among the workers running (fix > review > check; a build means it waits), and checking
 * between and after them. Adjacent equal phases merge, so the bar reads as a few calm blocks.
 */
export function orchestratorSegments(s: SwimlaneSnapshot): OrchSegment[] {
  const orch = s.spans.find((x) => x.layer === "orchestrator");
  if (!orch) return [];
  const start = orch.startMs;
  const end = Math.max(start, orch.endMs ?? s.nowMs);
  const workers = s.spans.filter((x) => x.layer === "worker").map((w) => ({ a: w.startMs, b: w.endMs ?? s.nowMs, role: workerRole(w) }));
  const first = workers.length ? Math.min(...workers.map((w) => w.a)) : end;
  const cuts = [...new Set([start, end, ...workers.flatMap((w) => [w.a, w.b])].filter((x) => x >= start && x <= end))].sort((a, b) => a - b);
  const out: OrchSegment[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    if (b <= a) continue;
    const live = workers.filter((w) => w.a <= a && w.b >= b).map((w) => w.role);
    const phase: OrchSegment["phase"] = live.includes("fix") ? "fix" : live.includes("review") ? "review" : live.includes("check") ? "check" : live.length ? "wait" : a < first ? "brief" : "check";
    const last = out[out.length - 1];
    if (last && last.phase === phase && last.endMs === a) last.endMs = b;
    else out.push({ phase, startMs: a, endMs: b });
  }
  if (!out.length) out.push({ phase: workers.length ? "check" : "brief", startMs: start, endMs: end });
  return out;
}

/** The pill's numbers: elapsed, workers, wake-ups. */
export function swimlaneMetric(s: Pick<SwimlaneSnapshot, "elapsedMs" | "workerCount" | "wakeups">): { duration: string; workers: number; wakeups: number } {
  return { duration: fmtDur(s.elapsedMs), workers: s.workerCount, wakeups: s.wakeups };
}

/** True while the job runs, or for a day after it ended. */
export function swimlaneVisible(s: SwimlaneSnapshot | null | undefined, now: number): s is SwimlaneSnapshot {
  if (!s || !s.spans.length) return false;
  if (s.spans.some((x) => x.endMs === null)) return true;
  return now - (s.startedAt + s.elapsedMs) < SWIMLANE_FRESH_MS;
}

export function isLive(s: SwimlaneSnapshot): boolean {
  return s.spans.some((x) => x.endMs === null);
}
