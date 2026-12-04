// 1.25 Builder 1A: the 3-layer isolated orchestrator ("1 solo wake-up"), batch faro_result({ agents }),
// and the Swimlane Gantt backend. A small fake Paseo supplies the catalogue, creates agents and reports
// their status, as in autochecks.test.mjs.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (...p) => import(pathToFileURL(join(root, ...p)).href);

const F = await load("server", "fleet.ts");
const C = await load("shared", "contracts.ts");
const S = await load("shared", "swimlane.ts");
const { readSwimlane } = await load("server", "swimlane.ts");
const { ROLE_PROMPTS } = await load("server", "roles.ts");
const { estimateTokens, setTokenWasm } = await load("shared", "token-pack.ts");
const { claimTools, Claims } = await load("server", "claims.ts");
const { z } = await import("zod");
setTokenWasm(null);

const cwd = await mkdtemp(join(tmpdir(), "faro-layers-"));
const at = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const entries = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") }] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", thinkingOptions: think("low", "medium", "high") }] },
  { provider: "google", label: "Gemini", status: "ready", enabled: true, models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", thinkingOptions: think("low", "medium") }] },
];
const usage = [
  { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "session", label: "5 h", remainingPct: 80, resetsAt: at(3), durationSeconds: 5 * 3600 }] },
];

let nextId = 0;
const created = [];
const states = new Map();
const stateOf = (id) => {
  let state = states.get(id);
  if (!state) {
    state = { status: "idle", collect: null, answer: "", meta: {}, labels: {}, title: null };
    states.set(id, state);
  }
  return state;
};
/** Ids whose `ref()` throws, to prove one bad id doesn't sink a batch. */
const broken = new Set();

const paseo = {
  providers: {
    snapshot: async () => ({ entries }),
    waitForReady: async () => ({ entries }),
    listUsage: async () => ({ providers: usage }),
  },
  agents: {
    list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
    create: async (opts) => {
      const id = `agent-${++nextId}`;
      created.push({ id, opts });
      const state = stateOf(id);
      state.status = "running";
      state.meta = opts.metadata ?? {};
      state.labels = opts.labels ?? {};
      state.title = opts.title ?? null;
      return { id };
    },
    ref: (id) => {
      if (broken.has(id)) throw new Error(`no agent ${id}`);
      return {
        refresh: async () => ({ agent: { id, status: stateOf(id).status, metadata: stateOf(id).meta, labels: stateOf(id).labels, title: stateOf(id).title, archivedAt: null } }),
        archive: async () => {
          stateOf(id).status = "archived";
        },
        setMetadata: async () => ({}),
        current: () => ({ title: stateOf(id).title ?? id, provider: "codex/gpt-6.1", model: "gpt-6.1", cwd, metadata: {} }),
        waitForFinish: async () => {
          const state = stateOf(id);
          if (state.wait) await state.wait();
          return { status: state.collect ?? state.status, lastMessage: state.answer, error: null };
        },
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "user_message", text: "Do the job." } },
              { item: { type: "assistant_message", text: stateOf(id).answer } },
            ],
          }),
        },
      };
    },
  },
};

const lead = (id, metadata = {}) => ({ id, workspaceId: null, cwd, provider: "claude/claude-opus-5-5", metadata });
const toolsOf = (layer) => Object.fromEntries(F.routingTools(async () => null, undefined, layer).map((t) => [t.name, t]));
const schemaText = (tools) => tools.map((t) => [t.name, t.title ?? "", t.description, JSON.stringify(z.toJSONSchema(t.input))].filter(Boolean).join("\n")).join("\n\n");
const tokens = (tools) => estimateTokens(schemaText(tools), "json").tokens;

// ── Contracts and the role prompt ───────────────────────────────────────────────────────────────

