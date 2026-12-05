/**
 * The quota left on the plan that pays for one provider and model, for the composer's meter. Pure, so the
 * glyph and its tests read the same numbers the picker does (healthByProvider over the fleet's quotas).
 */
import { costClass } from "../shared/prices";
import { gatewayOf, healthByProvider, subscriptionOf, type QuotaInfo } from "../shared/router";
import { t } from "./i18n";

/** At or past this share used, the meter turns to the warning colour. */
export const WARN_USED_PCT = 80;

export type PlanQuota = {
  /** "Claude Max": the plan's name as the host reports it, an account's email cut to the part before the @. */
  plan: string;
  leftPct: number;
  usedPct: number;
  /** The window these numbers come from, when it has a name. */
  window: string;
  resetsAt: string | null;
  warn: boolean;
};

export const quotaTone = (usedPct: number): "ok" | "warn" => (usedPct >= WARN_USED_PCT ? "warn" : "ok");

/**
 * The plan behind `provider`/`model`: its tightest window, or the model's own window when that is tighter
 * (a weekly cap on Fable alone). Null when the quota is unknown (no report, a broken source) or nothing
 * is drawn from a plan (a free OpenCode model).
 */
export function planQuota(quotas: readonly QuotaInfo[] | null | undefined, provider: string | null, model: string | null, now: number): PlanQuota | null {
  if (!provider || !quotas?.length || costClass(provider, model) === "free") return null;
  const health = healthByProvider(quotas as QuotaInfo[], now);
  const base = subscriptionOf(provider);
  // The router's own lookup: OpenCode models bill through a gateway ("opencode-go") with its own window.
  const key = health.has(base) ? base : base === "opencode" ? gatewayOf(provider, model) : base;
  // Several accounts can sit behind one plan (a pool). The numbers and the name come from one of them: the source
  // named like the provider when there is one, else the healthiest account (what the router reads a pool as).
  const plan = (quotas as QuotaInfo[]).filter((q) => subscriptionOf(q.sourceId) === key);
  const own = plan.filter((q) => q.sourceId.toLowerCase() === provider.toLowerCase());
  let best: { source: QuotaInfo; h: NonNullable<ReturnType<typeof health.get>> } | null = null;
  for (const source of own.length ? own : plan) {
    const one = healthByProvider([source], now).get(key);
    if (one && !one.problem && (!best || one.remaining > best.h.remaining)) best = { source, h: one };
  }
  if (!best) return null;
  const { source, h } = best;
  const hint = (model ?? "").toLowerCase();
  const scoped = hint ? h.models.find((m) => hint.includes(m.hint)) : undefined;
  const use = scoped && scoped.remaining < h.remaining ? scoped : h;
  const leftPct = Math.max(0, Math.min(100, Math.round(use.remaining * 100)));
  const usedPct = 100 - leftPct;
  return { plan: planName(source, key), leftPct, usedPct, window: use.window, resetsAt: use.resetsAt, warn: quotaTone(usedPct) === "warn" };
}

/** "Claude Max": the source's label and plan, once each; an email becomes its name before the @. */
function planName(source: QuotaInfo, key: string): string {
  const name = source.plan && !source.label.toLowerCase().includes(source.plan.toLowerCase()) ? `${source.label} ${source.plan}` : source.label;
  return name.replace(/([^\s@·()]+)@[^\s·()]+/g, "$1").trim() || key;
}

/** How the clock and the weekday are written: the device's own locale and zone unless a caller says otherwise. */
export type When = { locale?: string; timeZone?: string };

/** "resets 18:00" when the reset is today, "resets Fri 18:00" later; null when there is none or it has passed. */
export function resetText(iso: string | null, now: number, when: When = {}): string | null {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at) || at <= now) return null;
  const { locale, timeZone } = when;
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone });
  const sameDay = date.toLocaleDateString(locale, { timeZone }) === new Date(now).toLocaleDateString(locale, { timeZone });
  return sameDay ? t("resets {time}", { time }) : t("resets {day} {time}", { day: date.toLocaleDateString(locale, { weekday: "short", timeZone }), time });
}

/** "Claude Max: 62% left, resets 18:00": the meter's tooltip and accessibility label. */
export function quotaLabel(q: PlanQuota, now: number, when: When = {}): string {
  const resets = resetText(q.resetsAt, now, when);
  return `${q.plan}: ${t("{pct}% left", { pct: q.leftPct })}${resets ? `, ${resets}` : ""}`;
}
