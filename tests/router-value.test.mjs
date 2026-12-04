// 1.25: quality-per-dollar routing. Prices, the value score part, the 5-hour session pace, the
// small-task effort cap, the three-rung cascade, and the track's cost estimate and flush.
// Run: node --no-warnings --import ./tests/register.mjs --test tests/router-value.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const Prices = await load("/shared/prices.ts");
const R = await load("/shared/router.ts");
const Sim = await load("/shared/route-sim.ts");
const S = await load("/server/track.ts");

const NOW = Date.parse("2026-12-04T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const snapshot = [
  {
    provider: "claude", label: "Claude", status: "ready", enabled: true,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: think("low", "medium", "high", "xhigh", "max"), defaultThinkingOptionId: "high" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("low", "medium", "high") },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] },
    ],
  },
  {
    provider: "codex", label: "Codex", status: "ready", enabled: true,
    models: [
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", thinkingOptions: think("minimal", "low", "medium", "high", "xhigh") },
      { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: think("minimal", "low", "medium", "high", "xhigh") },
      { id: "gpt-6.1-mini", label: "GPT-6.1 mini", thinkingOptions: think("minimal", "low", "medium") },
    ],
  },
];
const opencodeOnly = [
  {
    provider: "opencode", label: "OpenCode", status: "ready", enabled: true,
    models: [
      { id: "opencode-go/hy4-flash", label: "Hy4 Flash", thinkingOptions: think("low", "medium", "high") },
      { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", thinkingOptions: think("low", "medium", "high", "max") },
      { id: "opencode-go/qwen3.7-plus", label: "Qwen3.7 Plus", thinkingOptions: think("low", "medium", "high") },
      { id: "opencode-go/glm-5.4", label: "GLM 5.4", thinkingOptions: think("low", "medium", "high") },
      { id: "opencode-go/deepseek-v4-pro", label: "DeepSeek V4 Pro", thinkingOptions: think("low", "medium", "high", "max") },
      { id: "opencode/claude-opus-5-5", label: "Claude Opus 5.5", thinkingOptions: think("low", "medium", "high", "max") },
    ],
  },
];
const providers = R.providersFromSnapshot(snapshot);
const ocProviders = R.providersFromSnapshot(opencodeOnly);
const prefs = (over = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, ...over });

/** Claude's 5-hour session at `remainingPct`, resetting in `resetInH` hours; Codex healthy. */
const usage = (remainingPct, resetInH) =>
  R.quotasFromUsage([
    { providerId: "claude", displayName: "Claude", status: "available", windows: [
      { id: "session", label: "5 h", remainingPct, resetsAt: at(resetInH), durationSeconds: 5 * 3600 },
      { id: "weekly", label: "Semana", remainingPct: 70, resetsAt: at(24 * 4), durationSeconds: 7 * 86400 },
    ] },
    { providerId: "codex", displayName: "Codex", status: "available", windows: [
      { id: "session", label: "5 h", remainingPct: 80, resetsAt: at(2), durationSeconds: 5 * 3600 },
      { id: "weekly", label: "Semana", remainingPct: 90, resetsAt: at(24 * 5), durationSeconds: 7 * 86400 },
    ] },
  ]);

const partOf = (pick, key, label) => pick.scoreParts.find((p) => p.key === key && (!label || p.label === label));
const byKey = (res, key) => res.ranked.find((p) => p.lane.key === key);

// ── Prices ─────────────────────────────────────────────────────────────────────────────────────

test("blendedCostPerM: free is 0, priced is (in + 3·out)/4, plans and unknown paid are null", () => {
  assert.equal(Prices.blendedCostPerM("opencode", "opencode/deepseek-v4.1-flash-free"), 0);
  assert.ok(close(Prices.blendedCostPerM("opencode", "opencode-go/deepseek-v4.1-flash"), (0.15 + 3 * 0.6) / 4));
  assert.ok(close(Prices.blendedCostPerM("opencode", "opencode/claude-opus-5-5"), (4 + 3 * 20) / 4));
  assert.ok(close(Prices.blendedCostPerM("opencode", "OPENCODE-GO/HY4-FLASH"), (0.07 + 3 * 0.281) / 4), "case-insensitive like costClass");
  assert.equal(Prices.blendedCostPerM("claude", "claude-opus-5-5"), null);
  assert.equal(Prices.blendedCostPerM("codex", null), null);
  assert.equal(Prices.blendedCostPerM("opencode", "opencode-go/mystery-9"), null);
  assert.equal(Prices.blendedCostPerM("opencode", null), null);
  // Every priced model: blended lies between its input and output price.
  for (const [model, [inp, out]] of Object.entries(Prices.OPENCODE_PRICES)) {
    const b = Prices.blendedCostPerM("opencode", model);
    assert.ok(b >= Math.min(inp, out) - 1e-12 && b <= Math.max(inp, out) + 1e-12, model);
  }
});

