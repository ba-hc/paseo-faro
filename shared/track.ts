/**
 * What worked for you: an outcome per finished turn that changed files, read from evidence Faro
 * already keeps (a check that passed after the last edit, one that failed), and the things you do
 * afterwards that say a turn went wrong (Restore files, Reject on a before/after card, a loop the
 * turn guard caught, an Escalate). The router turns it into a small nudge per model and task kind,
 * with its reason in words. Pure: the daemon stores and feeds it (server/track.ts).
 *
 * 1.24: a contextual bandit. An outcome may carry the size of the task (`sizeBucket`) and what the
 * turn cost (`durationMs`, `costUsd`, `tokens`). Stats are kept per "lane|kind" exactly as before and,
 * when a size is known, per "lane|kind|size" too; the router asks the sized key first and falls back
 * to the plain one. Between lanes that pass about as often, the faster and cheaper one earns a small
 * Pareto bonus. Every nudge stays within ±MAX_NUDGE (2 points).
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

export type SizeBucket = "small" | "medium" | "large";
export const SIZE_BUCKETS: readonly SizeBucket[] = ["small", "medium", "large"];

export type Outcome = {
  at: string;
  /** "provider/model", lowercased: the same key the router builds from a lane. */
  lane: string;
  kind: TaskKind;
  signal: Signal;
  agentId?: string;
  /** 1.24: how big the task was, for the contextual key. */
  sizeBucket?: SizeBucket;
  /** 1.24: how long the turn took, in milliseconds. */
  durationMs?: number;
  /** 1.24: what the turn cost, in dollars, when known. */
  costUsd?: number;
  /** 1.24: tokens the turn used, when its cost isn't known. */
  tokens?: number;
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
  /** 1.24: set on a contextual row ("lane|kind|size"). */
  sizeBucket?: SizeBucket;
  /** 1.24: mean duration, cost and tokens of the turns that reported them (recent ones weigh more). */
  avgMs?: number;
  avgUsd?: number;
  avgTokens?: number;
  /** 1.24: the part of the nudge that came from speed and cost, already inside `nudge`. */
  efficiency?: number;
};

export type TrackOptions = {
  /** Weighted good + bad turns before a lane is nudged at all. */
  minSamples: number;
  /** The largest nudge either way, in router points (a pin is +20, quota below the reserve −12). Never above MAX_NUDGE. */
  maxNudge: number;
  /** A turn this many days old counts half. */
  halfLifeDays: number;
  /** What a lane is measured against when it's the only one with a record for a kind. */
  neutralRate: number;
  /** 1.24: the largest bonus or penalty speed and cost may add, in points (inside `maxNudge`). */
  efficiencyWeight: number;
  /** 1.24: turns that reported a duration or a cost before a lane's speed counts at all. */
  minMeasured: number;
  /** 1.24: UCB exploration bonus scale (0, the default: off, so routing stays as it was). */
  explore: number;
};

/** The hard bound on any learned nudge, either way. */
export const MAX_NUDGE = 2;

export const TRACK_DEFAULTS: TrackOptions = { minSamples: 6, maxNudge: MAX_NUDGE, halfLifeDays: 45, neutralRate: 0.6, efficiencyWeight: 0.6, minMeasured: 3, explore: 0 };

/** The key a lane goes by here and in the router: "claude/claude-sonnet-5-5". */
export function trackLane(provider: string, model: string | null | undefined): string {
  return `${provider}/${model ?? ""}`.toLowerCase().replace(/\/+$/, "");
}

/** "lane|kind", or "lane|kind|size" for the contextual key. */
export const statKey = (lane: string, kind: TaskKind, sizeBucket?: SizeBucket | null): string => (sizeBucket ? `${lane}|${kind}|${sizeBucket}` : `${lane}|${kind}`);

/** The size of a task from its spec length and the files it touches: the contextual key's third part. */
export function sizeBucketOf(specBytes: number, touchedFiles?: number | null): SizeBucket {
  const files = typeof touchedFiles === "number" && Number.isFinite(touchedFiles) ? touchedFiles : 1;
  if (files > 6 || specBytes > 6000) return "large";
  if (files > 1 || specBytes > 1700) return "medium";
  return "small";
}

