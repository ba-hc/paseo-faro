/**
 * The rules behind Faro's overlays, kept free of React so the tests can run them: where a popover
 * sits so it never leaves the window, how long a tooltip waits and where it shows, and how the
 * undo toasts stack and fan out.
 */

// ── Popover ───────────────────────────────────────────────────────────────────────────────────

export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { width: number; height: number };

/** Space between a popover and its anchor. */
export const POP_GAP = 6;
/** Space a popover keeps clear of the window's edges. */
export const POP_MARGIN = 8;
/** The least height a popover keeps when the window is tight; its list scrolls inside. */
export const POP_MIN = 180;

export type PopFrame = {
  left: number;
  width: number;
  /** Set when it opens downward. */
  top?: number;
  /** Set when it opens upward (distance from the window's bottom edge). */
  bottom?: number;
  maxHeight: number;
  /** The edge it grows from: its top (opening down) or its bottom (opening up). */
  from: "top" | "bottom";
};

/**
 * A popover's frame by its anchor: below it when there's room (or more room than above), else
 * above; lined up with the anchor's left or right edge; never past the window's edges. When
 * neither side fits the least height, it slides over the anchor rather than off the window.
 */
export function placePopover(anchor: Rect, win: Size, o: { width: number; maxHeight: number; align: "start" | "end" }): PopFrame {
  const width = Math.max(0, Math.min(o.width, win.width - POP_MARGIN * 2));
  const left = Math.max(POP_MARGIN, Math.min(o.align === "end" ? anchor.x + anchor.w - width : anchor.x, win.width - width - POP_MARGIN));
  const below = win.height - (anchor.y + anchor.h) - POP_GAP - POP_MARGIN;
  const above = anchor.y - POP_GAP - POP_MARGIN;
  const down = below >= Math.min(o.maxHeight, 420) || below >= above;
  const fits = Math.max(0, win.height - POP_MARGIN * 2);
  const maxHeight = Math.min(o.maxHeight, fits, Math.max(down ? below : above, Math.min(POP_MIN, fits)));
  if (down) {
    const top = Math.max(POP_MARGIN, Math.min(anchor.y + anchor.h + POP_GAP, win.height - POP_MARGIN - maxHeight));
    return { left, width, top, maxHeight, from: "top" };
  }
  const bottom = Math.max(POP_MARGIN, Math.min(win.height - anchor.y + POP_GAP, win.height - POP_MARGIN - maxHeight));
  return { left, width, bottom, maxHeight, from: "bottom" };
}

// ── Tooltip ───────────────────────────────────────────────────────────────────────────────────

/** How long a pointer rests on a control before its tooltip shows. */
export const TIP_DELAY_MS = 480;
/** Moving on to the next control within this of the last tip shows the next one almost at once, like macOS. */
export const TIP_WARM_MS = 600;
export const TIP_WARM_DELAY_MS = 40;
/** Space between a tooltip and its control, and kept clear of the window's edges. */
export const TIP_GAP = 7;
export const TIP_MARGIN = 8;

/** The wait before a tooltip shows, given when the last one hid (0: none yet). */
export function tipDelay(now: number, lastHiddenAt: number): number {
  return lastHiddenAt > 0 && now - lastHiddenAt < TIP_WARM_MS ? TIP_WARM_DELAY_MS : TIP_DELAY_MS;
}

/**
 * Where a tooltip goes: centred under its control, or over it when there's no room below, and
 * never past the window's edges.
 */
export function placeTip(
  target: { left: number; top: number; bottom: number; width: number },
  tip: { w: number; h: number },
  win: Size,
): { left: number; top: number; below: boolean } {
  const left = Math.max(TIP_MARGIN, Math.min(win.width - tip.w - TIP_MARGIN, target.left + target.width / 2 - tip.w / 2));
  const under = target.bottom + TIP_GAP;
  if (under + tip.h <= win.height - TIP_MARGIN) return { left: Math.round(left), top: Math.round(under), below: true };
  const over = target.top - TIP_GAP - tip.h;
  return { left: Math.round(left), top: Math.round(Math.max(TIP_MARGIN, over)), below: false };
}

// ── Toast stack ───────────────────────────────────────────────────────────────────────────────

/** At most this many toasts wait at once; a newer one sends the oldest. */
export const TOAST_MAX = 3;
export const TOAST_WIDTH = 348;
/** How far each card behind the front one peeks out, and how much smaller it is. */
export const TOAST_PEEK = 11;
export const TOAST_SCALE_STEP = 0.05;
/** The gap between cards once the stack fans out. */
export const TOAST_GAP = 8;

export type Slot = { y: number; scale: number; opacity: number; z: number };

/**
 * Where each card of a stack sits, newest first. Collapsed, the newest is in front and the others
 * tuck in behind it, each a little smaller, their far edges peeking out by TOAST_PEEK; fanned out,
 * they line up with TOAST_GAP between them. `anchor` is the edge the stack hangs from: "bottom"
 * grows upward (negative y), "top" grows downward. Scale each card about its edge away from the
 * anchor (the top of a bottom stack), so the peeking edges stay where the slots put them.
 */
export function stackSlots(heights: readonly number[], expanded: boolean, anchor: "top" | "bottom" = "bottom"): Slot[] {
  const dir = anchor === "bottom" ? -1 : 1;
  const front = heights[0] ?? 0;
  let run = 0;
  return heights.map((h, i) => {
    const z = heights.length - i;
    if (expanded) {
      const y = dir * run;
      run += h + TOAST_GAP;
      return { y: y || 0, scale: 1, opacity: 1, z };
    }
    if (i === 0) return { y: 0, scale: 1, opacity: 1, z };
    return { y: dir * (front - h + i * TOAST_PEEK) || 0, scale: 1 - i * TOAST_SCALE_STEP, opacity: i >= TOAST_MAX ? 0 : 1, z };
  });
}

/** A new item joins the front of a stack (newest first); past `max`, the oldest come off it. */
export function admit<T>(stack: readonly T[], next: T, max = TOAST_MAX): { stack: T[]; over: T[] } {
  const all = [next, ...stack];
  return { stack: all.slice(0, max), over: all.slice(max) };
}

/** What's left of a clock that ran from `resumedAt` (null: held) with `left` ms to go then. */
export function timeLeft(left: number, resumedAt: number | null, now: number): number {
  return resumedAt === null ? left : Math.max(0, left - (now - resumedAt));
}
