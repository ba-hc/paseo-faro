/**
 * 1.25 runtime for a daemon that runs 24/7: per-agent maps with hard caps and archive pruning, hot
 * tree caches (affected, twice, cochange, the 2 s git summary) that serve a burst at once and drop a
 * folder when a turn ends, and the Wave 2/3 wiring: CriticFindings in reviewHandover, durationMs in
 * what a swarm step teaches the router, flight-capped thinking for delegates, and `rev_count` on the
 * native sidecar with the git CLI behind it.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const Git = await load("/server/git.ts");
const Native = await load("/server/native.ts");
const Affected = await load("/server/affected.ts");
const Twice = await load("/server/twice.ts");
const Cochange = await load("/server/cochange.ts");
const F = await load("/server/fleet.ts");
const Runtime = await load("/server/plugin/runtime.ts");
const Archive = await load("/server/hooks/archive.ts");
const Wire = await load("/server/contract-wire.ts");
const Reviewer = await load("/server/reviewer.ts");
const Flight = await load("/shared/flight.ts");

const made = [];
const saved = {};
for (const key of ["FARO_NATIVE", "FARO_NATIVE_BIN", "FARO_NATIVE_MANIFEST"]) saved[key] = process.env[key];

after(async () => {
  Git.setHotCaches(false);
  Native.nativeReset();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});

beforeEach(() => {
  // The git CLI answers everywhere unless a test brings its own sidecar: timings stay comparable.
  Native.nativeReset();
  process.env.FARO_NATIVE = "0";
  delete process.env.FARO_NATIVE_BIN;
  delete process.env.FARO_NATIVE_MANIFEST;
  Git.setHotCaches(false);
  Git.invalidateGitCache();
});

const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const put = async (dir, rel, body) => {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), body);
};

/** A small JS repository with three commits, a test that imports a source file, and history to co-change. */
async function makeRepo() {
  const dir = await temp("faro-v125-");
  git(dir, "init", "-q", "-b", "main");
  await put(dir, "package.json", JSON.stringify({ name: "v125", type: "module", scripts: { test: "node --test" } }));
  const body = (name) =>
    Array.from({ length: 12 }, (_, i) => `export function ${name}${i}(items) {\n  const out = [];\n  for (const item of items) if (item && item.id > ${i}) out.push({ ...item, seen: ${i} });\n  return out.sort((a, b) => a.id - b.id);\n}\n`).join("\n");
  await put(dir, "src/a.mjs", body("alpha"));
  await put(dir, "src/b.mjs", `import { alpha0 } from "./a.mjs";\n${body("beta")}`);
  await put(dir, "tests/a.test.mjs", `import { alpha1 } from "../src/a.mjs";\nimport test from "node:test";\ntest("a", () => alpha1([]));\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "one");
  for (const n of [2, 3]) {
    await put(dir, "src/a.mjs", `${body("alpha")}\nexport const rev${n} = ${n};\n`);
    await put(dir, "src/b.mjs", `import { alpha0 } from "./a.mjs";\n${body("beta")}\nexport const rev${n} = ${n};\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", `rev ${n}`);
  }
  return dir;
}

