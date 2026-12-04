/**
 * Liquid Glass 2.0 (1.25): the layered depth Faro's glass sits at, as plain tokens. Four levels:
 * a surface resting in the page, an elevated card, a floating sheet or popover, and the focus halo
 * a keyboard target wears. Each level gets a crisp 1px specular line along its top edge (an inset
 * highlight, not a border, so it never shifts layout) and a balanced two-part shadow: a tight
 * contact shadow and a wide ambient one. One spring curve moves them, and only when motion is on.
 *
 * Pure strings, no React or DOM, so a test can read every token and the CSS block.
 */
import { alpha, contrastRatio, isLight, rgbOf } from "../tokens";

/** Set on <html> while Faro holds still (Motion: Reduced or the system's reduce-motion). */
export const STILL_ATTR = "data-faro-still";

/** The spring every glass surface moves on: a quick start that settles softly, no overshoot. */
export const SPRING_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export type DepthLevel = "surface" | "elevated" | "floating" | "focus";

export const DEPTH_LEVELS: readonly DepthLevel[] = ["surface", "elevated", "floating", "focus"];

export type DepthTokens = {
  /** The crisp 1px specular highlight along the top edge. */
  specular: string;
  /** The full box-shadow: specular line, hairline rim, contact and ambient shadow. */
  shadow: string;
};

const cache = new Map<string, Readonly<Record<DepthLevel, DepthTokens>>>();

