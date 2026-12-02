import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const Acc = await load("/server/accounts.ts");
const Fleet = await load("/server/fleet.ts");
const Contracts = await load("/shared/contracts.ts");
const AC = await load("/shared/account-contracts.ts");

const model = (id, label, thinkingOptions = [], extra = {}) => ({ id, label, thinkingOptions: thinkingOptions.map((x) => ({ id: x })), ...extra });
const SNAPSHOT = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [model("claude-sonnet-5-5", "Sonnet 5.5", ["low", "high"], { isDefault: true })] },
  { provider: "claude-work", label: "Claude Work", status: "ready", enabled: true, models: [model("claude-sonnet-5-5", "Sonnet 5.5", ["low", "high"], { isDefault: true })] },
  { provider: "claude-api", label: "Claude API", status: "ready", enabled: true, models: [model("claude-sonnet-5-5", "Sonnet 5.5", ["low", "high"], { isDefault: true })] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [model("gpt-6.1", "GPT-6.1", ["low", "high"], { isDefault: true })] },
];
const NOW = Date.now();
const win = (pct) => ({ id: "five_hour", label: "5-hour", remainingPct: pct, resetsAt: new Date(NOW + 3 * 3600_000).toISOString(), durationSeconds: 18000 });
const USAGE = [
  { providerId: "claude", displayName: "Claude", status: "available", planLabel: "Max", windows: [win(0)] },
  { providerId: "claude-work", displayName: "Claude Work", status: "available", planLabel: "Max", windows: [win(62)] },
  { providerId: "claude-api", displayName: "Claude API", status: "available", planLabel: null, windows: [], balances: [{ id: "usd", label: "Balance", unit: "usd", used: 3.6, remaining: 1.4, limit: 5 }] },
  { providerId: "codex", displayName: "Codex", status: "available", planLabel: "Plus", windows: [win(88)] },
];