test("estimateTurnCostUsd: blended × tokens / 1M, null for bad counts or unknown prices", () => {
  assert.ok(close(Prices.estimateTurnCostUsd("opencode", "opencode-go/deepseek-v4.1-flash", 1_000_000), 0.4875));
  assert.ok(close(Prices.estimateTurnCostUsd("opencode", "opencode-go/deepseek-v4.1-flash", 2000), 0.4875 * 0.002));
  assert.equal(Prices.estimateTurnCostUsd("opencode", "opencode-go/deepseek-v4.1-flash", 0), 0);
  assert.equal(Prices.estimateTurnCostUsd("opencode", "opencode/glm-5.3-flash-free", 5_000_000), 0);
  for (const bad of [NaN, -1, Infinity, -Infinity]) assert.equal(Prices.estimateTurnCostUsd("opencode", "opencode-go/deepseek-v4.1-flash", bad), null, String(bad));
  assert.equal(Prices.estimateTurnCostUsd("claude", "claude-opus-5-5", 1000), null);
  assert.equal(Prices.estimateTurnCostUsd("opencode", "opencode-go/unknown", 1000), null);
});

test("valueEfficiencyBonus: bounded, 0 on plans, ranks cheap lanes by value, leans 'any' to mid-price models", () => {
  const tiers = ["fast", "std", "max", "ultra"];
  const spends = ["free", "cheap", "any"];
  const models = [...Object.keys(Prices.OPENCODE_PRICES), "opencode/big-pickle", "opencode-go/deepseek-v4.1-flash-free", "opencode-go/unknown-x", null];
  for (const model of models)
    for (const tier of tiers)
      for (const kind of R.TASK_KINDS)
        for (const spend of spends) {
          const b = Prices.valueEfficiencyBonus("opencode", model, tier, kind, spend);
          assert.ok(Number.isFinite(b) && b >= -0.5 && b <= 0.45, `${model} ${tier} ${kind} ${spend}: ${b}`);
          // Never enough to beat a tier-fit step (+2.5 vs +1) or a vendor step (+1).
          assert.ok(Math.abs(b) < 1);
          assert.equal(Prices.valueEfficiencyBonus("claude", model, tier, kind, spend), 0, "subscription plans: 0");
          assert.equal(Prices.valueEfficiencyBonus("codex", model, tier, kind, spend), 0);
        }
  // Under "any": a mid-price value model (blended <= 2) gets +0.25..+0.35 on build/explore/quick; an expensive one -0.45.
  for (const kind of ["build", "explore", "quick"]) {
    const mid = Prices.valueEfficiencyBonus("opencode", "opencode-go/qwen3.7-plus", "std", kind, "any");
    assert.ok(mid >= 0.25 && mid <= 0.35, `mid ${mid}`);
    assert.equal(Prices.valueEfficiencyBonus("opencode", "opencode/claude-opus-5-5", "max", kind, "any"), -0.45);
    assert.equal(Prices.valueEfficiencyBonus("opencode", "opencode/gemini-4-neon", "max", kind, "any"), -0.45);
  }
  // Cheap lanes: cheaper is better value at the same tier.
  const hy = Prices.valueEfficiencyBonus("opencode", "opencode-go/hy4-flash", "fast", "build", "cheap");
  const ds = Prices.valueEfficiencyBonus("opencode", "opencode-go/deepseek-v4.1-flash", "fast", "build", "cheap");
  assert.ok(hy > ds && ds > 0, `${hy} > ${ds} > 0`);
});

// ── Route: the value part ─────────────────────────────────────────────────────────────────────

