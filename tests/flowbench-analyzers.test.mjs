// The quality flows for Faro's analyzers. These tests never start a daemon: they check the module
// contract, parse every RPC input the modules build against the real zod schemas, and feed each
// score() a right answer, a wrong one, an empty one and a garbled one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import affected, { rpcInputs as affectedRpcs } from "../bench/flows/flows/an-affected.mjs";
import ripple, { rpcInputs as rippleRpcs } from "../bench/flows/flows/an-ripple.mjs";
import breaking, { rpcInputs as breakingRpcs } from "../bench/flows/flows/an-breaking.mjs";
import twice, { rpcInputs as twiceRpcs } from "../bench/flows/flows/an-twice.mjs";
import house, { rpcInputs as houseRpcs } from "../bench/flows/flows/an-house.mjs";
import fragile, { rpcInputs as fragileRpcs } from "../bench/flows/flows/an-fragile.mjs";
import mutate, { rpcInputs as mutateRpcs } from "../bench/flows/flows/an-mutate.mjs";
import prove, { rpcInputs as proveRpcs } from "../bench/flows/flows/an-prove.mjs";
import boot, { rpcInputs as bootRpcs } from "../bench/flows/flows/an-boot.mjs";
import problems, { rpcInputs as problemsRpcs } from "../bench/flows/flows/an-problems.mjs";
import coverage, { rpcInputs as coverageRpcs } from "../bench/flows/flows/an-coverage.mjs";
import size, { rpcInputs as sizeRpcs } from "../bench/flows/flows/an-size.mjs";
import bench, { rpcInputs as benchRpcs } from "../bench/flows/flows/an-bench.mjs";
import envs, { rpcInputs as envsRpcs } from "../bench/flows/flows/an-envs.mjs";
import safety, { rpcInputs as safetyRpcs } from "../bench/flows/flows/an-safety.mjs";

import { affectedRead } from "../shared/affected-contracts.ts";
import { rippleRead } from "../shared/ripple-contracts.ts";
import { breakingRead } from "../shared/breaking-contracts.ts";
import { twiceRead } from "../shared/twice-contracts.ts";
import { houseRead } from "../shared/house-contracts.ts";
import { fragileRead } from "../shared/fragile-contracts.ts";
import { labMutate, labProve, labState } from "../shared/lab-contracts.ts";
import { bootRun, bootState } from "../shared/boot-contracts.ts";
import { problemsRun, problemsState } from "../shared/problems-contracts.ts";
import { coverageRun, coverageState } from "../shared/coverage-contracts.ts";
import { sizeRun, sizeState } from "../shared/size-contracts.ts";
import { benchRun, benchState } from "../shared/bench-contracts.ts";
import { envsRead } from "../shared/envs-contracts.ts";
import { hardChecksRpc } from "../shared/review-contracts.ts";
import { trustProject } from "../shared/contracts.ts";

const MODULES = [
  [affected, "an-affected", "Tests for this change", affectedRpcs],
  [ripple, "an-ripple", "Callers not updated", rippleRpcs],
  [breaking, "an-breaking", "Breaking for clients", breakingRpcs],
  [twice, "an-twice", "Written twice", twiceRpcs],
  [house, "an-house", "House checks", houseRpcs],
  [fragile, "an-fragile", "Handle with care", fragileRpcs],
  [mutate, "an-mutate", "Do the tests bite?", mutateRpcs],
  [prove, "an-prove", "Proof lab", proveRpcs],
  [boot, "an-boot", "Does it start?", bootRpcs],
  [problems, "an-problems", "New problems", problemsRpcs],
  [coverage, "an-coverage", "Lines no test ran", coverageRpcs],
  [size, "an-size", "Build size", sizeRpcs],
  [bench, "an-bench", "Faster or slower", benchRpcs],
  [envs, "an-envs", "Settings the change needs", envsRpcs],
  [safety, "an-safety", "Data at risk", safetyRpcs],
];

const CONTRACTS = new Map(
  [
    affectedRead,
    rippleRead,
    breakingRead,
    twiceRead,
    houseRead,
    fragileRead,
    labProve,
    labMutate,
    labState,
    bootRun,
    bootState,
    problemsRun,
    problemsState,
    coverageRun,
    coverageState,
    sizeRun,
    sizeState,
    benchRun,
    benchState,
    envsRead,
    hardChecksRpc,
    trustProject,
  ].map((contract) => [contract.name, contract]),
);

// ── Shape ───────────────────────────────────────────────────────────────────────────────────────

