import test from "node:test";
import assert from "node:assert/strict";
import { validateEmail } from "../src/validate.js";
import { addCents } from "../src/money.js";
import { cacheKey } from "../src/cache.js";

test("email, cents and cache keys", () => {
  assert.equal(validateEmail("a@b.example"), true);
  assert.equal(validateEmail(42), false);
  assert.equal(addCents(2, 3), 5);
  assert.equal(cacheKey("7"), "user:7");
});
