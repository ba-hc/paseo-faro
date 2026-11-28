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
