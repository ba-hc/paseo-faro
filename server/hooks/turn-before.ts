/** What Faro does as a turn starts: settle old cards, take a checkpoint, and start a checks track. */

import { DELEGATED_BY, ROUTE_META, SWARM_META, crewOf } from "../../shared/contracts";
import { HIVE_META } from "../../shared/hive";
import { FAILED_META } from "../../shared/waiting";
import { CHECKS_FIRST_TURN_MS, CHECKS_KINDS, settleChecksTrack, skipChecksTrack, startChecksTrack } from "../fleet";
import type { PaseoApi } from "../paseo";
import type { FaroContext } from "../plugin/context";
import { inChatsFolder } from "../plugin/paths";
import type { FaroRuntime } from "../plugin/runtime";
import type { FaroServices } from "../plugin/services";
import { smallSpecAsync } from "../task-size";
import { latestExchange } from "../timeline";
import { closeQuestion } from "../turns";

export function registerTurnBeforeHooks(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime): Array<() => void> {
  const removers: Array<() => void> = [];
  // A question is closed once per turn id, even if the hook fires twice for the same turn (kept on the runtime, pruned on archive).
  const closedQuestionFor = runtime.closedQuestionFor;

  function closeQuestionForTurn(paseo: PaseoApi, agent: { id: string; metadata?: Record<string, unknown> | null }, turnId: string | null): void {
    if (turnId && closedQuestionFor.get(agent.id) === turnId) return;
    closedQuestionFor.set(agent.id, turnId);
    void closeQuestion(paseo, agent).catch((error) => console.error("Faro: recap:", error));
  }

  removers.push(
    ctx.server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      // A new turn (by hand or by the timer) makes a pending auto-resume moot and settles its card.
      services.limits.turnStarted(paseo, agent);
      // Someone answered it: a snooze has nothing left to wait for.
      services.interrupts.event(paseo, agent.id, "started");
      // The error card from the last turn goes once a new one starts.
      if (!agent.background && agent.metadata?.[FAILED_META]) void paseo.agents.ref(agent.id).setMetadata({ [FAILED_META]: null }).catch(() => undefined);
      // and answers the question the last turn ended on.
      closeQuestionForTurn(paseo, agent, turnId);
      const parent = runtime.parentOf.get(agent.id);
      if (parent) runtime.threads.get(parent)?.set(agent.id, "running");
      services.spend.turnStarted(agent.id);
      void ctx
        .valuesOrNull()
        .then((current) => services.visual.before(agent, current?.visualChecks !== false))
        .catch((error) => console.error("Faro: visual:", error));
      // A silent checkpoint of the tree, so this turn can be rewound. 1.24: a Single agent is the plain
      // model; its prompt never waits up to 3 s on a checkpoint.
      if (crewOf(agent.metadata) === "solo") return;
      await services.guards.before(paseo, agent, await ctx.valuesOrNull()).catch((error) => console.error("Faro: checkpoint:", error));
    }),
  );

  // 1.23: the checks track for a lead's opening build request, started off the hook so prompt delivery never waits.
  removers.push(
    ctx.server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      // Only a top-level lead Faro did not start for a role or a swarm can collect a track.
      if (agent.background || agent.parentAgentId || typeof agent.metadata?.[DELEGATED_BY] === "string" || typeof agent.metadata?.["faro.role"] === "string" || agent.metadata?.[HIVE_META] || typeof agent.metadata?.[SWARM_META.id] === "string") return;
      // A task Faro already routed as plan, review, explore or quick gets no checks track; the
      // request text is classified again only when the launch had no kind (a manual model pick).
      const routedKind = typeof agent.metadata?.[ROUTE_META.kind] === "string" ? (agent.metadata[ROUTE_META.kind] as string) : null;
      if (routedKind && !CHECKS_KINDS.has(routedKind)) return;
      // 1.23: a single agent works alone; an orchestrator always gets the track (the build-and-test gate).
      const fromMeta = crewOf(agent.metadata);
      if (fromMeta === "solo") {
        skipChecksTrack(agent.id);
        return;
      }
      // 1.24: the track is decided on the lead's opening turn only; turns 2..N don't refresh the agent again.
      if (runtime.checksEvaluated.has(agent.id)) return;
      runtime.checksEvaluated.add(agent.id);
      if (runtime.checksEvaluated.size > 5_000) runtime.checksEvaluated.delete(runtime.checksEvaluated.values().next().value as string);
      void (async () => {
        const current = await ctx.valuesOrNull();
        if (!current || !agent.cwd || inChatsFolder(agent.cwd, current)) return;
        const snap = (await paseo.agents.ref(agent.id).refresh())?.agent as { createdAt?: string; status?: string; labels?: Record<string, unknown> | null } | undefined;
        // The hook's agent carries metadata only: a crew set by label (`paseo run --label faro.crew=solo`)
        // is on the full snapshot.
        const crew = fromMeta ?? crewOf(snap?.labels);
        if (crew === "solo") {
          skipChecksTrack(agent.id);
          return;
        }
        const wanted = crew === "orchestrator" || (!!current.autoChecks && !!current.routeTools);
        if (!wanted) return;
        const born = snap?.createdAt ? Date.parse(snap.createdAt) : NaN;
        if (!(Date.now() - born < CHECKS_FIRST_TURN_MS)) return;
        // The request lands in the timeline as the turn starts: a short retry covers the gap.
        let request: string | null = null;
        for (let i = 0; i < 4 && !request; i++) {
          request = (await latestExchange(paseo, agent.id)).request;
          if (!request && i < 3) await new Promise((r) => setTimeout(r, 750));
        }
        if (!request?.trim()) return;
        // A small spec: a parallel writer costs more than it saves (see task-size.ts), so the lead works alone.
        if (await smallSpecAsync(request, agent.cwd)) {
          skipChecksTrack(agent.id);
          return;
        }
        const childId = await startChecksTrack(paseo, current, agent, request);
        if (childId) {
          const after = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as { status?: string } | undefined;
          // If the turn ended (or the agent vanished) while the writer was routed, no one will
          // collect it: stop it now rather than leave a test file and a timer behind.
          if (!after || after.status !== "running") await settleChecksTrack(paseo, agent.id);
        }
      })().catch((error) => console.error("Faro: checks track:", error));
    }),
  );

  return removers;
}
