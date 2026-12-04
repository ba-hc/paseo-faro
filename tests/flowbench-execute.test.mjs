/**
 * The flow bench's own gate: every module we wrote has the contract shape, every RPC input we can
 * build parses with the real zod schema, every score() gives the exact expected number for a right,
 * a wrong, an empty and a garbled result, and every reference solution passes its hidden tests.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const url = (rel) => pathToFileURL(join(root, rel)).href;

// The real RPC contracts, so a sample that the daemon would refuse fails here.
const contractsShared = await import(url("shared/contracts.ts"));
const hive = await import(url("shared/hive.ts"));
const memory = await import(url("shared/memory-contracts.ts"));
const contractRpc = await import(url("shared/contract-rpc.ts"));

const contracts = {
  "faro.route": contractsShared.routeTask,
  "faro.hive.start": hive.hiveStart,
  "faro.hive.read": hive.hiveRead,
  "faro.hive.stop": hive.hiveStop,
  "faro.arena.judge": contractsShared.arenaJudge,
  "faro.memory.search": memory.memorySearch,
  "faro.memory.note": memory.memoryNote,
  "faro.memory.stats": memory.memoryStats,
  "faro.restart": contractsShared.restartAgent,
  "faro.trust": contractsShared.trustProject,
  "faro.autorun": contractsShared.autorunAction,
  "faro.contract.start": contractRpc.startContract,
};

const NAMES = ["routing", "hive", "arena", "memory", "restart", "contract-autorun"];
const TITLES = {
  routing: "Picking a model",
  hive: "Swarm, plan to land",
  arena: "Arena, start to keep",
  memory: "Memory, kept and recalled",
  restart: "Restart fresh",
  "contract-autorun": "Contract and drift",
};

const modules = {};
const samples = {};
for (const name of NAMES) {
  const loaded = await import(url(`bench/flows/flows/${name}.mjs`));
  modules[name] = loaded.default;
  samples[name] = loaded.rpcSamples;
}

const report = (passed, total) => JSON.stringify({ passed, total });

// ── Shape ────────────────────────────────────────────────────────────────────────────────────
for (const name of NAMES) {
  const flow = modules[name];
  assert.ok(flow, `${name}: default export missing`);
  assert.equal(flow.id, name, `${name}: id must be the file name`);
  assert.equal(flow.kind, "quality", `${name}: kind`);
  assert.equal(flow.title, TITLES[name], `${name}: title must be the FLOWS.md heading`);
  assert.ok(Array.isArray(flow.items) && flow.items.length > 0, `${name}: items`);
  const ids = flow.items.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, `${name}: duplicate item id`);
  for (const id of ids) assert.match(id, /^[a-z0-9][a-z0-9-]*$/, `${name}: item id ${id}`);
  assert.ok(Number.isFinite(flow.limitS) && flow.limitS > 0 && flow.limitS <= 900, `${name}: limitS`);
  for (const fn of ["setup", "faro", "plain", "score"]) assert.equal(typeof flow[fn], "function", `${name}: ${fn}`);
  assert.equal(flow.score.length, 2, `${name}: score(item, result)`);
  assert.ok(samples[name] && Object.keys(samples[name]).length, `${name}: rpcSamples`);
  for (const item of flow.items) assert.ok(Number.isFinite(item.total) && item.total > 0, `${name}: item total`);
}

// ── Every RPC input we build parses with the real schema ─────────────────────────────────────
const covered = new Set();
for (const name of NAMES) {
  for (const [rpc, sample] of Object.entries(samples[name])) {
    const contract = contracts[rpc];
    assert.ok(contract, `${name}: no real contract for ${rpc}`);
    const parsed = contract.input.parse(sample);
    assert.deepEqual(parsed, contract.input.parse(sample), `${name}: ${rpc} parses deterministically`);
    covered.add(rpc);
  }
}
for (const rpc of Object.keys(contracts)) assert.ok(covered.has(rpc), `no module builds ${rpc}`);

// ── score(): right, wrong, empty, garbled ────────────────────────────────────────────────────
function expectScore(flow, item, output, expected, why) {
  const got = flow.score(item, { output });
  assert.equal(got.max, 1, `${flow.id}/${item.id} ${why}: max`);
  assert.equal(got.score, expected, `${flow.id}/${item.id} ${why}: ${JSON.stringify(got)}`);
  assert.equal(flow.score(item, { output }).score, expected, `${flow.id}/${item.id} ${why}: deterministic`);
}

for (const item of modules.routing.items) {
  if (item.kind === "explore") {
    expectScore(modules.routing, item, `ANSWER: ${item.answer}`, 1, "right");
    expectScore(modules.routing, item, "ANSWER: src/other.mjs", 0, "wrong");
  } else {
    expectScore(modules.routing, item, report(item.total, item.total), 1, "right");
    expectScore(modules.routing, item, report(Math.max(0, item.total - 1), item.total), (item.total - 1) / item.total, "wrong");
  }
  expectScore(modules.routing, item, "", 0, "empty");
  expectScore(modules.routing, item, "I looked around but nothing conclusive.", 0, "garbled");
}

for (const [name, wrongPassed] of [
  ["hive", 6],
  ["arena", 3],
  ["memory", 1],
  ["restart", 1],
  ["contract-autorun", 3],
]) {
  const flow = modules[name];
  for (const item of flow.items) {
    expectScore(flow, item, report(item.total, item.total), 1, "right");
    expectScore(flow, item, report(wrongPassed, item.total), wrongPassed / item.total, "wrong");
    expectScore(flow, item, "", 0, "empty");
    expectScore(flow, item, "not a report at all", 0, "garbled");
    expectScore(flow, item, JSON.stringify({ passed: 1, total: 9999 }), 1 / item.total, "a forged total is ignored");
  }
}

// ── Reference solutions pass the hidden tests ────────────────────────────────────────────────
const fixture = (...parts) => join(root, "bench", "flows", "fixtures", ...parts);

async function overlay(source, destination) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await cp(from, to, { recursive: true, force: true });
    } else {
      await cp(from, to, { force: true });
    }
  }
}

const REFS = [
  { flow: "routing", base: "routing/quick", ref: "routing/ref/quick", hidden: "routing/hidden/quick.test.mjs", total: 2 },
  { flow: "routing", base: "routing/debug", ref: "routing/ref/debug", hidden: "routing/hidden/debug.test.mjs", total: 1 },
  { flow: "routing", base: "routing/build", ref: "routing/ref/build", hidden: "routing/hidden/build.test.mjs", total: 4 },
  { flow: "hive", base: "hive/base", ref: "hive/ref", hidden: "hive/hidden/hive.test.mjs", total: 12 },
  { flow: "arena", base: "arena/base", ref: "arena/ref", hidden: "arena/hidden/arena.test.mjs", total: 6 },
  { flow: "memory", base: "memory/base", ref: "memory/ref", hidden: "memory/hidden/memory.test.mjs", total: 3 },
  { flow: "restart", base: "restart/base", ref: "restart/ref", hidden: "restart/hidden/restart.test.mjs", total: 3 },
  { flow: "contract-autorun", base: "contract-autorun/base", ref: "contract-autorun/ref", hidden: "contract-autorun/hidden/contract.test.mjs", total: 6 },
];

for (const spec of REFS) {
  const dir = await mkdtemp(join(tmpdir(), "flowbench-ref-"));
  try {
    await cp(fixture(spec.base), dir, { recursive: true });
    await overlay(fixture(spec.ref), dir);
    const source = await readFile(fixture(spec.hidden), "utf8");
    await cp(fixture(spec.hidden), join(dir, "hidden.test.mjs"));
    assert.equal(source.length > 0, true, `${spec.flow}: hidden test is empty`);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "hidden.test.mjs"], { cwd: dir, encoding: "utf8", timeout: 180_000, env });
    const out = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    assert.equal(run.status, 0, `${spec.flow}: reference solution fails\n${out.slice(-3000)}`);
    assert.match(out, new RegExp(`# pass ${spec.total}\\b`), `${spec.flow}: expected ${spec.total} passing hidden tests\n${out.slice(-1500)}`);
    assert.match(out, /# fail 0\b/, `${spec.flow}: hidden failures\n${out.slice(-1500)}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── Fixtures stay small (each file under 30 KB) ──────────────────────────────────────────────
async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}
for (const flow of NAMES) {
  const dir = fixture(flow);
  for (const file of await walk(dir)) {
    const info = await stat(file);
    assert.ok(info.size < 30 * 1024, `${file.slice(root.length + 1)} is ${info.size} bytes (max 30 KB)`);
  }
}

console.log("ok: flowbench execute modules, RPC schemas, scores and reference solutions");
