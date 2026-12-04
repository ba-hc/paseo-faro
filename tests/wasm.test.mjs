// 1.27: faro-core.wasm's syntax scanner (`tokenize_syntax_utf8`, native/faro-core/src/syntax.rs) against
// its TypeScript twin in server/syntax.ts. A module built before the scanner loads fine and leaves
// syntax on TypeScript; the parity checks wait (skip) until the module is rebuilt with the export.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const WA = await load("/server/wasm.ts");
const S = await load("/server/syntax.ts");
const WASM = root + "/server/faro-core.wasm";

delete process.env.FARO_WASM;
const loaded = existsSync(WASM) && WA.initWasm();
const native = loaded && WA.wasmHasSyntax();
const PENDING = native ? false : "faro-core.wasm on disk predates tokenize_syntax_utf8 (rebuild it to run parity)";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The module's byte spans as [text, class] runs, checked contiguous and lossless. */
function nativeRuns(lang, code) {
  const bytes = encoder.encode(code);
  const raw = WA.wasmTokenizeSyntax(lang, bytes);
  assert.ok(raw, "the module answers");
  assert.equal(raw.length % 3, 0);
  const runs = [];
  let at = 0;
  for (let k = 0; k < raw.length; k += 3) {
    assert.equal(raw[k], at, "contiguous");
    assert.ok(raw[k + 1] > raw[k]);
    runs.push([decoder.decode(bytes.subarray(raw[k], raw[k + 1]), { fatal: true }), raw[k + 2]]);
    at = raw[k + 1];
  }
  assert.equal(at, bytes.length, "covers every byte");
  return runs;
}

function jsRuns(lang, code) {
  const spans = S.tokenizeSyntaxJs(lang, code);
  const runs = [];
  for (let k = 0; k < spans.length; k += 3) runs.push([code.slice(spans[k], spans[k + 1]), spans[k + 2]]);
  return runs;
}

const SAMPLES = [
  "import x from \"y\";\nconst s = `héllo ${x}`; // ✓\nfunction go<T>(a: T) { return <Foo bar={1} /> }\nobj?.prop.call(0x1F, 1e-3);",
  "{\"naïve\": [1, -2.5e3, true, null], \"k\": \"🚀\"}",
  "{\n  // note é\n  \"a\": 1, /* b */ \"c\": \"d\"\n}",
  "a.b > p, #id:hover::before { color: #fff; margin: -1px 2em !important; content: \"é\"; }\n@media (min-width: 10px) { a { b: c } }",
  "$c: #333;\n.x { &:hover { color: darken($c, 10%); } // ñ\n}",
  "@dec\nclass A(B):\n    def f(self, x: int) -> str:\n        \"\"\"Doc ü\"\"\"\n        return rb'x' + f\"{x}\"  # 😀",
  "package main\nimport \"fmt\"\ntype R struct{}\nfunc (r *R) Name() string { fmt.Println(`raw é`); return 'x' }",
  "#[derive(Debug)]\n#![allow(x)]\nfn f<'a>(s: &'a str) -> char { println!(\"ñ\"); let c = '\\n'; '\\''; 'é' }",
  "#!/bin/sh\nfunction go() { echo \"$HOME\" ${USER} $1 $@ 'é' # c\n}\nif [ -n x ]; then a-b | c; fi",
  "key: value é\nlist:\n  - 1\n  - \"two\": 3\n  - a: b # c\nanchor: &a !!str yes\nref: *a\nmsg: |\n  text",
  "[server]\nname = \"é\"\nport = 8080 # c\n[[x]]\nok = true\nmulti = \"\"\"\nline\n\"\"\"\nlit = '''raw'''",
  "SELECT a, 'é''s', \"col\" FROM t -- c\nWHERE id = 1 /* b */ AND count(x) > 2;",
  "# Título\n\nSome **bold** and *em* `code` [link](http://x) é \\* <!-- c -->\n```ts\nconst a = 1;\n```\n> quote\n- item\n1. one\n####### no",
  "FROM node:20 AS build\n# c\nRUN echo \"$PATH\" é \\\n  && apt-get install -y ${PKG}\nCOPY . /app",
];

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const ALPHABET = ["a", "Z", "_", "$", "0", "9", ".", " ", "\n", "\t", "\"", "'", "`", "\\", "/", "*", "#", "-", "+", "=", ":", ";", "{", "}", "[", "]", "(", ")", "<", ">", "!", "@", "&", "|", "%", "~", "?", ",", "é", "🚀", "if", "def ", "fn ", "SELECT ", "# ", "- ", "**", "```", "x: ", "'a"];

test("FARO_WASM=0 leaves syntax on TypeScript and still colours", () => {
  const previous = process.env.FARO_WASM;
  try {
    process.env.FARO_WASM = "0";
    assert.equal(WA.wasmTokenizeSyntax(0, encoder.encode("const x = 1;")), null);
    const out = S.colourPieces("tsx", false, ["const x = 1; // off"]);
    assert.equal(out.pieces[0][0].map(([t]) => t).join(""), "const x = 1; // off");
  } finally {
    if (previous === undefined) delete process.env.FARO_WASM;
    else process.env.FARO_WASM = previous;
  }
});

