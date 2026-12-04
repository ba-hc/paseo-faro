/**
 * Smoke: the composer. Steer and the hold, Run on a shell block, and the follow-up queue, each
 * driven through the real RPC and read back. Faro arm only; every score is a set of flags.
 */
import { blankMeta, done, runningAgent, scoreSmoke } from "../fixtures/smoke/shared.mjs";

const RUN_MARK = "FARO_RUN_OK";
const RUN_COMMAND = `node -e "console.log('${RUN_MARK}')"`;

export default {
  id: "smoke-composer",
  title: "In the composer",
  kind: "smoke",
  limitS: 600,
  items: [
    {
      id: "steer-hold",
      title: "Steer and the hold",
      /** The hold is real only while a turn runs, and Cancel hands the text back. */
      expect: { held: true, cancelled: true },
      prompt: "Run the shell command `sleep 45` and wait for it to finish. Then answer STEER-DONE.",
    },
    {
      id: "run",
      title: "Run",
      expect: { exitZero: true, marker: true },
    },
    {
      id: "follow-up-queue",
      title: "Follow-up queue",
      expect: { heldWhileBusy: true, cleared: true },
      prompt: "Run the shell command `sleep 45` and wait for it, then answer QUEUE-DONE.",
    },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "steer-hold") {
        const run = ctx.paseoRun({ cwd: prep.cwd, prompt: item.prompt, title: "smoke steer hold", settleS: 2 });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke steer hold");
        const held = await ctx.rpc("faro.steer", { agentId: agent.id, text: "STEER-HOLD-MARKER", mode: "steer", hold: true });
        meta.held = held.held === true;
        const cancelled = await ctx.rpc("faro.steer-act", { agentId: agent.id, action: "cancel" });
        meta.cancelled = cancelled.text === "STEER-HOLD-MARKER";
        await run.catch(() => null);
        meta.note = meta.held && meta.cancelled ? "held a steer, then Cancel returned its text" : "the hold did not stay on a running turn";
      } else if (item.id === "run") {
        const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: "Reply with exactly RUN-READY and nothing else.", title: "smoke run", settleS: 2 });
        const started = await ctx.rpc("faro.run", { agentId: run.agentId, command: RUN_COMMAND });
        let read = null;
        await ctx.poll(
          async () => {
            read = await ctx.rpc("faro.run-read", { terminalId: started.terminalId, command: RUN_COMMAND });
            return read.exit !== null;
          },
          { everyS: 1, limitS: 90 },
        );
        meta.exitZero = !!read && read.exit === 0;
        meta.marker = !!read && read.lines.some((line) => line.includes(RUN_MARK));
        meta.note = `terminal ${started.name}: exit ${read?.exit ?? "none"}`;
      } else if (item.id === "follow-up-queue") {
        const run = ctx.paseoRun({ cwd: prep.cwd, prompt: item.prompt, title: "smoke queue", settleS: 2 });
        run.catch(() => undefined);
        const agent = await runningAgent(ctx, prep.cwd, "smoke queue");
        await ctx.rpc("faro.queue", { agentId: agent.id, action: "add", text: "FARO-QUEUED-FOLLOWUP" });
        const read = await ctx.rpc("faro.queue", { agentId: agent.id, action: "read" });
        meta.heldWhileBusy = read.items.includes("FARO-QUEUED-FOLLOWUP") && read.paused === null;
        await ctx.rpc("faro.queue", { agentId: agent.id, action: "clear" });
        const after = await ctx.rpc("faro.queue", { agentId: agent.id, action: "read" });
        meta.cleared = after.items.length === 0 && after.paused === null;
        await run.catch(() => null);
        meta.note = meta.heldWhileBusy && meta.cleared ? "queued behind a turn, then cleared" : "the queue did not hold behind the turn";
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
    "faro.steer": { agentId: "agent-1", text: "hold this until the turn is over", mode: "steer", hold: true },
    "faro.steer-act": { agentId: "agent-1", action: "cancel" },
    "faro.run": { agentId: "agent-1", command: RUN_COMMAND },
    "faro.run-read": { terminalId: "terminal-1", command: RUN_COMMAND },
    "faro.queue": { agentId: "agent-1", action: "add", text: "one more thing after this turn" },
  },
};
