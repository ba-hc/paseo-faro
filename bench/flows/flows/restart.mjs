/**
 * Restart flow: a lead does a long reading turn, then a follow-up. The Faro arm asks `faro.restart`
 * to have the lead write its progress and open a fresh successor with a clean context; the
 * follow-up goes to that successor. The plain arm continues the first `opencode run`'s session
 * (`--session`). The score is the follow-up's hidden tests; the meta records the follow-up turn's
 * input tokens, where a distilled context is expected to win.
 */
import { readFileSync } from "node:fs";

const HIDDEN = readFileSync(new URL("../fixtures/restart/hidden/restart.test.mjs", import.meta.url), "utf8");
const TOTAL = 3;

const firstPrompt = [
  "Work in this repository. First read every file under src/ and docs/ — do not skip any, there are 14 — and write docs/INDEX.md with one line per file: `path — what it exports`.",
  "Then implement `summarize(files)` in src/summarize.mjs: `files` is an object of name → text; return the names sorted, each as `name: first non-empty line`, joined with newlines. Run `npm test`.",
  "This is the first half only: do not implement anything in src/diff.mjs.",
].join("\n");

const followUp = [
  "Implement `diffSummary(previous, next)` in src/diff.mjs: both are objects; return a sorted array with `-key` for each key only in previous and `+key` for each key only in next; keys in both are ignored.",
  "Run `npm test` and do not touch src/summarize.mjs.",
].join("\n");

/** Every RPC input this module can build. The unit test parses each with the real zod schema. */
export const rpcSamples = {
  "faro.restart": { agentId: "agent-1" },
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
  await ctx.writeFile(cwd, "restart-hidden.test.mjs", HIDDEN);
  const run = await ctx.sh("node --test restart-hidden.test.mjs", { cwd, timeoutS: 180 });
  const counted = countReport(run);
  if (!counted) return { passed: 0, total: TOTAL, ran: false, code: run?.code ?? null };
  return { passed: Math.min(TOTAL, counted.passed), total: TOTAL, ran: true, failed: counted.failed, code: counted.code };
}

async function cost(ctx, cwd) {
  try {
    const value = await ctx.cost(cwd);
    return { input: Number(value?.tokens?.input ?? 0), output: Number(value?.tokens?.output ?? 0) };
  } catch {
    return { input: 0, output: 0 };
  }
}

const delta = (before, after, key) => Math.max(0, Math.round(after[key] - before[key]));
const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** The successor Faro opened: the same cwd, another id, a title with "continued" or the restart file. */
function successorOf(list, leadId) {
  return (
    list.find((agent) => agent.id !== leadId && /·\s*continued/i.test(String(agent.title ?? ""))) ??
    list.find((agent) => agent.id !== leadId && typeof agent.metadata?.["faro.restart.file"] === "string") ??
    null
  );
}

async function waitIdle(ctx, cwd, agentId) {
  return ctx.poll(
    async () => {
      try {
        const list = await ctx.agents(cwd);
        const agent = list.find((candidate) => candidate.id === agentId);
        return agent && agent.status !== "running" && agent.status !== "initializing" ? agent : null;
      } catch {
        return null;
      }
    },
    { everyS: 5, limitS: 600 },
  );
}

async function progressFile(ctx, cwd, successor, agents) {
  if (successor && typeof successor.metadata?.["faro.restart.file"] === "string") return successor.metadata["faro.restart.file"];
  const found = agents.find((agent) => typeof agent.metadata?.["faro.restart.file"] === "string");
  if (found) return found.metadata["faro.restart.file"];
  try {
    const listed = await ctx.sh("ls .faro/progress*.md 2>/dev/null | head -1", { cwd, timeoutS: 15 });
    return listed.out.trim() || null;
  } catch {
    return null;
  }
}

