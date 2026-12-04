/**
 * Faro's safe Node wrapper around `faro-core.wasm`.
 *
 * The Rust core is optional. If the module is missing, corrupt, disabled with `FARO_WASM=0`, or
 * simply not initialised, every helper here falls back to the pure TypeScript implementations in
 * `shared/token-pack.ts`, `shared/twice.ts` and `shared/mutate.ts`. Loading never throws: a bad
 * binary is a status line, not a failed daemon.
 *
 * `initWasm()` registers the clone-fingerprint calls with `setTwiceWasm(...)` and the mutation
 * line lexer with `setMutateWasm(...)`, so the shared modules keep zero imports from the server
 * and still get the native loops when the binary is present.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { estimateTokens, setTokenWasm, SPANISH_SHORT, type EstimateKind } from "../shared/token-pack";
import { setMutateWasm } from "../shared/mutate";
import { K, W, kgrams, setTwiceWasm, winnow, type Stream } from "../shared/twice";

// The build can inline the module as base64. `typeof` is safe when that define is absent.
declare const __FARO_CORE_WASM_B64__: string | undefined;

// ── The tiny ABI ─────────────────────────────────────────────────────────────────────────────

type WasmMemory = { buffer: ArrayBuffer };

type WasmExports = {
  memory: WasmMemory;
  faro_alloc: (bytes: number) => number;
  faro_dealloc: (ptr: number, bytes: number) => void;
  estimate_tokens_utf16: (ptr: number, len: number, kind: number) => number;
  kgrams_u32: (ptr: number, len: number, outPtr: number) => number;
  winnow_u32: (ptr: number, len: number, w: number, outPtr: number) => number;
  stream_utf16: (
    ptr: number,
    len: number,
    dialect: number,
    outKind: number,
    outLine: number,
    outRaw: number,
  ) => number;
  corpus_fingerprints_u32: (
    rawPtr: number,
    len: number,
    kindPtr: number,
    w: number,
    outHash: number,
    outTok: number,
  ) => number;
  mutate_lex_views_utf16: (ptr: number, len: number, lang: number, outViews: number, outBad: number) => number;
  /** 1.27, optional: a module built before the syntax scanner lacks it and syntax stays on TypeScript. */
  tokenize_syntax_utf8: ((lang: number, ptr: number, len: number, outPtr: number, outCap: number) => number) | null;
};

type WasmInstanceLike = { exports: Record<string, unknown> };
type WasmApi = {
  Module: new (bytes: Uint8Array) => unknown;
  Instance: new (module: unknown, imports?: Record<string, unknown>) => WasmInstanceLike;
};

type Core = {
  exports: WasmExports;
  source: "bundle" | "disk";
  bytes: number;
};

export type WasmSource = "bundle" | "disk" | "none";

export type WasmStatus = {
  /** False only when `FARO_WASM=0`; a missing module leaves it true but unloaded. */
  enabled: boolean;
  loaded: boolean;
  source: WasmSource;
  bytes: number;
  /** Why the module is not loaded, or null after a successful load. */
  reason: string | null;
};

const OFF = "0";

let core: Core | null = null;
let status: WasmStatus = {
  enabled: process.env.FARO_WASM !== OFF,
  loaded: false,
  source: "none",
  bytes: 0,
  reason: "not initialised",
};

// ── Loading ──────────────────────────────────────────────────────────────────────────────────

function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function bundledBytes(): Uint8Array | null {
  try {
    if (typeof __FARO_CORE_WASM_B64__ !== "string") return null;
    const text = __FARO_CORE_WASM_B64__.trim();
    if (!text) return null;
    return Uint8Array.from(Buffer.from(text, "base64"));
  } catch {
    return null;
  }
}

function diskBytes(): Uint8Array | null {
  try {
    return new Uint8Array(readFileSync(fileURLToPath(new URL("./faro-core.wasm", import.meta.url).toString())));
  } catch {
    return null;
  }
}

function wasmApi(): WasmApi {
  const api = (globalThis as unknown as { WebAssembly?: WasmApi }).WebAssembly;
  if (!api || typeof api.Module !== "function" || typeof api.Instance !== "function") {
    throw new Error("WebAssembly is unavailable in this runtime");
  }
  return api;
}

