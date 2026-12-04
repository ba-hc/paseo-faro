import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const { changedRanges, langOf, pairLines } = await load("/client/diffwords.ts");
const { diffLines } = await load("/client/logic.ts");

test("langOf: one TSX grammar for the TypeScript and JavaScript family, comments in tsconfig", () => {
  for (const p of ["a.ts", "src/b.tsx", "c.js", "d.jsx", "e.mjs", "f.cts"]) assert.equal(langOf(p), "tsx");
  assert.equal(langOf("tsconfig.json"), "jsonc");
  assert.equal(langOf("tsconfig.build.json"), "jsonc");
  assert.equal(langOf(".vscode/settings.json"), "jsonc");
  assert.equal(langOf("package.json"), "json");
  assert.equal(langOf("server/Dockerfile"), "docker");
  assert.equal(langOf("README.md"), "markdown");
  assert.equal(langOf("main.py"), "python");
  assert.equal(langOf("LICENSE"), null);
  assert.equal(langOf("image.png"), null);
});

test("langOf: Windows paths keep their basename, Dockerfile and jsonc rules", () => {
  assert.equal(langOf("C:\\repo\\src\\b.tsx"), "tsx");
  assert.equal(langOf("C:\\repo\\Dockerfile"), "docker");
  assert.equal(langOf("C:\\repo\\app.dockerfile"), "docker");
  assert.equal(langOf("C:\\repo\\tsconfig.json"), "jsonc");
  assert.equal(langOf("C:\\repo\\.vscode\\settings.json"), "jsonc");
  assert.equal(langOf("C:\\repo\\.VSCODE\\settings.json"), "jsonc", "Windows paths are case-insensitive");
  assert.equal(langOf("C:\\repo\\image.png"), null);
});

test("pairLines: removed lines pair with the added lines right after them, in order", () => {
  const lines = diffLines(["@@ -1,4 +1,4 @@", " keep", "-old one", "-old two", "+new one", "+new two", "+extra", " tail"].join("\n"));
  const pairs = pairLines(lines);
  assert.equal(pairs.get(2), 4);
  assert.equal(pairs.get(4), 2);
  assert.equal(pairs.get(3), 5);
  assert.equal(pairs.get(6), undefined, "an added line with no removed partner stays whole");
  assert.equal(pairs.get(1), undefined);
});

test("changedRanges: only the words that changed are marked", () => {
  const r = changedRanges("const limit = 10;", "const limit = 20;");
  assert.deepEqual(r, { a: [[14, 16]], b: [[14, 16]] });
  const s = changedRanges("return a + b;", "return a - b;");
  assert.deepEqual(s?.a, [[9, 10]]);
  assert.deepEqual(s?.b, [[9, 10]]);
});

test("changedRanges: neighbouring changed words join into one mark, spaces alone mark nothing", () => {
  const r = changedRanges("say(hello world)", "say(good morning world)");
  assert.ok(r);
  assert.deepEqual(r.b, [[4, 16]], "\"good morning\" is one mark");
  assert.deepEqual(r.a, [[4, 9]]);
  const two = changedRanges("f(a, b, c)", "f(x, b, y)");
  assert.deepEqual(two?.b, [[2, 3], [8, 9]]);
  assert.deepEqual(changedRanges("a  b", "a b"), { a: [], b: [] });
});

test("changedRanges: lines that share too little read as rewritten, not edited", () => {
  assert.equal(changedRanges("import x from 'y';", "throw new Error('nope');"), null);
  assert.equal(changedRanges("", "x"), null);
  assert.equal(changedRanges("a ".repeat(300), "b ".repeat(300)), null, "too long to compare");
});

test("changedRanges: an astral character is one word, never half a surrogate pair", () => {
  assert.deepEqual(changedRanges("😀 done", "😁 done"), { a: [[0, 2]], b: [[0, 2]] });
  assert.deepEqual(changedRanges("a😀b", "a😁b"), { a: [[1, 3]], b: [[1, 3]] });
  assert.deepEqual(changedRanges("👨‍👩‍👧 family", "👨‍👩‍👦 family")?.a, [[6, 8]]);
});

test("changedRanges: a huge run of marks is refused at the cap, not tokenised whole", () => {
  assert.equal(changedRanges("!".repeat(200_000), "?".repeat(200_000)), null);
  assert.equal(changedRanges("a".repeat(200_000), "b".repeat(200_000)), null);
});
