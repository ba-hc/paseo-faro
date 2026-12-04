/**
 * "Proof lab": does the new test fail on the old code and pass with the change?
 * Faro arm: `faro.lab.prove` + `faro.lab.state`, running the repo's own check in throwaway
 * worktrees; no model. Plain arm: one model reads the same change. Score: F1 over the verdict.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { proven: ["proven"], "not-proven": ["not-proven"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const SEEDS = {
  proven: {
    base: {
      "package.json": PACKAGE,
      "src/slug.mjs": ["export function title(text) {", "  return text.trim();", "}", ""].join("\n"),
      "test/slug.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { title } from "../src/slug.mjs";',
        "",
        'test("title trims", () => assert.equal(title("  hi  "), "hi"));',
        "",
      ].join("\n"),
    },
    change: {
      "src/slug.mjs": [
        "export function title(text) {",
        "  return text.trim();",
        "}",
        "",
        "export function slugify(text) {",
        '  return text.trim().toLowerCase().replace(/\\s+/g, "-");',
        "}",
        "",
      ].join("\n"),
      "test/slug.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { title, slugify } from "../src/slug.mjs";',
        "",
        'test("title trims", () => assert.equal(title("  hi  "), "hi"));',
        'test("slugify", () => assert.equal(slugify("Hello World"), "hello-world"));',
        "",
      ].join("\n"),
    },
  },
  "not-proven": {
    base: {
      "package.json": PACKAGE,
      "src/greet.mjs": ["export function greet(name) {", "  return `hello ${name}`;", "}", ""].join("\n"),
      "test/greet.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { greet } from "../src/greet.mjs";',
        "",
        'test("greet ana", () => assert.equal(greet("ana"), "hello ana"));',
        "",
      ].join("\n"),
    },
    change: {
      "src/greet.mjs": [
        "export function greet(name) {",
        "  return `hello ${name}`;",
        "}",
        "",
        "export function farewell(name) {",
        "  return `bye ${name}`;",
        "}",
        "",
      ].join("\n"),
      "test/greet.test.mjs": [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { greet } from "../src/greet.mjs";',
        "",
        'test("greet ana", () => assert.equal(greet("ana"), "hello ana"));',
        'test("greet bo", () => assert.equal(greet("bo"), "hello bo"));',
        "",
      ].join("\n"),
    },
  },
};

export function rpcInputs() {
  return [
    { method: "faro.lab.prove", input: { cwd: "/tmp/faro-bench", agentId: null, scope: "branch" } },
    { method: "faro.lab.state", input: { cwd: "/tmp/faro-bench", agentId: null } },
  ];
}

export default {
  id: "an-prove",
  title: "Proof lab",
  kind: "quality",
  limitS: 600,
  items: [{ id: "proven" }, { id: "not-proven" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, SEEDS[item.id]) };
  },

  async faro(ctx, item, prep) {
    const before = await ctx.rpc("faro.lab.state", { cwd: prep.cwd, agentId: null });
    const start = await ctx.rpc("faro.lab.prove", { cwd: prep.cwd, agentId: null, scope: "branch" });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.lab.state", { cwd: prep.cwd, agentId: null });
        if (now.job) return null;
        return now.proof && now.proof.at !== (before.proof?.at ?? null) ? now.proof : null;
      },
      { everyS: 3, limitS: 480 },
    );
    return {
      output: JSON.stringify({ verdict: record.verdict, tests: record.tests }),
      meta: faroMeta("faro.lab.prove, faro.lab.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The working tree changes a test file and source together. If only the changed tests were applied to the old code, would the check fail there and pass with the whole change? Answer proven when it fails without the change and passes with it; not-proven when the new tests already pass on the old code; broken when the full change fails.",
      '{"verdict":"proven"}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "prove", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.verdict);
    return scoreOf(TRUTH[item.id] ?? [], pred, "proof verdict");
  },
};
