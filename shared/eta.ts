/**
 * Faro 1.14 D, "Usually about 6 min": how long a turn like this one usually takes, from the turns
 * that finished before it. The daemon keeps the last durations per project, kind of work and model
 * (server/eta.ts) and, when a turn starts with enough of them, writes `faro.eta` on the agent; the
 * card says whether this turn is within the usual or taking longer. Pure arithmetic and tolerant
 * reading, shared by the daemon and the client. No model is called and nothing leaves the machine.
 */

/** Agent metadata, plain JSON: `{ startedAt, usualMs, longMs, n, waitedMs? }`. */
export const ETA_META = "faro.eta";
/** Durations kept per key. */
export const ETA_KEEP = 40;
/** Durations a key needs before Faro says anything: five turns are a pattern, two are a coincidence. */
export const ETA_MIN = 5;
/** Keys kept (project, kind and model): the ones used longest ago fall off. */
export const ETA_KEYS = 300;
/** Below this a turn is over before the line is read, so it isn't shown. */
export const ETA_SHOW_MIN_MS = 30_000;
/** A turn that lasted longer than this was left open, not worked on: it isn't a duration. */
export const ETA_MAX_MS = 6 * 3_600_000;
/** The line starts at the p90, but never sooner than this many times the usual: a steady project shouldn't flicker. */
export const ETA_LONG_FACTOR = 1.5;

export type EtaStats = { usualMs: number; longMs: number; n: number };

const ascending = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

/** The middle of an ascending list (the mean of the two middle ones when it has an even length). */
export function median(sorted: readonly number[]): number {
  const n = sorted.length;
  if (!n) return 0;
  const mid = n >> 1;
  return n % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Nearest-rank 90th percentile of an ascending list: the duration nine in ten turns came in under. */
export function p90(sorted: readonly number[]): number {
  const n = sorted.length;
  return n ? sorted[Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1))]! : 0;
}

/** The usual and the long end of these durations, or null with fewer than `ETA_MIN` usable ones. */
export function etaStats(durations: readonly number[]): EtaStats | null {
  const usable = ascending(durations.filter((d) => Number.isFinite(d) && d > 0));
  if (usable.length < ETA_MIN) return null;
  const usualMs = Math.round(median(usable));
  return { usualMs, longMs: Math.max(Math.round(p90(usable)), Math.round(usualMs * ETA_LONG_FACTOR)), n: usable.length };
}

/** The key durations are kept under. */
export const etaKey = (project: string, kind: string, lane: string): string => `${project}\u0000${kind}\u0000${lane}`;

export type EtaStore = Record<string, number[]>;

/** The stored durations, tolerating anything (a first run has none, a hand-edited file may have junk). */
export function readEtaStore(value: unknown): EtaStore {
  const out: EtaStore = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, list] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const durations = list.filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d > 0 && d <= ETA_MAX_MS).map((d) => Math.round(d));
    if (durations.length) out[key.slice(0, 400)] = durations.slice(-ETA_KEEP);
  }
  const keys = Object.keys(out);
  for (const old of keys.slice(0, Math.max(0, keys.length - ETA_KEYS))) delete out[old];
  return out;
}

/** Adds one duration to a key. The key used last goes last, so the oldest keys are the ones that fall off. */
export function addDuration(store: EtaStore, key: string, ms: number): EtaStore {
  if (!Number.isFinite(ms) || ms <= 0 || ms > ETA_MAX_MS) return store;
  const next: EtaStore = {};
  for (const [k, v] of Object.entries(store)) if (k !== key) next[k] = v;
  next[key] = [...(store[key] ?? []), Math.round(ms)].slice(-ETA_KEEP);
  const keys = Object.keys(next);
  for (const old of keys.slice(0, Math.max(0, keys.length - ETA_KEYS))) delete next[old];
  return next;
}

// ── What a card reads ──────────────────────────────────────────────────────────────────────────

export type Eta = { startedAt: number; usualMs: number; longMs: number; n: number; waitedMs: number };

/** `faro.eta` from agent metadata, or null when it is missing or not what Faro writes. */
export function readEta(metadata: Readonly<Record<string, unknown>> | null | undefined): Eta | null {
  const raw = metadata?.[ETA_META];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const startedAt = typeof r.startedAt === "string" ? Date.parse(r.startedAt) : NaN;
  const usualMs = typeof r.usualMs === "number" ? r.usualMs : NaN;
  const longMs = typeof r.longMs === "number" ? r.longMs : NaN;
  if (!Number.isFinite(startedAt) || !(usualMs > 0) || !Number.isFinite(longMs) || longMs < usualMs) return null;
  const n = typeof r.n === "number" && Number.isFinite(r.n) ? Math.max(0, Math.floor(r.n)) : 0;
  const waitedMs = typeof r.waitedMs === "number" && Number.isFinite(r.waitedMs) && r.waitedMs > 0 ? r.waitedMs : 0;
  return { startedAt, usualMs, longMs, n, waitedMs };
}

/** How long the turn has worked, without the time it waited on you. An unknown clock counts as no time, not as "long". */
export const workedMs = (eta: Eta, now: number): number => {
  const ms = now - eta.startedAt - eta.waitedMs;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
};

/**
 * What the card says now: "usual" while the turn is within the long end of what turns like it took,
 * "long" after, and null when there is nothing worth saying (a usual time under half a minute, or
 * a turn that isn't working).
 */
export function etaPhase(eta: Eta | null, working: boolean, now: number): "usual" | "long" | null {
  if (!eta || !working || eta.usualMs < ETA_SHOW_MIN_MS) return null;
  return workedMs(eta, now) <= eta.longMs ? "usual" : "long";
}

/** A usual time as a number and its unit, for the card's words: 45 s, 6 min, 1.5 h. */
export function usualParts(ms: number): { n: number; unit: "s" | "min" | "h" } {
  const s = ms / 1000;
  if (s < 45) return { n: Math.max(5, Math.round(s / 5) * 5), unit: "s" };
  const m = s / 60;
  if (m < 90) return { n: Math.max(1, Math.round(m)), unit: "min" };
  return { n: Math.round((m / 60) * 2) / 2, unit: "h" };
}
