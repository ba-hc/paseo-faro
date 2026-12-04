/** Arenas: when every model in a best-of-N run finishes, a judge compares them. */

import { ARENA_KIND, JUDGE_META, arenaJudge, SWARM_META, type ArenaWhy } from "../../shared/contracts";
import { arenaPrePass, judgeUnsure, readArena, startJudge, type Arena, type ArenaPick } from "../arena";
import type { PaseoApi } from "../paseo";
import { latestExchange } from "../timeline";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export type FaroArena = ReturnType<typeof createArena>;

export function createArena(ctx: FaroContext, services: FaroServices) {
  const arenas = services.arenas;
  /** The push line when the check picked a candidate (1.20). */
  const ARENA_PICKED: Record<ArenaWhy, string> = {
    "only-pass": "Only one passes the check: Faro picked it, no judge needed.",
    closest: "None passes the check: Faro picked the closest.",
    same: "The ones that pass made the same change: Faro picked one.",
  };

  async function settleArena(agent: Parameters<Arenas["track"]>[0], failed: boolean, paseo: PaseoApi) {
    if (typeof agent.metadata?.[SWARM_META.id] !== "string") return;
    const arena = await arenas.settle(paseo, agent, failed);
    if (arena) await arenaDone(arena, paseo);
  }

  async function arenaDone(arena: Arena, paseo: PaseoApi) {
    const current = await ctx.valuesOrNull();
    const all = [...arena.candidates.values()];
    const total = all.filter((c) => c.state !== "archived").length;
    const errors = all.filter((c) => c.state === "failed").length;
    // Every candidate archived: the user dropped the arena, nothing to judge or announce.
    if (total === 0) return;
    ctx.fire({ event: "onArenaDone", cwd: arena.root ?? "", title: `Arena "${arena.title}" finished`, detail: `${total - errors} of ${total} finished.`, ok: errors === 0 });
    let judge: { agentId: string } | null = null;
    let pick: ArenaPick | null = null;
    // A judge needs at least two finished attempts to compare.
    if (current?.autoJudge && total - errors >= 2) {
      try {
        // 1.20: what the check already decides needs no judge; the card keeps "Judge anyway".
        const read = await readArena(arena);
        pick = arenaPrePass(read.rows);
        if (pick) {
          arenas.remember(arena);
          await appendArenaCard(paseo, pick.agentId, arena, pick);
        } else {
          judge = await startJudge(paseo, arena, current, { read });
          if (judge) await appendArenaCard(paseo, judge.agentId, arena);
        }
      } catch (error) {
        console.error("Faro: judge:", error);
      }
    }
    if (!current?.notifySwarmDone || ctx.quietNow(current)) return;
    const open = pick?.agentId ?? judge?.agentId ?? null;
    try {
      await ctx.notify({
        title: `Arena "${arena.title}" finished`,
        body: [`${total - errors} of ${total} finished.`, pick ? ARENA_PICKED[pick.why] : judge ? "The judge is comparing them." : "Open it to compare."].join(" "),
        key: `arena:${arena.id}`,
        ...(open ? { open: { type: "agent" as const, agentId: open } } : {}),
      });
    } catch (error) {
      console.error("Faro: arena notice:", error);
    }
  }

  /** The arena card: in the judge's chat, or in the picked candidate's when the check decided. */
  async function appendArenaCard(paseo: PaseoApi, agentId: string, arena: Arena, pick?: ArenaPick): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: `arena-${arena.id}`, kind: ARENA_KIND, version: 1, data: { swarmId: arena.id, title: arena.title, ...(pick ? { pick } : {}) } })
      .catch((error: unknown) => console.error("Faro: arena card:", error));
  }

  /**
   * A mid-tier judge that ended `CONFIDENCE: low` hands the arena to a max-tier one, once (1.20).
   * From `agent.turn.after` for a completed turn of a judge.
   */
  async function judgeTurn(paseo: PaseoApi, agent: { id: string; metadata?: Record<string, unknown> | null }): Promise<void> {
    const swarmId = agent.metadata?.["faro.arena"];
    if (typeof swarmId !== "string" || agent.metadata?.[JUDGE_META.tier] !== "std" || agent.metadata?.[JUDGE_META.handed]) return;
    if (!judgeUnsure((await latestExchange(paseo, agent.id)).answer)) return;
    await paseo.agents.ref(agent.id).setMetadata({ [JUDGE_META.handed]: true });
    const { arena } = await arenas.load(paseo, swarmId);
    if (!arena) return;
    const current = await ctx.valuesOrNull();
    const next = await startJudge(paseo, arena, current, { escalate: true, after: agent.id });
    if (!next) return;
    await appendArenaCard(paseo, next.agentId, arena);
    if (!current?.notifySwarmDone || ctx.quietNow(current)) return;
    await ctx.notify({
      title: `Arena "${arena.title}": a second judge`,
      body: "The first judge wasn't sure. A stronger one is comparing them.",
      key: `arena2:${arena.id}`,
      open: { type: "agent" as const, agentId: next.agentId },
    });
  }

  // "Judge anyway", on a card where the check decided: a judge after all, once.
  function registerArenaRpc(): void {
    ctx.server.handle(arenaJudge, async ({ swarmId }, { paseo }) => {
      const { arena, judges } = await arenas.load(paseo, swarmId);
      if (judges[0]) return { ok: true, agentId: judges[0], message: "A judge is already comparing them." };
      if (!arena) return { ok: false, agentId: null, message: "This arena's candidates are gone." };
      const judge = await startJudge(paseo, arena, await ctx.valuesOrNull());
      if (!judge) return { ok: false, agentId: null, message: "No candidate is left to compare." };
      await appendArenaCard(paseo, judge.agentId, arena);
      return { ok: true, agentId: judge.agentId, message: "The judge is comparing them." };
    });
  }

  return { arenas, settleArena, arenaDone, appendArenaCard, judgeTurn, registerArenaRpc };
}

type Arenas = FaroServices["arenas"];