test("ROLE_ORCHESTRATOR is its own role: never read-only, never a worker, with its own prompt", () => {
  assert.equal(C.ROLE_ORCHESTRATOR, "orchestrator");
  assert.ok(!C.READ_ONLY_ROLES.has(C.ROLE_ORCHESTRATOR));
  assert.ok(!C.WORKER_ROLES.has(C.ROLE_ORCHESTRATOR));
  assert.equal(C.startMode("claude", null, C.ROLE_ORCHESTRATOR, false), undefined, "it never starts in an ask mode");
  assert.deepEqual(C.ORCHESTRATOR_META, { silent: "faro.orchestrator.silent", layer: "faro.layer" });
  assert.ok(C.isOrchestratorAgent({ "faro.role": "orchestrator" }));
  assert.ok(C.isOrchestratorAgent({}, { [C.LABEL_ROLE]: "orchestrator" }));
  assert.ok(!C.isOrchestratorAgent({ "faro.role": "judge" }, null));
  const prompt = ROLE_PROMPTS[C.ROLE_ORCHESTRATOR];
  for (const needle of ["shared contract", "faro_delegate", "(no wait)", "faro_result({ agents: [...] })", "`kind: review`", "surgical fix", "DONE_WITH_CONCERNS", "measured check output", "once"])
    assert.ok(prompt.includes(needle), needle);
  const promptTokens = estimateTokens(prompt, "prose").tokens;
  console.log(`orchestrator-layers: ROLE_PROMPTS[orchestrator] ${promptTokens} tokens`);
  assert.ok(promptTokens < 400, `the orchestrator prompt is ${promptTokens} tokens`);
});

// ── Tool schemas: normal leads unchanged, layers opt in ─────────────────────────────────────────

test("a normal lead's schemas are unchanged; the layered variants add only `orchestrate` and `agents`", () => {
  const plain = toolsOf(undefined);
  const leadTools = toolsOf("lead");
  const orch = toolsOf("orchestrator");
  const props = (tools, name) => z.toJSONSchema(tools[name].input).properties;
  assert.deepEqual(Object.keys(props(plain, "faro_result")), ["agent", "wait_seconds"]);
  assert.ok(!("orchestrate" in props(plain, "faro_delegate")));
  assert.deepEqual(z.toJSONSchema(plain.faro_result.input).required, ["agent"], "one agent stays required for a normal lead");

  assert.deepEqual(Object.keys(props(leadTools, "faro_result")), ["agent", "agents", "wait_seconds"]);
  assert.equal(props(leadTools, "faro_result").agents.maxItems, 16);
  assert.equal(props(leadTools, "faro_result").agents.items.maxLength, 120);
  assert.equal(props(leadTools, "faro_result").agent.maxLength, 120);
  assert.equal(props(leadTools, "faro_delegate").orchestrate.type, "boolean");
  assert.deepEqual(Object.keys(props(leadTools, "faro_delegate")), ["task", "title", "kind", "model", "avoid", "attempt", "escalate", "wait", "wait_seconds", "orchestrate"]);

  assert.deepEqual(Object.keys(props(orch, "faro_result")), ["agent", "agents", "wait_seconds"]);
  assert.ok(!("orchestrate" in props(orch, "faro_delegate")), "an orchestrator can't start another orchestrator");

  const claims = claimTools(new Claims());
  const base = tokens(Object.values(plain)) + tokens(claims);
  const layered = tokens(Object.values(leadTools)) + tokens(claims);
  console.log(`orchestrator-layers: routing+claims ${base} tokens (normal lead), ${layered} (Orchestrator lead)`);
  assert.ok(base <= 620, `normal lead ${base}`);
  assert.ok(layered <= 620, `even the Orchestrator lead's layered schemas stay under the 620 ceiling: ${layered}`);
});

// ── Batch faro_result ───────────────────────────────────────────────────────────────────────────

