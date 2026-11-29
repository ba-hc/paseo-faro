import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);
const { recapOf, closingQuestion, waitsOnAnswer, answered, asksUser, RECAP_META } = await load("/shared/recap.ts");
const { failNote, doneNote } = await load("/server/done.ts");
const { digestOf } = await load("/server/digest.ts");
const R = await load("/shared/router.ts");

const recap = (text) => recapOf(text, "a1", null, "2026-11-28T00:00:00Z");

// 1. A plain question at the end counts, with or without a Next label; one mid-answer doesn't.
assert.equal(closingQuestion("Done, 12 tests pass.\n\nWant me to deploy it to staging?"), "Want me to deploy it to staging?");
assert.equal(closingQuestion("Listo.\n\nNext: **¿Lo publico en npm?**"), "¿Lo publico en npm?");
assert.equal(closingQuestion("Which one? I picked B.\n\nNext: run the migration."), null);
assert.equal(closingQuestion("```\nwhat?\n```"), null);
assert.equal(closingQuestion("Done.\n\nShall I push? (recommended)"), "Shall I push?");
// A question anywhere in the Next line, as Haiku wrote it on the demo.
assert.equal(
  closingQuestion("Publicar es una acción pública.\n\nNext: ¿Quieres que redacte el borrador en el repo, sin publicarlo? (recomendado) Si confirmas, indícame el destino."),
  "¿Quieres que redacte el borrador en el repo, sin publicarlo?",
);
// A Next line that hands you the decision, without a question mark.
assert.equal(closingQuestion("Three options above.\n\nNext: tell me which of these you want, and I'll scope it."), "tell me which of these you want, and I'll scope it.");
assert.equal(closingQuestion("Next: dime cuál prefieres."), "dime cuál prefieres.");
assert.equal(closingQuestion("Next: deploy to staging and watch the logs."), null);
assert.equal(recap("Fixed it.\n\nShall I push?").question, "Shall I push?");
assert.equal(recap("Fixed it.\n\nNext: push.").question, null);
// Lettered options still win and keep their question.
const lettered = recap("Two ways.\n\nWhich one?\nA) Postgres (recommended)\nB) SQLite");
assert.equal(lettered.question, "Which one?");
assert.equal(lettered.choices.length, 2);
console.log("ok: closing questions");

// 2. Only a top-level agent, idle, on a question waits on you.
const meta = (text, extra = {}) => ({ [RECAP_META]: recap(text), ...extra });
const asking = { status: "idle", background: false, parentAgentId: null, labels: {}, metadata: meta("Shall I push?") };
assert.equal(waitsOnAnswer(asking), true);
assert.equal(waitsOnAnswer({ ...asking, status: "running" }), false, "mid-turn: it's working");
assert.equal(waitsOnAnswer({ ...asking, status: "error" }), false, "failures count on their own");
assert.equal(waitsOnAnswer({ ...asking, parentAgentId: "p" }), false, "threads answer their parent");
assert.equal(waitsOnAnswer({ ...asking, metadata: meta("Shall I push?", { "faro.delegatedBy": "p" }) }), false);
assert.equal(waitsOnAnswer({ ...asking, labels: { "faro/role": "council" } }), false, "council seats answer the council");
assert.equal(waitsOnAnswer({ ...asking, metadata: meta("Shall I push?", { "faro.swarm.id": "s" }) }), false);
assert.equal(waitsOnAnswer({ ...asking, metadata: meta("Pushed. Next: nothing.") }), false);
// A new turn answers it: no question, no options, a fresh stamp so old buttons hide.
const closed = answered(recap("Which one?\nA) X\nB) Y"), "2026-11-28T01:00:00Z");
assert.equal(asksUser(closed), false);
assert.equal(closed.at, "2026-11-28T01:00:00Z");
console.log("ok: waits on your answer");

// 3. The digest counts a question as needing you, and says what it asks.
{
  const d = digestOf([
    { id: "q", title: "Schema", cwd: "/w/app", status: "idle", requiresAttention: false, metadata: meta("Done.\n\nShall I run the migration?") },
    { id: "t", title: "Thread", cwd: "/w/app", status: "idle", requiresAttention: false, parentAgentId: "q", metadata: meta("Shall I?") },
  ]);
  assert.equal(d.title, "1 need you");
  assert.equal(d.body, "Schema · app: Shall I run the migration?");
}
console.log("ok: digest");

