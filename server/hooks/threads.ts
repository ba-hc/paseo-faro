/** Thread cards in the parent chat: who a subagent is, and how its work is going. */

import { COUNCIL_META, DELEGATED_BY, DELEGATION_KIND, ROUTE_META } from "../../shared/contracts";
import { snapshotTree } from "../handback";
import type { FaroContext } from "../plugin/context";
import type { FaroRuntime } from "../plugin/runtime";
import type { FaroArena } from "./arena";

export function registerThreadsHook(ctx: FaroContext, runtime: FaroRuntime, arena: FaroArena): () => void {
  return ctx.server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    arena.arenas.track(agent);
    runtime.stampCwd(paseo, agent);
    // A subagent's claim is checked against what it changed, not what was already dirty.
    if (typeof agent.metadata?.[DELEGATED_BY] === "string" && agent.cwd) {
      void snapshotTree(agent.cwd)
        .then((snap) => (snap ? paseo.agents.ref(agent.id).setMetadata({ "faro.startTree": snap }) : undefined))
        .catch((error) => console.error("Faro: start snapshot:", error));
    }
    if (!agent.parentAgentId || agent.background) return;
    // Council members are drawn by the council card, not as loose threads.
    if (typeof agent.metadata?.[COUNCIL_META.id] === "string") return;
    runtime.parentOf.set(agent.id, agent.parentAgentId);
    const siblings = runtime.threads.get(agent.parentAgentId) ?? new Map();
    siblings.set(agent.id, "running");
    runtime.threads.set(agent.parentAgentId, siblings);
    if (agent.title) runtime.titles.set(agent.id, agent.title);
    if (!(await ctx.valuesOrNull())?.chatCards) return;
    try {
      await paseo.agents.ref(agent.parentAgentId).timeline.append({
        type: "plugin",
        id: `thread-${agent.id}`,
        kind: DELEGATION_KIND,
        version: 1,
        data: {
          childId: agent.id,
          title: agent.title ?? null,
          provider: agent.provider,
          role: typeof agent.metadata?.["faro.role"] === "string" ? (agent.metadata["faro.role"] as string) : null,
          route: typeof agent.metadata?.[ROUTE_META.why] === "string" ? (agent.metadata[ROUTE_META.why] as string) : null,
        },
      });
    } catch (error) {
      console.error("Faro: thread card:", error);
    }
  });
}
