/**
 * Hive flow: one repository that asks for four independent modules. The Faro arm starts a swarm of
 * four (`faro.hive.start`), polls `faro.hive.read` until it lands or fails, and runs hidden tests
 * in the swarm's merged worktree. The plain arm does the whole task alone. Score is the hidden test
 * ratio; every module has its own tiny spec and its own tests.
 */
import { readFileSync } from "node:fs";

const HIDDEN = readFileSync(new URL("../fixtures/hive/hidden/hive.test.mjs", import.meta.url), "utf8");
const TOTAL = 12;

const task = [
  "This repository has four independent modules to implement. Read README.md and edit only these four files; keep `npm test` green.",
  "",
  "1. `src/slugify.mjs` — `slugify(text)`: lower-case, trim, replace every run of characters outside `a-z0-9` with one `-`, strip leading/trailing `-`; empty text gives `\"\"`.",
  "2. `src/lru.mjs` — `class LruCache(capacity, ttlMs = Infinity, now = Date.now)`: `get(key)` returns the value or `undefined`, marks the entry most recently used, and expires entries older than `ttlMs`; `set(key, value)` inserts or updates, then evicts the least recently used entry while `size > capacity`; `size` is the number of live entries. `now` is injectable for tests.",
  "3. `src/limiter.mjs` — `createLimiter({ capacity, refillPerSec, now = Date.now })` returns `{ take(count = 1) }`. The bucket starts full, refills continuously at `refillPerSec`, never holds more than `capacity`, and `take` returns `true` only when enough tokens are available.",
  "4. `src/csvline.mjs` — `parseCsvLine(line)`: split on commas; a field may be wrapped in double quotes and keep commas inside; `\"\"` inside a quoted field is one literal `\"`; no multi-line input.",
  "",
  "Each module is separate: do not change another module's file or its tests. Run `npm test` before you finish.",
].join("\n");

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.hive.start": { cwd: "/work/hive", projectId: "project-1", task: "Implement slugify.", size: 4 },
  "faro.hive.read": { workspaceId: "ws-1" },
  "faro.hive.stop": { id: "hv-1" },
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
  await ctx.writeFile(cwd, "hive-hidden.test.mjs", HIDDEN);
  const run = await ctx.sh("node --test hive-hidden.test.mjs", { cwd, timeoutS: 240 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: TOTAL, ran: false, code: run?.code ?? null };
  return { passed: Math.min(TOTAL, counted.passed), total: TOTAL, ran: true, failed: counted.failed, code: counted.code };
}

const FINISHED = new Set(["done", "partial", "failed", "stopped"]);

export default {
  id: "hive",
  title: "Swarm, plan to land",
  kind: "quality",
  limitS: 900,
  items: [{ id: "modules", size: 4, total: TOTAL, task }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "hive/base") };
  },

  async faro(ctx, item, prep) {
    const { projectId } = await ctx.workspace(prep.cwd);
    let started = null;
    let hive = null;
    let error = null;
    try {
      started = await ctx.rpc("faro.hive.start", { cwd: prep.cwd, projectId, task: item.task, size: item.size });
      hive = await ctx.poll(
        async () => {
          const read = await ctx.rpc("faro.hive.read", { workspaceId: started.workspaceId });
          return read?.hive && FINISHED.has(read.hive.state) ? read.hive : null;
        },
        { everyS: 10, limitS: 780 },
      );
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    if (!hive) {
      if (started?.id) {
        await ctx.rpc("faro.hive.stop", { id: started.id }).catch(() => undefined);
      }
      return {
        output: JSON.stringify({ passed: 0, total: TOTAL, ran: false, error }),
        meta: { hiveId: started?.id ?? null, state: null, error },
      };
    }
    const report = await hiddenReport(ctx, hive.cwd || prep.cwd);
    const done = hive.steps.filter((step) => step.state === "ok").length;
    return {
      output: JSON.stringify(report),
      meta: {
        hiveId: started?.id ?? hive.id,
        state: hive.state,
        steps: hive.steps.length,
        done,
        planner: hive.planner?.model ?? null,
        gates: hive.gates,
        error,
      },
    };
  },

  async plain(ctx, item, prep) {
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt: item.task });
    const report = await hiddenReport(ctx, prep.cwd);
    return { output: JSON.stringify(report), meta: { ms: run.ms } };
  },

  score(item, result) {
    const report = testReport(result?.output);
    const passed = report ? Math.min(TOTAL, Math.max(0, report.passed)) : 0;
    return { score: passed / TOTAL, max: 1, details: report ? `${passed}/${TOTAL} hidden tests` : "no hidden test report" };
  },
};