// 4. Failures and questions push with who and what.
{
  const n = failNote("Fix login", "/home/dev/acme-web", "\n  Claude Code exited with code 1\nstack…");
  assert.equal(n.title, "Fix login · acme-web failed");
  assert.equal(n.body, "Claude Code exited with code 1");
  assert.equal(failNote(null, "/x/app", "").body, "The turn ended with an error.");
  const q = doneNote("Schema", "/w/app", recap("Done.\n\nShall I run the migration?"));
  assert.equal(q.title, "Schema · app asks");
}
console.log("ok: failure and question pushes");

// 5. Fable bills extra credits: no strategy, escalation or agent request reaches it; a pin does.
{
  const think = (...ids) => ids.map((id) => ({ id }));
  const fleet = R.providersFromSnapshot([
    { provider: "claude", label: "Claude", status: "ready", models: [
      { id: "claude-fable-5-2", label: "Fable 5.2", thinkingOptions: think("medium", "high", "xhigh") },
      { id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("medium", "high", "xhigh") },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("medium", "high") },
    ] },
    { provider: "codex", label: "Codex", status: "ready", models: [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", thinkingOptions: think("medium", "high") }] },
  ]);
  const prefs = (o = {}) => ({ strategy: "balanced", reservePct: 10, overrides: {}, ...o });
  const top = (p, req) => R.route(fleet, [], p, req).picks[0];
  for (const kind of ["plan", "debug", "review", "ui"]) {
    assert.notEqual(top(prefs({ strategy: "quality" }), { kind, escalate: true }).lane.tier, "ultra", `${kind}: quality + escalation`);
  }
  assert.notEqual(top(prefs(), { kind: "plan", prefer: "fable" }).lane.key, "claude/claude-fable-5-2", "an agent can't ask for it");
  assert.notEqual(top(prefs({ overrides: { plan: "claude" } }), { kind: "plan" }).lane.key, "claude/claude-fable-5-2", "a provider pin isn't enough");
  const pinned = top(prefs({ overrides: { plan: "claude/claude-fable-5-2" } }), { kind: "plan" });
  assert.equal(pinned.lane.key, "claude/claude-fable-5-2", "pinning the lane unlocks it");
  const why = R.route(fleet, [], prefs(), { kind: "plan" }).ranked.find((p) => p.lane.tier === "ultra").reasons;
  assert.ok(why.some((r) => r.includes("extra credits")), why.join("; "));
  // Plans, council seats and the Captain run at high.
  assert.equal(top(prefs(), { kind: "plan" }).thinking, "high");
}
console.log("ok: no automatic Fable");

// 6. A workhorse can carry its effort: DeepSeek Flash at max for every job it takes.
{
  const think = (...ids) => ids.map((id) => ({ id }));
  const fleet = R.providersFromSnapshot([
    { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("low", "medium", "high") }] },
    { provider: "opencode", label: "OpenCode", status: "ready", models: [{ id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", thinkingOptions: think("low", "high", "max") }] },
  ]);
  const horses = ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"];
  assert.deepEqual(R.splitHorse("opencode/opencode-go/deepseek-*-flash@max"), { glob: "opencode/opencode-go/deepseek-*-flash", effort: "max" });
  assert.deepEqual(R.splitHorse("claude/claude-sonnet-*"), { glob: "claude/claude-sonnet-*", effort: null });
  const flash = R.lanesOf(fleet).find((l) => l.provider === "opencode");
  assert.ok(R.isWorkhorse(flash, horses), "the effort suffix doesn't break matching");
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: horses };
  const pick = (kind) => R.route(fleet, [], prefs, { kind }).ranked.find((p) => p.lane.key === flash.key);
  for (const kind of ["explore", "quick", "build"]) assert.equal(pick(kind).thinking, "max", kind);
  // Sonnet has no pin, so it still follows the kind; an effort the lane lacks is ignored.
  assert.equal(R.route(fleet, [], prefs, { kind: "build" }).ranked.find((p) => p.lane.provider === "claude").thinking, "medium");
  assert.equal(R.horseEffort(flash, ["opencode/*@xhigh"]), null);
}
console.log("ok: workhorse effort");
