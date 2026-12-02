import type { PluginClientContext } from "@getpaseo/plugin/client";
import { THEME_TABLE } from "./themes-data";
import { DISPLAY, channels } from "./tokens";

/** A Faro theme's id under faro/theme/: a painting's key, or the key plus "-dark" / "-light". */
export type FaroThemeKey = string;

/**
 * The art painted over the app. Light themes multiply soft colour fields onto the paper, so text
 * stays dark and every surface picks up the tint. Dark themes screen glows onto the ink.
 */
export type Atmosphere = {
  /** Colour fields: [css colour, x%, y%, size%]. */
  fields: ReadonlyArray<readonly [string, number, number, number]>;
  /** A pixel dither band fading in from the bottom, in this colour. */
  dither?: string;
  /** Faint CRT scanlines. */
  scanlines?: boolean;
};

type Colors = Parameters<PluginClientContext["addTheme"]>[0]["colors"];
/** A display face: Home's headline size in px and its tracking in em, so it scales with the size. */
type Display = { family: string; italic?: boolean; weight: "400" | "600" | "650" | "700"; size: number; em: number };

/** A row of the generated table (themes-data.ts): the display face by name. */
export type FaroThemeSpec = {
  key: FaroThemeKey;
  /** The painting family: one dot in the picker, a light and a dark theme. */
  family: string;
  name: string;
  tagline: string;
  appearance: "light" | "dark";
  display: "SERIF" | "EPILOGUE" | "GROTESK" | "PIXEL";
  /** Three swatch colours for pickers. */
  swatch: readonly string[];
  /** The painting behind the glass (assets/wallpapers/<scenery>.webp), or none. */
  scenery: string | null;
  /** A veil over a painting made for the other appearance, so text stays readable. */
  shade: string | null;
  atmosphere: Atmosphere | null;
  colors: Colors;
};

export type FaroTheme = Omit<FaroThemeSpec, "display" | "swatch"> & {
  /** Display face for heroes and titles on Faro screens. */
  display: Display;
  swatch: readonly [string, string, string];
};

/** The prototype's four presets (SERIF, SANSD, GROT, PIXEL): a serif runs larger to match the others' cap height. */
const SERIF: Display = { family: "'Instrument Serif', 'Iowan Old Style', Georgia, serif", italic: true, weight: "400", size: 56, em: -0.015 };
/** Geist at 650, tight like Apple's large titles. */
const EPILOGUE: Display = { family: DISPLAY, weight: "650", size: 44, em: -0.045 };
const GROTESK: Display = { family: DISPLAY, weight: "600", size: 44, em: -0.048 };
const PIXEL: Display = { family: "'Pixelify Sans', 'Geist Mono', monospace", weight: "600", size: 42, em: -0.01 };
const DISPLAYS = { SERIF, EPILOGUE, GROTESK, PIXEL } as const;

export const FARO_THEMES: ReadonlyArray<FaroTheme> = THEME_TABLE.map((spec) => ({
  ...spec,
  display: DISPLAYS[spec.display],
  swatch: [spec.swatch[0] ?? "#888888", spec.swatch[1] ?? "#888888", spec.swatch[2] ?? "#888888"] as const,
}));

/** One painting in the picker: its light and its dark theme. */
export type FaroFamily = { key: string; name: string; tagline: string; swatch: readonly [string, string, string]; light: FaroThemeKey; dark: FaroThemeKey };

export const FARO_FAMILIES: ReadonlyArray<FaroFamily> = FARO_THEMES.reduce<FaroFamily[]>((all, theme) => {
  const known = all.find((f) => f.key === theme.family);
  if (known) {
    known[theme.appearance] = theme.key;
    return all;
  }
  all.push({ key: theme.family, name: theme.name, tagline: theme.tagline, swatch: theme.swatch, light: theme.key, dark: theme.key });
  all[all.length - 1]![theme.appearance] = theme.key;
  return all;
}, []);

export const themeByKey = (key: FaroThemeKey | null | undefined): FaroTheme | null => FARO_THEMES.find((t) => t.key === key) ?? null;

/** The same painting in the other appearance. */
export function pairOf(key: FaroThemeKey): FaroThemeKey | null {
  const theme = themeByKey(key);
  const family = theme && FARO_FAMILIES.find((f) => f.key === theme.family);
  if (!theme || !family) return null;
  return theme.appearance === "light" ? family.dark : family.light;
}

/** Its name in Paseo's theme list: the painting, and the appearance when it isn't the painting's own. */
export function themeLabel(theme: FaroTheme): string {
  if (theme.key === theme.family) return theme.name;
  return `${theme.name} · ${theme.appearance === "dark" ? "Dark" : "Light"}`;
}

/**
 * The Faro theme whose background is this surface colour, if any. Any notation works (#rgb,
 * #rrggbbaa, rgb()), and a host that rounds or tints the colour slightly still matches: the nearest
 * background within a small distance wins. The closest two Faro backgrounds sit ~3.7 apart (the
 * generator keeps new ones at least 4.5 apart), so the tolerance stays under half that.
 */
export function themeForSurface(surface0: string): FaroTheme | null {
  const rgb = channels(surface0);
  if (!rgb) return null;
  let best: FaroTheme | null = null;
  let bestDist = Infinity;
  for (const t of FARO_THEMES) {
    const bg = channels(t.colors.background);
    if (!bg) continue;
    const d = Math.hypot(rgb[0] - bg[0], rgb[1] - bg[1], rgb[2] - bg[2]);
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return bestDist <= 1.8 ? best : null;
}

export function addFaroThemes(client: PluginClientContext): Array<() => void> {
  return FARO_THEMES.map((theme) =>
    client.addTheme({ id: theme.key, name: `Faro ${themeLabel(theme)}`, appearance: theme.appearance, colors: theme.colors }),
  );
}
