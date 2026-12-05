import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const R = await import(pathToFileURL(root + "/shared/router.ts").href);
const { isLimitError } = await import(pathToFileURL(root + "/server/limits.ts").href);

const NOW = Date.parse("2026-11-28T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));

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
  { provider: "opencode", label: "OpenCode", status: "unavailable", enabled: true, models: [] },
];
const usage = (claudeWeek = 70, codexWeek = 90, extra = {}) => [
  { providerId: "claude", displayName: "Claude", status: "available", windows: [
    { id: "session", label: "5 h", remainingPct: 60, resetsAt: at(3), durationSeconds: 5 * 3600 },
    { id: "weekly", label: "Semana", remainingPct: claudeWeek, resetsAt: at(24 * 4), durationSeconds: 7 * 86400, ...(extra.claudeWeek ?? {}) },
  ] },
  { providerId: "codex", displayName: "Codex", status: "available", windows: [
    { id: "session", label: "5 h", remainingPct: 80, resetsAt: at(2), durationSeconds: 5 * 3600 },
    { id: "weekly", label: "Semana", remainingPct: codexWeek, resetsAt: at(24 * 5), durationSeconds: 7 * 86400 },
  ] },
];
const providers = R.providersFromSnapshot(snapshot);
const prefs = (over = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, ...over });
const top = (quotas, req, p = prefs()) => R.route(providers, quotas, p, { now: NOW, ...req });

// 1. Classification
assert.equal(R.classify("Revisa el PR #12 antes de mergear"), "review");
assert.equal(R.classify("hay un bug en el login, crash al entrar con Google"), "debug");
assert.equal(R.classify("Diseña la arquitectura del sistema de pagos"), "plan");
assert.equal(R.classify("cambia el color del botón primario"), "ui");
assert.equal(R.classify("explica cómo funciona el router de Faro"), "explore");
assert.equal(R.classify("renombra la variable foo"), "quick");
assert.equal(R.classify("hola"), "quick");
assert.equal(R.classify("Añade un endpoint que exporte los clientes a CSV con filtros por fecha, centro y estado, con paginación"), "build");
console.log("ok: classify");

// 2. Tiers and vendors
assert.equal(R.tierOf("claude-fable-5-2"), "ultra");
assert.equal(R.tierOf("claude-opus-5-5"), "max");
assert.equal(R.tierOf("claude-sonnet-5-5"), "std");
assert.equal(R.tierOf("claude-haiku-5-5"), "fast");
assert.equal(R.tierOf("gpt-6.1-sol"), "max");
assert.equal(R.tierOf("gpt-6.1-mini"), "fast");
// "mini" inside a name is not a small model: every Gemini lane and MiniMax read as fast before.
assert.equal(R.tierOf("gemini-4-carbon", "Gemini 4 Carbon"), "max");
assert.equal(R.tierOf("gemini-4-argon"), "max");
assert.equal(R.tierOf("gemini-4-neon"), "max");
assert.equal(R.tierOf("gemini-4-hydrogen", "Gemini 4 Hydrogen"), "std");
assert.equal(R.tierOf("gemini-3.8-flash", "Gemini 3.8 Flash"), "fast");
assert.equal(R.tierOf("gemini-3.5-flash-lite"), "fast");
assert.equal(R.tierOf("opencode-go/minimax-m3", "MiniMax M3"), "std");
assert.equal(R.tierOf("opencode-go/qwen3.8-max", "Qwen3.8 Max"), "max");
assert.equal(R.tierOf("opencode-go/qwen3.8-flash", "Qwen3.8 Flash"), "fast");
assert.equal(R.vendorOf("opencode", "anthropic/claude-sonnet-5-5"), "anthropic");
assert.equal(R.vendorOf("codex", null), "openai");
console.log("ok: tiers and vendors");

const q = R.quotasFromUsage(usage());

// 3. Policy per kind
let r = top(q, { kind: "plan" });
assert.equal(r.picks[0].lane.key, "claude/claude-opus-5-5", "plan → Opus");
assert.equal(r.picks[0].thinking, "high", "plans at high, not xhigh");
r = top(q, { kind: "build" });
assert.equal(r.picks[0].lane.key, "codex/gpt-6.1", "build → Codex std");
assert.equal(r.picks[0].thinking, "medium");
r = top(q, { kind: "explore" });
assert.equal(r.picks[0].lane.tier, "fast", "explore → cheap model");
assert.equal(r.picks[0].thinking === "low" || r.picks[0].thinking === null, true);
r = top(q, { kind: "ui" });
assert.equal(r.picks[0].lane.vendor, "anthropic", "ui → Claude");
console.log("ok: policy per kind");

