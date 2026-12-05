import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Limits, paidRefusal } = await load("/server/limits.ts");
const Fleet = await load("/server/fleet.ts");
const Contracts = await load("/shared/contracts.ts");
const { billingOf } = await load("/shared/billing.ts");

const model = (id, label, thinkingOptions = [], extra = {}) => ({ id, label, thinkingOptions: thinkingOptions.map((x) => ({ id: x })), ...extra });
const SONNET = model("claude-sonnet-5-5", "Sonnet 5.5", ["low", "high"], { isDefault: true });
const snapshot = (codexModel = model("gpt-6.1", "GPT-6.1", ["high"], { isDefault: true })) => [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [SONNET] },
  { provider: "claude-work", label: "Claude Work", status: "ready", enabled: true, models: [SONNET] },
  { provider: "claude-api", label: "Claude API", status: "ready", enabled: true, models: [SONNET] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [codexModel] },
];
const NOW = Date.now();
const win = (pct) => ({ id: "five_hour", label: "5-hour", remainingPct: pct, resetsAt: new Date(NOW + 3 * 3600_000).toISOString(), durationSeconds: 18000 });
const usage = (codexPct) => [
  { providerId: "claude", displayName: "Claude", status: "available", planLabel: "Max", windows: [win(0)] },
  { providerId: "claude-work", displayName: "Claude Work", status: "available", planLabel: "Max", windows: [win(62)] },
  { providerId: "claude-api", displayName: "Claude API", status: "available", planLabel: null, windows: [], balances: [{ id: "usd", label: "Balance", unit: "usd", used: 3.6, remaining: 1.4, limit: 5 }] },
  { providerId: "codex", displayName: "Codex", status: "available", planLabel: "Plus", windows: [win(codexPct)] },
];

function fakePaseo({ codexModel, codexPct = 88 } = {}) {
  const log = { created: [], appended: [], meta: [], sends: [] };
  const agent = {
    id: "a1",
    workspaceId: "w1",
    cwd: "/nonexistent-faro-test",
    provider: "claude",
    title: "Translate emails",
    metadata: { "faro.route.kind": "build" },
    model: "claude-sonnet-5-5",
    currentModeId: null,
    status: "idle",
  };
  const snap = snapshot(codexModel);
  const paseo = {
    providers: { snapshot: async () => ({ entries: snap }), waitForReady: async () => ({ entries: snap }), listUsage: async () => ({ providers: usage(codexPct) }) },
    config: { get: async () => ({ config: { pluginsEnabled: true, plugins: {} } }) },
    agents: {
      list: async () => ({ entries: [{ agent: { id: "a1", provider: "claude", status: "idle" } }], pageInfo: { hasMore: false } }),
      create: async (options) => {
        log.created.push(options);
        return { id: "child-1" };
      },
      ref: (id) => ({
        refresh: async () => null,
        current: () => (id === "a1" ? agent : null),
        setMetadata: async (patch) => void log.meta.push({ id, patch }),
        send: async (text) => void log.sends.push({ id, text }),
        timeline: {
          append: async (item) => void log.appended.push({ id, item }),
          refetch: async () => ({ entries: [{ item: { type: "user_message", text: "Translate 12 emails to Spanish" } }, { item: { type: "assistant_message", text: "7 of 12 are done" } }], hasOlder: false }),
        },
      }),
    },
    workspaces: {
      ref: (workspaceId) => ({
        agents: {
          create: async (options) => {
            log.created.push({ ...options, workspaceId });
            return { id: "child-1" };
          },
        },
      }),
    },
  };
  return { paseo, log, agent };
}

const settings = (extra = {}) =>
  Contracts.faroSettings.schema.parse({
    accounts: [
      { provider: "claude", name: "Personal", kind: "plan" },
      { provider: "claude-work", name: "Work", kind: "plan" },
      { provider: "claude-api", name: "API credits", kind: "credits" },
    ],
    ...extra,
  });

const asAgent = (a) => ({ id: a.id, workspaceId: a.workspaceId, cwd: a.cwd, provider: a.provider, title: a.title, metadata: a.metadata, model: a.model, parentAgentId: null, labels: null, modeId: null });
const QUOTA = "You've hit your usage limit. Try again at 4:20 PM.";
const quiet = async (fn) => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.error = was;
  }
};
const ASTRA = model("gpt-6.1-astra", "GPT-6.1 Astra", ["high"], { isDefault: true });