function exportFunction(exports: Record<string, unknown>, name: string): (...args: number[]) => number {
  const value = exports[name];
  if (typeof value !== "function") throw new Error(`faro-core.wasm is missing ${name}`);
  return value as (...args: number[]) => number;
}

function coreFrom(bytes: Uint8Array, source: "bundle" | "disk"): Core {
  const api = wasmApi();
  const module = new api.Module(bytes);
  const instance = new api.Instance(module, {});
  const raw = instance.exports;
  const memory = raw.memory;
  if (!memory || typeof memory !== "object" || !("buffer" in memory)) {
    throw new Error("faro-core.wasm has no exported memory");
  }
  return {
    exports: {
      memory: memory as WasmMemory,
      faro_alloc: exportFunction(raw, "faro_alloc"),
      faro_dealloc: exportFunction(raw, "faro_dealloc") as unknown as (ptr: number, bytes: number) => void,
      estimate_tokens_utf16: exportFunction(raw, "estimate_tokens_utf16"),
      kgrams_u32: exportFunction(raw, "kgrams_u32"),
      winnow_u32: exportFunction(raw, "winnow_u32"),
      stream_utf16: exportFunction(raw, "stream_utf16") as unknown as WasmExports["stream_utf16"],
      corpus_fingerprints_u32: exportFunction(raw, "corpus_fingerprints_u32") as unknown as WasmExports["corpus_fingerprints_u32"],
      mutate_lex_views_utf16: exportFunction(raw, "mutate_lex_views_utf16") as unknown as WasmExports["mutate_lex_views_utf16"],
      tokenize_syntax_utf8:
        typeof raw.tokenize_syntax_utf8 === "function" ? (raw.tokenize_syntax_utf8 as NonNullable<WasmExports["tokenize_syntax_utf8"]>) : null,
    },
    source,
    bytes: bytes.byteLength,
  };
}

function accelerator(): NonNullable<Parameters<typeof setTwiceWasm>[0]> {
  return {
    kgrams: (norm) => wasmKgrams(norm),
    winnow: (h, w) => wasmWinnow(h, w),
    stream: (src, dialect) => wasmStream(src, dialect),
    fingerprints: (raw, kind, w) => wasmFingerprints(raw, kind, w),
  };
}

function fail(reason: string, enabled = process.env.FARO_WASM !== OFF): false {
  core = null;
  scratch = null;
  setTwiceWasm(null);
  setMutateWasm(null);
  setTokenWasm(null);
  status = { enabled, loaded: false, source: "none", bytes: 0, reason };
  return false;
}

function mutateAccelerator(): NonNullable<Parameters<typeof setMutateWasm>[0]> {
  return { lexLines: (src, lang) => wasmLexLines(src, lang) };
}

function load(): boolean {
  const bundled = bundledBytes();
  const disk = diskBytes();
  if (!bundled && !disk) {
    return fail(
      "faro-core.wasm is missing: no bundled __FARO_CORE_WASM_B64__ and no server/faro-core.wasm on disk",
    );
  }
  let lastError = "";
  for (const candidate of [
    bundled ? { bytes: bundled, source: "bundle" as const } : null,
    disk ? { bytes: disk, source: "disk" as const } : null,
  ]) {
    if (!candidate) continue;
    try {
      const loaded = coreFrom(candidate.bytes, candidate.source);
      core = loaded;
      status = { enabled: true, loaded: true, source: loaded.source, bytes: loaded.bytes, reason: null };
      setTwiceWasm(accelerator());
      setMutateWasm(mutateAccelerator());
      setTokenWasm(nativeTokens);
      return true;
    } catch (error) {
      lastError = reasonOf(error);
    }
  }
  return fail(`faro-core.wasm is corrupt or incompatible: ${lastError}`);
}

/**
 * Loads the module once. Returns true when the native path is ready. A missing or bad binary
 * returns false and leaves the pure JavaScript implementations registered.
 */
export function initWasm(): boolean {
  if (process.env.FARO_WASM === OFF) {
    return fail("disabled by FARO_WASM=0", false);
  }
  if (core) {
    status.enabled = true;
    return true;
  }
  return load();
}

/** A copy of the current state; safe to log or expose over RPC. */
export function wasmStatus(): WasmStatus {
  return { ...status };
}

// ── Pure fallbacks ───────────────────────────────────────────────────────────────────────────

/**
 * Calls the JavaScript implementation while the native hook is momentarily off. This keeps a
 * failed native call from re-entering itself through `shared/twice.ts`'s accelerator.
 */
