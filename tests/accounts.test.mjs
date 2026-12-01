import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const A = await load("/shared/accounts.ts");
const R = await load("/shared/router.ts");

const NOW = Date.parse("2026-12-01T12:00:00Z");
const at = (h) => new Date(NOW + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));
const models = (...ms) => ms.map(([id, label, thinking = [], extra = {}]) => ({ id, label, thinking, ...extra }));

const providers = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: models(["claude-opus-5-5", "Opus 5.5", ["low", "high"], { isDefault: true }], ["claude-sonnet-5-5", "Sonnet 5.5", ["low", "medium", "high"]]) },
  { provider: "claude-work", label: "Claude Work", status: "ready", enabled: true, models: models(["claude-opus-5-5", "Opus 5.5", ["low", "high"], { isDefault: true }], ["claude-sonnet-5-5", "Sonnet 5.5", ["low", "medium", "high"]]) },
  { provider: "claude-api", label: "Claude API", status: "ready", enabled: true, models: models(["claude-sonnet-5-5", "Sonnet 5.5", ["low", "medium", "high"], { isDefault: true }]) },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: models(["gpt-6.1", "GPT-6.1", ["low", "high"], { isDefault: true }]) },
];
const win = (remainingPct, resetsAt = at(3), extra = {}) => ({ id: "five_hour", label: "5-hour", remainingPct, resetsAt, runsOutAt: null, durationSeconds: 18000, ...extra });
const quota = (sourceId, remainingPct, extra = {}) => ({ sourceId, label: sourceId, status: "available", problem: null, plan: "Max", windows: [win(remainingPct)], ...extra });
const quotas = [quota("claude", 0), quota("claude-work", 62), quota("claude-api", 100, { plan: null, balances: [{ id: "usd", label: "Balance", unit: "usd", used: 3.6, remaining: 1.4, limit: 5 }] }), quota("codex", 88)];
const defs = [
  { provider: "claude", name: "Personal", kind: "plan" },
  { provider: "claude-work", name: "Work", kind: "plan" },
  { provider: "claude-api", name: "API credits", kind: "credits" },
];
const policy = (accounts = "ask", paid = "ask") => ({ accounts, paid });
const lanes = (extra = {}) => A.limitLanes({ agentProvider: "claude", agentModel: "claude-sonnet-5-5", thinking: "high", defs, providers, quotas, policy: policy(), now: NOW, ...extra });

test("cleanAccounts keeps one entry per provider, trims names and survives junk", () => {
  assert.deepEqual(A.cleanAccounts(undefined), []);
  assert.deepEqual(A.cleanAccounts("nope"), []);
  const out = A.cleanAccounts([{ provider: " claude ", name: "  Personal  ", kind: "plan" }, { provider: "claude", name: "dup" }, { provider: "", name: "x" }, null, { provider: "claude-api", name: "API", kind: "weird" }, { provider: "z", name: "n".repeat(100), kind: "credits" }]);
  assert.deepEqual(out.map((a) => [a.provider, a.name.length > 40 ? "long" : a.name, a.kind]), [["claude", "Personal", "plan"], ["claude-api", "API", "plan"], ["z", "n".repeat(40), "credits"]]);
  assert.equal(A.cleanAccounts(Array.from({ length: 30 }, (_, i) => ({ provider: `p${i}` }))).length, A.MAX_ACCOUNTS);
});

test("sourceMatches takes the provider's own id and its account suffixes, nothing else", () => {
  assert.ok(A.sourceMatches("claude-work", "claude-work"));
  assert.ok(A.sourceMatches("claude-work:max", "claude-work"));
  assert.ok(!A.sourceMatches("claude-work", "claude"));
  assert.ok(!A.sourceMatches("claude:max", "claude-work"));
});

test("an account reads its own usage, not its sibling's", () => {
  const work = A.accountState(defs[1], providers, quotas, NOW);
  assert.equal(work.title, "Work");
  assert.equal(work.left, 0.62);
  assert.equal(work.out, false);
  assert.equal(work.family, "claude");
  assert.equal(work.present, true);
  const personal = A.accountState(defs[0], providers, quotas, NOW);
  assert.equal(personal.left, 0);
  assert.equal(personal.out, true);
  assert.equal(personal.resetsAt, at(3));
  const api = A.accountState(defs[2], providers, quotas, NOW);
  assert.deepEqual(api.balance, { unit: "usd", used: 3.6, remaining: 1.4, limit: 5 });
  // Unnamed: the provider's own label.
  assert.equal(A.accountState({ provider: "claude-work", name: "", kind: "plan" }, providers, quotas, NOW).title, "Claude Work");
  // Missing from the host: present is false and nothing throws.
  const gone = A.accountState({ provider: "claude-old", name: "Old", kind: "plan" }, providers, quotas, NOW);
  assert.equal(gone.present, false);
  assert.equal(gone.left, null);
});

