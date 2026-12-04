// Build-time Shiki packing: one gzipped { themes, langs } blob replaces the raw grammar modules in
// server/faro.bundle.js, and server/syntax.ts still colours diffs from the pack or its source fallback.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { compressShikiBuffer, compressShikiToFile } from "../scripts/compress-shiki.mjs";
import { bundleDefines, compressEsPack } from "../scripts/build.mjs";
import { reports } from "../scripts/bundle-report.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
// server/syntax-raw.ts requires the Shiki modules when there is no gz pack beside the source.
globalThis.require ??= createRequire(root + "/package.json");

const S = await load("/server/syntax.ts");
const R = await load("/server/syntax-raw.ts");
const pack = compressShikiBuffer();

test("the pack carries exactly the two themes and fourteen grammars, and gzips well below 500 KB", () => {
  assert.ok(pack.rawBytes > 0 && pack.gzBytes > 0 && pack.gzBytes < pack.rawBytes, `gzip ${pack.gzBytes} < raw ${pack.rawBytes}`);
  assert.ok(pack.rawBytes - pack.gzBytes >= 500_000, `raw→gzip saves ${pack.rawBytes - pack.gzBytes} bytes`);
  assert.ok(pack.base64.length > 0);

  const decoded = S.loadGrammarsFromGz(pack.buffer);
  assert.deepEqual(decoded.themes.map((theme) => theme.name), ["github-dark-default", "github-light-default"]);
  assert.equal(decoded.langs.length, 14);
  assert.ok(decoded.langs.every((registrations) => Array.isArray(registrations) && registrations.length > 0), "every language registration is present");
});

test("the unbundled raw loader still has the same themes and grammars", () => {
  const raw = R.loadRawGrammars();
  assert.deepEqual(raw.themes.map((theme) => theme.name), ["github-dark-default", "github-light-default"]);
  assert.equal(raw.langs.length, 14);
  assert.ok(raw.langs.every((registrations) => Array.isArray(registrations) && registrations.length > 0));
});

test("compressShikiToFile writes server/shiki-pack.gz that reads back as the same pack", async () => {
  const home = await mkdtemp(join(tmpdir(), "faro-shiki-pack-"));
  try {
    const written = compressShikiToFile(home);
    const file = await readFile(join(home, "server", "shiki-pack.gz"));
    assert.deepEqual(file, pack.buffer);
    assert.equal(written.rawBytes, pack.rawBytes);
    assert.equal(written.gzBytes, pack.gzBytes);
    const decoded = S.loadGrammarsFromGz(file);
    assert.equal(decoded.themes.length, 2);
    assert.equal(decoded.langs.length, 14);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a corrupt pack throws cleanly, and the source fallback still colours a diff", () => {
  assert.throws(() => S.loadGrammarsFromGz(Buffer.from("bad")));
  assert.throws(() => S.loadGrammarsFromGz(gzipSync(Buffer.from("not json"))));

  const out = S.colourPieces("tsx", false, ["const x: number = 1;"]);
  const lines = out.pieces[0];
  assert.ok(lines, "the tsx piece is highlighted, not plain");
  assert.ok(lines.length > 0);
  assert.equal(lines.map((line) => line.map(([text]) => text).join("")).join("\n"), "const x: number = 1;");
  assert.ok(out.palette.length > 0, "the answer has a palette");
});

test("the server bundle carries the gz define, no raw Shiki grammar modules, and stays under 2.325 MB", async () => {
  const built = await reports();
  // The optional faro-core.wasm rides in the same bundle as base64 when it is built; it gets its own allowance.
  const wasm = join(root, "server", "faro-core.wasm");
  const wasmB64 = existsSync(wasm) ? Math.ceil(statSync(wasm).size / 3) * 4 + 64 : 0;
  // 1.23: the Spanish interface pack rides in the daemon as gzip+base64 too (it left the client bundle).
  const esB64 = compressEsPack().base64.length + 64;
  // 1.23: spend policy, price table, crew modes and free-twin fallbacks add about 9 KB of real routing code.
  // 1.24: about 132 KB more of real server code (inspect tool, capsules, compress, memguard, flight,
  // worktree pool, swarm exhaust, the diff-hunk mutation and UI audit gates, the house promoter);
  // still no raw Shiki module, and well under bundle-budget's 3 MB ceiling.
  // 1.25: the 24/7 runtime wiring and hot-path LRU caches (affected, twice, cochange, git, fleet) add a few KB more.
  // 1.25: Wave 1 adds the 3-layer orchestrator (orchestrate delegates, batch faro_result), the Swimlane
  // Gantt, Adversarial Interrogate, Blast Radius L1–L5 proof and Verify Setup server code (~40 KB).
  const budget = 2_325_000 + wasmB64 + esB64;
  assert.ok(built.server.bytes <= budget, `server bundle is ${built.server.bytes} bytes (budget ${budget}, wasm ${wasmB64}, es ${esB64})`);
  const define = bundleDefines("server");
  assert.ok(define && define.__FARO_SHIKI_GZ_B64__, "the server build defines the gz pack");
  assert.ok(built.server.text.includes(JSON.parse(define.__FARO_SHIKI_GZ_B64__)), "the base64 pack is injected into the server bundle");
  const rawShiki = built.server.inputs.filter((input) => /@shikijs\/(?:langs|themes)\//.test(input.path.replace(/\\/g, "/")));
  assert.deepEqual(rawShiki, [], "no @shikijs/langs or @shikijs/themes modules are bundled");
  assert.ok(!built.server.inputs.some((input) => /(?:^|[/\\])server[/\\]syntax-raw\.ts$/.test(input.path)), "server/syntax-raw.ts never enters the server bundle");
});
