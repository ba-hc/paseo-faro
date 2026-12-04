import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const WA = await load("/server/wasm.ts");
const X = await load("/shared/twice.ts");
const M = await load("/shared/mutate.ts");
const A = await load("/shared/affected.ts");

const WASM = root + "/server/faro-core.wasm";
const CARGO = root + "/native/faro-core/Cargo.toml";
const LIB_RS = root + "/native/faro-core/src/lib.rs";
const STREAM_RS = root + "/native/faro-core/src/stream.rs";
const FINGERPRINT_RS = root + "/native/faro-core/src/fingerprint.rs";
const MUTATE_RS = root + "/native/faro-core/src/mutate.rs";

// ── Independent JavaScript references ────────────────────────────────────────────────────────

const K = X.K;
const B = 16777619;
let BK = 1;
for (let i = 0; i < K - 1; i++) BK = Math.imul(BK, B);

const mix = (h) => {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

function refKgrams(norm) {
  const count = norm.length - K + 1;
  if (count <= 0) return new Uint32Array(0);
  const out = new Uint32Array(count);
  let h = 0;
  for (let i = 0; i < K; i++) h = (Math.imul(h, B) + norm[i]) | 0;
  out[0] = mix(h >>> 0);
  for (let i = K; i < norm.length; i++) {
    h = (Math.imul((h - Math.imul(norm[i - K], BK)) | 0, B) + norm[i]) | 0;
    out[i - K + 1] = mix(h >>> 0);
  }
  return out;
}

function refWinnow(h, w = X.W) {
  const n = h.length;
  const out = [];
  if (n === 0) return out;
  if (n < w) {
    let best = 0;
    for (let i = 1; i < n; i++) if (h[i] <= h[best]) best = i;
    return [best];
  }
  const q = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let last = -1;
  for (let i = 0; i < n; i++) {
    while (tail > head && h[q[tail - 1]] >= h[i]) tail--;
    q[tail++] = i;
    if (q[head] <= i - w) head++;
    if (i >= w - 1) {
      const pick = q[head];
      if (pick !== last) {
        out.push(pick);
        last = pick;
      }
    }
  }
  return out;
}

function randomWords(seed, length) {
  let state = seed >>> 0;
  const out = new Uint32Array(length);
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out[i] = state;
  }
  return out;
}

// A deterministic generator for source-like text. It mixes every lexical path the scanners
// have: quotes, comments, templates, regexes, raw strings, numbers and odd Unicode.
function randomSource(seed, length) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const fragments = [
    "const ", "let ", "x", "Foo", "_bar", "$baz", "123", "0x1f", "1.5e-3", " ", "\t", "\n", "\r\n",
    "=", "==", "===", "=>", "+", "-", "/", "//", "/*", "*/", "\"", "'", "`", "${", "}", "{", "(", ")",
    "[", "]", ";", ",", ":", "#", "@", "$", "\\", "return ", "if ", "else ", "import ", "from ",
    "def ", "class ", "fn ", "pub ", "r#\"", "\"#", "'''", "\"\"\"", "SELECT ", "é", "ñ", "😀",
  ];
  let out = "";
  while (out.length < length) {
    const n = next();
    if ((n & 7) === 0) {
      out += String.fromCharCode(n & 0xffff);
    } else {
      out += fragments[n % fragments.length];
    }
  }
  return out.slice(0, length);
}

const EXT_BY_DIALECT = {
  js: "a.ts", java: "A.java", cs: "A.cs", go: "a.go", rs: "a.rs", kt: "A.kt", swift: "A.swift",
  scala: "A.scala", dart: "a.dart", php: "a.php", c: "a.cpp", py: "a.py", rb: "a.rb",
};
const STREAM_ID = { js: 0, java: 1, cs: 2, go: 3, rs: 4, kt: 5, swift: 6, scala: 7, dart: 8, php: 9, c: 10, py: 11, rb: 12 };
const MUTATE_ID = { js: 0, py: 1, go: 2, rs: 3, c: 4 };

