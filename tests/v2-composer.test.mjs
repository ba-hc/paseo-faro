// 2.0's composers: New thread's prompt history (client/prompts.ts) and the quota meter's numbers and words
// (client/quota-math.ts). Both are pure, so they load under Node without react-native or the plugin SDK.
import assert from "node:assert/strict";
import { test } from "node:test";

const P = await import("../client/prompts.ts");
const Q = await import("../client/quota-math.ts");
const { setLang } = await import("../client/i18n.ts");

setLang("en");

// ── Prompt history ────────────────────────────────────────────────────────────────────────────

test("pushPrompt keeps the newest first, drops repeats, ignores blanks and stops at 20", () => {
  assert.deepEqual(P.pushPrompt([], "  first  "), ["first"], "trimmed");
  assert.deepEqual(P.pushPrompt(["a", "b"], "c"), ["c", "a", "b"]);
  assert.deepEqual(P.pushPrompt(["a", "b", "c"], "b"), ["b", "a", "c"], "a repeat moves to the front, once");
  assert.deepEqual(P.pushPrompt(["a"], "   \n "), ["a"], "a blank prompt changes nothing");
  let items = [];
  for (let i = 0; i < 30; i++) items = P.pushPrompt(items, `prompt ${i}`);
  assert.equal(items.length, P.PROMPT_MAX);
  assert.equal(items[0], "prompt 29");
  assert.equal(items.at(-1), "prompt 10", "the oldest ten fell off");
});

test("readPrompts cleans what storage held", () => {
  assert.deepEqual(P.readPrompts(null), []);
  assert.deepEqual(P.readPrompts("not json"), []);
  assert.deepEqual(P.readPrompts('{"a":1}'), [], "not a list");
  assert.deepEqual(P.readPrompts(JSON.stringify(["a", 3, "", "  ", null, "b", "a"])), ["a", "b"], "strings only, no blanks, no repeats");
  assert.equal(P.readPrompts(JSON.stringify(Array.from({ length: 50 }, (_, i) => `p${i}`))).length, P.PROMPT_MAX);
});

test("ArrowUp in an empty box recalls the newest prompt, again goes back, ArrowDown comes forward", () => {
  const items = ["newest", "middle", "oldest"];
  let walk = P.FRESH_WALK;
  let text = "";
  const press = (dir) => {
    const step = P.walkPrompts(items, walk, text, dir);
    if (step) ({ walk, text } = { walk: step.walk, text: step.text });
    return step;
  };
  assert.ok(press("up"));
  assert.equal(text, "newest");
  assert.ok(press("up"));
  assert.equal(text, "middle");
  assert.ok(press("up"));
  assert.equal(text, "oldest");
  assert.equal(press("up"), null, "nowhere further back: the key is left alone");
  assert.equal(text, "oldest");
  assert.ok(press("down"));
  assert.equal(text, "middle");
  assert.ok(press("down"));
  assert.equal(text, "newest");
  assert.ok(press("down"));
  assert.equal(text, "", "past the newest the box is empty again");
  assert.deepEqual(walk, P.FRESH_WALK);
  assert.equal(press("down"), null, "down with nothing recalled is not for the history");
});

test("the history stays out of the way of a box with text, an edited recall and an empty history", () => {
  const items = ["one", "two"];
  assert.equal(P.walkPrompts(items, P.FRESH_WALK, "half-typed", "up"), null, "text of its own keeps ArrowUp");
  assert.equal(P.walkPrompts(items, P.FRESH_WALK, "half-typed", "down"), null);
  assert.equal(P.walkPrompts([], P.FRESH_WALK, "", "up"), null, "nothing to recall");
  // Recalled "one", then the user changed it: the walk is over, the box is theirs.
  const walk = { cursor: 0, shown: "one" };
  assert.equal(P.walkPrompts(items, walk, "one!", "up"), null);
  assert.equal(P.walkPrompts(items, walk, "one!", "down"), null);
  // Cleared by hand after a recall: an empty box starts a new walk from the newest.
  const again = P.walkPrompts(items, walk, "", "up");
  assert.equal(again?.text, "one");
  assert.equal(again?.walk.cursor, 0);
});

