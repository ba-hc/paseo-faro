/**
 * Smoke: turns and cost. Restore and Branch from a kept turn and the handoff sheet. Everything is
 * read back from the RPC or the agent's own metadata.
 */
import { blankMeta, done, scoreSmoke } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-cost",
  title: "Turns and cost",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "restore-branch", title: "Restore and Branch", expect: { listed: true, restored: true, undoOffered: true, branched: true } },
    { id: "handoff-sheet", title: "Handoff sheet", expect: { sheet: true, started: true, credited: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "restore-branch") {
        await ctx.workspace(prep.cwd);
        const before = await ctx.readFile(prep.cwd, "README.md");
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke restore",
          settleS: 3,
          prompt: "Edit README.md and add a line that says SMOKE-RESTORE at the end. Do not commit. Then answer RESTORE-EDITED.",
        });
        const turns = await ctx.poll(
          async () => {
            const found = await ctx.rpc("faro.turns-list", { agentId: run.agentId });
            return found.turns.length ? found : null;
          },
          { everyS: 1, limitS: 45 },
        );
        const turn = turns.turns[turns.turns.length - 1];
        meta.listed = turns.turns.length >= 1 && turn.files >= 1 && turn.n >= 1;
        const restore = await ctx.rpc("faro.turn-restore", { agentId: run.agentId, turnId: turn.id, action: "restore" });
        const after = await ctx.readFile(prep.cwd, "README.md");
        meta.restored = restore.ok === true && after === before && !after.includes("SMOKE-RESTORE");
        meta.undoOffered = restore.undo === true;
        const branch = await ctx.rpc("faro.turn-branch", { agentId: run.agentId, turnId: turn.id });
        meta.branched = branch.ok === true && typeof branch.agentId === "string" && branch.agentId.length > 0;
        meta.note = `${restore.message} ${branch.message}`;
      } else if (item.id === "handoff-sheet") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke handoff",
          settleS: 2,
          prompt: "Read README.md, then answer: The smoke handoff goal is ready.\nNext: start the handoff.",
        });
        const sheet = await ctx.rpc("faro.handoff-prepare", { agentId: run.agentId });
        meta.sheet = typeof sheet.title === "string" && Array.isArray(sheet.lanes) && sheet.busy === false;
        const started = await ctx.rpc("faro.handoff-start", {
          agentId: run.agentId,
          goal: sheet.goal || "Continue the smoke handoff task.",
          done: sheet.done,
          next: sheet.next || "Continue.",
          files: sheet.files,
        });
        const list = await ctx.agents(prep.cwd);
        const child = list.find((agent) => agent.id === started.agentId);
        meta.started = started.ok === true && !!child;
        meta.credited = !!child && child.metadata?.["faro.handoff.from"] === run.agentId;
        meta.note = started.message;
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
    "faro.turns-list": { agentId: "agent-1" },
    "faro.turn-restore": { agentId: "agent-1", turnId: "turn-1", action: "restore" },
    "faro.turn-branch": { agentId: "agent-1", turnId: "turn-1" },
    "faro.handoff-prepare": { agentId: "agent-1" },
    "faro.handoff-start": { agentId: "agent-1", goal: "Continue the smoke task.", done: [], next: "Continue.", files: ["README.md"] },
  },
};