test("the pure rule: nothing bills extra on its own, a tap is needed when Settings ask, never is never", () => {
  const astra = billingOf({ provider: "codex", model: "gpt-6.1-astra", modelLabel: "GPT-6.1 Astra", tier: "ultra" });
  const plan = billingOf({ provider: "codex", model: "gpt-6.1", modelLabel: "GPT-6.1", tier: "max" });
  assert.equal(astra, "extra");
  assert.equal(plan, "plan");
  // A plan lane is never held up by this rule.
  for (const policy of ["ask", "never", "allowed"]) for (const automatic of [true, false]) assert.equal(paidRefusal(plan, policy, automatic, false), null);
  // Unattended: only Allowed.
  assert.match(paidRefusal(astra, "ask", true, true), /only when Paid credits is Allowed/);
  assert.equal(paidRefusal(astra, "allowed", true, false), null);
  assert.match(paidRefusal(astra, "never", true, true), /off in Settings/);
  // A tap: confirmed when Settings ask, no extra step when Allowed, refused when never.
  assert.match(paidRefusal(astra, "ask", false, false), /needs your tap first/);
  assert.equal(paidRefusal(astra, "ask", false, true), null);
  assert.equal(paidRefusal(astra, "allowed", false, false), null);
  assert.match(paidRefusal(astra, "never", false, true), /off in Settings/);
  assert.match(paidRefusal("per-use", "ask", false, false), /needs your tap/, "per-token lanes bill money too");
  assert.equal(paidRefusal(null, "ask", true, false), null, "a lane Faro can't classify is not blocked");
});

test("a limit goes to your other account of the same vendor first, before another vendor", async () => {
  const { paseo, log } = fakePaseo();
  await Fleet.readFleet(paseo, true);
  const notes = [];
  const logged = [];
  const limits = new Limits(async (n) => void notes.push(n));
  limits.afterHandoff = (info) => void logged.push(info);
  await quiet(() => limits.onLimit(paseo, asAgent(paseo.agents.ref("a1").current()), QUOTA, settings({ otherAccounts: "own", autoHandoff: "all" })));
  assert.equal(log.created.length, 1, "one thread, not two");
  assert.equal(log.created[0].config.provider, "claude-work/claude-sonnet-5-5", "the other account, not Codex");
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /Continued on Work · Sonnet 5\.5 on its own\./);
  assert.equal(notes[0].agentId, "child-1");
  assert.equal(logged.length, 1, "the switch is logged");
  assert.equal(logged[0].childId, "child-1");
  assert.equal(logged[0].automatic, true);
  // Ask me (the default): nothing moves on its own, and the card carries on as before.
  const second = fakePaseo();
  await Fleet.readFleet(second.paseo, true);
  const asked = [];
  await quiet(() => new Limits(async (n) => void asked.push(n)).onLimit(second.paseo, asAgent(second.agent), QUOTA, settings({ autoHandoff: "off" })));
  assert.equal(second.log.created.length, 0);
  assert.equal(asked.length, 1);
  assert.equal(second.log.appended.filter((x) => x.item.kind === Contracts.LIMIT_KIND).length, 1, "the limit card is still there");
});