export default {
  id: "restart",
  title: "Restart fresh",
  kind: "quality",
  limitS: 900,
  items: [{ id: "follow-up", total: TOTAL }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "restart/base") };
  },

  async faro(ctx, item, prep) {
    const lead = await ctx.paseoRun({ cwd: prep.cwd, prompt: firstPrompt, title: "restart lead" });
    let restart = null;
    let successor = null;
    let sent = false;
    let sendError = null;
    let followMs = 0;
    let beforeFollow = await cost(ctx, prep.cwd);
    try {
      restart = await ctx.rpc("faro.restart", { agentId: lead.agentId });
      successor = await ctx.poll(async () => successorOf(await ctx.agents(prep.cwd), lead.agentId), { everyS: 5, limitS: 240 });
      // The successor opens with Faro's continuation prompt; let that turn finish before the
      // follow-up, so the input-token delta is the follow-up turn alone.
      await waitIdle(ctx, prep.cwd, successor.id).catch(() => undefined);
      beforeFollow = await cost(ctx, prep.cwd);
      const started = Date.now();
      const sentRun = await ctx.sh(`paseo send ${quote(successor.id)} ${quote(followUp)}`, { cwd: prep.cwd, timeoutS: 600 });
      sent = sentRun.code === 0;
      if (!sent) sendError = sentRun.out.slice(-400);
      // `paseo send` waits for the turn by default; keep a poll for older CLIs that return sooner.
      if (sent) await waitIdle(ctx, prep.cwd, successor.id).catch(() => undefined);
      followMs = Date.now() - started;
    } catch (error) {
      sendError = error instanceof Error ? error.message : String(error);
    }
    if (!sent || !successor) {
      // The bench CLI may not expose `paseo send`. A fresh run that is told to read the distilled
      // progress file still gets the same context; the meta says which path was taken.
      const agents = await ctx.agents(prep.cwd).catch(() => []);
      const file = await progressFile(ctx, prep.cwd, successor, agents);
      const run = await ctx.paseoRun({
        cwd: prep.cwd,
        prompt: `${followUp}\n\n${file ? `Read \`${file}\` first: it is the previous agent's distilled progress.` : ""}`,
        title: "restart follow-up",
      });
      followMs = run.ms;
    }
    const afterFollow = await cost(ctx, prep.cwd);
    const report = await hiddenReport(ctx, prep.cwd);
    return {
      output: JSON.stringify({ ...report, followMs, followInputTokens: delta(beforeFollow, afterFollow, "input"), followOutputTokens: delta(beforeFollow, afterFollow, "output") }),
      meta: {
        restart: restart?.message ?? null,
        successor: successor?.id ?? null,
        sent,
        sendError,
        followMs,
        followInputTokens: delta(beforeFollow, afterFollow, "input"),
        followOutputTokens: delta(beforeFollow, afterFollow, "output"),
        leadMs: lead.ms,
      },
    };
  },

  async plain(ctx, item, prep) {
    const first = await ctx.plainRun({ cwd: prep.cwd, prompt: firstPrompt });
    const beforeFollow = await cost(ctx, prep.cwd);
    const second = await ctx.plainRun({ cwd: prep.cwd, prompt: followUp, session: first.sessionId });
    const afterFollow = await cost(ctx, prep.cwd);
    const report = await hiddenReport(ctx, prep.cwd);
    return {
      output: JSON.stringify({ ...report, followMs: second.ms, followInputTokens: delta(beforeFollow, afterFollow, "input"), followOutputTokens: delta(beforeFollow, afterFollow, "output") }),
      meta: {
        followMs: second.ms,
        followInputTokens: delta(beforeFollow, afterFollow, "input"),
        followOutputTokens: delta(beforeFollow, afterFollow, "output"),
        leadMs: first.ms,
      },
    };
  },

  score(item, result) {
    const report = testReport(result?.output);
    const passed = report ? Math.min(TOTAL, Math.max(0, report.passed)) : 0;
    return { score: passed / TOTAL, max: 1, details: report ? `${passed}/${TOTAL} hidden tests` : "no hidden test report" };
  },
};
