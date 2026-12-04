import assert from "node:assert/strict";
import { WINDOW_SIZE, nextWindowLimit, windowSlice } from "../client/sidebar/window.ts";

const makeItems = (n) => Array.from({ length: n }, (_, i) => ({ key: `ws:${i}` }));

// 1. Small lists (<= 50) render all items untouched.
{
  const items = makeItems(50);
  const res = windowSlice(items, WINDOW_SIZE, (x) => x.key, null);
  assert.equal(res.slice.length, 50);
  assert.equal(res.remaining, 0);
  assert.equal(res.truncated, false);
}

// 2. Large lists (> 50) cap initial mount at 50 rows while reporting remaining count.
{
  const items = makeItems(120);
  const first = windowSlice(items, WINDOW_SIZE, (x) => x.key, null);
  assert.equal(first.slice.length, 50);
  assert.equal(first.remaining, 70);
  assert.equal(first.truncated, true);
  assert.equal(first.slice[0].key, "ws:0");
  assert.equal(first.slice[49].key, "ws:49");
}

// 3. Active workspace beyond the window stays visible without exceeding the cap.
{
  const items = makeItems(120);
  const withActive = windowSlice(items, WINDOW_SIZE, (x) => x.key, "ws:99");
  assert.equal(withActive.slice.length, 50);
  assert.equal(withActive.remaining, 70);
  assert.ok(withActive.slice.some((x) => x.key === "ws:99"));
  assert.equal(withActive.slice[49].key, "ws:99");
}

// 4. Progressive chunk stepping loads 50 at a time up to total.
{
  let limit = WINDOW_SIZE;
  limit = nextWindowLimit(limit, 120);
  assert.equal(limit, 100);
  const second = windowSlice(makeItems(120), limit, (x) => x.key, null);
  assert.equal(second.slice.length, 100);
  assert.equal(second.remaining, 20);
  limit = nextWindowLimit(limit, 120);
  assert.equal(limit, 120);
  const final = windowSlice(makeItems(120), limit, (x) => x.key, null);
  assert.equal(final.slice.length, 120);
  assert.equal(final.remaining, 0);
  assert.equal(final.truncated, false);
}

console.log("sidebar-window: ok");
