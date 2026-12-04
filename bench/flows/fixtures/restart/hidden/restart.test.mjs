import assert from "node:assert/strict";
import test from "node:test";
import { diffSummary } from "./src/diff.mjs";

test("reports added and removed keys", () => {
  assert.deepEqual(diffSummary({ a: 1, b: 2 }, { b: 2, c: 3 }), ["+c", "-a"]);
});

test("ignores unchanged keys", () => {
  assert.deepEqual(diffSummary({ a: 1 }, { a: 2 }), []);
});

test("sorts the lines", () => {
  assert.deepEqual(diffSummary({ z: 1, a: 2 }, { m: 3, b: 4 }), ["+b", "+m", "-a", "-z"]);
});
