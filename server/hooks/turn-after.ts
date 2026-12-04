/** What Faro does when a turn ends: settle cards, record the turn, notify, and hand on failures. */

import { AUTORUN_META } from "../autorun";
import { DELEGATED_BY, ROUTE_META, SWARM_META, isOrchestratorAgent } from "../../shared/contracts";
import { HIVE_META } from "../../shared/hive";
import { asksUser } from "../../shared/recap";
import { redactSecrets } from "../../shared/redact";
import { FAILED_META } from "../../shared/waiting";
import { doneNote, failNote, finishPushOn, quietFinish } from "../done";
import { checksHandover, isSilentOrchestrator, orchestratorHandover, reviewHandover, settleChecksTrack, sizeBucketOfAgent } from "../fleet";
import { invalidateGitCache } from "../git";
import { recordTurnEnd } from "../handback";
import { invalidateCheck } from "../check";
import { isLimitError } from "../limits";
import { clearTurnEnding, markTurnEnding, onQueueTurn } from "../queue";
import { SCHEDULE_META } from "../schedules";
import { steering } from "../steer";
import { track } from "../track";
import { recordTurn, turnEntries } from "../turns";
import type { FaroContext } from "../plugin/context";
import type { FaroMaintenance } from "../plugin/maintenance";
import type { FaroRuntime } from "../plugin/runtime";
import type { FaroServices } from "../plugin/services";
import type { Wires } from "../plugin/wires";
import type { FaroArena } from "./arena";
import type { LateWires } from "./open";

/** 1.25: the size a delegated agent was routed at, for the track's contextual key; none for others. */
function trackSignals(metadata: Readonly<Record<string, unknown>> | null | undefined): { sizeBucket: NonNullable<ReturnType<typeof sizeBucketOfAgent>> } | undefined {
  const sizeBucket = sizeBucketOfAgent(metadata);
  return sizeBucket ? { sizeBucket } : undefined;
}

