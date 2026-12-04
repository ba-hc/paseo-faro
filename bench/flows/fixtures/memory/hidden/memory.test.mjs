import assert from "node:assert/strict";
import test from "node:test";
import { parseColor } from "./src/color.mjs";

test("expands a three-digit colour", () => {
  assert.deepEqual(parseColor("#abc"), { r: 170, g: 187, b: 204 });
});

test("parses a six-digit colour without case sensitivity", () => {
  assert.deepEqual(parseColor("#AABBCC"), { r: 170, g: 187, b: 204 });
});

test("rejects an invalid colour", () => {
  assert.equal(parseColor("#12"), null);
  assert.equal(parseColor("nope"), null);
});