/** The learned entry for a lane: the sized key when it has one, the plain "lane|kind" otherwise. */
export function lookupNudge<T>(table: ReadonlyMap<string, T> | undefined | null, lane: string, kind: TaskKind, sizeBucket?: SizeBucket | null): T | undefined {
  if (!table) return undefined;
  if (sizeBucket) {
    const sized = table.get(statKey(lane, kind, sizeBucket));
    if (sized !== undefined) return sized;
  }
  return table.get(statKey(lane, kind));
}

const DAY = 86_400_000;
/** NaN-safe: a NaN (an overflowed mean, a bad option) lands on 0 when 0 is in range, else on `lo`, never through. */
const clamp = (n: number, lo: number, hi: number) => (Number.isNaN(n) ? (lo <= 0 && 0 <= hi ? 0 : lo) : Math.min(hi, Math.max(lo, n)));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Beta(2, 2) smoothing: two good and two bad turns imagined, so three in a row say little. */
const smooth = (good: number, bad: number) => (good + 2) / (good + bad + 4);

const what = (kind: TaskKind) => (kind === "quick" ? "quick tasks" : kind === "explore" ? "searches" : `${kind} turns`);

function words(kind: TaskKind, good: number, bad: number, turns: number, up: boolean): string {
  return up ? `verified ${good} of ${turns} ${what(kind)} for you` : `${bad} of ${turns} ${what(kind)} failed or were undone`;
}

function speedWords(kind: TaskKind, up: boolean): string {
  return up ? `as reliable, and faster or cheaper, on ${what(kind)}` : `slower or dearer on ${what(kind)}`;
}

type Acc = {
  lane: string;
  kind: TaskKind;
  /** The pool a row is measured in: its kind, or its kind and size. */
  group: string;
  size?: SizeBucket;
  turns: number;
  good: number;
  bad: number;
  wGood: number;
  wBad: number;
  /** Weighted sums and weights of the measured signals, and how many turns reported each. */
  ms: [sum: number, weight: number, count: number];
  usd: [sum: number, weight: number, count: number];
  tok: [sum: number, weight: number, count: number];
};

const positive = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/**
 * Every lane and kind with a record, and the nudge each earns. A lane is measured against the pooled
 * rate of its kind when at least two lanes have enough turns there, and against `neutralRate`
 * otherwise, so a single model that keeps failing still drops. The nudge grows with the evidence:
 * full size from 15 weighted turns.
 *
 * 1.24: outcomes with a size are also counted under "lane|kind|size", measured against the pool of
 * that kind and size. Among lanes of a pool that reported durations or costs, the faster and cheaper
 * earn up to `efficiencyWeight` points and the slower and dearer lose as much; a lane that passes
 * clearly less often than its pool earns no speed bonus (it is dominated). Without such signals the
 * numbers are exactly those of 1.13.
 */