export function registerTurnAfterHook(
  ctx: FaroContext,
  services: FaroServices,
  runtime: FaroRuntime,
  maintenance: FaroMaintenance,
  arena: FaroArena,
  late: LateWires,
): () => void {
  return ctx.server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const wires = late.wires;
    if (!wires) throw new Error("Faro's feature wires are not ready.");
    // The queue's RPC holds off until this hook has read the turn and run the queue.
    if (!agent.background) markTurnEnding(agent.id);
    // 1.24: when this session reopens, how long it sat idle picks its prompt-cache lifetime.
    runtime.turnEnded(agent.id);
    const entriesP = outcome.kind === "completed" ? turnEntries(paseo, agent.id, turnId).catch(() => []) : null;
    // 1.23: a checks track the lead never collected stops with the lead's turn; a finished one is
    // handed to its lead if the lead still works and hasn't asked for it. A failed or cancelled
    // writer is marked so faro_result "checks" answers at once, and a working lead is told now.
    void settleChecksTrack(paseo, agent.id).catch((error) => console.error("Faro: checks track:", error));
    const handover =
      outcome.kind === "completed"
        ? checksHandover(paseo, agent.id)
        : checksHandover(paseo, agent.id, outcome.kind === "failed" ? outcome.error.message : outcome.reason);
    void handover
      .then((result) => (result ? steering.send(paseo, { agentId: result.leadId, text: result.text, mode: "steer", hold: false }, 0) : undefined))
      .catch((error) => console.error("Faro: checks handover:", error));
    // Only a review delegate has anything to hand over; every other finished turn would pay a
    // refresh RPC just to learn its kind.
    const isReview = agent.metadata?.[ROUTE_META.kind] === "review";
    // What the hook already holds of the reviewer, so reviewHandover skips its own refresh RPC.
    const reviewInfo = {
      metadata: agent.metadata as Record<string, unknown> | null | undefined,
      provider: agent.provider,
      model: (agent as { model?: string }).model,
    };
    const reviewNote = !isReview
      ? null
      : outcome.kind === "completed"
        ? reviewHandover(paseo, agent.id, undefined, reviewInfo)
        : reviewHandover(paseo, agent.id, outcome.kind === "failed" ? outcome.error.message : outcome.reason, reviewInfo);
    if (reviewNote)
      void reviewNote
        .then((result) => (result ? steering.send(paseo, { agentId: result.leadId, text: result.text, mode: "steer", hold: false }, 0) : undefined))
        .catch((error) => console.error("Faro: review handover:", error));
    // 1.25: an isolated orchestrator ended: its main session wakes once, with the final summary (or why it
    // stopped). Its workers' handovers went to the orchestrator above, never here; orchestratorHandover
    // claims the id first, so a second turn end or a faro_result that already read it sends nothing.
    if (isOrchestratorAgent(agent.metadata as Record<string, unknown> | null | undefined)) {
      const orchestratorInfo = { metadata: agent.metadata as Record<string, unknown> | null | undefined, title: agent.title };
      void (
        outcome.kind === "completed"
          ? orchestratorHandover(paseo, agent.id, undefined, orchestratorInfo)
          : orchestratorHandover(paseo, agent.id, outcome.kind === "failed" ? outcome.error.message : outcome.reason, orchestratorInfo)
      )
        .then((result) => (result ? steering.send(paseo, { agentId: result.mainId, text: result.text, mode: "steer", hold: false }, 0) : undefined))
        .catch((error) => console.error("Faro: orchestrator handover:", error));
    }
    void maintenance.maybeSweep(paseo);
    void services.waits.settle(paseo, agent.id, agent.metadata).catch((error) => console.error("Faro: waiting mark:", error));
    // The turn may have changed package.json or .faro/check; the next read re-detects.
    if (agent.cwd) invalidateCheck(agent.cwd);
    // 1.25: and the hot tree caches (git summary, affected, twice, cochange) read it again.
    if (agent.cwd) invalidateGitCache(agent.cwd);
    runtime.stampCwd(paseo, agent);
    // A snooze "until its next turn ends" wakes now, and that notice stands in for the finish's.
    const snoozedBefore = services.interrupts.isSnoozed(agent.id);
    if (outcome.kind === "completed") services.interrupts.event(paseo, agent.id, "ended");
    else if (outcome.kind === "failed") services.interrupts.event(paseo, agent.id, "failed");
    if (outcome.kind === "completed") {
      void ctx
        .valuesOrNull()
        .then(async (current) => {
          // One timeline read serves the recap and the guard.
          const entries = await entriesP!;
          // A newer turn already started: these entries belong to another turn, so no recap or
          // metadata write may land over it.
          const mine = turnId ? entries.filter((e) => e.turnId === undefined || e.turnId === turnId) : entries;
          if (turnId && entries.length > 0 && mine.length === 0) {
            clearTurnEnding(agent.id);
            return;
          }
          void services.guards.after(paseo, agent, outcome, entries, current).catch((error) => console.error("Faro: guard:", error));
          // 1.12 F: evidence under the answer, hard checks, PR care.
          void wires.review.afterTurn(paseo, agent, turnId, entries, current).catch((error) => console.error("Faro: review:", error));
          // 1.12 C: which threads edited the same files.
          wires.mission.afterTurn(agent, entries);
          const recap = await recordTurn(paseo, agent, turnId, current, mine);
          // 1.13 turn: features that read a finished turn (entries and recap are already read).
          // A swarm worker's record comes from Faro's own look at its step (server/hive.ts), so it isn't counted twice.
          const hiveWorker = (agent.metadata?.[HIVE_META] as { role?: unknown } | undefined)?.role === "worker";
          if (current?.learnRouting !== false && !hiveWorker) void track.turn(paseo, agent, entries, undefined, trackSignals(agent.metadata)).catch((error) => console.error("Faro: track:", error));
          // 1.13 R: the workspace whose agent just finished is read again for collisions (about 20 s later).
          wires.radar.afterTurn(paseo, agent, current);
          // 1.13 P: with "Prove after turns" on, a turn that changed tests and code is proven in the background.
          wires.lab.afterTurn(paseo, agent, turnId, current);
          // 1.13 M: what this turn asked and found goes into the project's memory (nothing waits on it).
          void wires.memory.afterTurn(agent, turnId, entries, recap, current).catch((error) => console.error("Faro: memory:", error));
          // 1.13 T: the legs this turn's calls added; a turn that completed all three without asking tells you once.
          void services.taint.turn(paseo, agent, entries, current).catch((error) => console.error("Faro: rule of two:", error));
          if (!agent.background) {
            // Hand back works with the main agent; threads don't need a snapshot every turn.
            if (!agent.parentAgentId) void recordTurnEnd(paseo, agent).catch((error) => console.error("Faro: turn end:", error));
            void onQueueTurn(paseo, agent, "completed", asksUser(recap)).catch((error) => console.error("Faro: queue:", error));
            void services.visual.after(paseo, agent).catch((error) => console.error("Faro: visual:", error));
            if (!quietFinish(agent)) ctx.fire({ event: "onTurnAfter", cwd: agent.cwd ?? "", title: `${agent.title ?? "An agent"} finished`, detail: recap?.gist ?? undefined, agentId: agent.id, ok: true });
          }
          if (agent.metadata?.[SCHEDULE_META]) void services.schedules.settle(paseo, agent).catch((error) => console.error("Faro: schedule:", error));
          // 1.13 H: a Someday run is archived when it changed nothing, checked when it did.
          if (agent.metadata?.["faro.harvest"]) void wires.harvest.settle(paseo, agent).catch((error) => console.error("Faro: harvest:", error));
          // 1.20: a mid-tier judge that ended unsure hands the arena to a stronger one.
          if (agent.metadata?.["faro.arena"]) void arena.judgeTurn(paseo, agent).catch((error) => console.error("Faro: second judge:", error));
          if (!current || quietFinish(agent) || snoozedBefore) return;
          // A question needs you now; a plain finish can wait for the morning digest.
          const asks = asksUser(recap);
          if (!finishPushOn(current, asks)) return;
          if (!asks && ctx.quietNow(current)) return;
          // Its level (yours, if you set one) and where you are decide: phone, or the inbox only.
          // Looking at Paseo, it already shows the finish.
          const level = services.interrupts.levelOf(asks ? "question" : "finished", await services.interrupts.project(paseo, agent), current);
          if (!services.interrupts.pushes(level, current, { focused: services.calm.focused(), busy: services.calm.busy() })) return;
          const note = doneNote(agent.title, agent.cwd, recap);
          // Paseo drops a repeated key for 60 s; one key per turn keeps quick follow-ups.
          const key = `done:${agent.id}:${turnId ?? recap?.at ?? Date.now()}`.slice(0, 128);
          const full = { ...note, key, open: { type: "agent" as const, agentId: agent.id } };
          // A burst of finishes goes out as one push; a question doesn't wait.
          if (current.calmPush && !asks) services.calm.add(full);
          else await ctx.notify(full);
        })
        .catch((error) => {
          clearTurnEnding(agent.id);
          console.error("Faro: recap:", error);
        });
    } else if (outcome.kind === "failed") {
      void ctx
        .valuesOrNull()
        .then((current) => services.guards.after(paseo, agent, outcome, null, current))
        .catch((error) => console.error("Faro: guard:", error));
    }
    if (outcome.kind !== "completed" && !agent.background) {
      void onQueueTurn(paseo, agent, outcome.kind, false).catch((error) => console.error("Faro: queue:", error));
      services.visual.forget(agent.id);
    }
    // A subagent's work ends with its turn: its claims go back.
    if (typeof agent.metadata?.[DELEGATED_BY] === "string" && agent.cwd) services.claims.release(agent.id, agent.cwd);
    if (!agent.background) {
      const turns = services.spend.turnEnded(agent);
      void ctx
        .valuesOrNull()
        .then(async (current) => {
          const budget = current?.turnBudget ?? 0;
          if (!services.spend.overBudget(agent.id, turns, budget) || agent.metadata?.[AUTORUN_META]) return;
          await ctx.pushTo(`${agent.title ?? "An agent"} passed ${budget} turns`, "Worth a look: a restart fresh or a narrower brief usually costs less than more turns.", `budget:${agent.id}`, agent.id);
        })
        .catch((error) => console.error("Faro: budget:", error));
    }
    void ctx
      .valuesOrNull()
      .then((current) => services.councils.onTurn(paseo, agent, turnId, outcome, current))
      .catch((error) => console.error("Faro: council:", error));
    // Cheap when nothing is pending: it only looks at an in-memory map and the agent's metadata.
    void services.restarts.onTurn(paseo, agent, outcome.kind === "completed").catch((error) => console.error("Faro: restart:", error));
    if (outcome.kind === "failed" && !agent.background && isLimitError(outcome.error.message)) {
      ctx.fire({ event: "onLimit", cwd: agent.cwd ?? "", title: `${agent.title ?? "An agent"} hit a quota limit`, detail: outcome.error.message.slice(0, 300), agentId: agent.id, ok: false });
      void ctx
        .valuesOrNull()
        .then((current) => {
          const hive = agent.metadata?.[HIVE_META] as { role?: string; rung?: string } | undefined;
          // A configured hand-off may take a swarm step across vendors at the same rung; otherwise a
          // hive worker stays pinned and its own ladder decides.
          const hivePinned = !!hive && !(current?.autoHandoff && current.autoHandoff !== "off");
          return services.limits.onLimit(paseo, agent, outcome.error.message, current, typeof agent.metadata?.[SWARM_META.id] === "string" || hivePinned);
        })
        .catch((error) => console.error("Faro: limit:", error));
    } else if (outcome.kind === "failed" && !quietFinish(agent)) {
      // Threads, seats and candidates fail into their parent or card; a top-level failure needs you.
      void ctx
        .valuesOrNull()
        .then(async (current) => {
          // 1.12 E: a vendor outage that Faro retries or hands on quietly is no failure that needs you yet.
          if (await wires.turns.outage(paseo, agent, outcome.error.message, current).catch(() => false)) return;
          // What it failed on, for the inbox card (secrets masked).
          await paseo.agents
            .ref(agent.id)
            .setMetadata({ [FAILED_META]: { message: redactSecrets(outcome.error.message).slice(0, 600), at: new Date().toISOString() } })
            .catch(() => undefined);
          if (!(await services.interrupts.needsYou(paseo, "failure", agent, current, { focused: services.calm.focused(), busy: services.calm.busy() }))) return;
          const note = failNote(agent.title, agent.cwd, outcome.error.message);
          await ctx.notify({ ...note, key: `failed:${agent.id}:${turnId ?? Date.now()}`.slice(0, 128), open: { type: "agent", agentId: agent.id } });
        })
        .catch((error) => console.error("Faro: failure notice:", error));
    }
    if (outcome.kind !== "canceled") arena.settleArena(agent, outcome.kind === "failed", paseo).catch((error) => console.error("Arena:", error));
    if (agent.title) runtime.titles.set(agent.id, agent.title);
    const parent = runtime.parentOf.get(agent.id) ?? agent.parentAgentId ?? null;
    // 1.25: an isolated orchestrator's workers make no "threads done" push: their parent is the
    // orchestrator, and you hear about the job once, when it ends.
    if (!parent || agent.background || isSilentOrchestrator(parent)) return;
    const siblings = runtime.threads.get(parent);
    if (!siblings) return;
    siblings.set(agent.id, outcome.kind === "failed" ? "failed" : "done");
    const states = [...siblings.values()];
    if (states.some((s) => s === "running")) return;
    const current = await ctx.valuesOrNull();
    if (!current?.notifySwarmDone || ctx.quietNow(current) || (current.calmPush && services.calm.focused())) return;
    const failed = states.filter((s) => s === "failed").length;
    const total = states.length;
    try {
      await ctx.notify({
        title: failed ? `Threads done, ${failed} failed` : `All ${total} threads done`,
        body: [...siblings.keys()]
          .map((id) => `${siblings.get(id) === "failed" ? "✕" : "✓"} ${runtime.titles.get(id) ?? id.slice(0, 8)}`)
          .join("\n"),
        key: `swarm:${parent}:${total}`,
        open: { type: "agent", agentId: parent },
      });
    } catch (error) {
      console.error("Faro: threads notice:", error);
    }
  });
}
