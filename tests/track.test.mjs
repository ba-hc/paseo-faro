import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const T = await load("/shared/track.ts");
const R = await load("/shared/router.ts");
const S = await load("/server/track.ts");

const NOW = Date.parse("2026-12-01T12:00:00Z");
const at = (daysAgo = 0) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const many = (n, lane, kind, signal, daysAgo = 1) => Array.from({ length: n }, () => ({ at: at(daysAgo), lane, kind, signal }));

// ── Lane keys ──
assert.equal(T.trackLane("claude", "claude-sonnet-5-5"), "claude/claude-sonnet-5-5");
assert.equal(T.trackLane("Codex", "GPT-6.1"), "codex/gpt-6.1");
assert.equal(T.trackLane("opencode", null), "opencode");
assert.equal(T.statKey("claude/x", "build"), "claude/x|build");

// ── Signals from a verdict ──
assert.equal(T.signalOfVerdict("verified", 2), "verified");
assert.equal(T.signalOfVerdict("failed", 1), "failed");
assert.equal(T.signalOfVerdict("stale", 1), "stale");
assert.equal(T.signalOfVerdict("none", 3), "unverified");
assert.equal(T.signalOfVerdict("commands", 3), "unverified");
assert.equal(T.signalOfVerdict("verified", 0), null, "a turn that changed nothing isn't an outcome");

// ── Too little to go on: no nudge ──
{
  const table = T.trackTable(many(3, "claude/s", "build", "verified"), NOW);
  const s = table.get("claude/s|build");
  assert.equal(s.turns, 3);
  assert.equal(s.nudge, 0);
  assert.equal(s.reason, null);
}

// ── One lane alone is measured against the neutral rate: all good goes up, all bad goes down ──
{
  const up = T.trackTable(many(20, "claude/s", "build", "verified"), NOW).get("claude/s|build");
  assert.ok(up.nudge > 1.5 && up.nudge <= 2, `nudge ${up.nudge}`);
  assert.equal(up.reason, "verified 20 of 20 build turns for you");
  const down = T.trackTable(many(20, "codex/g", "build", "failed"), NOW).get("codex/g|build");
  assert.ok(down.nudge < -1.5 && down.nudge >= -2, `nudge ${down.nudge}`);
  assert.equal(down.reason, "20 of 20 build turns failed or were undone");
}

// ── Two lanes with records: each against the pooled rate of the kind ──
{
  const outcomes = [
    ...many(14, "claude/s", "debug", "verified"),
    ...many(2, "claude/s", "debug", "failed"),
    ...many(4, "codex/g", "debug", "verified"),
    ...many(8, "codex/g", "debug", "restored"),
  ];
  const table = T.trackTable(outcomes, NOW);
  const a = table.get("claude/s|debug");
  const b = table.get("codex/g|debug");
  assert.ok(a.nudge > 0 && b.nudge < 0, `${a.nudge} / ${b.nudge}`);
  assert.equal(b.bad, 8);
  // Neutral turns count as turns, not as good or bad.
  const neutral = T.trackTable([...many(10, "x/y", "ui", "unverified"), ...many(10, "x/y", "ui", "stale")], NOW).get("x/y|ui");
  assert.equal(neutral.turns, 20);
  assert.equal(neutral.good + neutral.bad, 0);
  assert.equal(neutral.nudge, 0);
}

// ── Old turns weigh less: a year-old record can't move the router ──
{
  const old = T.trackTable(many(20, "claude/s", "plan", "verified", 365), NOW).get("claude/s|plan");
  assert.equal(old.nudge, 0, "two half-lives and more: under the minimum");
}

// ── Kinds and quick words ──
{
  const q = T.trackTable(many(20, "a/b", "quick", "verified"), NOW).get("a/b|quick");
  assert.match(q.reason, /quick tasks/);
  const e = T.trackTable(many(20, "a/b", "explore", "failed"), NOW).get("a/b|explore");
  assert.match(e.reason, /searches failed/);
}

// ── Nudges and the scoreboard ──
{
  const table = T.trackTable([...many(20, "claude/s", "build", "verified"), ...many(2, "codex/g", "build", "verified")], NOW);
  const nudges = T.nudgesOf(table);
  assert.ok(nudges.has("claude/s|build"));
  assert.ok(!nudges.has("codex/g|build"));
  const rows = T.scoreboard(table);
  assert.equal(rows[0].lane, "claude/s");
}