/** A daemon with providers, usage, a few agents and a recording of what was created, set and appended. */
function fakePaseo(agents = {}, snapshot = SNAPSHOT) {
  const log = { created: [], appended: [], meta: [] };
  const store = new Map(Object.entries(agents).map(([id, a]) => [id, { status: "idle", metadata: {}, ...a }]));
  const paseo = {
    providers: { snapshot: async () => ({ entries: snapshot }), waitForReady: async () => ({ entries: snapshot }), listUsage: async () => ({ providers: USAGE }) },
    agents: {
      list: async () => ({ entries: [...store].map(([id, a]) => ({ agent: { id, provider: a.provider, status: a.status } })), pageInfo: { hasMore: false } }),
      create: async (options) => {
        log.created.push(options);
        return { id: "child-1" };
      },
      ref: (id) => ({
        refresh: async () => null,
        current: () => {
          const a = store.get(id);
          return a ? { id, ...a } : null;
        },
        setMetadata: async (patch) => void log.meta.push({ id, patch }),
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
  return { paseo, log };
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

const stopped = (extra = {}) => ({
  id: "a1",
  workspaceId: "w1",
  cwd: "/nonexistent-faro-test",
  provider: "claude",
  title: "Translate emails",
  metadata: { "faro.limit.open": "2026-12-01T10:00:00.000Z" },
  model: "claude-sonnet-5-5",
  thinking: "high",
  modeId: "bypassPermissions",
  parentAgentId: null,
  labels: null,
  ...extra,
});

/** Fresh fleet for each test: the daemon's read is cached for a minute. */
async function ready(paseo) {
  await Fleet.readFleet(paseo, true);
}
const quiet = async (fn) => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.error = was;
  }
};

test("settings saved by Faro 1.11 still parse, with accounts and paid credits off the card", () => {
  const old = Contracts.faroSettings.schema.parse({ autoResume: true, autoHandoff: "subagents" });
  assert.equal(old.otherAccounts, "ask");
  assert.equal(old.paidCredits, "ask");
  assert.deepEqual(old.accounts, []);
});

test("accountsNow lists the named accounts with their own usage and which one is working", async () => {
  const { paseo } = fakePaseo({ a1: { provider: "claude-work", status: "running" }, a2: { provider: "claude-work", status: "running" }, a3: { provider: "claude", status: "idle" } });
  await ready(paseo);
  const out = await Acc.accountsNow(paseo, settings(), true);
  assert.deepEqual(out.accounts.map((a) => [a.title, a.left, a.inUse]), [["Personal", 0, 0], ["Work", 0.62, 2], ["API credits", null, 0]]);
  assert.deepEqual(out.accounts[2].balance, { unit: "usd", used: 3.6, remaining: 1.4, limit: 5 });
  assert.deepEqual(out.candidates, []);
  // Every row fits the wire schema.
  for (const a of out.accounts) assert.ok(AC.accountOut.safeParse(a).success);
  // Nothing named yet: the providers that could be offered are listed instead.
  const bare = await Acc.accountsNow(paseo, settings({ accounts: [] }), true);
  assert.deepEqual(bare.accounts, []);
  assert.deepEqual(bare.candidates.map((c) => c.provider), ["claude", "claude-work", "claude-api"]);
});

test("continuing on the other account starts the same model there, with the work so far, and leaves the card", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude" } });
  await ready(paseo);
  const lanes = await Acc.lanesFor(paseo, stopped(), settings());
  const moved = await quiet(() => Acc.continueOn(paseo, stopped(), lanes, "account"));
  assert.deepEqual(moved, { agentId: "child-1", lane: "Work · Sonnet 5.5" });
  const made = log.created[0];
  assert.equal(made.workspaceId, "w1");
  assert.deepEqual(made.config, { provider: "claude-work/claude-sonnet-5-5", thinkingOptionId: "high", modeId: "bypassPermissions" });
  assert.match(made.prompt, /Translate 12 emails to Spanish/);
  assert.match(made.prompt, /7 of 12 are done/);
  assert.equal(made.metadata["faro.handoff.from"], "a1");
  assert.equal(made.metadata["faro.route.why"], "your other account of the same vendor");
  // The stopped thread points at the one that took over and its limit card closes.
  const mark = log.meta.find((m) => m.patch["faro.handoff.to"]);
  assert.deepEqual(mark.patch["faro.handoff.to"], { to: "child-1", limitAt: "2026-12-01T10:00:00.000Z" });
  assert.equal(mark.patch["faro.limit.open"], null);
  assert.equal(log.appended[0].item.kind, Contracts.DELEGATION_KIND);
  assert.equal(log.appended[0].item.data.title, "Continued on Work · Sonnet 5.5");
});

test("a thread started with no workspace continues in its folder", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude" } });
  await ready(paseo);
  const agent = stopped({ workspaceId: null, modeId: null });
  await quiet(async () => Acc.continueOn(paseo, agent, await Acc.lanesFor(paseo, agent, settings()), "account"));
  assert.equal(log.created[0].cwd, "/nonexistent-faro-test");
  assert.equal("modeId" in log.created[0].config, false);
});

test("paid credits are refused without your tap, allowed with it, and refused when Settings say never", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude" } });
  await ready(paseo);
  const ask = await Acc.lanesFor(paseo, stopped(), settings());
  await assert.rejects(() => Acc.continueOn(paseo, stopped(), ask, "paid"), /need your tap/);
  assert.equal(log.created.length, 0, "nothing was started");
  const moved = await quiet(() => Acc.continueOn(paseo, stopped(), ask, "paid", { confirmed: true }));
  assert.equal(moved.lane, "API credits · Sonnet 5.5");
  assert.equal(log.created[0].config.provider, "claude-api/claude-sonnet-5-5");
  assert.equal(log.created[0].metadata["faro.route.why"], "paid credits, with your go-ahead");
  const never = await Acc.lanesFor(paseo, stopped(), settings({ paidCredits: "never" }));
  await assert.rejects(() => Acc.continueOn(paseo, stopped(), never, "paid", { confirmed: true }), /off in Settings/);
  const allowed = await Acc.lanesFor(paseo, stopped(), settings({ paidCredits: "allowed" }));
  await quiet(() => Acc.continueOn(paseo, stopped(), allowed, "paid"));
  assert.equal(log.created.length, 2);
});

test("on their own: a stopped thread moves to the other account without a tap, but not council seats or pinned threads", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude" } });
  await ready(paseo);
  const own = settings({ otherAccounts: "own" });
  const moved = await quiet(() => Acc.unattendedContinue(paseo, stopped(), own, { vendorAvailable: true }));
  assert.deepEqual(moved, { agentId: "child-1", lane: "Work · Sonnet 5.5", paid: false });
  assert.equal(log.created.length, 1);
  // Ask me (the default): nothing moves.
  assert.equal(await Acc.unattendedContinue(paseo, stopped(), settings(), { vendorAvailable: true }), null);
  // A council seat and an arena candidate keep their vendor; a pinned thread stays put.
  assert.equal(await Acc.unattendedContinue(paseo, stopped({ metadata: { "faro.role": "council" } }), own, { vendorAvailable: true }), null);
  assert.equal(await Acc.unattendedContinue(paseo, stopped(), own, { vendorAvailable: true, pinned: true }), null);
  assert.equal(log.created.length, 1);
});

