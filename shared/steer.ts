/**
 * Steer and Interrupt from the composer. A steer made through Faro waits a few seconds on the agent
 * (so you can cancel, edit or send it now); an interrupt goes at once. Either leaves a small mark in
 * the chat. The hold lives on the agent's metadata so every device sees it, and the daemon is what
 * sends it when the time is up, so closing the window can't lose it.
 */
import { z } from "zod";

export const STEER_META = "faro.steer";
export type SendMode = "steer" | "interrupt";

export type SteerHold = {
  id: string;
  text: string;
  mode: SendMode;
  /** When it was written, ISO. */
  at: string;
  /** Epoch ms when the daemon sends it. 0 once a send failed and it waits for you. */
  until: number;
  /** Set when the last try to send failed. */
  error?: string;
};

export const HOLD_DEFAULT_S = 3;
export const HOLD_MAX_S = 10;
/** A hold older than this is stale: the daemon was down for too long to still mean it. */
export const HOLD_STALE_MS = 10 * 60_000;

export const holdMs = (seconds: number | null | undefined): number => Math.max(0, Math.min(HOLD_MAX_S, Math.round(seconds ?? HOLD_DEFAULT_S))) * 1000;

export function readSteer(metadata: Readonly<Record<string, unknown>> | null | undefined): SteerHold | null {
  const raw = metadata?.[STEER_META];
  if (!raw || typeof raw !== "object") return null;
  const h = raw as Partial<SteerHold>;
  if (typeof h.id !== "string" || typeof h.text !== "string" || !h.text.trim()) return null;
  return {
    id: h.id,
    text: h.text,
    mode: h.mode === "interrupt" ? "interrupt" : "steer",
    at: typeof h.at === "string" ? h.at : new Date(0).toISOString(),
    until: typeof h.until === "number" && Number.isFinite(h.until) ? h.until : 0,
    ...(typeof h.error === "string" && h.error ? { error: h.error } : {}),
  };
}

/** Milliseconds until it goes; 0 when due or waiting on you. */
export const holdLeft = (hold: Pick<SteerHold, "until">, now: number): number => (hold.until > 0 ? Math.max(0, hold.until - now) : 0);

/** A failed hold doesn't count down: it waits for Now, Edit or Cancel. */
export const holdWaits = (hold: Pick<SteerHold, "until" | "error">): boolean => !!hold.error || hold.until <= 0;

/** How long the whole window is, from the hold's own two clocks (so a skewed clock doesn't matter). */
export const holdWindow = (hold: Pick<SteerHold, "at" | "until">): number => Math.max(0, hold.until - Date.parse(hold.at)) || 0;

/**
 * The words on the pill: "Steers in 3 s" while it counts down. `leftMs` is what the client thinks
 * is left, counted on its own clock from when it first saw the hold; it never reads 0, since the
 * hold is gone the moment it goes.
 */
export function holdLabel(hold: SteerHold, leftMs: number): { title: string; vars: Record<string, string | number> } {
  const text = hold.text.replace(/\s+/g, " ").trim();
  const clip = text.length > 44 ? `${text.slice(0, 43)}…` : text;
  if (hold.error) return { title: "Not sent: {text}", vars: { text: clip } };
  const s = Math.max(1, Math.ceil(leftMs / 1000));
  if (hold.mode === "interrupt") return { title: "Interrupts in {s} s: {text}", vars: { s, text: clip } };
  return { title: "Steers in {s} s: {text}", vars: { s, text: clip } };
}

/** Two messages typed inside one window go as one: the later text follows the earlier, and an interrupt wins. */
export function mergeHold(old: SteerHold | null, text: string, mode: SendMode): { text: string; mode: SendMode } {
  if (!old) return { text, mode };
  return { text: `${old.text.trimEnd()}\n\n${text}`, mode: old.mode === "interrupt" || mode === "interrupt" ? "interrupt" : "steer" };
}

export const MARK_TEXT: Record<SendMode, { title: string; detail: string }> = {
  steer: { title: "Steered", detail: "Joins at the next step" },
  interrupt: { title: "Interrupted", detail: "Stopped here, then started on your message" },
};

export const markData = z.object({ mode: z.enum(["steer", "interrupt"]) });
export type MarkData = z.output<typeof markData>;

export const newSteerId = (): string => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