/** The four levels for a light or dark surface; `accent` tints only the focus halo. */
export function depthTokens(surface0: string, accent: string): Readonly<Record<DepthLevel, DepthTokens>> {
  const key = `${surface0}|${accent}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const light = isLight(surface0);
  // The highlight is brighter on light glass, where white reads as a lit edge, quieter on dark.
  const top = (a: number) => `inset 0 1px 0 0 rgba(255, 255, 255, ${a})`;
  const rim = light ? "0 0 0 0.5px rgba(20, 24, 36, 0.10)" : "0 0 0 0.5px rgba(0, 0, 0, 0.50)";
  const ink = light ? "20, 24, 36" : "0, 0, 0";
  const sh = (y: number, blur: number, spread: number, a: number) => `0 ${y}px ${blur}px ${spread}px rgba(${ink}, ${a})`;
  const levels: Record<DepthLevel, DepthTokens> = light
    ? {
        surface: { specular: top(0.7), shadow: [top(0.7), rim, sh(1, 2, 0, 0.04)].join(", ") },
        elevated: { specular: top(0.88), shadow: [top(0.88), rim, sh(1, 2, 0, 0.05), sh(10, 24, -12, 0.18)].join(", ") },
        floating: { specular: top(0.94), shadow: [top(0.94), rim, sh(2, 4, 0, 0.06), sh(24, 48, -18, 0.28)].join(", ") },
        focus: { specular: top(0.94), shadow: [top(0.94), `0 0 0 1px ${accent}`, `0 0 0 4px color-mix(in srgb, ${accent} 26%, transparent)`, sh(10, 24, -12, 0.18)].join(", ") },
      }
    : {
        surface: { specular: top(0.08), shadow: [top(0.08), rim, sh(1, 2, 0, 0.3)].join(", ") },
        elevated: { specular: top(0.12), shadow: [top(0.12), rim, sh(1, 2, 0, 0.35), sh(14, 32, -14, 0.6)].join(", ") },
        floating: { specular: top(0.16), shadow: [top(0.16), rim, sh(2, 6, 0, 0.4), sh(28, 56, -20, 0.78)].join(", ") },
        focus: { specular: top(0.16), shadow: [top(0.16), `0 0 0 1px ${accent}`, `0 0 0 4px color-mix(in srgb, ${accent} 34%, transparent)`, sh(14, 32, -14, 0.6)].join(", ") },
      };
  if (cache.size > 32) cache.clear();
  cache.set(key, levels);
  return levels;
}

/** A CSS transition on the glass spring, or "none" when motion is reduced. */
export function springTransition(props: readonly string[], ms: number, reduced: boolean): string {
  if (reduced || !props.length) return "none";
  return props.map((p) => `${p} ${Math.max(0, Math.round(ms))}ms ${SPRING_EASE}`).join(", ");
}

/**
 * Impeccable + Taste v2.5 (1.25) micro-interactions, all transform/opacity only so nothing reflows:
 * - `[data-faro-press]`: a tactile give under a press (scale 0.985), released fast on the spring.
 * - `[data-faro-lift]`: a 1px rise under the pointer with the top specular edge brightening.
 * - `faro-rise`: a gentle 6px settle and fade-in for content arriving (`[data-faro-rise]`, with an
 *   optional `--faro-rise-delay` for staggered lists).
 * - `faro-pulse-dot`: a calm 2.4 s breathing status dot (`[data-faro-breathe]`).
 */
export const PRESS_SCALE = 0.985;

/**
 * 1.26: motion is tuned for 180 Hz (and 240 Hz) panels: one frame is 5.55 ms, so nothing that moves
 * may repaint or reflow. Every transition and animation here touches only `transform` and `opacity`,
 * which the compositor runs on its own thread; a shadow or focus change swaps instantly (or fades a
 * pseudo-element's opacity) instead of interpolating `box-shadow` on the main thread.
 */
export const MOTION_HZ = 180;
export const FRAME_BUDGET_MS = Math.floor((1000 / MOTION_HZ) * 100) / 100;
/** The only properties a hot interactive node may transition. */
export const COMPOSITED: readonly string[] = ["transform", "opacity"];
export const RISE_PX = 6;
export const PULSE_DOT_MS = 2400;

const MICRO_CSS = `[data-faro-press] { transition: transform 160ms var(--faro-spring), opacity 160ms var(--faro-spring), background-color 160ms var(--faro-spring); }
[data-faro-press]:active { transform: scale(${PRESS_SCALE}); transition-duration: 70ms; }
[data-faro-lift] { transition: transform 220ms var(--faro-spring); }
[data-faro-lift]:not([data-faro-glow])::before { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; box-shadow: var(--faro-specular-top-hi); opacity: 0; transition: opacity 220ms var(--faro-spring); }
@media (hover: hover) {
  [data-faro-lift]:hover { transform: translateY(-1px); }
  [data-faro-lift]:hover::before { opacity: 1; }
  [data-faro-lift][data-faro-press]:hover:active { transform: translateY(0) scale(${PRESS_SCALE}); }
}
@keyframes faro-rise { from { opacity: 0; transform: translateY(${RISE_PX}px); } to { opacity: 1; transform: translateY(0); } }
@keyframes faro-pulse-dot { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.82); } }
[data-faro-rise] { animation: faro-rise 420ms var(--faro-spring) backwards; animation-delay: var(--faro-rise-delay, 0ms); backface-visibility: hidden; }
[data-faro-breathe] { animation: faro-pulse-dot ${PULSE_DOT_MS / 1000}s ease-in-out infinite; }`;

/** What stops under Faro's Motion: Reduced and under the system's reduce-motion: no transition, transform or animation. */
const STILL_RULES: ReadonlyArray<readonly [selectors: readonly string[], body: string]> = [
  [["[data-faro-press]", "[data-faro-lift]", "[data-faro-lift]::before", "[data-faro-rise]", "[data-faro-breathe]"], "transition: none !important; animation: none !important;"],
  [["[data-faro-lift]", "[data-faro-press]", "[data-faro-lift]:hover", "[data-faro-press]:active"], "transform: none !important;"],
  [["[data-faro-rise]"], "opacity: 1 !important;"],
];

/** The still rules, each selector scoped under `scope` (empty for the media query). */
function stillCss(scope: string, indent: string): string {
  return STILL_RULES.map(([sel, body]) => `${indent}${sel.map((x) => scope + x).join(", ")} { ${body} }`).join("\n");
}

/**
 * The depth tokens as custom properties for the page (chrome CSS): `--faro-depth-<level>`,
 * `--faro-specular-top` and `--faro-spring`. Under prefers-reduced-motion, or Faro's own Motion:
 * Reduced (STILL_ATTR on the root), the spring falls back to `linear` and glass transitions stop.
 */
export function depthCss(surface0: string, accent: string): string {
  const d = depthTokens(surface0, accent);
  const vars = DEPTH_LEVELS.map((l) => `--faro-depth-${l}: ${d[l].shadow};`).join(" ");
  return `:root { ${vars} --faro-specular-top: ${d.elevated.specular}; --faro-specular-top-hi: ${d.floating.specular}; --faro-spring: ${SPRING_EASE}; }
