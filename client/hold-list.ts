/**
 * "Hold the list while you read" (1.16), without React: rows don't move under your pointer. While
 * the pointer rests on the list the order it had when it arrived stays on screen, and a pill says
 * "New order waits"; a press, or leaving the list, lets the new order in. Pure, so the tests can run it.
 */

/** A press in the list lets the new order in, and the hold doesn't take hold again for this long. */
export const RELEASE_MS = 1_500;
/** Moving from one row to the next leaves the list for a moment; it isn't leaving. */
export const LEAVE_MS = 200;

/** Whether the list is held: it is on, the pointer is on it, and you didn't just press something. */
export function holdsNow(s: { enabled: boolean; hovering: boolean; pressedAt: number; now: number }): boolean {
  return s.enabled && s.hovering && s.now - s.pressedAt >= RELEASE_MS;
}

/**
 * What to draw. Held: the view as it was when the hold began, and whether the live order differs
 * (the pill). Not held: the live view. `shape` is a string that changes when rows come, go or move.
 */
export function holdView<T>(s: { holding: boolean; held: T | null; live: T; shape: (view: T) => string }): { view: T; held: T | null; waits: boolean } {
  if (!s.holding) return { view: s.live, held: null, waits: false };
  const held = s.held ?? s.live;
  return { view: held, held, waits: s.shape(held) !== s.shape(s.live) };
}

/** A list's shape: each section's rows in order, so a row coming, going or moving changes it. */
export function shapeOf(sections: ReadonlyArray<readonly [string, readonly string[]]>): string {
  return sections.map(([id, keys]) => `${id}:${keys.join(",")}`).join("|");
}
