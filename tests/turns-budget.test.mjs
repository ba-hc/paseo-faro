import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const T = await load("/shared/turns.ts");
const C = await load("/shared/contract.ts");
const { Budgets, UsageMeter } = await load("/server/spend.ts");

// ── 1. What a turn used, from `lastUsage` ──
assert.equal(T.readUsage({ contextWindowUsedTokens: 5, contextWindowMaxTokens: 10 }), null, "a streaming update carries no tokens");
assert.deepEqual(T.readUsage({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 100, totalCostUsd: 0.5 }), { input: 10, output: 5, cached: 100, cost: 0.5 });
assert.equal(T.readUsage({ inputTokens: -1, outputTokens: 5 }), null);

let r = T.turnSpend(null, T.readUsage({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 100, totalCostUsd: 0.5 }), { disjointCache: true, fresh: true });
assert.equal(r.spend.tokens, 115, "Claude's cached reads are apart from the input, so they count");
assert.equal(r.spend.usd, 0.5, "a new agent's first total is all one turn's");
r = T.turnSpend(r.seen, T.readUsage({ inputTokens: 10, outputTokens: 5, cachedInputTokens: 100, totalCostUsd: 0.5 }), { disjointCache: true });
assert.equal(r.spend, null, "the same report read twice counts once");
r = T.turnSpend(r.seen, T.readUsage({ inputTokens: 20, outputTokens: 10, cachedInputTokens: 200, totalCostUsd: 0.75 }), { disjointCache: true });
assert.equal(r.spend.usd, 0.25, "cost is a running total: a turn's price is the change");
r = T.turnSpend(r.seen, T.readUsage({ inputTokens: 21, outputTokens: 10, cachedInputTokens: 200, totalCostUsd: 0.1 }), { disjointCache: true });
assert.equal(r.spend.usd, 0.1, "a total that went down is a session that started over");
r = T.turnSpend(null, T.readUsage({ inputTokens: 40, outputTokens: 10, cachedInputTokens: 30 }), { disjointCache: false });
assert.equal(r.spend.tokens, 50, "elsewhere cached reads are part of the input");
assert.equal(r.spend.usd, null, "no price reported: none invented");
r = T.turnSpend(null, T.readUsage({ inputTokens: 5, outputTokens: 5, totalCostUsd: 2 }), { disjointCache: true });
assert.equal(r.spend.usd, null, "a total with no baseline is unknown, not the whole history");
assert.equal(T.turnSpend(null, T.readUsage({ inputTokens: 0, outputTokens: 0 }), { disjointCache: true }).spend, null);

assert.equal(T.tokenText(830), "830");
assert.equal(T.tokenText(12_400), "12k");
assert.equal(T.tokenText(1_240_000), "1.2M");
assert.equal(T.usdText(0.08), "$0.08");
assert.equal(T.usdText(0.004), "$0.004");
assert.equal(T.tokenRate(1000, 1), null, "too short to say");
assert.equal(T.tokenRate(1040, 20), 52);

// ── 2. Budget steps: ask once at 80 %, stop once at 100 % ──
const tokens3 = { kind: "tokens", amount: 3 };
const empty = T.readBudgetState({});
assert.deepEqual(empty, { tokens: 0, turns: 0 }, "Faro 1.11 wrote nothing");
const spend = (tokens, usd = null) => ({ tokens, usd, input: 0, output: tokens, cached: 0 });
let before = empty;
let after = T.addSpend(before, spend(2_000_000));
assert.equal(T.budgetStep(tokens3, before, after, spend(2_000_000)).kind, "none", "67 %");
before = after;
after = T.addSpend(before, spend(500_000));
let step = T.budgetStep(tokens3, before, after, spend(500_000));
assert.equal(step.kind, "warn");
assert.ok(step.share > 0.83 && step.share < 0.84);
before = { ...after, warnedAt: "x" };
after = T.addSpend(before, spend(100_000));
assert.equal(T.budgetStep(tokens3, before, after, spend(100_000)).kind, "none", "asked once");
after = T.addSpend(before, spend(600_000));
assert.equal(T.budgetStep(tokens3, before, after, spend(600_000)).kind, "stop");
assert.equal(T.budgetStep(tokens3, { ...before, stoppedAt: "y" }, T.addSpend(before, spend(1)), spend(1)).kind, "none", "stopped once");
assert.equal(T.budgetStep(tokens3, empty, T.addSpend(empty, spend(3_500_000)), spend(3_500_000)).kind, "stop", "a turn past both only stops");
assert.equal(T.budgetStep(null, empty, T.addSpend(empty, spend(99_000_000)), spend(1)).kind, "none", "no budget, no step");

