/**
 * Contract + Auto-Run flow: a two-task plan (the two milestones of a small contract) on a tiny
 * repository. Faro trusts the project check, starts Auto-Run with `faro.autorun`, and polls its
 * status until it finishes, pauses or fails. Auto-Run starts one fresh agent per task, runs the
 * check and commits. The plain arm gets the same two-milestone spec in one run. Score is the hidden
 * test ratio over both modules.
 */
import { readFileSync } from "node:fs";

const HIDDEN = readFileSync(new URL("../fixtures/contract-autorun/hidden/contract.test.mjs", import.meta.url), "utf8");
const TOTAL = 6;

const spec = [
  "Implement two modules in this repository (the two milestones of the plan in .faro/plan.md and docs/SPEC.md). Keep `npm test` green.",
  "",
  "Milestone 1 — `src/slug.mjs` — `slugify(text)`: lower-case, trim, replace every run of characters outside `a-z0-9` with one `-`, strip leading/trailing `-`; empty text gives `\"\"`.",
  "Milestone 2 — `src/csv.mjs` — `parseCsvLine(line)`: split on commas; a field may be wrapped in double quotes and keep commas inside; `\"\"` inside a quoted field is one literal `\"`; no multi-line input.",
  "",
  "Do not change package.json or the existing test under test/text.test.mjs.",
].join("\n");

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.trust": { cwd: "/work/contract", trust: true, check: "npm test" },
  "faro.autorun": { cwd: "/work/contract", workspaceId: "ws-1", action: "start" },
  "faro.contract.start": {
    contract: {
      goal: "Add slugify and a CSV line parser",
      lead: "",
      captain: false,
      checker: null,
      checkerLane: null,
      milestones: [
        { text: "Implement slugify in src/slug.mjs", owner: "", needs: [], files: ["src/slug.mjs"], minutes: 10 },
        { text: "Implement parseCsvLine in src/csv.mjs", owner: "", needs: [], files: ["src/csv.mjs"], minutes: 10 },
      ],
      doneWhen: [{ text: "The hidden tests pass", by: "test", command: "npm test" }],
      limits: [],
      budget: null,
      checkEach: false,
      stopOnDrift: true,
      commitEach: true,
    },
    cwd: "/work/contract",
    workspaceId: "ws-1",
  },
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
  await ctx.writeFile(cwd, "contract-hidden.test.mjs", HIDDEN);
  const run = await ctx.sh("node --test contract-hidden.test.mjs", { cwd, timeoutS: 180 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: TOTAL, ran: false, code: run?.code ?? null };
  return { passed: Math.min(TOTAL, counted.passed), total: TOTAL, ran: true, failed: counted.failed, code: counted.code };
}

const FINISHED = new Set(["done", "failed", "stopped", "paused"]);

export default {
  id: "contract-autorun",
  title: "Contract and drift",
  kind: "quality",
  limitS: 900,
  items: [{ id: "two-milestones", total: TOTAL }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "contract-autorun/base") };
  },

  async faro(ctx, item, prep) {
    let trusted = null;
    let started = null;
    let last = null;
    let error = null;
    try {
      trusted = await ctx.rpc("faro.trust", { cwd: prep.cwd, trust: true, check: "npm test" });
      const { workspaceId } = await ctx.workspace(prep.cwd);
      started = await ctx.rpc("faro.autorun", { cwd: prep.cwd, workspaceId, action: "start" });
      last = await ctx.poll(
        async () => {
          const read = await ctx.rpc("faro.autorun", { cwd: prep.cwd, workspaceId, action: "status" });
          return read?.state && FINISHED.has(read.state.state) ? read : null;
        },
        { everyS: 10, limitS: 780 },
      );
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
      const { workspaceId } = await ctx.workspace(prep.cwd).catch(() => ({ workspaceId: null }));
      if (workspaceId) await ctx.rpc("faro.autorun", { cwd: prep.cwd, workspaceId, action: "stop" }).catch(() => undefined);
    }
    const report = await hiddenReport(ctx, prep.cwd);
    const state = last?.state ?? null;
    return {
      output: JSON.stringify(report),
      meta: {
        trusted: trusted?.files ?? null,
        state: state?.state ?? null,
        done: state?.done ?? null,
        total: state?.total ?? null,
        message: state?.message ?? null,
        log: state?.log?.slice(-6) ?? null,
        error,
      },
    };
  },

  async plain(ctx, item, prep) {
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt: spec });
    const report = await hiddenReport(ctx, prep.cwd);
    return { output: JSON.stringify(report), meta: { ms: run.ms } };
  },

  score(item, result) {
    const report = testReport(result?.output);
    const passed = report ? Math.min(TOTAL, Math.max(0, report.passed)) : 0;
    return { score: passed / TOTAL, max: 1, details: report ? `${passed}/${TOTAL} hidden tests` : "no hidden test report" };
  },
};
