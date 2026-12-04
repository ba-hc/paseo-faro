import type { PluginAgentSnapshot, PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { waitsOnAnswer } from "../shared/recap";
import { readWaiting } from "../shared/waiting";

export type Colors = PluginTheme["colors"];
export type Hover = { hovered?: boolean; pressed?: boolean };

/** The red, green and blue (0-255) of a #rgb, #rrggbb(aa), rgb() or rgba() colour; null when it isn't one. */
export function rgbOf(color: string): [number, number, number] | null {
  const s = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((h) => h + h).join("") : hex.slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  return fn ? [Number(fn[1]), Number(fn[2]), Number(fn[3])] : null;
}

const channel = (v: number): number => {
  const x = v / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: readonly number[]): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** The WCAG contrast ratio of two colours (1 to 21); null when either isn't a colour. */
export function contrastRatio(a: string, b: string): number | null {
  const x = rgbOf(a);
  const y = rgbOf(b);
  if (!x || !y) return null;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

const inks = new Map<string, string>();

/**
 * The theme's accent for text: as it is when it reads at 4.5:1 on the page, a card and a control, otherwise
 * mixed toward the foreground just far enough that it does (WCAG 1.4.3). Paseo's default dark accent
 * reads at 2.5:1 as small text on its own background; fills and dots keep the accent itself.
 */
export function accentInk(c: Colors): string {
  return legible(c.accent, c);
}

/** Any theme colour as text (a status green, a danger red): mixed toward the foreground until it reads at 4.5:1 on every surface. */
export function legible(color: string, c: Colors): string {
  const key = `${color}|${c.surface0}|${c.surface1}|${c.surface2}|${c.foreground}`;
  const known = inks.get(key);
  if (known) return known;
  const a = rgbOf(color);
  const f = rgbOf(c.foreground);
  const reads = (ink: string) => [c.surface0, c.surface1, c.surface2].every((bg) => (contrastRatio(ink, bg) ?? 21) >= 4.5);
  let ink = color;
  if (a && f && !reads(color)) {
    ink = c.foreground;
    for (let t = 0.05; t < 1; t += 0.05) {
      const mixed = `#${a.map((v, i) => Math.round(v + (f[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
      if (reads(mixed)) {
        ink = mixed;
        break;
      }
    }
  }
  if (inks.size >= 64) inks.clear();
  inks.set(key, ink);
  return ink;
}

/**
 * Geist on desktop and web (loaded with the Faro look), Apple's system faces where Geist isn't
 * there (phones), then Segoe. Display titles use Geist too, tracked tight.
 */
export const SANS = "'Geist', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
export const DISPLAY = "'Geist', -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI Variable Display', system-ui, sans-serif";
export const MONO = "'Geist Mono', ui-monospace, 'SF Mono', 'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, monospace";

/**
 * One concentric radius scale: 20 for what floats (Home composer, toasts, sheets), 18 for the chat
 * composer, 14 for cards in the stream, 12 for controls inside them, 6 for badges and kbd keys.
 * Use these, not literals.
 * Pixel steps the corners down (6 cards, 4 controls and chips) to sit with its pixel type and
 * scanlines; `setStepped` switches the scale and every surface reads it on its next render.
 */
type Radii = { float: number; composer: number; card: number; control: number; badge: number; chip: number; mark: number };
const ROUND: Radii = { float: 20, composer: 18, card: 14, control: 12, badge: 6, chip: 999, mark: 5 };
const STEPPED: Radii = { float: 10, composer: 10, card: 6, control: 4, badge: 2, chip: 4, mark: 3 };
let radii: Radii = ROUND;
export const R: Readonly<Radii> = {
  get float() {
    return radii.float;
  },
  get composer() {
    return radii.composer;
  },
  get card() {
    return radii.card;
  },
  get control() {
    return radii.control;
  },
  get badge() {
    return radii.badge;
  },
  get chip() {
    return radii.chip;
  },
  get mark() {
    return radii.mark;
  },
};

/** Stepped corners on (the Pixel theme) or off. True when it changed. */
export function setStepped(on: boolean): boolean {
  const next = on ? STEPPED : ROUND;
  if (next === radii) return false;
  radii = next;
  return true;
}

export const isStepped = (): boolean => radii === STEPPED;

/** Quick out, soft landing: boot, intro and sweeps. */
export const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** The fluid curve almost everything moves on: panels, thumbs, crossfades, reveals. */
export const EASE_FLUID = "cubic-bezier(0.32, 0.72, 0, 1)";
/** Hovers and small fills. */
export const EASE_OUT = "cubic-bezier(0.215, 0.61, 0.355, 1)";

/**
 * A damped spring as a CSS easing: the curve it traces from 0 to 1, sampled into linear() so the
 * browser plays it with no JavaScript (Chromium 113, Safari 17.2, Firefox 112; older browsers fall
 * back to their default ease). `ms` is how long the spring takes to settle, for animations that
 * keep its own timing.
 */
export function springCss(stiffness: number, damping: number, mass = 1): { easing: string; ms: number } {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const at = (t: number): number => {
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
    }
    if (zeta > 1) {
      // Overdamped: two real roots, not the critical curve below.
      const wd = w0 * Math.sqrt(zeta * zeta - 1);
      return 1 - Math.exp(-zeta * w0 * t) * (Math.cosh(wd * t) + ((zeta * w0) / wd) * Math.sinh(wd * t));
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  };
  let end = 0.05;
  for (let t = 0; t < 3; t += 0.004) if (Math.abs(1 - at(t)) > 0.002) end = t;
  const n = 32;
  const points = Array.from({ length: n + 1 }, (_, i) => (i === n ? 1 : Math.round(at((end * i) / n) * 1000) / 1000));
  return { easing: `linear(${points.join(", ")})`, ms: Math.round(end * 1000) };
}

/** Faro's base spring (motion.tsx SPRING.base) for CSS: hovers, presses, entrances. A 1% overshoot. */
export const SPRING_CSS = springCss(480, 36);
/** A looser one for things that change places: a 3% overshoot, settled in about 0.4 s. */
export const SPRING_MOVE_CSS = springCss(380, 30);

/** The popover shadow, also on tooltips: a hairline, a close soft drop and a long one. */
export const POP_SHADOW_LIGHT = "0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 2px 8px 0 rgba(0, 0, 0, 0.06), 0 -6px 12px 0 rgba(0, 0, 0, 0.03), 0 14px 28px 0 rgba(0, 0, 0, 0.08)";
export const POP_SHADOW_DARK = "inset 0 0 1px 0 rgba(255, 255, 255, 0.3), inset 0 0 0 0.5px rgba(255, 255, 255, 0.07), 0 0 0 0.5px rgba(0, 0, 0, 0.45), 0 22px 44px -14px rgba(0, 0, 0, 0.62)";

/**
 * Neutral surfaces by appearance. The theme speaks through its accent and its painting; sheets,
 * bubbles and wells stay neutral so every theme reads the same way.
 */
export type Neutral = {
  raised: string;
  pop: string;
  bubble: string;
  code: string;
  well: string;
  line: string;
  line2: string;
  hover: string;
  sel: string;
  shadowSide: string;
  shadowWin: string;
  shadowComp: string;
  shadowCompFocus: string;
  shadowHome: string;
  shadowCard: string;
  shadowCardHover: string;
  shadowPop: string;
};
export const NEUTRAL: { light: Neutral; dark: Neutral } = {
  light: {
    raised: "#FFFFFF",
    pop: "rgba(252, 252, 252, 0.86)",
    bubble: "#F1F0EE",
    code: "#F7F6F4",
    well: "rgba(0, 0, 0, 0.028)",
    line: "rgba(0, 0, 0, 0.085)",
    line2: "rgba(0, 0, 0, 0.055)",
    hover: "rgba(0, 0, 0, 0.04)",
    sel: "rgba(0, 0, 0, 0.06)",
    shadowSide: "inset 0 0 0 0.5px rgba(255, 255, 255, 0.6), 0 0 0 0.5px rgba(70, 35, 10, 0.1), 0 16px 40px -22px rgba(70, 35, 10, 0.4)",
    shadowWin: "0 0 0 0.5px rgba(70, 35, 10, 0.14), 0 24px 60px -28px rgba(70, 35, 10, 0.5)",
    shadowComp: "0 0 0 1px rgba(0, 0, 0, 0.07), 0 1px 2px rgba(0, 0, 0, 0.04), 0 14px 40px -18px rgba(0, 0, 0, 0.22)",
    shadowCompFocus: "0 0 0 1px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.04), 0 18px 48px -18px rgba(0, 0, 0, 0.28)",
    shadowHome: "0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 2px 4px rgba(70, 35, 10, 0.05), 0 30px 70px -24px rgba(40, 20, 10, 0.5)",
    shadowCard: "0 0 0 1px rgba(0, 0, 0, 0.055), 0 1px 2px rgba(0, 0, 0, 0.035)",
    shadowCardHover: "0 0 0 1px rgba(0, 0, 0, 0.085), 0 10px 24px -12px rgba(0, 0, 0, 0.2)",
    shadowPop: POP_SHADOW_LIGHT,
  },
  dark: {
    raised: "#1F1F23",
    pop: "rgba(34, 34, 39, 0.88)",
    bubble: "#28282D",
    code: "#18181B",
    well: "rgba(255, 255, 255, 0.03)",
    line: "rgba(255, 255, 255, 0.09)",
    line2: "rgba(255, 255, 255, 0.06)",
    hover: "rgba(255, 255, 255, 0.05)",
    sel: "rgba(255, 255, 255, 0.085)",
    shadowSide: "inset 0 0 0 0.5px rgba(255, 255, 255, 0.08), 0 16px 40px -22px rgba(0, 0, 0, 0.7)",
    shadowWin: "0 0 0 0.5px rgba(255, 255, 255, 0.08), 0 24px 60px -28px rgba(0, 0, 0, 0.8)",
    shadowComp: "0 0 0 1px rgba(255, 255, 255, 0.08), 0 14px 40px -18px rgba(0, 0, 0, 0.6)",
    shadowCompFocus: "0 0 0 1px rgba(255, 255, 255, 0.14), 0 18px 48px -18px rgba(0, 0, 0, 0.7)",
    shadowHome: "0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 30px 80px -24px rgba(0, 0, 0, 0.75)",
    shadowCard: "0 0 0 1px rgba(255, 255, 255, 0.06), 0 1px 2px rgba(0, 0, 0, 0.035)",
    shadowCardHover: "0 0 0 1px rgba(255, 255, 255, 0.09), 0 10px 24px -12px rgba(0, 0, 0, 0.2)",
    shadowPop: POP_SHADOW_DARK,
  },
};
export const neutral = (light: boolean): Neutral => (light ? NEUTRAL.light : NEUTRAL.dark);

/** Type scale: 13 body, 14.5 for what you read and write, 12.5 controls, 11.5 meta. */
export const T = {
  hero: 28,
  title: 20,
  prose: 14.5,
  body: 13,
  small: 12.5,
  micro: 11.5,
} as const;

/** Crew colours shared by both avatars: a `Glyph` and a `Mark` with the same seed have the same hue. */
export const CREW = ["#4BCB71", "#60A5FA", "#F6C951", "#F472B6", "#A78BFA", "#FB923C", "#2DD4BF", "#F87171"] as const;

/** The pastel of each crew colour, in the same order, with a dark ink of the same hue. */
const MARKS = [
  { bg: "#B9F2CF", fg: "#0D2A1A" },
  { bg: "#BFDDFB", fg: "#0D2438" },
  { bg: "#FCEBB0", fg: "#2E2205" },
  { bg: "#FBC9DD", fg: "#361123" },
  { bg: "#D9CFFF", fg: "#1B1338" },
  { bg: "#FFDCA8", fg: "#2E1C05" },
  { bg: "#C8EEF0", fg: "#0B2A2C" },
  { bg: "#FCCACA", fg: "#3A1010" },
] as const;

/** FNV-1a: the one seed hash for avatars. Seed agents with the agent id, workspaces with their lead agent's id. */
export function seedHash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** Red, green and blue of `a` mixed into `b` at share `t` (0 = all b), as #rrggbb. */
function mixHex(a: string, b: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(b) ?? [128, 128, 128];
  return `#${y.map((v, i) => Math.round(v + (x[i]! - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * On dark themes the pastels glare. There a mark is a deep shade of the same crew hue with pastel
 * eyes and a faint ring of its colour, so it sits with Aurora, Brasa and Grafito instead of
 * lighting up next to them.
 */
const DEEP_MARKS = CREW.map((hue, i) => ({ bg: mixHex(hue, "#141418", 0.42), fg: MARKS[i]!.bg, ring: alpha(hue, 0.4) }));

let darkLook = false;
/** The look's appearance, set where the theme is known (the sidebar); marks read it. */
export function setDarkLook(on: boolean): void {
  darkLook = on;
}

export function markFor(seed: string): { bg: string; fg: string; ring: string | null } {
  const i = seedHash(seed) % MARKS.length;
  return darkLook ? DEEP_MARKS[i]! : { ...MARKS[i]!, ring: null };
}

export function ago(iso: string | null | undefined): string {
  const then = Date.parse(iso ?? "");
  if (!Number.isFinite(then)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days}d`;
}

/** Brand spellings a model id writes in lower case. */
const MODEL_WORD: Record<string, string> = { deepseek: "DeepSeek", glm: "GLM", minimax: "MiniMax", openai: "OpenAI", xai: "xAI", qwen: "Qwen", kimi: "Kimi" };

/**
 * A model's name as people write it: "claude-opus-4-5" is "Opus 4.5", "gpt-6-mini" is "GPT-6 Mini",
 * "deepseek-v4.1-flash" is "DeepSeek V4.1 Flash". Short words with a digit ("o3") keep their case.
 */
export function modelLabel(provider: string, model?: string | null): string {
  // An empty model id (a lane that has not been chosen yet) still names its provider.
  const named = model?.trim() || provider.trim();
  const raw = named.split("/").filter(Boolean).pop() ?? named;
  const words = raw
    .replace(/^claude-/, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => {
      const brand = MODEL_WORD[w.toLowerCase()];
      if (brand) return brand;
      if (/^gpt$/i.test(w)) return "GPT";
      if (/^v\d/i.test(w)) return w.toUpperCase();
      return /^[a-z]{2,}/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w;
    });
  // "GPT 6" is written "GPT-6".
  if (words[0] === "GPT" && words[1] && /^\d/.test(words[1])) words.splice(0, 2, `GPT-${words[1]}`);
  return words.join(" ");
}

export function folderName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

// ── Status ────────────────────────────────────────────────────────────────────────────────────

export type Bucket = "needs" | "running" | "rest";

export const BUCKETS: ReadonlyArray<{ key: Bucket; title: string; hint: string }> = [
  { key: "needs", title: "Needs you", hint: "Asking or failed" },
  { key: "running", title: "Working", hint: "Mid-turn" },
  { key: "rest", title: "Done", hint: "Nothing pending" },
];

/** Only a question, a permission, a plan or a failure needs you. A finished turn is just unread. */
export function agentBucket(agent: PluginAgentSnapshot): Bucket {
  if (agent.status === "error" || agent.attentionReason === "permission" || agent.attentionReason === "error") return "needs";
  if (readWaiting(agent.metadata) || waitsOnAnswer(agent)) return "needs";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  return "rest";
}

/** Finished since you last opened it. Shown as a dot and a bolder title, never as a task. */
export const isUnread = (agent: PluginAgentSnapshot) => agent.requiresAttention && agentBucket(agent) === "rest";

export function workspaceBucket(ws: PluginWorkspaceSnapshot): Bucket {
  switch (ws.indicator) {
    case "needs_input":
    case "failed":
      return "needs";
    case "running":
      return "running";
    default:
      return "rest";
  }
}

export const workspaceUnread = (ws: PluginWorkspaceSnapshot) => ws.indicator === "attention";

export function bucketTone(bucket: Bucket, c: Colors, failed = false): { color: string; label: string } {
  switch (bucket) {
    case "needs":
      return failed ? { color: c.statusDanger, label: "Failed" } : { color: c.statusWarning, label: "Needs you" };
    case "running":
      return { color: c.accent, label: "Working" };
    default:
      return { color: c.foregroundMuted, label: "Done" };
  }
}

/** Red, green and blue of a theme colour: hex with 3, 4, 6 or 8 digits, or rgb()/rgba(). */
export function channels(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const full = hex.length <= 4 ? hex.slice(0, 3).replace(/./g, (d) => d + d) : hex.slice(0, 6);
    const n = parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** A semi-transparent version of a theme colour; one it can't read comes back unchanged. */
export function alpha(color: string, a: number): string {
  const rgb = channels(color);
  return rgb ? `rgba(${rgb.join(", ")}, ${a})` : color;
}

export function isLight(hex: string): boolean {
  const rgb = channels(hex);
  if (!rgb) return false;
  const n = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255 > 0.5;
}

/** Ink that reads on a filled badge: near-black on light fills (amber, mint), white on dark ones. */
export const inkOn = (bg: string): string => (isLight(bg) ? "#141418" : "#FFFFFF");

/** The one divider colour between rows and inside cards. */
export const hairline = (c: Colors): string => alpha(c.foreground, 0.07);

/** Display names for the roles Faro gives agents. */
export function roleLabel(role: string | null | undefined): string | null {
  switch (role) {
    case "captain":
      return "captain";
    case "critic":
      return "critic";
    case "judge":
      return "judge";
    case "swarm":
      return "arena";
    case "hive":
      return "swarm";
    case "council":
      return "council";
    case "council-chair":
      return "council chair";
    default:
      return role || null;
  }
}

/** Agents Faro lists: visible, top-level or dispatched, never helpers. */
export const isListed = (agent: PluginAgentSnapshot) => !agent.background;
export const isCaptain = (agent: PluginAgentSnapshot) => agent.labels["faro/role"] === "captain";
export const isPending = (agent: PluginAgentSnapshot) => isListed(agent) && agentBucket(agent) === "needs";
export const byActivity = (a: PluginAgentSnapshot, b: PluginAgentSnapshot) => b.lastActivityAt.localeCompare(a.lastActivityAt);