test("a recalled prompt that is several lines still walks (its own text counts as unedited)", () => {
  const items = ["line 1\nline 2", "older"];
  const first = P.walkPrompts(items, P.FRESH_WALK, "", "up");
  assert.equal(first?.text, "line 1\nline 2");
  const second = P.walkPrompts(items, first.walk, first.text, "up");
  assert.equal(second?.text, "older");
});

test("promptStore saves under faro.prompts, loads them back, and lives in memory when storage fails", () => {
  const disk = new Map();
  const storage = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) };
  const a = P.promptStore(() => storage);
  assert.deepEqual([...a.list()], []);
  a.push("hello");
  a.push("world");
  a.push("hello");
  assert.deepEqual([...a.list()], ["hello", "world"]);
  assert.equal(P.PROMPT_KEY, "faro.prompts");
  assert.deepEqual(JSON.parse(disk.get("faro.prompts")), ["hello", "world"]);
  // A new session reads them back.
  assert.deepEqual([...P.promptStore(() => storage).list()], ["hello", "world"]);

  // No storage at all (the native apps): memory only.
  const memory = P.promptStore(() => null);
  memory.push("x");
  assert.deepEqual([...memory.list()], ["x"]);

  // Storage that throws on read and on write must not throw into the composer.
  const broken = P.promptStore(() => ({
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("full");
    },
  }));
  assert.deepEqual([...broken.list()], []);
  broken.push("y");
  assert.deepEqual([...broken.list()], ["y"]);
  assert.deepEqual([...P.promptStore(() => { throw new Error("no storage"); }).list()], [], "the storage getter itself may throw");
});

// ── Quota meter ───────────────────────────────────────────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 5, 12, 0); // Saturday 12:00 UTC
const at = (hours) => new Date(NOW + hours * 3600_000).toISOString();
const win = (id, label, remainingPct, resetsAt = null, durationSeconds = null) => ({ id, label, remainingPct, resetsAt, runsOutAt: null, durationSeconds });
const source = (sourceId, label, plan, windows, extra = {}) => ({ sourceId, label, status: "available", problem: null, plan, windows, ...extra });
const CLAUDE = source("claude", "Claude", "Max", [win("five_hour", "5 hours", 62, at(6), 18000), win("weekly", "Weekly", 90, at(48), 604800)]);
const UTC_EN = { locale: "en-GB", timeZone: "UTC" };

test("quotaTone turns to the warning colour at 80% used and not before", () => {
  assert.equal(Q.WARN_USED_PCT, 80);
  assert.equal(Q.quotaTone(0), "ok");
  assert.equal(Q.quotaTone(79), "ok");
  assert.equal(Q.quotaTone(80), "warn");
  assert.equal(Q.quotaTone(100), "warn");
});

test("planQuota: the tightest window of the plan behind the provider, with its name and reset", () => {
  const q = Q.planQuota([CLAUDE], "claude", "claude-sonnet-5-5", NOW);
  assert.equal(q.plan, "Claude Max");
  assert.equal(q.leftPct, 62);
  assert.equal(q.usedPct, 38);
  assert.equal(q.window, "5 hours");
  assert.equal(q.resetsAt, at(6));
  assert.equal(q.warn, false);
});

test("planQuota warns from 20% left (80% used)", () => {
  const left = (pct) => Q.planQuota([source("claude", "Claude", "Max", [win("five_hour", "5 hours", pct)])], "claude", null, NOW);
  assert.equal(left(21).warn, false);
  assert.equal(left(20).warn, true);
  assert.equal(left(20).usedPct, 80);
  assert.equal(left(3).warn, true);
  assert.equal(left(0).leftPct, 0);
  assert.equal(left(100).usedPct, 0);
});

