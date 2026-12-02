import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const E = await load("/shared/eta.ts");
const SE = await load("/server/eta.ts");
const SP = await load("/server/spend.ts");
const TR = await load("/shared/track.ts");

const SEC = 1000;
const MIN = 60 * SEC;
const secs = (...n) => n.map((x) => x * SEC);

// ── Median and the 90th percentile ──
{
  assert.equal(E.median([]), 0);
  assert.equal(E.median([5]), 5);
  assert.equal(E.median([1, 2, 3]), 2);
  assert.equal(E.median([1, 2, 3, 10]), 2.5, "an even count is the mean of the middle two");
  const ten = Array.from({ length: 10 }, (_, i) => (i + 1) * 1000);
  assert.equal(E.median(ten), 5500);
  assert.equal(E.p90(ten), 9000, "nearest rank: nine in ten came in at or under it");
  assert.equal(E.p90([7]), 7);
  assert.equal(E.p90([]), 0);
  assert.equal(E.p90(Array.from({ length: 5 }, (_, i) => i + 1)), 5, "five turns: the longest");
  assert.equal(E.p90(Array.from({ length: 20 }, (_, i) => i + 1)), 18);
}

// ── Five turns or nothing ──
{
  assert.equal(E.etaStats([]), null);
  assert.equal(E.etaStats(secs(60, 70, 80, 90)), null, "four turns are not a pattern");
  const five = E.etaStats(secs(60, 70, 80, 90, 100));
  assert.deepEqual(five, { usualMs: 80_000, longMs: 120_000, n: 5 }, "the long end never sooner than 1.5 times the usual");
  // Plenty of spread: the p90 is the long end.
  const wide = E.etaStats([...secs(60, 60, 60, 60, 60, 60, 60, 60, 60), 600 * SEC]);
  assert.equal(wide.usualMs, 60_000);
  assert.equal(wide.longMs, 90_000, "p90 of ten is the ninth: still 60 s, so the floor of 1.5 times the usual holds; one slow turn doesn't move it");
  const spread = E.etaStats(Array.from({ length: 10 }, (_, i) => (i + 1) * 60_000));
  assert.deepEqual(spread, { usualMs: 330_000, longMs: 540_000, n: 10 });
  // A steady project doesn't flicker "longer than usual" the moment the median passes.
  assert.deepEqual(E.etaStats(secs(100, 100, 100, 100, 100)), { usualMs: 100_000, longMs: 150_000, n: 5 });
  // Junk isn't a duration.
  assert.equal(E.etaStats([NaN, -5, 0, Infinity, ...secs(60, 60, 60, 60)]), null);
  assert.equal(E.etaStats([NaN, ...secs(60, 60, 60, 60, 60)]).n, 5);
}

// ── Kept per key, the last 40, the keys capped ──
{
  const k = E.etaKey("app", "build", "claude/claude-opus-4-7");
  assert.equal(k, "app\u0000build\u0000claude/claude-opus-4-7");
  let store = {};
  for (let i = 1; i <= 45; i++) store = E.addDuration(store, k, i * 1000);
  assert.equal(store[k].length, E.ETA_KEEP);
  assert.equal(store[k][0], 6000, "the oldest five fell off");
  assert.equal(store[k].at(-1), 45_000);
  // Not a duration: nothing changes.
  assert.equal(E.addDuration(store, k, 0), store);
  assert.equal(E.addDuration(store, k, NaN), store);
  assert.equal(E.addDuration(store, k, E.ETA_MAX_MS + 1), store, "a turn left open for hours isn't how long the work takes");
  // The key used last goes last; past 300 keys the longest unused go.
  let many = {};
  for (let i = 0; i < E.ETA_KEYS + 20; i++) many = E.addDuration(many, `p${i}\u0000build\u0000m`, 1000);
  assert.equal(Object.keys(many).length, E.ETA_KEYS);
  assert.ok(!("p0\u0000build\u0000m" in many) && `p${E.ETA_KEYS + 19}\u0000build\u0000m` in many);
  many = E.addDuration(many, `p25\u0000build\u0000m`, 2000);
  assert.equal(Object.keys(many).at(-1), "p25\u0000build\u0000m");
  // Reading back whatever is on disk.
  assert.deepEqual(E.readEtaStore(null), {});
  assert.deepEqual(E.readEtaStore([1, 2]), {});
  assert.deepEqual(E.readEtaStore({ a: "x", b: [1000, "no", -1, NaN, 2000.4], c: [] }), { b: [1000, 2000] });
  assert.equal(E.readEtaStore({ a: Array.from({ length: 100 }, () => 5000) }).a.length, E.ETA_KEEP);
}

