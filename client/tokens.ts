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

export const R = { composer: 20, card: 14, control: 10, chip: 999, mark: 7 } as const;

/** Type scale: 13 base, 11 uppercase labels with tracking. */
export const T = {
  hero: 28,
  title: 20,
  body: 13.5,
  small: 12.5,
  micro: 11,
} as const;

/** Pastel avatar fills, picked from a seed so an agent keeps its colour. */
const MARKS = [
  { bg: "#B9F2CF", fg: "#0D2A1A" },
  { bg: "#BFDDFB", fg: "#0D2438" },
  { bg: "#FFDCA8", fg: "#2E1C05" },
  { bg: "#D9CFFF", fg: "#1B1338" },
  { bg: "#FBC9DD", fg: "#361123" },
  { bg: "#C8EEF0", fg: "#0B2A2C" },
] as const;

export function markFor(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return MARKS[hash % MARKS.length]!;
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
