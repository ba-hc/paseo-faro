import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("README names the real function", () => {
  const text = readFileSync(new URL("./README.md", import.meta.url), "utf8");
  assert.match(text, /`receive\(\)`/);
  assert.doesNotMatch(text, /recieve/);
});

test("usage says one item per line", () => {
  const text = readFileSync(new URL("./docs/usage.md", import.meta.url), "utf8");
  assert.match(text, /^It prints one item per line\.$/m);
});
