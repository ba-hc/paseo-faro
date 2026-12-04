import assert from "node:assert/strict";
import test from "node:test";
import { slugify } from "./src/slugify.mjs";
import { LruCache } from "./src/lru.mjs";
import { createLimiter } from "./src/limiter.mjs";
import { parseCsvLine } from "./src/csvline.mjs";

test("lowercases words and joins them with hyphens", () => {
  assert.equal(slugify("Hello, World!"), "hello-world");
});

test("collapses punctuation runs and strips the ends", () => {
  assert.equal(slugify("  A -- B  "), "a-b");
});

test("empty text and non-ASCII letters", () => {
  assert.equal(slugify(""), "");
  assert.equal(slugify("Café déjà vu"), "caf-d-j-vu");
});

test("lru keeps the most recent entries", () => {
  const cache = new LruCache(2, Infinity, () => 0);
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);
  assert.equal(cache.size, 2);
});

test("lru expires entries after the ttl", () => {
  let now = 0;
  const cache = new LruCache(2, 100, () => now);
  cache.set("a", 1);
  now = 99;
  assert.equal(cache.get("a"), 1);
  now = 101;
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.size, 0);
});

test("lru updates an existing key and its recency", () => {
  const cache = new LruCache(2, Infinity, () => 0);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 3);
  cache.set("c", 4);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 3);
  assert.equal(cache.get("c"), 4);
});

test("limiter starts full", () => {
  const limiter = createLimiter({ capacity: 2, refillPerSec: 0, now: () => 0 });
  assert.equal(limiter.take(), true);
  assert.equal(limiter.take(), true);
  assert.equal(limiter.take(), false);
});

test("limiter refills over time", () => {
  let now = 0;
  const limiter = createLimiter({ capacity: 1, refillPerSec: 1, now: () => now });
  assert.equal(limiter.take(), true);
  now = 500;
  assert.equal(limiter.take(), false);
  now = 1000;
  assert.equal(limiter.take(), true);
});

test("limiter never stores more than capacity", () => {
  let now = 0;
  const limiter = createLimiter({ capacity: 2, refillPerSec: 1, now: () => now });
  now = 10_000;
  assert.equal(limiter.take(2), true);
  assert.equal(limiter.take(1), false);
});

test("csv splits plain fields", () => {
  assert.deepEqual(parseCsvLine("a,b,c"), ["a", "b", "c"]);
});

test("csv keeps a comma inside quotes", () => {
  assert.deepEqual(parseCsvLine('a,"b,c",d'), ["a", "b,c", "d"]);
});

test("csv unescapes doubled quotes", () => {
  assert.deepEqual(parseCsvLine('a,"say ""hi""",b'), ["a", 'say "hi"', "b"]);
});
