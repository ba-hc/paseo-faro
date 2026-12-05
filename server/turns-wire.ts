/**
 * Faro 1.12 E, wired to the daemon in one place so index.server.ts needs a registration block and
 * one line in its failure branch: what each answer used, a mission's budget, the checkpoints behind
 * Restore and Branch, the handoff sheet, the line on a model change and a vendor that is down.
 * Every handler lives in its own module; nothing here calls a model or starts an agent on its own.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { track } from "./track";
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, ROUTE_META, type FaroValues } from "../shared/contracts";
import { laneLabel, vendorOf } from "../shared/router";
import { BRANCH_META, budgetAct, handoffPrepare, handoffStart, outageAct, switchLog, turnBranch, turnRestore, turnsList } from "../shared/turns";
import { Handoffs } from "./handoff";
import { routeNow } from "./fleet";
import { Limits } from "./limits";
import { recordSwitch, switchWhy } from "./modellog";
import { Outages, ownFlow } from "./outage";
import { BRANCH_PROMPT, Rewinds } from "./rewind";
import { Budgets, UsageMeter } from "./spend";
import { claudeProviders } from "./turns";
import { TurnClock, appendUsage, billedOf, wantsUsage } from "./usage";
import { crewKind, laneName, statsLog } from "./stats";

export type TurnsWireDeps = {
  values: () => Promise<FaroValues | null>;
  /** Whether a notice of this kind reaches you now (its level, Quiet, where you are). */
  needsYou: (paseo: PaseoApi, type: "question" | "failure", agent: { id: string; workspaceId?: string | null; title?: string | null }, values: FaroValues | null) => Promise<boolean>;
  /** A push for Faro's own notices, with the agent it opens. */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  limits: Limits;
  /** An API for the clock that re-arms the waiting tries after a restart: the latest from a hook or RPC, else the boot connection. */
  paseo: () => PaseoApi | null;
};

type HookAgent = {
  id: string;
  cwd: string;
  title: string | null;
  provider: string;
  workspaceId: string | null;
  parentAgentId: string | null;
  background: boolean;
  metadata: Record<string, unknown>;
};

export type TurnsWire = {
  dispose(): void;
  /**
   * In the failed branch of `agent.turn.after`: true when a vendor outage is being handled quietly
   * (a retry is scheduled, or the thread was handed on), so the generic failure notice stays away.
   */
  outage(paseo: PaseoApi, agent: HookAgent, message: string, values: FaroValues | null): Promise<boolean>;
  /** The Faro-driven sends of a stopped mission hold: true when this agent's mission hit its budget. */
  budgets: Budgets;
  outages: Outages;
  rewinds: Rewinds;
};

/** What a note of this many characters costs to read: a quarter of them, in tokens. */
const handoffTokensOf = (chars: number) => Math.ceil(chars / 4);

/** The agent as Limits and the outage handler read it, from a daemon snapshot. */
function agentLike(snap: Record<string, any>) {
  return {
    id: snap.id as string,
    workspaceId: (snap.workspaceId ?? null) as string | null,
    cwd: snap.cwd as string,
    provider: snap.provider as string,
    title: (snap.title ?? null) as string | null,
    metadata: (snap.metadata ?? {}) as Record<string, unknown>,
    model: (snap.model ?? null) as string | null,
    parentAgentId: (snap.parentAgentId ?? null) as string | null,
    labels: (snap.labels ?? null) as Record<string, string> | null,
    modeId: (snap.currentModeId ?? null) as string | null,
  };
}

