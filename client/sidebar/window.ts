/** Above this many rows in one section, mount in 50-row windows so large fleets stay snappy. */
export const WINDOW_SIZE = 50;

export type WindowSlice<T> = {
  slice: readonly T[];
  remaining: number;
  truncated: boolean;
};

/**
 * Keeps at most `limit` rows mounted in a section while ensuring `activeKey` (if present in
 * `items`) stays visible inside the slice rather than clipped past the fold.
 */
export function windowSlice<T>(
  items: readonly T[],
  limit: number,
  keyOf: (item: T) => string,
  activeKey: string | null = null,
): WindowSlice<T> {
  const cap = Math.max(1, Math.floor(limit));
  if (items.length <= cap) {
    return { slice: items, remaining: 0, truncated: false };
  }
  const head = items.slice(0, cap);
  if (activeKey === null || head.some((item) => keyOf(item) === activeKey)) {
    return { slice: head, remaining: items.length - head.length, truncated: true };
  }
  const activeIdx = items.findIndex((item) => keyOf(item) === activeKey);
  if (activeIdx < 0) {
    return { slice: head, remaining: items.length - head.length, truncated: true };
  }
  const slice = cap > 1 ? [...items.slice(0, cap - 1), items[activeIdx]!] : [items[activeIdx]!];
  return { slice, remaining: items.length - slice.length, truncated: true };
}

/** Advances a windowed section by one chunk without overshooting `total`. */
export function nextWindowLimit(current: number, total: number, chunk: number = WINDOW_SIZE): number {
  const step = Math.max(1, Math.floor(chunk));
  return Math.min(total, Math.max(step, Math.floor(current)) + step);
}

/**
 * A stable identity for a shown slice: the same keys in the same order give the same string, so a
 * parent can skip re-publishing a slice that only changed by array identity (the render loop that
 * a fresh `cutRows` array per render used to start).
 */
export function shownSignature<T>(slice: readonly T[], keyOf: (item: T) => string): string {
  return `${slice.length}:${slice.map(keyOf).join("\n")}`;
}
