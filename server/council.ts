import type { PaseoApi } from "./paseo";
import {
  COUNCIL_KIND,
  COUNCIL_META,
  LABEL_ROLE,
  ROLE_COUNCIL,
  ROLE_COUNCIL_CHAIR,
  type FaroValues,
} from "../shared/contracts";
import { COUNCIL_LENSES, COUNCIL_OPENERS, readCouncil, stanceOf, unanimous, voteOf, type CouncilMember, type CouncilState } from "../shared/council";
import { laneLabel, pickConfig, type Pick } from "../shared/router";
import { routeMeta, routeNow } from "./fleet";

/**
 * Council: several models from different vendors debate one decision.
 *
 * Round one, every member answers alone, each through a different lens. Round two, each one reads
 * the others' positions, unsigned, and keeps or changes its own with a reason. Then the chair
 * writes the decision with the dissent left visible. Members only read; nobody changes code.
 * The daemon drives the rounds from turn hooks, so it holds no process and no timer.
 */

const NL = "\n";

function round1(question: string, lens: string, size: number): string {
  return [
    `${COUNCIL_OPENERS.brief} ${size} advising on a decision. You work alone, then see the others' positions unsigned.`,
    `Your lens: ${lens} It says what to look at first, not what to conclude.`,
    "",
    "## Decision",
    question,
    "",
    "Read code and run read-only commands for evidence. Change nothing. Doing nothing is an option too.",
    "Answer in under 250 words with these labels, in English:",
    "Vote: the option letter if the question lists A), B)…; else \"other: …\" in a few words.",
    "Stance: one line.",
    "Confidence: 0–100%.",
    "Arguments: 2–4, each with evidence (file:line, command output, a fact) or tagged (guess).",
    "Pre-mortem: if this failed in 3 months, the likeliest cause.",
    "Would change my mind: what evidence.",
    "Experiment: the under-15-minute test that would settle it, or \"none\".",
  ].join(NL);
}

function round2(others: string): string {
  return [
    COUNCIL_OPENERS.rebuttal,
    "",
    others,
    "",
    "Name each one's worst flaw and whether its evidence holds. A majority is not an argument.",
    "Then revisit yours. Change only for specific evidence or an argument, and cite it.",
    "Answer in under 200 words with the same labels, plus:",
    "Flaws: one line per position.",
    "Change: \"none\", or what changed and the evidence that moved you.",
  ].join(NL);
}

function synthesis(question: string, tally: string, positions: string, size: number, rounds: number, agreed: boolean): string {
  return [
    `${COUNCIL_OPENERS.synthesis} ${size} members from different vendors. You didn't take part.`,
    agreed
      ? "All agreed in round one with high confidence, so there was no rebuttal."
      : rounds === 2
        ? "Two rounds: first alone, then rebutting the others unsigned."
        : "One round only.",
    "",
    "## Faro's tally",
    tally,
    "",
    "## Final positions",
    positions,
    "",
    "## Decision asked",
    question,
    "",
    "Weigh evidence, not votes: one command output beats three guesses. Discount mind changes that cite no new evidence. Tag your own additions (chair).",
    "Answer in under 300 words with these labels, in English:",
    "Decision: one line, and whether it's reversible.",
    "Confidence: high, medium or low, and why.",
    "Why: 2–3 surviving arguments with their evidence.",
    "Dissent: the strongest minority view in its own terms and who holds it. If unanimous, the blind spot they share.",
    "Would change it: the signal or experiment.",
    "If a real tie remains, end with the question and «A) …», «B) …» lines, mark yours (recommended) and name the tie-breaking experiment.",
    "End with «Next: …». Don't make changes.",
  ].join(NL);
}

function seatName(m: CouncilMember, i: number): string {
  return `Member ${i + 1} · ${m.lens.split(":")[0]}`;
}