function pure<T>(run: () => T): T {
  setTwiceWasm(null);
  try {
    return run();
  } finally {
    if (core) setTwiceWasm(accelerator());
  }
}

// ── Token estimation ────────────────────────────────────────────────────────────────────────

const KIND_SAMPLE = 4_000;
const SPANISH_SAMPLE = 2_500;

const SPANISH_STOP = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "que", "y", "en", "por", "para", "con", "sin", "sobre",
  "se", "es", "son", "su", "sus", "al", "como", "más", "pero", "este", "esta", "estos", "estas", "entre", "cuando", "muy",
  "también", "hay", "donde", "desde", "todo", "todos", "nos", "les", "ni", "contra", "otro", "otra", "ellos", "ella", "yo",
  "él", "tanto", "esa", "eso", "esto", "antes", "algunos", "qué", "quien", "quienes", "nada", "mucho", "muchos", "poco",
  "cual", "estar", "estas", "algo", "nosotros", "mi", "mis", "tú", "te", "ti", "tu", "tus", "ellas", "os", "mío", "mía",
  "nuestro", "nuestra", "nuestros", "nuestras", "vuestro", "vuestra", "vuestros", "vuestras", "ser", "fue", "era", "han",
  "ha", "he", "has", "hemos", "está", "están", "estaba", "estaban", "sí", "no", "ya", "o", "e", "u", "porque", "pues",
]);

