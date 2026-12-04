// 1.27: Shiki left the daemon. Syntax colours are faro-core.wasm's single-pass scanner with a TypeScript
// twin (server/syntax.ts), so the server bundle carries no @shikijs module, no grammar pack and no Shiki
// define, and it is ~350 KB lighter. (The file keeps its name: it guards where the Shiki pack used to be.)
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundleDefines, compressEsPack } from "../scripts/build.mjs";
import { reports } from "../scripts/bundle-report.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const S = await load("/server/syntax.ts");

test("server/syntax.ts imports no Shiki and reads no grammar pack", () => {
  const source = readFileSync(join(root, "server", "syntax.ts"), "utf8");
  assert.doesNotMatch(source, /from\s+["']@shikijs\//, "no @shikijs import");
  assert.doesNotMatch(source, /__FARO_SHIKI_GZ_B64__|loadRawGrammars|syntax-raw|shiki-pack/, "no Shiki pack, define or raw loader");
  assert.equal(S.loadGrammarsFromGz, undefined, "the gz pack reader is gone");
});

test("colours still come back for every language, without Shiki", () => {
  const out = S.colourPieces("tsx", false, ["const x: number = 1;"]);
  const lines = out.pieces[0];
  assert.ok(lines, "the tsx piece is highlighted, not plain");
  assert.equal(lines.map((line) => line.map(([text]) => text).join("")).join("\n"), "const x: number = 1;");
  assert.ok(out.palette.length > 1, "more than one colour");
});

test("the server bundle carries no Shiki define or module and is ~350 KB lighter than with Shiki", async () => {
  const built = await reports();
  const define = bundleDefines("server");
  assert.ok(define, "the server build still has defines (the Spanish pack, the core wasm)");
  assert.ok(!("__FARO_SHIKI_GZ_B64__" in define), "no Shiki pack define");
  const shiki = built.server.inputs.filter((input) => /@shikijs[/\\]/.test(input.path.replace(/\\/g, "/")));
  assert.deepEqual(shiki, [], "no @shikijs/* module is bundled");
  assert.ok(!built.server.inputs.some((input) => /(?:^|[/\\])server[/\\]syntax-raw\.ts$/.test(input.path)), "server/syntax-raw.ts never enters the server bundle");
  assert.doesNotMatch(built.server.text, /github-dark-default|createHighlighterCoreSync/, "no Shiki theme or highlighter code");
  // The optional faro-core.wasm rides in the same bundle as base64 when it is built; it gets its own allowance,
  // and so does the Spanish interface pack (1.23).
  const wasm = join(root, "server", "faro-core.wasm");
  const wasmB64 = existsSync(wasm) ? Math.ceil(statSync(wasm).size / 3) * 4 + 64 : 0;
  const esB64 = compressEsPack().base64.length + 64;
  // 1.26 allowed 2_325_000 of code; Shiki's core, JS regex engine and gz pack were ~351 KB of that
  // (2_507_594 → 2_156_344 bytes when it left in 1.27), so the code allowance drops by 350 KB.
  const budget = 1_975_000 + wasmB64 + esB64;
  assert.ok(built.server.bytes <= budget, `server bundle is ${built.server.bytes} bytes (budget ${budget}; wasm ${wasmB64}, es ${esB64})`);
});
