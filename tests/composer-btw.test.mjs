import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { createBtw } = await load("/server/btw.ts");

const lane = (provider, vendor) => ({ key: provider, provider, providerLabel: provider, vendor, model: null, modelLabel: null, tier: "fast", thinkingOptions: [], defaultThinking: null, isDefault: true });
const pickOf = (provider, vendor, score = 10) => ({ lane: lane(provider, vendor), thinking: null, score, reasons: ["cheap"], quota: null });

/** A daemon that can start helper agents, recording what it was asked to start. */
function helperDaemon(opts = {}) {
  const created = [];
  const archived = [];
  const helpers = new Map();
  let n = 0;
  const handleFor = (id) => ({
    id,
    refresh: async () => null,
    current: () => helpers.get(id) ?? null,
    archive: async () => {
      archived.push(id);
      helpers.get(id).archivedAt = "now";
    },
    run: async (text) => ({ status: opts.status ?? "idle", lastMessage: `reply to: ${text.split("\n").pop()}`, error: null }),
    waitForFinish: async () => ({ status: opts.status ?? "idle", lastMessage: opts.reply ?? "It read two files.", error: opts.error ?? null }),
  });
  const paseo = {
    agents: {
      ref(id) {
        if (id === "main") {
          return { refresh: async () => null, current: () => ({ id, cwd: "/repo", workspaceId: "w1", provider: "claude", model: "sonnet", status: "running", metadata: {} }) };
        }
        return handleFor(id);
      },
    },
    workspaces: {
      ref: (workspaceId) => ({
        agents: {
          create: async (options) => {
            const id = `h${++n}`;
            created.push({ id, workspaceId, options });
            helpers.set(id, { id, status: "idle", archivedAt: null, metadata: options.metadata });
            return handleFor(id);
          },
        },
      }),
    },
  };
  return { paseo, created, archived, helpers };
}

const deps = (routes, overrides = {}) => ({
  thread: async () => [{ type: "user_message", text: "Move search up" }, { type: "tool_call", detail: { type: "edit", filePath: "client/picker.tsx" } }],
  answer: async () => "It adds one table. It has two indexes on patient_id and starts_at.",
  route: async (_paseo, _values, req) => {
    routes.push(req);
    const picks = (overrides.picks ?? [pickOf("claude/haiku", "anthropic")]).filter((p) => !req.avoidVendors?.includes(p.lane.vendor));
    return { kind: req.kind, picks, ranked: picks, blocked: [] };
  },
  schedule: (fn, ms) => ({ fn, ms }),
  cancel: () => undefined,
  ...overrides.deps,
});

// 1. A question starts a hidden, read-only helper in the agent's workspace; the next one reuses it; closing archives it.
{
  const d = helperDaemon();
  const routes = [];
  const btw = createBtw(deps(routes));
  const a = await btw.ask(d.paseo, null, { agentId: "main", question: "What did it read?" });
  assert.equal(a.answer, "It read two files.");
  assert.equal(d.created.length, 1);
  const { workspaceId, options } = d.created[0];
  assert.equal(workspaceId, "w1", "in the agent's own workspace, so it can read the same files");
  assert.equal(options.background, true, "hidden from lists, tabs and notifications");
  assert.equal(options.parent, "main");
  assert.equal(options.config.modeId, "default", "starts where edits and commands ask first");
  assert.equal(options.metadata["faro.role"], "btw");
  assert.equal(options.labels["faro/role"], "btw");
  assert.match(options.prompt, /Change nothing/);
  assert.match(options.prompt, /What did it read\?/);
  assert.match(options.prompt, /edited client\/picker\.tsx/);
  assert.equal(routes[0].kind, "quick", "a quick, cheap lane");
  const b = await btw.ask(d.paseo, null, { agentId: "main", question: "And then?" });
  assert.match(b.answer, /reply to: And then\?/);
  assert.equal(d.created.length, 1, "the same helper answers the follow-up");
  assert.equal(btw.alive(), 1);
  assert.deepEqual(await btw.close(d.paseo, "main"), { closed: true });
  assert.deepEqual(d.archived, ["h1"]);
  assert.equal(btw.alive(), 0);
  assert.deepEqual(await btw.close(d.paseo, "main"), { closed: false });
}

