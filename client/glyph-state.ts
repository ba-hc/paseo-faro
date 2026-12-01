/**
 * One look per state, on one clock (1.14), and how much of it plays (1.15). Pure, so the tests can
 * run it: which glyph a thread wears, where its phase falls so no two pulse in step, the motion
 * level that results from the setting, the system's reduce-motion and light effects, and the
 * keyframes a phone's native driver samples.
 */
import type { MotionMode, Phase } from "../shared/attention";

// ── Motion level ──────────────────────────────────────────────────────────────────────────────

/** What a motion level lets play: loops (spinners, pulses, the state glyphs) and moves (slides, springs). */
export type MotionLook = { mode: MotionMode; loops: boolean; moves: boolean };

/**
 * The level that applies: the setting, lowered by the system's reduce-motion (Reduced) and by
 * light effects (no loops). Full plays everything; Calm drops the loops; Reduced keeps fades only.
 */
export function effectiveMotion(setting: MotionMode, system: { reduce: boolean; lite: boolean }): MotionLook {
  const mode: MotionMode = system.reduce ? "reduced" : system.lite && setting === "full" ? "calm" : setting;
  return { mode, loops: mode === "full", moves: mode !== "reduced" };
}

/**
 * The boolean the app's existing reduced-motion store hands to every component: true holds still
 * (no slides, no springs, no loops). Calm still moves, so only Reduced and the system say true.
 */
export const holdsStill = (setting: MotionMode, systemReduce: boolean): boolean => systemReduce || setting === "reduced";

// ── The glyph a thread wears ──────────────────────────────────────────────────────────────────

/** Seven states, plus a resting thread's own maker mark. */
export type GlyphKind = "think" | "run" | "compact" | "wait" | "bad" | "done" | "snoozed" | "mark";

/** A sidebar row's glyph (see logic.ts rowGlyph) and what a working thread is doing, as one glyph. */
export function glyphKind(row: "working" | "needs" | "failed" | "snoozed" | "unread" | "mark", phase: Phase | null | undefined): GlyphKind {
  switch (row) {
    case "working":
      return phase === "think" || phase === "compact" ? phase : "run";
    case "needs":
      return "wait";
    case "failed":
      return "bad";
    case "snoozed":
      return "snoozed";
    case "unread":
      return "done";
    default:
      return "mark";
  }
}

/** The phase a thread's glyph starts at, 0 up to 1, from its id: stable across renders and devices. */
export function phaseOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return (h % 997) / 997;
}

/** The periods of the state glyphs, in ms: one clock each, shared by every glyph of that look. */
export const PERIOD_MS = { think: 1200, compact: 2400, wait: 2400 } as const;

/** Each of the three thinking dots trails the one before it by this much of a period. */
export const THINK_STAGGER = 0.16 / 1.2;

/** A CSS animation delay that starts a loop `phase` of the way through, plus `lag` seconds. */
export function phaseDelay(phase: number, periodMs: number, lagS = 0): string {
  return `${(-phase * (periodMs / 1000) + lagS).toFixed(3)}s`;
}

// ── Keyframes for the native driver ───────────────────────────────────────────────────────────

/** Points of one period: time 0 to 1 and the value there. It starts and ends on the same value. */
export type Samples = ReadonlyArray<readonly [number, number]>;

/** The thinking dot: faint and low, up and bright a third of the way, back down by 70%. */
export const THINK_OPACITY: Samples = [[0, 0.3], [0.35, 1], [0.7, 0.3], [1, 0.3]];
export const THINK_LIFT: Samples = [[0, 0], [0.35, -2.5], [0.7, 0], [1, 0]];
/** The compacting bars close in on each other and part again. */
export const COMPACT_SLIDE_A: Samples = [[0, -3], [0.45, 1], [0.6, 1], [1, -3]];
export const COMPACT_SLIDE_B: Samples = [[0, 3], [0.45, -1], [0.6, -1], [1, 3]];
export const COMPACT_FADE: Samples = [[0, 0.5], [0.45, 1], [0.6, 1], [1, 0.5]];
/** The waiting square's halo breathes in and out. */
export const BREATH: Samples = [[0, 0], [0.5, 1], [1, 0]];

/**
 * An interpolation over two periods of `samples`, for `Animated.add(clock, phase)`: the clock runs
 * 0 to 1 and the phase adds up to 1 more, so the curve has to cover 0 to 2.
 */
export function twoPeriods(samples: Samples): { inputRange: number[]; outputRange: number[] } {
  const first = samples.slice(0, -1);
  const inputRange = [...first.map(([t]) => t), ...samples.map(([t]) => t + 1)];
  const outputRange = [...first.map(([, v]) => v), ...samples.map(([, v]) => v)];
  return { inputRange, outputRange };
}

/** The value of `samples` at `t` (0 to 1, wrapping), linear between points: what the CSS curve approximates. */
export function sampleAt(samples: Samples, t: number): number {
  const x = ((t % 1) + 1) % 1;
  for (let i = 1; i < samples.length; i++) {
    const [t1, v1] = samples[i]!;
    const [t0, v0] = samples[i - 1]!;
    if (x <= t1) return t1 === t0 ? v1 : v0 + ((v1 - v0) * (x - t0)) / (t1 - t0);
  }
  return samples[samples.length - 1]![1];
}
