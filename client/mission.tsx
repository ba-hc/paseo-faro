import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { MissionMath } from "./mission/math";
import { MissionScreenView } from "./mission/screen";

// ── Layout math (pure; tests/mission-port.test.mjs runs this block) ──

/** "Needs you" cards: at least 250 px wide and 10 apart, as many to a row as fit (CSS auto-fill minmax(250px, 1fr)). */
export const NEED_MIN = 250;
export const NEED_GAP = 10;
/** From this width the board's lanes sit side by side and the list shows every column. */
export const WIDE_MIN = 640;

/** How many columns of at least `min` fit in `width` with `gap` between them; one at the least. */
export function gridColumns(width: number, min: number = NEED_MIN, gap: number = NEED_GAP): number {
  if (!(width > 0)) return 1;
  return Math.max(1, Math.floor((width + gap) / (min + gap)));
}

/** Each column's width, floored so rounding never pushes the last card onto a new row. */
export function gridCell(width: number, cols: number, gap: number = NEED_GAP): number {
  const n = Math.max(1, Math.floor(cols));
  return Math.max(0, Math.floor((width - gap * (n - 1)) / n));
}

/**
 * Whether a key focuses Mission's search: the "/" character, however the layout types it (Shift+7
 * on a Spanish keyboard), never with ⌘/Ctrl or Alt, a held key, inside a field or under a dialog.
 */
export function slashFocuses(k: { key: string; mod: boolean; alt: boolean; typing: boolean; dialog: boolean; repeat: boolean }): boolean {
  return k.key === "/" && !k.mod && !k.alt && !k.typing && !k.dialog && !k.repeat;
}

/** On screen: laid out (a screen Paseo keeps mounted while hidden measures zero) and inside the window. */
export function boxShows(box: { x: number; y: number; w: number; h: number } | null, viewW: number, viewH: number): boolean {
  return !!box && box.w > 0 && box.h > 0 && box.x < viewW && box.x + box.w > 0 && box.y < viewH && box.y + box.h > 0;
}

// ── end of layout math ──

const MISSION_MATH: MissionMath = { NEED_MIN, NEED_GAP, WIDE_MIN, gridColumns, gridCell, slashFocuses, boxShows };

export function MissionScreen(props: PluginScreenProps) {
  return <MissionScreenView {...props} math={MISSION_MATH} />;
}
