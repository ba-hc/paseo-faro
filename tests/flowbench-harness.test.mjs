// Unit tests for the flow-bench runner. No daemon, no network: everything here runs on a laptop.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import example from "../bench/flows/flows/_example.mjs";
import * as lib from "../bench/flows/lib.mjs";
import * as report from "../bench/flows/report.mjs";
import * as run from "../bench/flows/run.mjs";
import { readPr } from "../shared/contracts.ts";

async function tempDir(prefix) {
  return mkdtemp(join(tmpdir(), `faro-flowbench-${prefix}-`));
}

async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}

// ── The flow module we wrote ────────────────────────────────────────────────

test("the example flow has the contract's shape", async () => {
  assert.equal(example.id, "_example");
  assert.equal(example.kind, "smoke");
  assert.ok(Number.isFinite(example.limitS) && example.limitS <= 900);
  assert.ok(Array.isArray(example.items) && example.items.length > 0);
  for (const name of ["setup", "faro", "score", "dry"]) assert.equal(typeof example[name], "function", name);
  assert.deepEqual(run.validateFlow(example, "_example.mjs"), []);
  assert.equal(example.title, "Starting work");
  // The title is a 1.x heading: it may sit in the 2.0 FLOWS.md or in the archived 1.x file.
  const docs = [
    await readFile(new URL("../docs/FLOWS.md", import.meta.url), "utf8"),
    await readFile(new URL("../docs/archive/FLOWS-1.x.md", import.meta.url), "utf8"),
  ].join("\n");
  assert.match(docs, new RegExp(`^#{2,3} ${example.title}$`, "m"));
});

test("every canned answer gets the exact smoke score", () => {
  const item = example.items[0];
  assert.deepEqual(example.score(item, { output: "BENCH-OK" }), { pass: true, details: "found BENCH-OK" });
  assert.deepEqual(example.score(item, { output: "WRONG-OK" }), { pass: false, details: "missing BENCH-OK" });
  assert.deepEqual(example.score(item, { output: "" }), { pass: false, details: "missing BENCH-OK" });
  assert.deepEqual(example.score(item, { output: '{"garbled":' }), { pass: false, details: "missing BENCH-OK" });
  assert.deepEqual(example.score(item, {}), { pass: false, details: "missing BENCH-OK" });
});

// ── Arguments ───────────────────────────────────────────────────────────────

test("parseArgs reads every flag and rejects bad ones", () => {
  assert.deepEqual(run.parseArgs([]), {
    round: null,
    flows: null,
    arms: ["faro", "plain"],
    par: 3,
    items: null,
    list: false,
    dry: false,
    help: false,
  });
  const parsed = run.parseArgs(["--round", "fl1", "--flows", "council,hive", "--arms", "faro", "--par", "2", "--items", "q1,q2"]);
  assert.equal(parsed.round, "fl1");
  assert.deepEqual(parsed.flows, ["council", "hive"]);
  assert.deepEqual(parsed.arms, ["faro"]);
  assert.equal(parsed.par, 2);
  assert.deepEqual(parsed.items, ["q1", "q2"]);
  assert.equal(run.parseArgs(["--dry"]).dry, true);
  assert.equal(run.parseArgs(["--list"]).list, true);
  assert.equal(run.parseArgs(["--round=fl2"]).round, "fl2");
  assert.throws(() => run.parseArgs(["--par", "0"]), /--par/);
  assert.throws(() => run.parseArgs(["--par", "two"]), /whole number/);
  assert.throws(() => run.parseArgs(["--round"]), /needs a value/);
  assert.throws(() => run.parseArgs(["--nope"]), /unknown flag/);
  assert.throws(() => run.parseArgs(["stray"]), /unexpected argument/);
  assert.throws(() => run.parseArgs(["--arms", "faro,claude"]), /unknown arm/);
});

// ── Loading and validation ──────────────────────────────────────────────────

