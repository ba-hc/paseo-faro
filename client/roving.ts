/**
 * The sidebar as one Tab stop (4.15): Tab lands on one row; the arrows, Home and End move between
 * rows and section headers; Enter (the row's own press) opens a thread or folds a section. Pure,
 * so the tests can run it.
 */

export type RovingKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

export const isRovingKey = (key: string): key is RovingKey => key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End";

/**
 * Where a key takes focus from `current` in `keys` (the visible stops, top to bottom): one down or
 * up, stopping at the ends, or the first or last. With no current stop, down and Home go to the
 * first and up and End to the last.
 */
export function rovingMove(keys: readonly string[], current: string | null, key: RovingKey): string | null {
  if (!keys.length) return null;
  const at = current === null ? -1 : keys.indexOf(current);
  switch (key) {
    case "Home":
      return keys[0]!;
    case "End":
      return keys[keys.length - 1]!;
    case "ArrowDown":
      return keys[at < 0 ? 0 : Math.min(keys.length - 1, at + 1)]!;
    case "ArrowUp":
      return keys[at < 0 ? keys.length - 1 : Math.max(0, at - 1)]!;
  }
}

/**
 * The one stop Tab lands on: the last one you used if it is still there, else the open thread,
 * else the first. Every other stop has tabIndex -1.
 */
export function tabStop(keys: readonly string[], last: string | null, open: string | null): string | null {
  if (last && keys.includes(last)) return last;
  if (open && keys.includes(open)) return open;
  return keys[0] ?? null;
}
