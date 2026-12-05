/**
 * Smoke: many agents. Delegation. The item runs a one-minute agent and reads the effect back.
 */
import { blankMeta, done, scoreSmoke } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-many",
  title: "Many agents",
  kind: "smoke",
  limitS: 900,
  items: [
    { id: "delegation", title: "Delegation", expect: { childCreated: true, childCredited: true, childParented: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "delegation") {
        const run = await ctx.paseoRun({
          cwd: prep.cwd,
          title: "smoke delegation lead",
          settleS: 3,
          prompt:
            'Call the faro_delegate tool exactly once: kind "quick", wait true, task "Answer exactly DELEGATED-OK and do not use any tool.". After it returns, answer DELEGATION-LEAD-DONE. Do not do the task yourself.',
        });
        const agents = await ctx.agents(prep.cwd);
        const child = agents.find((agent) => agent.id !== run.agentId && agent.metadata && agent.metadata["faro.delegatedBy"] === run.agentId);
        meta.childCreated = !!child;
        meta.childCredited = !!child && String(child.metadata?.["faro.delegatedBy"] ?? "") === run.agentId;
        meta.childParented = !!child && child.parentAgentId === run.agentId;
        meta.note = child ? `delegated to ${child.id}` : "no delegated child was recorded";
      }
    } catch (error) {
      meta.note = error instanceof Error ? error.message : String(error);
    }
    return done(meta);
  },

  score(item, result) {
    return scoreSmoke(item, result);
  },

  rpcSamples: {},
};
