/**
 * Quota harvest ("Someday"), the arithmetic. A subscription's window that resets soon with plenty
 * left is quota you already paid for and are about to lose. Faro keeps a list of small tasks for
 * "when there's spare capacity" and, with the setting on, starts the oldest one in its own worktree
 * on that subscription. This file decides when a window is worth using, which model may take the
 * work, which task goes next and how many runs are allowed. It reads no clock and starts nothing;
 * `server/harvest.ts` does that.
 *
 * It is conservative on purpose: a window must be about to reset, the longer windows of the same
 * subscription must keep a margin after the run, and only a model your plan already includes is
 * ever picked (never one billed per use or on extra credits).
 */
import { billingOf, type Billing } from "./billing";
import { normPath } from "./path";
import { classify, subscriptionOf, type Pick as RoutePick, type QuotaInfo } from "./router";
import { redactSecrets } from "./redact";

// ── Tasks ─────────────────────────────────────────────────────────────────────────────────────

export const SOMEDAY_KINDS = ["build", "explore", "review", "debug", "quick"] as const;
export type SomedayKind = (typeof SOMEDAY_KINDS)[number];

/** What a finished run came to, in the words the digest and the list use. */
export type Verdict = "no change" | "check passes" | "check fails" | "no check" | "failed" | "stopped";

export type SomedayRun = {
  at: string;
  agentId: string;
  /** "Claude · Sonnet 5.5 · medium": the lane it ran on. */
  lane: string;
  /** Started by the quota (true) or by your tap on Run now (false). Only the first counts against the daily cap. */
  auto: boolean;
  /** The window it used, as the usage report labels it. Null for a tap. */
  window: string | null;
  /** The subscription it runs on ("claude"), so the caps know which plan a run holds. */
  plan?: string;
  verdict?: Verdict;
  commits?: number;
  dirty?: number;
};

export type SomedayTask = {
  id: string;
  text: string;
  cwd: string;
  kind: SomedayKind;
  addedAt: string;
  /** The last start that failed (no project, no quota): the task waits two hours before the next try. */
  triedAt?: string;
  error?: string;
  runs: SomedayRun[];
};

export const MAX_WAITING = 100;
export const MAX_DONE = 30;
export const TEXT_MAX = 4000;
/** A task whose start failed waits this long before it is tried again. */
export const RETRY_MS = 2 * 3_600_000;

const VERDICTS: readonly string[] = ["no change", "check passes", "check fails", "no check", "failed", "stopped"];
const isoOr = (raw: unknown): string | null => (typeof raw === "string" && Number.isFinite(Date.parse(raw)) ? raw : null);

/** A kind for a task typed in words: the router's guess, folded into the five a Someday task can have. */
export function kindFor(text: string): SomedayKind {
  const kind = classify(text);
  return kind === "plan" ? "explore" : kind === "ui" ? "build" : kind;
}

function readRun(raw: unknown): SomedayRun | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const at = isoOr(r.at);
  if (!at || typeof r.agentId !== "string" || !r.agentId) return null;
  const verdict = typeof r.verdict === "string" && VERDICTS.includes(r.verdict) ? (r.verdict as Verdict) : undefined;
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined);
  return {
    at,
    agentId: r.agentId,
    lane: typeof r.lane === "string" ? r.lane.slice(0, 120) : "",
    auto: r.auto !== false,
    window: typeof r.window === "string" ? r.window.slice(0, 80) : null,
    ...(typeof r.plan === "string" && r.plan ? { plan: r.plan.slice(0, 40) } : {}),
    ...(verdict ? { verdict } : {}),
    ...(count(r.commits) !== undefined ? { commits: count(r.commits)! } : {}),
    ...(count(r.dirty) !== undefined ? { dirty: count(r.dirty)! } : {}),
  };
}