// 4. Reviews go to the other vendor
r = top(q, { kind: "review", avoidVendors: ["openai"] });
assert.equal(r.picks[0].lane.vendor, "anthropic");
r = top(q, { kind: "review", avoidVendors: ["anthropic"] });
assert.equal(r.picks[0].lane.vendor, "openai");
console.log("ok: cross-vendor review");

// 5. Reserve: a nearly empty week moves planning off Claude
r = top(R.quotasFromUsage(usage(5)), { kind: "plan" });
assert.equal(r.picks[0].lane.vendor, "openai", "Claude under reserve → Codex");
assert.ok(r.ranked.find((p) => p.lane.vendor === "anthropic").reasons.some((x) => x.includes("nearly gone")));
// …with reserve off the penalty goes, though the burn pace still keeps Opus behind.
const opus = (res) => res.ranked.find((p) => p.lane.key === "claude/claude-opus-5-5");
const off = top(R.quotasFromUsage(usage(5)), { kind: "plan" }, prefs({ reservePct: 0 }));
assert.ok(!opus(off).reasons.some((x) => x.includes("nearly gone")));
assert.ok(opus(off).score - opus(r).score > 9, "reserve penalty (12) replaces the pace penalty (2)");
assert.ok(opus(off).reasons.some((x) => x.includes("weekly pace")));
console.log("ok: reserve");

// 6. Arena: distinct vendors first, then fill
r = top(q, { kind: "build", count: 3 });
assert.equal(r.picks.length, 3);
assert.notEqual(r.picks[0].lane.vendor, r.picks[1].lane.vendor, "first two picks differ in vendor");
console.log("ok: arena picks");

// 7. Pins and escalation
r = top(q, { kind: "build" }, prefs({ overrides: { build: "claude/claude-haiku-5-5" } }));
assert.equal(r.picks[0].lane.key, "claude/claude-haiku-5-5");
r = top(q, { kind: "build", escalate: true });
assert.equal(r.picks[0].lane.tier, "max", "third attempt steps up");
r = top(q, { kind: "build" }, prefs({ strategy: "saver" }));
assert.equal(r.picks[0].lane.tier, "fast");
// Saver lowers the effort of a build, never of a plan or a review: every worker follows the plan.
let keptEffort = 0;
for (const kind of ["plan", "review", "debug"]) {
  const saved = top(q, { kind }, prefs({ strategy: "saver" })).picks[0];
  if (!saved.lane.thinkingOptions.includes("high")) continue;
  assert.equal(saved.thinking, "high", `${kind} keeps its effort in saver`);
  keptEffort++;
}
assert.ok(keptEffort >= 2, "the fixture offers high effort on the lanes picked");
console.log("ok: pins, escalation, strategy");

// 8. Unavailable CLIs are named
assert.ok(r.blocked.some((b) => b.startsWith("OpenCode") && b.includes("CLI")));
const none = R.route(R.providersFromSnapshot(snapshot.map((p) => ({ ...p, status: "unavailable" }))), [], prefs(), { kind: "plan", now: NOW });
assert.equal(none.picks.length, 0);
assert.equal(none.blocked.length, 3);
console.log("ok: blocked providers");

// 9. Usage errors: expired session is a problem, no data is merely unknown
const errs = R.quotasFromUsage([
  { providerId: "claude", displayName: "Claude", status: "error", error: "OAuth token expired", windows: [] },
  { providerId: "codex", displayName: "Codex", status: "unavailable", error: null, windows: [] },
]);
assert.match(errs[0].problem, /expired/);
assert.equal(errs[1].problem, R.NO_QUOTA_DATA);
const health = R.healthByProvider(errs, NOW);
assert.match(health.get("claude").problem, /expired/);
assert.equal(health.has("codex"), false, "no data → no penalty");
r = top(errs, { kind: "plan" });
assert.equal(r.picks[0].lane.vendor, "openai", "expired Claude login → Codex plans");
console.log("ok: usage errors");

