/**
 * Other accounts and paid credits (1.12 G). Paseo has no call that ties a usage report to a login or
 * says which logins belong together, and Faro never reads a credential, so an "account" is something
 * you name: a provider on this host (say `claude-work` beside `claude`) with a name and a kind, plan
 * or paid credits. Everything below is pure: it reads provider and usage reports Paseo already sent,
 * decides what the limit card may offer and in what order, and prices nothing.
 */
import { billingOf, type Billing } from "./billing";
import { healthByProvider, subscriptionOf, tierOf, vendorOf, type ProviderInfo, type QuotaInfo } from "./router";

export type AccountKind = "plan" | "credits";
export type AccountDef = { provider: string; name: string; kind: AccountKind };
export type AcctPolicy = "ask" | "own" | "never";
export type PaidPolicy = "ask" | "never" | "allowed";
export type Policy = { accounts: AcctPolicy; paid: PaidPolicy };

/** At or under this share left, an account counts as empty: offering it would only stop again. */
export const OUT_AT = 0.02;
export const MAX_ACCOUNTS = 12;
export const NAME_MAX = 40;

/** The accounts in saved settings, cleaned: one per provider, names trimmed, nothing past the limit. */
export function cleanAccounts(value: unknown): AccountDef[] {
  if (!Array.isArray(value)) return [];
  const out: AccountDef[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const provider = typeof r.provider === "string" ? r.provider.trim() : "";
    if (!provider || out.some((a) => a.provider === provider)) continue;
    out.push({ provider, name: typeof r.name === "string" ? r.name.trim().slice(0, NAME_MAX) : "", kind: r.kind === "credits" ? "credits" : "plan" });
    if (out.length >= MAX_ACCOUNTS) break;
  }
  return out;
}

/**
 * Whether a usage source belongs to this provider: its own id, or one with an account suffix
 * ("claude-work:max"). The suffix can have more segments, and a provider id may itself contain a
 * colon, so match the whole prefix rather than the text before the first colon.
 */
export const sourceMatches = (sourceId: string, provider: string): boolean => sourceId === provider || sourceId.startsWith(`${provider}:`);

/** The provider's own label, else its id with the first letter raised. */
const prettify = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1);

export type Balance = { unit: "usd" | "credits" | "requests" | "tokens"; used: number | null; remaining: number | null; limit: number | null };

export type AccountState = AccountDef & {
  /** The plan family it shares with its siblings: "claude", "codex", the provider's own id. */
  family: string;
  vendor: string;
  /** What the user sees: the name they gave, else the provider's label. */
  title: string;
  label: string;
  plan: string | null;
  /** Share of the tightest window left (0 to 1), null when the host reports none. */
  left: number | null;
  window: string | null;
  resetsAt: string | null;
  problem: string | null;
  /** Empty for now: a window at or under OUT_AT. */
  out: boolean;
  balance: Balance | null;
  /** The provider is on this host and switched on. */
  present: boolean;
};

/** One account as the host's providers and usage reports show it. */
export function accountState(def: AccountDef, providers: readonly ProviderInfo[], quotas: readonly QuotaInfo[], now: number): AccountState {
  const family = subscriptionOf(def.provider);
  const info = providers.find((p) => p.provider === def.provider);
  const mine = quotas.filter((q) => sourceMatches(q.sourceId, def.provider));
  const health = healthByProvider(mine as QuotaInfo[], now).get(family) ?? null;
  const left = health && !health.problem ? health.remaining : null;
  const money = mine.flatMap((q) => q.balances ?? []).find((b) => b.unit === "usd") ?? mine.flatMap((q) => q.balances ?? [])[0] ?? null;
  return {
    ...def,
    family,
    vendor: vendorOf(def.provider, null),
    title: def.name || info?.label || prettify(def.provider),
    label: info?.label ?? prettify(def.provider),
    plan: mine.find((q) => q.plan)?.plan ?? null,
    left,
    window: health && !health.problem ? health.window : null,
    resetsAt: health && !health.problem ? health.resetsAt : null,
    problem: health?.problem ?? null,
    out: left != null && left <= OUT_AT,
    balance: money ? { unit: money.unit, used: money.used, remaining: money.remaining, limit: money.limit } : null,
    present: !!info && info.enabled,
  };
}

export type Candidate = { provider: string; label: string; family: string; plan: string | null; left: number | null };

/**
 * Providers that could be a second login of one plan: those that share a family with another enabled
 * provider on the host (`claude` and `claude-work`), not named as accounts yet. A host with one
 * provider per vendor has none, and the settings say so.
 */