test("an account with a sign-in problem says so and has no share left", () => {
  const q = [quota("claude-work", 62, { status: "error", problem: "sign-in expired: open the CLI to sign in", windows: [] })];
  const s = A.accountState(defs[1], providers, q, NOW);
  assert.equal(s.problem, "sign-in expired: open the CLI to sign in");
  assert.equal(s.left, null);
  assert.deepEqual(A.accountNote(s), { kind: "problem", text: "sign-in expired: open the CLI to sign in" });
});

test("limitLanes offers the other account with quota, on the same model and effort", () => {
  const l = lanes();
  assert.equal(l.family, "claude");
  assert.equal(l.account.provider, "claude-work");
  assert.equal(l.account.key, "claude-work/claude-sonnet-5-5");
  assert.equal(l.account.same, true);
  assert.equal(l.account.thinking, "high");
  assert.equal(l.account.left, 0.62);
  assert.equal(l.account.billing, "plan");
  assert.equal(l.account.name, "Work");
  assert.deepEqual(l.accounts.map((a) => a.provider), ["claude", "claude-work", "claude-api"]);
});

test("the paid lane is the credits account, billed per use, with its balance", () => {
  const l = lanes();
  assert.equal(l.paid.provider, "claude-api");
  assert.equal(l.paid.billing, "per-use");
  assert.equal(l.paid.balance.remaining, 1.4);
  assert.equal(l.paid.kind, "credits");
});

test("an empty, signed-out or missing account is never offered, and the stopped one is never its own alternative", () => {
  // The thread is on Work: Personal is empty, so there is nowhere to go inside the plan.
  const onWork = lanes({ agentProvider: "claude-work" });
  assert.equal(onWork.account, null);
  // Personal recovers: now it is the way out of Work.
  const q = quotas.map((x) => (x.sourceId === "claude" ? quota("claude", 40) : x));
  assert.equal(lanes({ agentProvider: "claude-work", quotas: q }).account.provider, "claude");
  // Work signed out.
  const out = quotas.map((x) => (x.sourceId === "claude-work" ? quota("claude-work", 62, { status: "error", problem: "account rejects requests", windows: [] }) : x));
  assert.equal(lanes({ quotas: out }).account, null);
  // Work disabled on the host.
  assert.equal(lanes({ providers: providers.map((p) => (p.provider === "claude-work" ? { ...p, enabled: false } : p)) }).account, null);
  // A spent balance is not offered as credits.
  const spent = quotas.map((x) => (x.sourceId === "claude-api" ? quota("claude-api", 100, { balances: [{ id: "usd", label: "b", unit: "usd", used: 5, remaining: 0, limit: 5 }] }) : x));
  assert.equal(lanes({ quotas: spent }).paid, null);
});

test("the policies switch the lanes off", () => {
  assert.equal(lanes({ policy: policy("never", "ask") }).account, null);
  assert.ok(lanes({ policy: policy("never", "ask") }).paid);
  assert.equal(lanes({ policy: policy("ask", "never") }).paid, null);
  assert.ok(lanes({ policy: policy("ask", "never") }).account);
});

test("the best account goes first, and one with no report goes after those that report", () => {
  const three = [...defs.slice(0, 2), { provider: "claude-lab", name: "Lab", kind: "plan" }];
  const ps = [...providers, { ...providers[1], provider: "claude-lab", label: "Claude Lab" }];
  const qs = [...quotas, quota("claude-lab", 90)];
  assert.equal(lanes({ defs: three, providers: ps, quotas: qs }).account.provider, "claude-lab");
  const noReport = qs.filter((x) => x.sourceId !== "claude-lab");
  assert.equal(lanes({ defs: three, providers: ps, quotas: noReport }).account.provider, "claude-work");
});

test("another vendor's providers don't mix into this family", () => {
  const l = lanes({ agentProvider: "codex", defs: [...defs, { provider: "codex", name: "Main", kind: "plan" }] });
  assert.equal(l.family, "codex");
  assert.equal(l.account, null);
  assert.equal(l.paid, null);
  assert.deepEqual(l.accounts.map((a) => a.provider), ["codex"]);
});

test("with no accounts named the card stays what it was", () => {
  const l = lanes({ defs: [] });
  assert.equal(l.account, null);
  assert.equal(l.paid, null);
  assert.deepEqual(l.accounts, []);
});

test("modelFor keeps the model when the other login has it, else falls back to its default and an effort it offers", () => {
  assert.deepEqual(A.modelFor(providers, "claude-work", "claude-sonnet-5-5", "medium"), { model: "claude-sonnet-5-5", label: "Sonnet 5.5", same: true, thinking: "medium" });
  // The API login only has Sonnet; a thread on Opus continues there on Sonnet, flagged as different.
  const other = A.modelFor(providers, "claude-api", "claude-opus-5-5", "high");
  assert.equal(other.model, "claude-sonnet-5-5");
  assert.equal(other.same, false);
  // An effort the target doesn't offer falls to its default (or none).
  assert.equal(A.modelFor(providers, "claude-work", "claude-opus-5-5", "xhigh").thinking, null);
  assert.deepEqual(A.modelFor(providers, "nope", "x", null), { model: null, label: null, same: false, thinking: null });
});

