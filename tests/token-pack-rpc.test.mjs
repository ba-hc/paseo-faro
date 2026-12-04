import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const W = await load("/server/token-wire.ts");
const S = await load("/server/token-pack.ts");
const T = await load("/shared/token-pack.ts");

function wire() {
  const handlers = new Map();
  const server = { handle: (rpc, fn) => void handlers.set(rpc.name, fn) };
  const tokenWire = W.registerTokenPack(server);
  return { handlers, tokenWire, call: (name, input, ctx = {}) => handlers.get(name)(input, ctx) };
}

test("registerTokenPack registers exactly the two token RPCs", () => {
  const { handlers, tokenWire } = wire();
  assert.deepEqual([...handlers.keys()].sort(), ["faro.tokens.estimate", "faro.tokens.pack"]);
  assert.equal(tokenWire.pack.sha256, S.DEFAULT_TOKEN_PACK.sha256);
  assert.equal(W.tokenPackRpc.name, "faro.tokens.pack");
  assert.equal(W.tokenEstimateRpc.name, "faro.tokens.estimate");
});

test("faro.tokens.pack returns version, generatedAt, sha256, count and every spec", async () => {
  const { call } = wire();
  const result = await call("faro.tokens.pack", {});
  assert.equal(result.version, S.DEFAULT_TOKEN_PACK.version);
  assert.equal(result.generatedAt, S.DEFAULT_TOKEN_PACK.generatedAt);
  assert.equal(result.sha256, S.DEFAULT_TOKEN_PACK.sha256);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.modelsCount, S.DEFAULT_TOKEN_PACK.specs.length);
  assert.ok(result.modelsCount >= 22);
  assert.equal(result.specs.length, result.modelsCount);
  assert.deepEqual(result.specs.map((s) => s.id), S.DEFAULT_TOKEN_PACK.specs.map((s) => s.id));
  W.tokenPackRpc.input.parse({});
  assert.doesNotThrow(() => W.tokenPackRpc.output.parse(result));
});

test("faro.tokens.estimate resolves a known lane and reports the compaction window", async () => {
  const { call } = wire();
  const result = await call("faro.tokens.estimate", { text: "The quick brown fox jumps over the lazy dog.", model: "claude/claude-haiku-5-5", kind: "prose" });
  assert.equal(result.exact, false);
  assert.equal(result.tokens, 10);
  assert.equal(result.spec.id, "claude-haiku-5-5");
  assert.equal(result.spec.compactAt, 90_000);
  assert.equal(result.window, 90_000);
  assert.doesNotThrow(() => W.tokenEstimateRpc.output.parse(result));
});

test("an unknown model still estimates and returns a null spec", async () => {
  const { call } = wire();
  const result = await call("faro.tokens.estimate", { text: "A sentence for a model the pack does not know.", model: "totally-unknown", kind: "prose" });
  assert.equal(result.spec, null);
  assert.equal(result.window, 0);
  assert.ok(result.tokens > 0);
  assert.equal(result.exact, false);
  assert.doesNotThrow(() => W.tokenEstimateRpc.output.parse(result));

  const noModel = await call("faro.tokens.estimate", { text: "No model named at all." });
  assert.equal(noModel.spec, null);
  assert.equal(noModel.window, 0);
  assert.ok(noModel.tokens > 0);
});

test("the estimate RPC passes the kind through, including JSON", async () => {
  const { call } = wire();
  const json = '{"name":"Ada","age":36,"tags":["math","code"]}';
  const result = await call("faro.tokens.estimate", { text: json, kind: "json" });
  assert.deepEqual(result, {
    tokens: T.estimateTokens(json, "json").tokens,
    exact: false,
    spec: null,
    window: 0,
  });
  const code = await call("faro.tokens.estimate", { text: "const answer = 42;\n", kind: "code", model: "gpt-6.2-sol" });
  assert.equal(code.spec.id, "gpt-6.2-sol");
  assert.equal(code.window, 320_000);
  assert.equal(code.exact, false);
});

test("the estimate RPC validates its Zod input and output", async () => {
  assert.throws(() => W.tokenEstimateRpc.input.parse({}), "text is required");
  assert.throws(() => W.tokenEstimateRpc.input.parse({ text: 5 }), "text must be a string");
  assert.throws(() => W.tokenEstimateRpc.input.parse({ text: "x", kind: "yaml" }), "kind is a closed enum");
  assert.throws(() => W.tokenEstimateRpc.input.parse({ text: "x", model: 7 }), "model must be a string");
  assert.throws(() => W.tokenEstimateRpc.input.parse({ text: "a".repeat(4_000_001) }), "text has a cap");
  assert.doesNotThrow(() => W.tokenEstimateRpc.input.parse({ text: "x", model: "claude-opus-5-5", kind: "prose" }));
  assert.throws(() => W.tokenEstimateRpc.output.parse({ tokens: 1, exact: true, spec: null, window: 0 }), "exact is always false");
  assert.throws(() => W.tokenEstimateRpc.output.parse({ tokens: -1, exact: false, spec: null, window: 0 }), "tokens are non-negative");
});

test("the token RPCs make no network call", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("offline");
  };
  try {
    const { call } = wire();
    const pack = await call("faro.tokens.pack", {});
    assert.equal(pack.modelsCount, S.DEFAULT_TOKEN_PACK.specs.length);
    const estimate = await call("faro.tokens.estimate", { text: "Offline.", model: "claude-haiku-5-5" });
    assert.ok(estimate.tokens > 0);
    assert.equal(estimate.window, 90_000);
  } finally {
    globalThis.fetch = original;
  }
});
