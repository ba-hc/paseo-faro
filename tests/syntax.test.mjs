// 1.19: syntax colours on the daemon (server/syntax.ts) and laid into a diff in the app (client/syntax.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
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

// ── 1.27: the scanner that replaced Shiki (server/syntax.ts twin of native/faro-core/src/syntax.rs) ──

const LANGS = ["tsx", "json", "jsonc", "css", "scss", "python", "go", "rust", "shellscript", "yaml", "toml", "sql", "markdown", "docker"];
const SAMPLES = [
  "const s = `héllo ${x}`; // ✓ ok\nlet n = 0x1F + 1e-3;",
  "{\"naïve\": [1, -2.5e3, true, null], \"k\": \"🚀\"}",
  "{\n  // note é\n  \"a\": 1, /* b */ \"c\": \"d\"\n}",
  "a.b > p, #id:hover { color: #fff; margin: -1px 2em !important; content: \"é\"; }",
  "$c: #333;\n.x { &:hover { color: darken($c, 10%); } // ñ\n}",
  "@dec\ndef f(x: int) -> str:\n    \"\"\"Doc ü\"\"\"\n    return f\"{x}\"  # 😀",
  "package main\nfunc (r *R) Name() string { return `raw é` + 'x' }",
  "#[derive(Debug)]\nfn f<'a>(s: &'a str) -> char { println!(\"ñ\"); 'é' }",
  "#!/bin/sh\nif [ -n \"$HOME\" ]; then echo ${USER} 'é' # c\nfi",
  "key: value é\nlist:\n  - 1\n  - \"two\": 3\nanchor: &a !!str yes # c",
  "[server]\nname = \"é\"\nport = 8080 # c\n[[x]]\nok = true",
  "SELECT a, 'é''s' FROM t -- c\nWHERE id = 1 /* b */;",
  "# Título\n\nSome **bold** and *em* `code` [link](http://x) é\n```ts\nconst a = 1;\n```\n> quote\n- item",
  "FROM node:20 AS build\n# c\nRUN echo \"$PATH\" é \\\n  && ls\nCOPY . /app",
];

/** Spans as [text, class] runs, checking they cover the code end to end and never split a pair. */
function runsOf(spans, code) {
  assert.equal(spans.length % 3, 0);
  const runs = [];
  let at = 0;
  for (let k = 0; k < spans.length; k += 3) {
    const [s, e, c] = [spans[k], spans[k + 1], spans[k + 2]];
    assert.equal(s, at, "contiguous");
    assert.ok(e > s, "never empty");
    const low = code.charCodeAt(e);
    const high = code.charCodeAt(e - 1);
    assert.ok(e === code.length || !(low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff), "no split surrogate pair");
    if (k > 0) assert.notEqual(spans[k - 1], c, "neighbours with one class are merged");
    runs.push([code.slice(s, e), c]);
    at = e;
  }
  assert.equal(at, code.length);
  assert.equal(runs.map(([t]) => t).join(""), code);
  return runs;
}

const classOf = (lang, code, part) => {
  const runs = runsOf(S.tokenizeSyntaxJs(LANGS.indexOf(lang), code), code);
  const at = code.indexOf(part);
  assert.ok(at >= 0, part);
  let pos = 0;
  for (const [t, c] of runs) {
    if (pos <= at && at < pos + t.length) return c & 15;
    pos += t.length;
  }
  throw new Error(`no run for ${part}`);
};