test("paid credits move a thread unattended only as the last resort, with Allowed and the unattended hand-off both on", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude" } });
  await ready(paseo);
  const base = { otherAccounts: "never", paidCredits: "allowed" };
  // Another vendor has quota: the paid lane waits.
  assert.equal(await Acc.unattendedContinue(paseo, stopped(), settings({ ...base, autoHandoff: "all" }), { vendorAvailable: true }), null);
  // Nobody else: with unattended hand-off off, still nothing; on, it uses the credits.
  assert.equal(await Acc.unattendedContinue(paseo, stopped(), settings({ ...base, autoHandoff: "off" }), { vendorAvailable: false }), null);
  const moved = await quiet(() => Acc.unattendedContinue(paseo, stopped(), settings({ ...base, autoHandoff: "all" }), { vendorAvailable: false }));
  assert.deepEqual(moved, { agentId: "child-1", lane: "API credits · Sonnet 5.5", paid: true });
  assert.equal(log.created.length, 1);
  // Ask first never spends on its own.
  assert.equal(await Acc.unattendedContinue(paseo, stopped(), settings({ otherAccounts: "never", paidCredits: "ask", autoHandoff: "all" }), { vendorAvailable: false }), null);
});

test("the RPCs: a refused tap leaves the thread alone, an allowed one cancels the pending resume first", async () => {
  const { paseo, log } = fakePaseo({ a1: { provider: "claude", model: "claude-sonnet-5-5", cwd: "/nonexistent-faro-test", workspaceId: "w1", title: "Translate emails", currentModeId: null, thinkingOptionId: "high" } });
  await ready(paseo);
  const handlers = new Map();
  const server = { handle: (contract, fn) => void handlers.set(contract.name, fn) };
  let cancelled = [];
  let current = settings();
  Acc.registerAccounts(server, { values: async () => current, cancelResume: (id) => void cancelled.push(id) });
  assert.deepEqual([...handlers.keys()].sort(), ["faro.accounts", "faro.limit-continue", "faro.limit-options"]);
  const ctx = { paseo };

  const opts = await handlers.get("faro.limit-options")({ agentId: "a1" }, ctx);
  assert.equal(opts.account.provider, "claude-work");
  assert.equal(opts.paid.provider, "claude-api");
  assert.deepEqual(opts.policy, { accounts: "ask", paid: "ask" });
  // The other vendor the card offers is a plan lane here: nothing to confirm.
  assert.equal(opts.vendor.billing, "plan");
  assert.equal(opts.vendor.paid, false);
  assert.match(opts.vendor.label, /Codex/);
  assert.ok(AC.limitOptions.output.safeParse(opts).success);

  await assert.rejects(() => handlers.get("faro.limit-continue")({ agentId: "a1", lane: "paid" }, ctx), /need your tap/);
  assert.deepEqual(cancelled, []);
  assert.equal(log.created.length, 0);

  const done = await quiet(() => handlers.get("faro.limit-continue")({ agentId: "a1", lane: "account" }, ctx));
  assert.deepEqual(done, { ok: true, agentId: "child-1", message: "Continued on Work · Sonnet 5.5." });
  assert.deepEqual(cancelled, ["a1"]);

  current = settings({ otherAccounts: "never" });
  await assert.rejects(() => handlers.get("faro.limit-continue")({ agentId: "a1", lane: "account" }, ctx), /off in Settings/);
  assert.equal(log.created.length, 1);
});

test("with no accounts named, the limit options are empty and nothing changes", async () => {
  const { paseo } = fakePaseo({ a1: { provider: "claude", model: "claude-sonnet-5-5", cwd: "/x" } });
  await ready(paseo);
  const handlers = new Map();
  Acc.registerAccounts({ handle: (contract, fn) => void handlers.set(contract.name, fn) }, { values: async () => settings({ accounts: [] }), cancelResume: () => undefined });
  const opts = await handlers.get("faro.limit-options")({ agentId: "a1" }, { paseo });
  assert.equal(opts.account, null);
  assert.equal(opts.paid, null);
  assert.deepEqual(opts.accounts, []);
});

test("a vendor lane that bills extra credits is reported as paid, so the card asks before moving a thread onto it", async () => {
  // A task kind pinned to Astra, which bills extra credits on top of the plan: the one way such a lane is ever picked.
  const astra = SNAPSHOT.map((p) => (p.provider === "codex" ? { ...p, models: [model("gpt-6.1-astra", "GPT-6.1 Astra", ["high"], { isDefault: true })] } : p));
  const { paseo } = fakePaseo({ a1: { provider: "claude", model: "claude-sonnet-5-5", cwd: "/x", title: "Translate emails", metadata: { "faro.route.kind": "build" } } }, astra);
  await ready(paseo);
  const handlers = new Map();
  Acc.registerAccounts({ handle: (contract, fn) => void handlers.set(contract.name, fn) }, { values: async () => settings({ accounts: [], routeOverrides: { build: "codex/gpt-6.1-astra" } }), cancelResume: () => undefined });
  const opts = await handlers.get("faro.limit-options")({ agentId: "a1" }, { paseo });
  // Faro says what it bills, so the card can ask before moving a thread onto it.
  assert.match(opts.vendor.label, /Astra/);
  assert.equal(opts.vendor.billing, "extra");
  assert.equal(opts.vendor.paid, true);
  assert.ok(AC.limitOptions.output.safeParse(opts).success);
});