export function trackTable(outcomes: readonly Outcome[], now = Date.now(), options: Partial<TrackOptions> = {}): Map<string, LaneStat> {
  const o = { ...TRACK_DEFAULTS, ...options };
  const maxNudge = clamp(Number.isNaN(o.maxNudge) ? MAX_NUDGE : o.maxNudge, 0, MAX_NUDGE);
  // A half-life that is not a positive number would make every weight NaN (0/0) or 0: use the default.
  const halfLife = o.halfLifeDays > 0 ? o.halfLifeDays : TRACK_DEFAULTS.halfLifeDays;
  const acc = new Map<string, Acc>();
  const fresh = (lane: string, kind: TaskKind, size: SizeBucket | undefined): Acc => ({
    lane,
    kind,
    group: size ? `${kind}|${size}` : kind,
    ...(size ? { size } : {}),
    turns: 0,
    good: 0,
    bad: 0,
    wGood: 0,
    wBad: 0,
    ms: [0, 0, 0],
    usd: [0, 0, 0],
    tok: [0, 0, 0],
  });
  const measure = (into: [number, number, number], value: unknown, weight: number) => {
    const v = positive(value);
    if (v === null) return;
    into[0] += v * weight;
    into[1] += weight;
    into[2]++;
  };
  for (const r of outcomes) {
    if (!r || !r.lane || !TRACK_KINDS.includes(r.kind)) continue;
    const at = Date.parse(r.at);
    if (!Number.isFinite(at)) continue;
    const weight = 0.5 ** (Math.max(0, now - at) / DAY / halfLife);
    if (!Number.isFinite(weight)) continue;
    const size = r.sizeBucket && SIZE_BUCKETS.includes(r.sizeBucket) ? r.sizeBucket : undefined;
    const keys: Array<[string, SizeBucket | undefined]> = [[statKey(r.lane, r.kind), undefined]];
    if (size) keys.push([statKey(r.lane, r.kind, size), size]);
    for (const [key, bucket] of keys) {
      const a = acc.get(key) ?? fresh(r.lane, r.kind, bucket);
      a.turns++;
      if (GOOD_SIGNALS.has(r.signal)) {
        a.good++;
        a.wGood += weight;
      } else if (BAD_SIGNALS.has(r.signal)) {
        a.bad++;
        a.wBad += weight;
      }
      measure(a.ms, r.durationMs, weight);
      measure(a.usd, r.costUsd, weight);
      measure(a.tok, r.tokens, weight);
      acc.set(key, a);
    }
  }
  // The pooled rate per group, from lanes with enough to go on.
  const pooled = new Map<string, { good: number; bad: number; lanes: number; samples: number }>();
  for (const a of acc.values()) {
    if (a.wGood + a.wBad < o.minSamples) continue;
    const p = pooled.get(a.group) ?? { good: 0, bad: 0, lanes: 0, samples: 0 };
    p.good += a.wGood;
    p.bad += a.wBad;
    p.lanes++;
    p.samples += a.wGood + a.wBad;
    pooled.set(a.group, p);
  }
  // Speed and cost: each lane's weighted mean, when it reported enough of them; cost in dollars
  // when known, tokens otherwise.
  const avgOf = (m: [number, number, number]) => (m[2] >= o.minMeasured && m[1] > 0 ? m[0] / m[1] : null);
  const costOf = (a: Acc): { usd: number | null; tok: number | null } => {
    const usd = avgOf(a.usd);
    return { usd, tok: usd === null ? avgOf(a.tok) : null };
  };
  const groups = new Map<string, { ms: number[]; usd: number[]; tok: number[] }>();
  for (const a of acc.values()) {
    if (a.wGood + a.wBad < o.minSamples) continue;
    const g = groups.get(a.group) ?? { ms: [], usd: [], tok: [] };
    const ms = avgOf(a.ms);
    const { usd, tok } = costOf(a);
    if (ms !== null) g.ms.push(ms);
    if (usd !== null) g.usd.push(usd);
    if (tok !== null) g.tok.push(tok);
    groups.set(a.group, g);
  }
  /** −1..1: how much faster or cheaper than the pool's mean, on a log scale (twice as fast is +0.5). */
  const relative = (mine: number | null, all: readonly number[] | undefined): number | null => {
    if (mine === null || !all || all.length < 2) return null;
    const ref = mean(all);
    // An overflowed mean (durations near Number.MAX_VALUE) has no meaningful ratio: no speed signal.
    if (!(ref > 0) || !Number.isFinite(ref) || !Number.isFinite(mine)) return null;
    return clamp(-Math.log2(Math.max(mine, ref / 1000) / ref) / 2, -1, 1);
  };

  const out = new Map<string, LaneStat>();
  for (const [key, a] of acc) {
    const samples = a.wGood + a.wBad;
    const rate = smooth(a.wGood, a.wBad);
    let nudge = 0;
    let efficiency = 0;
    let fromRate = 0;
    if (samples >= o.minSamples) {
      const p = pooled.get(a.group);
      const ref = p && p.lanes >= 2 ? smooth(p.good, p.bad) : o.neutralRate;
      const evidence = Math.min(1, samples / 15);
      fromRate = clamp((rate - ref) * 10, -maxNudge, maxNudge) * evidence;
      const g = groups.get(a.group);
      if (g) {
        const { usd, tok } = costOf(a);
        const parts = [relative(avgOf(a.ms), g.ms), relative(usd, g.usd), relative(tok, g.tok)].filter((x): x is number => x !== null);
        if (parts.length) {
          efficiency = mean(parts) * clamp(o.efficiencyWeight, 0, maxNudge) * evidence;
          // Pareto: a lane that passes clearly less often than its pool isn't rewarded for speed.
          if (efficiency > 0 && rate < ref - 0.05) efficiency = 0;
        }
      }
      // UCB: a lane with fewer turns than its pool gets a small bonus to be tried (off by default).
      const explore = o.explore > 0 && p && p.lanes >= 2 ? o.explore * Math.sqrt(Math.log(Math.max(1, p.samples)) / samples) : 0;
      nudge = round2(clamp(fromRate + efficiency + explore, -maxNudge, maxNudge));
      if (Math.abs(nudge) < 0.1) nudge = 0;
      efficiency = round2(efficiency);
    }
    const ms = a.ms[2] && a.ms[1] > 0 ? a.ms[0] / a.ms[1] : null;
    const usd = a.usd[2] && a.usd[1] > 0 ? a.usd[0] / a.usd[1] : null;
    const tok = a.tok[2] && a.tok[1] > 0 ? a.tok[0] / a.tok[1] : null;
    // The reason names what moved the lane most: its record, or its speed and cost.
    const bySpeed = nudge !== 0 && efficiency !== 0 && Math.abs(efficiency) > Math.abs(fromRate) && Math.sign(efficiency) === Math.sign(nudge);
    out.set(key, {
      lane: a.lane,
      kind: a.kind,
      turns: a.turns,
      good: a.good,
      bad: a.bad,
      rate: round2(rate),
      nudge,
      reason: nudge === 0 ? null : bySpeed ? speedWords(a.kind, nudge > 0) : words(a.kind, a.good, a.bad, a.turns, nudge > 0),
      ...(a.size ? { sizeBucket: a.size } : {}),
      ...(ms !== null ? { avgMs: Math.round(ms) } : {}),
      ...(usd !== null ? { avgUsd: Math.round(usd * 10_000) / 10_000 } : {}),
      ...(tok !== null ? { avgTokens: Math.round(tok) } : {}),
      ...(efficiency !== 0 ? { efficiency } : {}),
    });
  }
  return out;
}

