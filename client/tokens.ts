import type { PluginAgentSnapshot, PluginTheme, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { waitsOnAnswer } from "../shared/recap";
import { readWaiting } from "../shared/waiting";

export type Colors = PluginTheme["colors"];
export type Hover = { hovered?: boolean; pressed?: boolean };

/**
 * Apple's system faces where they exist (SF Pro on macOS and iOS), Inter elsewhere: the closest
 * open face, loaded with optical sizes so headings tighten like SF Pro Display.
 */
export const SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
export const DISPLAY = "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI Variable Display', system-ui, sans-serif";
export const MONO = "ui-monospace, 'SF Mono', 'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, monospace";

/**
 * One concentric radius scale: 24 for what floats (composer, sheets, hero), 18 for cards in the
 * stream, 12 for controls inside them, 6 for badges and kbd keys. Use these, not literals.
 * Pixel steps the corners down (6 cards, 4 controls and chips) to sit with its pixel type and
 * scanlines; `setStepped` switches the scale and every surface reads it on its next render.
 */
type Radii = { float: number; composer: number; card: number; control: number; badge: number; chip: number; mark: number };
const ROUND: Radii = { float: 24, composer: 24, card: 18, control: 12, badge: 6, chip: 999, mark: 7 };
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

/** Type scale: 13 base, 11 uppercase labels with tracking. */
export const T = {
  hero: 28,
  title: 20,
  body: 13.5,
  small: 12.5,
  micro: 11,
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

export function modelLabel(provider: string, model?: string | null): string {
  const raw = (model ?? provider).split("/").pop() ?? provider;
  return raw
    .replace(/^claude-/, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .replace(/^gpt-/, "GPT-")
    .replace(/-/g, " ")
    .replace(/\b(opus|sonnet|haiku|fable)\b/i, (m) => m[0]!.toUpperCase() + m.slice(1));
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
