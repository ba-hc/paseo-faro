import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DISPLAY, channels } from "./tokens";

export type FaroThemeKey = "atardecer" | "lavanda" | "matcha" | "aurora" | "brasa" | "pixel" | "grafito";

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

export type FaroTheme = {
  key: FaroThemeKey;
  name: string;
  tagline: string;
  appearance: "light" | "dark";
  /** Display face for heroes and titles on Faro screens. */
  display: { family: string; italic?: boolean; weight: "400" | "600" | "700"; tracking: number };
  /** Three swatch colours for pickers. */
  swatch: readonly [string, string, string];
  /** The painting behind the glass (assets/wallpapers/<scenery>.webp), or none. */
  scenery: string | null;
  atmosphere: Atmosphere | null;
  colors: Parameters<PluginClientContext["addTheme"]>[0]["colors"];
};

const SERIF = { family: "'Instrument Serif', 'Iowan Old Style', Georgia, serif", italic: true, weight: "400" as const, tracking: -0.6 };
/** SF Pro Display bold, tight like Apple's large titles (Inter Display off Apple devices). */
const EPILOGUE = { family: DISPLAY, weight: "700" as const, tracking: -1.6 };
const GROTESK = { family: DISPLAY, weight: "600" as const, tracking: -1.2 };
const PIXEL = { family: "'Pixelify Sans', 'Geist Mono', monospace", weight: "600" as const, tracking: -0.4 };

