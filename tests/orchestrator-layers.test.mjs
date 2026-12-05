// 1.25 Builder 1A: the 3-layer isolated orchestrator ("1 solo wake-up") and batch faro_result({ agents }).
// (2.0: the Swimlane Gantt backend and the `faro.layer` metadata it read went: no screen drew them.)
// A small fake Paseo supplies the catalogue, creates agents and reports their status, as in autochecks.test.mjs.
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
/** Ids whose `refresh()` throws (a closed socket), and ids that read as archived. */
const unreadable = new Set();
const archivedIds = new Set();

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
        refresh: async () => {
          if (unreadable.has(id)) throw new Error("socket closed");
          return { agent: { id, status: stateOf(id).status, metadata: stateOf(id).meta, labels: stateOf(id).labels, title: stateOf(id).title, archivedAt: archivedIds.has(id) ? "now" : null } };
        },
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
  assert.deepEqual(C.ORCHESTRATOR_META, { silent: "faro.orchestrator.silent" });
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
  assert.deepEqual(Object.keys(props(leadTools, "faro_delegate")), ["task", "title", "kind", "model", "avoid", "attempt", "escalate", "wait", "wait_seconds", "retry_of", "orchestrate"]);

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

test("a timeout reports 'still working' without the partial text; only idle or error print '## Last answer' (single and batch)", async () => {
  const result = toolsOf("lead").faro_result;
  const partial = "I'll start by reading the config. Found 3 usages so far, now editing the first";
  const s = stateOf("slow-answer");
  s.status = "running";
  s.collect = "timeout";
  s.answer = partial;
  const one = await result.execute({ agent: "slow-answer", wait_seconds: 0 }, { agent: lead("main-timeout"), paseo });
  assert.match(one.text, /still working\./);
  assert.doesNotMatch(one.text, /Last answer/, "a timeout has no answer yet");
  assert.doesNotMatch(one.text, /Found 3 usages/, "and its half-written text is not passed on as one");
  assert.equal(one.structuredContent.status, "timeout");
  Object.assign(stateOf("slow-answer-2"), { status: "running", collect: "timeout", answer: partial });
  const batch = await result.execute({ agents: ["slow-answer", "slow-answer-2"], wait_seconds: 0 }, { agent: lead("main-timeout-2"), paseo });
  assert.doesNotMatch(batch.text, /Last answer|Found 3 usages/);
  // The ends that are answers still print it.
  for (const [id, status] of [["done-answer", "idle"], ["failed-answer", "error"]]) {
    const e = stateOf(id);
    e.status = status;
    e.answer = `the ${status} answer`;
    const out = await result.execute({ agent: id, wait_seconds: 0 }, { agent: lead("main-end"), paseo });
    assert.match(out.text, new RegExp(`## Last answer[\\s\\S]*the ${status} answer`));
  }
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
  assert.equal(opts.metadata["faro.layer"], undefined, "no swimlane row is stamped any more");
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

test("a failed read of the main session gives the claim back, so the one wake-up is not lost; an archived one is final", async () => {
  const out = await toolsOf("lead").faro_delegate.execute({ task: "Job two b.", orchestrate: true }, { agent: lead("main-2b"), paseo });
  const orchId = out.structuredContent.agentId;
  stateOf("main-2b").status = "idle";
  stateOf(orchId).status = "idle";
  stateOf(orchId).answer = "DONE\nAll slices merged.";
  unreadable.add("main-2b");
  assert.equal(await F.orchestratorHandover(paseo, orchId), null, "the main session can't be read just now");
  assert.ok(!F.collectedOrchestrators.has(orchId), "so the id is not remembered as woken");
  unreadable.delete("main-2b");
  // Read again, it wakes: once, even when two turn ends ask together.
  const woke = (await Promise.all([F.orchestratorHandover(paseo, orchId), F.orchestratorHandover(paseo, orchId)])).filter(Boolean);
  assert.equal(woke.length, 1);
  assert.equal(woke[0].mainId, "main-2b");
  assert.match(woke[0].text, /All slices merged\./);
  assert.equal(await F.orchestratorHandover(paseo, orchId), null, "and never again");

  // A main session that is archived will never be woken: that claim stays, so it isn't tried every turn.
  const out2 = await toolsOf("lead").faro_delegate.execute({ task: "Job two c.", orchestrate: true }, { agent: lead("main-2c"), paseo });
  const orch2 = out2.structuredContent.agentId;
  stateOf(orch2).status = "idle";
  archivedIds.add("main-2c");
  assert.equal(await F.orchestratorHandover(paseo, orch2), null);
  assert.ok(F.collectedOrchestrators.has(orch2));
  archivedIds.delete("main-2c");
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