const usd10 = { kind: "usd", amount: 10 };
assert.equal(T.budgetStep(usd10, empty, T.addSpend(empty, spend(1000)), spend(1000)).kind, "blind", "dollars with a model that reports none");
assert.equal(T.budgetStep(usd10, { ...empty, blindAt: "z" }, T.addSpend(empty, spend(1000)), spend(1000)).kind, "none", "said once");
assert.equal(T.budgetStep(usd10, empty, T.addSpend(empty, spend(1000, 8.5)), spend(1000, 8.5)).kind, "warn");

// The contract card reads the same numbers it always did.
const stored = { "faro.budget": { ...after, warnedAt: "a", stoppedAt: "b" } };
assert.deepEqual(C.readSpent(stored), { tokens: after.tokens });
assert.equal(T.budgetStopped(stored), true);
assert.equal(T.budgetStopped({}), false);
assert.equal(T.budgetStopped({ "faro.budget": { tokens: 5 } }), false, "only the stop mark holds Faro's sends");
assert.deepEqual(T.raisedBudget({ kind: "tokens", amount: 3 }), { kind: "tokens", amount: 4.5 });
assert.deepEqual(T.raisedBudget({ kind: "usd", amount: 10 }), { kind: "usd", amount: 15 });
assert.deepEqual(T.raisedBudget({ kind: "usd", amount: 1 }), { kind: "usd", amount: 2 });

// ── 3. A fake daemon for the mission ──
function fake(initial) {
  const agents = new Map(Object.entries(initial));
  const log = { sends: [], appended: [], alerts: [], meta: [] };
  const handle = (id) => ({
    id,
    async refresh() {
      const a = agents.get(id);
      return a ? { agent: { ...a, id, metadata: JSON.parse(JSON.stringify(a.metadata ?? {})) } } : null;
    },
    async setMetadata(patch) {
      const a = agents.get(id);
      a.metadata ??= {};
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete a.metadata[k];
        else a.metadata[k] = JSON.parse(JSON.stringify(v));
      }
      log.meta.push({ id, patch });
    },
    async send(text, options) {
      log.sends.push({ id, text, options });
    },
    timeline: { append: async (item) => log.appended.push({ id, item }) },
  });
  const paseo = {
    agents: {
      ref: handle,
      list: async () => ({ entries: [...agents].map(([id, a]) => ({ agent: { ...a, id } })), pageInfo: { hasMore: false } }),
    },
  };
  return { paseo, log, agents };
}

const dir = mkdtempSync(join(tmpdir(), "faro-budget-"));
const contract = (budget) =>
  C.readContract({
    id: "m1",
    goal: "Ship the thing",
    milestones: [{ text: "One" }, { text: "Two" }],
    budget,
    at: "2026-12-01T10:00:00.000Z",
  });
const lead = (budget, extra = {}) => ({
  title: "Mission: Ship",
  cwd: dir,
  status: "idle",
  metadata: { "faro.contract": contract(budget), "faro.mission": C.startProgress(contract(budget), "2026-12-01T10:00:00.000Z"), ...extra },
});

let d = fake({ L: lead(tokens3), T1: { title: "thread", status: "running", metadata: { "faro.delegatedBy": "L" } }, X: { title: "other", metadata: {} } });
const budgets = new Budgets({ alert: async (_p, agent, note) => d.log.alerts.push({ agent: agent.id, note }), now: () => Date.parse("2026-12-01T11:00:00.000Z") });

// An agent with no mission is left alone.
assert.deepEqual(await budgets.record(d.paseo, { id: "X", metadata: {} }, spend(9_000_000)), { kind: "none" });
assert.equal(d.log.meta.length, 0);


