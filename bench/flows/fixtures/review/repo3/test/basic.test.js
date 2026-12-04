import test from "node:test";
import assert from "node:assert/strict";
import { LruCache } from "../src/cache.js";

test("stores and reads", () => {
  const cache = new LruCache(2);
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
});