/** Faro's own count, so the chair's bias does not filter it: vote and confidence, round by round. */
function tallyOf(members: CouncilMember[]): string {
  const side = (r: CouncilMember["rounds"][number] | undefined) =>
    !r ? "—" : r.failed ? "no answer" : `${r.vote ?? r.stance?.slice(0, 50) ?? "no vote"}${r.confidence != null ? ` (${r.confidence}%)` : ""}`;
  return members
    .map((m, i) => {
      const [a, b] = m.rounds;
      const moved = b && !b.failed && a && !a.failed ? ((a.vote ?? a.stance) !== (b.vote ?? b.stance) ? ", changed" : ", held") : "";
      return `- ${seatName(m, i)}: ${side(a)}${b ? ` → ${side(b)}${moved}` : ""}`;
    })
    .join(NL);
}

function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  return () => {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    return h / 4294967296;
  };
}

/**
 * Positions as one member reads them: no model, no lens, in an order shuffled for that reader, so
 * identity and position cannot sway it. The chair reads them by seat, so it can name who dissents.
 */
function unsigned(members: CouncilMember[], answers: Map<string, string>, reader?: string): string {
  const texts = members.filter((m) => m.id !== reader && answers.has(m.id)).map((m) => ({ m, text: answers.get(m.id)!.slice(0, 6000) }));
  if (!reader) return texts.map((x) => `### ${seatName(x.m, members.indexOf(x.m))}${NL}${x.text}`).join(NL + NL);
  const rand = seeded(reader);
  for (let i = texts.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [texts[i], texts[j]] = [texts[j]!, texts[i]!];
  }
  return texts.map((x, i) => `### Position ${i + 1}${NL}${x.text}`).join(NL + NL);
}

async function latestAnswer(paseo: PaseoApi, agentId: string, turnId?: string | null): Promise<string | null> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const entries = page.entries as Array<{ item: { type: string; text?: string }; turnId?: string | null }>;
  const mine = turnId ? entries.filter((e) => e.turnId === undefined || e.turnId === turnId) : entries;
  return [...mine].reverse().find((e) => e.item.type === "assistant_message")?.item.text?.trim() || null;
}

type HookAgent = { id: string; metadata: Record<string, unknown> };
type Outcome = { kind: "completed" | "failed" | "canceled" };
/** `canWait`: news, not a request; it may be held for the morning digest. */
type Notify = (n: { title: string; body: string; key: string; agentId: string; canWait?: boolean }) => Promise<void>;

export class Councils {
  private states = new Map<string, CouncilState>();
  private queues = new Map<string, Promise<void>>();

  private notify: Notify;
  private routeFn: typeof routeNow;

  constructor(notify: Notify, routeFn: typeof routeNow = routeNow) {
    this.notify = notify;
    this.routeFn = routeFn;
  }

  /** Resolves once every queued step has run (tests and shutdown). */
  async settled(): Promise<void> {
    await Promise.all([...this.queues.values()]);
  }

