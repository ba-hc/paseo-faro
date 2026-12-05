import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { Arenas, startJudge } = await import(pathToFileURL(root + "/server/arena.ts").href);
const { ROLE_PROMPTS, DISCIPLINE } = await import(pathToFileURL(root + "/server/roles.ts").href);

const meta = (extra = {}) => ({ "faro.swarm.id": "sw-1", "faro.swarm.size": "3", "faro.swarm.prompt": "Arregla el login", "faro.swarm.root": "C:/nope/repo", "faro.swarm.project": "p1", "faro.swarm": "Arregla el login", ...extra });
const cand = (id, provider) => ({ id, workspaceId: "ws-" + id, cwd: "C:/nope/wt-" + id, provider, title: "Cand " + id, metadata: meta() });

// 1. Judge fires once, only when every candidate is done.
const a = new Arenas();
assert.equal(a.track({ id: "x", cwd: "C:/", provider: "claude", metadata: {} }), null, "non-arena agent ignored");
a.track(cand("a", "claude")); a.track(cand("b", "codex")); a.track(cand("c", "opencode"));
assert.equal(a.finish(cand("a", "claude"), false), null);
assert.equal(a.finish(cand("b", "codex"), true), null);
const done = a.finish(cand("c", "opencode"), false);
assert.ok(done, "arena settles when all three finish");
assert.equal([...done.candidates.values()].filter((c) => c.state === "failed").length, 1);
assert.equal(a.finish(cand("c", "opencode"), false), null, "never judged twice");
console.log("ok: settles once, counts failures");

// 2. Fewer candidates registered than the swarm size never settles early.
const b = new Arenas();
b.track(cand("a", "claude"));
assert.equal(b.finish(cand("a", "claude"), false), null, "waits for the rest of the arena");
console.log("ok: waits for the full size");

// 3. After a restart, recover rebuilds the arena and respects an existing judge.
const listing = (judge) => ({ agents: { list: async () => ({ entries: [
  { agent: { ...cand("a", "claude"), status: "idle" } },
  { agent: { ...cand("b", "codex"), status: "running" } },
  { agent: { ...cand("c", "opencode"), status: "idle" } },
  ...(judge ? [{ agent: { id: "j", cwd: "C:/", provider: "codex", metadata: { "faro.arena": "sw-1" } } }] : []),
] }) } });
const c1 = new Arenas();
await c1.recover(listing(false), "sw-1");
assert.equal(c1.finish(cand("c", "opencode"), false), null, "b still running");
assert.ok(c1.finish(cand("b", "codex"), false), "settles once b finishes");
const c2 = new Arenas();
await c2.recover(listing(true), "sw-1");
c2.finish(cand("b", "codex"), false);
assert.equal(c2.finish(cand("c", "opencode"), false), null, "an earlier judge blocks a second one");
console.log("ok: recovers after restart, no double judge");

// 4. startJudge picks another vendor and briefs every candidate.
const calls = [];
const paseo = {
  config: { get: async () => ({ config: { agentProfiles: [
    { id: "claude-opus-medium", name: "Opus", provider: "claude", model: "claude-opus-5-5" },
    { id: "gpt", name: "GPT", provider: "codex", model: "gpt-5" },
    { id: "gemini", name: "Gemini", provider: "gemini", model: "gemini-3" },
  ] } }) },
  workspaces: { create: async (opts) => { calls.push(["ws", opts]); return { id: "ws-judge", agents: { create: async (o) => { calls.push(["agent", o]); return { id: "agent-judge" }; } } }; } },
};
const arena2 = new Arenas();
arena2.track(cand("a", "claude")); arena2.track(cand("b", "codex")); arena2.track(cand("c", "opencode"));
arena2.finish(cand("a", "claude"), false); arena2.finish(cand("b", "codex"), false);
const ready = arena2.finish(cand("c", "opencode"), false);
const res = await startJudge(paseo, ready);
assert.deepEqual(res, { agentId: "agent-judge", workspaceId: "ws-judge", lane: "Gemini" }, "no router data → profiles");
const agent = calls.find((c) => c[0] === "agent")[1];
assert.equal(agent.config.provider, "gemini/gemini-3", "judge comes from a vendor no candidate used");
assert.equal(agent.labels["faro/role"], "judge");
for (const id of ["a", "b", "c"]) assert.ok(agent.prompt.includes("C:/nope/wt-" + id), "brief lists candidate " + id);
assert.ok(agent.prompt.includes("Arregla el login"));
console.log("ok: judge from another vendor, brief lists all candidates");