/** Median of `n` timed runs of `job`, in ms. */
async function median(n, job) {
  const times = [];
  for (let i = 0; i < n; i++) {
    const started = performance.now();
    await job();
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

// ── Bounded maps and archive pruning ─────────────────────────────────────────────────────────────

test("runtime: every per-agent map is capped, and forgetAgent prunes them all", () => {
  const runtime = Runtime.createRuntime({ onWarm() {} }, {});
  const max = Runtime.RUNTIME_AGENTS_MAX;
  for (let i = 0; i < max + 250; i++) {
    runtime.titles.set(`a${i}`, `title ${i}`);
    runtime.turnEnded(`a${i}`, i);
    runtime.checksEvaluated.add(`a${i}`);
    runtime.closedQuestionFor.set(`a${i}`, `t${i}`);
    runtime.parentOf.set(`a${i}`, "lead");
  }
  const sizes = runtime.sizes();
  for (const key of ["titles", "lastTurnAt", "checksEvaluated", "closedQuestionFor", "parentOf"]) assert.equal(sizes[key], max, `${key} stays at its cap`);
  // The oldest went first; the newest are all there.
  assert.equal(runtime.titles.has("a0"), false);
  assert.equal(runtime.titles.get(`a${max + 249}`), `title ${max + 249}`);
  // A set moves the key to the end, so a busy agent isn't the one let go.
  runtime.titles.set("a250", "again");
  runtime.titles.set("fresh", "new");
  assert.equal(runtime.titles.get("a250"), "again", "touched keys survive the next eviction");
  assert.equal(runtime.titles.has("a251"), false, "the oldest untouched key went instead");

  const last = `a${max + 249}`;
  runtime.threads.set("lead", new Map([[last, "running"]]));
  runtime.forgetAgent(last);
  assert.equal(runtime.titles.has(last), false);
  assert.equal(runtime.lastTurnAt.has(last), false);
  assert.equal(runtime.checksEvaluated.has(last), false);
  assert.equal(runtime.closedQuestionFor.has(last), false);
  assert.equal(runtime.parentOf.has(last), false);
  assert.equal(runtime.threads.get("lead").has(last), false, "a sibling entry goes with it");
  assert.equal(runtime.idleMinutes(last, false), undefined);
});

test("BoundedMap / BoundedSet keep Map and Set semantics under the cap", () => {
  const m = new Runtime.BoundedMap(3);
  m.set("a", 1).set("b", 2).set("c", 3).set("d", 4);
  assert.deepEqual([...m.keys()], ["b", "c", "d"]);
  assert.ok(m instanceof Map);
  const s = new Runtime.BoundedSet(2);
  s.add(1).add(2).add(1).add(3);
  assert.deepEqual([...s], [1, 3], "re-adding 1 made 2 the oldest");
});

test("archive hook: runtime, fleet ids and critic findings all forget the agent", async () => {
  const runtime = Runtime.createRuntime({ onWarm() {} }, {});
  const noop = () => undefined;
  const services = {
    waits: { forget: noop },
    interrupts: { forget: noop },
    limits: { cancel: noop },
    councils: { forget: noop },
    restarts: { forget: noop },
    guards: { forget: noop },
    claims: { release: noop },
    spend: { forget: noop },
    visual: { forget: noop },
  };
  let hook = null;
  const ctx = { server: { addHook: (name, fn) => ((hook = fn), () => undefined) } };
  const arena = { arenas: { forget: async () => null }, arenaDone: async () => undefined };
  Archive.registerArchiveHook(ctx, services, runtime, arena);
  assert.equal(typeof hook, "function");

  const lead = "lead-archived-v125";
  runtime.titles.set(lead, "Lead");
  runtime.turnEnded(lead);
  runtime.checksEvaluated.add(lead);
  F.skipChecksTrack(lead);
  F.collectedReviews.add(lead);
  F.recordCriticFindings(lead, '```json\n[{"file":"src/a.ts","line":3,"sev":"high","fix":"guard the null"}]\n```');
  assert.equal(F.criticFindings.list(lead).length, 1, "the structured review was kept");
  assert.equal(F.checksSkippedFor(lead), true);

  await hook({ agent: { id: lead } }, { paseo: {} });
  assert.equal(runtime.titles.has(lead), false);
  assert.equal(runtime.lastTurnAt.has(lead), false);
  assert.equal(runtime.checksEvaluated.has(lead), false);
  assert.equal(F.checksSkippedFor(lead), false, "the fleet's skipped set forgot it");
  assert.equal(F.collectedReviews.has(lead), false);
  assert.deepEqual(F.criticFindings.list(lead), [], "CriticFindings.forget ran: no critic state leaks");
});

test("fleet: per-agent sets are capped at 500", () => {
  for (let i = 0; i < 700; i++) F.skipChecksTrack(`cap-${i}`);
  assert.ok(F.fleetSizes().checksSkipped <= 500);
  assert.equal(F.checksSkippedFor("cap-699"), true);
  assert.equal(F.checksSkippedFor("cap-0"), false);
  assert.equal(F.CHECKS_TRACKS_MAX, 500);
});

// ── Hot tree caches ──────────────────────────────────────────────────────────────────────────────

test("HotTree: bounded at 32 folders, expires after its TTL, and invalidation reaches related folders", () => {
  Git.setHotCaches(true);
  let now = 0;
  const hot = new Git.HotTree(Git.HOT_MAX, 2000, () => now);
  for (let i = 0; i < 40; i++) hot.set(`/repo/r${i}`, i);
  assert.equal(hot.size, 32);
  assert.equal(hot.get("/repo/r0"), undefined, "the oldest folder went");
  assert.equal(hot.get("/repo/r39"), 39);
  now = 1999;
  assert.equal(hot.get("/repo/r38"), 38, "still hot");
  now = 2000;
  assert.equal(hot.get("/repo/r38"), undefined, "expired");
  hot.set("/work/app", "app");
  hot.set("/work/app/pkg", "pkg");
  hot.set("/work/other", "other");
  Git.invalidateGitCache("/work/app");
  assert.equal(hot.get("/work/app"), undefined);
  assert.equal(hot.get("/work/app/pkg"), undefined, "a folder inside it too");
  assert.equal(hot.get("/work/other"), "other", "an unrelated folder stays");
  Git.setHotCaches(false);
  assert.equal(hot.size, 0, "turning the layer off empties it");
  hot.set("/x", 1);
  assert.equal(hot.get("/x"), undefined, "off: nothing is served");
});

test("warm caches: affected, gitSummary, cochange and twice answer >= 5x faster, and invalidation is instant", async () => {
  const repo = await makeRepo();
  Git.setHotCaches(true);
  const changes = [{ status: "M", path: "src/a.mjs" }];

  // affected: cold builds the import graph (git status, ls-files, reads); warm is the hot layer.
  Affected.resetAffected();
  let started = performance.now();
  const coldAnswer = await Affected.computeAffected(repo, changes);
  const affectedCold = performance.now() - started;
  const affectedWarm = await median(5, () => Affected.computeAffected(repo, changes));
  assert.deepEqual(await Affected.computeAffected(repo, changes), coldAnswer, "warm answer is the same");
  assert.ok(coldAnswer.tests.some((t) => /a\.test\.mjs$/.test(t.path ?? t)), "the test reaching src/a.mjs is found");
  assert.ok(affectedCold >= 5 * affectedWarm, `affected cold ${affectedCold.toFixed(2)} ms vs warm ${affectedWarm.toFixed(3)} ms`);

  // gitSummary's 2 s shared cache.
  Git.invalidateGitCache(repo);
  started = performance.now();
  const summary = await Git.sharedGitSummary(repo);
  const summaryCold = performance.now() - started;
  const summaryWarm = await median(5, () => Git.sharedGitSummary(repo));
  assert.equal(summary.isRepo, true);
  assert.ok(summaryCold >= 5 * summaryWarm, `gitSummary cold ${summaryCold.toFixed(2)} ms vs warm ${summaryWarm.toFixed(3)} ms`);

  // cochange: cold reads 500 commits and ls-files; warm skips even the rev-parse.
  Cochange.resetCoHistory();
  started = performance.now();
  const history = await Cochange.readCoHistory(repo);
  const coCold = performance.now() - started;
  const coWarm = await median(5, () => Cochange.readCoHistory(repo));
  assert.ok(history && /^[0-9a-f]{40}$/.test(history.head));
  assert.ok(coCold >= 5 * coWarm, `cochange cold ${coCold.toFixed(2)} ms vs warm ${coWarm.toFixed(3)} ms`);

  // twice: cold fingerprints the tree and indexes the corpus; warm is the hot layer.
  Twice.resetTwice();
  started = performance.now();
  const view = await Twice.readTwice(repo, { wait: true });
  const twiceCold = performance.now() - started;
  const twiceWarm = await median(5, () => Twice.readTwice(repo, { wait: true }));
  assert.equal(await Twice.readTwice(repo, { wait: true }), view, "the same view object is served warm");
  assert.ok(twiceCold >= 5 * twiceWarm, `twice cold ${twiceCold.toFixed(2)} ms vs warm ${twiceWarm.toFixed(3)} ms`);

  // A new file, then the turn ends (turn-after calls invalidateGitCache): every layer sees it at once.
  await put(repo, "src/added.mjs", `import { alpha2 } from "./a.mjs";\nexport const added = alpha2;\n`);
  Git.invalidateGitCache(repo);
  assert.ok((await Git.sharedGitSummary(repo)).files.some((f) => f.path === "src/added.mjs"), "gitSummary sees the new file");
  assert.equal((await Affected.folderGraph(repo)).files.has("src/added.mjs"), true, "affected sees the new file");
  assert.notEqual(await Twice.readTwice(repo, { wait: true }), view, "twice reads the tree again");

  // A new commit: cochange's hot HEAD goes with the invalidation.
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "added");
  Git.invalidateGitCache(repo);
  const moved = await Cochange.readCoHistory(repo);
  assert.notEqual(moved.head, history.head, "cochange follows the new HEAD");
});

test("hot caches are off by default: every read re-checks the tree (the unit tests' contract)", async () => {
  const repo = await makeRepo();
  Affected.resetAffected();
  await Affected.folderGraph(repo);
  await put(repo, "src/late.mjs", "export const late = 1;\n");
  assert.equal((await Affected.folderGraph(repo)).files.has("src/late.mjs"), true);
});

test("turn-after and allowed permissions invalidate the hot caches; contribute turns them on and disposes the pool", async () => {
  const turnAfter = await readFile(join(root, "server/hooks/turn-after.ts"), "utf8");
  assert.match(turnAfter, /invalidateGitCache\(agent\.cwd\)/);
  const permission = await readFile(join(root, "server/hooks/permission.ts"), "utf8");
  assert.match(permission, /invalidateGitCache\(agent\.cwd\)/);
  const contribute = await readFile(join(root, "server/plugin/contribute.ts"), "utf8");
  assert.match(contribute, /setHotCaches\(true\)/);
  assert.match(contribute, /worktreePool\.dispose\(\)/);
  const services = await readFile(join(root, "server/plugin/services.ts"), "utf8");
  assert.match(services, /new WorktreePool\(\)/);
});

// ── Wave 2/3 wiring ──────────────────────────────────────────────────────────────────────────────

const think = (...ids) => ids.map((id) => ({ id }));
const entries = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") }] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", thinkingOptions: think("low", "medium", "high", "xhigh") }] },
  { provider: "google", label: "Gemini", status: "ready", enabled: true, models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", thinkingOptions: think("low", "medium", "high") }] },
];