test("paid credits are the last resort: Allowed, the unattended hand-off on, and no other vendor with quota", async () => {
  const base = { otherAccounts: "never", paidCredits: "allowed", autoHandoff: "all" };
  // Codex has quota: it goes there, never to credits.
  let w = fakePaseo();
  await Fleet.readFleet(w.paseo, true);
  await quiet(() => new Limits(async () => undefined).onLimit(w.paseo, asAgent(w.agent), QUOTA, settings(base)));
  assert.equal(w.log.created.length, 1);
  assert.match(w.log.created[0].config.provider, /^codex\//);
  // Codex is empty too: the credits account takes it, and the notice says so.
  w = fakePaseo({ codexPct: 0 });
  await Fleet.readFleet(w.paseo, true);
  const notes = [];
  await quiet(() => new Limits(async (n) => void notes.push(n)).onLimit(w.paseo, asAgent(w.agent), QUOTA, settings(base)));
  assert.equal(w.log.created.length, 1);
  assert.equal(w.log.created[0].config.provider, "claude-api/claude-sonnet-5-5");
  assert.match(notes[0].body, /paid credits, as you allowed/);
  // Ask first, or the unattended hand-off off: it never spends on its own.
  for (const extra of [{ paidCredits: "ask" }, { autoHandoff: "off" }]) {
    w = fakePaseo({ codexPct: 0 });
    await Fleet.readFleet(w.paseo, true);
    await quiet(() => new Limits(async () => undefined).onLimit(w.paseo, asAgent(w.agent), QUOTA, settings({ ...base, ...extra })));
    assert.equal(w.log.created.length, 0, JSON.stringify(extra));
  }
});

test("the automatic hand-off never lands on a lane that bills extra unless Paid credits is Allowed", async () => {
  // Astra bills extra credits on top of the plan; pinning it for builds is the one way the router ever picks it.
  const pinned = { routeOverrides: { build: "codex/gpt-6.1-astra" }, otherAccounts: "never", autoHandoff: "all" };
  for (const [paid, moves] of [["ask", false], ["never", false], ["allowed", true]]) {
    const w = fakePaseo({ codexModel: ASTRA });
    await Fleet.readFleet(w.paseo, true);
    const notes = [];
    await quiet(() => new Limits(async (n) => void notes.push(n)).onLimit(w.paseo, asAgent(w.agent), QUOTA, settings({ ...pinned, paidCredits: paid })));
    assert.equal(w.log.created.length, moves ? 1 : 0, `paidCredits ${paid}`);
    if (moves) assert.match(w.log.created[0].config.provider, /astra/);
    else assert.match(notes[0].body, /^Continue on /, "the card still offers it, for a tap");
    assert.equal(w.log.appended.filter((x) => x.item.kind === Contracts.LIMIT_KIND).length, 1);
  }
});

test("faro.limit-action refuses a paid lane unless the request says you confirmed it, and leaves the auto-resume alone", async () => {
  const w = fakePaseo({ codexModel: ASTRA });
  await Fleet.readFleet(w.paseo, true);
  const limits = new Limits(async () => undefined);
  const ask = settings({ routeOverrides: { build: "codex/gpt-6.1-astra" }, accounts: [] });
  await limits.schedule(w.paseo, "a1", new Date(NOW + 3600_000).toISOString(), false);
  assert.equal(limits.scheduled("a1"), true);
  // The refusal a second tap can answer comes back as an answer with `confirm`, so the card can offer that tap.
  assert.deepEqual(await limits.act(w.paseo, { agentId: "a1", action: "handoff" }, ask), { ok: false, agentId: null, message: "That model bills extra credits. It needs your tap first.", confirm: true });
  assert.equal(w.log.created.length, 0, "nothing was started");
  assert.equal(limits.scheduled("a1"), true, "a refused tap changes nothing");
  assert.equal(w.log.meta.length, 0);
  const done = await quiet(() => limits.act(w.paseo, { agentId: "a1", action: "handoff", confirmed: true }, ask));
  assert.equal(done.ok, true);
  assert.equal(done.agentId, "child-1");
  assert.match(done.message, /Handoff to /);
  assert.equal(w.log.created.length, 1);
  assert.equal(limits.scheduled("a1"), false, "the hand-off settles the pending resume");
  // Never refuses it even with the tap; Allowed needs no extra step.
  w.log.created.length = 0;
  await assert.rejects(() => limits.act(w.paseo, { agentId: "a1", action: "handoff", confirmed: true }, settings({ ...ask, paidCredits: "never" })), /off in Settings/);
  await quiet(() => limits.act(w.paseo, { agentId: "a1", action: "handoff" }, settings({ ...ask, paidCredits: "allowed" })));
  assert.equal(w.log.created.length, 1);
  // The rpc contract carries the flag, and a call from before it existed still parses.
  assert.ok(Contracts.limitAction.input.safeParse({ agentId: "a1", action: "handoff", confirmed: true }).success);
  assert.ok(Contracts.limitAction.input.safeParse({ agentId: "a1", action: "handoff" }).success);
});

test("a plan lane is moved to as before: no tap needed, resume and cancel unchanged", async () => {
  const w = fakePaseo();
  await Fleet.readFleet(w.paseo, true);
  const limits = new Limits(async () => undefined);
  const values = settings({ accounts: [] });
  const done = await quiet(() => limits.act(w.paseo, { agentId: "a1", action: "handoff" }, values));
  assert.equal(done.ok, true);
  assert.match(w.log.created[0].config.provider, /^codex\//);
  assert.deepEqual(await limits.act(w.paseo, { agentId: "a1", action: "cancel" }, values), { ok: true, agentId: null, message: "Nothing pending." });
  assert.deepEqual(await limits.act(w.paseo, { agentId: "a1", action: "resume" }, values), { ok: true, agentId: "a1", message: "Resumed." });
  assert.equal(w.log.sends[0].text, "Continue exactly where you left off.");
});