// The lead's turn and a delegated thread's turn add to the lead's `faro.budget`.
assert.equal((await budgets.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(1_000_000))).kind, "none");
assert.equal(d.agents.get("L").metadata["faro.budget"].tokens, 1_000_000);
// 80 %: a card and an ask, once.
step = await budgets.record(d.paseo, { id: "T1", metadata: d.agents.get("T1").metadata }, spend(1_500_000));
assert.equal(step.kind, "warn");
assert.equal(d.agents.get("L").metadata["faro.budget"].tokens, 2_500_000, "a Captain's threads count toward its mission");
assert.equal(d.agents.get("T1").metadata["faro.budget"], undefined, "the spend is on the lead");
assert.equal(d.log.appended.length, 1);
assert.equal(d.log.appended[0].id, "L");
assert.equal(d.log.appended[0].item.kind, "faro-budget");
assert.deepEqual(d.log.appended[0].item.data.step, "warn");
assert.equal(d.log.alerts.length, 1);
assert.match(d.log.alerts[0].note.title, /83% of its budget/);
assert.equal(d.log.alerts[0].agent, "L");
assert.equal(d.log.sends.length, 0, "asking sends nothing to the agent");
assert.equal((await budgets.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(100_000))).kind, "none", "asked once");
assert.equal(d.log.alerts.length, 1);

// 100 %: the mission reads stopped; what is mid-turn is told once; the lead (idle) is left alone.
step = await budgets.record(d.paseo, { id: "T1", metadata: d.agents.get("T1").metadata }, spend(500_000));
assert.equal(step.kind, "stop");
assert.equal(C.progressOf(d.agents.get("L").metadata).st, "stopped");
assert.equal(T.budgetStopped(d.agents.get("L").metadata), true);
assert.deepEqual(d.log.sends.map((x) => x.id), ["T1"], "only the thread that is running");
assert.equal(d.log.sends[0].options.activeTurnBehavior, "steer");
assert.match(d.log.sends[0].text, /Budget reached/);
assert.equal(d.log.alerts.length, 2);
assert.equal(d.log.appended.at(-1).item.data.step, "stop");
assert.equal((await budgets.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(900_000))).kind, "none", "stopped once");
assert.equal(d.log.sends.length, 1);
assert.equal(C.readSpent(d.agents.get("L").metadata).tokens, 4_000_000, "the contract card reads what was spent");

// "Add 50 %" raises the budget in the contract and the file, clears the marks, and puts the mission back.
mkdirSync(join(dir, ".faro"));
let res = await budgets.act(d.paseo, "L", "more");
assert.equal(res.ok, true);
assert.match(res.message, /4\.5M tokens/);
assert.equal(C.contractOf(d.agents.get("L").metadata).budget.amount, 4.5);
assert.equal(T.budgetStopped(d.agents.get("L").metadata), false);
assert.equal(d.agents.get("L").metadata["faro.budget"].warnedAt, undefined);
assert.equal(C.progressOf(d.agents.get("L").metadata).st, "run", "the mission we stopped carries on");
assert.equal(d.log.sends.length, 1, "raising the budget sends nothing: nothing restarts without you");
assert.match(readFileSync(join(dir, ".faro", "mission.md"), "utf8"), /\*\*Budget:\*\* 4\.5M tokens/);

// "Stop now" at 80 %: stopped on your word, the running thread told once.
d = fake({ L: lead(tokens3, { "faro.budget": { tokens: 2_500_000, turns: 2, warnedAt: "a" } }), T2: { title: "t", status: "running", metadata: { "faro.delegatedBy": "L" } } });
res = await new Budgets({ alert: async () => undefined }).act(d.paseo, "L", "stop");
assert.equal(res.ok, true);
assert.equal(C.progressOf(d.agents.get("L").metadata).st, "stopped");
assert.deepEqual(d.log.sends.map((x) => x.id), ["T2"]);
// ...and a stop you made yourself is not undone by adding budget.
d.agents.get("L").metadata["faro.mission"] = { ...d.agents.get("L").metadata["faro.mission"], st: "stopped" };
d.agents.get("L").metadata["faro.budget"] = { tokens: 1, turns: 1 };
await new Budgets({ alert: async () => undefined }).act(d.paseo, "L", "more");
assert.equal(C.progressOf(d.agents.get("L").metadata).st, "stopped");

