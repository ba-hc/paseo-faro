/** Above this many rows in one list, mount a 50-row window so large fleets stay snappy. */
export const WINDOW_SIZE = 50;

export type RowWindow<T> = {
  rows: readonly T[];
  remaining: number;
  truncated: boolean;
};

/**
 * Keeps at most `limit` rows mounted in a section while ensuring `activeKey` (if present in
 * `items`) stays visible inside the window rather than clipped past the fold.
 */
export function windowRows<T>(
  items: readonly T[],
  limit: number,
  keyOf: (item: T) => string,
  activeKey: string | null = null,
): RowWindow<T> {
  const cap = Math.max(1, Math.floor(limit));
  if (items.length <= cap) {
    return { rows: items, remaining: 0, truncated: false };
  }
  const head = items.slice(0, cap);
  if (activeKey === null || head.some((item) => keyOf(item) === activeKey)) {
    return { rows: head, remaining: items.length - head.length, truncated: true };
  }
  const activeIdx = items.findIndex((item) => keyOf(item) === activeKey);
  if (activeIdx < 0) {
    return { rows: head, remaining: items.length - head.length, truncated: true };
  }
  const rows = cap > 1 ? [...items.slice(0, cap - 1), items[activeIdx]!] : [items[activeIdx]!];
  return { rows, remaining: items.length - rows.length, truncated: true };
}

/** Advances a windowed section by one chunk without overshooting `total`. */
export function nextWindowLimit(current: number, total: number, chunk: number = WINDOW_SIZE): number {
  const step = Math.max(1, Math.floor(chunk));
  return Math.min(total, Math.max(step, Math.floor(current)) + step);
}

/** Sidebar-compatible name for the same pure windowing rule. */
export function windowSlice<T>(items: readonly T[], limit: number, keyOf: (item: T) => string, activeKey: string | null = null): WindowSlice<T> {
  const win = windowRows(items, limit, keyOf, activeKey);
  return { slice: win.rows, remaining: win.remaining, truncated: win.truncated };
}

export type WindowSlice<T> = { slice: readonly T[]; remaining: number; truncated: boolean };