test("route: the value part is a tie-breaker, skipped on pins, and scores still sum to their parts", () => {
  const quotas = usage(60, 3);
  const spendPrefs = [prefs(), prefs({ spend: "any", opencode: "all" }), prefs({ spend: "free" }), prefs({ strategy: "saver", spend: "any", opencode: "all" })];
  for (const p of spendPrefs)
    for (const kind of R.TASK_KINDS)
      for (const prov of [providers, ocProviders, [...providers, ...ocProviders]])
        for (const sizeBucket of [undefined, "small", "medium", "large"]) {
          const res = R.route(prov, quotas, p, { kind, now: NOW, sizeBucket });
          for (const pick of res.ranked) {
            assert.equal(Sim.sumScoreParts(pick.scoreParts), pick.score, `${pick.lane.key} ${kind}`);
            const v = partOf(pick, "value");
            if (v) assert.ok(v.points >= -0.5 && v.points <= 0.45);
            if (Prices.costClass(pick.lane.provider, pick.lane.model) === "plan") assert.equal(v, undefined);
          }
          for (let i = 1; i < res.ranked.length; i++) assert.ok(res.ranked[i - 1].score >= res.ranked[i].score);
        }
  // Under "any" on a build, the expensive Zen Opus lane carries the -0.45 and the mid-price Qwen the bonus.
  const res = R.route(ocProviders, [], prefs({ spend: "any", opencode: "all" }), { kind: "build", now: NOW });
  assert.equal(partOf(byKey(res, "opencode/opencode/claude-opus-5-5"), "value").points, -0.45);
  assert.ok(partOf(byKey(res, "opencode/opencode-go/qwen3.7-plus"), "value").points >= 0.25);
  // A pinned lane gets no value part.
  const pinned = R.route(ocProviders, [], prefs({ spend: "any", opencode: "all", overrides: { build: "opencode/opencode/claude-opus-5-5" } }), { kind: "build", now: NOW });
  const pin = byKey(pinned, "opencode/opencode/claude-opus-5-5");
  assert.equal(partOf(pin, "value"), undefined);
  assert.equal(pinned.picks[0].lane.key, "opencode/opencode/claude-opus-5-5", "the pin still wins");
  // Subscription lanes never carry a value part.
  for (const kind of R.TASK_KINDS)
    for (const pick of R.route(providers, usage(60, 3), prefs({ spend: "any" }), { kind, now: NOW }).ranked) assert.equal(partOf(pick, "value"), undefined);
});

// ── Route: the 5-hour session pace ────────────────────────────────────────────────────────────

test("healthByProvider: sessionPace from the short window; the router.test fixture stays at pace 1", () => {
  const fixture = R.healthByProvider(usage(60, 3), NOW).get("claude");
  assert.ok(close(fixture.sessionPace, 1), `pace ${fixture.sessionPace}`);
  const burning = R.healthByProvider(usage(30, 4), NOW).get("claude");
  // 1h of 5h gone (0.2), 70% used: pace 3.5.
  assert.ok(close(burning.sessionPace, 3.5), `pace ${burning.sessionPace}`);
  // Weekly-only sources have no session pace.
  const weekly = R.healthByProvider(R.quotasFromUsage([{ providerId: "claude", status: "available", windows: [{ id: "weekly", label: "Week", remainingPct: 50, resetsAt: at(48), durationSeconds: 7 * 86400 }] }]), NOW).get("claude");
  assert.equal(weekly.sessionPace, null);
  // By name alone ("five_hour", no duration).
  const named = R.healthByProvider(R.quotasFromUsage([{ providerId: "codex", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 30, resetsAt: at(4) }] }]), NOW).get("codex");
  assert.ok(close(named.sessionPace, 3.5));
  // A provider with a problem has none.
  const broken = R.healthByProvider([{ sourceId: "claude", label: "C", status: "error", problem: "account rejects requests", plan: null, windows: [] }], NOW).get("claude");
  assert.equal(broken.sessionPace, null);
});