test("planQuota follows custom providers to their plan, and an account's email to its name", () => {
  const codex = source("codex:ben@example.com", "Codex ben@example.com", "Pro", [win("five_hour", "5 hours", 40)]);
  assert.equal(Q.planQuota([CLAUDE, codex], "claude-orq", "claude-opus-5-5", NOW).plan, "Claude Max", "claude-orq draws on claude");
  const viaCodex = Q.planQuota([CLAUDE, codex], "codex-lean", "gpt-6.2-sol", NOW);
  assert.equal(viaCodex.leftPct, 40);
  assert.equal(viaCodex.plan, "Codex ben Pro", "the part after the @ is cut");
  assert.equal(Q.planQuota([source("claude", "Claude Max", "Max", [win("w", "Weekly", 50)])], "claude", null, NOW).plan, "Claude Max", "the plan's name is not said twice");
});

test("planQuota with two accounts of one plan: the name and the number come from the same account", () => {
  // Same window label on both: matching the window by its label alone gave Alice's plan name with Bob's percentage.
  const alice = source("claude:alice", "Claude", "Max", [win("weekly", "Weekly", 20, at(48))]);
  const bob = source("claude:bob", "Claude", "Pro", [win("weekly", "Weekly", 90, at(48))]);
  for (const pool of [[alice, bob], [bob, alice]]) {
    const q = Q.planQuota(pool, "claude", "claude-opus-5-5", NOW);
    assert.deepEqual([q.plan, q.leftPct], ["Claude Pro", 90], "no provider names an account: the healthiest one, named as itself");
  }
  assert.equal(Q.quotaLabel(Q.planQuota([alice, bob], "claude", null, NOW), NOW, UTC_EN).split(",")[0], "Claude Pro: 90% left", "the tooltip tells the same story");

  // A source named like the provider is the one that pays for it, even when another account is healthier.
  const pool = source("codex-lb", "Codex pool", "Team", [win("weekly", "Weekly", 15, at(48))]);
  const own = source("codex", "Codex", "Pro", [win("weekly", "Weekly", 70, at(48))]);
  const viaPool = Q.planQuota([own, pool], "codex-lb", "gpt-6.2-sol", NOW);
  assert.deepEqual([viaPool.plan, viaPool.leftPct], ["Codex pool Team", 15], "the pool's own window and name");
  const viaOwn = Q.planQuota([own, pool], "codex", "gpt-6.2-sol", NOW);
  assert.deepEqual([viaOwn.plan, viaOwn.leftPct], ["Codex Pro", 70]);
  assert.equal(Q.planQuota([own, pool], "codex-lean", "gpt-6.2-sol", NOW).plan, "Codex Pro", "a custom provider with no source of its own: the healthiest account of its plan");

  // The source that pays for it is broken: its number is unknown, not a neighbour's.
  const broken = source("codex-lb", "Codex pool", "Team", [], { status: "error", problem: "token expired" });
  assert.equal(Q.planQuota([own, broken], "codex-lb", "gpt-6.2-sol", NOW), null);
  assert.equal(Q.planQuota([own, broken], "codex-lean", "gpt-6.2-sol", NOW).leftPct, 70, "nobody is named: the healthy account answers");
});

test("planQuota: a model's own window counts when it is tighter than the plan's", () => {
  const withFable = source("claude", "Claude", "Max", [win("five_hour", "5 hours", 62), win("weekly_model_fable", "Weekly Fable", 8, at(30))]);
  const fable = Q.planQuota([withFable], "claude", "claude-fable-5", NOW);
  assert.equal(fable.leftPct, 8);
  assert.equal(fable.window, "Weekly Fable");
  assert.equal(fable.warn, true);
  assert.equal(Q.planQuota([withFable], "claude", "claude-opus-5-5", NOW).leftPct, 62, "other models read the plan");
  const roomy = source("claude", "Claude", "Max", [win("five_hour", "5 hours", 30), win("weekly_model_fable", "Weekly Fable", 90)]);
  assert.equal(Q.planQuota([roomy], "claude", "claude-fable-5", NOW).leftPct, 30, "a roomier model window never hides a tight plan");
});

