const MAX_LIMIT = 100;

export function parseLimit(raw, fallback = 20) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) return fallback;
  return value;
}

export function pageSlice(items, page, limit) {
  const start = page * limit;
  return items.slice(start, start + limit);
}