/** A task as the file holds it, or null for a line that isn't one. Written by 1.13 only, but read defensively. */
export function readTask(raw: unknown): SomedayTask | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const addedAt = isoOr(r.addedAt);
  // The file is Faro's own, but it is on disk: a secret written by an older version or by hand must
  // not reach a model through the task's prompt.
  const text = typeof r.text === "string" ? redactSecrets(r.text.trim()).slice(0, TEXT_MAX) : "";
  if (typeof r.id !== "string" || !r.id || !text || typeof r.cwd !== "string" || !addedAt) return null;
  const kind = (SOMEDAY_KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as SomedayKind) : kindFor(text);
  const triedAt = isoOr(r.triedAt);
  return {
    id: r.id,
    text,
    cwd: r.cwd,
    kind,
    addedAt,
    ...(triedAt ? { triedAt } : {}),
    ...(typeof r.error === "string" && r.error ? { error: redactSecrets(r.error).slice(0, 300) } : {}),
    runs: (Array.isArray(r.runs) ? r.runs : []).map(readRun).filter((x): x is SomedayRun => !!x).slice(-5),
  };
}

/**
 * The task that goes next: the oldest one that has a folder, skipping one whose start failed less
 * than two hours ago. Null when nothing is ready.
 */
export function nextTask<T extends { addedAt: string; cwd: string; triedAt?: string | undefined }>(list: readonly T[], now: number): T | null {
  let best: T | null = null;
  for (const task of list) {
    if (!task.cwd.trim()) continue;
    const tried = task.triedAt ? Date.parse(task.triedAt) : NaN;
    if (Number.isFinite(tried) && now - tried < RETRY_MS) continue;
    if (!best || task.addedAt < best.addedAt) best = task;
  }
  return best;
}

// ── Windows ───────────────────────────────────────────────────────────────────────────────────

type Win = QuotaInfo["windows"][number];

/** A window that counts for some models only (a weekly cap on one model): the router's own rule. */
const MODEL_WINDOW = /model[_-]/i;
export const isModelWindow = (w: Pick<Win, "id">): boolean => MODEL_WINDOW.test(w.id);

export type HarvestOpts = {
  /** A window counts when it resets within this many minutes (default 90). */
  minutes?: number;
  /** ...and has at least this share left (default 30). */
  minLeft?: number;
  /** The route reserve setting; the longer windows keep at least the larger of this and 35 %. */
  reserve?: number;
  /** What a run is assumed to cost each longer window, in points (default 10). Generous on purpose. */
  costPct?: number;
};

export const DEFAULTS = { minutes: 90, minLeft: 30, reserve: 10, costPct: 10 } as const;
/** The longer windows keep at least this share after a run, whatever the route reserve says. */
export const KEEP_FLOOR = 35;
/** A window about to reset in less than this is not worth starting for: most of a run would land in the next one. */
export const MIN_LEAD_MIN = 5;

export const floorOf = (opts: HarvestOpts = {}): number => Math.max(opts.reserve ?? DEFAULTS.reserve, KEEP_FLOOR);

/** "5-hour window", "weekly window", "daily window", "monthly window", or the report's own label. */
export function windowName(w: Pick<Win, "id" | "label"> & { durationSeconds?: number | null }): string {
  const d = w.durationSeconds ?? 0;
  if (d > 0) {
    if (d >= 25 * 86_400) return "monthly window";
    if (d >= 5 * 86_400) return "weekly window";
    if (d >= 20 * 3600 && d <= 28 * 3600) return "daily window";
    if (d < 20 * 3600) return `${Math.max(1, Math.round(d / 3600))}-hour window`;
  }
  const text = `${w.id} ${w.label}`;
  if (/week|seman/i.test(text)) return "weekly window";
  if (/\bmonth|\bmes\b/i.test(text)) return "monthly window";
  if (/\bday|d[ií]a|daily/i.test(text)) return "daily window";
  if (/5.?h|five.?hour|session|sesi[oó]n/i.test(text)) return "5-hour window";
  return w.label || w.id;
}

/** How a window reads inside a sentence: "the week", "the 5-hour window". */
export function windowShort(name: string): string {
  return name === "weekly window" ? "the week" : name === "monthly window" ? "the month" : name === "daily window" ? "the day" : `the ${name}`;
}

/** "40 min", "1 h 20 min", "2 h". */
export function span(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const rest = m % 60;
  return rest ? `${Math.floor(m / 60)} h ${rest} min` : `${Math.floor(m / 60)} h`;
}

const cap = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

// ── Which subscriptions are worth harvesting ──────────────────────────────────────────────────

/** Another window of the same subscription, and what it would have left after the run. */
export type Other = {
  name: string;
  short: string;
  /** What it has now, or null when the report doesn't say. */
  left: number | null;
  /** What it keeps after the assumed cost (a window that resets earlier is judged on what it has now). */
  keeps: number | null;
  /** The least it must keep. */
  need: number;
  ok: boolean;
  /** It resets before the window being used: it has to have room to run in, not a margin to keep. */
  earlier: boolean;
};