// ── What a card reads ──
{
  const at = "2026-12-01T12:00:00.000Z";
  const t0 = Date.parse(at);
  const meta = (o = {}) => ({ "faro.eta": { startedAt: at, usualMs: 6 * MIN, longMs: 10 * MIN, n: 12, ...o } });
  assert.deepEqual(E.readEta(meta()), { startedAt: t0, usualMs: 360_000, longMs: 600_000, n: 12, waitedMs: 0 });
  assert.equal(E.readEta(null), null);
  assert.equal(E.readEta({}), null);
  assert.equal(E.readEta({ "faro.eta": "soon" }), null);
  assert.equal(E.readEta(meta({ startedAt: "yesterday" })), null);
  assert.equal(E.readEta(meta({ usualMs: 0 })), null);
  assert.equal(E.readEta(meta({ longMs: 1000 })), null, "the long end can't be shorter than the usual");
  assert.equal(E.readEta(meta({ waitedMs: -5 })).waitedMs, 0);
  assert.equal(E.readEta(meta({ waitedMs: 90_000 })).waitedMs, 90_000);

  const eta = E.readEta(meta());
  // Within the usual: the usual; past the long end: longer; not working or nothing known: nothing.
  assert.equal(E.etaPhase(eta, true, t0 + 1 * MIN), "usual");
  assert.equal(E.etaPhase(eta, true, t0 + 8 * MIN), "usual", "past the median but inside the long end is still ordinary");
  assert.equal(E.etaPhase(eta, true, t0 + 10 * MIN), "usual");
  assert.equal(E.etaPhase(eta, true, t0 + 10 * MIN + 1), "long");
  assert.equal(E.etaPhase(eta, false, t0 + 1 * MIN), null);
  assert.equal(E.etaPhase(null, true, t0), null);
  // Time spent waiting for you isn't the agent's.
  const waited = E.readEta(meta({ waitedMs: 5 * MIN }));
  assert.equal(E.etaPhase(waited, true, t0 + 12 * MIN), "usual");
  assert.equal(E.workedMs(waited, t0 + 12 * MIN), 7 * MIN);
  assert.equal(E.workedMs(waited, t0 + 1 * MIN), 0, "never negative");
  // A usual under half a minute is over before it is read.
  assert.equal(E.etaPhase(E.readEta(meta({ usualMs: 20_000, longMs: 40_000 })), true, t0 + 1000), null);
  // How the usual is said.
  assert.deepEqual(E.usualParts(20_000), { n: 20, unit: "s" });
  assert.deepEqual(E.usualParts(31_000), { n: 30, unit: "s" });
  assert.deepEqual(E.usualParts(50_000), { n: 1, unit: "min" });
  assert.deepEqual(E.usualParts(6 * MIN), { n: 6, unit: "min" });
  assert.deepEqual(E.usualParts(89 * MIN), { n: 89, unit: "min" });
  assert.deepEqual(E.usualParts(90 * MIN), { n: 1.5, unit: "h" });
  assert.deepEqual(E.usualParts(5 * 3600_000), { n: 5, unit: "h" });
}

