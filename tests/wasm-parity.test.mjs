import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const WA = await load("/server/wasm.ts");
const X = await load("/shared/twice.ts");
const T = await load("/shared/token-pack.ts");

const WASM = root + "/server/faro-core.wasm";
const CARGO = root + "/native/faro-core/Cargo.toml";
const LIB_RS = root + "/native/faro-core/src/lib.rs";

// Independent references for the two pure loops. They are written out here, not imported from
// shared/twice.ts, so the test can tell the accelerator and the production JS apart.
const K = X.K;
const W = X.W;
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

function refWinnow(h, w = W) {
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

const realSource = readFileSync(root + "/shared/twice.ts", "utf8");
const realNorm = X.normStream(X.streamOf(realSource, X.dialectOf("twice.ts")));

// ── The crate, before and after cross-compilation ────────────────────────────────────────────

test("faro-core is a zero-dependency cdylib with every required C export", () => {
  const cargo = readFileSync(CARGO, "utf8");
  assert.match(cargo, /\[lib\][\s\S]*?crate-type\s*=\s*\["cdylib"\]/);
  assert.match(cargo, /opt-level\s*=\s*"z"/);
  assert.match(cargo, /\blto\s*=\s*true/);
  assert.match(cargo, /codegen-units\s*=\s*1/);
  assert.match(cargo, /panic\s*=\s*"abort"/);
  assert.match(cargo, /strip\s*=\s*true/);
  assert.doesNotMatch(cargo, /^\s*\[(?:dev-|build-)?dependencies\]\s*$/m, "no external crates");

  const rust = readFileSync(LIB_RS, "utf8");
  for (const name of ["faro_alloc", "faro_dealloc", "estimate_tokens_utf16", "kgrams_u32", "winnow_u32"]) {
    assert.match(
      rust,
      new RegExp(`#\\[no_mangle\\]\\s*\\n\\s*pub extern "C" fn ${name}\\s*\\(`),
      `${name} is exported with the C ABI`,
    );
  }
  assert.match(rust, /const K: usize = 25;/);
  assert.match(rust, /const B: u32 = 16_777_619;/);
  assert.match(rust, /const MAX_ESTIMATE_CHARS: usize = 1_000_000;/);
  assert.match(rust, /0x85eb_ca6b/);
  assert.match(rust, /0xc2b2_ae35/);
  assert.match(rust, /#\[cfg\(test\)\]/);
  assert.match(rust, /#\[test\]/);

  if (existsSync(WASM)) {
    const info = statSync(WASM);
    assert.ok(info.size > 0, "a compiled module is not empty");
    assert.ok(info.size < 64 * 1024, `faro-core.wasm is ${info.size} bytes, over the 64 KB budget`);
    const head = readFileSync(WASM).subarray(0, 4);
    assert.deepEqual(Array.from(head), [0x00, 0x61, 0x73, 0x6d], "the wasm magic number");
  }
});

// ── The pure hook ────────────────────────────────────────────────────────────────────────────

test("setTwiceWasm routes both loops and bad accelerators fall back to JavaScript", () => {
  const expected = Array.from(refKgrams(realNorm));
  const expectedWinnow = refWinnow(refKgrams(realNorm), 4);
  assert.ok(expected.length > 0, "the repository source is long enough to fingerprint");
  try {
    let calls = 0;
    const fakeCount = Math.max(0, realNorm.length - K + 1);
    X.setTwiceWasm({
      kgrams: (norm) => {
        calls++;
        return new Uint32Array(fakeCount).fill(7);
      },
      winnow: (_h, w) => [w, 42],
    });
    const fast = X.kgrams(realNorm);
    assert.equal(calls, 1, "kgrams used the registered accelerator");
    assert.equal(fast.length, fakeCount);
    assert.equal(fast[0], 7);
    assert.deepEqual(X.winnow(refKgrams(realNorm), 4), [4, 42], "winnow used the registered accelerator");

    X.setTwiceWasm({
      kgrams: () => {
        throw new Error("native failure");
      },
      winnow: () => {
        throw new Error("native failure");
      },
    });
    assert.deepEqual(Array.from(X.kgrams(realNorm)), expected, "a throwing kgrams hook falls back");
    assert.deepEqual(X.winnow(refKgrams(realNorm), 4), expectedWinnow, "a throwing winnow hook falls back");

    X.setTwiceWasm({ kgrams: () => [1, 2, 3], winnow: () => "not an array" });
    assert.deepEqual(Array.from(X.kgrams(realNorm)), expected, "a wrong-shaped kgrams result falls back");
    assert.deepEqual(X.winnow(refKgrams(realNorm), 4), expectedWinnow, "a wrong-shaped winnow result falls back");
  } finally {
    X.setTwiceWasm(null);
  }
  assert.deepEqual(Array.from(X.kgrams(realNorm)), expected, "clearing the hook restores the pure path");
  assert.deepEqual(X.winnow(refKgrams(realNorm), 4), expectedWinnow);
});

// ── JS edge cases the accelerator must reproduce ─────────────────────────────────────────────

test("kgrams and winnow handle empty, short, exact-K and tied inputs", () => {
  assert.equal(X.kgrams(new Uint32Array(0)).length, 0);
  assert.equal(X.kgrams(randomWords(1, K - 1)).length, 0);
  const exact = randomWords(2, K);
  const exactOut = X.kgrams(exact);
  assert.equal(exactOut.length, 1);
  assert.equal(exactOut[0], refKgrams(exact)[0]);
  const longer = randomWords(3, K + 7);
  assert.equal(X.kgrams(longer).length, 8);
  assert.deepEqual(Array.from(X.kgrams(longer)), Array.from(refKgrams(longer)));
  // The rolling hash is the hash of each window, so every offset agrees with a direct k-gram.
  const all = X.kgrams(realNorm);
  for (const at of [0, 1, 17, 40, all.length - 1]) {
    assert.equal(all[at], refKgrams(realNorm.subarray(at, at + K))[0], `k-gram at ${at}`);
  }

  assert.deepEqual(X.winnow(new Uint32Array(0)), []);
  assert.deepEqual(X.winnow(Uint32Array.from([5, 3, 9]), 4), [1], "fewer than a window keeps the smallest");
  assert.deepEqual(X.winnow(Uint32Array.from([4, 4, 4, 4, 4, 4]), 4), [3, 4, 5], "rightmost among equals");
  assert.deepEqual(X.winnow(Uint32Array.from([4, 4, 4, 4, 4, 4]), 1), [0, 1, 2, 3, 4, 5], "window of one keeps all");
  const paper = Uint32Array.from([77, 74, 42, 17, 98, 50, 17, 98, 8, 88, 67, 39, 77, 74, 42, 17, 98]);
  assert.deepEqual(X.winnow(paper, 4), [3, 6, 8, 11, 15]);
  assert.deepEqual(X.winnow(paper, 4), refWinnow(paper, 4));
});

test("real TypeScript and random buffers keep the winnow invariants", () => {
  assert.ok(realNorm.length > 1_000, `only ${realNorm.length} tokens`);
  const realK = X.kgrams(realNorm);
  assert.equal(realK.length, realNorm.length - K + 1);
  assert.deepEqual(Array.from(realK), Array.from(refKgrams(realNorm)));
  const kept = X.winnow(realK);
  assert.deepEqual(kept, refWinnow(realK));
  assert.ok(kept.length > 0 && kept.length < realK.length);
  for (let i = 1; i < kept.length; i++) assert.ok(kept[i] > kept[i - 1], "indices are sorted and unique");
  for (const at of kept) {
    assert.ok(at >= 0 && at < realK.length);
    assert.equal(realK[at], refKgrams(realNorm)[at]);
  }

  for (const length of [0, 1, K - 1, K, K + 1, 2 * K, 500, 2_000]) {
    const norm = randomWords(100 + length, length);
    assert.deepEqual(Array.from(X.kgrams(norm)), Array.from(refKgrams(norm)), `kgrams length ${length}`);
    const hashes = X.kgrams(norm);
    for (const w of [1, 2, 4, 7, 31]) {
      assert.deepEqual(X.winnow(hashes, w), refWinnow(hashes, w), `winnow length ${length} w ${w}`);
    }
  }
});

// ── Loading is optional and never throws ─────────────────────────────────────────────────────

test("FARO_WASM=0 and a missing module both fall back without throwing", async () => {
  const previous = process.env.FARO_WASM;
  try {
    process.env.FARO_WASM = "0";
    assert.equal(await WA.initWasm(), false);
    const off = WA.wasmStatus();
    assert.equal(off.enabled, false);
    assert.equal(off.loaded, false);
    assert.equal(off.source, "none");
    assert.match(off.reason ?? "", /FARO_WASM=0/);
    const copy = WA.wasmStatus();
    copy.loaded = true;
    assert.equal(WA.wasmStatus().loaded, false, "status is a copy");

    for (const [text, kind] of [
      ["The quick brown fox jumps over the lazy dog.", undefined],
      ["const x = 1;\n", "code"],
      ['{"a":1}', "json"],
      ["El rápido zorro marrón salta sobre el perro perezoso.", "prose"],
    ]) {
      assert.deepEqual(WA.wasmEstimateTokens(text, kind), T.estimateTokens(text, kind));
    }
    assert.deepEqual(Array.from(WA.wasmKgrams(realNorm)), Array.from(X.kgrams(realNorm)));
    assert.deepEqual(WA.wasmWinnow(refKgrams(realNorm), 4), refWinnow(refKgrams(realNorm), 4));

    if (!existsSync(WASM)) {
      delete process.env.FARO_WASM;
      assert.equal(await WA.initWasm(), false);
      const missing = WA.wasmStatus();
      assert.equal(missing.enabled, true);
      assert.equal(missing.loaded, false);
      assert.match(missing.reason ?? "", /(?:missing|absent).*faro-core\.wasm|faro-core\.wasm.*(?:missing|absent)/i);
      assert.deepEqual(WA.wasmEstimateTokens("offline text still counts.", "prose"), T.estimateTokens("offline text still counts.", "prose"));
    }
  } finally {
    if (previous === undefined) delete process.env.FARO_WASM;
    else process.env.FARO_WASM = previous;
  }
});

// ── Live module, when the crate has been cross-compiled ─────────────────────────────────────

test("live faro-core.wasm matches JavaScript bit-for-bit, or the source is ready to build", async () => {
  const previous = process.env.FARO_WASM;
  try {
    if (!existsSync(WASM)) {
      delete process.env.FARO_WASM;
      assert.equal(await WA.initWasm(), false, "no binary is a soft failure");
      assert.equal(WA.wasmStatus().loaded, false);
      assert.match(WA.wasmStatus().reason ?? "", /faro-core\.wasm/i);
      assert.deepEqual(WA.wasmEstimateTokens("before cross-compilation the JS path still works.", "prose"), T.estimateTokens("before cross-compilation the JS path still works.", "prose"));
      assert.deepEqual(Array.from(WA.wasmKgrams(realNorm)), Array.from(refKgrams(realNorm)));
      assert.deepEqual(WA.wasmWinnow(refKgrams(realNorm), 4), refWinnow(refKgrams(realNorm), 4));
      return;
    }

    delete process.env.FARO_WASM;
    assert.equal(await WA.initWasm(), true, WA.wasmStatus().reason ?? "the module should load");
    const status = WA.wasmStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.loaded, true);
    assert.ok(status.source === "disk" || status.source === "bundle");
    assert.ok(status.bytes > 0 && status.bytes < 64 * 1024, `module is ${status.bytes} bytes`);

    const longText = "word ".repeat(200_100); // past the 1M-code-unit head cap
    const samples = [
      ["", undefined],
      ["   \n\t ", undefined],
      ["!!!", undefined],
      ["The quick brown fox jumps over the lazy dog.", undefined],
      ["The quick brown fox jumps over the lazy dog.", "prose"],
      ["El rápido zorro marrón salta sobre el perro perezoso.", undefined],
      ["El rápido zorro marrón salta sobre el perro perezoso.", "prose"],
      ["const x = fooBar(1, 2);\nfunction getUserById(id: string): User | null {\n  return users.find((u) => u.id === id) ?? null;\n}\n", "code"],
      ["const x = fooBar(1, 2);\nfunction getUserById(id: string): User | null {\n  return users.find((u) => u.id === id) ?? null;\n}\n", undefined],
      ['{"name":"Ada","age":36,"tags":["math","code"]}', "json"],
      ['{\n  "version": "1.24.0",\n  "models": [\n    { "id": "claude-sonnet-5-5", "input": 3, "output": 15 }\n  ]\n}\n', undefined],
      ["a\r\nb\r\n😀\r\nfoo_bar 12345 https://x.dev/a?b=c", undefined],
      ["\ud83d lone high surrogate, then \udc00 lone low surrogate", undefined],
      ["word ".repeat(20), undefined],
      [longText, undefined],
    ];
    for (const [text, kind] of samples) {
      assert.deepEqual(
        WA.wasmEstimateTokens(text, kind),
        T.estimateTokens(text, kind),
        `estimate parity for ${JSON.stringify(text.slice(0, 32))} kind ${kind}`,
      );
    }

    const norms = [
      new Uint32Array(0),
      randomWords(7, 1),
      randomWords(8, K - 1),
      randomWords(9, K),
      randomWords(10, K + 1),
      randomWords(11, 2_000),
      realNorm,
    ];
    for (const norm of norms) {
      const fast = WA.wasmKgrams(norm);
      const ref = refKgrams(norm);
      assert.equal(fast.length, ref.length, `kgrams length for ${norm.length} tokens`);
      for (let i = 0; i < ref.length; i++) assert.equal(fast[i], ref[i], `kgrams value ${i} for ${norm.length} tokens`);
      assert.deepEqual(Array.from(X.kgrams(norm)), Array.from(ref), "the shared hook now reaches the module");
    }

    for (const hashes of [
      new Uint32Array(0),
      Uint32Array.from([5, 3, 9]),
      Uint32Array.from([4, 4, 4, 4, 4, 4]),
      Uint32Array.from([77, 74, 42, 17, 98, 50, 17, 98, 8, 88, 67, 39, 77, 74, 42, 17, 98]),
      refKgrams(realNorm),
      randomWords(12, 3_000),
    ]) {
      for (const w of [1, 2, 4, 7, 64]) {
        assert.deepEqual(WA.wasmWinnow(hashes, w), refWinnow(hashes, w), `winnow parity ${hashes.length} tokens w ${w}`);
      }
    }
    assert.deepEqual(WA.wasmWinnow(new Uint32Array(0)), []);
    assert.deepEqual(WA.wasmWinnow(Uint32Array.from([5, 3, 9]), 4), [1]);

    const estimateText = "Faro runs many coding agents at once: it notifies you when one needs an answer, keeps the sidebar calm, and routes each kind of work to the model that does it best.".repeat(20);
    const started = performance.now();
    for (let i = 0; i < 200; i++) WA.wasmKgrams(realNorm);
    const kgramsMs = performance.now() - started;
    assert.ok(kgramsMs < 5_000, `200 native kgrams calls took ${kgramsMs.toFixed(1)} ms`);

    const hashStart = performance.now();
    for (let i = 0; i < 200; i++) WA.wasmWinnow(refKgrams(realNorm), 4);
    const winnowMs = performance.now() - hashStart;
    assert.ok(winnowMs < 5_000, `200 native winnow calls took ${winnowMs.toFixed(1)} ms`);

    const estimateStart = performance.now();
    for (let i = 0; i < 100; i++) WA.wasmEstimateTokens(estimateText, "prose");
    const estimateMs = performance.now() - estimateStart;
    assert.ok(estimateMs < 5_000, `100 native estimates took ${estimateMs.toFixed(1)} ms`);
  } finally {
    if (previous === undefined) delete process.env.FARO_WASM;
    else process.env.FARO_WASM = previous;
  }
});