// ── Hooks: pure JavaScript or the live module ───────────────────────────────────────────────

function registerTwice() {
  if (!WA.wasmStatus().loaded) {
    X.setTwiceWasm(null);
    return;
  }
  X.setTwiceWasm({
    kgrams: (norm) => WA.wasmKgrams(norm),
    winnow: (h, w) => WA.wasmWinnow(h, w),
    stream: (src, dialect) => WA.wasmStream(src, dialect),
    fingerprints: (raw, kind, w) => WA.wasmFingerprints(raw, kind, w),
  });
}

function registerMutate() {
  if (!WA.wasmStatus().loaded) {
    M.setMutateWasm(null);
    return;
  }
  M.setMutateWasm({ lexLines: (src, lang) => WA.wasmLexLines(src, lang) });
}

function pureTwice(fn) {
  X.setTwiceWasm(null);
  try {
    return fn();
  } finally {
    registerTwice();
  }
}

function pureMutate(fn) {
  M.setMutateWasm(null);
  try {
    return fn();
  } finally {
    registerMutate();
  }
}

const streamOfJs = (src, d) => pureTwice(() => X.streamOf(src, d));
const mutantsJs = (path, content, added) => pureMutate(() => M.mutantsIn(path, content, added));

// ── Repo inputs ─────────────────────────────────────────────────────────────────────────────

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      walk(full, out);
    } else if (/\.(?:ts|tsx|js|mjs|cjs|py|go|rs|java|cs|c|h|cpp|rb)$/.test(name) && info.size >= 200 && info.size <= 300 * 1024) {
      out.push(full);
    }
  }
  return out;
}

const repoFiles = walk(join(root, "shared"))
  .concat(walk(join(root, "server")))
  .concat(walk(join(root, "tests")))
  .map((full) => ({ path: full.slice(root.length + 1).replace(/\\/g, "/"), text: readFileSync(full, "utf8") }));
const sourcedFiles = repoFiles.filter((f) => X.dialectOf(f.path) && STREAM_ID[X.dialectOf(f.path).id] !== undefined);

function assertSameStream(fast, ref, label) {
  assert.ok(fast, `${label}: the module returned a stream`);
  assert.equal(fast.n, ref.n, `${label}: token count`);
  for (let i = 0; i < ref.n; i++) {
    assert.equal(fast.raw[i], ref.raw[i], `${label}: raw token ${i}`);
    assert.equal(fast.kind[i], ref.kind[i], `${label}: kind ${i}`);
    assert.equal(fast.line[i], ref.line[i], `${label}: line ${i}`);
  }
}

function candidatesEqual(a, b) {
  try {
    assert.deepEqual(b, a);
    return true;
  } catch {
    return false;
  }
}

// ── The crate and the optional module ───────────────────────────────────────────────────────