// ── The durations on disk: atomic, capped, tolerant ──
{
  const dir = await mkdtemp(join(tmpdir(), "faro-eta-"));
  try {
    const file = join(dir, "faro-eta.json");
    const a = new SE.Durations();
    await a.enable(file);
    assert.equal(a.stats("k"), null);
    for (let i = 1; i <= 4; i++) a.add("k", i * 60_000);
    assert.equal(a.stats("k"), null, "four");
    a.add("k", 5 * 60_000);
    assert.deepEqual(a.stats("k"), { usualMs: 180_000, longMs: 300_000, n: 5 });
    await a.flush();
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { v: 1, keys: { k: [60_000, 120_000, 180_000, 240_000, 300_000] } });
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), [], "written whole, no temp file left");
    // A second daemon run reads it, and what it added before the read finished comes after.
    const b = new SE.Durations();
    b.add("k", 900_000);
    await b.enable(file);
    assert.equal(b.stats("k").n, 6);
    assert.equal(b.count(), 1);
    b.forget();
    assert.equal(b.count(), 0);
    await b.flush();
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).keys, {});
    // Junk on disk starts from here instead of failing.
    await writeFile(file, "{ not json");
    const c = new SE.Durations();
    await c.enable(file);
    c.add("x", 1000);
    assert.equal(c.count(), 1);
    await writeFile(file, JSON.stringify({ v: 1, keys: { y: [1000, "z"], z: "no" } }));
    const d = new SE.Durations();
    await d.enable(file);
    assert.equal(d.count(), 1);
    for (const x of [a, b, c, d]) x.reset();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── The hooks: a turn starts, the line is written; it ends, the line goes and the duration is kept ──
{
  const handlers = new Map();
  const server = {
    addHook(name, fn) {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return () => handlers.set(name, (handlers.get(name) ?? []).filter((x) => x !== fn));
    },
  };
  const fire = async (name, payload, ctx) => {
    for (const fn of handlers.get(name) ?? []) await fn(payload, ctx);
  };
  let clock = Date.parse("2026-12-01T12:00:00.000Z");
  const writes = [];
  const paseoFor = (model = "claude-opus-4-7") => ({
    agents: {
      ref: () => ({
        timeline: { refetch: async () => ({ entries: [{ item: { type: "user_message", text: "make the thing" } }] }) },
        refresh: async () => ({ agent: { model } }),
        setMetadata: async (patch) => void writes.push(patch),
      }),
    },
  });
  const cwd = join(tmpdir(), "work", "app");
  const agent = (o = {}) => ({ id: "a1", provider: "claude", cwd, background: false, metadata: { "faro.route.kind": "build" }, ...o });
  const key = E.etaKey(SP.projectOf(cwd), "build", TR.trackLane("claude", "claude-opus-4-7"));
  let setting = { eta: true };
  const store = new SE.Durations();
  const wire = SE.registerEta(server, { values: async () => setting, store, now: () => clock });
  const paseo = paseoFor();
  const ctx = { paseo };
  const lastWrite = () => writes.at(-1)?.["faro.eta"];

  // Too few turns on record: nothing is written, and nothing says "usually".
  await fire("agent.turn.before", { agent: agent(), turnId: "t1" }, ctx);
  assert.deepEqual(writes, []);
  clock += 2 * MIN;
  await fire("agent.turn.after", { agent: agent(), turnId: "t1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, [], "nothing to clear: no line was written");
  assert.equal(store.stats(key), null);
  for (const m of [4, 5, 6, 7]) store.add(key, m * MIN);
  assert.deepEqual(store.stats(key), { usualMs: 5 * MIN, longMs: 7.5 * MIN, n: 5 }, "the first turn's 2 min is the fifth");

  // Five on record: the next turn begins with the line.
  clock += 5 * MIN;
  await fire("agent.turn.before", { agent: agent(), turnId: "t2" }, ctx);
  assert.deepEqual(lastWrite(), { startedAt: new Date(clock).toISOString(), usualMs: 5 * MIN, longMs: 7.5 * MIN, n: 5 });
  // It ends: the line is cleared and the duration kept.
  clock += 6 * MIN;
  await fire("agent.turn.after", { agent: agent({ metadata: { "faro.route.kind": "build", "faro.eta": {} } }), turnId: "t2", outcome: { kind: "completed" } }, ctx);
  assert.equal(writes.at(-1)["faro.eta"], null);
  assert.equal(store.stats(key).n, 6);

  // A turn that failed or was stopped says nothing about how long this work takes.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "t3" }, ctx);
  clock += 30 * MIN;
  await fire("agent.turn.after", { agent: agent(), turnId: "t3", outcome: { kind: "failed", error: { message: "x" } } }, ctx);
  assert.equal(writes.at(-1)["faro.eta"], null, "the line still goes");
  assert.equal(store.stats(key).n, 6, "and nothing is recorded");

  // The time spent waiting for your permission answer isn't the agent's: 3 of these 8 minutes were yours.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "t4" }, ctx);
  const began = clock;
  clock += 1 * MIN;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r1" } }, ctx);
  clock += 3 * MIN;
  await fire("agent.permission.after", { agent: agent(), requestId: "r1", resolution: {} }, ctx);
  assert.deepEqual(lastWrite(), { startedAt: new Date(began).toISOString(), usualMs: lastWrite().usualMs, longMs: lastWrite().longMs, n: lastWrite().n, waitedMs: 3 * MIN }, "the line carries what was waited");
  clock += 4 * MIN;
  const before = store.stats(key).n;
  await fire("agent.turn.after", { agent: agent(), turnId: "t4", outcome: { kind: "completed" } }, ctx);
  assert.equal(store.stats(key).n, before + 1);
  assert.equal(E.etaPhase(E.readEta({ "faro.eta": { startedAt: new Date(began).toISOString(), usualMs: 5 * MIN, longMs: 7.5 * MIN, n: 5, waitedMs: 3 * MIN } }), true, began + 8 * MIN), "usual");
  // Two requests open at once count from the first to the last answer; an answer for a request it never saw still closes one.
  await fire("agent.turn.before", { agent: agent(), turnId: "t5" }, ctx);
  const t5 = clock;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r1" } }, ctx);
  clock += 1 * MIN;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r2" } }, ctx);
  clock += 1 * MIN;
  await fire("agent.permission.after", { agent: agent(), requestId: "r1", resolution: {} }, ctx);
  clock += 1 * MIN;
  await fire("agent.permission.after", { agent: agent(), requestId: "unknown", resolution: {} }, ctx);
  assert.equal(lastWrite().waitedMs, 3 * MIN);
  clock += 2 * MIN;
  await fire("agent.turn.after", { agent: agent(), turnId: "t5", outcome: { kind: "completed" } }, ctx);
  assert.ok(t5 > 0);
  // A request left open when the turn ends counts to its end.
  await fire("agent.turn.before", { agent: agent(), turnId: "t6" }, ctx);
  clock += 2 * MIN;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r9" } }, ctx);
  clock += 4 * MIN;
  const n6 = store.stats(key).n;
  await fire("agent.turn.after", { agent: agent(), turnId: "t6", outcome: { kind: "completed" } }, ctx);
  assert.equal(store.stats(key).n, Math.min(n6 + 1, 40));

  // A hidden helper is not timed. A turn of another model keeps its own list.
  writes.length = 0;
  const n = store.stats(key).n;
  await fire("agent.turn.before", { agent: agent({ background: true }), turnId: "b1" }, ctx);
  clock += 10 * MIN;
  await fire("agent.turn.after", { agent: agent({ background: true }), turnId: "b1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, []);
  assert.equal(store.stats(key).n, n);
  const sonnet = { paseo: paseoFor("claude-sonnet-5-5") };
  await fire("agent.turn.before", { agent: agent(), turnId: "m1" }, sonnet);
  assert.deepEqual(writes, [], "a model with no turns on record has no usual");
  clock += 1 * MIN;
  await fire("agent.turn.after", { agent: agent(), turnId: "m1", outcome: { kind: "completed" } }, sonnet);

  // An older turn's end that arrives after the next one began isn't the next one's end.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "n2" }, ctx);
  const count = store.stats(key).n;
  await fire("agent.turn.after", { agent: agent(), turnId: "n1", outcome: { kind: "completed" } }, ctx);
  assert.equal(store.stats(key).n, count);
  clock += 1 * MIN;
  await fire("agent.turn.after", { agent: agent(), turnId: "n2", outcome: { kind: "completed" } }, ctx);

  // Under half a minute: no line, and a line left from before goes.
  const quick = new SE.Durations();
  const quickKey = E.etaKey(SP.projectOf(cwd), "build", TR.trackLane("claude", "claude-opus-4-7"));
  for (let i = 0; i < 6; i++) quick.add(quickKey, 10 * SEC);
  wire.dispose();
  const wire2 = SE.registerEta(server, { values: async () => setting, store: quick, now: () => clock });
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent({ metadata: { "faro.route.kind": "build", "faro.eta": { startedAt: "x" } } }), turnId: "q1" }, ctx);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]["faro.eta"], null);
  await fire("agent.turn.after", { agent: agent(), turnId: "q1", outcome: { kind: "completed" } }, ctx);

  // The setting off: nothing recorded, nothing written, and a line left from before is cleared.
  setting = { eta: false };
  writes.length = 0;
  const before2 = quick.stats(quickKey).n;
  await fire("agent.turn.before", { agent: agent({ metadata: { "faro.route.kind": "build", "faro.eta": {} } }), turnId: "o1" }, ctx);
  clock += 1 * MIN;
  await fire("agent.turn.after", { agent: agent({ metadata: { "faro.route.kind": "build", "faro.eta": {} } }), turnId: "o1", outcome: { kind: "completed" } }, ctx);
  assert.equal(quick.stats(quickKey).n, before2, "off records nothing");
  assert.deepEqual(writes.map((w) => w["faro.eta"]), [null]);
  wire2.dispose();
  assert.equal((handlers.get("agent.turn.before") ?? []).length, 0, "the hooks are taken off with the plugin");
  for (const x of [store, quick]) x.reset();
}

console.log("eta: ok");