test("planQuota reads OpenCode's gateway window, and says nothing for a free model", () => {
  const go = source("opencode-go", "OpenCode Go", null, [win("monthly", "Monthly", 71, at(200))]);
  const viaGateway = Q.planQuota([CLAUDE, go], "opencode", "opencode-go/deepseek-v4.1-flash", NOW);
  assert.equal(viaGateway.leftPct, 71);
  assert.equal(viaGateway.plan, "OpenCode Go");
  assert.equal(Q.planQuota([CLAUDE, go], "opencode", "opencode/deepseek-v4.1-flash-free", NOW), null, "a free model draws on no plan");
  assert.equal(Q.planQuota([CLAUDE], "opencode", "opencode-go/deepseek-v4.1-flash", NOW), null, "no window for that gateway");
});

test("planQuota is null whenever the quota is unknown", () => {
  assert.equal(Q.planQuota(null, "claude", null, NOW), null);
  assert.equal(Q.planQuota([], "claude", null, NOW), null);
  assert.equal(Q.planQuota([CLAUDE], null, null, NOW), null, "no provider chosen yet");
  assert.equal(Q.planQuota([CLAUDE], "gemini", "gemini-4-neon", NOW), null, "no report for that plan");
  assert.equal(Q.planQuota([source("claude", "Claude", "Max", [], { status: "unavailable" })], "claude", null, NOW), null);
  assert.equal(Q.planQuota([source("claude", "Claude", "Max", [win("w", "Weekly", null)])], "claude", null, NOW), null, "a window with no number");
  assert.equal(Q.planQuota([source("claude", "Claude", "Max", [], { status: "error", problem: "token expired" })], "claude", null, NOW), null, "a broken source is unknown, not full");
});

test("quotaLabel reads like 'Claude Max: 62% left, resets 18:00', with the day when it is not today", () => {
  const today = Q.planQuota([source("claude", "Claude", "Max", [win("five_hour", "5 hours", 62, at(6))])], "claude", null, NOW);
  assert.equal(Q.quotaLabel(today, NOW, UTC_EN), "Claude Max: 62% left, resets 18:00");
  const later = Q.planQuota([source("claude", "Claude", "Max", [win("weekly", "Weekly", 35, at(48))])], "claude", null, NOW);
  assert.equal(Q.quotaLabel(later, NOW, UTC_EN), "Claude Max: 35% left, resets Mon 12:00");
  const noReset = Q.planQuota([source("claude", "Claude", "Max", [win("weekly", "Weekly", 35)])], "claude", null, NOW);
  assert.equal(Q.quotaLabel(noReset, NOW, UTC_EN), "Claude Max: 35% left", "no reset time, no clause");
  const past = Q.planQuota([source("claude", "Claude", "Max", [win("weekly", "Weekly", 35, at(-1))])], "claude", null, NOW);
  assert.equal(Q.quotaLabel(past, NOW, UTC_EN), "Claude Max: 35% left", "a reset already past is not shown");
  assert.equal(Q.resetText("garbage", NOW, UTC_EN), null);
  assert.equal(Q.resetText(null, NOW, UTC_EN), null);
});

test("quotaLabel follows the app language", () => {
  setLang("es");
  try {
    const q = Q.planQuota([source("claude", "Claude", "Max", [win("five_hour", "5 hours", 62)])], "claude", null, NOW);
    assert.equal(Q.quotaLabel(q, NOW, UTC_EN), "Claude Max: 62% libre");
  } finally {
    setLang("en");
  }
});
