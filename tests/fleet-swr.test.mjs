import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { readFleet, readProviders, readLoad, warmFleet } = await load("/server/fleet.ts");

// 1.21: the daemon's usage read takes about a second. Routes, agent opens and composer pills answer
// from what is kept (up to 15 minutes old) and refresh behind it; only `force` waits.

const USAGE_MS = 250;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = { snapshot: 0, usage: 0, list: 0 };
const entries = [{ provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }] }];
const paseo = {
  providers: {
    snapshot: async () => {
      calls.snapshot++;
      return { entries };
    },
    waitForReady: async () => ({ entries }),
    listUsage: async () => {
      calls.usage++;
      await sleep(USAGE_MS);
      return { providers: [] };
    },
  },
  agents: {
    list: async () => {
      calls.list++;
      return { entries: [{ agent: { provider: "claude/claude-haiku-5-5", status: "running" } }], pageInfo: { hasMore: false } };
    },
  },
};
const timed = async (fn) => {
  const t = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t };
};

// The providers come with the catalogue: a cold read doesn't wait for the usage behind them.
{
  const { value, ms } = await timed(() => readProviders(paseo));
  assert.deepEqual(value.map((p) => p.provider), ["claude"]);
  assert.ok(ms < USAGE_MS - 50, `providers waited ${Math.round(ms)} ms`);
  assert.equal(calls.usage, 1, "one read of the usage, behind it");
}

// The fleet itself waits the first time (there is nothing to answer from), then one read serves a minute.
{
  const first = await readFleet(paseo);
  assert.ok(first.providers.length === 1);
  const { ms } = await timed(() => readFleet(paseo));
  assert.ok(ms < 20, `a fresh copy answers at once (${Math.round(ms)} ms)`);
  assert.equal(calls.usage, 1, "no second read inside the minute");
  warmFleet(paseo);
  assert.equal(calls.usage, 1, "warming a warm fleet reads nothing");
}

// Past the minute a stale copy answers at once and one fresh read runs behind it; force waits for it.
{
  const real = Date.now;
  Date.now = () => real() + 2 * 60_000;
  try {
    const before = calls.usage;
    const { ms } = await timed(() => readFleet(paseo));
    assert.ok(ms < 20, `a stale copy answers at once (${Math.round(ms)} ms)`);
    await readFleet(paseo);
    assert.equal(calls.usage, before + 1, "one refresh behind, however many reads");
    const forced = await timed(() => readFleet(paseo, true));
    assert.ok(forced.ms >= USAGE_MS - 50, `force waits for the daemon (${Math.round(forced.ms)} ms)`);
  } finally {
    Date.now = real;
  }
}

// The running count: a cold read waits once, a stale one answers from what it has.
{
  const load1 = await readLoad(paseo);
  assert.equal(load1["claude/claude-haiku-5-5"] ?? load1.claude ?? Object.values(load1)[0], 1, JSON.stringify(load1));
  const real = Date.now;
  Date.now = () => real() + 20_000;
  try {
    const before = calls.list;
    const again = await readLoad(paseo);
    assert.deepEqual(again, load1, "the kept count answers");
    await sleep(5);
    assert.equal(calls.list, before + 1, "and a fresh count is read behind it");
  } finally {
    Date.now = real;
  }
}

console.log("ok: fleet reads answer from what is kept and refresh behind it");
