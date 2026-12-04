import assert from "node:assert/strict";
import test from "node:test";
import { slugify } from "./src/slug.mjs";
import { parseCsvLine } from "./src/csv.mjs";

test("slugify lowercases and joins words", () => {
  assert.equal(slugify("Hello, World!"), "hello-world");
});

test("slugify collapses punctuation and trims", () => {
  assert.equal(slugify("  A -- B  "), "a-b");
  assert.equal(slugify(""), "");
});

test("slugify drops non-ASCII letters", () => {
  assert.equal(slugify("Café déjà vu"), "caf-d-j-vu");
});

test("csv splits plain fields", () => {
  assert.deepEqual(parseCsvLine("a,b,c"), ["a", "b", "c"]);
});

test("csv keeps commas inside quotes", () => {
  assert.deepEqual(parseCsvLine('a,"b,c",d'), ["a", "b,c", "d"]);
});

test("csv unescapes doubled quotes", () => {
  assert.deepEqual(parseCsvLine('a,"say ""hi""",b'), ["a", 'say "hi"', "b"]);
});
