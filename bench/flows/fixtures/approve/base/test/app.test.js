import test from "node:test";
import assert from "node:assert/strict";
import { greet } from "../src/app.js";

test("greets", () => {
  assert.equal(greet("Ada"), "Hello, Ada!");
});
