// 1.19: syntax colours on the daemon (server/syntax.ts) and laid into a diff in the app (client/syntax.ts).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
// The bundle turns server/syntax.ts's `require` calls into its own modules; under node --test they need a require.
globalThis.require ??= createRequire(root + "/package.json");
const S = await load("/server/syntax.ts");
const C = await load("/client/syntax.ts");
const { diffLines } = await load("/client/logic.ts");
const { SYNTAX_MAX_CHARS, syntaxTokens } = await load("/shared/syntax-contracts.ts");

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " // the count",
  "-const total: number = 1;",
  "+const total: number = 2;",
  " export default total;",
].join("\n");

test("the daemon colours a piece as lines of runs that spell it, with one palette per answer", () => {
  const out = S.colourPieces("tsx", false, ["const x: number = 1; // hi", "let y = 'a';\nlet z = 2;"]);
  assert.ok(syntaxTokens.output.safeParse(out).success, "the answer fits the contract");
  assert.equal(out.pieces.length, 2);
  const [first, second] = out.pieces;
  assert.equal(first.length, 1);
  assert.equal(first[0].map(([t]) => t).join(""), "const x: number = 1; // hi");
  assert.equal(second.length, 2);
  assert.equal(second[1].map(([t]) => t).join(""), "let z = 2;");
  const comment = first[0].find(([t]) => t.includes("// hi"));
  assert.ok(comment, "the comment is a run of its own");
  assert.match(out.palette[comment[1] >> 2], /^#[0-9A-Fa-f]{6}/);
  // Colours are shared: every run points into the one palette.
  for (const piece of out.pieces) for (const line of piece) for (const [, code] of line) assert.ok(out.palette[code >> 2] !== undefined);
  assert.notDeepEqual(S.colourPieces("tsx", true, ["const x = 1;"]).palette, S.colourPieces("tsx", false, ["const x = 1;"]).palette, "light and dark differ");
});

test("the same piece again comes from what was kept, renumbered into the new answer's palette", () => {
  const a = S.colourPieces("python", false, ["def f():\n    return 1  # one"]);
  const b = S.colourPieces("python", false, ["x = 2", "def f():\n    return 1  # one"]);
  const spell = (out, p) => out.pieces[p].map((line) => line.map(([t, c]) => `${t}|${out.palette[c >> 2]}|${c & 3}`).join(""));
  assert.deepEqual(spell(b, 1), spell(a, 0));
});

test("past the size limit everything stays plain, and nothing throws", () => {
  const big = "x".repeat(SYNTAX_MAX_CHARS / 2 + 10);
  const out = S.colourPieces("tsx", false, [big, big]);
  assert.deepEqual(out.pieces, [null, null]);
});

test("the app sends a hunk as its old and new side and lays the colours back on their lines", () => {
  const lines = diffLines(DIFF);
  const pieces = C.diffPieces(lines, "src/a.ts");
  assert.equal(pieces.lang, "tsx");
  assert.deepEqual(pieces.sides, ["old", "new"]);
  assert.equal(pieces.texts[0], "// the count\nconst total: number = 1;\nexport default total;");
  assert.equal(pieces.texts[1], "// the count\nconst total: number = 2;\nexport default total;");
  assert.equal(C.diffPieces(lines, "LICENSE"), null, "no grammar, no pieces");

  // Before the colours come: the changed word is marked, nothing is coloured.
  const plain = C.diffSegments(lines, pieces, null);
  const del = lines.findIndex((l) => l.kind === "del");
  const add = lines.findIndex((l) => l.kind === "add");
  assert.ok(plain[del].some((s) => s.changed && s.text === "1"));
  assert.ok(plain.every((segs) => !segs || segs.every((s) => !s.color)));
  assert.equal(plain[lines.findIndex((l) => l.kind === "hunk")], null);

  const colours = S.colourPieces(pieces.lang, false, pieces.texts);
  const segs = C.diffSegments(lines, pieces, colours);
  for (const [i, l] of lines.entries()) {
    if (l.kind === "hunk" || l.kind === "meta") continue;
    assert.equal(segs[i].map((s) => s.text).join(""), l.text.slice(1), `line ${i} still spells its text`);
  }
  assert.ok(segs[add].some((s) => s.color), "the added line has colours");
  assert.ok(segs[add].some((s) => s.changed && s.text === "2"), "and keeps its changed word");
  const ctx = lines.findIndex((l) => l.kind === "ctx");
  assert.ok(segs[ctx].some((s) => s.color), "context lines take the new side's colours");
});

test("an answer that doesn't fit its lines is shown plain, never wrong", () => {
  const lines = diffLines(DIFF);
  const pieces = C.diffPieces(lines, "src/a.ts");
  const other = S.colourPieces("tsx", false, ["something else entirely", "and more"]);
  const segs = C.diffSegments(lines, pieces, other);
  assert.ok(segs.every((s) => !s || s.every((r) => !r.color)));
  const short = C.diffSegments(lines, pieces, { palette: [], pieces: [null] });
  assert.ok(short.every((s) => !s || s.every((r) => !r.color)), "a count that differs is ignored");
});