[data-faro-depth] { transition: ${springTransition(COMPOSITED, 220, false)}; }
[data-faro-depth="surface"] { box-shadow: var(--faro-depth-surface); }
[data-faro-depth="elevated"] { box-shadow: var(--faro-depth-elevated); }
[data-faro-depth="floating"] { box-shadow: var(--faro-depth-floating); }
[data-faro-depth]:focus-visible, [data-faro-depth="focus"] { box-shadow: var(--faro-depth-focus); }
${MICRO_CSS}
:root[${STILL_ATTR}] { --faro-spring: linear; }
:root[${STILL_ATTR}] [data-faro-depth] { transition: none !important; }
${stillCss(`:root[${STILL_ATTR}] `, "")}
@media (prefers-reduced-motion: reduce) {
  :root { --faro-spring: linear; }
  [data-faro-depth] { transition: none !important; }
${stillCss("", "  ")}
}`;
}

/**
 * The soft focus ring a glass input wears while you type in it: a crisp 1px accent line and a wide,
 * faint glow outside it. Plain rgba (no color-mix) so the native shadow parser reads it too.
 */
export function focusGlow(accent: string, light: boolean): string {
  return `0 0 0 1px ${alpha(accent, light ? 0.42 : 0.55)}, 0 0 0 5px ${alpha(accent, light ? 0.14 : 0.2)}, 0 18px 44px -22px ${alpha(accent, light ? 0.45 : 0.6)}`;
}

/** The crisp 1px specular line along a glass surface's top edge, as one inset shadow. */
export function specularTop(light: boolean): string {
  return `inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.9 : 0.1})`;
}

/** A diff pill's look: an opaque soft tint of the tone on the card, and ink that reads on it. */
export type DiffPillLook = { fill: string; ink: string };

const hex = (rgb: readonly number[]) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
const pills = new Map<string, DiffPillLook>();

/**
 * The +add / −del pills (sidebar, Overview): the status tone washed onto the card surface as an
 * opaque fill (so the ratio doesn't depend on what is behind it), and the tone as ink, mixed toward
 * the foreground until it reads at WCAG AA (4.5:1) on that fill and on the surface beside it.
 */
export function diffPill(tone: string, surface: string, foreground: string): DiffPillLook {
  const key = `${tone}|${surface}|${foreground}`;
  const hit = pills.get(key);
  if (hit) return hit;
  const t = rgbOf(tone);
  const s = rgbOf(surface);
  const f = rgbOf(foreground);
  if (!t || !s || !f) return { fill: alpha(tone, 0.12), ink: foreground };
  const share = isLight(surface) ? 0.12 : 0.16;
  const fill = hex(s.map((v, i) => v + (t[i]! - v) * share));
  const reads = (ink: string) => (contrastRatio(ink, fill) ?? 21) >= 4.5 && (contrastRatio(ink, surface) ?? 21) >= 4.5;
  let ink = hex(t);
  if (!reads(ink)) {
    ink = foreground;
    for (let k = 0.05; k < 1; k += 0.05) {
      const mixed = hex(t.map((v, i) => v + (f[i]! - v) * k));
      if (reads(mixed)) {
        ink = mixed;
        break;
      }
    }
  }
  const look = { fill, ink };
  if (pills.size >= 64) pills.clear();
  pills.set(key, look);
  return look;
}

/** WCAG AA for body text. */
export const AA_TEXT = 4.5;

/**
 * The quiet scrim Home lays over a wallpaper (assets/wallpapers/*.webp) so its glass cards read on
 * any painting: the theme's paper at the least opacity at which `ink`, on a glass card of
 * `cardAlpha` paper, holds `target` contrast even over the worst patch the painting could show
 * (black under a light theme, white under a dark one). Capped at 0.6 so the painting always shows;
 * `alpha` is 0 when the card alone already reads on the worst case.
 */
export function wallpaperScrim(surface0: string, ink: string, cardAlpha = 0.5, target = AA_TEXT): { color: string; alpha: number; ratio: number } {
  const s = rgbOf(surface0);
  if (!s) return { color: "transparent", alpha: 0, ratio: 0 };
  const worst = isLight(surface0) ? [0, 0, 0] : [255, 255, 255];
  const mix = (under: readonly number[], a: number) => under.map((u, i) => u + (s[i]! - u) * a);
  const card = (a: number) => hex(mix(mix(worst, a), cardAlpha));
  let a = 0;
  let ratio = contrastRatio(ink, card(0)) ?? 0;
  while (ratio < target && a < 0.6) {
    a = Math.min(0.6, Math.round((a + 0.02) * 100) / 100);
    ratio = contrastRatio(ink, card(a)) ?? 0;
  }
  return { color: alpha(surface0, a), alpha: a, ratio };
}
