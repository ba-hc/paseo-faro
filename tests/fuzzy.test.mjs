import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const { fuzzy, fuzzyHas, splitByRanges } = await load("/client/fuzzy.ts");

const marked = (q, s) => {
  const r = fuzzy(q)?.ranges(s);
  return r ? splitByRanges(s, r).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("") : null;
};

test("fuzzy: a plain substring still matches, and marks where", () => {
  assert.equal(marked("faro", "faro-1.12-prototype"), "[faro]-1.12-prototype");
  assert.equal(marked("rep", "reports"), "[rep]orts");
  assert.equal(marked("FARO", "paseo-faro"), "paseo-[faro]", "case doesn't matter");
});

test("fuzzy: words in any order, a slip in a longer word, accents ignored", () => {
  assert.equal(marked("proto faro", "faro-1.12-prototype"), "[faro]-1.12-[proto]type");
  assert.equal(marked("prototpye", "faro-1.12-prototype"), "faro-1.12-[prototype]", "two letters swapped");
  assert.equal(marked("lnading", "feat/landing-motion"), "feat/[landing]-motion");
  assert.equal(marked("revision", "Revisión de ba-hc"), "[Revisión] de ba-hc", "ó reads as o, and the mark keeps the accent");
  assert.equal(marked("revison", "Revisión de ba-hc"), "[Revisión] de ba-hc", "a missing letter");
});

test("fuzzy: short words match exactly, and nothing matches nothing", () => {
  assert.equal(marked("fr", "faro-1.12-prototype"), null, "two letters are taken as typed");
  assert.equal(marked("xyz", "faro-1.12-prototype"), null);
  assert.equal(fuzzy("   "), null, "an empty query is no filter");
  assert.equal(fuzzyHas("", "anything"), true);
});

test("fuzzy: a query of only marks searches the plain text", () => {
  assert.equal(marked("/", "feat/landing"), "feat[/]landing");
  assert.equal(marked("#", "no hash here"), null);
});

test("fuzzyHas: the same answer as the matcher, from a kept matcher", () => {
  assert.equal(fuzzyHas("opus", "Claude Opus 5.5 anthropic"), true);
  assert.equal(fuzzyHas("opsu", "Claude Opus 5.5 anthropic"), true, "a swap in a four-letter word");
  assert.equal(fuzzyHas("gemini", "Claude Opus 5.5 anthropic"), false);
});

test("splitByRanges: runs in order, clipped to the text, overlaps skipped", () => {
  assert.deepEqual(splitByRanges("abcdef", [[1, 3]]), [
    { text: "a", hit: false },
    { text: "bc", hit: true },
    { text: "def", hit: false },
  ]);
  assert.deepEqual(splitByRanges("abc", [[2, 9], [0, 1]]).map((p) => p.text), ["a", "b", "c"]);
  assert.deepEqual(splitByRanges("abc", null), [{ text: "abc", hit: false }]);
});