test("route: a fast-burning 5-hour session spills non-critical work, keeps plans/reviews/debug and pins", () => {
  // Same remaining (30%), different pace: reset in 4h (pace 3.5) vs reset in 0.5h (pace ~0.78).
  const hot = usage(30, 4);
  const calm = usage(30, 0.5);
  for (const kind of ["build", "ui", "explore", "quick"]) {
    const a = R.route(providers, hot, prefs(), { kind, now: NOW });
    const b = R.route(providers, calm, prefs(), { kind, now: NOW });
    for (const key of ["claude/claude-opus-5-5", "claude/claude-sonnet-5-5", "claude/claude-haiku-5-5"]) {
      const part = partOf(byKey(a, key), "pace", "High session burn pace");
      assert.equal(part.points, -1.2, `${kind} ${key}`);
      assert.equal(partOf(byKey(b, key), "pace", "High session burn pace"), undefined);
      assert.ok(close(byKey(b, key).score - byKey(a, key).score, 1.2, 1e-6), `${kind} ${key}`);
    }
    // Codex is healthy: untouched.
    assert.equal(partOf(byKey(a, "codex/gpt-6.1"), "pace", "High session burn pace"), undefined);
  }
  // Spillover: UI leads with Claude when calm, spills to Codex when the session burns.
  assert.equal(R.route(providers, calm, prefs(), { kind: "ui", now: NOW }).picks[0].lane.vendor, "anthropic");
  assert.equal(R.route(providers, hot, prefs(), { kind: "ui", now: NOW }).picks[0].lane.vendor, "openai");
  // Plans, reviews and hard bugs keep the session.
  for (const kind of ["plan", "review", "debug"])
    for (const pick of R.route(providers, hot, prefs(), { kind, now: NOW }).ranked) assert.equal(partOf(pick, "pace", "High session burn pace"), undefined, kind);
  // A pinned lane is not pushed away.
  const pinned = R.route(providers, hot, prefs({ overrides: { build: "claude/claude-sonnet-5-5" } }), { kind: "build", now: NOW });
  assert.equal(partOf(byKey(pinned, "claude/claude-sonnet-5-5"), "pace", "High session burn pace"), undefined);
  assert.equal(pinned.picks[0].lane.key, "claude/claude-sonnet-5-5");
  // Half or more left: no penalty even at a high pace (60% left, reset in 4.5h: pace 4).
  for (const pick of R.route(providers, usage(60, 4.5), prefs(), { kind: "build", now: NOW }).ranked) assert.equal(partOf(pick, "pace", "High session burn pace"), undefined);
  // A moderate pace scales: 40% left, reset in 3h (elapsed 0.4, used 0.6, pace 1.5) → -0.15.
  const mild = R.route(providers, usage(40, 3), prefs(), { kind: "build", now: NOW });
  assert.equal(partOf(byKey(mild, "claude/claude-sonnet-5-5"), "pace", "High session burn pace").points, -0.15);
});

test("Regression: a tight weekly window does not make a nearly full 5-hour session look like it is running dry", () => {
  /** Claude: weekly at `weekPct`, the 5-hour session at `sessionPct` resetting in `resetInH` hours. */
  const quotas = (weekPct, sessionPct, resetInH) =>
    R.quotasFromUsage([
      { providerId: "claude", displayName: "Claude", status: "available", windows: [
        { id: "session", label: "5 h", remainingPct: sessionPct, resetsAt: at(resetInH), durationSeconds: 5 * 3600 },
        { id: "weekly", label: "Semana", remainingPct: weekPct, resetsAt: at(24 * 4), durationSeconds: 7 * 86400 },
      ] },
    ]);
  // Weekly 20% (the tightest window), session 85% left with 8.5% of it gone: pace 0.15 / 0.085 ≈ 1.76.
  const early = quotas(20, 85, 5 * (1 - 0.085));
  const h = R.healthByProvider(early, NOW).get("claude");
  assert.ok(close(h.remaining, 0.2), "the tightest window is the weekly one");
  assert.ok(h.sessionPace > 1.4, `pace ${h.sessionPace}`);
  assert.ok(close(h.sessionRemaining, 0.85));
  for (const kind of ["build", "ui", "explore", "quick"])
    for (const pick of R.route(providers, early, prefs(), { kind, now: NOW }).ranked)
      assert.equal(partOf(pick, "pace", "High session burn pace"), undefined, `${kind} ${pick.lane.key}`);
  // The same tight weekly, but the session itself at 35% with 40% of it gone (pace 1.625): the penalty applies.
  const dry = quotas(20, 35, 3);
  const hd = R.healthByProvider(dry, NOW).get("claude");
  assert.ok(hd.sessionPace > 1.4 && close(hd.sessionRemaining, 0.35));
  const res = R.route(providers, dry, prefs(), { kind: "build", now: NOW });
  for (const key of ["claude/claude-opus-5-5", "claude/claude-sonnet-5-5", "claude/claude-haiku-5-5"]) {
    const part = partOf(byKey(res, key), "pace", "High session burn pace");
    assert.ok(part, key);
    assert.equal(part.points, Math.round(-Math.min(1.2, (hd.sessionPace - 1.4) * 1.5) * 100) / 100);
    assert.equal(Sim.sumScoreParts(byKey(res, key).scoreParts), byKey(res, key).score);
  }
  // No short window at all: no session remaining, no session pace.
  const weeklyOnly = R.healthByProvider(R.quotasFromUsage([{ providerId: "claude", status: "available", windows: [{ id: "weekly", label: "Week", remainingPct: 20, resetsAt: at(48), durationSeconds: 7 * 86400 }] }]), NOW).get("claude");
  assert.equal(weeklyOnly.sessionRemaining, null);
  // A short window right after its reset has no pace yet; its remaining is still reported.
  const fresh = R.healthByProvider(quotas(20, 99, 5 * 0.99), NOW).get("claude");
  assert.equal(fresh.sessionPace, null);
  assert.ok(close(fresh.sessionRemaining, 0.99));
});

