import assert from "node:assert/strict";
import test from "node:test";
import { capitalize } from "../src/text.mjs";

test("capitalizes a word", () => {
  assert.equal(capitalize("hello"), "Hello");
});
