/** Feature RPCs: attention, council actions, the digest, learned routing and the rule of two. */

import {
  answerWait,
  COUNCIL_META,
  councilAction,
  guardAction,
  reportPresence,
  sendDigest,
  snoozeAgent,
  startCouncil,
} from "../../shared/contracts";
import { taintReset } from "../../shared/taint-contracts";
import { laneLabel, pickConfig } from "../../shared/router";
import { trackForget, trackTableRpc } from "../../shared/track-contracts";
import { saveAdr } from "../adr";
import { routeMeta, routeNow } from "../fleet";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";
import type { LateWires } from "../hooks/open";
import { track } from "../track";

export function registerFeatureRpc(ctx: FaroContext, services: FaroServices, late: LateWires): void {
  const { server } = ctx;

  server.handle(guardAction, async (input, { paseo }) => services.guards.act(paseo, input));
  server.handle(reportPresence, async ({ client, focused, busy }, { paseo }) => {
    const wasAway = !services.calm.focused();
    services.calm.presence(client, focused, busy ?? false);
    // Back at a window: "when I'm back" snoozes end, and the inbox shows them.
    if (focused && wasAway) services.interrupts.back(paseo);
    return { ok: true };
  });
  // Answers from a Faro card: once, with a rule, denied, or "archive instead".
  server.handle(answerWait, async (input, { paseo }) => services.interrupts.answer(paseo, input));
  server.handle(snoozeAgent, async ({ agentId, wake }, { paseo }) => {
    await services.interrupts.snooze(paseo, agentId, wake);
    return { ok: true };
  });

  server.handle(startCouncil, async (input, { paseo }) => services.councils.start(paseo, await ctx.valuesOrNull(), input));
  server.handle(councilAction, async ({ chairId, action }, { paseo }) => {
    if (action === "force") return { message: await services.councils.force(paseo, chairId), agentId: null, path: null };
    if (action === "retry") {
      const again = await services.councils.retry(paseo, await ctx.valuesOrNull(), chairId);
      return { message: again.message, agentId: again.chairId, path: null };
    }
    const { state, text } = await services.councils.decision(paseo, chairId);
    const handle = paseo.agents.ref(chairId);
    await handle.refresh();
    const chair = handle.current();
    if (!chair) throw new Error("The council's chair is gone.");
    const rel = (path: string) => path.slice(chair.cwd.length + 1).replace(/\\/g, "/");
    // Each follow-up runs once, wherever it is pressed: the card on another device, or after a reload.
    const done = state.followUps ?? {};
    const record = (patch: Partial<typeof done>) =>
      handle.setMetadata({ [COUNCIL_META.state]: { ...state, followUps: { ...done, ...patch } } }).catch((error) => console.error("Faro: council follow-up:", error));
    if (action === "adr") {
      if (done.adr) return { message: `Already saved as ${rel(done.adr)}.`, agentId: null, path: done.adr };
      const path = await saveAdr(chair.cwd, state, text);
      await record({ adr: path });
      // 1.13 M: the decision's record in project memory gets the ADR file it was saved to.
      const wires = late.wires;
      if (wires) void wires.memory.adrSaved({ id: chairId, cwd: chair.cwd }, state.question, text, path);
      return { message: `Saved ${rel(path)}.`, agentId: null, path };
    }
    if (action === "implement" && done.built) return { message: "Already building this decision.", agentId: done.built, path: null };
    const brief = ["A council of models from different vendors decided this. Act on it.", "", "## Question", state.question, "", "## Decision", text].join("\n");
    if (action === "captain") {
      const parent = (chair as { parentAgentId?: string | null }).parentAgentId ?? null;
      if (!parent) throw new Error("Nobody convened this council from a chat. Use Implement instead.");
      if (done.captain) return { message: "Already sent to the captain.", agentId: parent, path: null };
      await paseo.agents.ref(parent).send(brief);
      await record({ captain: true });
      return { message: "Sent to the captain.", agentId: parent, path: null };
    }
    const current = await ctx.valuesOrNull();
    const pick = (await routeNow(paseo, current, { kind: "build" })).picks[0];
    if (!pick) throw new Error("No model is available to build it.");
    const options = {
      config: pickConfig(pick),
      prompt: `${brief}\n\nImplement the decision. Start with a short plan, then build it and prove it works.`,
      title: `Build · ${state.question.split("\n")[0]!.slice(0, 60)}`.slice(0, 70),
      metadata: { ...routeMeta(pick, "build"), "faro.council.from": chairId },
    };
    const created = chair.workspaceId
      ? await paseo.workspaces.ref(chair.workspaceId).agents.create(options)
      : await paseo.agents.create({ ...options, cwd: chair.cwd });
    await record({ built: created.id });
    return { message: `Building on ${laneLabel(pick)}.`, agentId: created.id, path: null };
  });

  server.handle(sendDigest, async ({ force }, { paseo }) => {
    ctx.remember({ paseo });
    return services.digests.tick(paseo, await ctx.valuesOrNull(), force ?? true);
  });

  server.handle(trackTableRpc, async () => ({ rows: track.rows(), outcomes: track.count() }));
  server.handle(trackForget, async () => {
    track.forget();
    return { ok: true };
  });

  server.handle(taintReset, async ({ agentId }, { paseo }) => {
    await services.taint.reset(paseo, agentId);
    // An open request's card drops its banner at once.
    await services.waits.refresh(paseo, agentId).catch(() => undefined);
    return { ok: true };
  });
}
