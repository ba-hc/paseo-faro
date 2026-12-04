// The Spanish interface pack: built once by the daemon (gzip + base64 in the bundle, the maps in
// source), served over faro.i18n.pack, cached by the client by version, and kept out of the client
// bundle so an English window never downloads it.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { bundleDefines } from "../scripts/build.mjs";
import { reports } from "../scripts/bundle-report.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const P = await load("/server/i18n-pack.ts");
const C = await load("/client/i18n.ts");
const { i18nPack } = await load("/shared/i18n-contract.ts");
const { registerI18nRpc } = await load("/server/rpc/i18n.ts");

test("faro.i18n.pack returns the merged table and its version", async () => {
  const handlers = new Map();
  registerI18nRpc({
    server: {
      handle(contract, handler) {
        handlers.set(contract.name, handler);
      },
    },
  });
  assert.equal(i18nPack.name, "faro.i18n.pack");
  const handler = handlers.get("faro.i18n.pack");
  assert.equal(typeof handler, "function");
  const pack = await handler({ lang: "es" });
  assert.equal(pack.lang, "es");
  assert.equal(pack.version, P.esPack().version);
  assert.deepEqual(pack.strings, P.esPack().strings);
  assert.ok(Object.keys(pack.strings).length > 3_500, `the pack has ${Object.keys(pack.strings).length} strings`);
});

test("the pack round-trips through gzip and base64", () => {
  const pack = P.esPack();
  const encoded = P.esPackBase64();
  assert.ok(encoded.length > 100_000, `base64 pack is ${encoded.length} bytes`);
  assert.deepEqual(P.decodeEsPack(encoded), pack);
  assert.deepEqual(P.decodeEsPack(P.esPackBuffer().toString("base64")), pack);

  const raw = Buffer.from(JSON.stringify(pack));
  const gz = P.esPackBuffer();
  assert.ok(gz.length < raw.length, `gzip ${gz.length} < raw ${raw.length}`);
  assert.ok(raw.length - gz.length > 200_000, `gzip saves ${raw.length - gz.length} bytes`);
});

test("the version is a stable short hash of the table, and the build define carries it", () => {
  const first = P.esPack();
  const second = P.esPack();
  assert.equal(first.version, second.version);
  assert.match(first.version, /^[0-9a-f]{12}$/);

  const define = bundleDefines("server");
  assert.ok(define && define.__FARO_ES_PACK_B64__, "the server build defines the gzip pack");
  const packed = P.decodeEsPack(JSON.parse(define.__FARO_ES_PACK_B64__));
  assert.equal(packed.version, first.version);
  assert.deepEqual(packed.strings, first.strings);
  assert.equal(bundleDefines("server").__FARO_ES_PACK_B64__, define.__FARO_ES_PACK_B64__, "the define does not change between builds");
});

test("before a pack arrives, Spanish renders the English text unchanged", () => {
  assert.equal(C.esPackVersion(), null);
  assert.equal(C.translate("es", "Needs you"), "Needs you");
  assert.equal(C.translate("es", "Resets in {time}", { time: "3m" }), "Resets in 3m");
});

test("a loaded pack translates, interpolates placeholders, and falls back to English for missing keys", () => {
  C.cacheEsPack({
    lang: "es",
    version: "test-pack",
    strings: {
      "Needs you": "Te necesita",
      "{n} agents finished": "{n} agentes terminaron",
      "Resets in {time}": "Se reinicia en {time}",
    },
  });
  assert.equal(C.esPackVersion(), "test-pack");
  assert.equal(C.translate("es", "Needs you"), "Te necesita");
  assert.equal(C.translate("es", "{n} agents finished", { n: 3 }), "3 agentes terminaron");
  assert.equal(C.translate("es", "Resets in {time}", { time: "3m" }), "Se reinicia en 3m");
  assert.equal(C.translate("es", "Not in this pack"), "Not in this pack");
  assert.equal(C.translate("en", "Needs you"), "Needs you");
});

test("the client bundle no longer carries the Spanish maps; the server pack still holds them", async () => {
  const built = await reports();
  const sample = "Tus agentes, a la vista.";
  const relative = (path) => path.replace(/\\/g, "/");

  assert.ok(!built.client.text.includes(sample), "the client bundle has no Spanish sample");
  assert.deepEqual(
    built.client.inputs.map((input) => relative(input.path)).filter((path) => path.startsWith("client/i18n/")),
    [],
    "no client/i18n map module is bundled into the client",
  );
  // 1.26: Onboarding (client/onboarding*.tsx), GenUI widgets (client/genui*.tsx) and the 180 Hz depth/chrome CSS
  // add ~60 KB to the client bundle; still no Spanish maps in it (checked above).
  assert.ok(built.client.bytes < 2_050_000, `client bundle is ${built.client.bytes} bytes`);

  const define = bundleDefines("server");
  const base64 = JSON.parse(define.__FARO_ES_PACK_B64__);
  assert.ok(built.server.text.includes(base64), "the base64 pack is injected into the server bundle");
  assert.ok(Object.values(P.decodeEsPack(base64).strings).includes(sample), "the server pack carries the sample");
  assert.deepEqual(
    built.server.inputs.map((input) => relative(input.path)).filter((path) => path.startsWith("client/i18n/")),
    [],
    "the server bundle carries the gz pack, not the raw maps as well",
  );
});