test("loadFlows skips underscored files, loads by name, and reports bad modules", async () => {
  const dir = await tempDir("load");
  try {
    const valid = (id, kind) => `export default {
      id: ${JSON.stringify(id)}, title: "Starting work", kind: ${JSON.stringify(kind)}, limitS: 600,
      items: [{ id: "q1" }],
      async faro() { return { output: "f" }; },
      ${kind === "quality" ? 'async plain() { return { output: "p" }; },' : ""}
      score() { return ${kind === "quality" ? "{ score: 1, max: 1 }" : "{ pass: true }"}; },
    };`;
    await writeFile(join(dir, "alpha.mjs"), valid("alpha", "quality"));
    await writeFile(join(dir, "_hidden.mjs"), valid("_hidden", "smoke"));
    await writeFile(join(dir, "bad-id.mjs"), valid("wrong", "smoke"));
    await writeFile(
      join(dir, "bad-limit.mjs"),
      valid("bad-limit", "smoke").replace("limitS: 600", "limitS: 901"),
    );
    await writeFile(join(dir, "bad-items.mjs"), valid("bad-items", "smoke").replace('items: [{ id: "q1" }]', 'items: [{ id: "q1" }, { id: "q1" }]'));

    const loaded = await run.loadFlows(dir);
    assert.deepEqual(loaded.flows.map((flow) => flow.id), ["alpha"]);
    assert.equal(loaded.errors.length, 3);
    assert.ok(loaded.errors.some((error) => /id "wrong"/.test(error.message)));
    assert.ok(loaded.errors.some((error) => /limitS/.test(error.message)));
    assert.ok(loaded.errors.some((error) => /duplicate item id/.test(error.message)));

    const named = await run.loadFlows(dir, ["_hidden"]);
    assert.deepEqual(named.flows.map((flow) => flow.id), ["_hidden"]);
    assert.deepEqual(named.errors, []);

    const missing = await run.loadFlows(dir, ["not-here"]);
    assert.equal(missing.flows.length, 0);
    assert.match(missing.errors[0].message, /not found/);

    assert.deepEqual(run.validateFlow({ ...example, limitS: 900 }, "_example.mjs"), []);
    assert.ok(run.validateFlow({ ...example, limitS: 901 }, "_example.mjs").length > 0);
    assert.ok(run.validateFlow({ ...example, id: "other" }, "_example.mjs").length > 0);
    const noPlain = { ...example, id: "needs-plain", kind: "quality", plain: undefined };
    assert.ok(run.validateFlow(noPlain, "needs-plain.mjs").some((message) => /plain/.test(message)));
  } finally {
    await cleanup(dir);
  }
});

// ── Real RPC schemas ────────────────────────────────────────────────────────

test("the runner parses RPC inputs with the real shared zod schemas", async () => {
  assert.equal(readPr.name, "faro.pr");
  assert.equal(readPr.input.parse({ cwd: "/tmp/job" }).cwd, "/tmp/job");
  assert.throws(() => readPr.input.parse({}), /cwd|invalid/i);

  const contracts = await lib.loadRpcContracts();
  assert.ok(contracts.size >= 54, `only ${contracts.size} contracts`);
  assert.ok(contracts.has("faro.pr"));
  assert.deepEqual(lib.validateRpcInput("faro.pr", { cwd: "/tmp/job" }, contracts), { cwd: "/tmp/job" });
  assert.throws(() => lib.validateRpcInput("faro.pr", {}, contracts));
  assert.throws(() => lib.validateRpcInput("faro.not-a-real-rpc", {}, contracts), /unknown RPC/);

  const ctx = lib.createDryCtx({ flow: "_example" });
  await example.dry(ctx);
  await assert.rejects(async () => ctx.rpc("faro.pr", {}));
  await assert.rejects(async () => ctx.rpc("faro.not-a-real-rpc", { cwd: "." }), /unknown RPC/);
  await assert.rejects(async () => ctx.workdir("x"), /not available/);
});

// ── Cost ────────────────────────────────────────────────────────────────────

const V2_SCHEMA = `create table session_v2 (
  id text primary key, directory text, model text, cost real,
  tokens_input integer, tokens_output integer, tokens_reasoning integer,
  tokens_cache_read integer, tokens_cache_write integer, idle_outcome text,
  parent_id text, title text, time_created integer
)`;

function insertV2(db, row) {
  db.prepare(
    "insert into session_v2 (id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, idle_outcome, parent_id, title, time_created) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    row.id,
    row.directory,
    row.model,
    row.cost ?? 0,
    row.input ?? 0,
    row.output ?? 0,
    row.reasoning ?? 0,
    row.cacheRead ?? 0,
    row.cacheWrite ?? 0,
    null,
    null,
    row.id,
    row.time ?? 1,
  );
}

test("prices fall back to flash and report the unknown model", () => {
  const known = lib.resolvePrice(lib.DEFAULT_PRICES, "opencode-go/deepseek-v4.1-flash");
  assert.deepEqual(known.price, [0.15, 0.6, 0.003]);
  assert.equal(known.unknown, false);
  const alias = lib.resolvePrice(lib.DEFAULT_PRICES, "deepseek-v4.1-flash");
  assert.deepEqual(alias.price, [0.15, 0.6, 0.003]);
  const unknown = lib.resolvePrice(lib.DEFAULT_PRICES, "acme/mystery");
  assert.deepEqual(unknown.price, [0.15, 0.6, 0.003]);
  assert.equal(unknown.unknown, true);
});

