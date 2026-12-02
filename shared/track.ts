/**
 * What worked for you: an outcome per finished turn that changed files, read from evidence Faro
 * already keeps (a check that passed after the last edit, one that failed), and the things you do
 * afterwards that say a turn went wrong (Restore files, Reject on a before/after card, a loop the
 * turn guard caught, an Escalate). The router turns it into a small nudge per model and task kind,
 * with its reason in words. Pure: the daemon stores and feeds it (server/track.ts).
 *
 * Nothing here calls a model, and nothing leaves the machine.
 */
import type { TaskKind } from "./router";

export const TRACK_KINDS: readonly TaskKind[] = ["plan", "build", "debug", "review", "ui", "explore", "quick"];

/**
 * How a turn went. `verified` is good; `failed`, `restored`, `rejected`, `loop` and `escalated` are
 * bad; `stale` (changed after its check) and `unverified` (edits and no check) say nothing either way
 * but still count as turns, so a model that never checks its work doesn't look perfect.
 */
export type Signal = "verified" | "failed" | "stale" | "unverified" | "restored" | "rejected" | "loop" | "escalated";
export const GOOD_SIGNALS: ReadonlySet<Signal> = new Set(["verified"]);
export const BAD_SIGNALS: ReadonlySet<Signal> = new Set(["failed", "restored", "rejected", "loop", "escalated"]);

export type Outcome = {
  at: string;
  /** "provider/model", lowercased: the same key the router builds from a lane. */
  lane: string;
  kind: TaskKind;
  signal: Signal;
  agentId?: string;
};

export type LaneStat = {
  lane: string;
  kind: TaskKind;
  /** Turns on record (unweighted), and how many went well or badly. */
  turns: number;
  good: number;
  bad: number;
  /** Smoothed share that went well, recent turns weighing more. */
  rate: number;
  /** Points the router adds (negative: takes away). Zero until there is enough to go on. */
  nudge: number;
  /** What the picker says, or null when there is no nudge. */
  reason: string | null;
};

export type TrackOptions = {
  /** Weighted good + bad turns before a lane is nudged at all. */
  minSamples: number;
  /** The largest nudge either way, in router points (a pin is +20, quota below the reserve −12). */
  maxNudge: number;
  /** A turn this many days old counts half. */
  halfLifeDays: number;
  /** What a lane is measured against when it's the only one with a record for a kind. */
  neutralRate: number;
};

export const TRACK_DEFAULTS: TrackOptions = { minSamples: 6, maxNudge: 2, halfLifeDays: 45, neutralRate: 0.6 };

/** The key a lane goes by here and in the router: "claude/claude-sonnet-5-5". */
export function trackLane(provider: string, model: string | null | undefined): string {
  return `${provider}/${model ?? ""}`.toLowerCase().replace(/\/+$/, "");
}

export const statKey = (lane: string, kind: TaskKind): string => `${lane}|${kind}`;

const DAY = 86_400_000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Beta(2, 2) smoothing: two good and two bad turns imagined, so three in a row say little. */
const smooth = (good: number, bad: number) => (good + 2) / (good + bad + 4);

function words(kind: TaskKind, good: number, bad: number, turns: number, up: boolean): string {
  const what = kind === "quick" ? "quick tasks" : kind === "explore" ? "searches" : `${kind} turns`;
  return up ? `verified ${good} of ${turns} ${what} for you` : `${bad} of ${turns} ${what} failed or were undone`;
}

/**
 * Every lane and kind with a record, and the nudge each earns. A lane is measured against the pooled
 * rate of its kind when at least two lanes have enough turns there, and against `neutralRate`
 * otherwise, so a single model that keeps failing still drops. The nudge grows with the evidence:
 * full size from 15 weighted turns.
 */