// ── Route: the small-task effort cap ───────────────────────────────────────────────────────────

test("route: a small task runs at medium at most, unless it escalated, asks for quality, is critical or a workhorse pins effort", () => {
  const quotas = usage(60, 3);
  const effort = (req, p = prefs()) => byKey(R.route(providers, quotas, p, { now: NOW, ...req }), "claude/claude-opus-5-5").thinking;
  assert.equal(effort({ kind: "ui" }), "high");
  assert.equal(effort({ kind: "ui", sizeBucket: "small" }), "medium");
  assert.equal(effort({ kind: "ui", sizeBucket: "medium" }), "high");
  assert.equal(effort({ kind: "ui", sizeBucket: "large" }), "high");
  assert.equal(effort({ kind: "ui", sizeBucket: "small", escalate: true }), "high");
  assert.equal(effort({ kind: "ui", sizeBucket: "small" }, prefs({ strategy: "quality" })), "high");
  for (const kind of ["plan", "review", "debug"]) assert.equal(effort({ kind, sizeBucket: "small" }), effort({ kind }), kind);
  // A workhorse effort is the user's word.
  const horse = prefs({ workhorses: ["claude/claude-opus-*@max"] });
  assert.equal(effort({ kind: "build", sizeBucket: "small" }, horse), "max");
  // Light efforts stay light.
  assert.equal(effort({ kind: "explore", sizeBucket: "small" }), "low");
  // Every lane under a small non-critical task is at medium or below.
  const rank = { none: 0, minimal: 1, low: 2, medium: 3, default: 3, high: 4, xhigh: 5, max: 6 };
  for (const kind of ["build", "ui", "explore", "quick"])
    for (const p of R.route(providers, quotas, prefs({ strategy: "saver" }), { kind, now: NOW, sizeBucket: "small" }).ranked)
      if (p.thinking) assert.ok(rank[p.thinking] <= 3, `${kind} ${p.lane.key} ${p.thinking}`);
});

// ── Cascade ───────────────────────────────────────────────────────────────────────────────────

test("cascadeLadder: fast, balanced and a cross-vendor frontier; savings when both ends are priced", () => {
  const p = prefs({ spend: "any", opencode: "all" });
  const ladder = R.cascadeLadder(ocProviders, [], p, "build", { now: NOW });
  assert.equal(ladder.fast.lane.tier, "fast");
  assert.ok(["fast", "std"].includes(ladder.balanced.lane.tier));
  assert.equal(ladder.frontier.lane.tier, "max");
  assert.notEqual(ladder.frontier.lane.vendor, ladder.balanced.lane.vendor, "frontier escalates to another vendor");
  const fc = Prices.blendedCostPerM(ladder.fast.lane.provider, ladder.fast.lane.model);
  const tc = Prices.blendedCostPerM(ladder.frontier.lane.provider, ladder.frontier.lane.model);
  assert.equal(ladder.estimatedSavingsPct, Math.round(((tc - fc) / tc) * 100));
  assert.ok(ladder.estimatedSavingsPct > 0 && ladder.estimatedSavingsPct <= 100);
  // Re-exported by the simulator.
  assert.equal(Sim.cascadeLadder, R.cascadeLadder);
  // Subscriptions only: no price, no savings estimate.
  const plans = R.cascadeLadder(providers, usage(60, 3), prefs(), "build", { now: NOW });
  assert.ok(plans.fast && plans.balanced && plans.frontier);
  assert.equal(plans.fast.lane.tier, "fast");
  assert.equal(plans.estimatedSavingsPct, null);
  for (const rung of [plans.fast, plans.balanced, plans.frontier]) assert.equal(Sim.sumScoreParts(rung.scoreParts), rung.score);
  // Nothing to route: three nulls.
  assert.deepEqual(R.cascadeLadder([], [], prefs(), "plan"), { fast: null, balanced: null, frontier: null, estimatedSavingsPct: null });
});