  /** Convenes a council in a workspace: the chair first (it hosts the card), then the members. */
  async start(
    paseo: PaseoApi,
    values: FaroValues | null,
    input: { question: string; workspaceId: string; size: number; parentAgentId?: string | null },
  ): Promise<{ chairId: string; members: string[] }> {
    const size = Math.max(2, Math.min(4, input.size));
    const routed = await this.routeFn(paseo, values, { kind: "plan", count: size });
    const usable = routed.picks.filter((p) => p.score > -5);
    if (usable.length < 2) throw new Error(routed.blocked[0] ?? "A council needs at least two available models.");
    // A weak member drags a strong one down: keep to the best tier when it has two vendors,
    // otherwise the best model takes the extra seats and the runner-up keeps one.
    const top = usable.filter((p) => p.lane.tier === usable[0]!.lane.tier);
    const pool = top.length >= 2 ? top : usable.slice(0, 2);
    // Fewer vendors than seats: the lenses still differ, the models repeat.
    const seats: Pick[] = Array.from({ length: size }, (_, i) => pool[i % pool.length]!);
    const chairPick = (await this.routeFn(paseo, values, { kind: "plan" })).picks[0] ?? usable[0]!;

    const id = `co-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const firstLine = input.question.trim().split(NL)[0]!.slice(0, 60);
    const ws = paseo.workspaces.ref(input.workspaceId);
    const state: CouncilState = {
      id,
      chairId: "",
      question: input.question.trim(),
      stage: "positions",
      members: [],
      chair: laneLabel(chairPick),
      startedAt: new Date().toISOString(),
    };
    const chair = await ws.agents.create({
      config: pickConfig(chairPick),
      title: `Council · ${firstLine}`.slice(0, 70),
      labels: { [LABEL_ROLE]: ROLE_COUNCIL_CHAIR },
      metadata: { ...routeMeta(chairPick, "plan"), "faro.role": ROLE_COUNCIL_CHAIR, [COUNCIL_META.state]: state },
      ...(input.parentAgentId ? { parent: input.parentAgentId } : {}),
    });
    state.chairId = chair.id;
    // Known in memory before any member can finish, so a very fast first answer is never lost.
    this.states.set(id, state);

    for (const [i, pick] of seats.entries()) {
      const lens = COUNCIL_LENSES[i % COUNCIL_LENSES.length]!;
      const member = await ws.agents.create({
        config: pickConfig(pick),
        title: `Council · ${lens.split(":")[0]}`.slice(0, 70),
        prompt: round1(state.question, lens, size),
        parent: chair.id,
        labels: { [LABEL_ROLE]: ROLE_COUNCIL },
        metadata: { ...routeMeta(pick, "plan"), "faro.role": ROLE_COUNCIL, [COUNCIL_META.id]: id, [COUNCIL_META.chair]: chair.id },
      });
      state.members.push({ id: member.id, lens, lane: laneLabel(pick), vendor: pick.lane.vendor, rounds: [] });
    }
    await this.save(paseo, state);
    await paseo.agents.ref(chair.id).timeline.append({ type: "plugin", id: `council-${id}`, kind: COUNCIL_KIND, version: 1, data: { id } });
    return { chairId: chair.id, members: state.members.map((m) => m.id) };
  }

  /** Every turn hook lands here; one council at a time, in order, so two members never race. */
  onTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, outcome: Outcome, values: FaroValues | null): void {
    const memberOf = typeof agent.metadata[COUNCIL_META.chair] === "string" ? (agent.metadata[COUNCIL_META.chair] as string) : null;
    const asChair = readCouncil(agent.metadata);
    const chairId = memberOf ?? (asChair ? agent.id : null);
    if (!chairId) return;
    const prev = this.queues.get(chairId) ?? Promise.resolve();
    const next = prev
      .then(() => this.step(paseo, chairId, agent.id, turnId, outcome, values))
      .catch((error) => console.error("Faro: council:", error));
    this.queues.set(chairId, next);
  }

  private async load(paseo: PaseoApi, chairId: string): Promise<CouncilState | null> {
    for (const s of this.states.values()) if (s.chairId === chairId) return s;
    const result = await paseo.agents.ref(chairId).refresh();
    const state = readCouncil((result?.agent.metadata ?? {}) as Record<string, unknown>);
    if (state) this.states.set(state.id, state);
    return state;
  }

  private async save(paseo: PaseoApi, state: CouncilState): Promise<void> {
    state.updatedAt = new Date().toISOString();
    this.states.set(state.id, state);
    if (state.chairId) await paseo.agents.ref(state.chairId).setMetadata({ [COUNCIL_META.state]: JSON.parse(JSON.stringify(state)) });
  }

  private async step(paseo: PaseoApi, chairId: string, agentId: string, turnId: string | null, outcome: Outcome, values: FaroValues | null) {
    const state = await this.load(paseo, chairId);
    if (!state) return;

    if (agentId === chairId) {
      // The user may stop the chair to steer it; its next finished turn closes the council.
      if (state.stage !== "synthesis" || outcome.kind === "canceled") return;
      state.stage = outcome.kind === "failed" ? "failed" : "done";
      await this.save(paseo, state);
      if (values?.notifySwarmDone !== false) {
        const answer = outcome.kind === "completed" ? await latestAnswer(paseo, chairId, turnId) : null;
        const decision = answer ? stanceOf(answer, "Decision|Decisión").stance : null;
        await this.notify({
          title: state.stage === "done" ? "The council decided" : "The council couldn't decide",
          body: decision ?? state.question.slice(0, 140),
          key: `council:${state.id}`,
          agentId: chairId,
          canWait: state.stage === "done",
        }).catch(() => undefined);
      }
      return;
    }

    const member = state.members.find((m) => m.id === agentId);
    const round = state.stage === "positions" ? 0 : state.stage === "rebuttals" ? 1 : -1;
    if (!member || round < 0 || member.rounds[round]) return;
    // A late or repeated hook for a turn already counted belongs to an earlier round.
    if (turnId && member.rounds.some((r) => r?.turn === turnId)) return;
    // A stopped member counts as silent this round, so the council does not wait on it forever.
    const answer = outcome.kind === "completed" ? await latestAnswer(paseo, agentId, turnId) : null;
    member.rounds[round] = answer
      ? { ...stanceOf(answer, "Stance|Postura"), vote: voteOf(answer), failed: false, turn: turnId }
      : { stance: null, confidence: null, vote: null, failed: true, turn: turnId };
    await this.save(paseo, state);
    if (state.members.some((m) => !m.rounds[round])) return;

    await this.advance(paseo, state, round);
  }

  /** Everyone has spoken in `round`: read the answers back and open the next round or the synthesis. */
  private async advance(paseo: PaseoApi, state: CouncilState, round: number): Promise<void> {
    const answers = new Map<string, string>();
    for (const m of state.members) {
      if (m.rounds[round]?.failed) continue;
      const text = await latestAnswer(paseo, m.id).catch(() => null);
      if (text) answers.set(m.id, text);
    }
    // Everyone on the same option with high confidence: a rebuttal would only add agreement.
    if (round === 0 && unanimous(state.members)) state.unanimous = true;
    if (round === 0 && answers.size >= 2 && !state.unanimous) {
      state.stage = "rebuttals";
      for (const m of state.members) {
        if (!answers.has(m.id)) m.rounds[1] = { stance: null, confidence: null, failed: true };
      }
      await this.save(paseo, state);
      for (const m of state.members) {
        if (m.rounds[1]) continue;
        try {
          await paseo.agents.ref(m.id).send(round2(unsigned(state.members, answers, m.id)));
        } catch (error) {
          console.error(`Faro: council rebuttal ${m.id.slice(0, 8)}:`, error);
          m.rounds[1] = { stance: null, confidence: null, failed: true };
        }
      }
      await this.save(paseo, state);
      // Every rebuttal failed to send: decide on the first round.
      if (state.members.every((m) => m.rounds[1])) await this.advance(paseo, state, 1);
      return;
    }
    // Rebuttals that failed fall back to that member's first-round answer, which is still on file.
    if (round === 1) {
      for (const m of state.members) {
        if (!answers.has(m.id) && m.rounds[0] && !m.rounds[0].failed) {
          const first = await latestAnswer(paseo, m.id).catch(() => null);
          if (first) answers.set(m.id, first);
        }
      }
    }
    if (answers.size === 0) {
      state.stage = "failed";
      await this.save(paseo, state);
      return;
    }
    state.stage = "synthesis";
    await this.save(paseo, state);
    try {
      await paseo.agents
        .ref(state.chairId)
        .send(synthesis(state.question, tallyOf(state.members), unsigned(state.members, answers), state.members.length, round + 1, !!state.unanimous));
    } catch (error) {
      console.error("Faro: council synthesis:", error);
      state.stage = "failed";
      await this.save(paseo, state);
    }
  }

  forget(agentId: string): void {
    for (const [id, s] of this.states) if (s.chairId === agentId) this.states.delete(id);
  }
}
