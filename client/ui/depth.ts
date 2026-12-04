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
 * The depth tokens as custom properties for the page (chrome CSS): `--faro-depth-<level>`,
 * `--faro-specular-top` and `--faro-spring`. Under prefers-reduced-motion, or Faro's own Motion:
 * Reduced (STILL_ATTR on the root), the spring falls back to `linear` and glass transitions stop.
 */
export function depthCss(surface0: string, accent: string): string {
  const d = depthTokens(surface0, accent);
  const vars = DEPTH_LEVELS.map((l) => `--faro-depth-${l}: ${d[l].shadow};`).join(" ");
  return `:root { ${vars} --faro-specular-top: ${d.elevated.specular}; --faro-spring: ${SPRING_EASE}; }
[data-faro-depth] { transition: ${springTransition(["box-shadow", "transform", "background-color"], 220, false)}; }
[data-faro-depth="surface"] { box-shadow: var(--faro-depth-surface); }
[data-faro-depth="elevated"] { box-shadow: var(--faro-depth-elevated); }
[data-faro-depth="floating"] { box-shadow: var(--faro-depth-floating); }
[data-faro-depth]:focus-visible, [data-faro-depth="focus"] { box-shadow: var(--faro-depth-focus); }
:root[${STILL_ATTR}] { --faro-spring: linear; }
:root[${STILL_ATTR}] [data-faro-depth] { transition: none !important; }
@media (prefers-reduced-motion: reduce) {
  :root { --faro-spring: linear; }
  [data-faro-depth] { transition: none !important; }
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
