// 1.26.1: the router fixes behind the "Neon + Opus" preset. The workhorse lean no longer hijacks a
// quality or escalated pick (the cascade's frontier rung), routeOverrides take workhorse-style
// `<glob>@effort` pins, and an ultra lane with its own included window (weekly_model_fable) is no
// longer billed as extra credits on plans, reviews and hard bugs.
// Run: node --no-warnings --import ./tests/register.mjs --test tests/router-neon.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const R = await load("/shared/router.ts");
const C = await load("/shared/contracts.ts");
const O = await load("/shared/onboarding.ts");
const P = await load("/shared/route-presets.ts");
const H = await load("/shared/harvest.ts");

const NOW = Date.parse("2026-12-04T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));
const EFFORTS = think("low", "medium", "high", "xhigh", "max");

const claude = {
  provider: "claude", label: "Claude", status: "ready", enabled: true,
  models: [
    { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: EFFORTS, defaultThinkingOptionId: "high" },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: EFFORTS },
    { id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] },
    { id: "claude-fable-5-2", label: "Fable 5.2", thinkingOptions: EFFORTS },
  ],
};
const codex = {
  provider: "codex", label: "Codex", status: "ready", enabled: true,
  models: [
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", thinkingOptions: think("low", "medium", "high", "xhigh") },
    { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: think("low", "medium", "high", "xhigh") },
  ],
};
const antigravity = (status = "ready") => ({
  provider: "antigravity", label: "Antigravity", status, enabled: true,
  models: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", thinkingOptions: think("low", "high") },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", thinkingOptions: think("low", "high") },
  ],
});
const opencode = {
  provider: "opencode", label: "OpenCode", status: "ready", enabled: true,
  models: [
    { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", thinkingOptions: think("high", "max") },
    { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash Free", thinkingOptions: think("high", "max") },
  ],
};
const fleet = (agy = "ready") => R.providersFromSnapshot([claude, codex, antigravity(agy), opencode]);
const prefs = (over = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [...C.DEFAULT_WORKHORSES], opencode: "go", spend: "cheap", ...over });

/** Claude with a 5-hour session, a weekly window, and optionally Fable's own weekly window. */
const usage = (fablePct) =>
  R.quotasFromUsage([
    { providerId: "claude", displayName: "Claude", status: "available", windows: [
      { id: "session", label: "5 h", remainingPct: 70, resetsAt: at(3), durationSeconds: 5 * 3600 },
      { id: "weekly", label: "Week", remainingPct: 80, resetsAt: at(24 * 4), durationSeconds: 7 * 86400 },
      ...(fablePct == null ? [] : [{ id: "weekly_model_fable", label: "Fable weekly", remainingPct: fablePct, resetsAt: at(24 * 4), durationSeconds: 7 * 86400 }]),
    ] },
    { providerId: "codex", displayName: "Codex", status: "available", windows: [
      { id: "session", label: "5 h", remainingPct: 80, resetsAt: at(2), durationSeconds: 5 * 3600 },
    ] },
  ]);

const partOf = (pick, key) => pick.scoreParts.find((p) => p.key === key);
const pickOf = (res, key) => res.ranked.find((p) => p.lane.key === key);
const isFlash = (pick) => /flash/i.test(`${pick.lane.model ?? ""} ${pick.lane.modelLabel ?? ""}`);

// ── Workhorses vs frontier ────────────────────────────────────────────────────────────────────

test("cascadeLadder: the frontier rung is a max/ultra lane, never DeepSeek Flash, with default or custom workhorses", () => {
  const horseSets = [C.DEFAULT_WORKHORSES, ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"], O.NEON_WORKHORSES];
  for (const workhorses of horseSets) {
    for (const quotas of [[], usage(null), usage(100)]) {
      const ladder = R.cascadeLadder(fleet(), quotas, prefs({ workhorses: [...workhorses] }), "build", { now: NOW });
      assert.ok(ladder.frontier, "a frontier rung");
      assert.ok(["max", "ultra"].includes(ladder.frontier.lane.tier), `${ladder.frontier.lane.key} for ${workhorses.join(",")}`);
      assert.ok(!isFlash(ladder.frontier), `frontier landed on ${ladder.frontier.lane.key}`);
      assert.equal(partOf(ladder.frontier, "workhorse"), undefined, "no workhorse lean on an escalation");
    }
  }
});

test("the workhorse lean still carries ordinary builds, and steps aside for quality and escalations", () => {
  const p = prefs({ workhorses: ["opencode/opencode-go/deepseek-*-flash@max"] });
  const build = R.route(fleet(), [], p, { kind: "build", now: NOW });
  assert.equal(build.picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
  assert.equal(partOf(build.picks[0], "workhorse").points, 5);
  for (const res of [R.route(fleet(), [], { ...p, strategy: "quality" }, { kind: "build", now: NOW }), R.route(fleet(), [], p, { kind: "build", escalate: true, now: NOW })]) {
    assert.ok(res.ranked.every((r) => !partOf(r, "workhorse")), "no +5 / -2 under quality or escalation");
    assert.ok(!isFlash(res.picks[0]), res.picks[0].lane.key);
  }
});

// ── Glob + @effort overrides ──────────────────────────────────────────────────────────────────

test("overrideMatch: exact key, provider (never ultra), and a glob with an optional @effort", () => {
  const lanes = R.lanesOf(fleet());
  const lane = (k) => lanes.find((l) => l.key === k);
  const opus = lane("claude/claude-opus-5-5");
  const fable = lane("claude/claude-fable-5-2");
  const neon = lane("antigravity/gemini-4-neon");
  assert.deepEqual(R.overrideMatch(opus, "claude/claude-opus-5-5"), { effort: null });
  assert.deepEqual(R.overrideMatch(opus, "claude"), { effort: null });
  assert.equal(R.overrideMatch(fable, "claude"), null, "a provider pin never reaches an ultra lane");
  assert.deepEqual(R.overrideMatch(fable, "claude/claude-fable-5-2"), { effort: null }, "an exact key does");
  assert.deepEqual(R.overrideMatch(fable, "claude/claude-fable-*"), { effort: null }, "so does an explicit glob");
  assert.deepEqual(R.overrideMatch(opus, "claude/claude-opus-*@xhigh"), { effort: "xhigh" });
  assert.deepEqual(R.overrideMatch(opus, "claude@low"), { effort: "low" });
  assert.equal(R.overrideMatch(opus, "claude/claude-sonnet-*"), null);
  assert.deepEqual(R.overrideMatch(neon, "antigravity*/*neon*"), { effort: null });
  // An effort the lane doesn't offer pins the lane, not the effort.
  assert.deepEqual(R.overrideMatch(neon, "antigravity*/*neon*@xhigh"), { effort: null });
  for (const bad of [undefined, null, "", "   "]) assert.equal(R.overrideMatch(opus, bad), null);
});

test("routeOverrides: Neon on plan/ui, Opus at xhigh on debug, Fable on review", () => {
  const p = prefs({ overrides: { ...O.NEON_OVERRIDES }, workhorses: [...O.NEON_WORKHORSES] });
  for (const kind of ["plan", "ui"]) {
    const res = R.route(fleet(), usage(null), p, { kind, now: NOW });
    assert.equal(res.picks[0].lane.key, "antigravity/gemini-4-neon", kind);
    assert.equal(partOf(res.picks[0], "pin").points, 20);
  }
  const debug = R.route(fleet(), usage(null), p, { kind: "debug", now: NOW });
  assert.equal(debug.picks[0].lane.key, "claude/claude-opus-5-5");
  assert.equal(debug.picks[0].thinking, "xhigh");
  const review = R.route(fleet(), usage(null), p, { kind: "review", now: NOW });
  assert.equal(review.picks[0].lane.key, "claude/claude-fable-5-2", "a glob pin reaches the ultra lane");
  assert.equal(partOf(review.picks[0], "ultra"), undefined);
  // The pinned effort still yields to a critical job's ceiling.
  const capped = R.route(fleet(), usage(null), p, { kind: "debug", effortCeiling: "high", now: NOW });
  assert.equal(capped.picks[0].thinking, "high");
});

test("routeOverrides: with no agy CLI the Neon pin falls back to normal routing, no error", () => {
  const p = prefs({ overrides: { ...O.NEON_OVERRIDES } });
  for (const kind of ["plan", "ui"]) {
    const res = R.route(fleet("unavailable"), usage(null), p, { kind, now: NOW });
    assert.ok(res.picks[0], "still a pick");
    assert.notEqual(res.picks[0].lane.provider, "antigravity");
    assert.ok(res.ranked.every((r) => !partOf(r, "pin")), "nothing is pinned");
    assert.notEqual(res.picks[0].lane.tier, "ultra");
  }
});

// ── Included ultra windows ────────────────────────────────────────────────────────────────────

test("ultra: a dedicated weekly_model_fable window makes Fable included capacity on plan/review/debug or quality", () => {
  const p = prefs();
  for (const kind of ["plan", "review", "debug"]) {
    const res = R.route(fleet(), usage(100), p, { kind, now: NOW });
    const fable = pickOf(res, "claude/claude-fable-5-2");
    assert.equal(partOf(fable, "ultra"), undefined, `${kind}: no extra-credit penalty`);
    assert.ok(fable.score > -5, `${kind}: eligible`);
    assert.ok(fable.reasons.some((r) => /included/.test(r)));
  }
  const quality = R.route(fleet(), usage(100), { ...p, strategy: "quality" }, { kind: "build", now: NOW });
  assert.equal(partOf(pickOf(quality, "claude/claude-fable-5-2"), "ultra"), undefined, "quality build");
  const escalated = R.route(fleet(), usage(100), p, { kind: "build", escalate: true, now: NOW });
  assert.equal(partOf(pickOf(escalated, "claude/claude-fable-5-2"), "ultra"), undefined, "escalated build");
  // Ordinary builds keep it off: Fable is for hard work.
  const build = R.route(fleet(), usage(100), p, { kind: "build", now: NOW });
  assert.equal(partOf(pickOf(build, "claude/claude-fable-5-2"), "ultra").points, -10);
});

test("ultra: no window, a window under reserve or a provider issue keeps the -10 penalty", () => {
  for (const quotas of [[], usage(null), usage(5)]) {
    const res = R.route(fleet(), quotas, prefs(), { kind: "review", now: NOW });
    assert.equal(partOf(pickOf(res, "claude/claude-fable-5-2"), "ultra").points, -10);
    assert.notEqual(res.picks[0].lane.tier, "ultra");
  }
  const broken = R.quotasFromUsage([{ providerId: "claude", displayName: "Claude", status: "error", problem: "auth expired", windows: [] }]);
  const res = R.route(fleet(), broken, prefs(), { kind: "review", now: NOW });
  assert.equal(partOf(pickOf(res, "claude/claude-fable-5-2"), "ultra").points, -10);
});

test("harvest never takes an ultra lane, even with an included Fable window", () => {
  for (const kind of ["plan", "review", "build"]) {
    const res = R.route(fleet(), usage(100), prefs(), { kind, now: NOW });
    const pick = H.pickLane(res, "claude");
    assert.ok(pick, kind);
    assert.notEqual(pick.lane.tier, "ultra", kind);
  }
});

// ── The presets ───────────────────────────────────────────────────────────────────────────────

test("the neon onboarding preset writes its pins and workhorses as valid settings", () => {
  assert.deepEqual([...O.ROUTING_PRESETS], ["balanced", "neon", "saver", "free", "frontier"]);
  assert.equal(O.PRESET_COPY.neon.label, "Neon + Opus");
  const v = O.presetRoutingValues("neon");
  assert.deepEqual(
    [v.routeStrategy, v.routeReserve, v.routeOpencode, v.routeSpend, v.autoHandoff, v.notifyPace, v.crew, v.cascade],
    ["balanced", 10, "go", "cheap", "all", true, "orchestrator", "balanced"],
  );
  assert.deepEqual(v.routeOverrides, { plan: "antigravity*/*neon*", ui: "antigravity*/*neon*", review: "claude/claude-fable-*", debug: "claude/claude-opus-*@xhigh" });
  assert.deepEqual(v.routeWorkhorses, [
    "claude/claude-opus-*@medium",
    "claude/claude-sonnet-*@xhigh",
    "opencode/opencode-go/deepseek-*-flash@max",
    "opencode/opencode/deepseek-*-flash-free@max",
    "antigravity*/*hydrogen*",
  ]);
  const draft = O.applyPreset(O.defaultOnboardingDraft(C.faroSettings.schema.parse({}), {}), "neon");
  const patch = O.onboardingPatch(draft).settings;
  assert.deepEqual(patch.routeOverrides, v.routeOverrides);
  assert.deepEqual(patch.routeWorkhorses, v.routeWorkhorses);
  const parsed = C.faroSettings.schema.parse(patch);
  for (const [k, val] of Object.entries(patch)) assert.deepEqual(parsed[k], val, k);
  // Other presets leave the user's pins and workhorses alone.
  const balanced = O.onboardingPatch(O.applyPreset(draft, "balanced")).settings;
  assert.equal(balanced.routeOverrides, undefined);
  assert.equal(balanced.routeWorkhorses, undefined);
  // Saved Neon settings read back as Neon.
  assert.equal(O.presetFromValues({ routeStrategy: "balanced", routeSpend: "cheap", routeOverrides: patch.routeOverrides }), "neon");
  assert.equal(O.defaultOnboardingDraft(parsed, {}).preset, "neon");
});

test("the neon-opus route preset parses and routes like the onboarding one", () => {
  const preset = P.ROUTE_PRESETS.find((p) => p.id === "neon-opus");
  assert.ok(preset);
  assert.equal(preset.label, "Neon + Opus & Fable");
  const parsed = C.faroSettings.schema.parse(preset.patch);
  assert.deepEqual(parsed.routeOverrides, O.presetRoutingValues("neon").routeOverrides);
  assert.deepEqual(parsed.routeWorkhorses, O.presetRoutingValues("neon").routeWorkhorses);
  const p = P.prefsFromValues(parsed);
  const build = R.route(fleet(), usage(null), p, { kind: "build", now: NOW });
  assert.equal(partOf(build.picks[0], "workhorse")?.points, 5, build.picks[0].lane.key);
  const ladder = R.cascadeLadder(fleet(), usage(100), p, "build", { now: NOW });
  assert.ok(["max", "ultra"].includes(ladder.frontier.lane.tier));
  assert.ok(!isFlash(ladder.frontier));
});
