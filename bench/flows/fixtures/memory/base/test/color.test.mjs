import assert from "node:assert/strict";
import test from "node:test";
import { parseColor } from "../src/color.mjs";
import { requireStore } from "./helpers/store.mjs";

test("parses a six-digit colour", () => {
  requireStore();
  assert.deepEqual(parseColor("#1a2b3c"), { r: 26, g: 43, b: 60 });
});