test("syntax.rs and server/syntax.ts carry the same word tables", async () => {
  const { readFileSync } = await import("node:fs");
  const rs = readFileSync(root + "/native/faro-core/src/syntax.rs", "utf8");
  const ids = { TSX: 0, JSON: 1, JSONC: 2, CSS: 3, SCSS: 4, PY: 5, GO: 6, RUST: 7, SH: 8, YAML: 9, TOML: 10, SQL: 11, MD: 12, DOCKER: 13 };
  const start = rs.indexOf("pub const WORDS");
  const body = rs.slice(start, rs.indexOf("];", start));
  const fromRust = [...body.matchAll(/\((\w+), b'(\w)', "([^"]*)"\)/g)].map(([, lang, code, words]) => [ids[lang], code, words]);
  assert.ok(fromRust.length > 20);
  assert.deepEqual(S.SYNTAX_WORDS.map((row) => [...row]), fromRust);
  assert.match(rs, /pub fn tokenize_into\(/);
  assert.match(rs, /#\[cfg\(test\)\]/);
});

test("all fourteen languages spell their code back, with multibyte text, on every prefix", () => {
  assert.equal(SAMPLES.length, LANGS.length);
  for (const [id, code] of SAMPLES.entries()) {
    for (let k = 0; k <= code.length; k++) {
      const piece = code.slice(0, k);
      if (k > 0 && k < code.length && code.charCodeAt(k - 1) >= 0xd800 && code.charCodeAt(k - 1) <= 0xdbff) continue;
      runsOf(S.tokenizeSyntaxJs(id, piece), piece);
    }
    const out = S.colourPieces(LANGS[id], true, [code]);
    assert.ok(syntaxTokens.output.safeParse(out).success, `${LANGS[id]} fits the contract`);
    assert.deepEqual(out.pieces[0].map((line) => line.map(([t]) => t).join("")), code.split("\n"), `${LANGS[id]} lines spell the code`);
  }
  assert.deepEqual(S.tokenizeSyntaxJs(0, ""), []);
  assert.deepEqual(S.tokenizeSyntaxJs(99, "abc"), [0, 3, 0], "an unknown language is one plain span");
  const lone = "const a = '\ud800';";
  assert.equal(S.colourPieces("tsx", false, [lone]).pieces[0][0].map(([t]) => t).join(""), lone, "a lone surrogate stays lossless");
});

test("each language colours what matters: comments, strings, keywords, numbers, keys", () => {
  const ts = "import x from \"y\";\nconst n: number = 42; // hi\nfunction go() { return <Foo bar /> }\nobj.prop.call(1);";
  assert.equal(classOf("tsx", ts, "import"), 3);
  assert.equal(classOf("tsx", ts, "\"y\""), 2);
  assert.equal(classOf("tsx", ts, "number"), 4);
  assert.equal(classOf("tsx", ts, "42"), 5);
  assert.equal(classOf("tsx", ts, "// hi"), 1);
  assert.equal(classOf("tsx", ts, "go()"), 6);
  assert.equal(classOf("tsx", ts, "Foo"), 7);
  assert.equal(classOf("tsx", ts, "prop"), 8);
  assert.equal(classOf("tsx", ts, "= 42"), 9);
  assert.equal(classOf("json", "{\"a\": \"b\", \"t\": true}", "\"a\""), 8);
  assert.equal(classOf("json", "{\"a\": \"b\", \"t\": true}", "\"b\""), 2);
  assert.equal(classOf("jsonc", "// c\n{}", "// c"), 1);
  assert.equal(classOf("css", "a.b { color: #fff; width: 10px; }", "color"), 8);
  assert.equal(classOf("css", "a.b { color: #fff; width: 10px; }", "#fff"), 5);
  assert.equal(classOf("scss", "@mixin m { $v: 1; }", "@mixin"), 3);
  assert.equal(classOf("python", "class A:\n    def run(self):\n        return 'x'  # c", "run"), 6);
  assert.equal(classOf("python", "class A:\n    def run(self):\n        return 'x'  # c", "# c"), 1);
  assert.equal(classOf("go", "func main() { fmt.Println(\"hi\") }", "Println"), 6);
  assert.equal(classOf("rust", "#[test]\nfn t() -> u32 { 1u32 }", "#[test]"), 6);
  assert.equal(classOf("rust", "fn f<'a>() {}", "'a"), 3);
  assert.equal(classOf("shellscript", "if true; then echo \"$X\"; fi # c", "echo"), 6);
  assert.equal(classOf("yaml", "name: app\nport: 80", "name"), 8);
  assert.equal(classOf("yaml", "name: app\nport: 80", "app"), 2);
  assert.equal(classOf("yaml", "name: app\nport: 80", "80"), 5);
  assert.equal(classOf("toml", "[a]\nb = \"c\"", "[a]"), 7);
  assert.equal(classOf("toml", "[a]\nb = \"c\"", "b"), 8);
  assert.equal(classOf("sql", "select id from t -- c", "select"), 3);
  assert.equal(classOf("sql", "select id from t -- c", "-- c"), 1);
  assert.equal(classOf("markdown", "# Title\nsome **b** `c`", "# Title"), 7);
  assert.equal(classOf("markdown", "# Title\nsome **b** `c`", "**b**"), 10);
  assert.equal(classOf("docker", "FROM node AS b\nRUN echo $HOME", "AS"), 3);
  assert.equal(classOf("docker", "FROM node AS b\nRUN echo $HOME", "$HOME"), 8);
  // Comments are italic, headings and bold text bold: style bits ride on the wire code.
  assert.equal(S.colourPieces("markdown", false, ["# T"]).pieces[0][0][0][1] & 3, 2, "a heading is bold");
  assert.equal(S.colourPieces("tsx", false, ["// c"]).pieces[0][0][0][1] & 3, 1, "a comment is italic");
});

test("the RAM guard's soft and hard trims drop the word tables", () => {
  S.trimSyntaxCache(true);
  assert.equal(S.syntaxWarm(), false);
  assert.ok(S.colourPieces("go", false, ["package main"]).pieces[0]);
  assert.equal(S.syntaxWarm(), true);
  assert.equal(S.trimSyntaxCache(false), 1);
  assert.equal(S.syntaxWarm(), true, "in use, kept on a soft trim");
  S.trimSyntaxCache(false, Date.now() + S.SYNTAX_IDLE_MS + 1);
  assert.equal(S.syntaxWarm(), false, "idle, dropped");
});