test("every analyzer flow has the contract's shape", () => {
  const ids = new Set();
  for (const [mod, id, title, rpcInputs] of MODULES) {
    assert.equal(mod.id, id, `${id}: id is the file name`);
    assert.equal(mod.title, title, `${id}: title is the FLOWS.md heading`);
    assert.equal(mod.kind, "quality", `${id}: both arms are scored`);
    assert.equal(typeof mod.limitS, "number");
    assert.ok(mod.limitS > 0 && mod.limitS <= 900, `${id}: limitS is at most 900`);
    assert.ok(Array.isArray(mod.items) && mod.items.length > 0, `${id}: has items`);
    assert.equal(typeof mod.setup, "function", `${id}: has setup`);
    assert.equal(typeof mod.faro, "function", `${id}: has a faro arm`);
    assert.equal(typeof mod.plain, "function", `${id}: has a plain arm`);
    assert.equal(typeof mod.score, "function", `${id}: has score`);
    assert.equal(typeof rpcInputs, "function", `${id}: exports its RPC inputs`);
    assert.ok(!ids.has(mod.id), `${id}: unique id`);
    ids.add(mod.id);
    const itemIds = new Set();
    for (const item of mod.items) {
      assert.equal(typeof item.id, "string");
      assert.ok(item.id.length > 0);
      assert.ok(!itemIds.has(item.id), `${id}: item id ${item.id} is unique`);
      itemIds.add(item.id);
    }
  }
  assert.equal(ids.size, 15);
});

// ── RPC inputs ─────────────────────────────────────────────────────────────────────────────────