export function trackTable(outcomes: readonly Outcome[], now = Date.now(), options: Partial<TrackOptions> = {}): Map<string, LaneStat> {
  const o = { ...TRACK_DEFAULTS, ...options };
  type Acc = { lane: string; kind: TaskKind; turns: number; good: number; bad: number; wGood: number; wBad: number };
  const acc = new Map<string, Acc>();
  for (const r of outcomes) {
    if (!r || !r.lane || !TRACK_KINDS.includes(r.kind)) continue;
    const at = Date.parse(r.at);
    if (!Number.isFinite(at)) continue;
    const weight = 0.5 ** (Math.max(0, now - at) / DAY / o.halfLifeDays);
    const key = statKey(r.lane, r.kind);
    const a = acc.get(key) ?? { lane: r.lane, kind: r.kind, turns: 0, good: 0, bad: 0, wGood: 0, wBad: 0 };
    a.turns++;
    if (GOOD_SIGNALS.has(r.signal)) {
      a.good++;
      a.wGood += weight;
    } else if (BAD_SIGNALS.has(r.signal)) {
      a.bad++;
      a.wBad += weight;
    }
    acc.set(key, a);
  }
  // The pooled rate per kind, from lanes with enough to go on.
  const pooled = new Map<TaskKind, { good: number; bad: number; lanes: number }>();
  for (const a of acc.values()) {
    if (a.wGood + a.wBad < o.minSamples) continue;
    const p = pooled.get(a.kind) ?? { good: 0, bad: 0, lanes: 0 };
    p.good += a.wGood;
    p.bad += a.wBad;
    p.lanes++;
    pooled.set(a.kind, p);
  }
  const out = new Map<string, LaneStat>();
  for (const [key, a] of acc) {
    const samples = a.wGood + a.wBad;
    const rate = smooth(a.wGood, a.wBad);
    let nudge = 0;
    if (samples >= o.minSamples) {
      const p = pooled.get(a.kind);
      const ref = p && p.lanes >= 2 ? smooth(p.good, p.bad) : o.neutralRate;
      nudge = round2(clamp((rate - ref) * 10, -o.maxNudge, o.maxNudge) * Math.min(1, samples / 15));
      if (Math.abs(nudge) < 0.1) nudge = 0;
    }
    out.set(key, {
      lane: a.lane,
      kind: a.kind,
      turns: a.turns,
      good: a.good,
      bad: a.bad,
      rate: round2(rate),
      nudge,
      reason: nudge === 0 ? null : words(a.kind, a.good, a.bad, a.turns, nudge > 0),
    });
  }
  return out;
}

/** What the router reads: only the lanes that earned a nudge. */
export type TrackNudges = ReadonlyMap<string, { nudge: number; reason: string | null }>;

export function nudgesOf(table: ReadonlyMap<string, LaneStat>): Map<string, { nudge: number; reason: string | null }> {
  const out = new Map<string, { nudge: number; reason: string | null }>();
  for (const [key, s] of table) if (s.nudge !== 0) out.set(key, { nudge: s.nudge, reason: s.reason });
  return out;
}

/** Rows for the scoreboard in Settings: most turns first, then best rate. */
export function scoreboard(table: ReadonlyMap<string, LaneStat>, max = 40): LaneStat[] {
  return [...table.values()].sort((a, b) => b.turns - a.turns || b.rate - a.rate || a.lane.localeCompare(b.lane)).slice(0, max);
}

/** The signal a turn's evidence verdict gives, or null for a turn that changed nothing. */
export function signalOfVerdict(verdict: string | null | undefined, edited: number): Signal | null {
  if (!edited) return null;
  if (verdict === "verified") return "verified";
  if (verdict === "failed") return "failed";
  if (verdict === "stale") return "stale";
  return "unverified";
}

/** Tolerant reading of a stored record: anything malformed is dropped. */
export function readOutcome(value: unknown): Outcome | null {
  const v = value as Partial<Outcome> | null;
  if (!v || typeof v !== "object" || typeof v.at !== "string" || typeof v.lane !== "string" || !v.lane) return null;
  if (!TRACK_KINDS.includes(v.kind as TaskKind)) return null;
  const signals: Signal[] = ["verified", "failed", "stale", "unverified", "restored", "rejected", "loop", "escalated"];
  if (!signals.includes(v.signal as Signal)) return null;
  return { at: v.at, lane: v.lane.slice(0, 160), kind: v.kind as TaskKind, signal: v.signal as Signal, ...(typeof v.agentId === "string" ? { agentId: v.agentId.slice(0, 80) } : {}) };
}
