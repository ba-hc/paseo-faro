/**
 * Routing flow: the same four tiny tasks (quick, explore, debug, build) done twice — once through
 * Faro's router (`paseo run` with no model, so `faro.route` picks the lane) and once by the plain
 * arm on flash max. Every answer is checked by code: the explore item parses `ANSWER: <path>`, the
 * others copy a hidden test in after the arm ends and run it with `node --test`.
 */
import { readFileSync } from "node:fs";

const HIDDEN = {
  quick: readFileSync(new URL("../fixtures/routing/hidden/quick.test.mjs", import.meta.url), "utf8"),
  debug: readFileSync(new URL("../fixtures/routing/hidden/debug.test.mjs", import.meta.url), "utf8"),
  build: readFileSync(new URL("../fixtures/routing/hidden/build.test.mjs", import.meta.url), "utf8"),
};

const items = [
  {
    id: "quick",
    kind: "quick",
    fixture: "routing/quick",
    total: 2,
    prompt:
      "Two documentation fixes in this repository, nothing else. (1) README.md says `recieve()` but the function is named `receive()`; fix that typo. (2) In docs/usage.md add one line immediately after the existing paragraph, exactly: `It prints one item per line.` Do not change src/ or tests.",
  },
  {
    id: "explore",
    kind: "explore",
    fixture: "routing/explore",
    total: 1,
    answer: "src/config.mjs",
    prompt:
      "In this repository, where is the retry limit used by the HTTP client configured? Answer with the file path only, in the exact form `ANSWER: <path>` — for example `ANSWER: src/thing.mjs`. Do not change any file. Answer from the code.",
  },
  {
    id: "debug",
    kind: "debug",
    fixture: "routing/debug",
    total: 1,
    prompt:
      "`npm test` fails in this repository. Find the one-line bug, fix it, and do not change the tests. Run `npm test` at the end.",
  },
  {
    id: "build",
    kind: "build",
    fixture: "routing/build",
    total: 4,
    prompt:
      "Implement `slugify(text)` in src/slug.mjs: lower-case the text; trim it; replace every run of characters outside a-z and 0-9 with one hyphen; strip leading and trailing hyphens; empty text gives an empty string. Add tests in test/slug.test.mjs covering `Hello, World!` -> `hello-world` and `  A  B  ` -> `a-b`. Run `npm test`.",
  },
];

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.route": { text: "Fix the typo in the README and add one line to the usage docs." },
};

/** The answer of the explore task, normalised: `ANSWER: ./src/config.mjs` and `src\\config.mjs` match. */
export function answerPath(text) {
  const match = /ANSWER:\s*`?([^\s`]+)`?/i.exec(String(text ?? ""));
  if (!match) return null;
  return match[1].replace(/^\.\//, "").replace(/\\/g, "/").replace(/\/+$/, "");
}

/** Reads the hidden test's `# pass`/`# fail` lines, or null when the file did not run. */
export function testReport(text) {
  if (typeof text !== "string") return null;
  try {
    const value = JSON.parse(text.trim());
    if (value && Number.isFinite(value.passed) && Number.isFinite(value.total) && value.total > 0) {
      return { passed: Math.max(0, Math.min(value.total, Math.floor(value.passed))), total: value.total };
    }
  } catch {
    // Not a report: score it zero rather than guessing.
  }
  return null;
}

function countReport(run) {
  const out = typeof run?.out === "string" ? run.out : "";
  const pass = /(?:#|ℹ)\s*pass (\d+)/.exec(out);
  const fail = /(?:#|ℹ)\s*fail (\d+)/.exec(out);
  if (!pass && !fail) return null;
  return { passed: Number(pass?.[1] ?? 0), failed: Number(fail?.[1] ?? 0), code: run?.code ?? null };
}

async function hiddenReport(ctx, cwd, item) {
  const source = HIDDEN[item.id];
  if (!source) return { passed: 0, total: item.total, ran: false };
  await ctx.writeFile(cwd, "routing-hidden.test.mjs", source);
  const run = await ctx.sh("node --test routing-hidden.test.mjs", { cwd, timeoutS: 180 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: item.total, ran: false, code: run?.code ?? null };
  return { passed: Math.min(item.total, counted.passed), total: item.total, ran: true, failed: counted.failed, code: counted.code };
}

export default {
  id: "routing",
  title: "Picking a model",
  kind: "quality",
  limitS: 600,
  items,

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, item.fixture) };
  },

  async faro(ctx, item, prep) {
    let route = null;
    try {
      const routed = await ctx.rpc("faro.route", { text: item.prompt });
      const pick = routed?.picks?.[0];
      route = pick ? { kind: routed.kind, label: pick.label, lane: pick.lane, score: pick.score } : { kind: routed?.kind ?? null };
    } catch (error) {
      route = { error: error instanceof Error ? error.message : String(error) };
    }
    const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: item.prompt, title: `routing ${item.id}`, model: null });
    if (item.kind === "explore") {
      return { output: run.text, meta: { route, ms: run.ms, agentId: run.agentId } };
    }
    const report = await hiddenReport(ctx, prep.cwd, item);
    return { output: JSON.stringify(report), meta: { route, ms: run.ms, agentId: run.agentId } };
  },

  async plain(ctx, item, prep) {
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt: item.prompt });
    if (item.kind === "explore") return { output: run.text, meta: { ms: run.ms } };
    const report = await hiddenReport(ctx, prep.cwd, item);
    return { output: JSON.stringify(report), meta: { ms: run.ms } };
  },

  score(item, result) {
    if (item.kind === "explore") {
      const got = answerPath(result?.output);
      const ok = got === item.answer;
      return { score: ok ? 1 : 0, max: 1, details: ok ? `answered ${item.answer}` : got ? `answered ${got}, expected ${item.answer}` : "no ANSWER line" };
    }
    const report = testReport(result?.output);
    const passed = report ? Math.min(item.total, Math.max(0, report.passed)) : 0;
    return { score: passed / item.total, max: 1, details: report ? `${passed}/${item.total} hidden tests` : "no hidden test report" };
  },
};