test("routeSimulate: candidates carry their blended price", () => {
  const sim = Sim.routeSimulate([...providers, ...ocProviders], usage(60, 3), prefs({ spend: "any", opencode: "all" }), "build", { now: NOW });
  for (const c of sim.ranked) {
    const [provider, ...rest] = c.laneKey.split("/");
    assert.equal(c.blendedUsdPerM, Prices.blendedCostPerM(provider, rest.join("/")));
    assert.equal(Sim.sumScoreParts(c.parts), c.score);
  }
  assert.ok(sim.ranked.some((c) => c.blendedUsdPerM === null) && sim.ranked.some((c) => typeof c.blendedUsdPerM === "number"));
});

// ── Track: cost estimate and flush ─────────────────────────────────────────────────────────────

const dirs = [];
after(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

test("Track.record: estimates costUsd from tokens on priced lanes, keeps a given cost, skips plans and bad counts", () => {
  const t = new S.Track();
  const iso = new Date(NOW).toISOString();
  const est = t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: 1_000_000 }, null, iso);
  assert.ok(close(est.costUsd, 0.4875));
  assert.equal(est.tokens, 1_000_000);
  assert.equal(t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: 1000, costUsd: 0.5 }, null, iso).costUsd, 0.5);
  assert.equal(t.record("opencode/opencode/glm-5.3-flash-free", "build", "verified", { tokens: 1000 }, null, iso).costUsd, 0);
  assert.equal("costUsd" in t.record("claude/claude-opus-5-5", "build", "verified", { tokens: 1000 }, null, iso), false);
  assert.equal("costUsd" in t.record("opencode/opencode-go/unknown", "build", "verified", { tokens: 1000 }, null, iso), false);
  assert.equal("costUsd" in t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: NaN }, null, iso), false);
  assert.equal("costUsd" in t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: -5 }, null, iso), false);
  // A broken given cost is dropped, not replaced by an estimate.
  assert.equal("costUsd" in t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: 1000, costUsd: NaN }, null, iso), false);
  assert.equal("costUsd" in t.record("opencode", "build", "verified", { tokens: 1000 }, null, iso), false);
  t.reset();
});

test("Track.turn: estimates costUsd from the agent's provider and model", async () => {
  const t = new S.Track();
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { model: "opencode-go/hy4-flash" } }) }) } };
  const dir = await mkdtemp(join(tmpdir(), "faro-track-turn-"));
  dirs.push(dir);
  const entries = [
    { item: { type: "user_message", text: "add a CSV export" } },
    { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: join(dir, "src", "a.ts") } } },
    { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0, output: "12 passing" } } },
    { item: { type: "assistant_message", text: "Done. npm test: 12 passing." } },
  ];
  const out = await t.turn(paseo, { id: "a1", provider: "opencode", cwd: dir }, entries, new Date(NOW).toISOString(), { tokens: 2_000_000 });
  assert.equal(out.lane, "opencode/opencode-go/hy4-flash");
  assert.ok(close(out.costUsd, 2 * Prices.blendedCostPerM("opencode", "opencode-go/hy4-flash")));
  // A subscription lane: no estimate.
  const claude = { agents: { ref: () => ({ refresh: async () => ({ agent: { model: "claude-sonnet-5-5" } }) }) } };
  const plan = await t.turn(claude, { id: "a2", provider: "claude", cwd: dir }, entries, new Date(NOW).toISOString(), { tokens: 2_000_000 });
  assert.equal("costUsd" in plan, false);
  assert.equal(plan.tokens, 2_000_000);
  t.reset();
});

test("Track.flush: writes a pending save at once; a no-op with nothing pending", async () => {
  const dir = await mkdtemp(join(tmpdir(), "faro-track-flush-"));
  dirs.push(dir);
  const file = join(dir, "track.json");
  const t = new S.Track();
  await t.enable(file);
  await t.flush();
  await assert.rejects(readFile(file, "utf8"), "nothing pending: nothing written");
  t.record("opencode/opencode-go/deepseek-v4.1-flash", "build", "verified", { tokens: 4000 }, "ag", new Date().toISOString());
  await t.flush();
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.v, 1);
  assert.equal(saved.outcomes.length, 1);
  assert.ok(close(saved.outcomes[0].costUsd, 0.4875 * 0.004));
  // The timer is gone: a second flush writes nothing new and does not throw.
  await t.flush();
  const again = new S.Track();
  await again.enable(file);
  assert.equal(again.count(), 1);
  t.reset();
  again.reset();
});
