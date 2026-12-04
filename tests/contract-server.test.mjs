import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const C = await load("/shared/contract.ts");
const S = await load("/server/contract.ts");
const A = await load("/server/contract-ask.ts");
const K = await load("/server/critic.ts");
const B = await load("/server/contract-build.ts");
const AS = await load("/shared/contract-ask.ts");
const R = await load("/shared/recap.ts");
const P = await load("/shared/plan.ts");
const D = await load("/server/decider.ts");
const AR = await load("/server/arena.ts");
const RV = await load("/server/reviewer.ts");
const SP = await load("/server/spend.ts");

// ── A fake Paseo: agents with metadata, a log of what was sent, appended and answered ──
const snapshot = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "high" }] }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "high" }] }] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: [{ id: "high" }] }] },
];
function fake(initial = {}) {
  const agents = new Map(Object.entries(initial));
  const log = { sends: [], appended: [], responses: [], created: [], archived: [] };
  let n = 0;
  const handle = (id) => ({
    id,
    async refresh() {
      const a = agents.get(id);
      return a ? { agent: { ...a, id, metadata: JSON.parse(JSON.stringify(a.metadata ?? {})) } } : null;
    },
    current() {
      return agents.get(id) ?? null;
    },
    async setMetadata(patch) {
      const a = agents.get(id);
      a.metadata ??= {};
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete a.metadata[k];
        else a.metadata[k] = JSON.parse(JSON.stringify(v));
      }
    },
    timeline: {
      async append(item) {
        log.appended.push({ id, item });
      },
      async refetch() {
        return { entries: agents.get(id)?.entries ?? [] };
      },
    },
    async send(text, opts) {
      log.sends.push({ id, text, opts });
    },
    async respondToPermission(o) {
      log.responses.push({ id, ...o });
    },
    async archive() {
      log.archived.push(id);
      return { archivedAt: "now" };
    },
    async waitForFinish() {
      return agents.get(id)?.finish ?? { status: "idle", lastMessage: "" };
    },
  });
  const create = async (o) => {
    const id = `new${++n}`;
    agents.set(id, { cwd: o.cwd ?? "/w", title: o.title, metadata: { ...(o.metadata ?? {}) }, finish: { status: "idle", lastMessage: o.__answer ?? "an answer" }, status: "idle" });
    log.created.push({ id, ...o });
    return { id };
  };
  const paseo = {
    agents: { ref: handle, create, list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    workspaces: { ref: () => ({ agents: { create } }), list: async () => ({ entries: [], pageInfo: { hasMore: false } }), create: async () => ({ id: "ws", directory: "/w", agents: { create } }) },
    providers: { snapshot: async () => ({ entries: snapshot }), waitForReady: async () => ({ entries: snapshot }), listUsage: async () => ({ providers: [] }) },
  };
  return { paseo, log, agents };
}

const contractIn = () =>
  C.readContract({
    id: "m1",
    goal: "Appointment reminders",
    lead: "Opus 5.5",
    checker: "GPT-6.1",
    milestones: [
      { text: "Map how appointments are stored", owner: "Opus 5.5" },
      { text: "Schedule the reminders", owner: "Opus 5.5", needs: [0] },
      { text: "Send through the queue", owner: "Sonnet 5.5", needs: [1] },
    ],
    doneWhen: [
      { text: "Reminders go out on time", by: "test", command: "npm test" },
      { text: "Every message has an opt-out", by: "checker" },
      { text: "Templates read well", by: "you" },
    ],
    limits: [
      { kind: "folders", text: "Only src/reminders/", on: true, paths: ["src/reminders/"] },
      { kind: "merge", text: "No merge, no push", on: true },
    ],
    at: "2026-12-01T10:00:00Z",
  });

function mission(dir, overrides = {}) {
  const c = contractIn();
  const f = fake({ lead: { cwd: dir, title: "Mission: reminders", status: "idle", metadata: { "faro.contract": c, "faro.mission": C.startProgress(c, "t0"), ...overrides } } });
  const alerts = [];
  const verdicts = [];
  const helper = async (_p, _v, run) => {
    verdicts.push(run);
    return { text: JSON.stringify(f.verdictNext?.() ?? { verdict: "ok", text: "Matches." }), label: "GPT-6.1", error: null };
  };
  const contracts = new S.Contracts({ values: async () => ({ bypassByDefault: false }), alert: async (_p, agent, note) => alerts.push({ agent: agent.id, ...note }), helper, now: () => Date.parse("2026-12-01T10:30:00Z") });
  return { ...f, contracts, alerts, verdicts, agent: () => ({ id: "lead", cwd: dir, title: "Mission: reminders", workspaceId: "ws", metadata: f.agents.get("lead").metadata }), meta: () => f.agents.get("lead").metadata, set: (fn) => (f.verdictNext = fn) };
}

const dir = mkdtempSync(join(tmpdir(), "faro-contract-"));
mkdirSync(join(dir, ".faro"));

// ── The commands a mission ran, read from its timeline ──
{
  const ran = S.ranCommands([
    { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0, output: "ok\n18 passed\n" } } },
    { item: { type: "tool_call", status: "failed", detail: { type: "shell", command: "npm run build", exitCode: 1, output: "boom" } } },
    { item: { type: "tool_call", detail: { type: "edit", filePath: "a.ts" } } },
    { item: { type: "assistant_message", text: "done" } },
    { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "TOKEN=sk-abcdefghijklmnopqrstu node x.js", exitCode: 0 } } },
  ]);
  assert.deepEqual(ran.map((r) => [r.command.slice(0, 12), r.ok, r.note ?? null]), [["npm test", true, "18 passed"], ["npm run buil", false, null], ["TOKEN=[redac", true, null]]);
}