// "Keep going" changes nothing; no budget on the mission says so.
res = await new Budgets({ alert: async () => undefined }).act(d.paseo, "L", "keep");
assert.equal(res.ok, true);
d = fake({ L: lead(null) });
assert.equal((await new Budgets({ alert: async () => undefined }).act(d.paseo, "L", "more")).ok, false);
// A mission with no budget still records what it spent, for the milestone tracker.
assert.equal((await new Budgets({ alert: async () => undefined }).record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(7))).kind, "none");
assert.equal(C.readSpent(d.agents.get("L").metadata).tokens, 7);
assert.equal(d.log.appended.length, 0);

// A dollar budget on a model that reports no price: one quiet note, never a stop.
d = fake({ L: lead(usd10) });
const bu = new Budgets({ alert: async (_p, a, n) => d.log.alerts.push(n) });
assert.equal((await bu.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(5_000_000))).kind, "blind");
assert.equal((await bu.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(5_000_000))).kind, "none");
assert.equal(d.log.alerts.length, 0, "no push for a note");
assert.equal(C.progressOf(d.agents.get("L").metadata).st, "run");
// Then a price arrives: dollars count.
assert.equal((await bu.record(d.paseo, { id: "L", metadata: d.agents.get("L").metadata }, spend(10, 8.2))).kind, "warn");
assert.equal(C.readSpent(d.agents.get("L").metadata).usd, 8.2);

// ── 4. The meter reads each report once, and keeps the cost baseline across a restart ──
function usageFake(usages, metadata = {}) {
  let i = 0;
  const meta = { ...metadata };
  return {
    meta,
    paseo: { agents: { ref: () => ({ refresh: async () => ({ agent: { lastUsage: usages[Math.min(i, usages.length - 1)], metadata: { ...meta } } }), setMetadata: async (p) => Object.assign(meta, p) }) } },
    next: () => void i++,
  };
}
const u1 = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 100, totalCostUsd: 1 };
const u2 = { inputTokens: 20, outputTokens: 7, cachedInputTokens: 90, totalCostUsd: 1.4 };
let uf = usageFake([u1, u1, u2]);
let meter = new UsageMeter();
meter.created("a");
const first = await meter.read(uf.paseo, { id: "a" }, true);
assert.equal(first.usd, 1, "an agent made in this run: the first total is the turn's");
assert.equal(first.model, null, "the model rides along for the card");
assert.equal(await meter.read(uf.paseo, { id: "a" }, true), null, "a report with nothing new");
uf.next();
uf.next();
const s2 = await meter.read(uf.paseo, { id: "a" }, true);
assert.equal(Math.round(s2.usd * 100) / 100, 0.4);
assert.equal(uf.meta["faro.usage"].cost, 1.4);
assert.equal(uf.meta["faro.usage"].tokens, 232, "the agent's running total, for Mission cards");
assert.equal(Math.round(uf.meta["faro.usage"].usd * 100) / 100, 1.4);
assert.deepEqual(T.readUsageTotals(uf.meta), { tokens: 232, usd: uf.meta["faro.usage"].usd });
assert.equal(T.readUsageTotals({}), null, "Faro 1.11 wrote nothing");
assert.equal(T.readUsageTotals({ "faro.usage": { cost: 3 } }), null, "a baseline with no total yet");
// A new daemon run: no memory, but the baseline is on the agent.
uf = usageFake([{ inputTokens: 5, outputTokens: 5, totalCostUsd: 1.9 }], { "faro.usage": { cost: 1.4 } });
meter = new UsageMeter();
assert.equal(Math.round((await meter.read(uf.paseo, { id: "a" }, true)).usd * 100) / 100, 0.5);
// ...and an old agent with no baseline doesn't take its whole history for one turn.
uf = usageFake([{ inputTokens: 5, outputTokens: 5, totalCostUsd: 12 }]);
meter = new UsageMeter();
assert.equal((await meter.read(uf.paseo, { id: "old" }, true)).usd, null);
assert.equal(uf.meta["faro.usage"].cost, 12);
assert.equal(T.readUsageTotals(uf.meta).tokens, 10);
assert.equal(T.readUsageTotals(uf.meta).usd, null, "no price known for that turn: none invented");

console.log("ok: turns budget and usage");
