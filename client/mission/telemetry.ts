/**
 * The "Torre de Control" telemetry ribbon (1.25): what Mission Control is doing, readable in one
 * glance across the top. Four cells in a fixed order, Needs you · Working · Done · Fleet, each a
 * label, a count and a tone; the live pulse rides only on Working, and only while something works
 * and motion is allowed. Pure, so the order, tones and pulse rule are testable without React.
 */

export type TelemetryKey = "needs" | "working" | "done" | "fleet";
export type TelemetryTone = "warning" | "accent" | "success" | "muted";

export type TelemetryCell = {
  key: TelemetryKey;
  /** English label, translated at render. */
  label: string;
  n: number;
  tone: TelemetryTone;
  /** Whether this cell's dot pulses (Working, while busy, with motion on). */
  pulse: boolean;
  /** Whether the count stands out (non-zero Needs you is the one thing to act on). */
  strong: boolean;
};

export const TELEMETRY_ORDER: readonly TelemetryKey[] = ["needs", "working", "done", "fleet"];

/** Below this width the ribbon drops to two columns so every count stays legible on a phone. */
export const TELEMETRY_COLLAPSE_W = 560;

export function telemetryCells(input: { needs: number; working: number; done: number; fleet: number; reducedMotion: boolean }): TelemetryCell[] {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return [
    { key: "needs", label: "Needs you", n: n(input.needs), tone: n(input.needs) ? "warning" : "muted", pulse: false, strong: n(input.needs) > 0 },
    { key: "working", label: "Working", n: n(input.working), tone: n(input.working) ? "accent" : "muted", pulse: n(input.working) > 0 && !input.reducedMotion, strong: false },
    { key: "done", label: "Done", n: n(input.done), tone: n(input.done) ? "success" : "muted", pulse: false, strong: false },
    { key: "fleet", label: "Fleet", n: n(input.fleet), tone: "muted", pulse: false, strong: false },
  ];
}

/** Whether the ribbon collapses to a 2×2 grid at this content width. */
export const telemetryCollapsed = (width: number): boolean => width > 0 && width < TELEMETRY_COLLAPSE_W;

/** The ribbon's spoken summary, in the English the screen reader label is translated from. */
export function telemetrySummary(cells: readonly TelemetryCell[]): string {
  return cells.map((c) => `${c.label} ${c.n}`).join(" · ");
}
