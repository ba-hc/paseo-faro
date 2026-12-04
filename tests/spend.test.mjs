// 1.23: Faro keeps OpenCode to free and cheap models, and falls back to a free twin when a gateway runs out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { forAll, g } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const { costClass, spendAllows, freeTwins } = await load("/shared/prices.ts");
const { route, usableLanes, gatewayOf } = await load("/shared/router.ts");
const { fallbackAsk } = await load("/server/limits.ts");

const GO = ["deepseek-v4.1-flash", "gemini-4-argon", "kimi-k3.1-pro", "qwen4-max", "glm-5.4", "hy4-flash", "mimo-v2.6-flash", "claude-haiku-5-5", "minimax-m3.1-flash-free", "beam-contributor", "brand-new-model"];
const ZEN = ["deepseek-v4.1-flash-free", "gemini-4-hydrogen", "claude-opus-5-5", "big-pickle", "nemotron-3.5-lightning-free"];
const providers = [
  { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [...GO.map((m) => `opencode-go/${m}`), ...ZEN.map((m) => `opencode/${m}`)].map((id) => ({ id, label: id, thinking: ["medium", "max"] })) },
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["medium", "high"] }] },
];
const prefs = (extra = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, opencode: "deepseek-go", spend: "cheap", ...extra });

test("cost classes follow models.dev prices; an unknown model is never cheap", () => {
  assert.equal(costClass("opencode", "opencode-go/deepseek-v4.1-flash"), "cheap");
  assert.equal(costClass("opencode", "opencode-go/hy4-flash"), "cheap");
  assert.equal(costClass("opencode", "opencode-go/gemini-4-argon"), "paid");
  assert.equal(costClass("opencode", "opencode-go/kimi-k3.1-pro"), "paid");
  assert.equal(costClass("opencode", "opencode/gemini-4-hydrogen"), "paid");
  assert.equal(costClass("opencode", "opencode-go/brand-new-model"), "paid");
  assert.equal(costClass("opencode", "opencode/deepseek-v4.1-flash-free"), "free");
  assert.equal(costClass("opencode", "opencode-go/minimax-m3.1-flash-free"), "free");
  assert.equal(costClass("opencode", "opencode-go/beam-contributor"), "free");
  assert.equal(costClass("opencode", "opencode/big-pickle"), "free");
  assert.equal(costClass("claude", "claude-opus-5-5"), "plan");
  assert.equal(spendAllows("paid", "cheap"), false);
  assert.equal(spendAllows("cheap", "free"), false);
  assert.equal(spendAllows("plan", "free"), true);
  assert.deepEqual(freeTwins("opencode-go/deepseek-v4.1-flash"), ["opencode-go/deepseek-v4.1-flash-free", "opencode/deepseek-v4.1-flash-free"]);
  assert.equal(gatewayOf("opencode", "opencode-go/hy4-flash"), "opencode-go");
  assert.equal(gatewayOf("claude-orq", "claude-sonnet-5-5"), "claude");
});

test("the expensive Go models never reach the router; free Zen models do, whatever the Go scope", () => {
  const keys = usableLanes(providers, prefs()).map((l) => l.model ?? l.key);
  for (const gone of ["gemini-4-argon", "kimi-k3.1-pro", "qwen4-max", "glm-5.4", "brand-new-model", "gemini-4-hydrogen", "claude-opus-5-5"]) assert.ok(!keys.some((k) => k.endsWith(`/${gone}`)), gone);
  for (const kept of ["opencode-go/deepseek-v4.1-flash", "opencode/deepseek-v4.1-flash-free", "opencode/big-pickle", "opencode-go/beam-contributor"]) assert.ok(keys.includes(kept), kept);
  const free = usableLanes(providers, prefs({ spend: "free" })).filter((l) => l.provider === "opencode");
  assert.ok(free.length > 0 && free.every((l) => costClass(l.provider, l.model) === "free"));
});

test("a pin or the lead's ask can't reach a lane above the spend rule", () => {
  const r = route(providers, [], prefs({ overrides: { build: "opencode/opencode-go/gemini-4-argon" } }), { kind: "build", prefer: "argon" });
  assert.ok(r.picks.length > 0);
  assert.ok(r.ranked.every((p) => costClass(p.lane.provider, p.lane.model) !== "paid"));
});

test("a used-up gateway falls back to the free twin of the same model", () => {
  const ask = fallbackAsk("opencode", "opencode-go/deepseek-v4.1-flash", "deepseek");
  assert.deepEqual(ask, { twinOf: "opencode-go/deepseek-v4.1-flash" });
  assert.deepEqual(fallbackAsk("claude", "claude-sonnet-5-5", "anthropic"), { avoidVendors: ["anthropic"] });
  const r = route(providers, [], prefs(), { kind: "build", exhausted: ["opencode-go"], ...ask });
  assert.equal(r.picks[0].lane.model, "opencode/deepseek-v4.1-flash-free");
  const go = r.ranked.find((p) => p.lane.model === "opencode-go/deepseek-v4.1-flash");
  assert.ok(go.score < r.picks[0].score - 10, "the exhausted paid lane sinks");
});

test("property: under any spend rule, pins, asks and catalogs, no pick costs more than the rule allows", () => {
  const order = { free: 0, cheap: 1, any: 2 };
  const rank = { free: 0, plan: 0, cheap: 1, paid: 2 };
  forAll(
    "spend holds",
    g.tuple(g.oneOf("free", "cheap", "any"), g.oneOf("build", "plan", "review", "debug", "quick", "ui", "explore"), g.oneOf(...GO, ...ZEN), g.bool(), g.array(g.oneOf(...GO), 6)),
    ([spend, kind, pinModel, ask, extra]) => {
      const zen = ZEN.includes(pinModel);
      const pin = `opencode/${zen ? "opencode" : "opencode-go"}/${pinModel}`;
      const p = [{ ...providers[0], models: [...providers[0].models, ...extra.map((m) => ({ id: `opencode-go/${m}`, label: m, thinking: [] }))] }, providers[1]];
      const r = route(p, [], prefs({ spend, overrides: { [kind]: pin } }), { kind, ...(ask ? { prefer: pinModel } : {}) });
      return r.ranked.every((x) => rank[costClass(x.lane.provider, x.lane.model)] <= order[spend] || spend === "any");
    },
    { runs: 400, seed: 124 },
  );
});
