/** Fleet RPCs: providers and quotas, routing a task, and what a quota card may do. */

import { limitAction, readFleet, routeTask } from "../../shared/contracts";
import { swimlaneRead } from "../../shared/swimlane";
import { decideKind } from "../decider";
import { pickOut, readFleet as loadFleet, routeNow } from "../fleet";
import { readSwimlane } from "../swimlane";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerFleetRpc(ctx: FaroContext, services: FaroServices): void {
  const { server } = ctx;
  server.handle(readFleet, async ({ force }, { paseo }) => {
    const fleet = await loadFleet(paseo, !!force);
    return { providers: fleet.providers, quotas: fleet.quotas, fetchedAt: fleet.fetchedAt };
  });
  server.handle(routeTask, async ({ kind, text, avoidVendors, count, escalate, cheap }, { paseo }) => {
    const current = await ctx.valuesOrNull();
    const result = await routeNow(paseo, current, { kind: kind ?? (await decideKind(text ?? "", current)).kind, avoidVendors, count, escalate, cheap });
    return { kind: result.kind, picks: result.picks.map(pickOut), ranked: result.ranked.slice(0, 8).map(pickOut), blocked: result.blocked };
  });
  // The card's buttons live in Limits.act: a hand-off onto a model that bills extra credits is refused there unless the request says you confirmed it.
  server.handle(limitAction, async (input, { paseo }) => services.limits.act(paseo, input, await ctx.valuesOrNull()));
  // 1.25: the 3-layer Gantt of orchestrated jobs (you → main → orchestrator → workers).
  server.handle(swimlaneRead, async (input, { paseo }) => readSwimlane(paseo, input));
}