test("every RPC input a flow can build parses with the real zod schema", () => {
  let checked = 0;
  for (const [mod, , , rpcInputs] of MODULES) {
    for (const item of mod.items) {
      for (const sample of rpcInputs(item)) {
        const contract = CONTRACTS.get(sample.method);
        assert.ok(contract, `${mod.id}: ${sample.method} is a real RPC`);
        assert.equal(contract.name, sample.method, `${mod.id}: contract name agrees`);
        const parsed = contract.input.parse(sample.input);
        assert.ok(parsed, `${mod.id}: ${sample.method} accepted its input`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 22, `checked ${checked} RPC inputs`);
});

test("every ctx.rpc call in a flow is covered by its exported inputs", async () => {
  const dir = new URL("../bench/flows/flows/", import.meta.url);
  for (const [, id, , rpcInputs] of MODULES) {
    const source = await readFile(fileURLToPath(new URL(`${id}.mjs`, dir)), "utf8");
    const used = new Set([...source.matchAll(/ctx\.rpc\("([^"]+)"/g)].map((m) => m[1]));
    const declared = new Set(rpcInputs({ id: "x" }).map((sample) => sample.method));
    for (const method of used) assert.ok(declared.has(method), `${id}: ${method} has a sample input`);
  }
});

// ── Scores: right, wrong, empty, garbled (and a partial where F1 is exercised) ────────────────

const CASES = [
  {
    mod: affected,
    item: { id: "reach" },
    right: '{"tests":["tests/format.test.mjs","tests/math.test.mjs"]}',
    partial: ['{"tests":["tests/math.test.mjs"]}', 0.667],
    wrong: '{"tests":["tests/text.test.mjs"]}',
  },
  {
    mod: ripple,
    item: { id: "greet" },
    right: '{"uses":["src/caller-d.mjs:2","src/caller-e.mjs:2"]}',
    partial: ['{"uses":["src/caller-d.mjs:2"]}', 0.667],
    wrong: '{"uses":["src/caller-a.mjs:2"]}',
  },
  {
    mod: breaking,
    item: { id: "openapi" },
    right: '{"breaking":["DELETE /users/{id}","POST /orders"]}',
    partial: ['{"breaking":["DELETE /users/{id}"]}', 0.667],
    wrong: '{"breaking":["GET /health"]}',
  },
  {
    mod: twice,
    item: { id: "orders" },
    right: '{"copies":[{"new":"src/orders.mjs","old":"src/billing.mjs"}]}',
    wrong: '{"copies":[{"new":"src/orders.mjs","old":"src/other.mjs"}]}',
  },
  {
    mod: house,
    item: { id: "console" },
    right: '{"findings":["no-console src/jobs.mjs:2","no-console src/report.mjs:2"]}',
    partial: ['{"findings":["no-console src/report.mjs:2"]}', 0.667],
    wrong: '{"findings":["no-console src/debug.mjs:3"]}',
  },
  {
    mod: fragile,
    item: { id: "ledger" },
    right: '{"fragile":["src/ledger.mjs"]}',
    wrong: '{"fragile":["src/stable.mjs"]}',
  },
  {
    mod: mutate,
    item: { id: "bites" },
    right: '{"verdict":"bites"}',
    wrong: '{"verdict":"none"}',
  },
  {
    mod: mutate,
    item: { id: "slipped" },
    right: '{"verdict":"none"}',
    wrong: '{"verdict":"bites"}',
  },
  {
    mod: prove,
    item: { id: "proven" },
    right: '{"verdict":"proven"}',
    wrong: '{"verdict":"not-proven"}',
  },
  {
    mod: prove,
    item: { id: "not-proven" },
    right: '{"verdict":"not-proven"}',
    wrong: '{"verdict":"proven"}',
  },
  {
    mod: boot,
    item: { id: "starts" },
    right: '{"verdict":"starts"}',
    wrong: '{"verdict":"no-start"}',
  },
  {
    mod: boot,
    item: { id: "broken" },
    right: '{"verdict":"no-start","base":"starts"}',
    partial: ['{"verdict":"starts","base":"starts"}', 0.5],
    wrong: '{"verdict":"starts","base":"no-start"}',
  },
  {
    mod: problems,
    item: { id: "checker" },
    right: '{"problems":["src/discount.js","src/pricing.js"]}',
    partial: ['{"problems":["src/pricing.js"]}', 0.667],
    wrong: '{"problems":["src/other.js"]}',
  },
  {
    mod: coverage,
    item: { id: "calc" },
    right: '{"never":["src/calc.js:2","src/calc.js:3"]}',
    partial: ['{"never":["src/calc.js:2"]}', 0.667],
    wrong: '{"never":["src/other.js:9"]}',
  },
  {
    mod: size,
    item: { id: "larger" },
    right: '{"verdict":"bigger","files":["app.js"]}',
    partial: ['{"verdict":"bigger"}', 0.667],
    wrong: '{"verdict":"same","files":["other.js"]}',
  },
  {
    mod: bench,
    item: { id: "slower" },
    right: '{"verdict":"slower"}',
    wrong: '{"verdict":"faster"}',
  },
  {
    mod: envs,
    item: { id: "config" },
    right: '{"added":["STRIPE_KEY","SENTRY_DSN"],"gone":["LEGACY_FLAG"]}',
    partial: ['{"added":["STRIPE_KEY","SENTRY_DSN"]}', 0.8],
    wrong: '{"added":["PORT"],"gone":["STRIPE_KEY"]}',
  },
  {
    mod: safety,
    item: { id: "migration" },
    right: '{"targets":["sessions","users.legacy_id"]}',
    partial: ['{"targets":["sessions"]}', 0.667],
    wrong: '{"targets":["users"]}',
  },
];

test("every score gives the exact F1 for a right, partial, wrong, empty and garbled answer", () => {
  for (const c of CASES) {
    const score = (output) => c.mod.score(c.item, { output }, {}).score;
    assert.equal(score(c.right), 1, `${c.mod.id}/${c.item.id}: right answer`);
    if (c.partial) assert.equal(score(c.partial[0]), c.partial[1], `${c.mod.id}/${c.item.id}: partial answer`);
    assert.equal(score(c.wrong), 0, `${c.mod.id}/${c.item.id}: wrong answer`);
    assert.equal(score(""), 0, `${c.mod.id}/${c.item.id}: empty answer`);
    assert.equal(score("I could not decide {this is not json"), 0, `${c.mod.id}/${c.item.id}: garbled answer`);
  }
});

test("score is pure and says what it measured", () => {
  for (const c of CASES) {
    const a = c.mod.score(c.item, { output: c.right }, {});
    const b = c.mod.score(c.item, { output: c.right }, {});
    assert.deepEqual(a, b, `${c.mod.id}: deterministic`);
    assert.equal(a.max, 1);
    assert.equal(typeof a.details, "string");
    assert.ok(a.details.length > 0);
  }
});

test("answers in fences and prose are still read", () => {
  assert.equal(affected.score({ id: "reach" }, { output: '```json\n{"tests":["tests/math.test.mjs","tests/format.test.mjs"]}\n```' }, {}).score, 1);
  assert.equal(ripple.score({ id: "greet" }, { output: 'Here you go: {"uses":["src/caller-e.mjs:2","src/caller-d.mjs:2"]} — done.' }, {}).score, 1);
});
