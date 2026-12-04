import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the fixture version is the one the smoke flows expect", () => {
  const version = readFileSync(new URL("../version.txt", import.meta.url), "utf8").trim();
  assert.equal(version, "1");
});