test("the crate exports tokenize_syntax_utf8 next to the old exports", () => {
  const lib = readFileSync(root + "/native/faro-core/src/lib.rs", "utf8");
  assert.match(lib, /^mod syntax;/m);
  assert.match(lib, /#\[no_mangle\]\s*\n\s*pub extern "C" fn tokenize_syntax_utf8\s*\(\s*lang_id: u32,\s*ptr: \*const u8,\s*len: usize,\s*out_ptr: \*mut u32,\s*out_cap: usize\s*\)\s*->\s*usize/);
  for (const name of ["faro_alloc", "faro_dealloc", "estimate_tokens_utf16", "kgrams_u32", "winnow_u32"]) assert.match(lib, new RegExp(`pub extern "C" fn ${name}\\s*\\(`));
  const rs = readFileSync(root + "/native/faro-core/src/syntax.rs", "utf8");
  assert.doesNotMatch(rs, /^\s*(?:extern crate|use (?!super|std|core))/m, "no external crates");
  if (existsSync(WASM)) assert.ok(statSync(WASM).size <= 64 * 1024, "faro-core.wasm stays within 64 KB");
});

test("an older module without the export loads and answers null", { skip: !loaded || native ? "the module has the export (or is absent)" : false }, () => {
  assert.equal(WA.wasmHasSyntax(), false);
  assert.equal(WA.wasmTokenizeSyntax(0, encoder.encode("x")), null);
  assert.ok(S.colourPieces("tsx", false, ["let a = 1;"]).pieces[0], "the twin answers");
});

test("the module and the TypeScript twin agree on every language sample and its prefixes", { skip: PENDING }, () => {
  for (const [lang, code] of SAMPLES.entries()) {
    for (let k = 0; k <= code.length; k++) {
      if (k > 0 && k < code.length && code.charCodeAt(k - 1) >= 0xd800 && code.charCodeAt(k - 1) <= 0xdbff) continue;
      const piece = code.slice(0, k);
      assert.deepEqual(nativeRuns(lang, piece), jsRuns(lang, piece), `lang ${lang}, prefix ${k}`);
    }
  }
  assert.deepEqual(Array.from(WA.wasmTokenizeSyntax(99, encoder.encode("abc"))), [0, 3, 0]);
});

test("the module and the twin agree on seeded random code in all fourteen languages", { skip: PENDING }, () => {
  const random = seeded(127);
  for (let round = 0; round < 60; round++) {
    let code = "";
    const length = 1 + Math.floor(random() * 120);
    for (let k = 0; k < length; k++) code += ALPHABET[Math.floor(random() * ALPHABET.length)];
    for (let lang = 0; lang < 14; lang++) assert.deepEqual(nativeRuns(lang, code), jsRuns(lang, code), `round ${round}, lang ${lang}: ${JSON.stringify(code)}`);
  }
});

test("the module and the twin agree on real repository files", { skip: PENDING }, () => {
  const LANG_OF = { ".ts": 0, ".tsx": 0, ".mjs": 0, ".json": 1, ".css": 3, ".py": 5, ".go": 6, ".rs": 7, ".sh": 8, ".yml": 9, ".yaml": 9, ".toml": 10, ".sql": 11, ".md": 12 };
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".") || name.endsWith(".bundle.js")) continue;
      const path = join(dir, name);
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else {
        const ext = name.slice(name.lastIndexOf("."));
        if (ext in LANG_OF && info.size <= 200 * 1024) files.push([path, LANG_OF[ext]]);
      }
    }
  };
  for (const dir of ["server", "shared", "client", "native", "docs", "scripts"]) if (existsSync(join(root, dir))) walk(join(root, dir));
  assert.ok(files.length > 20);
  for (const [path, lang] of files) {
    const code = readFileSync(path, "utf8");
    assert.deepEqual(nativeRuns(lang, code), jsRuns(lang, code), path);
  }
});

test("repeated calls reuse the scratch buffers: linear memory stops growing", { skip: PENDING }, () => {
  const code = encoder.encode(SAMPLES[0].repeat(20));
  WA.wasmTokenizeSyntax(0, code);
  const memory = WA.wasmMemoryBytes();
  assert.ok(memory > 0);
  const first = WA.wasmTokenizeSyntax(0, code);
  for (let k = 0; k < 200; k++) assert.deepEqual(WA.wasmTokenizeSyntax(0, code), first);
  assert.equal(WA.wasmMemoryBytes(), memory, "no growth across 200 calls");
  WA.wasmReleaseSyntaxScratch();
  assert.deepEqual(WA.wasmTokenizeSyntax(0, code), first, "works again after a release");
  // A piece the size of the whole SYNTAX_MAX_CHARS budget is answered and its scratch let go.
  const big = encoder.encode("let a = 1; // x\n".repeat(25_000));
  const spans = WA.wasmTokenizeSyntax(0, big);
  assert.ok(spans && spans[spans.length - 2] === big.length);
});

test("colourPieces goes through the module when it is loaded and gives the same runs", { skip: PENDING }, () => {
  for (const [lang, code] of SAMPLES.entries()) {
    S.trimSyntaxCache(true);
    const viaWasm = S.colourPieces(["tsx", "json", "jsonc", "css", "scss", "python", "go", "rust", "shellscript", "yaml", "toml", "sql", "markdown", "docker"][lang], false, [code]);
    assert.deepEqual(viaWasm.pieces[0].map((line) => line.map(([t]) => t).join("")), code.split("\n"));
  }
});