/** What the router reads: only the lanes that earned a nudge. */
export type TrackNudges = ReadonlyMap<string, { nudge: number; reason: string | null }>;

/**
 * The nudges the router adds. A sized row with enough turns is kept even at zero, so its size speaks
 * for itself and the plain "lane|kind" row isn't read in its place.
 */
export function nudgesOf(table: ReadonlyMap<string, LaneStat>, options: Partial<TrackOptions> = {}): Map<string, { nudge: number; reason: string | null }> {
  const min = options.minSamples ?? TRACK_DEFAULTS.minSamples;
  const out = new Map<string, { nudge: number; reason: string | null }>();
  for (const [key, s] of table) {
    if (s.nudge !== 0) out.set(key, { nudge: s.nudge, reason: s.reason });
    else if (s.sizeBucket && s.good + s.bad >= min) out.set(key, { nudge: 0, reason: null });
  }
  return out;
}

/** Rows for the scoreboard in Settings: most turns first, then best rate. Sized rows stay out: they repeat the plain ones. */
export function scoreboard(table: ReadonlyMap<string, LaneStat>, max = 40): LaneStat[] {
  return [...table.values()]
    .filter((s) => !s.sizeBucket)
    .sort((a, b) => b.turns - a.turns || b.rate - a.rate || a.lane.localeCompare(b.lane))
    .slice(0, max);
}

/** The signal a turn's evidence verdict gives, or null for a turn that changed nothing. */
export function signalOfVerdict(verdict: string | null | undefined, edited: number): Signal | null {
  if (!edited) return null;
  if (verdict === "verified") return "verified";
  if (verdict === "failed") return "failed";
  if (verdict === "stale") return "stale";
  return "unverified";
}

/** Tolerant reading of a stored record: anything malformed is dropped, and so is any malformed 1.24 field. */
export function readOutcome(value: unknown): Outcome | null {
  const v = value as Partial<Outcome> | null;
  if (!v || typeof v !== "object" || typeof v.at !== "string" || typeof v.lane !== "string" || !v.lane) return null;
  if (!TRACK_KINDS.includes(v.kind as TaskKind)) return null;
  const signals: Signal[] = ["verified", "failed", "stale", "unverified", "restored", "rejected", "loop", "escalated"];
  if (!signals.includes(v.signal as Signal)) return null;
  const durationMs = positive(v.durationMs);
  const costUsd = positive(v.costUsd);
  const tokens = positive(v.tokens);
  return {
    at: v.at,
    lane: v.lane.slice(0, 160),
    kind: v.kind as TaskKind,
    signal: v.signal as Signal,
    ...(typeof v.agentId === "string" ? { agentId: v.agentId.slice(0, 80) } : {}),
    ...(SIZE_BUCKETS.includes(v.sizeBucket as SizeBucket) ? { sizeBucket: v.sizeBucket as SizeBucket } : {}),
    ...(durationMs !== null ? { durationMs } : {}),
    ...(costUsd !== null ? { costUsd } : {}),
    ...(tokens !== null ? { tokens } : {}),
  };
}
