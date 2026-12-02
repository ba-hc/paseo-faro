/**
 * The daemon's side of the Rule of Two (shared/taint.ts classifies): which of the three legs each
 * agent has, from the tool calls it made. Kept in memory and on the agent's own metadata
 * (`faro.taint`, small and plain), so a daemon restart forgets nothing. A leg doesn't fade with time
 * (an injected instruction doesn't expire); it goes when you press Reset, or when the agent is archived.
 *
 * Two moments read the legs. A permission request that could be a leg asks `gate` whether it would
 * complete the three, and Faro then answers it for nobody. And at the end of a turn `turn` reads what
 * the turn did; where no request ever reached Faro (full access) and the turn completed the three,
 * it tells you once.
 */
import { homedir } from "node:os";
import type { PaseoApi } from "./paseo";
import { turnEntries, type TurnEntry } from "./turns";
import { TAINT_KIND, TAINT_META, addLegs, fullOf, heldLines, legsOf, legsOfEntries, readTaint, taintMark, third, LEGS, type Ctx, type Hit, type TaintState, type Verdict } from "../shared/taint";

type Agent = { id: string; cwd?: string | null; title?: string | null; background?: boolean; metadata?: Readonly<Record<string, unknown>> | null };
type Request = { id?: string; kind?: string | null; name?: unknown; detail?: unknown; input?: unknown };
type Values = { ruleOfTwo?: "guard" | "off" } | null;

const ASKED_MS = 30 * 60_000;

export class Taint {
  private states = new Map<string, TaintState>();
  private loading = new Map<string, Promise<TaintState>>();
  /** Agents with a third-leg request put in front of you, and when: the end of that turn doesn't tell you again. */
  private flagged = new Map<string, number>();
  /** One write at a time per agent, each reading the latest state, so the last to land is right. */
  private chains = new Map<string, Promise<void>>();
  private readonly now: () => number;
  private readonly home: string;
  /** Told once when a turn that ran without asking completed all three (the entry sends the notice). */
  onComplete: ((paseo: PaseoApi, agent: Agent, state: TaintState) => Promise<void>) | null = null;

  constructor(opts: { now?: () => number; home?: string } = {}) {
    this.now = opts.now ?? Date.now;
    this.home = opts.home ?? homedir();
  }

  private ctx(cwd: string | null | undefined): Ctx {
    return { cwd: cwd ?? null, home: this.home };
  }

  private at(): string {
    return new Date(this.now()).toISOString();
  }

  /** What the agent has: memory first, else its mark (the hook's snapshot, or one read of the agent). */
  private stateOf(paseo: PaseoApi, agentId: string, metadata?: Readonly<Record<string, unknown>> | null): Promise<TaintState> {
    const known = this.states.get(agentId);
    if (known) return Promise.resolve(known);
    let pending = this.loading.get(agentId);
    if (!pending) {
      pending = (async () => {
        let meta = metadata;
        if (!meta) {
          try {
            meta = (await paseo.agents.ref(agentId).refresh())?.agent.metadata as Record<string, unknown> | undefined;
          } catch {
            meta = undefined;
          }
        }
        if (!this.states.has(agentId)) this.states.set(agentId, readTaint(meta) ?? { legs: {} });
        return this.states.get(agentId)!;
      })();
      this.loading.set(agentId, pending);
      const clear = () => void this.loading.delete(agentId);
      pending.then(clear, clear);
    }
    return pending;
  }

  /** The mark on the agent, as it is now. */
  private write(paseo: PaseoApi, agentId: string): Promise<void> {
    const prev = this.chains.get(agentId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => paseo.agents.ref(agentId).setMetadata({ [TAINT_META]: taintMark(this.states.get(agentId) ?? { legs: {} }) as never }))
      .then(() => undefined);
    this.chains.set(agentId, next);
    const clear = () => {
      if (this.chains.get(agentId) === next) this.chains.delete(agentId);
    };
    next.then(clear, clear);
    return next;
  }