function fakePaseo() {
  const states = new Map();
  const created = [];
  const stateOf = (id) => {
    if (!states.has(id)) states.set(id, { status: "running", answer: "", meta: null });
    return states.get(id);
  };
  let next = 0;
  const paseo = {
    providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: [] }) },
    agents: {
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      create: async (opts) => {
        const id = `v125-child-${++next}`;
        created.push({ id, opts });
        return { id };
      },
      ref: (id) => ({
        refresh: async () => ({ agent: { id, status: stateOf(id).status, metadata: stateOf(id).meta } }),
        archive: async () => undefined,
        setMetadata: async () => ({}),
        current: () => null,
        waitForFinish: async () => ({ status: "idle", lastMessage: stateOf(id).answer, error: null }),
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "user_message", text: "Review the diff." } },
              { item: { type: "assistant_message", text: stateOf(id).answer } },
            ],
          }),
        },
      }),
    },
  };
  return { paseo, stateOf, created };
}

test("reviewHandover records structured findings in CriticFindings and keeps its text format", async () => {
  const { paseo, stateOf } = fakePaseo();
  const lead = "lead-critic-v125";
  stateOf(lead).status = "running";
  const review = (id, findings) => {
    stateOf(id).meta = { "faro.route.kind": "review", "faro.delegatedBy": lead, "faro.route.lane": "Codex" };
    stateOf(id).answer = `Two problems.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\``;
  };
  review("rev-v125-1", [
    { file: "src/a.ts", line: 4, sev: "high", fix: "Handle the empty list" },
    { file: "src/b.ts", sev: "low", fix: "Rename x" },
  ]);
  const first = await F.reviewHandover(paseo, "rev-v125-1");
  assert.ok(first);
  assert.match(first.text, /^Faro: your delegated review \(Codex\) finished\. Its findings:/);
  assert.match(first.text, /Fix the findings that are right, skip the rest, run the check once, and stop\./);
  assert.deepEqual(first.critic, { open: 2, resolved: 0, dismissed: 0, ignored: 0 });
  assert.equal(F.criticFindings.open(lead).length, 2);

  // A second review raises one again and drops the other: one ignored, one resolved, and the lead is told.
  review("rev-v125-2", [{ file: "src/a.ts", line: 5, sev: "high", fix: "Handle the empty list" }]);
  const second = await F.reviewHandover(paseo, "rev-v125-2");
  assert.deepEqual(second.critic, { open: 1, resolved: 1, dismissed: 0, ignored: 1 });
  assert.match(second.text, /1 of these was raised by an earlier review too and is still open/);

  // Prose only: nothing recorded, the text exactly as before.
  stateOf("rev-v125-3").meta = { "faro.route.kind": "review", "faro.delegatedBy": lead, "faro.route.lane": "Codex" };
  stateOf("rev-v125-3").answer = "Looks clean.";
  const prose = await F.reviewHandover(paseo, "rev-v125-3");
  assert.equal(prose.critic, undefined);
  assert.equal(prose.text, ["Faro: your delegated review (Codex) finished. Its findings:", "", "Looks clean.", "", "Fix the findings that are right, skip the rest, run the check once, and stop."].join("\n"));
  F.criticFindings.forget(lead);
});

