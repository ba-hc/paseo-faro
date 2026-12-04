import { alpha, inkOn, isLight, neutral, type Colors } from "../tokens";

// ── Control looks ─────────────────────────────────────────────────────────────────────────────
// Pure functions only, from here to the end marker: tests/controls-port.test.mjs strips the types
// from this block and runs it with tokens.ts, since a .tsx file can't load in Node.

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "xs";
/** What a status pill says: the thread works, waits on you, failed, or is done. */
export type PillKind = "working" | "needs" | "failed" | "done";
/** A control's fill and ink; `ring` is a hairline drawn inside its edge, when it has one. */
export type Look = { fill: string; ink: string; ring: string | null };

/** The prototype's pills: 30, 26 and 22 px tall. A big one gives .97 under the finger, a small one .98. */
export const BUTTON_SIZE: Readonly<Record<ButtonSize, { height: number; padding: number; font: number; icon: number; gap: number; press: number }>> = {
  md: { height: 30, padding: 13, font: 12.5, icon: 14, gap: 6, press: 0.97 },
  sm: { height: 26, padding: 11, font: 12, icon: 13, gap: 6, press: 0.98 },
  xs: { height: 22, padding: 8, font: 11.5, icon: 12, gap: 4, press: 0.98 },
};

/** `a` mixed into `b` at share `t` of `a`, as rgb(): CSS color-mix for both platforms. */
export function blend(a: string, b: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(b) ?? [128, 128, 128];
  return `rgb(${y.map((v, i) => Math.round(v + (x[i]! - v) * t)).join(", ")})`;
}

/**
 * The neutral fills controls stand on, as shares of the ink so every theme reads alike: a control
 * at rest and hovered, a switch's track, and the raised thumb of a switch or a segmented control.
 */
export function hv(c: Colors): { rest: string; hover: string; track: string; trackHover: string; thumb: string; thumbShadow: string } {
  const light = isLight(c.surface0);
  return {
    rest: alpha(c.foreground, light ? 0.06 : 0.08),
    hover: alpha(c.foreground, light ? 0.1 : 0.13),
    track: alpha(c.foreground, light ? 0.13 : 0.17),
    trackHover: alpha(c.foreground, light ? 0.21 : 0.25),
    thumb: light ? "#FFFFFF" : "rgba(255, 255, 255, 0.13)",
    thumbShadow: light
      ? "0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.06), 0 0 1px 0 rgba(0, 0, 0, 0.06)"
      : "inset 0 0 0 0.5px rgba(255, 255, 255, 0.08)",
  };
}

/** The soft fill of a status colour, at the prototype's strength for amber, red and the rest. */
export function soft(c: Colors, tone: string): string {
  const light = isLight(c.surface0);
  if (tone === c.statusWarning) return alpha(tone, light ? 0.12 : 0.13);
  if (tone === c.statusDanger) return alpha(tone, light ? 0.09 : 0.11);
  return alpha(tone, light ? 0.1 : 0.12);
}

/**
 * A button in each variant: primary is the ink, accent the theme's colour, secondary a neutral
 * fill, ghost only on hover, danger a red wash. Armed (a destructive second tap waiting) is red.
 */
export function buttonLook(c: Colors, variant: ButtonVariant, hovered = false, armed = false): Look {
  if (armed) return { fill: c.statusDanger, ink: inkOn(c.statusDanger), ring: null };
  const h = hv(c);
  switch (variant) {
    case "primary":
      return { fill: hovered ? blend(c.foreground, c.foregroundMuted, 0.86) : c.foreground, ink: inkOn(c.foreground), ring: null };
    case "accent":
      return { fill: hovered ? blend(c.accent, "#000000", 0.88) : c.accent, ink: c.accentForeground, ring: null };
    case "ghost":
      return { fill: hovered ? h.rest : "transparent", ink: hovered ? c.foreground : c.foregroundMuted, ring: null };
    case "danger":
      return { fill: alpha(c.statusDanger, hovered ? 0.17 : 0.11), ink: c.statusDanger, ring: null };
    default:
      return { fill: hovered ? h.hover : h.rest, ink: c.foreground, ring: null };
  }
}

/**
 * A chip: on is the accent on its soft fill; flat is bare until hovered (it sits on a composer or
 * a card already); otherwise a neutral fill, like a secondary button.
 */
export function chipLook(c: Colors, s: { active?: boolean; flat?: boolean; hovered?: boolean }): Look {
  const h = hv(c);
  if (s.active) return { fill: alpha(c.accent, s.hovered ? 0.17 : 0.12), ink: c.accent, ring: null };
  if (s.flat) return { fill: s.hovered ? h.rest : "transparent", ink: s.hovered ? c.foreground : c.foregroundMuted, ring: null };
  return { fill: s.hovered ? h.hover : h.rest, ink: c.foreground, ring: null };
}

/** A status pill's colours: amber needs you, red failed, green done; working stays neutral ink. */
export function pillLook(c: Colors, kind: PillKind): Look {
  const k = neutral(isLight(c.surface0));
  if (kind === "needs") return { fill: soft(c, c.statusWarning), ink: c.statusWarning, ring: null };
  if (kind === "failed") return { fill: soft(c, c.statusDanger), ink: c.statusDanger, ring: null };
  if (kind === "done") return { fill: soft(c, c.statusSuccess), ink: c.statusSuccess, ring: null };
  return { fill: k.well, ink: c.foregroundMuted, ring: k.line2 };
}

/** The pill for a status bucket (see tokens.ts agentBucket). */
export function pillKind(bucket: "needs" | "running" | "rest", failed = false): PillKind {
  if (bucket === "needs") return failed ? "failed" : "needs";
  return bucket === "running" ? "working" : "done";
}

/** Where a switch's capsule thumb sits in its 40 × 20 track: 22 wide, 26 while held, 2 from the edge. */
export function switchThumb(on: boolean, pressed: boolean): { x: number; width: number } {
  const width = pressed ? 26 : 22;
  return { x: on ? 40 - 2 - width : 2, width };
}

/** Which segments get a hairline before them: only between two quiet ones, never by the chosen one. */
export function separators(count: number, selected: number): boolean[] {
  return Array.from({ length: count }, (_, i) => i > 0 && i !== selected && i - 1 !== selected);
}

// ── End of control looks ──────────────────────────────────────────────────────────────────────

import { channels } from "../tokens";
