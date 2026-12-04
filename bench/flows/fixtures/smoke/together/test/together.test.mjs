import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8").trim();

test("x and y are never both 1", () => {
  assert.notEqual(`${read("x.txt")}/${read("y.txt")}`, "1/1");
});