test("recordCriticFindings works on any store (CriticFindings with an in-memory store)", () => {
  const data = new Map();
  const store = new Reviewer.CriticFindings({ store: { get: (k) => data.get(k), set: (k, v) => data.set(k, v) } });
  assert.equal(F.recordCriticFindings("t", "no json here", store), null);
  assert.deepEqual(F.recordCriticFindings("t", '[{"file":"x.ts","fix":"y"}]', store), { open: 1, resolved: 0, dismissed: 0, ignored: 0 });
  store.forget("t");
  assert.deepEqual(store.list("t"), []);
});

test("contract-wire: a swarm step's durationMs reaches track.record", async () => {
  const calls = [];
  const sink = { record: (...args) => calls.push(args) };
  const learn = Wire.hiveLearner(async () => ({ learnRouting: true }), sink);
  await learn({ lane: "codex/gpt-6.1", signal: "verified", agentId: "w1", durationMs: 41_250 });
  await learn({ lane: "codex/gpt-6.1", signal: "failed", agentId: "w2" });
  assert.deepEqual(calls[0], ["codex/gpt-6.1", "build", "verified", { durationMs: 41_250 }, "w1"]);
  assert.deepEqual(calls[1], ["codex/gpt-6.1", "build", "failed", null, "w2"]);
  const off = Wire.hiveLearner(async () => ({ learnRouting: false }), sink);
  await off({ lane: "x", signal: "verified", agentId: "w3", durationMs: 5 });
  assert.equal(calls.length, 2, "learning off records nothing");

  // The real Track keeps the latency on the outcome.
  const { Track } = await load("/server/track.ts");
  const t = new Track();
  await Wire.hiveLearner(async () => null, t)({ lane: "claude/opus", signal: "verified", agentId: "w4", durationMs: 1234.6 });
  assert.equal(t.count(), 1);
  t.reset();
});