  private add(paseo: PaseoApi, agentId: string, state: TaintState, hits: readonly Hit[]): boolean {
    const { legs, changed } = addLegs(state.legs, hits, this.at());
    if (!changed) return false;
    state.legs = legs;
    void this.write(paseo, agentId).catch((error) => console.error("Faro: taint mark:", error));
    return true;
  }

  /**
   * Would this request complete the three? Null for a request that adds no leg (most of them: no
   * read of the timeline, no write). `fresh` also reads the turn so far, once, when the legs
   * already known don't make three with this request: the turn's own calls aren't in memory yet.
   */
  async gate(paseo: PaseoApi, agent: Agent, request: Request, values: Values, fresh = true): Promise<Verdict | null> {
    if (values?.ruleOfTwo === "off") return null;
    if (request.kind && request.kind !== "tool" && request.kind !== "other") return null;
    const ctx = this.ctx(agent.cwd);
    const adds = legsOf(request, ctx);
    if (!adds.length) return null;
    const state = await this.stateOf(paseo, agent.id, agent.metadata);
    if (fresh && !LEGS.every((l) => state.legs[l] || adds.some((a) => a.leg === l))) {
      const entries = await turnEntries(paseo, agent.id, null).catch(() => null);
      if (entries) this.add(paseo, agent.id, state, legsOfEntries(entries, ctx));
    }
    const verdict = third(state.legs, adds);
    if (verdict && fresh) this.flagged.set(agent.id, this.now());
    return verdict;
  }

  /**
   * After a completed turn: the legs its calls added, and, when that made three and no request of
   * this agent was put in front of you (it ran without asking), the one notice and card.
   */
  async turn(paseo: PaseoApi, agent: Agent, entries: readonly TurnEntry[], values: Values): Promise<void> {
    if (values?.ruleOfTwo === "off" || agent.background) return;
    const state = await this.stateOf(paseo, agent.id, agent.metadata);
    this.add(paseo, agent.id, state, legsOfEntries(entries, this.ctx(agent.cwd)));
    // A request put in front of you in the last half hour is the turn's own; a turn that never ended leaves no claim on the next.
    const asked = this.now() - (this.flagged.get(agent.id) ?? -Infinity) < ASKED_MS;
    this.flagged.delete(agent.id);
    if (!fullOf(state.legs) || state.warned) return;
    // Told once per completion: the mark says so, in order after the legs it follows.
    state.warned = this.at();
    await this.write(paseo, agent.id);
    if (!asked) await this.onComplete?.(paseo, agent, state);
  }

  /** The card a turn that completed the three leaves in the chat, after what happened. */
  async card(paseo: PaseoApi, agentId: string, state: TaintState): Promise<void> {
    if (!state.warned) return;
    await paseo.agents.ref(agentId).timeline.append({ type: "plugin", id: `taint-${state.warned}`, kind: TAINT_KIND, version: 1, data: { at: state.warned, legs: heldLines(state.legs) } });
  }

  /** You looked: start the agent's tracking over. */
  async reset(paseo: PaseoApi, agentId: string): Promise<void> {
    this.states.set(agentId, { legs: {} });
    this.flagged.delete(agentId);
    await this.write(paseo, agentId);
  }

  /** What Faro has on the agent, for a card and for tests. */
  async stateFor(paseo: PaseoApi, agentId: string): Promise<TaintState> {
    return this.stateOf(paseo, agentId);
  }

  /** An archived agent starts clean if it ever comes back. */
  forget(paseo: PaseoApi | null, agentId: string): void {
    const had = this.states.get(agentId);
    this.states.delete(agentId);
    this.loading.delete(agentId);
    this.flagged.delete(agentId);
    if (paseo && had && taintMark(had)) void paseo.agents.ref(agentId).setMetadata({ [TAINT_META]: null }).catch(() => undefined);
  }
}
