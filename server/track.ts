/**
 * The daemon's record of what worked for you (shared/track.ts does the arithmetic). One line per
 * finished turn that changed files, from the evidence Faro reads off the turn itself, plus a line
 * when you undo or reject one. Kept in `~/.paseo/faro-track.json`, the newest 4,000 outcomes from
 * the last 180 days, never sent anywhere.
 */
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic";
import { evidenceOf } from "./evidence";
import type { TurnEntry } from "./turns";
import type { PaseoApi } from "./paseo";
import { classify, type TaskKind } from "../shared/router";
import { ROUTE_META } from "../shared/contracts";
import { estimateTurnCostUsd } from "../shared/prices";
import { nudgesOf, readOutcome, scoreboard, signalOfVerdict, trackLane, trackTable, TRACK_KINDS, type LaneStat, type Outcome, type Signal, type SizeBucket } from "../shared/track";

const MAX = 4000;
const KEEP_DAYS = 180;
const SAVE_DELAY_MS = 2000;
const TABLE_TTL_MS = 60_000;

/** 1.24: what a turn cost and how big its task was, recorded alongside its outcome when known. */
export type TurnSignals = { sizeBucket?: SizeBucket; durationMs?: number; costUsd?: number; tokens?: number };

const okNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * Only the finite, non-negative signals: a missing or broken one is left out of the record. 1.25:
 * with no cost given, a priced OpenCode lane's cost is estimated from its tokens (shared/prices.ts).
 */
function signalsOf(extra: TurnSignals | null | undefined, lane?: { provider: string; model: string | null } | null): TurnSignals {
  if (!extra) return {};
  let costUsd: number | null = okNum(extra.costUsd) ? extra.costUsd : null;
  if (extra.costUsd == null && lane && okNum(extra.tokens)) costUsd = estimateTurnCostUsd(lane.provider, lane.model, extra.tokens);
  return {
    ...(extra.sizeBucket ? { sizeBucket: extra.sizeBucket } : {}),
    ...(okNum(extra.durationMs) ? { durationMs: Math.round(extra.durationMs) } : {}),
    ...(okNum(costUsd) ? { costUsd } : {}),
    ...(okNum(extra.tokens) ? { tokens: Math.round(extra.tokens) } : {}),
  };
}

/** "opencode/opencode-go/deepseek-v4.1-flash" → provider "opencode", model "opencode-go/deepseek-v4.1-flash". */
function splitLane(lane: string): { provider: string; model: string | null } | null {
  if (typeof lane !== "string") return null;
  const slash = lane.indexOf("/");
  if (slash <= 0) return lane ? { provider: lane, model: null } : null;
  return { provider: lane.slice(0, slash), model: lane.slice(slash + 1) || null };
}

type TrackAgent = { id: string; provider: string; cwd?: string | null; background?: boolean; metadata?: Readonly<Record<string, unknown>> | null };

export class Track {
  private outcomes: Outcome[] = [];
  private file: string | null = null;
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cached: { at: number; table: Map<string, LaneStat> } | null = null;
  /** The newest outcome per agent, so an undo can say which model and kind it was about. */
  private lastOf = new Map<string, { lane: string; kind: TaskKind }>();