test("fleet: flownPick only lowers thinking to the flight's ceiling", () => {
  const lane = { key: "codex/gpt-6.1", provider: "codex", model: "gpt-6.1", thinkingOptions: ["low", "medium", "high", "xhigh"] };
  const pick = { lane, thinking: "xhigh", score: 3, reasons: [] };
  assert.equal(F.flownPick(pick, { thinkingCeiling: "medium" }).thinking, "medium");
  assert.equal(F.flownPick(pick, { thinkingCeiling: "xhigh" }), pick, "at the ceiling: unchanged");
  assert.equal(F.flownPick({ ...pick, thinking: "low" }, { thinkingCeiling: "high" }).thinking, "low", "never raised");
  const opus = { ...pick, lane: { ...lane, thinkingOptions: ["high", "xhigh"] } };
  assert.equal(F.flownPick(opus, { thinkingCeiling: "medium" }).thinking, "xhigh", "nothing at or under the ceiling: the router's choice stays");
  assert.equal(F.flownPick({ ...pick, thinking: "default" }, { thinkingCeiling: "low" }).thinking, "default", "an unknown effort is left alone");
  assert.equal(F.flownPick({ ...pick, thinking: null }, { thinkingCeiling: "low" }).thinking, null);
});

test("faro_delegate: classifyFlight + capThinkingOption shape the child's thinking and size metadata", async () => {
  const cwd = await temp("faro-v125-delegate-");
  const { paseo, created } = fakePaseo();
  const tools = F.routingTools(async () => ({ routeTools: true }));
  const delegate = tools.find((t) => t.name === "faro_delegate");
  const caller = { id: "lead-flight-v125", workspaceId: null, cwd, provider: "claude/claude-opus-5-5" };

  // A short plan: solo, medium ceiling.
  await delegate.execute({ task: "Plan the rename of one helper.", kind: "plan" }, { agent: caller, paseo });
  const small = created.at(-1).opts;
  const flight = Flight.classifyFlight({ specBytes: Buffer.byteLength("Plan the rename of one helper."), kind: "plan", attempt: 1 });
  assert.equal(small.metadata["faro.flight.mode"], flight.mode);
  assert.equal(small.metadata["faro.flight.ceiling"], flight.thinkingCeiling);
  assert.equal(small.metadata["faro.route.size"], "small");
  assert.equal(F.sizeBucketOfAgent(small.metadata), "small");
  const offered = entries.flatMap((e) => e.models.map((m) => [`${e.provider}/${m.id}`, m.thinkingOptions.map((o) => o.id)]));
  const options = new Map(offered).get(small.config.provider) ?? [];
  const fitting = Flight.capThinkingOption(options, flight.thinkingCeiling);
  if (fitting && small.config.thinkingOptionId) {
    const rank = { low: 2, medium: 3, high: 4, xhigh: 5 };
    assert.ok(rank[small.config.thinkingOptionId] <= rank[flight.thinkingCeiling], `thinking ${small.config.thinkingOptionId} is capped at ${flight.thinkingCeiling}`);
  }

  // A large build spec: medium/large bucket, a higher ceiling.
  const big = `Build the export.\n${"Each row must carry the date, centre and state, paginated and filtered. ".repeat(120)}`;
  await delegate.execute({ task: big, kind: "build" }, { agent: caller, paseo });
  const large = created.at(-1).opts;
  assert.equal(large.metadata["faro.route.size"], "large");
  assert.equal(large.metadata["faro.flight.mode"], "orchestrator");
  assert.equal(large.metadata["faro.flight.ceiling"], "high");
});