// 10. Pace and use-it-or-lose-it
// Week with 20 % left after 2 of 7 days: projected 280 % → premium steps down.
const hot = R.quotasFromUsage(usage(20, 90, { claudeWeek: { resetsAt: at(24 * 5) } }));
const h2 = R.healthByProvider(hot, NOW).get("claude");
assert.ok(h2.pace > 2.5 && h2.pace < 3, `pace ${h2.pace}`);
r = top(hot, { kind: "ui" });
assert.ok(r.ranked.find((p) => p.lane.key === "claude/claude-opus-5-5").reasons.some((x) => x.includes("weekly pace")));
// Week resets in 10 h with 70 % left: bonus
const cold = R.quotasFromUsage(usage(70, 90, { claudeWeek: { resetsAt: at(10) } }));
r = top(cold, { kind: "build" });
assert.ok(r.ranked.find((p) => p.lane.vendor === "anthropic").reasons.some((x) => x.includes("resets soon")));
console.log("ok: pace and use-it-or-lose-it");

// 11. Limit errors
assert.equal(isLimitError("Error: 429 Too Many Requests"), true);
assert.equal(isLimitError("You've hit your usage limit · resets 3pm"), true);
assert.equal(isLimitError("Claude AI usage limit reached|1764000000"), true);
assert.equal(isLimitError("Rate limit exceeded, try again in 32s"), true);
assert.equal(isLimitError("TypeError: cannot read properties of undefined"), false);
assert.equal(isLimitError("ENOENT: no such file"), false);
assert.equal(isLimitError(null), false);
assert.equal(isLimitError("QuotaExceededError: localStorage is full"), false, "the project's own quota error");
assert.equal(isLimitError("AssertionError: expected 200, got 429"), false, "a rate-limit test that fails");
assert.equal(isLimitError("Upload quota for the bucket is 5 GB"), false, "a lone weak word");
assert.equal(isLimitError("429: quota exhausted, try again in 2h"), true, "two weak signals");

console.log("ok: limit errors");

