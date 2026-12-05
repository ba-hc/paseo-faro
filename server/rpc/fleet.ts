/** Fleet RPCs: providers and quotas, routing a task, and what a quota card may do. */

import { limitAction, readFleet, routeTask } from "../../shared/contracts";
import { decideKind } from "../decider";
import { pickOut, readFleet as loadFleet, routeNow } from "../fleet";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerFleetRpc(ctx: FaroContext, services: FaroServices): void {
  const { server } = ctx;
  server.handle(readFleet, async ({ force }, { paseo }) => {
    const fleet = await loadFleet(paseo, !!force);
    return { providers: fleet.providers, quotas: fleet.quotas, fetchedAt: fleet.fetchedAt };
  });
  server.handle(routeTask, async ({ kind, text, avoidVendors, count, escalate, cheap, mode, cwd }, { paseo }) => {
    const current = await ctx.valuesOrNull();
    const decided = kind ?? (await decideKind(text ?? "", current)).kind;
    // 2.0: the mode shapes the pick. An Orchestrator lead plans and hands out, so it is picked as for a plan (the
    // lead tier) and keeps the decided kind: its checks track still starts for a build. A chat stays off max.
    const result = await routeNow(paseo, current, { kind: mode === "orchestrator" ? "plan" : decided, avoidVendors, count, escalate, cheap, ...(mode === "chat" ? { ceiling: "std" as const } : {}) }, cwd || null);
    return { kind: mode === "orchestrator" ? decided : result.kind, picks: result.picks.map(pickOut), ranked: result.ranked.slice(0, 8).map(pickOut), blocked: result.blocked };
  });
  // The card's buttons live in Limits.act: a hand-off onto a model that bills extra credits is refused there unless the request says you confirmed it.
  server.handle(limitAction, async (input, { paseo }) => services.limits.act(paseo, input, await ctx.valuesOrNull()));
}
