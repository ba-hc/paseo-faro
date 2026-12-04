import { blendedCostPerM } from "./prices";
import { TASK_KINDS, route, type ProviderInfo, type QuotaInfo, type RoutePrefs, type ScorePart, type TaskKind, type Tier } from "./router";

export type SimPick = {
  laneKey: string;
  label: string;
  vendor: string;
  tier: Tier;
  score: number;
  parts: ScorePart[];
  thinking: string | null;
  quotaPct: number | null;
  /** 1.25: blended USD per million tokens (0 free, null for a plan or an unpriced model). */
  blendedUsdPerM?: number | null;
};

/** A ranked lane in a simulation. */
export type SimCandidate = SimPick;

export { cascadeLadder } from "./router";

export type RouteSimulation = {
  kind: TaskKind;
  picked: SimPick | null;
  ranked: SimPick[];
  blockedNotes: string[];
  elapsedMs: number;
};

export type RouteMatrixRow = {
  kind: TaskKind;
  picked: SimPick | null;
};

export type RouteDiffRow = {
  kind: TaskKind;
  before: SimPick | null;
  after: SimPick | null;
  changed: boolean;
};

export function sumScoreParts(parts: readonly ScorePart[]): number {
  return Math.round(parts.reduce((s, p) => s + p.points, 0) * 100) / 100;
}

export function routeSimulate(
  providers: ProviderInfo[],
  quotas: QuotaInfo[],
  prefs: RoutePrefs,
  kind: TaskKind,
  opts: { now?: number; avoidVendors?: string[]; load?: Record<string, number>; cheap?: boolean; escalate?: boolean } = {},
): RouteSimulation {
  const t0 = performance.now();
  const res = route(providers, quotas, prefs, {
    kind,
    now: opts.now,
    avoidVendors: opts.avoidVendors,
    load: opts.load,
    cheap: opts.cheap,
    escalate: opts.escalate,
  });
  const toSim = (p: (typeof res.ranked)[number]): SimPick => ({
    laneKey: p.lane.key,
    label: [p.lane.providerLabel, p.lane.modelLabel ?? p.lane.model].filter(Boolean).join(" · "),
    vendor: p.lane.vendor,
    tier: p.lane.tier,
    score: p.score,
    parts: p.scoreParts ?? [],
    thinking: p.thinking,
    quotaPct: p.quota ? Math.round(p.quota.remaining * 100) : null,
    blendedUsdPerM: blendedCostPerM(p.lane.provider, p.lane.model),
  });
  const ranked = res.ranked.map(toSim);
  return {
    kind,
    picked: res.picks[0] ? toSim(res.picks[0]) : null,
    ranked,
    blockedNotes: res.blocked,
    elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
}

export function simulateMatrix(providers: ProviderInfo[], quotas: QuotaInfo[], prefs: RoutePrefs, now = Date.now()): RouteMatrixRow[] {
  return TASK_KINDS.map((kind) => ({
    kind,
    picked: routeSimulate(providers, quotas, prefs, kind, { now }).picked,
  }));
}

export function diffRouteMatrices(before: readonly RouteMatrixRow[], after: readonly RouteMatrixRow[]): RouteDiffRow[] {
  const byKind = new Map(after.map((r) => [r.kind, r.picked]));
  return before.map((row) => {
    const next = byKind.get(row.kind) ?? null;
    const sameLane = (row.picked?.laneKey ?? null) === (next?.laneKey ?? null);
    const sameThink = (row.picked?.thinking ?? null) === (next?.thinking ?? null);
    return {
      kind: row.kind,
      before: row.picked,
      after: next,
      changed: !(sameLane && sameThink),
    };
  });
}
