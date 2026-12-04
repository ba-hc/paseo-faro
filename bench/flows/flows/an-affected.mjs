/**
 * "Tests for this change": the test files the branch's change reaches through imports.
 * Faro arm: `faro.affected.read` on a plain git repo, no model. Plain arm: one model asked the same
 * question. Score: F1 over the test paths that must run.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { reach: ["tests/format.test.mjs", "tests/math.test.mjs"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const BASE = {
  "package.json": PACKAGE,
  "src/math.mjs": [
    "export function add(a, b) {",
    "  return a + b;",
    "}",
    "",
    "export function double(n) {",
    "  return add(n, n);",
    "}",
    "",
  ].join("\n"),
  "src/format.mjs": [
    'import { double } from "./math.mjs";',
    "",
    "export function label(n) {",
    "  return `value ${double(n)}`;",
    "}",
    "",
  ].join("\n"),
  "src/text.mjs": ["export function upper(text) {", "  return text.toUpperCase();", "}", ""].join("\n"),
  "tests/math.test.mjs": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { add } from "../src/math.mjs";',
    "",
    'test("add", () => assert.equal(add(2, 3), 5));',
    "",
  ].join("\n"),
  "tests/format.test.mjs": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { label } from "../src/format.mjs";',
    "",
    'test("label", () => assert.equal(label(2), "value 4"));',
    "",
  ].join("\n"),
  "tests/text.test.mjs": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { upper } from "../src/text.mjs";',
    "",
    'test("upper", () => assert.equal(upper("ab"), "AB"));',
    "",
  ].join("\n"),
};

const CHANGE = {
  "src/math.mjs": [
    "export function add(a, b) {",
    "  return a + b;",
    "}",
    "",
    "export function double(n) {",
    "  return add(n, n);",
    "}",
    "",
    "export function triple(n) {",
    "  return add(n, add(n, n));",
    "}",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.affected.read", input: { cwd: "/tmp/faro-bench", scope: "branch", fresh: true } }];
}

export default {
  id: "an-affected",
  title: "Tests for this change",
  kind: "quality",
  limitS: 300,
  items: [{ id: "reach" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.rpc("faro.affected.read", { cwd: prep.cwd, scope: "branch", fresh: true });
    const tests = [...new Set((view.tests ?? []).map((t) => slash(t.path)))].sort();
    return {
      output: JSON.stringify({ tests, commands: (view.commands ?? []).map((c) => c.text) }),
      meta: faroMeta("faro.affected.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The working tree changed src/math.mjs. Which test files have to run because they reach the change through the repository's imports?",
      '{"tests":["tests/example.test.mjs"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "affected", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.tests).map(slash);
    return scoreOf(TRUTH[item.id] ?? [], pred, "test files");
  },
};
