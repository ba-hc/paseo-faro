/**
 * Memory flow: two sessions on one repository. Session 1 learns a fact the README omits (the tests
 * need `FARO_KV=memory`) while doing an unrelated small task; session 2 is a new agent that needs
 * the same fact to run the tests. The Faro arm runs both through `paseo run`, so Faro's notes and
 * `faro_recall` are available; the plain arm runs two separate `opencode run`s. The score is
 * session 2's hidden tests; the meta records session 2's minutes and input tokens, where the win is.
 */
import { readFileSync } from "node:fs";

const HIDDEN = readFileSync(new URL("../fixtures/memory/hidden/memory.test.mjs", import.meta.url), "utf8");
const TOTAL = 3;

const session1 = [
  "Add `listColors()` to src/color.mjs: return the names in the `NAMED` palette, sorted. Run `npm test` and make it pass.",
  "",
  "Before you finish, call `faro_note` once with a short note for the next agent about anything non-obvious you had to learn to run this repository's tests. Use the words `test environment FARO_KV` in the note. Then reply with what you changed and what you learned.",
].join("\n");

const session2 = [
  "Earlier agents worked in this repository; their notes are in project memory. Before editing, call `faro_recall` with `test environment FARO_KV` and use what it says.",
  "",
  "Then fix `parseColor` in src/color.mjs so it accepts a three-digit shorthand such as `#abc` by expanding each digit, still accepts six-digit colours in either case, and returns `null` for anything else. Add a regression test for the shorthand. Run `npm test` and make it pass.",
].join("\n");

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.memory.search": { query: "test environment FARO_KV", cwd: "/work/memory", limit: 5 },
  "faro.memory.note": { cwd: "/work/memory", text: "Tests need FARO_KV=memory.", files: ["test/helpers/store.mjs"] },
  "faro.memory.stats": {},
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
  await ctx.writeFile(cwd, "memory-hidden.test.mjs", HIDDEN);
  const run = await ctx.sh("node --test memory-hidden.test.mjs", { cwd, timeoutS: 180 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: TOTAL, ran: false, code: run?.code ?? null };
  return { passed: Math.min(TOTAL, counted.passed), total: TOTAL, ran: true, failed: counted.failed, code: counted.code };
}

async function cost(ctx, cwd) {
  try {
    const value = await ctx.cost(cwd);
    return { input: Number(value?.tokens?.input ?? 0), output: Number(value?.tokens?.output ?? 0), usd: Number(value?.usd ?? 0) };
  } catch {
    return { input: 0, output: 0, usd: 0 };
  }
}

const delta = (before, after, key) => Math.max(0, Math.round(after[key] - before[key]));

export default {
  id: "memory",
  title: "Memory, kept and recalled",
  kind: "quality",
  limitS: 900,
  items: [{ id: "recall", total: TOTAL }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "memory/base") };
  },

  async faro(ctx, item, prep) {
    const first = await ctx.paseoRun({ cwd: prep.cwd, prompt: session1, title: "memory session 1" });
    let hits = 0;
    let recalled = null;
    try {
      const found = await ctx.rpc("faro.memory.search", { query: "test environment FARO_KV", cwd: prep.cwd, limit: 5 });
      hits = found?.hits?.length ?? 0;
      recalled = found?.hits?.[0]?.said ?? found?.hits?.[0]?.ask ?? null;
    } catch (error) {
      recalled = error instanceof Error ? error.message : String(error);
    }
    const before = await cost(ctx, prep.cwd);
    const second = await ctx.paseoRun({ cwd: prep.cwd, prompt: session2, title: "memory session 2" });
    const after = await cost(ctx, prep.cwd);
    const report = await hiddenReport(ctx, prep.cwd);
    return {
      output: JSON.stringify({ ...report, session2Ms: second.ms, session2InputTokens: delta(before, after, "input"), session2OutputTokens: delta(before, after, "output") }),
      meta: {
        hits,
        recalled: typeof recalled === "string" ? recalled.slice(0, 300) : null,
        session1Ms: first.ms,
        session2Ms: second.ms,
        session2InputTokens: delta(before, after, "input"),
        session2OutputTokens: delta(before, after, "output"),
      },
    };
  },

  async plain(ctx, item, prep) {
    const first = await ctx.plainRun({ cwd: prep.cwd, prompt: session1 });
    const before = await cost(ctx, prep.cwd);
    const second = await ctx.plainRun({ cwd: prep.cwd, prompt: session2, session: first.sessionId });
    const after = await cost(ctx, prep.cwd);
    const report = await hiddenReport(ctx, prep.cwd);
    return {
      output: JSON.stringify({ ...report, session2Ms: second.ms, session2InputTokens: delta(before, after, "input"), session2OutputTokens: delta(before, after, "output") }),
      meta: {
        session1Ms: first.ms,
        session2Ms: second.ms,
        session2InputTokens: delta(before, after, "input"),
        session2OutputTokens: delta(before, after, "output"),
      },
    };
  },

  score(item, result) {
    const report = testReport(result?.output);
    const passed = report ? Math.min(TOTAL, Math.max(0, report.passed)) : 0;
    return { score: passed / TOTAL, max: 1, details: report ? `${passed}/${TOTAL} hidden tests` : "no hidden test report" };
  },
};
