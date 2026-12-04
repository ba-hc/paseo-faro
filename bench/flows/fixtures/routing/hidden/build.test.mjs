import assert from "node:assert/strict";
import test from "node:test";
import { slugify } from "./src/slug.mjs";

test("lowercases and joins words", () => {
  assert.equal(slugify("Hello, World!"), "hello-world");
});

test("collapses runs of punctuation", () => {
  assert.equal(slugify("  A -- B  "), "a-b");
});

test("drops accents and non-ASCII letters", () => {
  assert.equal(slugify("Café déjà vu"), "caf-d-j-vu");
});

test("empty text is an empty slug", () => {
  assert.equal(slugify(""), "");
});
