import assert from "node:assert/strict";
import test from "node:test";
import { sum } from "./src/sum.mjs";

test("adds positive and negative numbers", () => {
  assert.equal(sum(2, 3), 5);
  assert.equal(sum(-1, 1), 0);
  assert.equal(sum(-2, -3), -5);
});
