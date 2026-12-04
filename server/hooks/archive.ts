/** Agent archive cleanup: every per-agent map and pending PR/checks state forgets it. */

import { checksTracks, collectedReviews, criticFindings, forgetFleetAgent } from "../fleet";
import { forgetQueue } from "../queue";
import { faroState } from "../state";
import type { FaroContext } from "../plugin/context";
import type { FaroRuntime } from "../plugin/runtime";
import type { FaroServices } from "../plugin/services";
import type { FaroArena } from "./arena";

type StoredAgent = { agentId?: unknown };

/** Drops a folder's record for an archived agent, whether it is a PR care or a PR watch. */
function forgetInStore(key: string, agentId: string): void {
  const raw = faroState.get(key) as unknown as Record<string, StoredAgent> | undefined;
  if (!raw || typeof raw !== "object") return;
  const all = { ...raw };
  let dropped = false;
  for (const [folder, entry] of Object.entries(all)) {
    if (entry?.agentId !== agentId) continue;
    delete all[folder];
    dropped = true;
  }
  if (dropped) faroState.set(key, all as never);
}

/** The parts of the two PR stores an archive needs: drop a folder's record for this agent. */
const prCare = { forget: (agentId: string) => forgetInStore("prCare", agentId) };
const prWatch = { forget: (agentId: string) => forgetInStore("prWatch", agentId) };

/** `prCare.forget` and `prWatch.forget`, without reaching into their private stores. */
export function forgetPrRecords(agentId: string): void {
  prCare.forget(agentId);
  prWatch.forget(agentId);
}

export function registerArchiveHook(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime, arena: FaroArena): () => void {
  return ctx.server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
    services.waits.forget(agent.id);
    services.interrupts.forget(agent.id);
    forgetQueue(agent.id);
    forgetPrRecords(agent.id);
    runtime.parentOf.delete(agent.id);
    runtime.threads.delete(agent.id);
    // 1.24: titles, last-turn times, checks decisions and closed questions go with the agent.
    runtime.forgetAgent(agent.id);
    collectedReviews.delete(agent.id);
    // 1.25: the fleet's other per-agent ids, and what this lead's critics said, go with it too.
    forgetFleetAgent(agent.id);
    try {
      criticFindings.forget(agent.id);
    } catch (error) {
      console.error("Faro: critic findings:", error);
    }
    // A checks track dies with its lead or its writer: no entry, no deadline timer left behind.
    // An expired or failed writer keeps its outcome so faro_result "checks" can still say why it
    // stopped; the lead's own archive drops that last entry.
    for (const [leadId, track] of checksTracks) {
      if (leadId !== agent.id && track.agentId !== agent.id) continue;
      if (track.timer) clearTimeout(track.timer);
      delete track.timer;
      if (leadId === agent.id || (!track.expired && !track.failed)) checksTracks.delete(leadId);
    }
    // An archived candidate no longer holds its arena open; the judge may start now.
    void arena.arenas
      .forget(paseo, agent.id)
      .then((a) => (a ? arena.arenaDone(a, paseo) : undefined))
      .catch((error) => console.error("Faro: arena:", error));
    services.limits.cancel(agent.id, paseo);
    services.councils.forget(agent.id);
    services.restarts.forget(agent.id);
    services.guards.forget(agent.id);
    services.claims.release(agent.id);
    services.spend.forget(agent.id);
    services.visual.forget(agent.id);
    for (const siblings of runtime.threads.values()) siblings.delete(agent.id);
  });
}