export function candidatesOf(providers: readonly ProviderInfo[], quotas: readonly QuotaInfo[], defs: readonly AccountDef[], now: number): Candidate[] {
  const enabled = providers.filter((p) => p.enabled);
  const per = new Map<string, number>();
  for (const p of enabled) per.set(subscriptionOf(p.provider), (per.get(subscriptionOf(p.provider)) ?? 0) + 1);
  return enabled
    .filter((p) => (per.get(subscriptionOf(p.provider)) ?? 0) > 1 && !defs.some((d) => d.provider === p.provider))
    .map((p) => {
      const s = accountState({ provider: p.provider, name: "", kind: "plan" }, providers, quotas, now);
      return { provider: p.provider, label: p.label, family: s.family, plan: s.plan, left: s.left };
    });
}

/** The model an account would run: the same one when its provider has it, else that provider's default. */
export function modelFor(
  providers: readonly ProviderInfo[],
  provider: string,
  model: string | null,
  thinking: string | null,
): { model: string | null; label: string | null; same: boolean; thinking: string | null } {
  const info = providers.find((p) => p.provider === provider);
  const usable = (info?.models ?? []).filter((m) => m.selectable !== false);
  const bare = (model ?? "").split("/").pop() ?? "";
  const same = bare ? usable.find((m) => m.id === bare || m.id === model) : undefined;
  const pick = same ?? usable.find((m) => m.isDefault) ?? usable[0] ?? null;
  if (!pick) return { model: null, label: null, same: false, thinking: null };
  const keep = thinking && pick.thinking.includes(thinking) ? thinking : (pick.defaultThinking ?? null);
  return { model: pick.id, label: pick.label, same: !!same, thinking: keep };
}

export type AccountLane = {
  provider: string;
  /** Provider and model, the way Paseo starts an agent: "claude-work/claude-sonnet-5-5". */
  key: string;
  name: string;
  kind: AccountKind;
  model: string | null;
  modelLabel: string | null;
  /** The same model as the thread has now. */
  same: boolean;
  thinking: string | null;
  left: number | null;
  resetsAt: string | null;
  balance: Balance | null;
  billing: Billing | null;
};

export type LimitLanes = {
  family: string;
  policy: Policy;
  /** Your other plan account of the same vendor with quota, when the setting allows moving to it. */
  account: AccountLane | null;
  /** Paid credits of the same vendor, when the setting doesn't forbid them. Never chosen without your word. */
  paid: AccountLane | null;
  /** Every account of the family, the stopped thread's own included, for the card's Details. */
  accounts: AccountState[];
};

function laneOf(state: AccountState, providers: readonly ProviderInfo[], model: string | null, thinking: string | null): AccountLane | null {
  const m = modelFor(providers, state.provider, model, thinking);
  if (!m.model) return null;
  const tier = tierOf(m.model, m.label ?? "");
  // A credits account bills per token whatever the CLI is; a plan account is what its provider says.
  const billing: Billing | null = state.kind === "credits" ? "per-use" : billingOf({ provider: state.provider, model: m.model, modelLabel: m.label, tier });
  return {
    provider: state.provider,
    key: `${state.provider}/${m.model}`,
    name: state.title,
    kind: state.kind,
    model: m.model,
    modelLabel: m.label,
    same: m.same,
    thinking: m.thinking,
    left: state.left,
    resetsAt: state.resetsAt,
    balance: state.balance,
    billing,
  };
}

/**
 * What a stopped thread can continue on inside its own vendor. Accounts are tried best quota first; an
 * account that is out, signed out or missing from the host is never offered. With no accounts named,
 * both lanes are null and the limit card stays what it was.
 */
