/**
 * Pins on the screenshots of a UI turn: numbered points and framed areas the user drops on the
 * Before, After or Live frame, each with a note. Positions are fractions (0 to 1) of the picture
 * itself, never of the box it sits in, so a pin means the same thing on a phone, on a wide window
 * and in the PNG the agent receives. Pure functions only: the card, the daemon and the tests share them.
 */

export type Frame = "before" | "after" | "live";
export const FRAMES: readonly Frame[] = ["before", "after", "live"];

export type Pin = {
  id: string;
  frame: Frame;
  /** Top-left corner of an area, or the point itself. */
  x: number;
  y: number;
  /** Set together for an area. */
  w?: number;
  h?: number;
  text: string;
};

/** More than this on one card stops being a note and starts being a review. */
export const MAX_PINS = 24;
export const NOTE_MAX = 500;
/** A drag shorter than this many pixels is a tap, a frame smaller than it is a point. */
export const DRAG_PX = 6;
export const MIN_AREA_PX = 10;

export const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

export const isArea = (p: Pick<Pin, "w" | "h">): boolean => p.w != null && p.h != null && p.w > 0 && p.h > 0;

/** English; the client translates it. */
export const FRAME_NAME: Readonly<Record<Frame, string>> = { before: "Before", after: "After", live: "Live" };

/** A frame name the stored data may carry, else null (old or hand-edited metadata). */
export const asFrame = (v: unknown): Frame | null => (v === "before" || v === "after" || v === "live" ? v : null);

/** A fresh id that no pin on the card uses. */
export function newPinId(pins: readonly Pin[], seed: number = Date.now()): string {
  const used = new Set(pins.map((p) => p.id));
  let n = seed;
  let id = `p${n.toString(36)}`;
  while (used.has(id)) id = `p${(++n).toString(36)}`;
  return id;
}

/**
 * What a press-and-drag on a frame means. `box` is the frame's size on screen in px, so "moved a
 * little" is measured in what the finger felt, not in fractions. A press that barely moved, or an
 * area too small to frame anything, is a point.
 */
export function shapeOf(x0: number, y0: number, x1: number, y1: number, boxW: number, boxH: number): Pick<Pin, "x" | "y" | "w" | "h"> {
  const ax = clamp01(x0);
  const ay = clamp01(y0);
  const bx = clamp01(x1);
  const by = clamp01(y1);
  const w = Math.abs(bx - ax);
  const h = Math.abs(by - ay);
  const moved = Math.hypot(w * boxW, h * boxH);
  if (moved < DRAG_PX || w * boxW < MIN_AREA_PX || h * boxH < MIN_AREA_PX) return { x: ax, y: ay };
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w, h };
}