export const FARO_THEMES: ReadonlyArray<FaroTheme> = [
  {
    key: "atardecer",
    name: "Sunset",
    tagline: "Mediterranean bay in oils",
    appearance: "light",
    display: EPILOGUE,
    swatch: ["#FFC9A8", "#D9C9FF", "#8FD3E0"],
    scenery: "atardecer",
    atmosphere: {
      fields: [
        ["#FFC2A0", 8, 0, 62],
        ["#D7C6FF", 92, 6, 58],
        ["#BCE2F6", 88, 100, 64],
        ["#FFE6A6", 4, 96, 52],
      ],
    },
    colors: {
      background: "#F8F6F1",
      sidebar: "#F4F1EC",
      sidebarHover: "#ECE8E1",
      sidebarSelected: "#E4DFD7",
      raised: "#FFFFFF",
      control: "#F1EEE8",
      surface3: "#EEEAE3",
      surface4: "#E2DDD4",
      border: "#E6E2DA",
      foreground: "#303035",
      mutedForeground: "#62626A",
      foregroundExtraMuted: "#8E8E96",
      accent: "#5B43E8",
      ring: "#9B8AFB",
    },
  },
  {
    key: "lavanda",
    name: "Lavender",
    tagline: "Lavender fields in oils",
    appearance: "light",
    display: SERIF,
    scenery: "lavanda",
    swatch: ["#D9C9FF", "#FFD1EC", "#C9F5E4"],
    atmosphere: {
      fields: [
        ["#D6C5FF", 0, 0, 64],
        ["#FFCDEA", 100, 18, 56],
        ["#C6F3E2", 70, 104, 62],
        ["#E3DAFF", 0, 100, 48],
      ],
    },
    colors: {
      background: "#F8F6FF",
      sidebar: "#F0ECFD",
      sidebarHover: "#E8E2FB",
      sidebarSelected: "#DDD5FA",
      raised: "#FFFFFF",
      control: "#EFEBFC",
      surface3: "#E7DEFF",
      surface4: "#D9CFF7",
      border: "#E5DFF8",
      foreground: "#1E1838",
      mutedForeground: "#6F6890",
      foregroundExtraMuted: "#8E87AE",
      accent: "#7C5CFF",
      ring: "#7C5CFF",
    },
  },
  {
    key: "matcha",
    name: "Matcha",
    tagline: "Alpine valley in mist",
    appearance: "light",
    display: EPILOGUE,
    scenery: "matcha",
    swatch: ["#CFE3B5", "#F6F0B0", "#BFE6DA"],
    atmosphere: {
      fields: [
        ["#CDE2B0", 0, 0, 62],
        ["#F5EDA8", 96, 4, 52],
        ["#BCE5D8", 90, 100, 60],
        ["#DCEBC8", 6, 100, 50],
      ],
    },
    colors: {
      background: "#F5F7EF",
      sidebar: "#ECF0E2",
      sidebarHover: "#E3E9D6",
      sidebarSelected: "#D8E0C8",
      raised: "#FDFEF9",
      control: "#ECF0E3",
      surface3: "#DEECCB",
      surface4: "#D1DCBF",
      border: "#E1E7D4",
      foreground: "#1C2416",
      mutedForeground: "#66715B",
      foregroundExtraMuted: "#848D78",
      accent: "#4E8A3E",
      ring: "#9BC46B",
    },
  },
  {
    key: "aurora",
    name: "Aurora",
    tagline: "Fjord under the northern lights",
    appearance: "dark",
    display: EPILOGUE,
    scenery: "aurora",
    swatch: ["#1FD1A5", "#7B5CFF", "#2B6CFF"],
    atmosphere: {
      fields: [
        ["rgba(31, 209, 165, 0.55)", 6, -6, 58],
        ["rgba(123, 92, 255, 0.60)", 96, 0, 60],
        ["rgba(43, 108, 255, 0.45)", 76, 108, 64],
        ["rgba(255, 79, 163, 0.22)", 0, 104, 48],
      ],
    },
    colors: {
      background: "#090B14",
      sidebar: "#06070E",
      sidebarHover: "#10131F",
      sidebarSelected: "#171B2B",
      raised: "#10131E",
      control: "#161A28",
      surface3: "#1B2242",
      surface4: "#252C45",
      border: "#1C2133",
      foreground: "#EEF0FF",
      mutedForeground: "#9AA0BD",
      foregroundExtraMuted: "#646A88",
      accent: "#7CF5D0",
      ring: "#8B7CF6",
    },
  },
  {
    key: "brasa",
    name: "Ember",
    tagline: "Dunes at dusk, lo-fi",
    appearance: "dark",
    display: SERIF,
    scenery: "brasa",
    swatch: ["#FF8A3D", "#FF4F7B", "#7A3CFF"],
    atmosphere: {
      fields: [
        ["rgba(255, 138, 61, 0.50)", 0, 104, 60],
        ["rgba(255, 79, 123, 0.38)", 100, 96, 54],
        ["rgba(122, 60, 255, 0.40)", 96, -4, 56],
        ["rgba(255, 180, 90, 0.16)", 8, 0, 44],
      ],
    },
    colors: {
      background: "#120E0D",
      sidebar: "#0D0A09",
      sidebarHover: "#1B1513",
      sidebarSelected: "#261D19",
      raised: "#1A1412",
      control: "#221A17",
      surface3: "#3A2419",
      surface4: "#34271F",
      border: "#2A201C",
      foreground: "#F7EEE7",
      mutedForeground: "#B39F92",
      foregroundExtraMuted: "#7A675C",
      accent: "#FF9F45",
      ring: "#FF7A59",
    },
  },
  {
    key: "pixel",
    name: "Pixel",
    tagline: "Pixel-art lighthouse, green phosphor",
    appearance: "dark",
    display: PIXEL,
    scenery: "pixel",
    swatch: ["#B6F36B", "#2BD9A0", "#1E2923"],
    atmosphere: {
      fields: [
        ["rgba(182, 243, 107, 0.22)", 50, 112, 70],
        ["rgba(43, 217, 160, 0.20)", 100, 0, 50],
      ],
      dither: "rgba(182, 243, 107, 0.55)",
      scanlines: true,
    },
    colors: {
      background: "#0E1311",
      sidebar: "#0A0E0C",
      sidebarHover: "#141B18",
      sidebarSelected: "#1B2420",
      raised: "#121915",
      control: "#18211C",
      surface3: "#1E2E23",
      surface4: "#26352C",
      border: "#1E2923",
      foreground: "#E4F5E8",
      mutedForeground: "#8FA897",
      foregroundExtraMuted: "#5E7365",
      accent: "#B6F36B",
      ring: "#B6F36B",
    },
  },
  {
    key: "grafito",
    name: "Graphite",
    tagline: "Plain, no painting",
    appearance: "dark",
    display: GROTESK,
    scenery: null,
    swatch: ["#17171A", "#2A2A2F", "#A898FF"],
    atmosphere: null,
    colors: {
      background: "#0F0F11",
      sidebar: "#0B0B0C",
      sidebarHover: "#161618",
      sidebarSelected: "#1E1E21",
      raised: "#17171A",
      control: "#1E1E22",
      surface3: "#1F1E27",
      surface4: "#2A2A2F",
      border: "#232327",
      foreground: "#F3F3F5",
      mutedForeground: "#A1A1A8",
      foregroundExtraMuted: "#6C6C73",
      accent: "#A898FF",
      ring: "#8B7CF6",
    },
  },
];

/**
 * The Faro theme whose background is this surface colour, if any. Any notation works (#rgb,
 * #rrggbbaa, rgb()), and a host that rounds or tints the colour slightly still matches: the nearest
 * background within a small distance wins. The closest two Faro backgrounds sit ~3.7 apart, so the
 * tolerance stays under half that.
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
    client.addTheme({ id: theme.key, name: `Faro ${theme.name}`, appearance: theme.appearance, colors: theme.colors }),
  );
}