// ── The planner's draft, and the skeleton when none ──
{
  const base = S.skeleton("Appointment reminders by email and SMS, 24 h and 2 h before", "npm test", "Opus 5.5", false);
  assert.equal(base.milestones.length, 4);
  assert.equal(base.doneWhen[0].command, "npm test");
  assert.equal(base.limits[0].paths[0], "./");
  assert.ok(C.readContract({ ...base, at: "t" }), "the skeleton is a valid contract");
  const owners = { plan: "Opus 5.5", build: "Sonnet 5.5", review: "GPT-6.1" };
  const ok = S.draftFrom('```json\n{"goal":"Reminders","milestones":[{"text":"Read the code","kind":"plan"},{"text":"Build it","kind":"build","needs":[1],"files":["src/reminders/"],"minutes":8}],"doneWhen":[{"text":"Tests pass","by":"test","command":"npm test"},{"text":"x","by":"nobody"}],"limits":[{"kind":"folders","text":"Only src/","paths":["src/"]},{"kind":"folders","text":"No paths so dropped"},{"kind":"network","text":"Registries"}]}\n```', base, owners);
  assert.equal(ok.goal, "Reminders");
  assert.deepEqual(ok.milestones.map((m) => [m.owner, m.needs, m.minutes]), [["Opus 5.5", [], null], ["Sonnet 5.5", [0], 8]]);
  assert.deepEqual(ok.doneWhen.map((d) => d.by), ["test", "you"]);
  assert.deepEqual(ok.limits.map((l) => l.kind), ["folders", "network"], "a folders limit with no folders enforces nothing, so it is dropped");
  assert.equal(S.draftFrom("I couldn't read the repo", base, owners), null);
  assert.equal(S.draftFrom('{"milestones":[]}', base, owners), null);
  assert.equal(S.draftFrom("{not json", base, owners), null);
  assert.match(S.draftPrompt("Do the thing", "npm test"), /`npm test`/);
  assert.equal(S.vendorFromLabel("Opus 5.5"), "anthropic");
  assert.equal(S.vendorFromLabel("GPT-6 Astra"), "openai");
  assert.equal(S.vendorFromLabel("Gemini 3.5 Pro"), "google");
  assert.equal(S.vendorFromLabel("Mystery"), null);
}

// ── A milestone is reported, checked by another vendor, and a drift stops the mission ──
{
  const m = mission(dir);
  // Done needs evidence.
  const no = await m.contracts.milestone(m.paseo, m.agent(), { n: 1, status: "done" });
  assert.equal(no.isError, true);
  assert.equal(C.progressOf(m.meta()).ms[0].s, "run");
  // Out of range.
  assert.equal((await m.contracts.milestone(m.paseo, m.agent(), { n: 9, status: "start" })).isError, true);
  // Done with evidence goes to the checker, and the lead is told to carry on.
  const r = await m.contracts.milestone(m.paseo, m.agent(), { n: 1, status: "done", evidence: "npm test: 18 passed" });
  assert.match(r.text, /with the checker \(GPT-6\.1\)/);
  assert.equal(C.progressOf(m.meta()).ms[0].s, "check");
  await new Promise((r2) => setTimeout(r2, 30));
  const p = C.progressOf(m.meta());
  assert.deepEqual(p.ms.map((x) => x.s), ["done", "run", "wait"]);
  assert.equal(p.ms[0].v.v, "ok");
  assert.equal(m.verdicts[0].kind, "review");
  assert.equal(m.verdicts[0].prefer, "GPT-6.1", "the contract's checker is asked for by name");
  assert.deepEqual(m.verdicts[0].avoidVendors, ["anthropic"], "another vendor than the lead's");
  assert.match(m.verdicts[0].prompt, /Milestone 1/);
  // A card per finished milestone.
  assert.equal(m.log.appended.filter((a) => a.item.kind === "faro-milestone").length >= 1, true);
  // The next one ends in a drift: the mission stops, a drift card goes in, the agent is told to stop, and you hear about it.
  m.set(() => ({ verdict: "drift", text: "It opened src/billing/invoices.ts." }));
  await m.contracts.milestone(m.paseo, m.agent(), { n: 2, status: "done", evidence: "wrote the schedule" });
  await new Promise((r2) => setTimeout(r2, 30));
  const q = C.progressOf(m.meta());
  assert.equal(q.st, "drift");
  assert.equal(q.ms[1].s, "drift");
  const drift = C.readDrift(m.meta());
  assert.equal(drift.state, "open");
  assert.equal(drift.source, "checker");
  assert.equal(drift.did, "It opened src/billing/invoices.ts.");
  assert.equal(drift.milestone, 1);
  assert.equal(m.log.appended.some((a) => a.item.kind === "faro-drift" && a.item.data.at === drift.at), true);
  assert.equal(m.log.sends.length, 1);
  assert.match(m.log.sends[0].text, /^Stop\. /);
  assert.equal(m.log.sends[0].opts.activeTurnBehavior, "steer");
  assert.equal(m.alerts.length, 1);
  assert.equal(m.alerts[0].type, "question");
  assert.match(m.alerts[0].title, /off the plan/);
  assert.equal(R.waitsOnAnswer({ status: "idle", metadata: m.meta() }), true, "it waits in Needs you");
  // While it is paused, the lead's own calls are answered with "wait".
  assert.match((await m.contracts.milestone(m.paseo, m.agent(), { n: 2, status: "start" })).text, /paused on a drift/);
  // A turn Faro started (the stop) does not count as you answering; a plain message of yours does.
  await m.contracts.turnStarted(m.paseo, m.agent());
  assert.equal(C.readDrift(m.meta()).state, "open");
  await m.contracts.turnStarted(m.paseo, m.agent());
  assert.equal(C.readDrift(m.meta()).state, "back");
  assert.equal(C.progressOf(m.meta()).st, "run");
  assert.equal(R.waitsOnAnswer({ status: "idle", metadata: m.meta() }), false);
}