export function registerTurns(server: PluginServerContext, deps: TurnsWireDeps): TurnsWire {
  const removers: Array<() => void> = [];
  const clock = new TurnClock();
  const meter = new UsageMeter();
  const rewinds = new Rewinds();

  const budgets = new Budgets({
    alert: async (paseo, agent, note) => {
      if (!(await deps.needsYou(paseo, "question", agent, await deps.values()))) return;
      await deps.push(note.title, note.body, note.key, agent.id);
    },
  });

  const alternative = async (paseo: PaseoApi, agent: { provider: string; model?: string | null; metadata?: Record<string, unknown> | null; title?: string | null }): Promise<string | null> => {
    const kind = typeof agent.metadata?.[ROUTE_META.kind] === "string" ? (agent.metadata[ROUTE_META.kind] as string) : "build";
    const pick = (await routeNow(paseo, await deps.values(), { kind: kind as never, avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] }).catch(() => null))?.picks[0];
    return pick && pick.score > -5 ? laneLabel(pick) : null;
  };

  const outages = new Outages({
    values: deps.values,
    alternative: (paseo, agent) => alternative(paseo, agent as never),
    handoff: async (paseo, agent, automatic) => deps.limits.handoff(paseo, agentLike(agent as never), await deps.values(), automatic, "outage"),
  });

  const handoffs = new Handoffs({
    values: deps.values,
    afterHandoff: async ({ paseo, from, childId, lane, promptChars }) => {
      await recordSwitch(paseo, childId, { from: from.model ?? from.provider, to: lane, why: switchWhy("sheet", false), startTokens: handoffTokensOf(promptChars) }, await deps.values());
    },
  });

  // A hand-off after a quota limit or an outage leaves a line in the new thread's chat.
  deps.limits.afterHandoff = async ({ paseo, from, childId, lane, reason, automatic, promptChars }) => {
    await recordSwitch(paseo, childId, { from: from.model ?? from.provider, to: lane, why: switchWhy(reason, automatic), ...(promptChars > 0 ? { startTokens: handoffTokensOf(promptChars) } : {}) }, await deps.values());
  };

  // ── RPCs ──
  server.handle(budgetAct, async ({ agentId, action }, { paseo }) => budgets.act(paseo, agentId, action));
  server.handle(turnsList, async ({ agentId }, { paseo }) => rewinds.list(paseo, agentId));
  server.handle(turnRestore, async ({ agentId, turnId, action, force, removeCreated }, { paseo }) => {
    const result = await rewinds.restore(paseo, agentId, turnId, action, !!force, !!removeCreated);
    // 1.13: putting a turn's files back says it went wrong, for "What worked for you"; Undo takes that back.
    if (result.ok) {
      if (action === "restore") track.mark(agentId, "restored");
      else track.unmark(agentId, "restored");
    }
    return result;
  });
  server.handle(turnBranch, async ({ agentId, turnId }, { paseo }) => rewinds.branch(paseo, agentId, turnId));
  server.handle(handoffPrepare, async ({ agentId }, { paseo }) => handoffs.prepare(paseo, agentId));
  server.handle(handoffStart, async (input, { paseo }) => handoffs.start(paseo, input));
  server.handle(switchLog, async ({ agentId, from, to, why }, { paseo }) => ({ ok: await recordSwitch(paseo, agentId, { from, to, why: why ?? "you switched" }, await deps.values()) }));
  server.handle(outageAct, async ({ agentId, action }, { paseo }) => outages.act(paseo, agentId, action));

  // ── Hooks ──
  removers.push(
    server.addHook("agent.create.after", async ({ agent }) => {
      meter.created(agent.id);
    }),
  );

  removers.push(
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      if (agent.background) return;
      clock.begin(agent.id);
      outages.turnStarted(paseo, agent as never);
      void outages.recover(paseo);
      // A restart's pending quota resumes are re-armed here too, not only when a client asks.
      void deps.limits.recover(paseo).catch((error) => console.error("Faro: auto-resume recover:", error));
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      const startedAt = clock.end(agent.id);
      if (agent.background) return;
      const current = await deps.values();
      const hook = agent as unknown as HookAgent;
      // The checkpoint this turn began with joins the ring, whatever the turn's outcome.
      void rewinds.capture(paseo, hook, turnId, startedAt, current).catch((error) => console.error("Faro: ring:", error));
      if (outcome.kind === "completed") {
        void outages.onCompleted(paseo, hook as never).catch((error) => console.error("Faro: outage clear:", error));
        void (async () => {
          const disjoint = (await claudeProviders(paseo)).has(agent.provider.split("/")[0] ?? agent.provider);
          const spend = await meter.read(paseo, agent, disjoint);
          if (!spend) return;
          statsLog.record({
            at: Date.now(),
            agent: agent.id,
            lane: laneName(agent, spend.model),
            vendor: vendorOf(agent.provider, spend.model),
            tokens: spend.tokens,
            usd: spend.usd,
            secs: startedAt === null ? null : Math.round((Date.now() - startedAt) / 1000),
            billed: billedOf(agent.provider, spend.model),
            crew: crewKind(agent),
            ok: true,
          });
          // Councils, arenas and critics draw their own cards; a line under each of their answers would be noise.
          if (wantsUsage(current) && !ownFlow(hook)) await appendUsage(paseo, { id: agent.id, provider: agent.provider, model: spend.model }, turnId, spend, startedAt);
          await budgets.record(paseo, hook, spend);
        })().catch((error) => console.error("Faro: usage:", error));
      } else if (outcome.kind === "failed") {
        statsLog.record({ at: Date.now(), agent: agent.id, lane: laneName(agent, null), vendor: vendorOf(agent.provider, null), tokens: 0, usd: null, secs: startedAt === null ? null : Math.round((Date.now() - startedAt) / 1000), billed: billedOf(agent.provider, null), crew: crewKind(agent), ok: false });
      } else if (outcome.kind === "canceled") {
        // Stopping the turn also ends a queued outage try: its timer goes, and so does the mark a
        // restart would otherwise wake into a "continue" you cancelled.
        void outages.abandon(paseo, hook).catch((error) => console.error("Faro: outage clear:", error));
      }
    }),
  );

  removers.push(
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      clock.forget(agent.id);
      meter.forget(agent.id);
      // Drop the queued retry and its mark too: an unarchived thread must not wake to an old one.
      void outages.abandon(paseo, agent).catch((error) => console.error("Faro: outage clear:", error));
      rewinds.forget(agent.id);
    }),
  );

  // A branched thread is told where its note is.
  removers.push(
    server.addHook("agent.open.before", async ({ request }) => {
      if (request.background || request.purpose !== "interactive" || !request.metadata?.[BRANCH_META]) return undefined;
      if (request.labels?.[LABEL_ROLE]) return undefined;
      return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), BRANCH_PROMPT] };
    }),
  );

  // After a daemon restart the tries that were waiting are armed again, as soon as there is an API to use.
  // Both recoveries run once and keep a `recovered` flag that a failure resets: once both stand,
  // the 15 s timer has nothing left to do and stops (1.24).
  const recoveredOf = (o: unknown): boolean => (o as { recovered?: unknown }).recovered === true;
  let recovering = false;
  const recoverTimer = setInterval(() => {
    const paseo = deps.paseo();
    if (!paseo || recovering) return;
    recovering = true;
    void Promise.all([
      outages.recover(paseo).catch((error) => console.error("Faro: outage recover:", error)),
      deps.limits.recover(paseo).catch((error) => console.error("Faro: auto-resume recover:", error)),
    ]).finally(() => {
      recovering = false;
      if (recoveredOf(outages) && recoveredOf(deps.limits)) clearInterval(recoverTimer);
    });
  }, 15_000);
  (recoverTimer as { unref?: () => void }).unref?.();

  return {
    budgets,
    outages,
    rewinds,
    outage: (paseo, agent, message, values) => outages.onFailed(paseo, agent as never, message, values),
    dispose() {
      clearInterval(recoverTimer);
      outages.dispose();
      for (const remove of removers) remove();
    },
  };
}
