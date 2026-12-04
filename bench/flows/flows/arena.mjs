/**
 * Arena flow: one small task with hidden tests, three lanes with different effort settings, and a
 * code-only judge. The arena is started the way the app starts it — three worktrees, three agents,
 * the same prompt — through `paseo run` (the start itself is client-side; `faro.arena.judge` is the
 * only arena RPC and it needs candidates the bench daemon doesn't have metadata for). The judge runs
 * the hidden tests in every lane and keeps the best one; the score is the kept winner's ratio.
 */
import { readFileSync } from "node:fs";
import { cp, readdir } from "node:fs/promises";
import { join } from "node:path";

const HIDDEN = readFileSync(new URL("../fixtures/arena/hidden/arena.test.mjs", import.meta.url), "utf8");
const TOTAL = 6;

const prompt = [
  "Implement `render(template, vars)` in src/template.mjs and add tests in test/template.test.mjs.",
  "",
  "Rules:",
  "- `{{name}}` is replaced by `vars.name`, HTML-escaped (`& < > \" '` become `&amp; &lt; &gt; &quot; &#39;`).",
  "- `{{ name }}` is the same key with spaces trimmed.",
  "- `{{{name}}}` is replaced unescaped.",
  "- A key that is not in `vars` leaves its placeholder exactly as it was.",
  "- An empty template stays empty.",
  "",
  "Do not change package.json or the smoke test. Run `npm test` before you finish.",
].join("\n");

const lanes = [
  { id: "a", thinking: "max", hint: "Prefer the smallest correct implementation." },
  { id: "b", thinking: "high", hint: "Write a test for every rule before the implementation." },
  { id: "c", thinking: "low", hint: "Keep the diff minimal; do not add dependencies." },
];

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.arena.judge": { swarmId: "sw-bench-1" },
  "faro.route": { text: "Implement a template renderer with escaping and a test." },
};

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

async function hiddenReport(ctx, cwd) {
  await ctx.writeFile(cwd, "arena-hidden.test.mjs", HIDDEN);
  const run = await ctx.sh("node --test arena-hidden.test.mjs", { cwd, timeoutS: 180 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: TOTAL, ran: false, code: run?.code ?? null };
  return { passed: Math.min(TOTAL, counted.passed), total: TOTAL, ran: true, failed: counted.failed, code: counted.code };
}

/** Copies a lane's work into the scored folder, leaving both `.git` folders alone. */
async function keepWinner(source, destination) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    await cp(join(source, entry.name), join(destination, entry.name), { recursive: true, force: true });
  }
}

export default {
  id: "arena",
  title: "Arena, start to keep",
  kind: "quality",
  limitS: 900,
  items: [{ id: "render", total: TOTAL }],

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, "arena/base");
    const prepared = [];
    for (const lane of lanes) {
      prepared.push({ ...lane, cwd: await ctx.workdir(`${item.id}-${lane.id}`, "arena/base") });
    }
    return { cwd, lanes: prepared };
  },

  async faro(ctx, item, prep) {
    const runs = await Promise.all(
      prep.lanes.map(async (lane) => {
        const run = await ctx.paseoRun({
          cwd: lane.cwd,
          prompt: `${prompt}\n\nLane note: ${lane.hint}`,
          title: `arena ${item.id} ${lane.id}`,
          thinking: lane.thinking,
        });
        const report = await hiddenReport(ctx, lane.cwd);
        return { lane: lane.id, thinking: lane.thinking, ms: run.ms, agentId: run.agentId, passed: report.passed, total: TOTAL };
      }),
    );
    // The judge is code: the lane with the most hidden tests. A tie goes to the first lane, which
    // is the one with the highest effort, so the kept answer is never the cheaper copy by accident.
    let winner = runs[0];
    for (const run of runs) if (run.passed > winner.passed) winner = run;
    const lane = prep.lanes.find((candidate) => candidate.id === winner.lane);
    await keepWinner(lane.cwd, prep.cwd);
    const kept = await hiddenReport(ctx, prep.cwd);
    return {
      output: JSON.stringify({ ...kept, winner: winner.lane, lanes: runs }),
      meta: { winner: winner.lane, lanes: runs, judge: "hidden-tests" },
    };
  },

  async plain(ctx, item, prep) {
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt });
    const report = await hiddenReport(ctx, prep.cwd);
    return { output: JSON.stringify(report), meta: { ms: run.ms } };
  },

  score(item, result) {
    const report = testReport(result?.output);
    const passed = report ? Math.min(TOTAL, Math.max(0, report.passed)) : 0;
    return { score: passed / TOTAL, max: 1, details: report ? `${passed}/${TOTAL} hidden tests` : "no hidden test report" };
  },
};
