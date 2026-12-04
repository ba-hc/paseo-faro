/**
 * "Faster or slower": time the repo's benchmark on the old code and on the working tree.
 * Faro arm: `faro.bench.run` + `faro.bench.state`, local Node runs; no model. Plain arm: one model
 * reads the change and the benchmark. Score: F1 over the verdict.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { slower: ["verdict:slower"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { bench: "node scripts/bench.mjs", test: "node --test" } }, null, 2)}\n`;

const BENCH = [
  'import { digest } from "../src/digest.js";',
  "",
  "const started = process.hrtime.bigint();",
  "let total = 0;",
  'for (let i = 0; i < 8000000; i++) total += digest(`item-${i % 1000}`);',
  "const ms = Number(process.hrtime.bigint() - started) / 1e6;",
  "if (!Number.isFinite(ms) || total < 0) process.exit(1);",
  "",
].join("\n");

const DIGEST = [
  "export function digest(text) {",
  "  let h = 0;",
  "  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 1000003;",
  "  return h;",
  "}",
  "",
].join("\n");

const CHANGE = {
  "src/digest.js": [
    "export function digest(text) {",
    "  let h = 0;",
    "  for (let round = 0; round < 2; round++) {",
    "    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 1000003;",
    "  }",
    "  return h;",
    "}",
    "",
  ].join("\n"),
};

const BASE = {
  "package.json": PACKAGE,
  "scripts/bench.mjs": BENCH,
  "src/digest.js": DIGEST,
};

export function rpcInputs() {
  return [
    { method: "faro.bench.run", input: { cwd: "/tmp/faro-bench", agentId: null, scope: "branch" } },
    { method: "faro.bench.state", input: { cwd: "/tmp/faro-bench" } },
  ];
}

export default {
  id: "an-bench",
  title: "Faster or slower",
  kind: "quality",
  limitS: 600,
  items: [{ id: "slower" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const before = await ctx.rpc("faro.bench.state", { cwd: prep.cwd });
    const start = await ctx.rpc("faro.bench.run", { cwd: prep.cwd, agentId: null, scope: "branch" });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.bench.state", { cwd: prep.cwd });
        if (now.job) return null;
        return now.result && now.result.at !== (before.result?.at ?? null) ? now.result : null;
      },
      { everyS: 3, limitS: 480 },
    );
    return {
      output: JSON.stringify({ verdict: record.verdict, format: record.format }),
      meta: faroMeta("faro.bench.run, faro.bench.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The branch changes src/digest.js and the repo's benchmark script runs it. Run the benchmark on the old code (branch main) and on the working tree the same number of times. Is the new code slower, faster, about the same, or too noisy to say?",
      '{"verdict":"slower"}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "bench", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const verdict = strings(answer?.verdict)[0];
    return scoreOf(TRUTH[item.id] ?? [], verdict ? [`verdict:${verdict}`] : [], "benchmark verdict");
  },
};