test("the crate exports a zero-copy scanner, fingerprint pass and line lexer", () => {
  const cargo = readFileSync(CARGO, "utf8");
  assert.match(cargo, /\[lib\][\s\S]*?crate-type\s*=\s*\["cdylib"\]/);
  assert.doesNotMatch(cargo, /^\s*\[(?:dev-|build-)?dependencies\]\s*$/m, "no external crates");

  const lib = readFileSync(LIB_RS, "utf8");
  for (const name of ["faro_alloc", "faro_dealloc", "estimate_tokens_utf16", "kgrams_u32", "winnow_u32"]) {
    assert.match(lib, new RegExp(`#\\[no_mangle\\]\\s*\\n\\s*pub extern "C" fn ${name}\\s*\\(`), name);
  }
  for (const file of [STREAM_RS, FINGERPRINT_RS, MUTATE_RS]) {
    assert.match(readFileSync(file, "utf8"), /#\[cfg\(test\)\]/, `${file} has Rust unit tests`);
    assert.match(readFileSync(file, "utf8"), /#\[test\]/, `${file} has a test`);
  }
  assert.match(readFileSync(STREAM_RS, "utf8"), /pub extern "C" fn stream_utf16\s*\(/);
  assert.match(readFileSync(FINGERPRINT_RS, "utf8"), /pub extern "C" fn corpus_fingerprints_u32\s*\(/);
  assert.match(readFileSync(MUTATE_RS, "utf8"), /pub extern "C" fn mutate_lex_views_utf16\s*\(/);

  if (existsSync(WASM)) {
    const info = statSync(WASM);
    assert.ok(info.size > 0);
    assert.ok(info.size <= 64 * 1024, `faro-core.wasm is ${info.size} bytes, over the 64 KB budget`);
    assert.deepEqual(Array.from(readFileSync(WASM).subarray(0, 4)), [0x00, 0x61, 0x73, 0x6d]);
  }
});

test("FARO_WASM=0 disables every new path and leaves JavaScript in charge", async () => {
  const previous = process.env.FARO_WASM;
  try {
    process.env.FARO_WASM = "0";
    assert.equal(await WA.initWasm(), false);
    const off = WA.wasmStatus();
    assert.equal(off.enabled, false);
    assert.equal(off.loaded, false);
    assert.match(off.reason ?? "", /FARO_WASM=0/);
    assert.equal(WA.wasmStream("const x = 1;", 0), null);
    assert.equal(WA.wasmFingerprints(randomWords(3, 200), new Uint8Array(200).fill(3)), null);
    assert.equal(WA.wasmLexLines("const x = 1;", 0), null);

    const source = "const x = 1;\nfunction f() { return x + 1; }\n".repeat(4);
    assert.deepEqual(X.streamOf(source, X.dialectOf("a.ts")), streamOfJs(source, X.dialectOf("a.ts")));
    assert.deepEqual(M.mutantsIn("a.ts", source, [1, 2]), mutantsJs("a.ts", source, [1, 2]));
    const corpus = new X.Corpus();
    corpus.add("a.ts", source);
    corpus.seal();
    assert.ok(corpus.tokens > 0);
  } finally {
    if (previous === undefined) delete process.env.FARO_WASM;
    else process.env.FARO_WASM = previous;
  }
});

test("the live module loads under the size budget and registers the hooks", async () => {
  if (!existsSync(WASM)) {
    assert.equal(await WA.initWasm(), false);
    assert.match(WA.wasmStatus().reason ?? "", /faro-core\.wasm/i);
    return;
  }
  delete process.env.FARO_WASM;
  assert.equal(await WA.initWasm(), true, WA.wasmStatus().reason ?? "the module should load");
  const status = WA.wasmStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.loaded, true);
  assert.ok(status.source === "disk" || status.source === "bundle");
  assert.ok(status.bytes > 0 && status.bytes <= 64 * 1024, `module is ${status.bytes} bytes`);
  registerTwice();
  registerMutate();

  const source = "export function f(a: number) {\n  return a + 1;\n}\n";
  const viaHook = X.streamOf(source, X.dialectOf("a.ts"));
  assert.deepEqual(viaHook, streamOfJs(source, X.dialectOf("a.ts")), "streamOf reaches the module");
  assert.deepEqual(M.mutantsIn("a.ts", source, [1, 2, 3]), mutantsJs("a.ts", source, [1, 2, 3]), "mutantsIn reaches the module");
});

// ── Real repository parity ──────────────────────────────────────────────────────────────────

test("streamOf matches JavaScript on every real repo file", () => {
  assert.ok(sourcedFiles.length > 300, `only ${sourcedFiles.length} source files`);
  let tokens = 0;
  for (const file of sourcedFiles) {
    const d = X.dialectOf(file.path);
    const ref = streamOfJs(file.text, d);
    const fast = WA.wasmStream(file.text, STREAM_ID[d.id]);
    assertSameStream(fast, ref, file.path);
    tokens += ref.n;
  }
  assert.ok(tokens > 500_000, `only ${tokens} tokens`);
});

test("Corpus fingerprints match the JavaScript k-grams and winnow on real streams", () => {
  const streams = sourcedFiles.map((f) => streamOfJs(f.text, X.dialectOf(f.path)));
  let kept = 0;
  for (let i = 0; i < streams.length; i++) {
    const s = streams[i];
    if (s.n < K) continue;
    const kg = refKgrams(X.normStream(s));
    const ref = refWinnow(kg, X.W);
    const fast = WA.wasmFingerprints(s.raw, s.kind, X.W);
    assert.ok(fast, sourcedFiles[i].path);
    assert.equal(fast.hash.length, ref.length, `${sourcedFiles[i].path}: fingerprint count`);
    for (let k = 0; k < ref.length; k++) {
      assert.equal(fast.tok[k], ref[k], `${sourcedFiles[i].path}: winnow index ${k}`);
      assert.equal(fast.hash[k], kg[ref[k]], `${sourcedFiles[i].path}: hash ${k}`);
    }
    kept += ref.length;
  }
  assert.ok(kept > 50_000, `only ${kept} kept fingerprints`);
});

test("mutantsIn matches JavaScript on every real source file", () => {
  const files = repoFiles.filter((f) => M.langOf(f.path) && M.isSourcePath(f.path));
  assert.ok(files.length > 200, `only ${files.length} mutable files`);
  let total = 0;
  for (const file of files) {
    const added = Array.from({ length: file.text.split("\n").length }, (_, i) => i + 1);
    const ref = mutantsJs(file.path, file.text, added);
    const fast = M.mutantsIn(file.path, file.text, added);
    assert.ok(candidatesEqual(ref, fast), `${file.path}: mutant parity`);
    total += ref.length;
  }
  assert.ok(total > 5_000, `only ${total} candidates`);
});

// ── Seeded random parity ────────────────────────────────────────────────────────────────────

test("streamOf stays bit-for-bit on seeded random sources in all thirteen dialects", () => {
  for (const [dialect, ext] of Object.entries(EXT_BY_DIALECT)) {
    for (let round = 0; round < 24; round++) {
      const src = randomSource(1_000 + round * 31 + STREAM_ID[dialect], 40 + (round * 37) % 500);
      const d = X.dialectOf(ext);
      const ref = streamOfJs(src, d);
      const fast = WA.wasmStream(src, STREAM_ID[dialect]);
      assertSameStream(fast, ref, `${dialect} seed ${round}`);
    }
  }
});

test("fingerprints stay bit-for-bit on seeded random token streams", () => {
  for (const length of [0, 1, K - 1, K, K + 1, K + 7, 100, 500, 2_000]) {
    for (const seed of [1, 7, 99]) {
      const raw = randomWords(seed * 1_000 + length, length);
      const kind = new Uint8Array(length);
      for (let i = 0; i < length; i++) kind[i] = [0, 1, 2, 3, 4][(raw[i] + i) % 5];
      const kg = refKgrams(X.normStream({ n: length, raw, kind, line: new Uint32Array(length) }));
      for (const w of [1, 2, 4, 7, 64]) {
        const ref = refWinnow(kg, w);
        const fast = length < K || w > length ? null : WA.wasmFingerprints(raw, kind, w);
        if (length < K || w > length) {
          assert.equal(fast, null, "too short to fingerprint is left to JavaScript");
          continue;
        }
        assert.ok(fast);
        assert.equal(fast.hash.length, ref.length, `length ${length} w ${w}`);
        for (let i = 0; i < ref.length; i++) {
          assert.equal(fast.tok[i], ref[i], `length ${length} w ${w} index ${i}`);
          assert.equal(fast.hash[i], kg[ref[i]], `length ${length} w ${w} hash ${i}`);
        }
      }
    }
  }
});

test("mutantsIn stays bit-for-bit on seeded random and hand-written edge cases", () => {
  const cases = [
    ["a.ts", "// comment\nconst x = `a${b + `c${d}`}e`;\nconst r = /ab[/]c/gi;\nconst t = 'x\\'y';\nlet n = 0x1f + 1.5e-3;\n"],
    ["a.py", "import os\n\nclass A:\n    \"\"\"doc\n    more\"\"\"\n    def f(self, a=r'x'):\n        # comment\n        return a + \\\n          1\n"],
    ["a.go", "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tx := `raw\nstring`\n\tfmt.Println(x)\n}\n"],
    ["a.rs", "use std::fmt;\n\nfn main() {\n    let r = r#\"raw\"#;\n    let c = '\\n';\n    let s = \"multi\nline\";\n    /* nested /* block */ comment */\n}\n"],
    ["a.cpp", "#include <string>\nint main() {\n  const char* s = R\"x(raw)x\";\n  // comment\n  return 0;\n}\n"],
    ["a.cs", "using System;\nclass A {\n  string s = @\"a\"\"b\";\n  string t = $\"{x}\";\n}\n"],
  ];
  for (const [path, content] of cases) {
    const added = Array.from({ length: content.split("\n").length }, (_, i) => i + 1);
    assert.ok(candidatesEqual(mutantsJs(path, content, added), M.mutantsIn(path, content, added)), path);
  }

  for (const path of ["r.ts", "r.py", "r.go", "r.rs", "r.cpp"]) {
    for (let round = 0; round < 40; round++) {
      const content = randomSource(7_000 + round * 13 + path.length, 60 + (round * 29) % 900);
      const added = Array.from({ length: content.split("\n").length }, (_, i) => i + 1);
      const ref = mutantsJs(path, content, added);
      const fast = M.mutantsIn(path, content, added);
      assert.ok(candidatesEqual(ref, fast), `${path} seed ${round}`);
    }
  }
});

test("the registered hooks carry ordinary sources across the boundary", () => {
  let streams = 0;
  let fingerprints = 0;
  let lexed = 0;
  try {
    X.setTwiceWasm({
      stream: (src, dialect) => {
        streams++;
        return WA.wasmStream(src, dialect);
      },
      fingerprints: (raw, kind, w) => {
        fingerprints++;
        return WA.wasmFingerprints(raw, kind, w);
      },
    });
    M.setMutateWasm({
      lexLines: (src, lang) => {
        lexed++;
        return WA.wasmLexLines(src, lang);
      },
    });
    const src = "export function f(a: number) {\n  return a + 1;\n}\n".repeat(4);
    const corpus = new X.Corpus();
    assert.equal(corpus.add("a.ts", src), true);
    corpus.seal();
    M.mutantsIn("a.ts", src, Array.from({ length: src.split("\n").length }, (_, i) => i + 1));
    assert.ok(streams > 0, "streamOf reaches the module");
    assert.ok(fingerprints > 0, "Corpus reaches the module");
    assert.ok(lexed > 0, "mutantsIn reaches the module");
    assert.ok(corpus.tokens > 0);
    assert.ok(corpus.fingerprints > 0);
  } finally {
    registerTwice();
    registerMutate();
  }
});

test("custom dialects stay on JavaScript and bad hooks fall back", () => {
  const custom = { id: "js", hash: false, kw: new Set(["custom"]), regex: true, template: true };
  const src = "custom x = 1; // hi\nconst y = 2;\n".repeat(8);
  let called = 0;
  try {
    X.setTwiceWasm({ stream: () => { called++; return null; } });
    const out = X.streamOf(src, custom);
    assert.equal(called, 0, "a custom dialect never crosses the wasm boundary");
    assert.ok(out.n > 0);
    assert.equal(X.streamOf(src, X.dialectOf("a.ts")).n > 0, true);
    assert.equal(called, 1, "a built-in dialect does use the hook");
  } finally {
    registerTwice();
  }

  const expectedStream = streamOfJs(src, X.dialectOf("a.ts"));
  const expectedMutants = mutantsJs("a.ts", src, [1, 2]);
  try {
    X.setTwiceWasm({
      stream: () => ({ n: 1, raw: new Uint32Array(1), kind: new Uint8Array(1), line: new Uint32Array(1) }),
      fingerprints: () => ({ hash: new Uint32Array(1), tok: new Uint32Array(1).fill(999) }),
    });
    const wrong = X.streamOf(src, X.dialectOf("a.ts"));
    assert.deepEqual(wrong, expectedStream, "a wrong stream shape falls back");
    const corpus = new X.Corpus();
    assert.equal(corpus.add("a.ts", src), true);
    corpus.seal();
    assert.ok(corpus.tokens > 0);
    assert.ok(corpus.fingerprints > 0);

    M.setMutateWasm({ lexLines: () => ({ views: new Uint16Array(1), bad: new Uint8Array(0) }) });
    assert.deepEqual(M.mutantsIn("a.ts", src, [1, 2]), expectedMutants, "a wrong lex shape falls back");
  } finally {
    registerTwice();
    registerMutate();
  }

  assert.deepEqual(X.streamOf(src, X.dialectOf("a.ts")), expectedStream);
  assert.deepEqual(M.mutantsIn("a.ts", src, [1, 2]), expectedMutants);
});

// ── Latency report ──────────────────────────────────────────────────────────────────────────

function median(run, rounds = 3) {
  run();
  const times = [];
  for (let i = 0; i < rounds; i++) {
    const started = performance.now();
    run();
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

test("latency report: JavaScript vs WASM", () => {
  const streams = sourcedFiles.map((f) => streamOfJs(f.text, X.dialectOf(f.path)));
  const files = repoFiles.filter((f) => M.langOf(f.path) && M.isSourcePath(f.path));
  const added = new Map(files.map((f) => [f.path, Array.from({ length: f.text.split("\n").length }, (_, i) => i + 1)]));

  const streamJs = median(() => pureTwice(() => {
    for (const f of sourcedFiles) X.streamOf(f.text, X.dialectOf(f.path));
  }));
  const streamWasm = median(() => {
    for (const f of sourcedFiles) X.streamOf(f.text, X.dialectOf(f.path));
  });

  // The scanner is the part streamOf spends its time in. Measure it alone, then the import pass,
  // against the whole pipeline so a regression points at one of them.
  const scanJs = median(() => {
    for (const f of sourcedFiles) X.scan(f.text, X.dialectOf(f.path));
  }, 1);
  const raws = sourcedFiles.map((f) => X.scan(f.text, X.dialectOf(f.path)));
  const boilerplateJs = median(() => {
    for (const raw of raws) X.boilerplate(raw);
  }, 1);

  const norms = streams.map((s) => X.normStream(s));
  const kgs = pureTwice(() => norms.map((norm) => X.kgrams(norm)));
  const normJs = median(() => {
    for (const s of streams) X.normStream(s);
  }, 1);
  const kgramsJs = median(() => pureTwice(() => {
    for (const norm of norms) X.kgrams(norm);
  }), 1);
  const winnowJs = median(() => pureTwice(() => {
    for (const kg of kgs) X.winnow(kg);
  }), 1);
  const fpJs = median(() => pureTwice(() => {
    for (const s of streams) X.winnow(X.kgrams(X.normStream(s)));
  }), 1);
  const fpWasm = median(() => {
    for (const s of streams) WA.wasmFingerprints(s.raw, s.kind, X.W);
  }, 1);
  const corpusJs = median(() => pureTwice(() => {
    const c = new X.Corpus();
    for (let i = 0; i < sourcedFiles.length; i++) c.addStream(sourcedFiles[i].path, streams[i]);
    c.seal();
  }));
  const corpusWasm = median(() => {
    const c = new X.Corpus();
    for (let i = 0; i < sourcedFiles.length; i++) c.addStream(sourcedFiles[i].path, streams[i]);
    c.seal();
  });

  const mutJs = median(() => pureMutate(() => {
    for (const f of files) M.mutantsIn(f.path, f.text, added.get(f.path));
  }), 1);
  const mutWasm = median(() => {
    for (const f of files) M.mutantsIn(f.path, f.text, added.get(f.path));
  });
  const lexWasm = median(() => {
    for (const f of files) {
      const lang = M.langOf(f.path);
      if (lang) WA.wasmLexLines(f.text, MUTATE_ID[lang.id]);
    }
  }, 1);

  // A graph over the whole repository, including client, plus its real tsconfig and package.json.
  const clientRoot = join(root, "client");
  const clientFiles = existsSync(clientRoot)
    ? walk(clientRoot).map((full) => ({ path: full.slice(root.length + 1).replace(/\\/g, "/"), text: readFileSync(full, "utf8") }))
    : [];
  const graphSources = repoFiles.concat(clientFiles);
  const imports = new Map();
  for (const f of graphSources) {
    if (/\.(?:ts|tsx|js|mjs|cjs|jsx)$/.test(f.path)) {
      const specs = [];
      for (const m of f.text.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']/gm)) specs.push({ spec: m[1], level: 0, names: [] });
      for (const m of f.text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push({ spec: m[1], level: 0, names: [] });
      for (const m of f.text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) specs.push({ spec: m[1], level: 0, names: [] });
      imports.set(f.path, specs);
    }
  }
  const configs = new Map();
  for (const name of ["tsconfig.json", "package.json"]) {
    try {
      configs.set(name, readFileSync(join(root, name), "utf8"));
    } catch {
      // A repository without one of them is still a graph.
    }
  }
  const literals = new Map();
  for (const f of repoFiles) {
    if (!/^tests\/.*\.(?:test|spec)\.mjs$/.test(f.path)) continue;
    const found = [];
    for (const m of f.text.matchAll(/["']((?:\.{0,2}\/|\/)[^"']+)["']/g)) found.push(m[1]);
    if (found.length) literals.set(f.path, found);
  }
  const graphInput = {
    files: [...new Set([...graphSources.map((f) => f.path), ...configs.keys()])],
    imports,
    configs,
    literals,
  };
  let graph;
  const graphJs = median(() => {
    graph = A.buildGraph(graphInput);
  }, 1);

  const tokenCount = streams.reduce((n, s) => n + s.n, 0);
  console.log(
    `# latency: streamOf ${streamJs.toFixed(1)} ms JS / ${streamWasm.toFixed(1)} ms WASM ` +
      `(${(streamJs / streamWasm).toFixed(2)}x, ${sourcedFiles.length} files, ${tokenCount} tokens)`,
  );
  console.log(
    `# latency:   streamOf detail JS scan ${scanJs.toFixed(1)} ms, boilerplate ${boilerplateJs.toFixed(1)} ms; ` +
      `the rest is compaction and allocation`,
  );
  console.log(
    `# latency: Corpus.addStream ${corpusJs.toFixed(1)} ms JS / ${corpusWasm.toFixed(1)} ms WASM ` +
      `(${(corpusJs / corpusWasm).toFixed(2)}x, ${tokenCount} tokens)`,
  );
  console.log(
    `# latency:   fingerprints ${fpJs.toFixed(1)} ms JS / ${fpWasm.toFixed(1)} ms WASM ` +
      `(norm ${normJs.toFixed(1)}, kgrams ${kgramsJs.toFixed(1)}, winnow ${winnowJs.toFixed(1)} ms JS)`,
  );
  console.log(
    `# latency: mutantsIn ${mutJs.toFixed(1)} ms JS / ${mutWasm.toFixed(1)} ms WASM ` +
      `(${(mutJs / mutWasm).toFixed(2)}x, ${files.length} files; native lex lines ${lexWasm.toFixed(1)} ms)`,
  );
  console.log(
    `# latency: buildGraph ${graphJs.toFixed(1)} ms JS over ${graphInput.files.length} files, ${graph?.edges ?? 0} edges ` +
      `(not accelerated: path resolution and Map insertion are string work at the JS boundary)`,
  );

  assert.ok(streamWasm < 10_000, `streamOf WASM took ${streamWasm.toFixed(1)} ms`);
  assert.ok(corpusWasm < 10_000, `Corpus WASM took ${corpusWasm.toFixed(1)} ms`);
  assert.ok(mutWasm < 20_000, `mutantsIn WASM took ${mutWasm.toFixed(1)} ms`);
});