// ── Back to the plan, Allow X for this mission, Stop ──
{
  const make = async () => {
    const m = mission(dir);
    const c = contractIn();
    const hit = C.limitVerdict(c.limits, { file: join(dir, "src/billing/invoices.ts") }, dir);
    const d = C.driftFromHit(hit, 1, "2026-12-01T10:31:00Z");
    await m.agents.get("lead") && (m.agents.get("lead").metadata["faro.drift"] = d);
    m.agents.get("lead").metadata["faro.mission"] = { ...C.startProgress(c), st: "drift", ms: [{ s: "done" }, { s: "drift", v: { v: "drift", text: "x" } }, { s: "wait" }] };
    return m;
  };
  let m = await make();
  assert.equal((await m.contracts.driftAct(m.paseo, "lead", "back")).ok, true);
  assert.equal(C.readDrift(m.meta()).state, "back");
  assert.equal(C.progressOf(m.meta()).ms[1].s, "run");
  assert.equal(C.progressOf(m.meta()).st, "run");
  assert.match(m.log.sends[0].text, /^Back to the plan\./);
  assert.equal((await m.contracts.driftAct(m.paseo, "lead", "back")).ok, false, "answered once");
  // Allow: the limit gains an exception, the file is rewritten, the agent may carry on.
  m = await make();
  const allowed = await m.contracts.driftAct(m.paseo, "lead", "allow");
  assert.equal(allowed.ok, true);
  assert.equal(allowed.message, "Allowed src/billing/ for this mission.");
  const c2 = C.contractOf(m.meta());
  assert.deepEqual(c2.limits[0].except, ["src/billing/"]);
  assert.equal(C.limitVerdict(c2.limits, { file: join(dir, "src/billing/invoices.ts") }, dir), null);
  assert.match(readFileSync(join(dir, ".faro", "mission.md"), "utf8"), /except: src\/billing\//);
  assert.match(m.log.sends[0].text, /src\/billing\//);
  // Stop: the mission ends, and the agent is interrupted.
  m = await make();
  assert.equal((await m.contracts.driftAct(m.paseo, "lead", "stop")).message, "Stopped the mission.");
  assert.equal(C.progressOf(m.meta()).st, "stopped");
  assert.equal(m.log.sends[0].opts.activeTurnBehavior, "interrupt");
  assert.equal(C.readDrift(m.meta()).state, "stopped");
  // Nothing to answer.
  m = mission(dir);
  assert.equal((await m.contracts.driftAct(m.paseo, "lead", "back")).ok, false);
}

// ── Limits through the permission hook ──
{
  const m = mission(dir);
  const req = (detail, id = "r1") => ({ id, kind: "tool", name: "Bash", detail, actions: [{ id: "allow-once", behavior: "allow" }, { id: "deny-1", behavior: "deny" }] });
  // Inside the limits: untouched, so your own rules and Faro's other answers decide.
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), req({ type: "shell", command: "npm test", cwd: dir })), false);
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), req({ type: "edit", filePath: join(dir, "src/reminders/a.ts") })), false);
  assert.equal(m.log.responses.length, 0);
  // A push is refused, with a deny that says why, and the mission pauses on a drift card.
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), req({ type: "shell", command: "git push origin main", cwd: dir })), true);
  assert.equal(m.log.responses.length, 1);
  assert.equal(m.log.responses[0].requestId, "r1");
  assert.equal(m.log.responses[0].response.behavior, "deny");
  assert.equal(m.log.responses[0].response.selectedActionId, "deny-1");
  assert.match(m.log.responses[0].response.message, /Mission limit: No merge, no push/);
  const d = C.readDrift(m.meta());
  assert.equal(d.state, "open");
  assert.equal(d.source, "limit");
  assert.equal(d.did, "ran git push origin main");
  assert.equal(C.progressOf(m.meta()).st, "drift");
  assert.equal(m.alerts.length, 1);
  // A second one while it is open is refused too, but doesn't stack another card.
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), req({ type: "edit", filePath: join(dir, "src/billing/x.ts") }, "r2")), true);
  assert.equal(m.log.appended.filter((a) => a.item.kind === "faro-drift").length, 1);
  assert.equal(m.alerts.length, 1);
  // A question or a plan is never a limit's business.
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), { id: "q", kind: "question", detail: { type: "shell", command: "git push" } }), false);
  // A finished mission binds nothing.
  const done = mission(dir, { "faro.mission": { ...C.startProgress(contractIn()), st: "done" } });
  assert.equal(await done.contracts.enforce(done.paseo, done.agent(), req({ type: "shell", command: "git push", cwd: dir })), false);
  // Without "stop on drift" the agent is only told no.
  const soft = mission(dir, { "faro.contract": { ...contractIn(), stopOnDrift: false } });
  assert.equal(await soft.contracts.enforce(soft.paseo, soft.agent(), req({ type: "shell", command: "git push", cwd: dir })), true);
  assert.equal(C.readDrift(soft.meta()), null);
  assert.equal(soft.alerts.length, 0);
  // A thread a Captain delegated is held to its Captain's contract.
  const f = fake({ cap: { cwd: dir, metadata: { "faro.contract": contractIn(), "faro.mission": C.startProgress(contractIn()) } }, kid: { cwd: dir, metadata: { "faro.delegatedBy": "cap" } } });
  const cs = new S.Contracts({ values: async () => null, alert: async () => undefined });
  const kid = { id: "kid", cwd: dir, title: "thread", metadata: { "faro.delegatedBy": "cap" } };
  assert.equal(await cs.enforce(f.paseo, kid, req({ type: "shell", command: "git push", cwd: dir })), true);
  assert.equal(f.log.responses[0].id, "kid");
  assert.equal(C.readDrift(f.agents.get("cap").metadata).state, "open", "the drift lands on the Captain: it is the one you answer");
  // An agent with no mission is left alone.
  assert.equal(await cs.enforce(f.paseo, { id: "x", cwd: dir, metadata: {} }, req({ type: "shell", command: "git push", cwd: dir })), false);
}

// ── A drift on a running agent: its stop is a steer, which starts no turn, so your next message answers it ──
{
  const m = mission(dir);
  m.agents.get("lead").status = "running";
  const req = { id: "r9", kind: "tool", name: "Bash", detail: { type: "shell", command: "git push origin main", cwd: dir }, actions: [] };
  assert.equal(await m.contracts.enforce(m.paseo, m.agent(), req), true);
  assert.equal(C.readDrift(m.meta()).state, "open");
  assert.equal(m.log.sends[0].opts.activeTurnBehavior, "steer");
  await m.contracts.turnStarted(m.paseo, m.agent());
  assert.equal(C.readDrift(m.meta()).state, "back", "the first turn after a steer is yours");
}

