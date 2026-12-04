/**
 * "Lines no test ran": the coverage command writes an LCOV report; which added lines never ran?
 * Faro arm: trust `.faro/config.json`, then `faro.coverage.run` + `faro.coverage.state`; local
 * command, no model. Plain arm: one model reads the test and source. Score: F1 over `path:line`.
 */
import { at, faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash } from "../fixtures/analyzers/common.mjs";

const TRUTH = { calc: ["src/calc.js:2", "src/calc.js:3"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;
const CONFIG = `${JSON.stringify({ coverage: { command: "node scripts/coverage.mjs", report: "coverage/lcov.info" } }, null, 2)}\n`;

const COVER = [
  'import { mkdir, readFile, writeFile } from "node:fs/promises";',
  'import { dirname, join } from "node:path";',
  "",
  'const path = "src/calc.js";',
  'const text = await readFile(join(process.cwd(), path), "utf8");',
  "const lines = text.split(/\\r?\\n/);",
  "const rows = [];",
  "lines.forEach((line, i) => {",
  '  if (!line.trim()) return;',
  '  const hit = line.includes(\'return "positive"\') ? 1 : 0;',
  "  rows.push(`DA:${i + 1},${hit}`);",
  "});",
  'const out = join(process.cwd(), "coverage/lcov.info");',
  "await mkdir(dirname(out), { recursive: true });",
  'await writeFile(out, [`SF:${path}`, ...rows, "end_of_record", ""].join("\\n"));',
  "",
].join("\n");

const BASE = {
  "package.json": PACKAGE,
  ".faro/config.json": CONFIG,
  "scripts/coverage.mjs": COVER,
  "src/calc.js": ["export function classify(n) {", '  return n >= 0 ? "positive" : "negative";', "}", ""].join("\n"),
  "test/calc.test.mjs": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { classify } from "../src/calc.js";',
    "",
    'test("positive", () => assert.equal(classify(2), "positive"));',
    "",
  ].join("\n"),
};

const CHANGE = {
  "src/calc.js": [
    "export function classify(n) {",
    '  if (n < 0) return "negative";',
    '  if (n === 0) return "zero";',
    '  return "positive";',
    "}",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [
    { method: "faro.trust", input: { cwd: "/tmp/faro-bench", trust: true } },
    { method: "faro.coverage.run", input: { cwd: "/tmp/faro-bench", agentId: null, scope: "branch" } },
    { method: "faro.coverage.state", input: { cwd: "/tmp/faro-bench", agentId: null } },
  ];
}

export default {
  id: "an-coverage",
  title: "Lines no test ran",
  kind: "quality",
  limitS: 300,
  items: [{ id: "calc" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true });
    const before = await ctx.rpc("faro.coverage.state", { cwd: prep.cwd, agentId: null });
    const start = await ctx.rpc("faro.coverage.run", { cwd: prep.cwd, agentId: null, scope: "branch" });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.coverage.state", { cwd: prep.cwd, agentId: null });
        if (now.job) return null;
        return now.result && now.result.at !== (before.result?.at ?? null) ? now.result : null;
      },
      { everyS: 3, limitS: 240 },
    );
    const never = [];
    for (const file of record.files ?? []) {
      for (const [from, to] of file.ranges ?? []) {
        for (let line = from; line <= to; line++) never.push(at(file.path, line));
      }
    }
    return {
      output: JSON.stringify({ never: [...new Set(never)].sort() }),
      meta: faroMeta("faro.coverage.run, faro.coverage.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The branch rewrites src/calc.js and its test. Which of the lines the change added to src/calc.js never run in the tests, as path:line? The test file is unchanged and calls classify only with a positive number.",
      '{"never":["src/example.js:4"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "coverage", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = Array.isArray(answer?.never)
      ? answer.never.filter((v) => typeof v === "string").map((unit) => {
          const hit = /^(.+?):(\d+)$/.exec(slash(unit));
          return hit ? at(hit[1], Number(hit[2])) : slash(unit);
        })
      : [];
    return scoreOf(TRUTH[item.id] ?? [], pred, "uncovered added lines");
  },
};