export type Assessment = {
  /** "claude", "codex": the plan, as `subscriptionOf` names it. */
  subscription: string;
  /** What the usage report calls it ("Claude"). */
  plan: string;
  ok: boolean;
  /** The window that is about to reset, the one a run would use. */
  reset: { id: string; label: string; name: string; minutes: number; left: number; resetsAt: string };
  others: Other[];
  /** One plain sentence: why it would be harvested, or why not. */
  reason: string;
};

const pct = (n: number) => `${Math.round(n)} %`;
const resetIn = (w: Win, now: number): number | null => {
  const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  return Number.isFinite(at) ? (at - now) / 60_000 : null;
};

/** One source of one subscription: its best window to use, or null when no window is about to reset with enough left. */
function assessSource(q: QuotaInfo, now: number, opts: Required<HarvestOpts>): Assessment | null {
  const floor = Math.max(opts.reserve, KEEP_FLOOR);
  const usable = q.windows.filter((w) => !isModelWindow(w));
  const candidates = usable
    .map((w) => ({ w, minutes: resetIn(w, now) }))
    .filter((x): x is { w: Win; minutes: number } => x.minutes !== null && x.minutes >= MIN_LEAD_MIN && x.minutes <= opts.minutes && x.w.remainingPct != null && x.w.remainingPct >= opts.minLeft)
    .sort((a, b) => a.minutes - b.minutes);
  let blocked: Assessment | null = null;
  for (const { w, minutes } of candidates) {
    const name = windowName(w);
    const others: Other[] = usable
      .filter((o) => o !== w)
      .map((o) => {
        const m = resetIn(o, now);
        // A window with no reset time can't be shown to end first: it counts as a longer one.
        const earlier = m !== null && m < minutes;
        const left = o.remainingPct ?? null;
        const need = earlier ? opts.minLeft : floor;
        const keeps = left === null ? null : earlier ? left : left - opts.costPct;
        const oname = windowName(o);
        return { name: oname, short: windowShort(oname), left, keeps, need, ok: keeps !== null && keeps >= need, earlier };
      })
      .sort((a, b) => Number(a.earlier) - Number(b.earlier));
    const bad = others.find((o) => !o.ok);
    const head = `${cap(name)} resets in ${span(minutes)} with ${pct(w.remainingPct!)} left`;
    const reason = !bad
      ? `${head}${others.filter((o) => !o.earlier).length ? `; ${others.filter((o) => !o.earlier).map((o) => `${o.short} would keep ${pct(o.keeps!)}`).join(", ")}` : ""}`
      : bad.keeps === null
        ? `${head}, but how much is left of ${bad.short} isn't reported`
        : bad.earlier
          ? `${head}, but ${bad.short} has only ${pct(bad.left!)} left to run in`
          : `${head}, but ${bad.short} would drop to ${pct(bad.keeps)}; Faro keeps at least ${pct(bad.need)}`;
    const assessment: Assessment = {
      subscription: subscriptionOf(q.sourceId),
      plan: q.label,
      ok: !bad,
      reset: { id: w.id, label: w.label, name, minutes: Math.round(minutes), left: Math.round(w.remainingPct!), resetsAt: w.resetsAt! },
      others,
      reason,
    };
    if (assessment.ok) return assessment;
    blocked ??= assessment;
  }
  return blocked;
}

/**
 * Every subscription with a window about to reset and what it comes to: harvestable, or held back
 * with the reason. A subscription with nothing about to reset is left out, since there is nothing
 * to say. Sources that aren't available, or report a problem, are never harvestable. With several
 * sources for one subscription (pooled accounts) every one must qualify, because a run can land on
 * any of them. Soonest reset first.
 */
