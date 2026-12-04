/**
 * "Do the tests bite?": Faro mutates the added source lines and reruns the check.
 * Faro arm: `faro.lab.mutate` + `faro.lab.state`; the runs are local commands, no model. Plain arm:
 * one model reads the change and says whether tests would notice small faults. Score: F1 over the
 * expected verdict.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { bites: ["bites"], slipped: ["none"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const SEEDS = {
  bites: {
    base: {
      "package.json": PACKAGE,
      "src/score.mjs": ["export function score(correct, total) {", "  return Math.round((correct / total) * 100);", "}", ""].join("\n"),
      "test/score.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { score } from "../src/score.mjs";',
        "",
        'test("percent", () => assert.equal(score(3, 4), 75));',
        'test("zero correct", () => assert.equal(score(0, 5), 0));',
        'test("full marks", () => assert.equal(score(1, 1), 100));',
        "",
      ].join("\n"),
    },
    change: {
      "src/score.mjs": [
        "export function score(correct, total) {",
        "  if (total <= 0) return 0;",
        "  const percent = Math.round((correct / total) * 100);",
        "  return percent;",
        "}",
        "",
      ].join("\n"),
    },
  },
  slipped: {
    base: {
      "package.json": PACKAGE,
      "src/token.mjs": ["export function makeToken(seed) {", "  return `t-${seed}`;", "}", ""].join("\n"),
      "test/token.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { makeToken } from "../src/token.mjs";',
        "",
        'test("token looks like one", () => {',
        '  const token = makeToken("alpha");',
        '  assert.equal(typeof token, "string");',
        '  assert.ok(token.startsWith("t-"));',
        "});",
        "",
      ].join("\n"),
    },
    change: {
      "src/token.mjs": [
        "export function makeToken(seed) {",
        "  const value = String(seed).trim();",
        "  const size = value.length > 0 ? value.length : 0;",
        "  return `t-${size}-${seed}`;",
        "}",
        "",
      ].join("\n"),
    },
  },
};

export function rpcInputs() {
  return [
    { method: "faro.lab.mutate", input: { cwd: "/tmp/faro-bench", agentId: null, scope: "branch" } },
    { method: "faro.lab.state", input: { cwd: "/tmp/faro-bench", agentId: null } },
  ];
}

export default {
  id: "an-mutate",
  title: "Do the tests bite?",
  kind: "quality",
  limitS: 600,
  items: [{ id: "bites" }, { id: "slipped" }],

  async setup(ctx, item) {
    const seed = SEEDS[item.id];
    return { cwd: await setupRepo(ctx, item, seed) };
  },

  async faro(ctx, item, prep) {
    const before = await ctx.rpc("faro.lab.state", { cwd: prep.cwd, agentId: null });
    const start = await ctx.rpc("faro.lab.mutate", { cwd: prep.cwd, agentId: null, scope: "branch" });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.lab.state", { cwd: prep.cwd, agentId: null });
        if (now.job) return null;
        return now.mutate && now.mutate.at !== (before.mutate?.at ?? null) ? now.mutate : null;
      },
      { everyS: 3, limitS: 480 },
    );
    return {
      output: JSON.stringify({ verdict: record.verdict, planned: record.planned, caught: record.caught, slipped: record.slipped }),
      meta: faroMeta("faro.lab.mutate, faro.lab.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      'The working tree changes source and its test. Faro would break each small added source line (comparisons, booleans, arithmetic, numbers), put the file back, and run the project check after each fault. Would the unchanged tests catch every fault, some, or none? Answer one of bites|some|none.',
      '{"verdict":"bites"}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "mutate", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.verdict);
    return scoreOf(TRUTH[item.id] ?? [], pred, "mutation verdict");
  },
};