// 5. Fallback to a candidate's workspace when the root folder cannot open.
const calls2 = [];
const paseo2 = { ...paseo,
  workspaces: { create: async () => { throw new Error("already open"); }, ref: (id) => ({ agents: { create: async (o) => { calls2.push([id, o]); return { id: "agent-judge-2" }; } } }) } };
const arena3 = new Arenas();
for (const x of ["a", "b", "c"]) arena3.track(cand(x, "claude"));
for (const x of ["a", "b"]) arena3.finish(cand(x, "claude"), false);
const r3 = await startJudge(paseo2, arena3.finish(cand("c", "claude"), false));
assert.equal(r3.workspaceId, "ws-a");
assert.equal(calls2[0][1].config.provider, "codex/gpt-5");
console.log("ok: falls back to a candidate workspace");

// 6. With provider data, the router picks the judge away from every candidate vendor.
const calls3 = [];
const snap = [
  { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "high" }] }] },
  { provider: "codex", label: "Codex", status: "ready", models: [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", thinkingOptions: [{ id: "high" }] }] },
  { provider: "antigravity", label: "Antigravity", status: "ready", models: [{ id: "gemini-3-pro", label: "Gemini 3 Pro", thinkingOptions: [{ id: "high" }] }] },
];
const paseo3 = { ...paseo,
  providers: { snapshot: async () => ({ entries: snap }), listUsage: async () => ({ providers: [] }) },
  workspaces: { create: async () => ({ id: "ws-j3", agents: { create: async (o) => { calls3.push(o); return { id: "agent-judge-3" }; } } }) } };
const arena4 = new Arenas();
const cands = [cand("a", "claude"), cand("b", "codex"), cand("c", "claude")];
for (const x of cands) arena4.track(x);
cands.slice(0, 2).forEach((x) => arena4.finish(x, false));
const r4 = await startJudge(paseo3, arena4.finish(cands[2], false));
assert.equal(calls3[0].config.provider, "antigravity/gemini-3-pro", "routed judge from the vendor no candidate used");
assert.equal(calls3[0].config.thinkingOptionId, "high");
assert.equal(calls3[0].metadata["faro.route.kind"], "review");
assert.equal(calls3[0].metadata["faro.arena"], "sw-1");
assert.match(r4.lane, /Gemini 3 Pro/);
console.log("ok: routed judge");

assert.ok(ROLE_PROMPTS.judge && ROLE_PROMPTS.critic.includes("dropped") && DISCIPLINE.includes("(measured)"));
assert.ok(ROLE_PROMPTS.captain.includes("faro_delegate") && ROLE_PROMPTS.judge.includes("Rubric"));
console.log("ok: prompts present");

// ── 1.20: what the check decides before any judge ──
const { failedTests, arenaPrePass, judgeUnsure } = await import(pathToFileURL(root + "/server/arena.ts").href);
const { JUDGE_META } = await import(pathToFileURL(root + "/shared/contracts.ts").href);
const R = await import(pathToFileURL(root + "/shared/router.ts").href);

// 7. Failed tests, from what runners print.
assert.equal(failedTests("Tests: 3 failed, 12 passed, 15 total"), 3);
assert.equal(failedTests("  2 passing\n  4 failing"), 4);
assert.equal(failedTests("# tests 9\n# pass 7\n# fail 2"), 2);
assert.equal(failedTests("FAILED (failures=2, errors=1)"), 3);
assert.equal(failedTests("--- FAIL: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL"), 2);
assert.equal(failedTests("error TS2322: Type 'string' is not assignable"), null);
console.log("ok: failed tests read from the check");

// 8. The pre-pass: one passes, all fail, the same change, and what still needs a judge.
const row = (agentId, ok, failed, size, tree = agentId) => ({ agentId, ok, failed, size, tree });
assert.deepEqual(arenaPrePass([row("a", true, 0, 40), row("b", false, 3, 30), row("c", false, 1, 10)]), { agentId: "a", why: "only-pass" });
assert.deepEqual(arenaPrePass([row("a", false, 5, 40), row("b", false, 1, 90), row("c", false, 1, 30)]), { agentId: "c", why: "closest" }, "fewest failed, then the smaller diff");
assert.deepEqual(arenaPrePass([row("a", true, 0, 40, "t1"), row("b", true, 0, 40, "t1"), row("c", false, 2, 9)]), { agentId: "a", why: "same" });
assert.equal(arenaPrePass([row("a", true, 0, 40, "t1"), row("b", true, 0, 50, "t2")]), null, "two different passing changes: a judge");
assert.equal(arenaPrePass([row("a", true, 0, 40), row("b", null, null, 30)]), null, "a check that didn't run: a judge");
assert.equal(arenaPrePass([row("a", false, null, 40), row("b", false, null, 30)]), null, "failures with no count: a judge");
assert.equal(arenaPrePass([row("a", false, 2, 30), row("b", false, 2, 30)]), null, "a full tie: a judge");
assert.equal(arenaPrePass([row("a", true, 0, 40)]), null, "one candidate is not an arena");
assert.deepEqual(arenaPrePass([row("a", true, 0, 0), row("b", true, 0, 25), row("c", false, 1, 12)]), { agentId: "b", why: "only-pass" }, "a candidate that changed nothing doesn't count");
console.log("ok: pre-pass");

// 9. A judge that ends unsure hands over; any other ending stays.
assert.equal(judgeUnsure("B is best.\n\nCONFIDENCE: low"), true);
assert.equal(judgeUnsure("**Confidence:** Low"), true);
assert.equal(judgeUnsure("confidence was low at first.\nCONFIDENCE: high"), false, "the last one counts");
assert.equal(judgeUnsure("CONFIDENCE: medium"), false);
assert.equal(judgeUnsure("No confidence line."), false);
assert.equal(judgeUnsure(null), false);
console.log("ok: unsure judge");

// 10. Under a ceiling, the router keeps to the lanes at or below it, and falls back when none fit.
const lanes = R.providersFromSnapshot([
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [
    { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "medium" }, { id: "high" }] },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "medium" }, { id: "high" }] },
  ] },
]);
const prefs = { strategy: "balanced", reservePct: 10, overrides: {} };
const free = R.route(lanes, [], prefs, { kind: "review", now: Date.now() });
assert.equal(free.picks[0].lane.model, "claude-opus-5-5", "a review wants max");
const capped = R.route(lanes, [], prefs, { kind: "review", ceiling: "std", now: Date.now() });
assert.equal(capped.picks[0].lane.model, "claude-sonnet-5-5", "under a std ceiling: Sonnet");
const opusOnly = R.providersFromSnapshot([{ provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "high" }] }] }]);
assert.equal(R.route(opusOnly, [], prefs, { kind: "review", ceiling: "std", now: Date.now() }).picks[0].lane.model, "claude-opus-5-5", "no lane fits: the best there is");
console.log("ok: router ceiling");

