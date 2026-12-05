/**
 * Unit tests for the smoke flow modules (bench/flows/flows/smoke-*.mjs).
 *
 * They import every module, check the runner's shape, parse every RPC input the modules can build
 * against the real zod contract, and feed each score() a right, a wrong, an empty and a garbled
 * result. Nothing here starts an agent or touches a daemon.
 */
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const contracts = await load("/shared/contracts.ts");
const turns = await load("/shared/turns.ts");
const accounts = await load("/shared/account-contracts.ts");

/** Every method a smoke module may call, matched to its real defineRpc contract. */
const RPC = {
  "faro.limit-options": accounts.limitOptions,
  "faro.limit-action": contracts.limitAction,
  "faro.answer": contracts.answerWait,
  "faro.turns-list": turns.turnsList,
  "faro.turn-restore": turns.turnRestore,
  "faro.turn-branch": turns.turnBranch,
  "faro.handoff-prepare": turns.handoffPrepare,
  "faro.handoff-start": turns.handoffStart,
  "faro.presence": contracts.reportPresence,
};

const MODULES = [
  ["smoke-many", "/bench/flows/flows/smoke-many.mjs"],
  ["smoke-turn", "/bench/flows/flows/smoke-turn.mjs"],
  ["smoke-cost", "/bench/flows/flows/smoke-cost.mjs"],
  ["smoke-attention", "/bench/flows/flows/smoke-attention.mjs"],
];

/** The methods each module promises to exercise (at least one sample for each). */
const EXPECTED_RPC = {
  "smoke-many": [],
  "smoke-turn": ["faro.limit-options", "faro.limit-action", "faro.answer"],
  "smoke-cost": ["faro.turns-list", "faro.turn-restore", "faro.turn-branch", "faro.handoff-prepare", "faro.handoff-start"],
  "smoke-attention": ["faro.presence"],
};

const HEADINGS = new Set([
  "In the composer",
  "Follow-up queue",
  "Many agents",
  "Delegation",
  "File claims",
  "When a turn ends",
  "Turn guard and Rewind",
  "Reading an answer",
  "Quota limit",
  "Snooze and wake",
  "Always rules",
  "Files a thread made",
  "Turns and cost",
  "Restore and Branch",
  "Handoff sheet",
  "Getting your attention",
  "The digest",
  "The status button",
  "Trust and the project check",
  "Repo trust",
  "The project check",
  "Recovery and automation",
  "Hand back",
  "Look",
  "Effects on Auto",
]);

const loaded = [];
for (const [name, path] of MODULES) loaded.push([name, await load(path)]);

const corrupt = (value) => {
  if (typeof value === "boolean") return !value;
  if (typeof value === "number") return value + 1;
  if (typeof value === "string") return "WRONG";
  return "WRONG";
};

for (const [name, mod] of loaded) {
  test(`${name}: the runner's shape`, () => {
    const flow = mod.default;
    assert.ok(flow && typeof flow === "object", `${name} has a default flow`);
    assert.equal(flow.id, name);
    assert.equal(typeof flow.title, "string");
    assert.ok(HEADINGS.has(flow.title), `${name} title is a docs heading: ${flow.title}`);
    assert.equal(flow.kind, "smoke");
    assert.equal(flow.plain, undefined, `${name} is faro-arm only`);
    assert.ok(Number.isInteger(flow.limitS) && flow.limitS >= 1 && flow.limitS <= 900, "limitS is under 900");
    assert.equal(typeof flow.faro, "function");
    assert.equal(typeof flow.score, "function");
    assert.ok(Array.isArray(flow.items) && flow.items.length > 0, "at least one item");
    if (flow.setup !== undefined) assert.equal(typeof flow.setup, "function");
    const ids = new Set();
    for (const item of flow.items) {
      assert.equal(typeof item.id, "string");
      assert.match(item.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${name}/${item.id} is kebab-case`);
      assert.ok(!ids.has(item.id), `duplicate item ${name}/${item.id}`);
      ids.add(item.id);
      assert.equal(typeof item.title, "string");
      assert.ok(HEADINGS.has(item.title), `${name}/${item.id} title is a docs heading: ${item.title}`);
      assert.ok(item.expect && typeof item.expect === "object" && !Array.isArray(item.expect), `${name}/${item.id} has expectations`);
      const keys = Object.keys(item.expect);
      assert.ok(keys.length > 0, `${name}/${item.id} expects something`);
      for (const key of keys) assert.equal(item.expect[key], true, `${name}/${item.id}.${key} expects true`);
    }
  });

  test(`${name}: every RPC input parses against its real zod schema`, () => {
    const samples = mod.default.rpcSamples;
    assert.ok(samples && typeof samples === "object", `${name} exports rpcSamples`);
    for (const method of EXPECTED_RPC[name]) assert.ok(method in samples, `${name} samples ${method}`);
    for (const [method, sample] of Object.entries(samples)) {
      const contract = RPC[method];
      assert.ok(contract, `${name} names a real RPC: ${method}`);
      assert.doesNotThrow(() => contract.input.parse(sample), `${name} ${method} input parses`);
    }
  });

  test(`${name}: score is exact on a right, wrong, empty and garbled result`, () => {
    const flow = mod.default;
    for (const item of flow.items) {
      const right = flow.score(item, { output: "ok", meta: item.expect });
      assert.equal(right.pass, true, `${name}/${item.id}: right result passes`);
      assert.ok(typeof right.details === "string" && right.details.length > 0);
      const wrongMeta = {};
      for (const [key, value] of Object.entries(item.expect)) wrongMeta[key] = corrupt(value);
      const wrong = flow.score(item, { output: "wrong", meta: wrongMeta });
      assert.equal(wrong.pass, false, `${name}/${item.id}: wrong result fails`);
      assert.match(wrong.details, /expected/);
      const empty = flow.score(item, { output: "", meta: {} });
      assert.equal(empty.pass, false, `${name}/${item.id}: empty result fails`);
      const garbled = flow.score(item, { output: 42, meta: null });
      assert.equal(garbled.pass, false, `${name}/${item.id}: garbled result fails`);
      const missing = flow.score(item, undefined);
      assert.equal(missing.pass, false, `${name}/${item.id}: a missing result fails`);
    }
  });
}

test("every title is a heading in docs/FLOWS.md or the archived 1.x flows", async () => {
  // The smoke titles are 1.x headings: the 2.0 FLOWS.md is short, so a title may sit in either file.
  const text = [await readFile(join(root, "docs", "FLOWS.md"), "utf8"), await readFile(join(root, "docs", "archive", "FLOWS-1.x.md"), "utf8")].join("\n");
  const headings = new Set(
    text
      .split(/\r?\n/)
      .map((line) => /^#{2,3} (.+?)\s*$/.exec(line)?.[1])
      .filter(Boolean),
  );
  for (const [name, mod] of loaded) {
    const flow = mod.default;
    assert.ok(headings.has(flow.title), `${name}: "${flow.title}" is a docs heading`);
    for (const item of flow.items) assert.ok(headings.has(item.title), `${name}/${item.id}: "${item.title}" is a docs heading`);
  }
});

test("the smoke fixtures stay small", async () => {
  const dir = join(root, "bench", "flows", "fixtures", "smoke");
  const walk = async (path) => {
    const entries = await readdir(path, { withFileTypes: true });
    const out = [];
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) out.push(...(await walk(full)));
      else out.push(full);
    }
    return out;
  };
  for (const file of await walk(dir)) {
    const info = await stat(file);
    assert.ok(info.size <= 30 * 1024, `${file} is under 30 KB (${info.size} bytes)`);
  }
});