function detectKind(text: string): EstimateKind {
  const head = text.slice(0, KIND_SAMPLE).trim();
  if (!head) return "prose";
  const first = head[0];
  const last = head[head.length - 1];
  if ((first === "{" || first === "[") && (last === "}" || last === "]") && /[:"]/.test(head)) return "json";
  if (/=>|::/.test(head)) return "code";
  const words = head.match(/\b(?:const|let|var|function|return|import|export|class|interface|type|def|fn|pub|async|await|struct|enum|package|using|namespace)\b/g)?.length ?? 0;
  const marks = head.match(/[{}()[\];=<>]/g)?.length ?? 0;
  if (words >= 2 && marks >= 2) return "code";
  if (words >= 1 && (marks >= 4 || /[;{}]/.test(head))) return "code";
  return "prose";
}

function spanishProse(text: string): boolean {
  const sample = text.slice(0, SPANISH_SAMPLE);
  if (/[áéíóúüñÁÉÍÓÚÜÑ¿¡]/.test(sample)) return true;
  const words = sample.toLowerCase().match(/\b[a-záéíóúüñ]{1,8}\b/g) ?? [];
  let hits = 0;
  for (const word of words) {
    if (!SPANISH_STOP.has(word)) continue;
    hits++;
    if (hits >= 3) return true;
  }
  return false;
}

function rustKind(text: string, kind?: EstimateKind): number {
  const chosen = kind === "prose" || kind === "code" || kind === "json" ? kind : detectKind(text);
  if (chosen === "code") return 1;
  if (chosen === "json") return 2;
  return spanishProse(text) ? 3 : 0;
}

function fallbackEstimate(text: string, kind?: EstimateKind): { tokens: number; exact: false } {
  return estimateTokens(text, kind);
}

/**
 * The same result as `estimateTokens`, through the native scanner when it is loaded.
 * `kind` is chosen exactly as the JavaScript helper chooses it when omitted.
 */
export function wasmEstimateTokens(text: string, kind?: EstimateKind): { tokens: number; exact: false } {
  const value = typeof text === "string" ? text : "";
  const tokens = core && value.length > 0 ? nativeTokens(value, kind) : null;
  return tokens === null ? fallbackEstimate(value, kind) : { tokens, exact: false };
}

/**
 * The native count, or null when the module is not loaded, the call failed, or the text is long
 * Spanish prose: the shipped binary drops the Spanish bonus at 200 characters, while the JS
 * estimate (1.24) keeps it for the words in the first 200, so that text goes through JS to stay
 * bit-for-bit equal. Registered with `setTokenWasm`, so it must never call `estimateTokens`.
 */
function nativeTokens(value: string, kind?: EstimateKind): number | null {
  const active = core;
  if (!active || value.length === 0) return null;
  const len = value.length;
  const bytes = len * 2;
  const rk = rustKind(value, kind);
  if (rk === 3 && len >= SPANISH_SHORT) return null;
  let ptr = 0;
  try {
    ptr = active.exports.faro_alloc(bytes);
    if (!ptr) throw new Error("faro_alloc returned null");
    const view = new Uint16Array(active.exports.memory.buffer, ptr, len);
    for (let i = 0; i < len; i++) view[i] = value.charCodeAt(i);
    return active.exports.estimate_tokens_utf16(ptr, len, rk) >>> 0;
  } catch {
    return null;
  } finally {
    if (ptr) active.exports.faro_dealloc(ptr, bytes);
  }
}

// ── Clone fingerprints ──────────────────────────────────────────────────────────────────────

/** `kgrams` through the native loop when loaded; bit-for-bit the same hashes as the pure path. */
export function wasmKgrams(norm: Uint32Array): Uint32Array {
  const active = core;
  if (!active || !(norm instanceof Uint32Array)) return pure(() => kgrams(norm));
  const count = norm.length >= K ? norm.length - K + 1 : 0;
  if (count <= 0) return new Uint32Array(0);
  const inBytes = norm.length * 4;
  const outBytes = count * 4;
  let inPtr = 0;
  let outPtr = 0;
  try {
    inPtr = active.exports.faro_alloc(inBytes);
    outPtr = active.exports.faro_alloc(outBytes);
    if (!inPtr || !outPtr) throw new Error("faro_alloc returned null");
    new Uint32Array(active.exports.memory.buffer, inPtr, norm.length).set(norm);
    const written = active.exports.kgrams_u32(inPtr, norm.length, outPtr);
    if (written !== count) throw new Error(`kgrams_u32 wrote ${written}, expected ${count}`);
    return new Uint32Array(active.exports.memory.buffer, outPtr, count).slice();
  } catch {
    return pure(() => kgrams(norm));
  } finally {
    if (inPtr) active.exports.faro_dealloc(inPtr, inBytes);
    if (outPtr) active.exports.faro_dealloc(outPtr, outBytes);
  }
}

/** `winnow` through the native loop when loaded; the indices are identical to the pure path. */
export function wasmWinnow(h: Uint32Array, w = W): number[] {
  const active = core;
  if (!active || !(h instanceof Uint32Array)) return pure(() => winnow(h, w));
  if (h.length === 0) return [];
  if (!Number.isInteger(w) || w < 1 || w > 0xffff_ffff) return pure(() => winnow(h, w));
  const inBytes = h.length * 4;
  const outBytes = h.length * 4;
  let inPtr = 0;
  let outPtr = 0;
  try {
    inPtr = active.exports.faro_alloc(inBytes);
    outPtr = active.exports.faro_alloc(outBytes);
    if (!inPtr || !outPtr) throw new Error("faro_alloc returned null");
    new Uint32Array(active.exports.memory.buffer, inPtr, h.length).set(h);
    const written = active.exports.winnow_u32(inPtr, h.length, w, outPtr);
    if (written > h.length) throw new Error(`winnow_u32 wrote ${written}, expected at most ${h.length}`);
    const out = new Uint32Array(active.exports.memory.buffer, outPtr, written);
    return Array.from(out);
  } catch {
    return pure(() => winnow(h, w));
  } finally {
    if (inPtr) active.exports.faro_dealloc(inPtr, inBytes);
    if (outPtr) active.exports.faro_dealloc(outPtr, outBytes);
  }
}

// ── Streaming tokenizer ─────────────────────────────────────────────────────────────────────

/** The whole `streamOf` pipeline for a built-in dialect id; null when the module cannot answer. */
export function wasmStream(src: string, dialect: number): Stream | null {
  const active = core;
  if (!active || typeof src !== "string" || !Number.isInteger(dialect) || dialect < 0 || dialect > 12) return null;
  const len = src.length;
  if (len === 0) return { n: 0, raw: new Uint32Array(0), kind: new Uint8Array(0), line: new Uint32Array(0) };
  const inBytes = len * 2;
  const outBytes = len * 4;
  let inPtr = 0;
  let kindPtr = 0;
  let linePtr = 0;
  let rawPtr = 0;
  try {
    inPtr = active.exports.faro_alloc(inBytes);
    kindPtr = active.exports.faro_alloc(len);
    linePtr = active.exports.faro_alloc(outBytes);
    rawPtr = active.exports.faro_alloc(outBytes);
    if (!inPtr || !kindPtr || !linePtr || !rawPtr) return null;
    const view = new Uint16Array(active.exports.memory.buffer, inPtr, len);
    for (let i = 0; i < len; i++) view[i] = src.charCodeAt(i);
    const written = active.exports.stream_utf16(inPtr, len, dialect, kindPtr, linePtr, rawPtr);
    if (written === 0xffff_ffff || written > len) return null;
    return {
      n: written,
      raw: new Uint32Array(active.exports.memory.buffer, rawPtr, written).slice(),
      kind: new Uint8Array(active.exports.memory.buffer, kindPtr, written).slice(),
      line: new Uint32Array(active.exports.memory.buffer, linePtr, written).slice(),
    };
  } catch {
    return null;
  } finally {
    if (inPtr) active.exports.faro_dealloc(inPtr, inBytes);
    if (kindPtr) active.exports.faro_dealloc(kindPtr, len);
    if (linePtr) active.exports.faro_dealloc(linePtr, outBytes);
    if (rawPtr) active.exports.faro_dealloc(rawPtr, outBytes);
  }
}

// ── Corpus fingerprints ─────────────────────────────────────────────────────────────────────

/** Normal form, k-grams and winnow in one native pass; null when the module cannot answer. */
export function wasmFingerprints(
  raw: Uint32Array,
  kind: Uint8Array,
  w = W,
): { hash: Uint32Array; tok: Uint32Array } | null {
  const active = core;
  if (!active || !(raw instanceof Uint32Array) || !(kind instanceof Uint8Array)) return null;
  if (raw.length < K || kind.length !== raw.length) return null;
  if (!Number.isInteger(w) || w < 1 || w > raw.length) return null;
  const len = raw.length;
  const rawBytes = len * 4;
  const kindBytes = len;
  const outBytes = len * 4;
  let rawPtr = 0;
  let kindPtr = 0;
  let hashPtr = 0;
  let tokPtr = 0;
  try {
    rawPtr = active.exports.faro_alloc(rawBytes);
    kindPtr = active.exports.faro_alloc(kindBytes);
    hashPtr = active.exports.faro_alloc(outBytes);
    tokPtr = active.exports.faro_alloc(outBytes);
    if (!rawPtr || !kindPtr || !hashPtr || !tokPtr) return null;
    new Uint32Array(active.exports.memory.buffer, rawPtr, len).set(raw);
    new Uint8Array(active.exports.memory.buffer, kindPtr, len).set(kind);
    const written = active.exports.corpus_fingerprints_u32(rawPtr, len, kindPtr, w, hashPtr, tokPtr);
    if (written === 0 || written > len - K + 1) return null;
    return {
      hash: new Uint32Array(active.exports.memory.buffer, hashPtr, written).slice(),
      tok: new Uint32Array(active.exports.memory.buffer, tokPtr, written).slice(),
    };
  } catch {
    return null;
  } finally {
    if (rawPtr) active.exports.faro_dealloc(rawPtr, rawBytes);
    if (kindPtr) active.exports.faro_dealloc(kindPtr, kindBytes);
    if (hashPtr) active.exports.faro_dealloc(hashPtr, outBytes);
    if (tokPtr) active.exports.faro_dealloc(tokPtr, outBytes);
  }
}

// ── mutantsIn line views ─────────────────────────────────────────────────────────────────────

/** The code view of every line and one bad flag per line; null when JavaScript must lex. */
export function wasmLexLines(src: string, lang: number): { views: Uint16Array; bad: Uint8Array } | null {
  const active = core;
  if (!active || typeof src !== "string" || !Number.isInteger(lang) || lang < 0 || lang > 4) return null;
  const len = src.length;
  const inBytes = len * 2;
  const viewBytes = len * 2;
  const lines = len + 1;
  let inPtr = 0;
  let viewPtr = 0;
  let badPtr = 0;
  try {
    inPtr = active.exports.faro_alloc(inBytes);
    viewPtr = active.exports.faro_alloc(viewBytes);
    badPtr = active.exports.faro_alloc(lines);
    if (!inPtr || !viewPtr || !badPtr) return null;
    const input = new Uint16Array(active.exports.memory.buffer, inPtr, len);
    for (let i = 0; i < len; i++) input[i] = src.charCodeAt(i);
    const count = active.exports.mutate_lex_views_utf16(inPtr, len, lang, viewPtr, badPtr);
    if (count < 0 || count > lines) return null;
    const viewLen = len - (count - 1);
    if (viewLen < 0 || viewLen > len) return null;
    return {
      views: new Uint16Array(active.exports.memory.buffer, viewPtr, viewLen).slice(),
      bad: new Uint8Array(active.exports.memory.buffer, badPtr, count).slice(),
    };
  } catch {
    return null;
  } finally {
    if (inPtr) active.exports.faro_dealloc(inPtr, inBytes);
    if (viewPtr) active.exports.faro_dealloc(viewPtr, viewBytes);
    if (badPtr) active.exports.faro_dealloc(badPtr, lines);
  }
}

// ── Syntax colours ──────────────────────────────────────────────────────────────────────────

/**
 * Reused input and output buffers in linear memory for `tokenize_syntax_utf8`, so a diff's many
 * pieces don't allocate per call. Kept only while small; a big piece frees its buffers after use.
 */
type Scratch = { owner: Core; inPtr: number; inCap: number; outPtr: number; outCap: number };
let scratch: Scratch | null = null;
const SCRATCH_KEEP_BYTES = 256 * 1024;

function freeScratch(): void {
  const s = scratch;
  scratch = null;
  if (!s) return;
  try {
    if (s.inPtr) s.owner.exports.faro_dealloc(s.inPtr, s.inCap);
    if (s.outPtr) s.owner.exports.faro_dealloc(s.outPtr, s.outCap * 4);
  } catch {
    // A module that can't free is let go with its memory.
  }
}

/** Whether the loaded module has the syntax scanner (an older `faro-core.wasm` doesn't). */
export function wasmHasSyntax(): boolean {
  return Boolean(core?.exports.tokenize_syntax_utf8);
}

/**
 * Syntax spans for UTF-8 code in `langId` (SYNTAX_LANGS order): flat `(byte_start, byte_end, class)`
 * triplets, copied out of linear memory. Null when `FARO_WASM=0`, the module isn't loaded, it predates
 * the scanner, or the call fails; `server/syntax.ts` then uses its TypeScript twin.
 */
export function wasmTokenizeSyntax(langId: number, utf8Bytes: Uint8Array): Uint32Array | null {
  const active = core;
  const fn = active?.exports.tokenize_syntax_utf8;
  if (!active || !fn || process.env.FARO_WASM === OFF) return null;
  if (!(utf8Bytes instanceof Uint8Array) || !Number.isInteger(langId) || langId < 0) return null;
  const len = utf8Bytes.length;
  if (len === 0) return new Uint32Array(0);
  // One span per byte at most, so 3 x len u32s always suffice.
  const need = 3 * len;
  try {
    if (scratch && scratch.owner !== active) scratch = null;
    if (!scratch || scratch.inCap < len || scratch.outCap < need) {
      freeScratch();
      const inCap = Math.max(len, 4096);
      const outCap = Math.max(need, 3 * 4096);
      const inPtr = active.exports.faro_alloc(inCap);
      const outPtr = inPtr ? active.exports.faro_alloc(outCap * 4) : 0;
      if (!inPtr || !outPtr) {
        if (inPtr) active.exports.faro_dealloc(inPtr, inCap);
        return null;
      }
      scratch = { owner: active, inPtr, inCap, outPtr, outCap };
    }
    const s = scratch;
    new Uint8Array(active.exports.memory.buffer, s.inPtr, len).set(utf8Bytes);
    const written = fn(langId, s.inPtr, len, s.outPtr, s.outCap) >>> 0;
    if (written % 3 !== 0 || written > s.outCap) return null;
    return new Uint32Array(active.exports.memory.buffer, s.outPtr, written).slice();
  } catch {
    freeScratch();
    return null;
  } finally {
    if (scratch && scratch.inCap + scratch.outCap * 4 > SCRATCH_KEEP_BYTES) freeScratch();
  }
}

/** Bytes of the module's linear memory now; 0 when not loaded (tests: scratch reuse doesn't grow it). */
export function wasmMemoryBytes(): number {
  return core ? core.exports.memory.buffer.byteLength : 0;
}

/** Frees the syntax scratch buffers (the RAM guard, through `trimSyntaxCache`). */
export function wasmReleaseSyntaxScratch(): void {
  freeScratch();
}
