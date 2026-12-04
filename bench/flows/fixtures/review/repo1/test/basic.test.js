import test from "node:test";
import assert from "node:assert/strict";
import { parseLimit, pageSlice } from "../src/limits.js";

test("limit parsing", () => {
  assert.equal(parseLimit("25"), 25);
  assert.equal(parseLimit(undefined), 20);
});

test("a full first page", () => {
  assert.deepEqual(pageSlice([1, 2, 3], 0, 3), [1, 2, 3]);
});