export function assess(quotas: readonly QuotaInfo[], now: number, opts: HarvestOpts = {}): Assessment[] {
  const o: Required<HarvestOpts> = { minutes: opts.minutes ?? DEFAULTS.minutes, minLeft: opts.minLeft ?? DEFAULTS.minLeft, reserve: opts.reserve ?? DEFAULTS.reserve, costPct: opts.costPct ?? DEFAULTS.costPct };
  const bySub = new Map<string, Array<Assessment | null>>();
  for (const q of quotas) {
    if (q.status !== "available" || q.problem) continue;
    const sub = subscriptionOf(q.sourceId);
    bySub.set(sub, [...(bySub.get(sub) ?? []), assessSource(q, now, o)]);
  }
  const out: Assessment[] = [];
  for (const sources of bySub.values()) {
    if (sources.some((s) => s === null)) continue;
    const found = sources as Assessment[];
    out.push(found.find((s) => !s.ok) ?? found.slice().sort((a, b) => a.reset.minutes - b.reset.minutes)[0]!);
  }
  return out.sort((a, b) => a.reset.minutes - b.reset.minutes);
}

/** The subscriptions to harvest now, soonest reset first. */
export function harvestable(quotas: readonly QuotaInfo[], now: number, opts: HarvestOpts = {}): Assessment[] {
  return assess(quotas, now, opts).filter((a) => a.ok);
}

// ── Which model ───────────────────────────────────────────────────────────────────────────────

/** Only a model the plan already includes: never per use, never on extra credits, never one whose charge can't be told. */
export const includedBilling = (b: Billing | null): boolean => b === "plan" || b === "go";

/**
 * The best routed lane on `subscription` (any subscription for a tap) that your plan includes, or
 * null. A lane whose own tightest window (a cap on one model, say) would fall under the margin is
 * skipped, unless that tightest window is the one being used.
 */
export function pickLane(route: { ranked: readonly RoutePick[] }, subscription: string | null, opts: { window?: string | null; floor?: number; costPct?: number } = {}): RoutePick | null {
  for (const p of route.ranked) {
    // Ranked best first, so everything below this has no quota either.
    if (p.score <= -5) break;
    if (subscription && subscriptionOf(p.lane.provider) !== subscription) continue;
    if (!includedBilling(billingOf(p.lane))) continue;
    const q = p.quota;
    if (opts.floor !== undefined && q && q.window !== opts.window && q.remaining * 100 - (opts.costPct ?? DEFAULTS.costPct) < opts.floor) continue;
    return p;
  }
  return null;
}

// ── Caps ──────────────────────────────────────────────────────────────────────────────────────

/** At most this many harvest runs at once, across subscriptions. One per subscription. */
export const MAX_RUNNING = 2;
export const DAY_MS = 24 * 3_600_000;
/** A run still open after this long is stuck (waiting on a permission, say): it stops counting against the caps. */
export const STALE_RUN_MS = 6 * 3_600_000;

/** How many of these start times fall in the last 24 hours. */
export function startsWithin(starts: readonly string[], now: number, ms = DAY_MS): number {
  return starts.filter((at) => {
    const t = Date.parse(at);
    return Number.isFinite(t) && now - t < ms && t <= now + 60_000;
  }).length;
}

/** Why a run may not start now, or null when it may. `running` counts runs per subscription. */
export function capReason(subscription: string, load: { running: Readonly<Record<string, number>>; startsToday: number }, daily: number): string | null {
  if (load.startsToday >= daily) return `The daily cap of ${daily} runs is used.`;
  const total = Object.values(load.running).reduce((a, b) => a + b, 0);
  if (total >= MAX_RUNNING) return `${MAX_RUNNING} harvest runs are already working.`;
  if ((load.running[subscription] ?? 0) >= 1) return "A run is already working on this plan.";
  return null;
}

// ── What it says to the agent ─────────────────────────────────────────────────────────────────

export function harvestPrompt(text: string, auto: boolean): string {
  return [
    auto
      ? "Someday task. You run unattended in your own worktree; nobody is watching. Faro started you because this plan has quota that resets soon and would otherwise go unused."
      : "Someday task. You run unattended in your own worktree; nobody is watching. It was started from the Someday list.",
    "",
    text.trim(),
    "",
    "If there is nothing worth changing, change nothing and say so in one line.",
    "If you change code, run the project check, and commit on this branch with a clear message once it passes. Never push.",
  ].join("\n");
}

/** What a finished run left, as the check and git saw it. */
export function verdictOf(found: { commits: number; dirty: number }, check: { command: string | null; ok: boolean } | null): Verdict {
  if (!found.commits && !found.dirty) return "no change";
  return !check?.command ? "no check" : check.ok ? "check passes" : "check fails";
}