// ── rev_count on the sidecar, with the CLI behind it ─────────────────────────────────────────────

const FAKE = `
import { createInterface } from "node:readline";
const count = process.env.FAKE_REV_COUNT;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  const reply = (data) => process.stdout.write(JSON.stringify({ id: request.id, ok: true, data }) + "\\n");
  const fail = (error) => process.stdout.write(JSON.stringify({ id: request.id, ok: false, error }) + "\\n");
  if (request.op === "ping") return reply({ version: "fake-1.0.0" });
  if (request.op === "rev_count" && count !== undefined) return reply({ count: Number(count) });
  return fail("unknown op");
});
`;

async function fakeSidecar(revCount) {
  const dir = await temp("faro-v125-bin-");
  const script = join(dir, "fake.mjs");
  await writeFile(script, FAKE);
  const sha256 = createHash("sha256").update(await readFile(script)).digest("hex");
  const manifest = join(dir, "manifest.json");
  await writeFile(manifest, JSON.stringify({ version: 1, binaries: { [`${process.platform}-${process.arch}`]: { sha256, version: "fake-1.0.0" } } }));
  delete process.env.FARO_NATIVE;
  process.env.FARO_NATIVE_BIN = script;
  process.env.FARO_NATIVE_MANIFEST = manifest;
  if (revCount === undefined) delete process.env.FAKE_REV_COUNT;
  else process.env.FAKE_REV_COUNT = String(revCount);
  Native.nativeReset();
}

test("rev_count: NativeOp has the 1.25 ops; gitRevCount uses the sidecar and falls back to the CLI", async () => {
  const repo = await makeRepo();
  // FARO_NATIVE=0: the CLI.
  assert.equal(await Git.gitRevCount(repo, 2), 2);
  assert.equal(await Git.gitRevCount(repo, 10), 3);
  assert.equal(await Git.gitRevCount(await temp("faro-v125-plain-"), 2), 0, "not a repository: 0");
  assert.equal(await Git.gitRevCount("relative/path", 2), 0);

  // A sidecar that answers rev_count: its count, capped at max.
  await fakeSidecar(7);
  assert.equal(await Git.gitRevCount(repo, 10), 7, "the sidecar's answer is used");
  assert.equal(await Git.gitRevCount(repo, 2), 2, "capped at max");
  assert.equal(Native.nativeStatus().enabled, true);

  // An older sidecar without rev_count: the CLI answers.
  await fakeSidecar(undefined);
  assert.equal(await Git.gitRevCount(repo, 10), 3, "unsupported op falls back to git");

  // A missing binary: the CLI answers.
  delete process.env.FARO_NATIVE;
  process.env.FARO_NATIVE_BIN = join(repo, "no-such-faro-native");
  Native.nativeReset();
  assert.equal(await Git.gitRevCount(repo, 10), 3, "missing binary falls back to git");

  const native = await readFile(join(root, "server/native.ts"), "utf8");
  for (const op of ["rev_count", "diff_numstat", "log_touches", "merkle_root"]) assert.match(native, new RegExp(`"${op}"`), `NativeOp has ${op}`);
  const open = await readFile(join(root, "server/hooks/open.ts"), "utf8");
  assert.match(open, /gitRevCount\(request\.cwd, 2/, "the open hook's history check goes through gitRevCount");
});