// 12. Real catalogues: newest of a family wins, Fable's own window, gateways and free models.
const real = R.providersFromSnapshot([
  { provider: "claude", label: "Claude", status: "ready", models: [
    { id: "claude-opus-4-8[1m]", label: "Opus 4.8 1M", thinkingOptions: think("high") },
    { id: "claude-opus-4-8", label: "Opus 4.8", thinkingOptions: think("high") },
    { id: "claude-opus-5", label: "Opus 5", thinkingOptions: think("high") },
    { id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") },
    { id: "claude-fable-5-2", label: "Fable 5.2", thinkingOptions: think("high", "xhigh") },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("medium") },
  ] },
  { provider: "codex", label: "Codex", status: "ready", models: [
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", thinkingOptions: think("high") },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinkingOptions: think("high") },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", thinkingOptions: think("medium") },
  ] },
  { provider: "opencode", label: "OpenCode", status: "ready", models: [
    { id: "opencode/seaglass-alpha-free", label: "Seaglass Alpha Free", thinkingOptions: think("medium") },
    { id: "opencode/gemini-4-neon", label: "Gemini 4 Neon", thinkingOptions: think("medium") },
    { id: "opencode-go/glm-5.3", label: "GLM-5.3", thinkingOptions: think("medium") },
    { id: "opencode-go/glm-5.2", label: "GLM-5.2", thinkingOptions: think("medium") },
  ] },
]);
const notes = R.laneNotes(R.lanesOf(real));
assert.equal(notes.get("claude/claude-opus-5-5").age, 0);
assert.equal(notes.get("claude/claude-opus-5").age, 1);
assert.equal(notes.get("claude/claude-opus-4-8").age, 2);
assert.equal(notes.get("claude/claude-opus-4-8[1m]").longContext, true);
assert.equal(notes.get("codex/gpt-5.6-sol").age, 1);
assert.equal(notes.get("opencode/opencode-go/glm-5.2").age, 1, "families stay within their gateway");
assert.equal(notes.get("opencode/opencode/seaglass-alpha-free").experimental, true);
assert.equal(notes.get("opencode/opencode/gemini-4-neon").payPerUse, true, "Zen bills per token");
assert.equal(notes.get("opencode/opencode-go/glm-5.3").payPerUse, false, "Go is a subscription");
const offered = R.currentLanes(R.lanesOf(real)).map((l) => l.key);
assert.ok(offered.includes("claude/claude-opus-5-5") && !offered.includes("claude/claude-opus-5") && !offered.some((k) => k.includes("free") || k.includes("[1m]")));
const chosen = R.currentLanes(R.lanesOf(real), ["opencode/opencode/seaglass-*-free@max", "claude/claude-opus-*"]).map((l) => l.key);
assert.ok(chosen.includes("opencode/opencode/seaglass-alpha-free"), "a free lane listed as a workhorse is offered");
assert.ok(!chosen.includes("claude/claude-opus-5"), "an older generation stays out, workhorse or not");
r = R.route(real, q, prefs(), { kind: "plan", now: NOW });
assert.equal(r.picks[0].lane.key, "claude/claude-opus-5-5", "newest Opus, whatever the catalogue order");
r = R.route(real, q, prefs(), { kind: "debug", now: NOW });
assert.equal(r.picks[0].lane.key, "codex/gpt-6.2-sol");
r = R.route(real, q, prefs({ opencode: "go", spend: "any" }), { kind: "build", count: 3, now: NOW });
assert.ok(!r.picks.some((p) => p.lane.key.includes("free")), "with the spend rule lifted, an arena never takes a free/alpha model while a subscription model exists");
assert.equal(r.picks[2].lane.key, "opencode/opencode-go/glm-5.3", "third vendor comes from the Go subscription");
// Fable has its own weekly cap: when it runs low, ultra work leaves Fable but stays on Claude's general quota.
const fableLow = R.quotasFromUsage([
  { providerId: "claude", status: "available", windows: [
    { id: "five_hour", label: "Session", remainingPct: 80, resetsAt: at(3), durationSeconds: 18000 },
    { id: "weekly", label: "Weekly", remainingPct: 90, resetsAt: at(24 * 6), durationSeconds: 604800 },
    { id: "weekly_model_fable", label: "Weekly · Fable", remainingPct: 4, resetsAt: at(24 * 6), durationSeconds: 604800 },
  ] },
  ...R.quotasFromUsage(usage()).filter((x) => x.sourceId === "codex").map((x) => ({ providerId: x.sourceId, status: "available", windows: x.windows })),
]);
const hf = R.healthByProvider(fableLow, NOW).get("claude");
assert.equal(hf.weekly, 0.9, "the Fable window is not Claude's weekly");
assert.equal(hf.models[0].hint, "fable");
r = R.route(real, fableLow, prefs({ strategy: "quality" }), { kind: "plan", now: NOW });
const fable = r.ranked.find((p) => p.lane.key === "claude/claude-fable-5-2");
assert.ok(fable.reasons.some((x) => x.includes("Fable")), fable.reasons.join("; "));
assert.notEqual(r.picks[0].lane.key, "claude/claude-fable-5-2");
console.log("ok: real catalogues, model windows, gateways");