test("cost math reads session_v2, filters by directory, and prices tokens", async () => {
  const dir = await tempDir("cost");
  try {
    const cwd = join(dir, "katas", "job");
    const dbPath = join(dir, "opencode.db");
    const db = new DatabaseSync(dbPath);
    db.exec(V2_SCHEMA);
    const flash = JSON.stringify({ providerID: "opencode-go", id: "deepseek-v4.1-flash" });
    insertV2(db, {
      id: "inside",
      directory: cwd,
      model: flash,
      input: 1_000_000,
      output: 500_000,
      reasoning: 250_000,
      cacheRead: 10_000_000,
      cost: 99,
    });
    insertV2(db, { id: "outside", directory: join(dir, "katas", "job2"), model: flash, input: 9_000_000 });
    insertV2(db, {
      id: "unknown",
      directory: join(cwd, "sub"),
      model: JSON.stringify({ providerID: "acme", id: "mystery" }),
      input: 1_000_000,
    });
    insertV2(db, { id: "outside-parent", directory: dir, model: flash, input: 5_000_000 });
    db.close();

    const result = lib.costFromDatabases([dbPath], cwd);
    assert.ok(Math.abs(result.usd - 0.78) < 1e-9, `usd ${result.usd}`);
    assert.deepEqual(result.tokens, { input: 2_000_000, output: 500_000, reasoning: 250_000, cacheRead: 10_000_000 });
    assert.equal(result.sessions, 2);
    assert.deepEqual(result.unknownModels, ["acme/mystery"]);

    const empty = lib.costFromDatabases([join(dir, "absent.db")], cwd);
    assert.deepEqual(empty, { usd: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0 }, sessions: 0, unknownModels: [] });

    const discovered = lib.discoverDbPaths({ OPENCODE_DB: dbPath, XDG_DATA_HOME: join(dir, "xdg") }, dir);
    assert.ok(discovered.includes(dbPath));
  } finally {
    await cleanup(dir);
  }
});

