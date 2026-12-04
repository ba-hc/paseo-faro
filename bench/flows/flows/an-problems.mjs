/**
 * "New problems": the repo's own checker, run on the old code and on the working tree.
 * Faro arm: trust `.faro/config.json`, then `faro.problems.run` + `faro.problems.state`; local
 * commands, no model. Plain arm: one model reads the same checker and diff. Score: F1 over the files
 * that gain a problem.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { checker: ["src/discount.js", "src/pricing.js"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const CONFIG = `${JSON.stringify({ problems: ["node scripts/typecheck.mjs"] }, null, 2)}\n`;

const CHECKER = [
  'import { readFile } from "node:fs/promises";',
  'import { join } from "node:path";',
  "",
  'const files = ["src/pricing.js", "src/discount.js"];',
  "for (const path of files) {",
  "  const text = await readFile(join(process.cwd(), path), \"utf8\");",
  "  const lines = text.split(/\\r?\\n/);",
  "  for (let i = 0; i < lines.length; i++) {",
  '    if (lines[i].includes("calcluate")) console.log(`${path}:${i + 1}:1: error: calcluate is not defined`);',
  "  }",
  "}",
  "",
].join("\n");

const pricing = (name) => [
  "export function price(qty) {",
  `  return ${name}(qty, 12);`,
  "}",
  "",
  "function calculate(qty, unit) {",
  "  return qty * unit;",
  "}",
  "",
].join("\n");

const BASE = {
  "package.json": PACKAGE,
  ".faro/config.json": CONFIG,
  "scripts/typecheck.mjs": CHECKER,
  "src/pricing.js": pricing("calculate"),
  "src/discount.js": pricing("calculate"),
};

const CHANGE = {
  "src/pricing.js": pricing("calcluate"),
  "src/discount.js": pricing("calcluate"),
};

export function rpcInputs() {
  return [
    { method: "faro.trust", input: { cwd: "/tmp/faro-bench", trust: true } },
    { method: "faro.problems.run", input: { cwd: "/tmp/faro-bench", agentId: null, scope: "branch" } },
    { method: "faro.problems.state", input: { cwd: "/tmp/faro-bench", agentId: null } },
  ];
}

export default {
  id: "an-problems",
  title: "New problems",
  kind: "quality",
  limitS: 300,
  items: [{ id: "checker" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true });
    const before = await ctx.rpc("faro.problems.state", { cwd: prep.cwd, agentId: null });
    const start = await ctx.rpc("faro.problems.run", { cwd: prep.cwd, agentId: null, scope: "branch" });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.problems.state", { cwd: prep.cwd, agentId: null });
        if (now.job) return null;
        return now.result && now.result.at !== (before.result?.at ?? null) ? now.result : null;
      },
      { everyS: 3, limitS: 240 },
    );
    const problems = [...new Set((record.fresh ?? []).map((problem) => slash(problem.path)))].sort();
    return {
      output: JSON.stringify({ problems, verdict: record.verdict }),
      meta: faroMeta("faro.problems.run, faro.problems.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The repo runs a custom checker named in .faro/config.json (`problems`). Compare what it reports on the branch base and on the working tree; list the files that gain a problem that was not there before.",
      '{"problems":["src/example.js"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "problems", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.problems).map(slash);
    return scoreOf(TRUTH[item.id] ?? [], pred, "files with new problems");
  },
};