test("unattendedLane moves on its own only when you said so, and never to money by one setting alone", () => {
  const ok = { accounts: true, paid: true };
  assert.equal(A.unattendedLane(lanes({ policy: policy("own", "ask") }), true, ok), "account");
  assert.equal(A.unattendedLane(lanes({ policy: policy("ask", "ask") }), true, ok), null);
  assert.equal(A.unattendedLane(lanes({ policy: policy("own", "ask") }), true, { accounts: false, paid: false }), null);
  // Paid credits: only "Allowed", only when nothing else is left, only when the thread may move on its own.
  assert.equal(A.unattendedLane(lanes({ policy: policy("never", "allowed") }), false, ok), "paid");
  assert.equal(A.unattendedLane(lanes({ policy: policy("never", "allowed") }), true, ok), null);
  assert.equal(A.unattendedLane(lanes({ policy: policy("never", "ask") }), false, ok), null);
  assert.equal(A.unattendedLane(lanes({ policy: policy("never", "allowed") }), false, { accounts: true, paid: false }), null);
  // "On their own" with the other account empty: nothing to move to.
  assert.equal(A.unattendedLane(lanes({ policy: policy("own", "ask"), defs: [defs[0], defs[2]] }), true, ok), null);
});

test("laneRefusal explains what is not allowed, and Ask first needs a tap", () => {
  assert.equal(A.laneRefusal(lanes(), "account", false), null);
  assert.match(A.laneRefusal(lanes({ policy: policy("never") }), "account", false), /off in Settings/);
  assert.match(A.laneRefusal(lanes({ defs: [] }), "account", false), /No other account/);
  assert.match(A.laneRefusal(lanes(), "paid", false), /need your tap/);
  assert.equal(A.laneRefusal(lanes(), "paid", true), null);
  assert.equal(A.laneRefusal(lanes({ policy: policy("ask", "allowed") }), "paid", false), null);
  assert.match(A.laneRefusal(lanes({ policy: policy("ask", "never") }), "paid", true), /off in Settings/);
  assert.match(A.laneRefusal(lanes({ defs: [defs[0], defs[1]] }), "paid", true), /No paid credits/);
});

test("candidates are the providers that share a plan with another provider on the host", () => {
  const c = A.candidatesOf(providers, quotas, [], NOW);
  assert.deepEqual(c.map((x) => x.provider), ["claude", "claude-work", "claude-api"]);
  // Named ones drop out.
  assert.deepEqual(A.candidatesOf(providers, quotas, defs.slice(0, 2), NOW).map((x) => x.provider), ["claude-api"]);
  // One provider per vendor: nothing to offer.
  assert.deepEqual(A.candidatesOf([providers[0], providers[3]], quotas, [], NOW), []);
  // A disabled provider doesn't count as a sibling.
  assert.deepEqual(A.candidatesOf(providers.map((p) => (p.provider === "claude" ? p : p.provider.startsWith("claude") ? { ...p, enabled: false } : p)), quotas, [], NOW), []);
});

test("accountNote and formatBalance say what the source reported and nothing more", () => {
  const s = (i) => A.accountState(defs[i], providers, quotas, NOW);
  assert.deepEqual(A.accountNote(s(1)), { kind: "left", pct: 62 });
  assert.deepEqual(A.accountNote(s(0)), { kind: "empty", resetsAt: at(3) });
  assert.deepEqual(A.accountNote(s(2)), { kind: "balance", unit: "usd", remaining: 1.4, limit: 5 });
  assert.deepEqual(A.accountNote(A.accountState({ provider: "claude-old", name: "", kind: "plan" }, providers, quotas, NOW)), { kind: "none" });
  assert.equal(A.formatBalance("usd", 1.4), "$1.40");
  assert.equal(A.formatBalance("usd", 1234.5), "$1,235");
  assert.equal(A.formatBalance("credits", 1200), "1,200 credits");
  assert.equal(A.formatBalance("usd", null), null);
});

test("usage balances travel through quotasFromUsage and nothing priced is invented", () => {
  const out = R.quotasFromUsage([
    { providerId: "claude-api", displayName: "API", status: "available", planLabel: null, windows: [], balances: [{ id: "usd", label: "Balance", unit: "usd", used: 3.6, remaining: 1.4, limit: 5 }, { id: "x", label: "odd", unit: "bananas" }] },
    { providerId: "codex", displayName: "Codex", status: "available", windows: [] },
  ]);
  assert.deepEqual(out[0].balances, [{ id: "usd", label: "Balance", unit: "usd", used: 3.6, remaining: 1.4, limit: 5 }]);
  assert.equal("balances" in out[1], false);
});

test("clockAt reads a reset as the clock does, and adds the weekday when it is a day away", () => {
  const z = { locale: "en-GB", timeZone: "UTC" };
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(A.clockAt("2026-12-01T16:20:00Z", now, z), "16:20");
  assert.equal(A.clockAt("2026-12-02T01:05:00Z", now, z), "01:05");
  assert.match(A.clockAt("2026-12-04T09:00:00Z", now, z), /^Fri 09:00$/);
  assert.equal(A.clockAt(null, now, z), null);
  assert.equal(A.clockAt("not a date", now, z), null);
});
