import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const T = await load("/shared/token-pack.ts");
const S = await load("/server/token-pack.ts");
const PACK = S.DEFAULT_TOKEN_PACK;

test("the built-in pack is valid, versioned, offline and carries 22+ specs", () => {
  assert.equal(S.validateTokenPack(PACK), true);
  assert.equal(typeof PACK.version, "string");
  assert.ok(PACK.version.length > 0);
  assert.match(PACK.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(PACK.sha256, /^[a-f0-9]{64}$/);
  assert.ok(PACK.specs.length >= 22, `only ${PACK.specs.length} specs`);
  assert.equal(PACK.specs.length, new Set(PACK.specs.map((s) => s.id)).size, "ids are unique");
  assert.equal(S.tokenPackDigest(PACK), PACK.sha256, "sha256 covers version, generatedAt and specs");
  assert.equal(S.loadTokenPack(), PACK, "the default is the checked-in table");
  assert.equal(S.tokenPackDigest(S.loadTokenPack()), PACK.sha256, "stable across loads");
  assert.equal(S.loadTokenPack(JSON.stringify(PACK)).sha256, PACK.sha256, "JSON text loads too");
});

test("validation rejects a broken pack and a tampered price", () => {
  assert.equal(S.validateTokenPack(null), false);
  assert.equal(S.validateTokenPack({}), false);
  assert.equal(S.validateTokenPack({ ...PACK, version: "" }), false);
  assert.equal(S.validateTokenPack({ ...PACK, specs: [] }), false);
  assert.equal(S.validateTokenPack({ ...PACK, sha256: "0".repeat(64) }), false, "digest must match");

  const tampered = JSON.parse(JSON.stringify(PACK));
  tampered.specs[0].prices.input += 1;
  assert.equal(S.validateTokenPack(tampered), false, "a changed price without a new digest is invalid");
  assert.deepEqual(S.tokenPackIssues(tampered), ["sha256 does not match the pack"]);
  assert.equal(S.validateTokenPack(tampered, false), true, "structure can be checked without the digest");
  assert.throws(() => S.loadTokenPack(tampered), /Invalid token pack/);
});

test("30+ known lanes resolve, provider prefixes and aliases included", () => {
  const lanes = [
    "claude/claude-opus-5-5",
    "claude/claude-sonnet-5-5",
    "claude/claude-haiku-5-5",
    "claude/claude-fable-5-2",
    "anthropic/claude-sonnet-5-5",
    "codex/gpt-6.2-sol",
    "codex/gpt-6.2-terra",
    "codex/gpt-6.2-astra",
    "codex/gpt-6.2-mini",
    "codex/gpt-6.2-luna",
    "codex/gpt-6.1-sol",
    "codex/gpt-6.1-terra",
    "codex/gpt-6.1-astra",
    "codex/gpt-6.1-mini",
    "codex/gpt-6.1-luna",
    "codex/gpt-6-sol",
    "codex/gpt-6-luna",
    "opencode-go/deepseek-v4.1-flash",
    "opencode-go/deepseek-v4.1-pro",
    "opencode-go/deepseek-v4-flash",
    "opencode-go/deepseek-v4-pro",
    "opencode-go/glm-5.3",
    "opencode-go/glm-5.2",
    "opencode-go/glm-5.1",
    "opencode-go/kimi-k3",
    "opencode-go/minimax-m3",
    "opencode-go/minimax-m4",
    "opencode/minimax:free",
    "opencode/deepseek-v4.1-flash:free",
    "opencode/glm-5.3:free",
    "opencode/kimi-k3:free",
    "opencode/qwen3-coder:free",
    "opencode/opencode-go/deepseek-v4.1-flash",
  ];
  const found = lanes.map((lane) => T.specFor(PACK, lane));
  assert.ok(found.every(Boolean), "every known lane resolves");
  assert.ok(new Set(found.map((s) => s.id)).size >= 22);
  assert.equal(T.specFor(PACK, "HAIKU").id, "claude-haiku-5-5", "ids and aliases are case-insensitive");
  assert.equal(T.specFor(PACK, "claude-sonnet-5.5").id, "claude-sonnet-5-5", "a dotted alias resolves");
  assert.equal(T.specFor(PACK, "claude-opus-5-5[1m]").id, "claude-opus-5-5", "a context suffix is dropped");
  assert.equal(T.specFor(PACK, "deepseek-v4.1-flash-1017").id, "deepseek-v4.1-flash", "a date suffix resolves uniquely");
  assert.equal(T.specFor(PACK, "gpt-6.2-sol-preview").id, "gpt-6.2-sol", "an unknown build suffix resolves uniquely");
});

test("an unknown lane has no spec and no price, but still estimates", () => {
  assert.equal(T.specFor(PACK, "totally-unknown-model"), null);
  assert.equal(T.specFor(PACK, "gpt-9"), null);
  assert.equal(T.specFor(PACK, "gpt-6.2-s"), null, "an ambiguous prefix is not guessed");
  assert.equal(T.specFor(PACK, ""), null);
  const price = T.priceUsage(null, { input: 10_000, output: 5_000 });
  assert.equal(price.usd, null);
  assert.equal(price.input, null);
  assert.equal(price.output, null);
  assert.equal(price.tokens, 15_000);
  assert.equal(T.estimateTokens("unknown models still count this sentence.").tokens > 0, true);
});

test("prices use every bucket and honour Haiku's 5x line over 100K", () => {
  const haiku = T.specFor(PACK, "claude-haiku-5-5");
  assert.ok(haiku);
  const rates = haiku.prices;
  assert.equal(Array.isArray(rates), false, "Haiku is a priced object, not a free lane");
  const base = T.priceUsage(haiku, { input: 1_000, output: 1_000, cacheRead: 1_000, cacheWrite5m: 1_000, cacheWrite1h: 1_000 });
  const expected = (1_000 * (rates.input + rates.output + rates.cacheRead + rates.cacheWrite5m + rates.cacheWrite1h)) / 1_000_000;
  assert.equal(base.usd, expected);
  assert.equal(base.input, 1_000 * rates.input / 1_000_000);
  assert.equal(base.output, 1_000 * rates.output / 1_000_000);
  assert.equal(base.cacheRead, 1_000 * rates.cacheRead / 1_000_000);
  assert.equal(base.cacheWrite5m, 1_000 * rates.cacheWrite5m / 1_000_000);
  assert.equal(base.cacheWrite1h, 1_000 * rates.cacheWrite1h / 1_000_000);
  assert.equal(base.multiplier, 1);
  assert.equal(base.longContext, false);

  const atLine = T.priceUsage(haiku, { input: 100_000 });
  assert.equal(atLine.longContext, false, "exactly 100K is still the low price");
  assert.equal(atLine.usd, 0.01);

  const over = T.priceUsage(haiku, { input: 100_001 });
  assert.equal(over.longContext, true);
  assert.equal(over.multiplier, 5);
  assert.equal(over.usd, 0.0500005, "$0.10 -> $0.50 per million after 100K");

  const cached = T.priceUsage(haiku, { cacheRead: 100_001 });
  assert.equal(cached.longContext, true, "cache reads count toward the line");
  assert.equal(cached.usd, 0.00500005, "$0.01 -> $0.05 per million after 100K");

  const answerOnly = T.priceUsage(haiku, { output: 200_000 });
  assert.equal(answerOnly.longContext, false, "output alone does not cross an input-side line");
  assert.equal(answerOnly.usd, 0.1);
});

test("a missing rate is null, never an invented price; free lanes are zero", () => {
  const haiku = T.specFor(PACK, "claude-haiku-5-5");
  assert.equal(T.priceUsage({ ...haiku, prices: null }, { input: 1_000 }).usd, null);
  assert.equal(T.priceUsage({ ...haiku, prices: undefined }, { input: 1_000 }).usd, null);
  const partial = { ...haiku, prices: { input: 1 } };
  assert.equal(T.priceUsage(partial, { input: 1_000 }).usd, 0.001, "the bucket it has can be priced");
  assert.equal(T.priceUsage(partial, { input: 1_000, output: 1_000 }).usd, null, "an unpriced output is null");
  assert.equal(T.priceUsage(partial, { input: 1_000, cacheRead: 1_000 }).usd, null, "an unpriced cache read is null");

  const free = T.specFor(PACK, "minimax:free");
  assert.deepEqual(free.prices, [0, 0, 0], "free lanes are written as [0, 0, 0]");
  const zero = T.priceUsage(free, { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000 });
  assert.equal(zero.usd, 0);
  assert.equal(zero.free, true);
  assert.equal(zero.input, 0);
  assert.equal(zero.cacheWrite1h, 0, "a short free array means every bucket is zero");
});

test("compactionWindow respects the pack's line and a tighter configured window", () => {
  const haiku = T.specFor(PACK, "claude-haiku-5-5");
  const sonnet = T.specFor(PACK, "claude-sonnet-5-5");
  assert.equal(T.compactionWindow(haiku), 90_000, "Haiku compacts before its 100K price line");
  assert.equal(T.compactionWindow(haiku, 200_000), 90_000);
  assert.equal(T.compactionWindow(haiku, 50_000), 50_000);
  assert.equal(T.compactionWindow(sonnet), 400_000);
  assert.equal(T.compactionWindow(null), 0);
  assert.equal(T.compactionWindow(null, 120_000), 120_000);
});

test("the estimator is deterministic and tuned for English, Spanish, code and JSON", () => {
  assert.deepEqual(T.estimateTokens(""), { tokens: 0, exact: false });
  assert.deepEqual(T.estimateTokens("   \n\t "), { tokens: 0, exact: false });
  assert.deepEqual(T.estimateTokens("!!!"), { tokens: 1, exact: false }, "punctuation alone is at least one token");

  const english = T.estimateTokens("The quick brown fox jumps over the lazy dog.");
  assert.ok(english.tokens >= 8 && english.tokens <= 12, `English short: ${english.tokens}`);
  const paragraph = T.estimateTokens(
    "Faro runs many coding agents at once: it notifies you when one needs an answer, keeps the sidebar calm, and routes each kind of work to the model that does it best. When a mission is long, it checks the plan against the evidence before saying it is done.",
  );
  assert.ok(paragraph.tokens >= 50 && paragraph.tokens <= 65, `English paragraph: ${paragraph.tokens}`);

  const spanish = T.estimateTokens("El rápido zorro marrón salta sobre el perro perezoso.");
  assert.ok(spanish.tokens >= 12 && spanish.tokens <= 19, `Spanish: ${spanish.tokens}`);

  const code = "const x = fooBar(1, 2);\nfunction getUserById(id: string): User | null {\n  return users.find((u) => u.id === id) ?? null;\n}\n";
  const codeExplicit = T.estimateTokens(code, "code");
  const codeAuto = T.estimateTokens(code);
  assert.ok(codeExplicit.tokens >= 35 && codeExplicit.tokens <= 45, `code: ${codeExplicit.tokens}`);
  assert.equal(codeAuto.tokens, codeExplicit.tokens, "a code snippet is detected as code");
  assert.ok(codeExplicit.tokens > T.estimateTokens(code, "prose").tokens, "code is denser than prose");

  const json = '{"name":"Ada","age":36,"tags":["math","code"]}';
  const jsonExplicit = T.estimateTokens(json, "json");
  assert.ok(jsonExplicit.tokens >= 13 && jsonExplicit.tokens <= 18, `JSON: ${jsonExplicit.tokens}`);
  assert.equal(T.estimateTokens(json).tokens, jsonExplicit.tokens, "a JSON object is detected as JSON");

  const prettyJson = '{\n  "version": "1.24.0",\n  "generatedAt": "2026-12-01T00:00:00.000Z",\n  "models": [\n    { "id": "claude-sonnet-5-5", "input": 3, "output": 15 },\n    { "id": "gpt-6.2-sol", "input": 8, "output": 32 }\n  ]\n}\n';
  const pretty = T.estimateTokens(prettyJson, "json");
  assert.ok(pretty.tokens >= 82 && pretty.tokens <= 105, `pretty JSON: ${pretty.tokens}`);

  assert.deepEqual(T.estimateTokens("same text"), T.estimateTokens("same text"));
  assert.equal(english.exact, false);
  assert.equal(codeExplicit.exact, false);
  assert.equal(jsonExplicit.exact, false);
});

test("a very long text stays capped, O(n) and bounded", () => {
  const text = "word ".repeat(500_000); // 2.5M characters
  const started = Date.now();
  const estimate = T.estimateTokens(text);
  const elapsed = Date.now() - started;
  assert.ok(estimate.tokens > 0);
  assert.ok(estimate.tokens < 1_000_000, `scaled estimate: ${estimate.tokens}`);
  assert.equal(estimate.exact, false);
  assert.ok(elapsed < 3_000, `took ${elapsed} ms`);
});

test("no network: every path still works when fetch throws", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("offline");
  };
  try {
    const pack = S.loadTokenPack();
    assert.equal(S.validateTokenPack(pack), true);
    const spec = T.specFor(pack, "claude-haiku-5-5");
    assert.ok(spec);
    assert.equal(T.priceUsage(spec, { input: 1_000 }).usd, 0.0001);
    assert.equal(T.compactionWindow(spec), 90_000);
    assert.ok(T.estimateTokens("offline text still counts.", "prose").tokens > 0);
  } finally {
    globalThis.fetch = original;
  }
});
