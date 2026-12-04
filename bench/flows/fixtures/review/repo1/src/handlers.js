import { pageSlice, parseLimit } from "./limits.js";

export async function list(db, query) {
  const limit = parseLimit(query.limit);
  const page = Math.max(0, Number(query.page) || 0);
  const rows = await db.all("SELECT id, name FROM items ORDER BY id");
  const items = pageSlice(rows, page, limit);
  return { items, next: items.length < limit ? null : page + 1 };
}
