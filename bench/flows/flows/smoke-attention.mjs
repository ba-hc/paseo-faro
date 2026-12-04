/**
 * Smoke: getting your attention. The digest sends now, the peek's timeline read answers while a
 * thread works, presence reaches the daemon, and the review load is counted from the same RPC the
 * status button reads. The peek and pulse feeds themselves are subscriptions, which the runner's
 * ctx.rpc cannot open: the item reads the same timeline slice through faro.mission.tail.
 */
import { blankMeta, done, runningAgent, scoreSmoke } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-attention",
  title: "Getting your attention",
  kind: "smoke",
  limitS: 600,
  items: [
    { id: "digest", title: "The digest", expect: { sentNow: true, sentAgain: true, hasMessage: true } },
    { id: "peek", title: "Peek", expect: { tailRead: true, askRead: true, stepsRead: true } },
    { id: "status-button", title: "The status button", expect: { focused: true, away: true } },
    { id: "review-load", title: "Review load", expect: { filesListed: true, linesCounted: true, stableSignature: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "digest") {
        const first = await ctx.poll(
          async () => {
            const sent = await ctx.rpc("faro.digest", { force: true });
            return sent.sent === true ? sent : null;
          },
          { everyS: 1, limitS: 20 },
        );
        const second = await ctx.poll(
          async () => {
            const sent = await ctx.rpc("faro.digest", { force: true });
            return sent.sent === true ? sent : null;
          },
          { everyS: 1, limitS: 20 },
        );
        meta.sentNow = first.sent === true;
        meta.sentAgain = second.sent === true;
        meta.hasMessage = typeof first.message === "string" && first.message.length > 0;
        meta.note = `${first.message} · ${second.message}`;
      } else if (item.id === "peek") {
        const run = ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke peek",
          settleS: 2,
          prompt: "Run the shell command `sleep 20` and wait for it. Then answer PEEK-DONE.",
        });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke peek");
        const tail = await ctx.poll(
          async () => {
            const read = await ctx.rpc("faro.mission.tail", { agentId: agent.id, max: 5 });
            return read.lines.length ? read : null;
          },
          { everyS: 1, limitS: 30 },
        );
        meta.tailRead = Array.isArray(tail.lines);
        meta.askRead = typeof tail.ask === "string" && tail.ask.length > 0;
        meta.stepsRead = tail.lines.length > 0 && tail.lines.every((line) => typeof line.kind === "string" && typeof line.text === "string");
        await run.catch(() => null);
        meta.note = tail.lines.map((line) => `${line.kind}: ${line.text}`).join(" · ");
      } else if (item.id === "status-button") {
        const on = await ctx.rpc("faro.presence", { client: "smoke-bench", focused: true, busy: false });
        const away = await ctx.rpc("faro.presence", { client: "smoke-bench", focused: false });
        meta.focused = on.ok === true;
        meta.away = away.ok === true;
        meta.note = "a window reported focus and then leaving";
      } else if (item.id === "review-load") {
        await ctx.rpc("faro.review.look", { cwd: prep.cwd, phase: "enter" });
        await ctx.rpc("faro.review.look", { cwd: prep.cwd, phase: "leave" });
        await ctx.rpc("faro.review.look", { cwd: prep.cwd, phase: "enter" });
        await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke review load",
          settleS: 3,
          prompt: "Edit README.md and add a line that says REVIEW-LOAD at the end. Do not commit. Then answer REVIEW-EDITED.",
        });
        const since = await ctx.rpc("faro.review.since", { cwd: prep.cwd });
        const again = await ctx.rpc("faro.review.since", { cwd: prep.cwd });
        meta.filesListed = since.files.some((file) => file.path === "README.md");
        meta.linesCounted = since.additions + since.deletions >= 1;
        meta.stableSignature = again.files.length === since.files.length && again.additions === since.additions && again.deletions === since.deletions;
        meta.note = `${since.files.length} files, +${since.additions} −${since.deletions}`;
      }
    } catch (error) {
      meta.note = error instanceof Error ? error.message : String(error);
    }
    return done(meta);
  },

  score(item, result) {
    return scoreSmoke(item, result);
  },

  rpcSamples: {
    "faro.digest": { force: true },
    "faro.mission.tail": { agentId: "agent-1", max: 5 },
    "faro.presence": { client: "smoke-bench", focused: true, busy: false },
    "faro.review.look": { cwd: "/work/smoke", phase: "leave" },
    "faro.review.since": { cwd: "/work/smoke" },
  },
};