test("faro_result({ agents }) waits on every agent at once and consolidates one report", async () => {
  const result = toolsOf("orchestrator").faro_result;
  // A barrier: each wait only returns once both have started, so a one-by-one loop would hang.
  let started = 0;
  const barrier = async () => {
    started++;
    const until = Date.now() + 2000;
    while (started < 2) {
      if (Date.now() > until) throw new Error("the batch waited one agent after the other");
      await delay(5);
    }
  };
  for (const [id, answer] of [
    ["b-1", "DONE\nWrote src/a.ts. npm test: 12 pass."],
    ["b-2", "DONE_WITH_CONCERNS\nWrote src/b.ts; one edge case left."],
  ]) {
    const s = stateOf(id);
    s.status = "idle";
    s.answer = answer;
    s.wait = barrier;
  }
  const out = await result.execute({ agents: ["b-1", "b-2", "b-1"], wait_seconds: 5 }, { agent: lead("orch-x"), paseo });
  assert.equal(started, 2, "both waits started (and the duplicate id was dropped)");
  assert.match(out.text, /^Batch of 2: 2 done, 0 failed, 0 still working\./);
  assert.match(out.text, /### 1\/2 · b-1[\s\S]*12 pass[\s\S]*### 2\/2 · b-2[\s\S]*one edge case/);
  assert.ok(!out.isError);
  assert.deepEqual(
    out.structuredContent.results.map((r) => [r.agentId, r.status, r.isError]),
    [
      ["b-1", "idle", false],
      ["b-2", "idle", false],
    ],
  );
  assert.deepEqual(out.structuredContent.pending, []);
  assert.equal(out.structuredContent.report, out.text);
  for (const id of ["b-1", "b-2"]) delete stateOf(id).wait;
});

test("a batch names who is still working and survives an agent it can't read", async () => {
  const result = toolsOf("lead").faro_result;
  const slow = stateOf("t-1");
  slow.status = "running";
  slow.collect = "timeout";
  slow.answer = "";
  const ok = stateOf("t-2");
  ok.status = "idle";
  ok.answer = "DONE";
  broken.add("t-3");
  const out = await result.execute({ agents: ["t-1", "t-2", "t-3"], wait_seconds: 0 }, { agent: lead("main-batch"), paseo });
  broken.delete("t-3");
  assert.match(out.text, /^Batch of 3: 1 done, 1 failed, 1 still working\./);
  assert.match(out.text, /call faro_result again with agents \["t-1"\]/);
  assert.deepEqual(out.structuredContent.pending, ["t-1"]);
  const byId = Object.fromEntries(out.structuredContent.results.map((r) => [r.agentId, r]));
  assert.equal(byId["t-1"].status, "timeout");
  assert.equal(byId["t-3"].status, "error");
  assert.ok(byId["t-3"].isError);
  assert.match(out.text, /t-3: could not be read: no agent t-3/);
  assert.ok(!out.isError, "one failure doesn't make the whole batch an error");
});

test("faro_result keeps its single-agent answer; with no agent it says how to call it", async () => {
  const result = toolsOf("lead").faro_result;
  const s = stateOf("single-1");
  s.status = "idle";
  s.answer = "DONE single";
  const one = await result.execute({ agent: "single-1", wait_seconds: 0 }, { agent: lead("main-single"), paseo });
  assert.doesNotMatch(one.text, /^Batch/);
  assert.match(one.text, /DONE single/);
  assert.equal(one.isError, false);
  assert.equal(one.structuredContent.agentId, "single-1");
  const none = await result.execute({ wait_seconds: 0 }, { agent: lead("main-single"), paseo });
  assert.ok(none.isError);
  assert.match(none.text, /agents: \[\.\.\.\]/);
});

// ── The isolated orchestrator and its one wake-up ───────────────────────────────────────────────

test("faro_delegate({ orchestrate: true }) starts a silent, lead-tier orchestrator under the lead", async () => {
  const before = created.length;
  const main = lead("main-1");
  const out = await toolsOf("lead").faro_delegate.execute({ task: "Build the CSV export across api/, ui/ and tests/.", orchestrate: true }, { agent: main, paseo });
  assert.ok(!out.isError, out.text);
  assert.equal(created.length, before + 1, "one agent: the orchestrator, nothing else yet");
  const { id, opts } = created.at(-1);
  assert.equal(out.structuredContent.agentId, id);
  assert.equal(out.structuredContent.kind, "orchestrate");
  assert.notEqual(out.structuredContent.pick.tier, "fast", "never a tiny fast worker lane");
  assert.equal(opts.parent, "main-1");
  assert.equal(opts.metadata[C.DELEGATED_BY], "main-1");
  assert.equal(opts.metadata[C.ROLE_META], C.ROLE_ORCHESTRATOR);
  assert.equal(opts.metadata[C.ORCHESTRATOR_META.silent], true);
  assert.equal(opts.metadata[C.ORCHESTRATOR_META.layer], "orchestrator");
  assert.equal(opts.metadata[C.ROUTE_META.kind], "plan", "routed as lead-tier planning work");
  assert.deepEqual(opts.labels, { [C.LABEL_ROLE]: C.ROLE_ORCHESTRATOR });
  assert.match(out.text, /wakes you once/);
  assert.ok(F.isSilentOrchestrator(id));
  assert.ok(!F.isSilentOrchestrator("main-1"));
});

test("an orchestrator's own delegates are its workers, and it can't start another orchestrator", async () => {
  const orchAgent = lead("orch-w", { [C.ROLE_META]: C.ROLE_ORCHESTRATOR, [C.DELEGATED_BY]: "main-w" });
  const tools = toolsOf("orchestrator");
  const out = await tools.faro_delegate.execute({ task: "Write src/a.ts per the contract.", kind: "build" }, { agent: orchAgent, paseo });
  assert.ok(!out.isError, out.text);
  const { opts } = created.at(-1);
  assert.equal(opts.metadata[C.DELEGATED_BY], "orch-w");
  assert.equal(opts.metadata[C.ORCHESTRATOR_META.layer], "worker");
  assert.equal(opts.metadata[C.ROLE_META], undefined);
  // Even if a model sends `orchestrate` the schema doesn't list, nesting is refused.
  const nested = await tools.faro_delegate.execute({ task: "x", orchestrate: true }, { agent: orchAgent, paseo });
  assert.ok(nested.isError);
  assert.match(nested.text, /not another orchestrator/);
});

test("orchestratorHandover wakes the main session exactly once with the final summary", async () => {
  const out = await toolsOf("lead").faro_delegate.execute({ task: "Job two.", orchestrate: true }, { agent: lead("main-2"), paseo });
  const orchId = out.structuredContent.agentId;
  stateOf("main-2").status = "idle";
  stateOf(orchId).status = "idle";
  stateOf(orchId).answer = "DONE\nChecks: npm test 42 pass, 0 fail (measured).\nRisks: none known.";
  assert.equal(await F.orchestratorHandover(paseo, "main-2"), null, "a normal agent is no orchestrator");
  const [first, second] = await Promise.all([F.orchestratorHandover(paseo, orchId), F.orchestratorHandover(paseo, orchId)]);
  const woke = [first, second].filter(Boolean);
  assert.equal(woke.length, 1, "two turn ends at once still wake the main session once");
  assert.equal(woke[0].mainId, "main-2");
  assert.match(woke[0].text, /orchestrator .* finished\. Its final summary:/);
  assert.match(woke[0].text, /42 pass, 0 fail/);
  assert.equal(await F.orchestratorHandover(paseo, orchId), null, "and never again");
  assert.ok(F.collectedOrchestrators.has(orchId));
});

test("a failed orchestrator wakes the main session once, saying why", async () => {
  const out = await toolsOf("lead").faro_delegate.execute({ task: "Job three.", orchestrate: true }, { agent: lead("main-3"), paseo });
  const orchId = out.structuredContent.agentId;
  stateOf(orchId).status = "error";
  stateOf(orchId).answer = "Workers 1 and 2 done; review pending.";
  const woke = await F.orchestratorHandover(paseo, orchId, "quota limit hit.");
  assert.equal(woke.mainId, "main-3");
  assert.match(woke.text, /stopped before it finished: quota limit hit\./);
  assert.match(woke.text, /review pending/);
  assert.equal(await F.orchestratorHandover(paseo, orchId, "again"), null);
});

test("a main session that collected its orchestrator itself gets no second wake-up", async () => {
  const tools = toolsOf("lead");
  const out = await tools.faro_delegate.execute({ task: "Job four.", orchestrate: true }, { agent: lead("main-4"), paseo });
  const orchId = out.structuredContent.agentId;
  stateOf(orchId).status = "idle";
  stateOf(orchId).answer = "DONE";
  const read = await tools.faro_result.execute({ agent: orchId, wait_seconds: 0 }, { agent: lead("main-4"), paseo });
  assert.match(read.text, /DONE/);
  assert.equal(await F.orchestratorHandover(paseo, orchId), null);
});

test("isolation: a review inside the sub-tree goes to the orchestrator, and the lead's checks track stays quiet", async () => {
  // The orchestrator, running, with a review worker of its own.
  const out = await toolsOf("lead").faro_delegate.execute({ task: "Job five.", orchestrate: true }, { agent: lead("main-5"), paseo });
  const orchId = out.structuredContent.agentId;
  stateOf(orchId).status = "running";
  stateOf("main-5").status = "running";
  const rev = stateOf("rev-5");
  rev.status = "idle";
  rev.meta = { [C.ROUTE_META.kind]: "review", [C.DELEGATED_BY]: orchId, [C.ROUTE_META.lane]: "GPT-6.1" };
  rev.answer = "1. src/a.ts:10 off by one (reproduced).";
  const note = await F.reviewHandover(paseo, "rev-5");
  assert.equal(note.leadId, orchId, "the orchestrator hears it, never main-5");
  assert.match(note.text, /off by one/);
  assert.ok(note.text.includes(F.ORCHESTRATOR_REVIEW_NEXT));

  // A lead with an auto checks track that then hands the job to an orchestrator: the writer's result no
  // longer steers it (a lead without an orchestrator still gets it: autochecks.test.mjs).
  const main6 = lead("main-6");
  const writer = await F.startChecksTrack(paseo, null, main6, "Añade un endpoint que exporte los clientes a CSV con filtros por fecha, centro y estado, con paginación");
  assert.ok(writer, "the lead got a checks writer");
  stateOf("main-6").status = "running";
  await toolsOf("lead").faro_delegate.execute({ task: "Job six.", orchestrate: true }, { agent: main6, paseo });
  stateOf(writer).status = "idle";
  stateOf(writer).answer = "Wrote tests/spec.test.mjs";
  assert.equal(await F.checksHandover(paseo, writer), null, "no intermediate steer to a lead that delegated to an orchestrator");
  const t = F.checksTrackOf("main-6");
  if (t?.timer) clearTimeout(t.timer);
  F.checksTracks.delete("main-6");
});

test("the fleet's orchestrator sets are bounded and forgotten with their agent", () => {
  const sizes = F.fleetSizes();
  assert.ok(sizes.orchestrators >= 1 && sizes.orchestrators <= 500);
  assert.ok(sizes.collectedOrchestrators <= 500);
  const [someId] = F.collectedOrchestrators;
  F.forgetFleetAgent(someId);
  assert.ok(!F.collectedOrchestrators.has(someId));
  assert.ok(!F.isSilentOrchestrator(someId));
});

// ── Swimlane ────────────────────────────────────────────────────────────────────────────────────

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
function job({ orchStatus = "running", mainStatus = "idle", orchEnd = 300, workers } = {}) {
  const main = { id: "m", title: "Ship CSV export", provider: "claude", model: "claude-opus-5-5", status: mainStatus, createdAt: iso(0), updatedAt: iso(orchStatus === "running" ? 5 : orchEnd + 20), metadata: {} };
  const orch = {
    id: "o",
    title: "Orchestrator · CSV export",
    status: orchStatus,
    createdAt: iso(5),
    updatedAt: iso(orchEnd),
    parentAgentId: "m",
    labels: { [C.LABEL_ROLE]: C.ROLE_ORCHESTRATOR },
    metadata: { [C.DELEGATED_BY]: "m", [C.ROLE_META]: C.ROLE_ORCHESTRATOR, [C.ORCHESTRATOR_META.silent]: true, [C.ROUTE_META.lane]: "Opus 5.5 · high", [C.ROUTE_META.kind]: "plan" },
  };
  const ws = (workers ?? [
    { id: "w1", title: "api/export.ts", kind: "build", status: "running", start: 10, end: 120 },
    { id: "w2", title: "ui/ExportButton.tsx", kind: "build", status: "idle", start: 11, end: 90 },
    { id: "w3", title: "Checks from the spec", kind: "build", status: "running", start: 12, end: 100 },
    { id: "w4", title: "Review api slice", kind: "review", status: "idle", start: 130, end: 200 },
  ]).map((w) => ({
    id: w.id,
    title: w.title,
    status: w.status,
    createdAt: iso(w.start),
    updatedAt: iso(w.end),
    parentAgentId: "o",
    metadata: { [C.DELEGATED_BY]: "o", [C.ORCHESTRATOR_META.layer]: "worker", [C.ROUTE_META.kind]: w.kind, [C.ROUTE_META.lane]: "DeepSeek Flash" },
  }));
  return [main, orch, ...ws, { id: "unrelated", title: "Another chat", status: "idle", createdAt: iso(1), metadata: {} }];
}

test("buildSwimlane draws user → main → orchestrator → workers, with no wake-up while it runs", () => {
  const now = T0 + 150_000;
  const snap = S.buildSwimlane(job(), now);
  assert.equal(snap.rootId, "o");
  assert.equal(snap.title, "Orchestrator · CSV export");
  assert.equal(snap.workerCount, 4);
  assert.equal(snap.wakeups, 0, "zero wake-ups while the orchestrator runs");
  assert.deepEqual(
    snap.spans.map((s) => [s.layer, s.id, s.parentId]),
    [
      ["user", "user:m", null],
      ["main", "m", "user:m"],
      ["orchestrator", "o", "m"],
      ["worker", "w1", "o"],
      ["worker", "w2", "o"],
      ["worker", "w3", "o"],
      ["worker", "w4", "o"],
    ],
  );
  const by = Object.fromEntries(snap.spans.map((s) => [s.id, s]));
  assert.equal(by["user:m"].endMs, T0 + 5000, "you hand off when the orchestrator starts");
  assert.equal(by.m.phase, "wait");
  assert.equal(by.m.status, "running");
  assert.equal(by.m.endMs, null);
  assert.equal(by.o.phase, "check", "a checks worker runs, no review or fix yet");
  assert.equal(by.o.model, "Opus 5.5 · high");
  assert.equal(by.w1.phase, "build");
  assert.equal(by.w1.endMs, null);
  assert.equal(by.w2.phase, "done");
  assert.equal(by.w2.endMs, T0 + 90_000);
  assert.equal(by.w3.phase, "check");
  assert.equal(by.w4.kind, "review");
  assert.ok(snap.spans.every((s) => !s.wakeup));
  assert.equal(snap.startedAt, T0);
  assert.equal(snap.elapsedMs, 150_000);
  assert.equal(snap.nowMs, now);
  assert.doesNotThrow(() => S.swimlaneSnapshot.parse(snap), "the snapshot matches the RPC's schema");
});

test("buildSwimlane marks the one wake-up once the orchestrator ends, and counts fixes", () => {
  const workers = [
    { id: "w1", title: "api/export.ts", kind: "build", status: "idle", start: 10, end: 120 },
    { id: "w4", title: "Review api slice", kind: "review", status: "idle", start: 130, end: 200 },
    { id: "w5", title: "Fix off-by-one in api/export.ts", kind: "debug", status: "idle", start: 210, end: 260 },
  ];
  const snap = S.buildSwimlane(job({ orchStatus: "idle", mainStatus: "running", orchEnd: 300, workers }), T0 + 400_000);
  assert.equal(snap.wakeups, 1);
  const by = Object.fromEntries(snap.spans.map((s) => [s.id, s]));
  assert.equal(by.o.phase, "done");
  assert.equal(by.o.endMs, T0 + 300_000);
  assert.equal(by.o.fixCount, 1);
  assert.equal(by.m.phase, "done");
  assert.equal(by.m.endMs, T0 + 300_000, "main sleeps exactly as long as the orchestrator works");
  const wake = snap.spans.filter((s) => s.wakeup);
  assert.equal(wake.length, 1);
  assert.equal(wake[0].layer, "main");
  assert.equal(wake[0].startMs, T0 + 300_000);
  assert.equal(wake[0].status, "running");
  assert.equal(wake[0].endMs, null);
  assert.equal(snap.elapsedMs, 400_000);
  assert.deepEqual(snap.spans.filter((s) => s.layer === "worker").map((s) => S.workerPhase({ title: s.label, metadata: { [C.ROUTE_META.kind]: s.kind } })), ["build", "review", "fix"]);
});

test("buildSwimlane finds a job by orchestrator, main or worker id, and lists recent ones newest first", () => {
  const agents = job();
  const older = {
    id: "o-old",
    title: "Older job",
    status: "idle",
    createdAt: iso(-3600),
    updatedAt: iso(-3000),
    metadata: { [C.DELEGATED_BY]: "m", [C.ROLE_META]: C.ROLE_ORCHESTRATOR },
  };
  const all = [...agents, older];
  assert.equal(S.buildSwimlane(all, T0 + 1000).rootId, "o", "newest by default");
  assert.equal(S.buildSwimlane(all, T0 + 1000, "o-old").rootId, "o-old");
  assert.equal(S.buildSwimlane(all, T0 + 1000, "w3").rootId, "o", "a worker leads to its orchestrator");
  assert.equal(S.buildSwimlane(all, T0 + 1000, "m").rootId, "o", "a main session leads to its newest orchestrator");
  assert.equal(S.buildSwimlane(all, T0 + 1000, "unrelated"), null);
  assert.equal(S.buildSwimlane([agents[0]], T0), null, "no orchestrator, no swimlane");
  const old = S.buildSwimlane(all, T0 + 1000, "o-old");
  assert.equal(old.workerCount, 0);
  assert.equal(old.wakeups, 1);
  assert.deepEqual(S.recentSwimlanes(all, T0 + 1000).map((s) => s.rootId), ["o", "o-old"]);
  assert.deepEqual(S.recentSwimlanes(all, T0 + 1000, 1).map((s) => s.rootId), ["o"]);
});

test("readSwimlane reads the host's agents, one workspace's when asked, and serves the RPC's shape", async () => {
  const agents = job().map((a) => ({ ...a, workspaceId: "ws-1" }));
  const other = { id: "o-x", title: "Elsewhere", status: "running", createdAt: iso(50), workspaceId: "ws-2", metadata: { [C.DELEGATED_BY]: "m-x", [C.ROLE_META]: C.ROLE_ORCHESTRATOR } };
  let reads = 0;
  const fake = {
    agents: {
      list: async (req) => {
        reads++;
        assert.equal(req.filter.includeArchived, true, "finished jobs' archived workers still draw");
        return { entries: [...agents, other].map((agent) => ({ agent })), pageInfo: { hasMore: false } };
      },
    },
  };
  const all = await readSwimlane(fake, {}, T0 + 150_000);
  assert.equal(all.snapshot.rootId, "o-x", "the newest job on the host");
  assert.equal(all.recent.length, 2);
  const ws = await readSwimlane(fake, { workspaceId: "ws-1" }, T0 + 150_000);
  assert.equal(ws.snapshot.rootId, "o");
  assert.deepEqual(ws.recent.map((s) => s.rootId), ["o"]);
  const picked = await readSwimlane(fake, { rootId: "w1" }, T0 + 150_000);
  assert.equal(picked.snapshot.rootId, "o");
  assert.equal(reads, 3);
  assert.equal(S.swimlaneRead.name, "faro.swimlane");
});