// 2. No model that can start read-only means no side chat, rather than a helper with full access.
{
  const d = helperDaemon();
  const btw = createBtw(deps([], { picks: [pickOf("gemini-cli", "google")] }));
  await assert.rejects(() => btw.ask(d.paseo, null, { agentId: "main", question: "Anything?" }), /No read-only model/);
  assert.equal(d.created.length, 0);
  const noQuota = createBtw(deps([], { picks: [pickOf("claude/haiku", "anthropic", -9)] }));
  await assert.rejects(() => noQuota.ask(d.paseo, null, { agentId: "main", question: "Anything?" }), /No read-only model/);
}

// 3. "Is this right?" asks another vendor when there is one, and says so; with none it says it was the same vendor.
{
  const d = helperDaemon({ reply: "Verdict: Wrong\nEvidence: `client/a.ts` never calls it." });
  const routes = [];
  const btw = createBtw(deps(routes, { picks: [pickOf("claude/haiku", "anthropic"), pickOf("codex/mini", "openai")] }));
  const r = await btw.check(d.paseo, null, { agentId: "main", claim: "All tests pass" });
  assert.equal(r.verdict, "wrong");
  assert.equal(r.evidence, "`client/a.ts` never calls it.");
  assert.equal(r.otherVendor, true);
  assert.deepEqual(routes[0].avoidVendors, ["anthropic"], "the author's vendor is kept away");
  assert.equal(d.created[0].options.config.provider, "codex/mini");
  assert.equal(d.created[0].options.config.modeId, "auto", "Codex's own gentler mode");
  assert.equal(d.created[0].options.title, "Is this right?");
  assert.match(d.created[0].options.prompt, /Verdict: Right \| Partly \| Wrong/);
  assert.match(d.created[0].options.prompt, /## The claim to check\nAll tests pass/);

  const d2 = helperDaemon({ reply: "Verdict: Right\nEvidence: Ran it." });
  const same = createBtw(deps([], { picks: [pickOf("claude/haiku", "anthropic")] }));
  const r2 = await same.check(d2.paseo, null, { agentId: "main", claim: "x" });
  assert.equal(r2.otherVendor, false, "only the author's own vendor was available");
  assert.equal(r2.verdict, "right");
}

// 4. A helper that wants more than reading is stopped and dropped; a timeout and an error say so.
{
  for (const [status, text] of [["permission", /beyond reading/], ["timeout", /took too long/], ["error", /boom/]]) {
    const d = helperDaemon({ status, error: "boom" });
    const btw = createBtw(deps([]));
    await assert.rejects(() => btw.ask(d.paseo, null, { agentId: "main", question: "q" }), text);
    assert.equal(btw.alive(), 0, `${status}: no helper is left behind`);
    assert.deepEqual(d.archived, ["h1"]);
  }
}

// 5. A helper nobody asks for goes after a while; a new question after that starts a fresh one.
{
  const d = helperDaemon();
  const timers = [];
  const btw = createBtw(
    deps([], {
      deps: {
        schedule: (fn, ms) => {
          const t = { fn, ms, off: false };
          timers.push(t);
          return t;
        },
        cancel: (t) => {
          t.off = true;
        },
      },
    }),
  );
  await btw.ask(d.paseo, null, { agentId: "main", question: "one" });
  assert.equal(timers.at(-1).ms, 15 * 60_000);
  await btw.ask(d.paseo, null, { agentId: "main", question: "two" });
  assert.equal(timers[0].off, true, "asking again restarts the clock");
  timers.at(-1).fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(d.archived, ["h1"]);
  await btw.ask(d.paseo, null, { agentId: "main", question: "three" });
  assert.equal(d.created.length, 2, "a new helper after the old one went");
}

// 6. The last answer's sentences come back for picking one to check.
{
  const btw = createBtw(deps([]));
  const { claims } = await btw.claims({}, "main");
  assert.deepEqual(claims, ["It has two indexes on patient_id and starts_at."]);
}

console.log("composer btw: ok");