// ── The evidence report: ask for proof, confirm what is yours ──
{
  const m = mission(dir);
  m.agents.get("lead").entries = [{ item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test", exitCode: 0, output: "18 passed" } } }];
  let items = await m.contracts.evidence(m.paseo, "lead");
  assert.deepEqual(items.map((x) => x.state), ["ok", "no", "you"]);
  assert.equal(items[0].detail, "npm test · 18 passed");
  const proof = await m.contracts.evidenceAct(m.paseo, "lead", "proof", 1);
  assert.equal(proof.message, "Asked for the proof.");
  assert.match(m.log.sends[0].text, /Prove this: "Every message has an opt-out"/);
  const yours = await m.contracts.evidenceAct(m.paseo, "lead", "confirm");
  assert.deepEqual(yours.items.map((x) => x.state), ["ok", "no", "ok"], "Confirm the rest settles only what is yours");
  const all = await m.contracts.evidenceAct(m.paseo, "lead", "confirm", undefined, true);
  assert.deepEqual(all.items.map((x) => x.state), ["ok", "ok", "ok"]);
  assert.equal((await m.contracts.evidenceAct(m.paseo, "lead", "proof", 9)).message, "Pick one to ask about.");
  // A draft PR is opened only from this tap, never from the default branch.
  const noBranch = await m.contracts.evidenceAct(m.paseo, "lead", "pr");
  assert.match(noBranch.message, /Not on a branch|switch/i);
}

// ── Questions that don't block ──
{
  const f = fake({ a1: { cwd: dir, status: "idle", metadata: {} } });
  let now = Date.parse("2026-12-01T10:00:00Z");
  const settings = { askMode: "go", askDefaultAfter: 5 };
  const asks = new A.Asks(async () => settings, () => now);
  const tool = (extra = {}) => ({
    questions: [
      { kind: "one", header: "Tone for the hero", options: [{ label: "Warm" }, { label: "Clinical" }], default: 0 },
      { kind: "many", header: "Which sections?", options: [{ label: "Hero" }, { label: "FAQ" }, { label: "Footer" }], default: [0, 2] },
      ...(extra.taste ? [{ kind: "one", header: "Which icons?", taste: true, options: [{ label: "Light", but: "But heavier" }, { label: "Lucide", but: "But one more set" }], lean: { option: 1 } }] : []),
    ],
  });
  const agent = { id: "a1", cwd: dir, metadata: {} };
  let r = await asks.ask(f.paseo, agent, tool());
  assert.match(r.text, /Keep working with the defaults/);
  let set = AS.readSet(f.agents.get("a1").metadata);
  assert.equal(set.st, "open");
  assert.equal(set.until, "2026-12-01T10:05:00.000Z");
  assert.equal(set.waits, false);
  assert.equal(AS.readTimer(f.agents.get("a1").metadata).set, true);
  assert.equal(f.log.appended.some((a) => a.item.kind === "faro-ask" && a.item.data.at === set.at), true);
  // You answer one, save, then send: the agent hears your answers, the clock stops.
  assert.equal((await asks.act(f.paseo, { agentId: "a1", at: set.at, action: "save", vals: [1, null] })).ok, true);
  assert.deepEqual(AS.readSet(f.agents.get("a1").metadata).vals, [1, null]);
  assert.equal((await asks.act(f.paseo, { agentId: "a1", at: "stale", action: "answer" })).ok, false, "an old card does nothing");
  const sent = await asks.act(f.paseo, { agentId: "a1", at: set.at, action: "answer", vals: [1, [0, 1]] });
  assert.equal(sent.message, "Answers sent.");
  assert.match(f.log.sends[0].text, /^The user answered your questions:\n1\. Tone for the hero: Clinical\n2\. Which sections\?: Hero, FAQ/);
  assert.equal(f.log.sends[0].opts.activeTurnBehavior, "steer");
  assert.equal(AS.readSet(f.agents.get("a1").metadata).st, "ans");
  assert.equal(AS.readTimer(f.agents.get("a1").metadata), null);
  // Change answers: reopen, then send again: it is told they changed.
  assert.equal((await asks.act(f.paseo, { agentId: "a1", at: set.at, action: "reopen" })).ok, true);
  assert.equal(AS.readSet(f.agents.get("a1").metadata).st, "open");
  await asks.act(f.paseo, { agentId: "a1", at: set.at, action: "answer", vals: [0, [0]] });
  assert.match(f.log.sends[1].text, /^The user changed their answers/);
  // The clock: it runs out, the defaults stand.
  const g = fake({ a2: { cwd: dir, status: "running", metadata: {} } });
  const asks2 = new A.Asks(async () => settings, () => now);
  await asks2.ask(g.paseo, { id: "a2", metadata: {} }, tool());
  assert.equal(await asks2.tick(g.paseo), 0, "not yet");
  now += 6 * 60_000;
  assert.equal(await asks2.tick(g.paseo), 1);
  assert.equal(AS.readSet(g.agents.get("a2").metadata).st, "def");
  assert.match(g.log.sends[0].text, /^The user didn't answer in time, so your defaults stand:/);
  assert.equal(await asks2.tick(g.paseo), 0, "once");
  // A taste call, or a question about something irreversible, never defaults.
  const h = fake({ a3: { cwd: dir, status: "idle", metadata: {} } });
  const asks3 = new A.Asks(async () => settings, () => now);
  r = await asks3.ask(h.paseo, { id: "a3", metadata: {} }, tool({ taste: true }));
  assert.match(r.text, /One is the user's call/);
  now += 6 * 60_000;
  assert.equal(await asks3.tick(h.paseo), 0);
  assert.equal(AS.readSet(h.agents.get("a3").metadata).st, "open");
  assert.equal(AS.readTimer(h.agents.get("a3").metadata), null, "the dead clock is cleared");
  // Answering the taste call records whether you chose before seeing its lean.
  const tset = AS.readSet(h.agents.get("a3").metadata);
  await asks3.act(h.paseo, { agentId: "a3", at: tset.at, action: "answer", vals: [0, [0], 0], before: false });
  assert.deepEqual(h.agents.get("a3").metadata["faro.ask.decided"], { at: tset.at, before: false });
  assert.match(h.log.sends[0].text, /3\. Which icons\?: Light/);
  // "Wait" (today's behaviour): no clock, the agent is told to stop.
  const w = fake({ a4: { cwd: dir, status: "idle", metadata: {} } });
  const asks4 = new A.Asks(async () => ({ askMode: "wait", askDefaultAfter: 5 }), () => now);
  r = await asks4.ask(w.paseo, { id: "a4", metadata: {} }, tool());
  assert.match(r.text, /Stop here and wait/);
  assert.equal(AS.readSet(w.agents.get("a4").metadata).until, null);
  now += 60 * 60_000;
  assert.equal(await asks4.tick(w.paseo), 0);
  // A setting turned back to wait cancels a running clock.
  let mode = "go";
  const x = fake({ a5: { cwd: dir, status: "idle", metadata: {} } });
  const asks5 = new A.Asks(async () => ({ askMode: mode, askDefaultAfter: 2 }), () => now);
  await asks5.ask(x.paseo, { id: "a5", metadata: {} }, tool());
  mode = "wait";
  now += 3 * 60_000;
  assert.equal(await asks5.tick(x.paseo), 0);
  assert.equal(AS.readSet(x.agents.get("a5").metadata).st, "open");
  // Nothing valid to ask: told so.
  assert.equal((await asks5.ask(x.paseo, { id: "a5", metadata: {} }, { questions: [{ kind: "one", header: "Only one option", options: [{ label: "x" }] }] })).isError, true);
}

// ── A lettered question's default ──
{
  const f = fake({ a1: { cwd: dir, status: "idle", metadata: {} } });
  let now = Date.parse("2026-12-01T10:00:00Z");
  const settings = { askMode: "go", askDefaultAfter: 2 };
  const asks = new A.Asks(async () => settings, () => now);
  const setRecap = (text) => (f.agents.get("a1").metadata["faro.recap"] = R.recapOf(text, "a1", null, "2026-12-01T10:00:00Z"));
  setRecap("Which database?\n\nA) Postgres\nB) SQLite (recommended)");
  assert.equal(await asks.armChoices(f.paseo, "a1"), true);
  const timer = AS.readTimer(f.agents.get("a1").metadata);
  assert.equal(timer.letter, "B");
  assert.equal(timer.until, "2026-12-01T10:02:00.000Z");
  assert.equal(await asks.armChoices(f.paseo, "a1"), true, "once per question");
  now += 3 * 60_000;
  assert.equal(await asks.tick(f.paseo), 1);
  assert.equal(f.log.sends[0].text, "B) SQLite (the default: the user didn't answer in time)");
  // "Keep the defaults now" sends it at once; an irreversible question refuses.
  const g = fake({ a1: { cwd: dir, status: "idle", metadata: {} } });
  const asks2 = new A.Asks(async () => settings, () => now);
  g.agents.get("a1").metadata["faro.recap"] = R.recapOf("Which database?\n\nA) Postgres\nB) SQLite (recommended)", "a1", null, "2026-12-01T10:05:00Z");
  assert.equal((await asks2.act(g.paseo, { agentId: "a1", at: "2026-12-01T10:05:00Z", action: "keep" })).message, "Went with B.");
  assert.equal(g.log.sends[0].text, "B) SQLite (the default)");
  g.agents.get("a1").metadata["faro.recap"] = R.recapOf("Run the migration now?\n\nA) Yes\nB) Later (recommended)", "a1", null, "2026-12-01T10:06:00Z");
  assert.equal((await asks2.act(g.paseo, { agentId: "a1", at: "2026-12-01T10:06:00Z", action: "keep" })).ok, false);
  assert.equal(await asks2.armChoices(g.paseo, "a1"), false, "no clock for a question that always waits");
  // A taste call and a plain question with "wait" start none.
  g.agents.get("a1").metadata["faro.recap"] = R.recapOf("Which tone? (your call)\n\nA) Warm. But soft\nB) Cold. But stiff", "a1", null, "2026-12-01T10:07:00Z");
  assert.equal(await asks2.armChoices(g.paseo, "a1"), false);
  const w = new A.Asks(async () => ({ askMode: "wait", askDefaultAfter: 2 }), () => now);
  g.agents.get("a1").metadata["faro.recap"] = R.recapOf("Which database?\n\nA) Postgres\nB) SQLite", "a1", null, "2026-12-01T10:08:00Z");
  assert.equal(await w.armChoices(g.paseo, "a1"), false);
}

// ── The critic before Auto-Run ──
{
  const cwd = mkdtempSync(join(tmpdir(), "faro-critic-"));
  mkdirSync(join(cwd, ".faro"));
  const plan = "# Plan\n- [ ] Split the form\n- [ ] Keep the draft in localStorage\n- [ ] Add a progress bar\n";
  writeFileSync(join(cwd, ".faro", "plan.md"), plan);
  const f = fake();
  const reply = JSON.stringify({ notes: [{ k: "risk", text: "Plain-text patient data.", fix: "Keep the draft on the server", step: 2 }, { k: "gap", text: "No test for Back.", fix: "Test Back keeps the signature", add: true }, { k: "ok", text: "Order holds." }], why: ["Read as a reviewer."] });
  const calls = [];
  let started = 0;
  const critics = new K.Critics({
    values: async () => ({}),
    helper: async (_p, _v, run) => {
      calls.push(run);
      return { text: reply, label: "GPT-6.1", error: null };
    },
    startAutorun: async () => {
      started++;
    },
    vendorOf: async () => ["anthropic"],
  });
  assert.equal((await critics.view(cwd)).state, "none");
  const view = await critics.run(f.paseo, cwd, "ws");
  assert.equal(view.state, "done");
  assert.equal(view.who, "GPT-6.1");
  assert.deepEqual(view.notes.map((n) => n.k), ["risk", "gap", "ok"]);
  assert.equal(calls[0].kind, "review");
  assert.deepEqual(calls[0].avoidVendors, ["anthropic"]);
  assert.match(calls[0].prompt, /3 steps/);
  // The gate holds the run while a risk is open, and says how many.
  const held = await critics.gate(f.paseo, cwd, "ws");
  assert.equal(held.proceed, false);
  assert.equal(held.message, "Auto-Run waits: 1 risk is still open. Apply the fix or run as is.");
  assert.equal((await critics.view(cwd)).gate, true);
  assert.equal(calls.length, 1, "the same plan is not read twice");
  // Apply rewrites the step in the plan and tags it; the gate opens.
  const applied = await critics.resolve(cwd, 0, "apply");
  assert.equal(applied.notes[0].a, 1);
  assert.match(readFileSync(join(cwd, ".faro", "plan.md"), "utf8"), /- \[ \] Keep the draft on the server/);
  assert.deepEqual(critics.edited(cwd), { 1: "chg" });
  assert.equal(applied.gate, false);
  assert.equal(P.openRisks(applied.notes), 0);
  assert.equal((await critics.gate(f.paseo, cwd, "ws")).proceed, true);
  // Ignore marks it; adding a step appends it and tags it.
  const added = await critics.resolve(cwd, 1, "apply");
  assert.match(readFileSync(join(cwd, ".faro", "plan.md"), "utf8"), /- \[ \] Add a progress bar\n- \[ \] Test Back keeps the signature/);
  assert.deepEqual(critics.edited(cwd), { 1: "chg", 3: "add" });
  assert.equal(added.notes[1].a, 1);
  // A note applied to a plan you edited by hand since is refused.
  writeFileSync(join(cwd, ".faro", "plan.md"), readFileSync(join(cwd, ".faro", "plan.md"), "utf8") + "- [ ] One more\n");
  assert.equal((await critics.view(cwd)).state, "none", "notes about an old plan are not shown for a new one");
  // Run as is starts Auto-Run without asking again; Apply and run applies the risks first.
  writeFileSync(join(cwd, ".faro", "plan.md"), plan);
  await critics.run(f.paseo, cwd, "ws");
  assert.equal((await critics.gate(f.paseo, cwd, "ws")).proceed, false);
  await critics.release(f.paseo, cwd, "ws", false);
  assert.equal(started, 1);
  assert.equal((await critics.view(cwd)).gate, false);
  assert.match(readFileSync(join(cwd, ".faro", "plan.md"), "utf8"), /localStorage/, "Run as is changes nothing");
  writeFileSync(join(cwd, ".faro", "plan.md"), plan);
  await critics.run(f.paseo, cwd, "ws");
  await critics.release(f.paseo, cwd, "ws", true);
  assert.equal(started, 2);
  assert.match(readFileSync(join(cwd, ".faro", "plan.md"), "utf8"), /Keep the draft on the server/);
  // A critic that can't run never blocks Auto-Run.
  const broken = new K.Critics({ values: async () => ({}), helper: async () => ({ text: null, label: null, error: "No model has quota for a helper right now." }), startAutorun: async () => undefined });
  writeFileSync(join(cwd, ".faro", "plan.md"), plan + "- [ ] four\n");
  const ok = await broken.gate(f.paseo, cwd, "ws");
  assert.equal(ok.proceed, true);
  assert.match(ok.message, /couldn't read the plan/);
  // No plan, no critic.
  await assert.rejects(() => critics.run(f.paseo, mkdtempSync(join(tmpdir(), "faro-none-")), null), /no plan/i);
  assert.match(P.criticPrompt(plan), /unattended/);
}

// ── Auto-Run asks the critic before its first step, and an open risk holds it ──
{
  const { AutoRun } = await load("/server/autorun.ts");
  const cwd = mkdtempSync(join(tmpdir(), "faro-autorun-"));
  mkdirSync(join(cwd, ".faro"));
  writeFileSync(join(cwd, ".faro", "plan.md"), "- [x] already done\n");
  const notes = [];
  const run = new AutoRun(async (n) => {
    notes.push(n);
  });
  const f = fake();
  // Held: nothing starts, the run says why and you are told.
  let asked = 0;
  run.setGate(async () => {
    asked++;
    return { proceed: false, message: "Auto-Run waits: 1 risk is still open. Apply the fix or run as is." };
  });
  await run.loop(f.paseo, {}, cwd, "ws", "npm test", 0, true);
  assert.equal(asked, 1);
  assert.equal(f.log.created.length, 0);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, "Auto-Run waits on the critic");
  assert.match(notes[0].body, /1 risk is still open/);
  // Not gated (the setting is off, or you already answered the critic): the gate isn't asked.
  asked = 0;
  notes.length = 0;
  await run.loop(f.paseo, {}, cwd, "ws", "npm test", 0, false);
  assert.equal(asked, 0);
  assert.equal(notes[0].title, "Auto-Run finished", "the plan has nothing left, so it simply finishes");
  // Gated, and clear: it goes ahead.
  run.setGate(async () => ({ proceed: true, message: null }));
  notes.length = 0;
  await run.loop(f.paseo, {}, cwd, "ws", "npm test", 0, true);
  assert.equal(notes[0].title, "Auto-Run finished");
}

// ── A helper is hidden, read-only by role, and archived ──
{
  const f = fake();
  const out = await K.runHelper(f.paseo, {}, { cwd: dir, workspaceId: "ws", prompt: "Read this", title: "Critic · reading", kind: "review", avoidVendors: ["anthropic"] });
  assert.equal(out.error, null);
  assert.equal(f.log.created.length, 1);
  assert.equal(f.log.created[0].background, true);
  assert.equal(f.log.created[0].metadata["faro.role"], "critic", "the create hook starts a critic read-only");
  assert.equal(f.log.created[0].metadata["faro.helper"], true);
  assert.equal(f.log.created[0].labels, undefined, "no role label: the Critic's own reply format must not apply");
  assert.match(out.label, /Codex/, "another vendor than the one to avoid");
  assert.deepEqual(f.log.archived, ["new1"]);
  // A failed helper still archives, and never throws.
  const g = fake();
  g.paseo.agents.ref = (id) => ({ ...fake().paseo.agents.ref(id), archive: async () => g.log.archived.push(id), waitForFinish: async () => ({ status: "timeout" }) });
  const bad = await K.runHelper(g.paseo, {}, { cwd: dir, prompt: "x", title: "t", kind: "review" });
  assert.match(bad.error, /took too long/);
  assert.deepEqual(g.log.archived, ["new1"]);
}

// ── Building in parallel: the plain pieces, and merging on a real repository ──
{
  assert.equal(B.slug("Patient intake in 3 steps!"), "patient-intake-in-3-steps");
  assert.equal(B.slug("   "), "plan");
  const steps = P.planSteps("- [ ] Schemas (files: src/schemas/)\n- [ ] Draft (files: src/draft.ts)\n- [ ] Progress bar (needs: 1, 2)\n");
  assert.match(B.buildPrompt("# plan", steps[0], "npm test"), /Work in: src\/schemas\//);
  assert.match(B.buildPrompt("# plan", steps[2], "npm test"), /Commit nothing/);
  const parts = B.wavePrs(steps, [{ wave: 1, steps: [0, 1] }, { wave: 2, steps: [2] }], "intake", "main");
  assert.deepEqual(parts.map((p) => [p.branch, p.base]), [["faro/intake/wave-1", "main"], ["faro/intake/wave-2", "faro/intake/wave-1"]]);
  assert.equal(parts[0].title, "Wave 1 of 2: Schemas; Draft");
  assert.match(parts[1].body, /Stacked on `faro\/intake\/wave-1`/);
  assert.equal(B.wavePrs(steps, [{ wave: 1, steps: [0] }], "x", "main")[0].title, "Schemas", "one wave is just the work");
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const repo = mkdtempSync(join(tmpdir(), "faro-merge-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "checkout", "-qb", "step1");
  writeFileSync(join(repo, "b.txt"), "b\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "b");
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-qb", "step2");
  writeFileSync(join(repo, "a.txt"), "two\n");
  git(repo, "commit", "-qam", "a2");
  git(repo, "checkout", "-q", "main");
  git(repo, "checkout", "-qb", "step3");
  writeFileSync(join(repo, "a.txt"), "three\n");
  git(repo, "commit", "-qam", "a3");
  git(repo, "checkout", "-q", "main");
  const first = await B.mergeBranch(repo, "step1", "Build: step 1");
  assert.equal(first.ok, true);
  assert.equal(git(repo, "log", "-1", "--format=%s"), "Build: step 1");
  const second = await B.mergeBranch(repo, "step2", "Build: step 2");
  assert.equal(second.ok, true);
  // Two steps that edit the same line: the second conflicts, the merge is undone, the tree is clean.
  const third = await B.mergeBranch(repo, "step3", "Build: step 3");
  assert.equal(third.ok, false);
  assert.match(third.conflict, /a\.txt/);
  assert.equal(git(repo, "status", "--porcelain"), "", "a conflict leaves nothing half-merged");
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8").trim(), "two");
  assert.equal(await B.currentBranch(repo), "main");
}

// ── Contract cleanup: a base snapshot and nudge marks do not outlive their mission ──
{
  const repo = mkdtempSync(join(tmpdir(), "faro-contract-repo-"));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");

  // A milestone's start snapshots the tree; forgetting the agent releases that snapshot.
  // Milestone 1 already runs in a fresh progress, so start the waiting one (2).
  const m = mission(repo);
  await m.contracts.milestone(m.paseo, m.agent(), { n: 2, status: "start" });
  assert.equal(m.contracts.bases.size, 1, "starting a milestone keeps its base for the checker");
  assert.equal(m.contracts.called.size, 1);
  m.contracts.forget("lead");
  assert.equal(m.contracts.bases.size, 0);
  assert.equal(m.contracts.called.size, 0);
  assert.equal(m.contracts.nudged.size, 0);
  assert.equal(m.contracts.own.size, 0);
  assert.equal(m.contracts.chains.size, 0);

  // Without a checker the milestone ends at once: its base must not stay in memory.
  const c = { ...contractIn(), checker: null, checkEach: false };
  const f = fake({ lead: { cwd: repo, title: "Mission", status: "idle", metadata: { "faro.contract": c, "faro.mission": C.startProgress(c, "t0") } } });
  const cs = new S.Contracts({ values: async () => ({}), alert: async () => undefined, now: () => Date.parse("2026-12-01T10:30:00Z") });
  const agent = () => ({ id: "lead", cwd: repo, title: "Mission", workspaceId: "ws", metadata: f.agents.get("lead").metadata });
  await cs.milestone(f.paseo, agent(), { n: 2, status: "start" });
  assert.equal(cs.bases.size, 1);
  await cs.milestone(f.paseo, agent(), { n: 2, status: "done", evidence: "read it" });
  assert.equal(cs.bases.size, 0, "a milestone done without a checker drops its base");
  assert.equal(C.progressOf(f.agents.get("lead").metadata).ms[1].s, "done");

  // A checker that answers after the thread was archived writes nothing and releases the agent's marks.
  const late = mission(repo);
  const check = C.startProgress(contractIn(), "t0");
  check.ms[0] = { s: "check" };
  late.agents.get("lead").metadata["faro.mission"] = check;
  late.agents.get("lead").archivedAt = "2026-12-01T10:31:00Z";
  await late.contracts.settle(late.paseo, late.agent(), 0, { v: "ok", text: "fine" });
  assert.equal(C.progressOf(late.meta()).ms[0].s, "check", "an archived agent gets no verdict");
  assert.equal(late.log.appended.length, 0);
  assert.equal(late.contracts.bases.size, 0);
  assert.equal(late.contracts.chains.size, 0);

  // A one-milestone mission settles and releases its per-agent state (not only when archived).
  const one = C.readContract({ ...contractIn(), checker: null, checkEach: false, milestones: [{ text: "Only one" }], doneWhen: [{ text: "You read it", by: "you" }] });
  const g = fake({ lead: { cwd: repo, title: "Mission", status: "idle", metadata: { "faro.contract": one, "faro.mission": C.startProgress(one, "t0") } } });
  const alerts = [];
  const settled = new S.Contracts({ values: async () => ({}), alert: async (_p, a, note) => alerts.push({ agent: a.id, ...note }), now: () => Date.parse("2026-12-01T10:30:00Z") });
  const lead = () => ({ id: "lead", cwd: repo, title: "Mission", workspaceId: "ws", metadata: g.agents.get("lead").metadata });
  await settled.milestone(g.paseo, lead(), { n: 1, status: "start" });
  await settled.milestone(g.paseo, lead(), { n: 1, status: "done", evidence: "read it" });
  for (let i = 0; i < 20 && !g.agents.get("lead").metadata["faro.mission.evidence"]; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(C.progressOf(g.agents.get("lead").metadata).st, "done");
  assert.ok(g.agents.get("lead").metadata["faro.mission.evidence"]);
  assert.equal(alerts.length, 1);
  assert.equal(settled.bases.size, 0);
  assert.equal(settled.called.size, 0);
  assert.equal(settled.nudged.size, 0);
  assert.equal(settled.own.size, 0);
  assert.equal(settled.finishing.size, 0);
  assert.equal(settled.chains.size, 0);
}

// ── A confirmation tap and the final evidence report share the agent's chain ──
{
  const m = mission(dir);
  // The report's `check` is written while Confirm is reading its items: the tap must keep it.
  const baseRef = m.paseo.agents.ref;
  let injected = false;
  m.paseo.agents.ref = (id) => {
    const handle = baseRef(id);
    if (id === "lead") {
      const refetch = handle.timeline.refetch.bind(handle.timeline);
      handle.timeline.refetch = async (...args) => {
        if (!injected) {
          injected = true;
          m.agents.get("lead").metadata["faro.mission.evidence"] = { at: "report", check: { ok: true, command: "npm test", at: "t" }, confirmed: [] };
        }
        return refetch(...args);
      };
    }
    return handle;
  };
  const result = await m.contracts.evidenceAct(m.paseo, "lead", "confirm");
  const stored = m.meta()["faro.mission.evidence"];
  assert.equal(stored.check.command, "npm test", "Confirm never drops the report's check");
  assert.deepEqual(stored.confirmed, [2]);
  assert.equal(result.items[2].state, "ok");
  assert.equal((await m.contracts.evidenceAct(m.paseo, "lead", "confirm", 9)).message, "Pick one to confirm.");
}

// ── The decision model: transient retries, a bounded timeout and a clean malformed-JSON fallback ──
{
  const savedFetch = globalThis.fetch;
  const savedError = console.error;
  const savedKey = process.env.OPENCODE_API_KEY;
  const calls = [];
  const reply = (choice, confidence) => () => new Response(JSON.stringify({ answers: { kind: { type: "choice", choice, confidence } } }), { status: 200 });
  console.error = () => undefined;
  process.env.OPENCODE_API_KEY = "sk-contract-test";
  try {
    D.resetDecider();
    let replies = [() => new Response("busy", { status: 429 }), () => new Response("down", { status: 500 }), reply("ui", 0.9)];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return replies.shift()();
    };
    let d = await D.decideKind("Arregla el layout del botón de guardar", { routeDecider: "go" });
    assert.equal(calls.length, 3, "429 and 5xx are retried");
    assert.deepEqual([d.by, d.kind], ["go", "ui"], "the third answer is used");

    D.resetDecider();
    let malformed = 0;
    globalThis.fetch = async () => {
      malformed++;
      return new Response("this is not JSON", { status: 200 });
    };
    d = await D.decideKind("Arregla el layout de la pantalla de ajustes", { routeDecider: "go" });
    assert.equal(d.by, "rules", "malformed JSON falls back to the rules");
    assert.equal(malformed, 1, "a malformed answer is not retried as an outage");

    let good = 0;
    globalThis.fetch = async () => {
      good++;
      return reply("debug", 0.9)();
    };
    d = await D.decideKind("Otra tarea distinta sin palabras clave conocidas por las reglas", { routeDecider: "go" });
    assert.deepEqual([d.by, d.kind, good], ["go", "debug", 1], "malformed JSON does not trigger the ten-minute backoff");
  } finally {
    globalThis.fetch = savedFetch;
    console.error = savedError;
    if (savedKey === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = savedKey;
  }
}

// ── Arena: an archived candidate is final, and a corrupt size cannot hold it open forever ──
{
  const swarmMeta = (id, size) => ({ "faro.swarm.id": id, "faro.swarm.size": size, "faro.swarm.root": "C:/nope/repo", "faro.swarm.prompt": "task" });
  const cand = (id, size, swarm = "sw-regress") => ({ id, cwd: "C:/nope/wt-" + id, provider: "claude", metadata: swarmMeta(swarm, size) });
  const ar = new AR.Arenas();
  const arena = ar.track(cand("a", "3"));
  ar.track(cand("b", "3"));
  ar.track(cand("c", "3"));
  ar.finish(cand("b", "3"), false);
  assert.equal(await ar.forget(null, "b"), null, "one archived candidate does not settle an arena with work left");
  assert.equal(arena.candidates.get("b").state, "archived", "archiving a finished candidate drops it from the comparison too");
  assert.equal(await ar.forget(null, "a"), null, "one archived candidate does not settle an arena with work left");
  ar.track(cand("a", "3"), "done");
  assert.equal(arena.candidates.get("a").state, "archived", "a late finish hook does not undo the archive");
  const done = ar.finish(cand("c", "3"), false);
  assert.ok(done);
  assert.equal(done.candidates.get("a").state, "archived");

  const bad = new AR.Arenas();
  bad.track(cand("x", "Infinity", "sw-bad-size"));
  assert.equal(bad.finish(cand("x", "Infinity", "sw-bad-size"), false), null);
  const two = bad.finish(cand("y", "Infinity", "sw-bad-size"), false);
  assert.ok(two, "a non-finite arena size falls back to two, not Infinity");
}

// ── Reviewer: concurrent starts, a path outside the project, and archival ──
{
  RV.resetReviews();
  const rdir = mkdtempSync(join(tmpdir(), "faro-rev-race-"));
  writeFileSync(join(rdir, "a.ts"), "one\n");
  let release;
  const gate = new Promise((r) => (release = r));
  const spawned = [];
  const archived = [];
  const reviewer = new RV.Reviewer({
    route: async () => ({ config: {}, label: "GPT-6.1", vendor: "openai" }),
    material: async () => {
      await gate;
      return { branch: "b", head: "h".repeat(40), files: [{ status: "M", path: "a.ts" }], diff: "", cut: false };
    },
    spawn: async () => {
      spawned.push(1);
      return "RACE1";
    },
    finish: async () => ({ text: "not a review", error: null }),
    archive: async (id) => void archived.push(id),
    now: () => Date.now(),
  });
  const first = reviewer.start(rdir, { leadVendor: null });
  await new Promise((r) => setImmediate(r));
  await assert.rejects(reviewer.start(rdir, { leadVendor: null }), /already running/);
  release();
  const run = await first;
  await run.done;
  assert.equal(spawned.length, 1, "a second Start before the first material read spawned no reviewer");
  assert.deepEqual(archived, ["RACE1"]);

  const outside = join(tmpdir(), `faro-outside-${process.pid}-${Date.now()}.txt`);
  writeFileSync(outside, "TOPSECRET\n");
  try {
    assert.deepEqual(await RV.excerptOf(rdir, "../" + basename(outside), 1), [], "a model-supplied ../ does not read outside the project");
    assert.deepEqual(await RV.excerptOf(rdir, outside, 1), []);
  } finally {
    unlinkSync(outside);
  }
  RV.resetReviews();
}

// ── Spend: a backwards clock or a NaN timestamp never poisons the day's totals ──
{
  const spend = new SP.Spend();
  const noon = Date.parse("2026-12-01T12:00:00Z");
  const earlier = Date.parse("2026-12-01T10:00:00Z");
  spend.turnStarted("back", noon);
  spend.turnEnded({ id: "back", cwd: "C:\\work\\proj" }, earlier);
  const rows = spend.rows(1, earlier);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].turns, rows[0].minutes], [1, 0], "a clock that moved back cannot subtract minutes");
  // A NaN end time used to reach `new Date(NaN).toISOString()` and throw.
  assert.equal(spend.turnEnded({ id: "nan", cwd: "C:\\work\\proj" }, NaN), 1);
  assert.equal(spend.rows(1).every((r) => Number.isFinite(r.turns) && Number.isFinite(r.minutes)), true);
  assert.equal(spend.rows(1, NaN).every((r) => Number.isFinite(r.turns) && Number.isFinite(r.minutes)), true);
}

console.log("contract-server: ok");
