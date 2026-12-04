import test from "node:test";
import assert from "node:assert/strict";
import { batchSize } from "../src/config.js";

test("batch size", () => {
  assert.equal(batchSize("25"), 25);
  assert.equal(batchSize("0"), 20);
  assert.equal(batchSize("500"), 100);
});