/** Where a `contain`-fitted picture of `imgW` x `imgH` sits in a `boxW` x `boxH` box. */
export function fitRect(boxW: number, boxH: number, imgW: number, imgH: number): { left: number; top: number; width: number; height: number } {
  if (!(boxW > 0) || !(boxH > 0) || !(imgW > 0) || !(imgH > 0)) return { left: 0, top: 0, width: Math.max(0, boxW), height: Math.max(0, boxH) };
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const width = imgW * scale;
  const height = imgH * scale;
  return { left: (boxW - width) / 2, top: (boxH - height) / 2, width, height };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The first bytes of a base64 string, decoded by hand: phones don't all have atob or Buffer. */
function base64Head(text: string): number[] {
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of text) {
    const v = B64.indexOf(ch);
    if (v < 0) break;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

/** A PNG's pixel size from its header, in a data URL or bare base64; null for anything else. */
export function pngSize(source: string | null | undefined): { w: number; h: number } | null {
  if (!source) return null;
  const comma = source.indexOf(",");
  const bytes = base64Head((comma >= 0 ? source.slice(comma + 1) : source).slice(0, 40));
  // 8 bytes of signature, 4 of length, "IHDR", then width and height as 32-bit big-endian numbers.
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
  const be = (at: number) => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
  const w = be(16);
  const h = be(20);
  return w > 0 && h > 0 && w < 100_000 && h < 100_000 ? { w, h } : null;
}

/** A pin moved to a new spot, kept inside the picture (an area keeps its size). */
export function moveTo(pin: Pin, x: number, y: number): Pin {
  const w = isArea(pin) ? pin.w! : 0;
  const h = isArea(pin) ? pin.h! : 0;
  return { ...pin, x: Math.max(0, Math.min(1 - w, Number.isFinite(x) ? x : pin.x)), y: Math.max(0, Math.min(1 - h, Number.isFinite(y) ? y : pin.y)) };
}

/** An arrow key's step: 1% of the picture, or 5% with Shift. */
export function nudge(pin: Pin, dx: -1 | 0 | 1, dy: -1 | 0 | 1, big = false): Pin {
  const step = big ? 0.05 : 0.01;
  return moveTo(pin, pin.x + dx * step, pin.y + dy * step);
}

export function withText(pins: readonly Pin[], id: string, text: string): Pin[] {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
  if (!clean) return pins.slice();
  return pins.map((p) => (p.id === id ? { ...p, text: clean } : p));
}

/** Pins without the given ids, and what was taken out with where it was, so Undo can put it back. */
export function removePins(pins: readonly Pin[], ids: readonly string[]): { pins: Pin[]; removed: Array<{ index: number; pin: Pin }> } {
  const gone = new Set(ids);
  const removed: Array<{ index: number; pin: Pin }> = [];
  const kept: Pin[] = [];
  pins.forEach((p, index) => {
    if (gone.has(p.id)) removed.push({ index, pin: p });
    else kept.push(p);
  });
  return { pins: kept, removed };
}

/** Takes the pins removed by `removePins` back to where they were. */
export function restorePins(pins: readonly Pin[], removed: ReadonlyArray<{ index: number; pin: Pin }>): Pin[] {
  const out = pins.slice();
  for (const { index, pin } of [...removed].sort((a, b) => a.index - b.index)) {
    if (out.some((p) => p.id === pin.id)) continue;
    out.splice(Math.min(index, out.length), 0, pin);
  }
  return out;
}

/** The pins on any of these frames (what a view shows). */
export const pinsOn = (pins: readonly Pin[], frames: readonly Frame[]): Pin[] => pins.filter((p) => frames.includes(p.frame));

/** Pins in the order they were dropped, each with its number (1-based), the label that follows it everywhere. */
export const numbered = (pins: readonly Pin[]): Array<Pin & { n: number }> => pins.map((p, i) => ({ ...p, n: i + 1 }));

/** The frames the pins sit on, in the order Before, After, Live. */
export const framesOf = (pins: readonly Pin[]): Frame[] => FRAMES.filter((f) => pins.some((p) => p.frame === f));

/** The note a send carries when you wrote none, in English (the client translates the words around it). */
export const defaultMessage = (count: number): string => (count === 1 ? "Look at this pin." : `Look at these ${count} pins.`);

/**
 * Validates whatever sits in the agent's metadata for one card: a list of pins, or nothing. Old or
 * damaged data never throws; it just yields fewer pins.
 */
export function readPins(value: unknown): Pin[] {
  if (!Array.isArray(value)) return [];
  const out: Pin[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const frame = asFrame(r.frame);
    if (!frame || typeof r.id !== "string" || typeof r.x !== "number" || typeof r.y !== "number") continue;
    // Check the id as it is kept: two long ids that differ past the cut are one id here, and two pins
    // with one id would move, edit and delete together.
    const id = r.id.slice(0, 40);
    if (out.some((p) => p.id === id)) continue;
    const pin: Pin = { id, frame, x: clamp01(r.x), y: clamp01(r.y), text: typeof r.text === "string" ? r.text.slice(0, NOTE_MAX) : "" };
    if (typeof r.w === "number" && typeof r.h === "number" && r.w > 0 && r.h > 0) {
      pin.w = Math.min(clamp01(r.w), 1 - pin.x);
      pin.h = Math.min(clamp01(r.h), 1 - pin.y);
    }
    out.push(pin);
    if (out.length >= MAX_PINS) break;
  }
  return out;
}

/** The pins kept for one card, out of the agent's `faro.visual.pins` (a record of card id to pins). */
export function cardPins(meta: unknown, id: string): Pin[] {
  return meta && typeof meta === "object" ? readPins((meta as Record<string, unknown>)[id]) : [];
}

/** The fresh screenshot kept for a card, out of `faro.visual.live`: its file, and when it was taken so a new one isn't served from a cache. */
export function readLive(meta: unknown, id: string): { file: string; at: number } | null {
  if (!meta || typeof meta !== "object") return null;
  const v = (meta as Record<string, unknown>)[id];
  if (!v || typeof v !== "object") return null;
  const { file, at } = v as { file?: unknown; at?: unknown };
  return typeof file === "string" && /^[\w.-]+\.png$/.test(file) && typeof at === "number" ? { file, at } : null;
}

const pct = (v: number): number => Math.round(clamp01(v) * 100);

/** Where a pin is, in words an agent can use: percentages of the picture, and pixels when its size is known. */
export function whereText(p: Pin, size?: { w: number; h: number } | null): string {
  const px = (v: number, of: number) => Math.round(v * of);
  if (isArea(p)) {
    const base = `an area ${pct(p.w!)}% wide and ${pct(p.h!)}% tall, its top-left corner ${pct(p.x)}% across and ${pct(p.y)}% down`;
    return size ? `${base} (x ${px(p.x, size.w)}, y ${px(p.y, size.h)}, ${px(p.w!, size.w)} x ${px(p.h!, size.h)} px)` : base;
  }
  const base = `${pct(p.x)}% across and ${pct(p.y)}% down`;
  return size ? `${base} (x ${px(p.x, size.w)}, y ${px(p.y, size.h)} px)` : base;
}

export type PinsTextInput = {
  /** The card's id: its screenshots are `.faro/shots/<id>-<frame>.png`. */
  id: string;
  /** Pixel sizes of the screenshots that were read, per frame. */
  sizes?: Partial<Record<Frame, { w: number; h: number } | null>>;
  /** Frames whose picture travels with the message, drawn with its pins. */
  attached?: readonly Frame[];
  /** Your own words, before the pins. */
  note?: string;
};

/**
 * The message an agent receives for a set of pins: where each is and what to change, with the
 * numbers the marked pictures carry. Plain text on purpose: a model without vision still gets
 * every place and every note.
 */
export function pinsText(pins: readonly Pin[], input: PinsTextInput): string {
  const list = numbered(pins);
  const frames = framesOf(pins);
  const lines: string[] = [];
  lines.push(input.note?.trim() || defaultMessage(list.length));
  lines.push("");
  const where = frames.map((f) => `.faro/shots/${input.id}-${f}.png`).join(", ");
  const attached = (input.attached ?? []).filter((f) => frames.includes(f));
  lines.push(
    `The pins mark the UI change${where ? ` (${where})` : ""}.${attached.length ? ` The marked picture${attached.length > 1 ? "s are" : " is"} attached: each number is drawn where its pin sits.` : " Open the file to see the page."}`,
  );
  lines.push("");
  for (const p of list) {
    lines.push(`Pin ${p.n} on ${FRAME_NAME[p.frame]}, ${whereText(p, input.sizes?.[p.frame] ?? null)}:`);
    lines.push(`  ${p.text.trim() || "(no note)"}`);
  }
  lines.push("");
  lines.push("Fix what each pin points at, then check the page again.");
  return lines.join("\n");
}

/** The one-line label of a set of pins, in English: "3 pins on Before, After". */
export function pinsLabel(pins: readonly Pin[]): string {
  const frames = framesOf(pins).map((f) => FRAME_NAME[f]);
  return `${pins.length} ${pins.length === 1 ? "pin" : "pins"}${frames.length ? ` on ${frames.join(", ")}` : ""}`;
}
