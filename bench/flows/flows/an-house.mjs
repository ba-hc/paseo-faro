/**
 * "House checks": the repo's own pattern rules, run on the lines the branch adds.
 * Faro arm: trust `.faro/config.json`, then `faro.house.read`; no model. Plain arm: one model reads
 * the same config and diff. Score: F1 over `check path:line` findings.
 */
import { at, faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { console: ["no-console src/jobs.mjs:2", "no-console src/report.mjs:2"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module" }, null, 2)}\n`;
const CONFIG = `${JSON.stringify(
  {
    checks: [
      {
        name: "no-console",
        pattern: "console\\.log",
        paths: ["src/**"],
        message: "Use the logger, not console.log",
      },
    ],
  },
  null,
  2,
)}\n`;

const BASE = {
  "package.json": PACKAGE,
  ".faro/config.json": CONFIG,
  "src/logger.mjs": ["export function log(...args) {", '  process.stdout.write(`${args.join(" ")}\\n`);', "}", ""].join("\n"),
};

const CHANGE = {
  "src/report.mjs": ["export function report(name) {", '  console.log("report", name);', "  return name;", "}", ""].join("\n"),
  "src/jobs.mjs": ["export function run(job) {", '  console.log("run", job);', "  return job.id;", "}", ""].join("\n"),
  "src/debug.mjs": [
    "export function debug(value) {",
    "  // faro-allow: no-console debug aid",
    '  console.log("debug", value);',
    "  return value;",
    "}",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [
    { method: "faro.trust", input: { cwd: "/tmp/faro-bench", trust: true } },
    { method: "faro.house.read", input: { cwd: "/tmp/faro-bench" } },
  ];
}

export default {
  id: "an-house",
  title: "House checks",
  kind: "quality",
  limitS: 180,
  items: [{ id: "console" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true });
    const view = await ctx.rpc("faro.house.read", { cwd: prep.cwd });
    const findings = [];
    for (const group of view.groups ?? []) {
      for (const finding of group.findings ?? []) findings.push(`${group.check} ${at(finding.path, finding.line)}`);
    }
    return {
      output: JSON.stringify({ findings: [...new Set(findings)].sort() }),
      meta: faroMeta("faro.house.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "Read .faro/config.json: it lists house checks (a name, a regex pattern, path globs and a message). The branch adds lines under src/. List every added line that a check flags, as `check path:line`. A line (or the line above it) with `faro-allow: <check name>` is exempt.",
      '{"findings":["no-console src/example.mjs:4"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "house", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = strings(answer?.findings).map((finding) => {
      const raw = slash(finding).replace(/\s+/g, " ").trim();
      const hit = /^(.+?) (.+?):(\d+)$/.exec(raw);
      return hit ? `${hit[1]} ${at(hit[2], Number(hit[3]))}` : raw;
    });
    return scoreOf(TRUTH[item.id] ?? [], pred, "house findings");
  },
};
