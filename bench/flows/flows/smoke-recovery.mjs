/**
 * Smoke: recovery and automation that can run headless. A Someday task started now in its own
 * worktree and read back from the list, and edits handed back to an agent from its turn-end
 * snapshot. Scheduled agents need a host setting no RPC can write; that flow is in SKIPPED.md.
 */
import { blankMeta, done, scoreSmoke, waitMeta } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-recovery",
  title: "Recovery and automation",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "someday", title: "Someday and spare quota", expect: { added: true, started: true, movedToDone: true } },
    { id: "hand-back", title: "Hand back", expect: { snapshot: true, handedBack: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "someday") {
        await ctx.workspace(prep.cwd);
        const added = await ctx.rpc("faro.someday.add", {
          text: "Write someday-ok.txt with SOMEDAY-OK and answer SOMEDAY-DONE.",
          cwd: prep.cwd,
          kind: "quick",
        });
        const list = await ctx.rpc("faro.someday.list", {});
        meta.added = list.waiting.some((task) => task.id === added.task.id);
        const run = await ctx.rpc("faro.someday.run", { id: added.task.id });
        meta.started = typeof run.agentId === "string" && run.agentId.length > 0 && typeof run.lane === "string" && run.lane.length > 0;
        const after = await ctx.rpc("faro.someday.list", {});
        const doneTask = after.done.find((task) => task.id === added.task.id);
        meta.movedToDone = !!doneTask && doneTask.runs.some((entry) => entry.agentId === run.agentId) && !after.waiting.some((task) => task.id === added.task.id);
        meta.note = run.message;
      } else if (item.id === "hand-back") {
        const run = await ctx.paseoRun({ cwd: prep.cwd, prompt: "Read README.md and answer HAND-BACK-READY.", title: "smoke hand back", settleS: 3 });
        const snapshot = await waitMeta(ctx, prep.cwd, run.agentId, "faro.turnEnd", 45);
        meta.snapshot = !!snapshot && typeof snapshot.sha === "string" && snapshot.sha.length >= 7;
        const before = await ctx.readFile(prep.cwd, "README.md");
        await ctx.writeFile(prep.cwd, "README.md", `${before}\nHAND-BACK-EDIT\n`);
        const handed = await ctx.rpc("faro.handback", { agentId: run.agentId, note: "I moved the paragraph by hand." });
        meta.handedBack = handed.files >= 1 && /Handed back/.test(handed.message);
        meta.note = handed.message;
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
    "faro.someday.add": { text: "Write someday-ok.txt and answer.", cwd: "/work/smoke", kind: "quick" },
    "faro.someday.list": {},
    "faro.someday.run": { id: "task-1" },
    "faro.handback": { agentId: "agent-1", note: "I edited this by hand." },
  },
};