  enable(file: string): Promise<void> {
    if (this.file === file && this.loaded) return this.loaded;
    this.file = file;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as { outcomes?: unknown[] };
        const read = (raw.outcomes ?? []).map(readOutcome).filter((o): o is Outcome => !!o);
        this.outcomes = [...read, ...this.outcomes];
        this.trim();
        for (const o of this.outcomes) if (o.agentId) this.lastOf.set(o.agentId, { lane: o.lane, kind: o.kind });
      } catch {
        // No file yet, or unreadable: start from here.
      }
    })();
    return this.loaded;
  }

  private trim(now = Date.now()): void {
    const floor = now - KEEP_DAYS * 86_400_000;
    this.outcomes = this.outcomes.filter((o) => Date.parse(o.at) >= floor).slice(-MAX);
  }

  private save(): void {
    this.cached = null;
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.file) return;
      void writeFileAtomic(this.file, JSON.stringify({ v: 1, outcomes: this.outcomes })).catch((error) => console.error("Faro: track save:", error));
    }, SAVE_DELAY_MS);
    // A pending save must not keep the daemon alive; flush() writes it on the way out.
    this.timer.unref?.();
  }

  /** 1.25: write a pending save now (shutdown, plugin unload). A no-op when nothing is pending. */
  async flush(): Promise<void> {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    try {
      await writeFileAtomic(this.file, JSON.stringify({ v: 1, outcomes: this.outcomes }));
    } catch (error) {
      console.error("Faro: track flush:", error);
    }
  }

  add(outcome: Outcome): void {
    this.outcomes.push(outcome);
    if (outcome.agentId) {
      this.lastOf.set(outcome.agentId, { lane: outcome.lane, kind: outcome.kind });
      if (this.lastOf.size > 2000) this.lastOf.delete(this.lastOf.keys().next().value as string);
    }
    this.trim();
    this.save();
  }

  /**
   * After a completed turn: one outcome when it changed files. The model comes from the agent
   * (one small read), the kind from how Faro routed it or, for an agent you started by hand, from
   * the words you used.
   */
  async turn(paseo: PaseoApi, agent: TrackAgent, entries: readonly TurnEntry[], now = new Date().toISOString(), extra?: TurnSignals | null): Promise<Outcome | null> {
    if (agent.background || !agent.cwd) return null;
    const evidence = evidenceOf(entries, now, { cwd: agent.cwd });
    const signal = signalOfVerdict(evidence?.verdict, evidence?.edited ?? 0);
    if (!signal) return null;
    const snap = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as { model?: string | null } | undefined;
    const model = snap?.model ?? null;
    if (!model) return null;
    const kind = kindOf(agent.metadata, entries);
    const outcome: Outcome = { at: now, lane: trackLane(agent.provider, model), kind, signal, agentId: agent.id, ...signalsOf(extra, { provider: agent.provider, model }) };
    this.add(outcome);
    return outcome;
  }

  /**
   * 1.24: an outcome with what it cost (a swarm step, a build step): the contextual bandit's input.
   * The signals are optional; a record without them counts exactly as before.
   */
  record(lane: string, kind: TaskKind, signal: Signal, extra?: TurnSignals | null, agentId?: string | null, now = new Date().toISOString()): Outcome {
    const outcome: Outcome = { at: now, lane, kind, signal, ...(agentId ? { agentId } : {}), ...signalsOf(extra, splitLane(lane)) };
    this.add(outcome);
    return outcome;
  }

  /** You undid or rejected what this agent did last: a bad outcome for that model and kind. */
  mark(agentId: string, signal: Extract<Signal, "restored" | "rejected" | "loop" | "escalated">, now = new Date().toISOString()): boolean {
    const last = this.lastOf.get(agentId);
    if (!last) return false;
    this.add({ at: now, lane: last.lane, kind: last.kind, signal, agentId });
    return true;
  }

  /** An Undo of what `mark` recorded: drops this agent's newest outcome of that kind from the last ten minutes. */
  unmark(agentId: string, signal: Signal, now = Date.now()): boolean {
    for (let i = this.outcomes.length - 1; i >= 0; i--) {
      const o = this.outcomes[i]!;
      if (now - Date.parse(o.at) > 10 * 60_000) break;
      if (o.agentId === agentId && o.signal === signal) {
        this.outcomes.splice(i, 1);
        this.save();
        return true;
      }
    }
    return false;
  }

  table(now = Date.now()): Map<string, LaneStat> {
    if (this.cached && now - this.cached.at < TABLE_TTL_MS) return this.cached.table;
    const table = trackTable(this.outcomes, now);
    this.cached = { at: now, table };
    return table;
  }

  nudges(now = Date.now()) {
    return nudgesOf(this.table(now));
  }

  rows(now = Date.now()): LaneStat[] {
    return scoreboard(this.table(now));
  }

  count(): number {
    return this.outcomes.length;
  }

  forget(): void {
    this.outcomes = [];
    this.lastOf.clear();
    this.save();
  }

  /** Tests. */
  reset(): void {
    this.outcomes = [];
    this.lastOf.clear();
    this.cached = null;
    this.file = null;
    this.loaded = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.file) void writeFileAtomic(this.file, JSON.stringify({ v: 1, outcomes: this.outcomes })).catch(() => undefined);
  }
}

/** How Faro routed the agent, or the kind its first words in this turn suggest. */
export function kindOf(metadata: Readonly<Record<string, unknown>> | null | undefined, entries: readonly TurnEntry[]): TaskKind {
  const routed = metadata?.[ROUTE_META.kind];
  if (typeof routed === "string" && TRACK_KINDS.includes(routed as TaskKind)) return routed as TaskKind;
  const ask = entries.find((e) => e.item.type === "user_message" && e.item.text?.trim())?.item.text ?? "";
  return ask ? classify(ask) : "build";
}

export const track = new Track();