// ── Reading stored records tolerates junk ──
assert.equal(T.readOutcome(null), null);
assert.equal(T.readOutcome({ at: at(), lane: "a/b", kind: "nope", signal: "verified" }), null);
assert.equal(T.readOutcome({ at: at(), lane: "a/b", kind: "build", signal: "great" }), null);
assert.deepEqual(T.readOutcome({ at: at(), lane: "a/b", kind: "build", signal: "failed", agentId: "x" }), { at: at(), lane: "a/b", kind: "build", signal: "failed", agentId: "x" });

// ── The router adds the nudge, with its reason, and only for the kind it was earned in ──
{
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["medium"], isDefault: true }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", thinking: ["medium"], isDefault: true }] },
  ];
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [] };
  const base = R.route(providers, [], prefs, { kind: "debug", now: NOW });
  const scoreOf = (res, provider) => res.ranked.find((p) => p.lane.provider === provider).score;
  const track = new Map([[T.statKey("codex/gpt-6.1", "debug"), { nudge: 2, reason: "verified 20 of 20 debug turns for you" }]]);
  const learned = R.route(providers, [], prefs, { kind: "debug", now: NOW, track });
  assert.equal(scoreOf(learned, "codex"), Math.round((scoreOf(base, "codex") + 2) * 100) / 100);
  assert.equal(scoreOf(learned, "claude"), scoreOf(base, "claude"));
  assert.ok(learned.ranked.find((p) => p.lane.provider === "codex").reasons.includes("verified 20 of 20 debug turns for you"));
  // A nudge is capped at two points whatever the table says.
  const wild = R.route(providers, [], prefs, { kind: "debug", now: NOW, track: new Map([[T.statKey("codex/gpt-6.1", "debug"), { nudge: 50, reason: null }]]) });
  assert.equal(scoreOf(wild, "codex"), Math.round((scoreOf(base, "codex") + 2) * 100) / 100);
  // Another kind isn't touched.
  const plan = R.route(providers, [], prefs, { kind: "plan", now: NOW, track });
  assert.equal(scoreOf(plan, "codex"), scoreOf(R.route(providers, [], prefs, { kind: "plan", now: NOW }), "codex"));
}

// ── The daemon's store: turns, marks, undo, persistence ──
{
  const dir = await mkdtemp(join(tmpdir(), "faro-track-"));
  const file = join(dir, "faro-track.json");
  const store = new S.Track();
  await store.enable(file);
  const entries = [
    { item: { type: "user_message", text: "fix the failing login test" } },
    { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: join(dir, "src", "a.ts") } } },
    { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0, output: "12 passing" } } },
    { item: { type: "assistant_message", text: "Fixed. npm test: 12 passing." } },
  ];
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent: { model: "claude-sonnet-5-5" } }) }) } };
  const o = await store.turn(paseo, { id: "a1", provider: "claude", cwd: dir, background: false, metadata: {} }, entries);
  assert.equal(o.signal, "verified");
  assert.equal(o.lane, "claude/claude-sonnet-5-5");
  assert.equal(o.kind, "debug", "the kind comes from the words when Faro didn't route it");
  // A routed agent keeps the kind it was routed as.
  const routed = await store.turn(paseo, { id: "a2", provider: "claude", cwd: dir, metadata: { "faro.route.kind": "ui" } }, entries);
  assert.equal(routed.kind, "ui");
  // Nothing edited: no outcome. A background helper: none either.
  assert.equal(await store.turn(paseo, { id: "a3", provider: "claude", cwd: dir }, [entries[0], entries[3]]), null);
  assert.equal(await store.turn(paseo, { id: "a4", provider: "claude", cwd: dir, background: true }, entries), null);
  // A restore counts against the agent's model; its Undo takes it back.
  assert.equal(store.mark("a1", "restored"), true);
  assert.equal(store.count(), 3);
  assert.equal(store.unmark("a1", "restored"), true);
  assert.equal(store.count(), 2);
  assert.equal(store.mark("nobody", "rejected"), false, "an agent with no record has nothing to mark");
  store.dispose();
  await new Promise((r) => setTimeout(r, 150));
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.outcomes.length, 2);
  const again = new S.Track();
  await again.enable(file);
  assert.equal(again.count(), 2);
  assert.equal(again.mark("a1", "loop"), true, "the last outcome per agent survives a restart");
  again.forget();
  assert.equal(again.count(), 0);
  again.reset();
  store.reset();
}

console.log("track: ok");