test("cost math understands the OpenCode 1.x session/message fallback", async () => {
  const dir = await tempDir("cost-old");
  try {
    const cwd = join(dir, "job");
    const dbPath = join(dir, "old.db");
    const db = new DatabaseSync(dbPath);
    db.exec("create table session (id text primary key, directory text)");
    db.exec("create table message (session_id text, data text)");
    db.prepare("insert into session (id, directory) values (?, ?)").run("s1", cwd);
    db.prepare("insert into session (id, directory) values (?, ?)").run("s2", join(dir, "elsewhere"));
    db.prepare("insert into message (session_id, data) values (?, ?)").run(
      "s1",
      JSON.stringify({
        role: "assistant",
        providerID: "opencode-go",
        modelID: "deepseek-v4.1-flash",
        cost: 123,
        tokens: { input: 1_000_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    );
    db.prepare("insert into message (session_id, data) values (?, ?)").run("s1", JSON.stringify({ role: "user" }));
    db.close();

    const result = lib.costFromDatabases([dbPath], cwd);
    assert.equal(result.sessions, 1);
    assert.equal(result.tokens.input, 1_000_000);
    assert.ok(Math.abs(result.usd - 0.15) < 1e-9, `usd ${result.usd}`);
    assert.deepEqual(result.unknownModels, []);
  } finally {
    await cleanup(dir);
  }
});

// ── Timeouts and busy agents ────────────────────────────────────────────────

test("withTimeout resolves fast work and rejects slow work with a timeout code", async () => {
  assert.equal(await lib.withTimeout(Promise.resolve(7), 1_000), 7);
  await assert.rejects(
    () => lib.withTimeout(new Promise(() => {}), 20, "slow thing"),
    (error) => error.code === "TIMEOUT" && /slow thing timed out/.test(error.message),
  );
});

test("poll returns the first truthy value and throws at its limit", async () => {
  const ctx = lib.createCtx({ round: "fl1", arm: "faro", flow: "demo", item: "q1", log: () => {} });
  let calls = 0;
  assert.equal(await ctx.poll(() => (++calls === 3 ? "ready" : null), { everyS: 0.01, limitS: 1 }), "ready");
  await assert.rejects(() => ctx.poll(() => false, { everyS: 0.01, limitS: 0.03 }), /poll timed out/);
});

test("the agent-id and plain-text extractors read the CLIs' JSON", () => {
  assert.equal(lib.extractAgentId('{"agentId":"agt_1"}'), "agt_1");
  assert.equal(lib.extractAgentId('banner\n{"agents":[{"id":"agt_2"}]}'), "agt_2");
  assert.equal(lib.extractAgentId("no ids here"), null);
  assert.equal(lib.extractPlainText('{"type":"text","part":{"type":"text","text":"hello"}}\n'), "hello");
  assert.equal(lib.extractPlainText("plain answer"), "plain answer");
  assert.equal(lib.extractPlainText(""), "");
});

test("workdir makes a fresh git folder and the file helpers stay inside it", async () => {
  const dir = await tempDir("workdir");
  const before = process.env.FARO_FLOW_KATAS;
  try {
    process.env.FARO_FLOW_KATAS = join(dir, "katas");
    const ctx = lib.createCtx({ round: "fl1", arm: "faro", flow: "demo", item: "q1", log: () => {} });
    const cwd = await ctx.workdir("q1");
    assert.ok(cwd.startsWith(join(dir, "katas")));
    assert.match(cwd.replace(/\\/g, "/"), /flows-fl1-faro-demo-q1-[0-9a-f]{6}$/);
    assert.ok(existsSync(join(cwd, ".git")), "git init ran");
    await ctx.writeFile(cwd, "nested/a.txt", "hello");
    assert.equal(await ctx.readFile(cwd, "nested/a.txt"), "hello");
    await assert.rejects(() => ctx.readFile(cwd, "../outside.txt"), /escapes/);
    assert.equal(run.first4k("x".repeat(5_000)).length, 4_096);
  } finally {
    if (before === undefined) delete process.env.FARO_FLOW_KATAS;
    else process.env.FARO_FLOW_KATAS = before;
    await cleanup(dir);
  }
});

test("the busy-agent filter matches roundds.sh", () => {
  assert.equal(lib.isInside("/k/job", "/k/job"), true);
  assert.equal(lib.isInside("/k/job/sub", "/k/job"), true);
  assert.equal(lib.isInside("/k/job2", "/k/job"), false);
  assert.equal(lib.isInside("/elsewhere", "/k/job"), false);
  assert.equal(lib.isInside("/home/me/Work/katas/a", "/home/me/Work/katas", "/home/me"), true);

  const agents = [
    { id: "running", cwd: "/k/job", status: "running" },
    { id: "init", cwd: "/k/job/sub", status: "initializing" },
    { id: "idle", cwd: "/k/job", status: "idle" },
    { id: "error", cwd: "/k/job", status: "error" },
    { id: "closed", cwd: "/k/job", status: "closed" },
    { id: "other", cwd: "/k/job2", status: "running" },
    { id: "archived", cwd: "/k/job", status: "running", archivedAt: "2026-01-01" },
    { agent: { id: "wrapped", cwd: "/k/job", status: "running" } },
  ];
  assert.deepEqual(
    lib.busyAgents(agents, "/k/job").map((agent) => agent.id),
    ["running", "init", "wrapped"],
  );
  assert.equal(lib.agentsUnder(agents, "/k/job").length, 7);
});

// ── One arm end to end (no workdir, so no daemon and no disk) ───────────────

test("runArm records score, cost zeros, and errors without throwing", async () => {
  const flow = {
    id: "fake",
    title: "Starting work",
    kind: "quality",
    limitS: 5,
    items: [{ id: "q1" }],
    async faro() {
      return { output: "right" };
    },
    async plain() {
      return { output: "wrong" };
    },
    score(item, result) {
      return result.output === "right" ? { score: 1, max: 1, details: "right" } : { score: 0, max: 1, details: "wrong" };
    },
  };
  const faro = await run.runArm({ flow, item: flow.items[0], arm: "faro", round: "t", log: () => {} });
  assert.equal(faro.error, null);
  assert.equal(faro.score, 1);
  assert.equal(faro.max, 1);
  assert.equal(faro.sessions, 0);
  assert.equal(faro.usd, 0);
  assert.equal(faro.output, "right");

  const plain = await run.runArm({ flow, item: flow.items[0], arm: "plain", round: "t", log: () => {} });
  assert.equal(plain.score, 0);
  assert.equal(plain.details, "wrong");

  const broken = { ...flow, faro: async () => { throw new Error("boom"); } };
  const failed = await run.runArm({ flow: broken, item: broken.items[0], arm: "faro", round: "t", log: () => {} });
  assert.match(failed.error, /boom/);
  assert.equal(failed.score, 0);
  assert.equal(failed.output, "");

  const smoke = {
    id: "fake-smoke",
    title: "Starting work",
    kind: "smoke",
    limitS: 5,
    items: [{ id: "q1" }],
    async faro() {
      return { output: "yes" };
    },
    score() {
      return { pass: true, details: "ok" };
    },
  };
  const passed = await run.runArm({ flow: smoke, item: smoke.items[0], arm: "faro", round: "t", log: () => {} });
  assert.equal(passed.pass, true);
  assert.equal(Object.hasOwn(passed, "score"), false);
});

// ── Report ──────────────────────────────────────────────────────────────────

function row(flow, item, arm, extra) {
  return {
    flow,
    title: "Starting work",
    item,
    arm,
    kind: "quality",
    ms: 60_000,
    usd: 0.1,
    tokens: { input: 1_000, output: 500, reasoning: 250, cacheRead: 10_000 },
    sessions: 1,
    score: 1,
    max: 1,
    details: "",
    output: "",
    error: null,
    ...extra,
  };
}

test("report renders per-flow means, verdicts, totals, and smoke passes", async () => {
  const root = await tempDir("report");
  try {
    const roundDir = join(root, "fl1");
    const faroDir = join(roundDir, "council", "q1");
    const faroDir2 = join(roundDir, "council", "q2");
    const plainDir = join(roundDir, "council", "q1");
    const plainDir2 = join(roundDir, "council", "q2");
    const smokeDir = join(roundDir, "_example", "hello");
    for (const dir of [faroDir, faroDir2, plainDir, plainDir2, smokeDir, join(roundDir, "broken", "q1")]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(faroDir, "faro.json"), JSON.stringify(row("council", "q1", "faro", { score: 1 })));
    await writeFile(join(faroDir2, "faro.json"), JSON.stringify(row("council", "q2", "faro", { score: 0.5 })));
    await writeFile(join(plainDir, "plain.json"), JSON.stringify(row("council", "q1", "plain", { score: 0.5, ms: 120_000, usd: 0.05 })));
    await writeFile(join(plainDir2, "plain.json"), JSON.stringify(row("council", "q2", "plain", { score: 0, ms: 120_000, usd: 0.05 })));
    await writeFile(
      join(smokeDir, "faro.json"),
      JSON.stringify({ flow: "_example", item: "hello", arm: "faro", kind: "smoke", pass: true, ms: 1_000, usd: 0, tokens: {}, sessions: 0, details: "found" }),
    );
    await writeFile(join(roundDir, "broken", "q1", "faro.json"), "{ not json");

    const loaded = report.loadRound("fl1", { root });
    assert.equal(loaded.results.length, 5);
    assert.equal(loaded.errors.length, 1);

    const built = report.buildReport(loaded);
    const council = built.flows.find((flow) => flow.id === "council");
    assert.ok(council);
    const faro = council.arms.find((arm) => arm.arm === "faro");
    const plain = council.arms.find((arm) => arm.arm === "plain");
    assert.equal(faro.items, 2);
    assert.equal(faro.meanScore, 0.75);
    assert.equal(faro.minutes, 2);
    assert.ok(Math.abs(faro.usd - 0.2) < 1e-9);
    assert.equal(faro.freshTokens, 3_500);
    assert.equal(plain.meanScore, 0.25);
    assert.deepEqual(council.verdict, { score: "wins", time: "wins", cost: "loses" });
    assert.equal(built.smoke[0].passed, 1);
    assert.equal(built.totals.find((arm) => arm.arm === "faro").meanScore, 0.75);

    assert.deepEqual(report.verdictFor({ meanScore: 1, minutes: 1, usd: 1 }, { meanScore: 1, minutes: 1, usd: 1 }), {
      score: "ties",
      time: "ties",
      cost: "ties",
    });
    assert.equal(report.verdictFor(null, { meanScore: 1 }), null);

    const markdown = report.renderMarkdown(built);
    assert.match(markdown, /# Flow bench report: fl1/);
    assert.match(markdown, /## council/);
    assert.match(markdown, /0\.750/);
    assert.match(markdown, /\$0\.200000/);
    assert.match(markdown, /Faro wins on score, wins on time, loses on cost/);
    assert.match(markdown, /PASS `_example`/);
    assert.match(markdown, /## Totals/);
  } finally {
    await cleanup(root);
  }
});