export function limitLanes(input: {
  agentProvider: string;
  agentModel: string | null;
  thinking?: string | null;
  defs: readonly AccountDef[];
  providers: readonly ProviderInfo[];
  quotas: readonly QuotaInfo[];
  policy: Policy;
  now: number;
}): LimitLanes {
  const family = subscriptionOf(input.agentProvider);
  const accounts = input.defs.filter((d) => subscriptionOf(d.provider) === family).map((d) => accountState(d, input.providers, input.quotas, input.now));
  const thinking = input.thinking ?? null;
  const usable = (a: AccountState) => a.present && !a.problem && !a.out && a.provider !== input.agentProvider;
  const byLeft = (a: AccountState, b: AccountState) => (b.left ?? 0.5) - (a.left ?? 0.5);
  let account: AccountLane | null = null;
  if (input.policy.accounts !== "never") {
    for (const s of accounts.filter((a) => a.kind === "plan" && usable(a)).sort(byLeft)) {
      account = laneOf(s, input.providers, input.agentModel, thinking);
      if (account) break;
    }
  }
  let paid: AccountLane | null = null;
  if (input.policy.paid !== "never") {
    // A balance known to be spent is not offered either; an unknown one is left to the provider to refuse.
    for (const s of accounts.filter((a) => a.kind === "credits" && usable(a) && !(a.balance?.remaining != null && a.balance.remaining <= 0))) {
      paid = laneOf(s, input.providers, input.agentModel, thinking);
      if (paid) break;
    }
  }
  return { family, policy: input.policy, account, paid, accounts };
}

/**
 * Whether a limit may be answered with no one asked: another account when "On their own", paid credits
 * when "Allowed" and nothing else is left. `autoOk` says whether the thread may move without you at all
 * (council seats, arena candidates and pinned threads never do). Paid credits additionally need the
 * unattended hand-off to be on, so no thread is switched to money by one setting alone.
 */
export function unattendedLane(lanes: LimitLanes, vendorAvailable: boolean, autoOk: { accounts: boolean; paid: boolean }): "account" | "paid" | null {
  if (lanes.policy.accounts === "own" && lanes.account && autoOk.accounts) return "account";
  // Paid credits are the last resort: another account with quota, even one that needs a tap, is
  // still a free way out, and Faro must not spend money while it exists.
  if (lanes.policy.paid === "allowed" && lanes.paid && !lanes.account && !vendorAvailable && autoOk.paid) return "paid";
  return null;
}

/** Why a lane may not be used right now, in English, or null when it may. Used by the server before it moves anything. */
export function laneRefusal(lanes: LimitLanes, which: "account" | "paid", confirmed: boolean): string | null {
  if (which === "account") {
    if (lanes.policy.accounts === "never") return "Other accounts are off in Settings.";
    return lanes.account ? null : "No other account has quota.";
  }
  if (lanes.policy.paid === "never") return "Paid credits are off in Settings.";
  if (!lanes.paid) return "No paid credits are set up for this vendor.";
  if (lanes.policy.paid === "ask" && !confirmed) return "Paid credits need your tap first.";
  return null;
}

/** What a quota line says about an account, as data the client translates. */
export type AccountNote =
  | { kind: "left"; pct: number }
  | { kind: "empty"; resetsAt: string | null }
  | { kind: "balance"; unit: Balance["unit"]; remaining: number | null; limit: number | null }
  | { kind: "problem"; text: string }
  | { kind: "none" };

export function accountNote(a: AccountState): AccountNote {
  if (a.problem) return { kind: "problem", text: a.problem };
  if (a.out) return { kind: "empty", resetsAt: a.resetsAt };
  if (a.kind === "credits" && a.balance && (a.balance.remaining != null || a.balance.limit != null)) return { kind: "balance", unit: a.balance.unit, remaining: a.balance.remaining, limit: a.balance.limit };
  if (a.left != null) return { kind: "left", pct: Math.round(a.left * 100) };
  return { kind: "none" };
}

/**
 * A time as the clock reads it ("16:20"), with the weekday when it is a day or more away, so "empty
 * until Fri 09:00" can't be mistaken for later today. `locale` and `timeZone` are for tests.
 */
export function clockAt(iso: string | null | undefined, now: number = Date.now(), zone: { locale?: string; timeZone?: string } = {}): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const d = new Date(at);
  const opts = zone.timeZone ? { timeZone: zone.timeZone } : {};
  const hhmm = d.toLocaleTimeString(zone.locale ?? [], { hour: "2-digit", minute: "2-digit", ...opts });
  return Math.abs(at - now) < 20 * 3600_000 ? hhmm : `${d.toLocaleDateString(zone.locale ?? [], { weekday: "short", ...opts })} ${hhmm}`;
}

/** A money or credit figure the way a balance shows it: "$1.40", "1,200 credits". No rates, only what the source reported. */
export function formatBalance(unit: Balance["unit"], value: number | null): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (unit === "usd") return `$${value >= 100 ? Math.round(value).toLocaleString("en-US") : value.toFixed(2)}`;
  const n = Math.round(value).toLocaleString("en-US");
  return unit === "credits" ? `${n} credits` : unit === "requests" ? `${n} requests` : `${n} tokens`;
}
