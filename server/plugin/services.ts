/** The long-lived services Faro wires to the daemon: attention, limits, councils, watches and tools. */

import { join } from "node:path";
import type { FaroValues } from "../../shared/contracts";
import { laneLabel, pickConfig } from "../../shared/router";
import { completedBody, LEAKED_TITLE } from "../../shared/taint";
import { Arenas } from "../arena";
import { AutoRun } from "../autorun";
import { Bootstrap } from "../bootstrap";
import { Claims, claimTools } from "../claims";
import { Councils } from "../council";
import { Digests } from "../digest";
import { criticFindings, routeMeta, routeNow, routingTools } from "../fleet";
import { Calm } from "../guard";
import { Guards } from "../guards";
import { insights } from "../insights";
import { Interrupts } from "../interrupt";
import { Limits } from "../limits";
import { PaceWatch } from "../pace";
import { PrWatch } from "../pr";
import { Restarts } from "../restart";
import { Schedules } from "../schedules";
import { Spend } from "../spend";
import { faroState } from "../state";
import { Taint } from "../taint";
import { enableTrust } from "../trust";
import { Visual } from "../visual";
import { Waits } from "../waiting";
import { WorktreePool } from "../worktree-pool";
import type { FaroContext } from "./context";

export function createServices(ctx: FaroContext) {
  // Faro Insights: local counters only, never sent anywhere.
  void insights.enable(join(ctx.faroHome, "faro-insights.json"));
  // Which repos' .faro/check and .faro/config.json you trusted, by content hash. Kept out of the repo.
  void enableTrust(join(ctx.faroHome, "faro-trust.json"));
  void faroState.enable(join(ctx.faroHome, "faro-state.json"));

  // ── Interrupt less: levels, what a request runs, Always rules, the thread's own files, snoozes ──
  const presenceNow = () => ({ focused: calm.focused(), busy: calm.busy() });
  const interrupts: Interrupts = new Interrupts(async ({ paseo, agentId, title, type, workspaceId }) => {
    // A snooze ran out: the item is back in the inbox, and you hear about it at its own level (a
    // kind of notice you made passive stays off your phone).
    if (!(await interrupts.needsYou(paseo, type, { workspaceId }, await ctx.valuesOrNull(), presenceNow()))) return;
    await ctx.notify({ title: `${title ?? "An agent"} is back`, body: "Back from snooze. It still waits on you.", key: `wake:${agentId}:${Date.now()}`.slice(0, 128), open: { type: "agent", agentId } });
  });

  // ── Waits: open permission requests mirrored into agent metadata, where clients can see them ──
  const waits = new Waits((paseo, agentId, request, context) => interrupts.enrich(paseo, agentId, request, context));

  // Checkpoints, loops, stuck threads and overlapping edits; and finishes that wait for a quiet moment.
  const guards = new Guards(async (paseo, { kind, cwd, avoidVendors }) => {
    const pick = (await routeNow(paseo, await ctx.valuesOrNull(), { kind: kind as never, escalate: true, avoidVendors }, cwd)).picks[0];
    return pick && pick.score > -5 ? { config: pickConfig(pick) as Record<string, unknown>, metadata: routeMeta(pick, kind as never), label: laneLabel(pick) } : null;
  });
  guards.valuesOf = ctx.valuesOrNull;
  const calm = new Calm((note) => ctx.notify(note));

  // ── Quota limits: Faro owns the fallback, since neither Codex nor Claude Code switches on a 429 ──
  // A limit push follows its level in the project, Quiet and Send to phone, like a failure. It
  // isn't held at night: the hand-off it offers can't wait for the morning.
  const limits = new Limits(async ({ paseo, workspaceId, title, body, key, agentId }) => {
    if (!(await interrupts.needsYou(paseo, "limit", { workspaceId }, await ctx.valuesOrNull(), presenceNow()))) return;
    await ctx.notify({ title, body, key, open: { type: "agent", agentId } });
  });

  // ── Council: several vendors debate a decision; the daemon runs the rounds from turn hooks ──
  const councils = new Councils(async ({ title, body, key, agentId, canWait }) => {
    if (canWait && ctx.quietNow(await ctx.valuesOrNull())) return;
    await ctx.notify({ title, body, key, open: { type: "agent", agentId } });
  });

  // ── Digest: a roll-up push every few hours, only when something changed ──
  const digests = new Digests(
    async (note) => {
      await ctx.notify(note);
    },
    Date.now,
    faroState,
  );
  void faroState.loaded.then(() => digests.restore());
  const pace = new PaceWatch();

  // ── Restart fresh: progress file, then a new agent from it ──
  const restarts = new Restarts(async ({ title, body, key, agentId }) => {
    await ctx.notify({ title, body, key, open: { type: "agent", agentId } });
  });

  // ── 1.7.0: worktree bootstrap, PR loop, Auto-Run, claims, handback, intake, queue, schedules ──
  const bootstrap = new Bootstrap((rec) => {
    if (rec.setup?.state === "failed") void ctx.pushTo("Worktree setup failed", `${rec.setup.command} in ${rec.path.split(/[\\/]/).pop()}`, `setup:${rec.path}`, null);
  });

  const prWatch = new PrWatch(async ({ title, body, key, agentId }) => {
    if ((await ctx.valuesOrNull())?.notifyNeedsYou === false) return;
    await ctx.pushTo(title, body, key, agentId);
  });

  const autorun = new AutoRun(async ({ title, body, key, agentId }) => {
    await ctx.pushTo(title, body, key, agentId);
  });
  void faroState.loaded.then(() => autorun.recover());

  const claims = new Claims();
  const claimToolset = claimTools(claims);
  const schedules = new Schedules();
  const visual = new Visual();
  const spend = new Spend();
  const arenas = new Arenas();
  // 1.25: one pool of pre-warmed worktrees for the daemon; its standby folders are removed on unload.
  const worktreePool = new WorktreePool();

  const tools = routingTools(ctx.valuesOrNull, async (paseo, input) => councils.start(paseo, await ctx.valuesOrNull(), input));

  // ── 1.13 T rule of two ──
  // What each agent did: read a stranger's words, touched a secret, sent data out. The request that would make
  // all three is answered for nobody, comes critical, and is allowed only with a hold. "Rule of Two: Off" runs none of it.
  const taint = new Taint();
  interrupts.leak = async (paseo, agentId, request, cwd, fresh) => taint.gate(paseo, { id: agentId, cwd }, request, await ctx.valuesOrNull(), fresh);
  // No request ever reached Faro (full access): a turn that completed the three tells you once.
  taint.onComplete = async (paseo, agent, state) => {
    const current = await ctx.valuesOrNull();
    if (current?.chatCards !== false) await taint.card(paseo, agent.id, state).catch((error) => console.error("Faro: rule of two card:", error));
    if (!(await interrupts.needsYou(paseo, "destructive", agent, current, presenceNow()))) return;
    await ctx.notify({ title: LEAKED_TITLE.replace("{name}", agent.title ?? "An agent"), body: completedBody(state.legs), key: `leaked:${agent.id}:${state.warned}`.slice(0, 128), open: { type: "agent", agentId: agent.id } });
  };

  return {
    interrupts,
    waits,
    guards,
    calm,
    limits,
    councils,
    digests,
    pace,
    restarts,
    bootstrap,
    prWatch,
    autorun,
    claims,
    claimToolset,
    schedules,
    visual,
    spend,
    arenas,
    tools,
    taint,
    worktreePool,
    criticFindings,
  };
}

export type FaroServices = ReturnType<typeof createServices>;