// 13. Workhorses: Sonnet (Claude sub) and DeepSeek V4.1 Flash (OpenCode Go) carry the bulk.
const fleet13 = R.providersFromSnapshot([
  { provider: "claude", label: "Claude", status: "ready", models: [
    { id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") },
    { id: "claude-sonnet-5", label: "Sonnet 5", thinkingOptions: think("medium") },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("low", "medium") },
  ] },
  { provider: "codex", label: "Codex", status: "ready", models: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinkingOptions: think("high") },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", thinkingOptions: think("medium") },
    { id: "gpt-6-luna", label: "GPT-6 Luna", thinkingOptions: think("low") },
  ] },
  { provider: "opencode", label: "OpenCode", status: "ready", models: [
    { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", thinkingOptions: think("low", "medium") },
    { id: "opencode-go/deepseek-v4-pro", label: "DeepSeek V4 Pro", thinkingOptions: think("high") },
    { id: "opencode-go/glm-5.3", label: "GLM-5.3", thinkingOptions: think("medium") },
    { id: "opencode/claude-opus-5-5", label: "Claude Opus 5.5", thinkingOptions: think("high") },
    { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol", thinkingOptions: think("high") },
  ] },
]);
const horses = { workhorses: ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash"] };
const go = (kind, load = {}, extra = {}) => R.route(fleet13, q, prefs({ ...horses, ...extra }), { kind, load, now: NOW });

// Gateway prefixes no longer decide the tier; DeepSeek is its own vendor.
assert.equal(R.tierOf("opencode-go/deepseek-v4-pro", "DeepSeek V4 Pro"), "max");
assert.equal(R.tierOf("opencode-go/deepseek-v4.1-flash", "DeepSeek V4.1 Flash"), "fast");
assert.equal(R.vendorOf("opencode", "opencode-go/deepseek-v4.1-flash"), "deepseek");
// OpenCode scope: only DeepSeek on Go by default.
const keys = R.usableLanes(fleet13, { spend: "any" }).filter((l) => l.provider === "opencode").map((l) => l.key).sort();
assert.deepEqual(keys, ["opencode/opencode-go/deepseek-v4-pro", "opencode/opencode-go/deepseek-v4.1-flash"]);
assert.equal(R.usableLanes(fleet13, { opencode: "go", spend: "any" }).filter((l) => l.provider === "opencode").length, 3);
assert.equal(R.usableLanes(fleet13, { opencode: "all", spend: "any" }).filter((l) => l.provider === "opencode").length, 5);
// 1.23: the default spend rule drops the dear DeepSeek Pro and keeps the cheap Flash.
assert.deepEqual(R.usableLanes(fleet13, {}).filter((l) => l.provider === "opencode").map((l) => l.key), ["opencode/opencode-go/deepseek-v4.1-flash"]);
assert.ok(R.isWorkhorse({ key: "claude/claude-sonnet-5-5" }, horses.workhorses));
assert.ok(!R.isWorkhorse({ key: "opencode/opencode-go/deepseek-v4-pro" }, horses.workhorses));

// Blocked lanes (1.23): gone from the list, never picked, not even when the main agent asks or a kind pins them.
assert.equal(R.usableLanes(fleet13, { blocked: ["claude*"] }).filter((l) => l.vendor === "anthropic").length, 0);
assert.equal(R.usableLanes(fleet13, { opencode: "all", blocked: ["claude*", "opencode/*claude*"] }).filter((l) => l.vendor === "anthropic").length, 0);
assert.ok(R.isBlocked({ key: "claude-orq/claude-haiku-5-5" }, ["claude*"]));
assert.ok(!R.isBlocked({ key: "codex/gpt-6.2-sol" }, ["claude*", " "]));
const offClaude = { ...horses, blocked: ["claude*"] };
for (const kind of R.TASK_KINDS) assert.notEqual(R.route(fleet13, q, prefs(offClaude), { kind, now: NOW }).picks[0].lane.vendor, "anthropic", kind);
assert.notEqual(R.route(fleet13, q, prefs(offClaude), { kind: "build", prefer: "sonnet", now: NOW }).picks[0].lane.vendor, "anthropic");
assert.notEqual(R.route(fleet13, q, prefs({ ...offClaude, overrides: { plan: "claude/claude-opus-5-5" } }), { kind: "plan", now: NOW }).picks[0].lane.vendor, "anthropic");

// Idle fleet: building goes to Sonnet 5.5 (not Sonnet 5), exploring and quick jobs to DeepSeek Flash.
assert.equal(go("build").picks[0].lane.key, "claude/claude-sonnet-5-5");
assert.equal(go("explore").picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
assert.equal(go("quick").picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
// Heavy work keeps the strong models.
assert.equal(go("plan").picks[0].lane.key, "claude/claude-opus-5-5");
assert.equal(go("debug").picks[0].lane.key, "codex/gpt-6.2-sol");
assert.ok(go("build").ranked.find((p) => p.lane.key === "codex/gpt-6.1-terra").reasons.includes("kept for heavy work"));

// Load spreads parallel work: two agents busy on Claude → the next build goes to DeepSeek.
assert.equal(go("build", { claude: 2 }).picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
assert.equal(go("explore", { opencode: 2 }).picks[0].lane.key, "claude/claude-sonnet-5-5");
// Busy is not out: with three agents on each, a workhorse still takes the job…
assert.notEqual(go("build", { claude: 3, opencode: 3 }).picks[0].lane.vendor, "openai");
// …but when Claude's quota is under the reserve, building moves to DeepSeek, not to Opus or Codex.
const lowClaude = R.quotasFromUsage(usage(5));
assert.equal(R.route(fleet13, lowClaude, prefs(horses), { kind: "build", now: NOW }).picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
// With five agents already on Go, Codex takes the overflow.
assert.equal(R.route(fleet13, lowClaude, prefs(horses), { kind: "build", load: { opencode: 5 }, now: NOW }).picks[0].lane.vendor, "openai");
// The main agent can ask for a model by name.
assert.equal(go("build", {}, {}).picks[0].lane.key, "claude/claude-sonnet-5-5");
assert.equal(R.route(fleet13, q, prefs(horses), { kind: "build", prefer: "deepseek", now: NOW }).picks[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
// An arena still spreads over vendors: Sonnet, DeepSeek and Codex.
const arena13 = R.route(fleet13, q, prefs(horses), { kind: "build", count: 3, now: NOW }).picks.map((p) => p.lane.vendor).sort();
assert.deepEqual(arena13, ["anthropic", "deepseek", "openai"]);
// No workhorses configured → the old vendor policy.
assert.equal(R.route(fleet13, q, prefs(), { kind: "build", now: NOW }).picks[0].lane.vendor, "openai");
// A swarm's first pass keeps to the fast tier, Sonnet a workhorse or not; a failed step goes one tier up.
const swarmPicks = (req) => R.route(fleet13, q, prefs(horses), { kind: "build", cheap: true, now: NOW, ...req }).picks;
assert.equal(swarmPicks({})[0].lane.key, "opencode/opencode-go/deepseek-v4.1-flash");
const spread = swarmPicks({ count: 3 });
assert.deepEqual(spread.slice(0, 2).map((p) => p.lane.tier), ["fast", "fast"], "the two cheap vendors lead");
assert.equal(spread[2].lane.key, "claude/claude-sonnet-5-5", "Sonnet only fills a third vendor, last");
assert.ok(spread[2].score < spread[1].score && spread[2].reasons.includes("a swarm's first pass keeps to fast models"));
const up = swarmPicks({ escalate: true })[0];
assert.equal(up.lane.tier, "std", "one tier up: not the cheap model that failed, not a premium one");
assert.ok(swarmPicks({ escalate: true, count: 2 }).find((p) => p.lane.tier === "fast").reasons.includes("a cheap model already tried this"));
console.log("ok: workhorses, load spreading, OpenCode scope, prefer");

// 14. VPS providers: custom wrappers and pooled usage sources count against their plan.
assert.equal(R.subscriptionOf("codex-lean"), "codex");
assert.equal(R.subscriptionOf("codex-lb"), "codex");
assert.equal(R.subscriptionOf("claude-orq"), "claude");
assert.equal(R.vendorOf("codex-lean", null), "openai");
assert.equal(R.vendorOf("claude-orq", null), "anthropic");
const vps = R.providersFromSnapshot([
  { provider: "claude-orq", label: "Claude (orquestador)", status: "ready", models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") }] },
  { provider: "codex-lean", label: "Codex (ligero)", status: "ready", models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinkingOptions: think("high") }] },
]);
const pool = R.quotasFromUsage([
  { providerId: "codex-lb", displayName: "codex-lb · 3 cuentas", status: "available", windows: [{ id: "five_hour", label: "5-hour", remainingPct: 4, resetsAt: at(2), durationSeconds: 18000 }] },
  { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 70, resetsAt: at(2), durationSeconds: 18000 }] },
]);
r = R.route(vps, pool, prefs(), { kind: "debug", now: NOW });
assert.ok(r.ranked.find((p) => p.lane.provider === "codex-lean").reasons.some((x) => x.includes("nearly gone")), "codex-lean reads the codex-lb pool");
assert.equal(r.picks[0].lane.provider, "claude-orq");
r = R.route(vps, pool, prefs(), { kind: "plan", load: { claude: 2 }, now: NOW });
assert.ok(r.ranked.find((p) => p.lane.provider === "claude-orq").reasons.some((x) => x.includes("2 agents")), "load is per plan");
console.log("ok: VPS wrappers and pools");

// 15. The rules say when they are sure: one kind matched.
let d = R.classifyDetail("Revisa el PR #12 antes de mergear");
assert.deepEqual([d.kind, d.sure], ["review", true]);
d = R.classifyDetail("Arregla el layout del botón de guardar");
assert.equal(d.sure, false, "debug + ui is a tie");
assert.deepEqual(d.hits, ["debug", "ui"]);
d = R.classifyDetail("Añade paginación al listado de citas con su test de integración");
assert.deepEqual([d.hits.length, d.sure], [0, false]);
assert.equal(R.classify("Revisa el PR #12"), "review");
console.log("ok: rule confidence");

// 16. Pace per window: even-spend mark and run-out time before the reset.
const w5 = (remainingPct, resetsInH, extra = {}) => ({ id: "five_hour", label: "5-hour", remainingPct, resetsAt: at(resetsInH), durationSeconds: 18000, ...extra });
let pz = R.windowPace(w5(50, 2.5), NOW); // half the window gone, half used
assert.ok(Math.abs(pz.elapsed - 0.5) < 1e-9 && Math.abs(pz.pace - 1) < 1e-9 && pz.runsOutAt === null, JSON.stringify(pz));
pz = R.windowPace(w5(20, 2.5), NOW); // 80 % used at half time: empties in 37.5 min
assert.ok(pz.pace > 1.5);
assert.equal(Math.round((Date.parse(pz.runsOutAt) - NOW) / 60000), 38);
pz = R.windowPace(w5(70, 4.9), NOW); // just reset: too early to judge
assert.equal(pz, null);
pz = R.windowPace({ id: "weekly", label: "Weekly", remainingPct: 60, resetsAt: at(84) }, NOW); // no duration: inferred 7 d
assert.ok(Math.abs(pz.elapsed - 0.5) < 1e-9 && pz.runsOutAt === null);
pz = R.windowPace(w5(10, 1, { runsOutAt: at(3) }), NOW); // reported run-out after the reset is no warning
assert.equal(pz.runsOutAt, null);
console.log("ok: window pace");

// Fallback profiles come from the host's own lanes.
{
  const { fallbackProfiles } = await import(pathToFileURL(root + "/shared/router.ts").href);
  const L = (key, vendor, tier, model, extra = {}) => ({ key, provider: key.split("/")[0], providerLabel: vendor === "anthropic" ? "Claude" : "Codex", vendor, model, modelLabel: model, tier, thinkingOptions: ["low", "medium", "high"], defaultThinking: "medium", isDefault: false, ...extra });
  const lanes = [L("codex/gpt-x", "openai", "max", "gpt-x"), L("claude/claude-opus-9", "anthropic", "ultra", "claude-opus-9"), L("claude/claude-sonnet-9", "anthropic", "std", "claude-sonnet-9")];
  const out = fallbackProfiles(lanes);
  assert.deepEqual(out.map((p) => p.provider), ["claude/claude-opus-9", "claude/claude-sonnet-9"]);
  assert.equal(out[0].thinkingOptionId, "medium");
  assert.deepEqual(fallbackProfiles([]), []);
  assert.equal(fallbackProfiles([lanes[0]]).length, 1);
  console.log("ok: fallback profiles");
}

// 1.23: the lead's checks hint never names Haiku when Haiku is blocked.
{
  const { mainNote } = await import(pathToFileURL(root + "/server/main.ts").href);
  assert.match(mainNote(["claude/claude-sonnet-*"]), /model: "haiku"/);
  assert.doesNotMatch(mainNote(["claude/claude-sonnet-*"], ["claude*"]), /haiku/);
  assert.doesNotMatch(mainNote(["codex*/gpt-6.1-sol"]), /haiku/);
  assert.equal(R.keyBlocked("claude/claude-haiku-5-5", ["*haiku*"]), true);
  assert.equal(R.keyBlocked("codex/gpt-6.1-sol", ["claude*", " "]), false);
  console.log("ok: haiku hint respects blocked lanes");
  // autoChecks: the note points the lead at the track Faro started instead of asking it to start one.
  const auto = mainNote(["codex*/gpt-6.1-sol"], [], true);
  assert.match(auto, /Faro starts the checks track for you/);
  assert.match(auto, /agent: "checks"/);
  assert.doesNotMatch(mainNote(["codex*/gpt-6.1-sol"]), /agent: "checks"/);
  const { checksBrief, CHECKS_KINDS } = await import(pathToFileURL(root + "/server/fleet.ts").href);
  const brief = checksBrief("Complete the task described in TASK.md");
  assert.match(brief, /Complete the task described in TASK\.md/);
  assert.match(brief, /from the spec alone/);
  assert.match(brief, /don't write the implementation/i);
  assert.ok(checksBrief("x".repeat(9000)).length < 8000, "the request is clipped");
  assert.deepEqual([...CHECKS_KINDS].sort(), ["build", "debug", "ui"]);
  console.log("ok: checks track brief and note");
}