// 11. The judge starts under a std ceiling and says so; escalated, it asks for max.
const calls4 = [];
const snap2 = [
  { provider: "claude", label: "Claude", status: "ready", models: [{ id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "high" }] }] },
  { provider: "antigravity", label: "Antigravity", status: "ready", models: [
    { id: "gemini-3-pro", label: "Gemini 3 Pro", thinkingOptions: [{ id: "medium" }, { id: "high" }] },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", thinkingOptions: [{ id: "medium" }, { id: "high" }] },
  ] },
];
const paseo4 = { ...paseo3,
  providers: { snapshot: async () => ({ entries: snap2 }), listUsage: async () => ({ providers: [] }) },
  workspaces: { create: async () => ({ id: "ws-j4", agents: { create: async (o) => { calls4.push(o); return { id: "agent-judge-" + calls4.length }; } } }) } };
// The catalogue is cached for a minute: read this one now.
await (await import(pathToFileURL(root + "/server/fleet.ts").href)).readFleet(paseo4, true);
const mk = () => { const ar = new Arenas(); const cs = [cand("a", "claude"), cand("b", "claude"), cand("c", "claude")]; cs.forEach((x) => ar.track(x)); cs.slice(0, 2).forEach((x) => ar.finish(x, false)); return ar.finish(cs[2], false); };
await startJudge(paseo4, mk());
assert.equal(calls4[0].config.provider, "antigravity/gemini-4-hydrogen", "std first");
assert.equal(calls4[0].metadata[JUDGE_META.tier], "std");
assert.match(calls4[0].prompt, /CONFIDENCE: low/);
await startJudge(paseo4, mk(), null, { escalate: true, after: "agent-judge-1" });
assert.equal(calls4[1].config.provider, "antigravity/gemini-3-pro", "escalated: max");
assert.equal(calls4[1].metadata[JUDGE_META.tier], "max");
assert.equal(calls4[1].metadata[JUDGE_META.after], "agent-judge-1");
assert.match(calls4[1].prompt, /wasn't sure/);
console.log("ok: std judge, max on escalation");

// Review fix: the pre-pass never picks a candidate whose turn failed, even when its partial change passes the check.
{
  const { readArena } = await import(pathToFileURL(root + "/server/arena.ts").href);
  const { trustRepo, forgetTrust } = await import(pathToFileURL(root + "/server/trust.ts").href);
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const tmp = mkdtempSync(join(tmpdir(), "faro-arena-"));
  const repo = join(tmp, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, ".faro"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "src", "keep.txt"), "keep\n");
  writeFileSync(join(repo, ".faro", "check"), "node gate.mjs\n");
  writeFileSync(
    join(repo, "gate.mjs"),
    [
      'import { readdirSync, readFileSync } from "node:fs";',
      'const bad = readdirSync("src").filter((f) => readFileSync("src/" + f, "utf8").includes("BAD"));',
      'if (bad.length) { console.log("FAIL gate: src/" + bad[0] + " has the BAD marker"); console.log("1 failed, 0 passed"); process.exit(1); }',
      'console.log("gate ok");',
    ].join("\n") + "\n",
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  await trustRepo(repo);
  try {
    const mkCand = (name, file, text) => {
      const dir = join(tmp, name);
      git(repo, "worktree", "add", "-q", "-b", `b-${name}`, dir, "HEAD");
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
      return dir;
    };
    // A and B finished and their change breaks the check; C's turn failed half-way and its partial change happens to pass.
    const dA = mkCand("candA", "src/a.ts", "export const a = 'BAD';\n");
    const dB = mkCand("candB", "src/b.ts", "export const b = 'BAD';\n");
    const dC = mkCand("candC", "src/c.ts", "export const c = 1; // half of the work\n");
    const cand = (id, cwd, state) => [id, { agentId: id, workspaceId: null, cwd, provider: "claude/x", model: null, title: id, state }];
    const arena = { id: "sw-1", size: 3, prompt: "task", root: repo, projectId: null, title: "T", judged: false, candidates: new Map([cand("A", dA, "done"), cand("B", dB, "done"), cand("C", dC, "failed")]) };
    const read = await readArena(arena);
    assert.deepEqual(read.rows.map((r) => r.agentId), ["A", "B"], "the failed candidate is not a pre-pass row");
    assert.deepEqual(read.candidates.map((c) => c.agentId), ["A", "B", "C"], "but the judge still reads it");
    assert.equal(read.checks.length, 3);
    assert.equal(arenaPrePass(read.rows), null, "A and B tie on a failing check: a judge, never the failed C");
  } finally {
    await forgetTrust(repo);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // Windows may hold a worktree a moment longer.
    }
  }
  console.log("ok: a failed candidate is left out of the pre-pass");
}
