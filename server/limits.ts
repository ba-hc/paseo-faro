import type { PaseoApi } from "./paseo";
import { billingOf, costsExtra, type Billing } from "../shared/billing";
import { BYPASS_MODES, DELEGATION_KIND, HANDOFF_TO_META, LABEL_ROLE, LIMIT_KIND, LIMIT_META, LIMIT_OPEN_META, ROUTE_META, type FaroValues } from "../shared/contracts";
import { KIND_LABEL, classify, laneLabel, pickConfig, readQuota, vendorOf, type QuotaInfo, type RouteRequest, type TaskKind } from "../shared/router";
import { costClass, freeTwins, isFreeTwin } from "../shared/prices";
import { retryAfterMs } from "../shared/retry-after";
import { DELEGATED_BY, exhaustKeyFor, markExhausted, modeBaseOf, providerBase, readFleet, routeMeta, routeNow } from "./fleet";
import { gitSummary } from "./git";
import { firstRequest, latestExchange } from "./timeline";

/**
 * Provider errors that mean "this subscription is out of quota for now". Strong phrases are enough
 * on their own; weak ones (a bare 429, "quota", "try again in") need a second weak one, so a
 * project's own error that merely mentions a quota or prints a 429 isn't taken for the provider's.
 */
const STRONG =
  /usage.?limit|rate.?limit(?:ed)?\b|too many requests|limit (?:reached|exceeded)|you(?:'ve| have) (?:hit|reached) (?:your|the)|out of (?:credits|usage)|insufficient_quota|exceeded your (?:current )?quota|quota (?:exceeded|exhausted|reached) for|(?:limit|quota) (?:is |has been )?used up/i;
const WEAK = [/\b429\b/, /\bquota\b/i, /try again (?:at|in)\b/i, /resets? (?:at|in)\b/i];
/** Error text from code under test, not from the provider. */
const PROJECT = /QuotaExceededError|DOMException|localStorage|sessionStorage|IndexedDB|AssertionError|expect(?:ed)?\(|\bat \S+ \(\S+:\d+:\d+\)/;

export function isLimitError(message: string | null | undefined): boolean {
  if (!message || PROJECT.test(message)) return false;
  if (STRONG.test(message)) return true;
  return WEAK.filter((re) => re.test(message)).length >= 2;
}

/**
 * Where a thread that hit a quota limit goes next (1.23): an OpenCode model with a free twin goes
 * to the twin (same model, $0, no other gateway's quota); anything else to another vendor.
 */
export function fallbackAsk(provider: string, model: string | null, vendor: string, base?: string | null): Pick<RouteRequest, "twinOf" | "avoidVendors"> {
  const cls = costClass(provider, model, base);
  if (model && cls !== "free" && cls !== "plan" && freeTwins(model).length) return { twinOf: model };
  return { avoidVendors: [vendor] };
}

/** A timestamp from a reset string, or null when it doesn't parse. */
export function resetTime(resetsAt: string | null | undefined): number | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  return Number.isFinite(at) ? at : null;
}

type AgentLike = {
  id: string;
  workspaceId: string | null;
  cwd: string;
  provider: string;
  title: string | null;
  metadata: Record<string, unknown>;
  model?: string | null;
  parentAgentId?: string | null;
  labels?: Record<string, string> | null;
  modeId?: string | null;
  thinking?: string | null;
  status?: string;
};

/**
 * A quota window and a vendor outage are two episodes over one agent: each owns a timer and a mark,
 * and each sends the same "continue" when it ends. Only one may own an agent at a time, or a limit
 * card and an outage retry would both send a turn. The later episode claims the agent and clears the
 * other's timer and metadata.
 */
type EpisodeSibling = {
  /** Whether this module has a pending timer or a mark on the agent. */
  present: (agentId: string, metadata: Readonly<Record<string, unknown>> | null | undefined) => boolean;
  /** Drops its timer and its mark. */
  clear: (paseo: PaseoApi, agentId: string) => Promise<void> | void;
};

const episodeOwners = new Map<string, string>();
const episodeSiblings = new Map<string, EpisodeSibling>();

export function registerEpisodeSibling(name: string, sibling: EpisodeSibling): void {
  episodeSiblings.set(name, sibling);
}

/** Whether this module is still the one deciding what happens to the agent. */
export function holdsEpisode(name: string, agentId: string): boolean {
  return episodeOwners.get(agentId) === name;
}

export function releaseEpisode(name: string, agentId: string): void {
  if (episodeOwners.get(agentId) === name) episodeOwners.delete(agentId);
}

export function releaseEpisodes(name: string): void {
  for (const [agentId, owner] of episodeOwners) if (owner === name) episodeOwners.delete(agentId);
}

/** Another module claimed the agent after this one started. */
export function claimedByOther(name: string, agentId: string): boolean {
  const owner = episodeOwners.get(agentId);
  return !!owner && owner !== name;
}

/**
 * Claims the agent for one module, clearing a sibling's pending timer and mark first. The claim is
 * transient: callers release it when their decision is made, and the timer/mark that remains is the
 * episode's lasting state. A concurrent claim by either module makes `holdsEpisode` false, so the
 * loser stops before it schedules a second resume.
 */
export async function claimEpisode(
  name: string,
  paseo: PaseoApi,
  agentId: string,
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): Promise<void> {
  episodeOwners.set(agentId, name);
  for (const [other, sibling] of episodeSiblings) {
    if (other === name || !sibling.present(agentId, metadata)) continue;
    try {
      await sibling.clear(paseo, agentId);
    } catch (error) {
      console.error(`Faro: ${other} episode:`, error);
    }
  }
}

/**
 * Threads whose hand-off is being created. The vendor hand-off and the same-vendor account
 * continuation share it: a card tap and an automatic move must not start the task twice.
 */
const moving = new Set<string>();

export function beginMove(agentId: string): () => void {
  if (moving.has(agentId)) throw new Error("That thread is already being handed off.");
  moving.add(agentId);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    moving.delete(agentId);
  };
}

export function moveInProgress(agentId: string): boolean {
  return moving.has(agentId);
}

export function releaseMoves(): void {
  moving.clear();
}

/**
 * Whether the autoHandoff setting lets Faro move this agent to another vendor without asking.
 * "subagents" covers delegated and child agents; council seats and arena candidates never move,
 * since their vendor is the point of them.
 */
export function autoHandoffFor(mode: FaroValues["autoHandoff"] | undefined, agent: AgentLike, pinned = false): boolean {
  if (!mode || mode === "off" || pinned) return false;
  const role = agent.metadata["faro.role"];
  if (role === "council" || role === "council-chair" || role === "judge") return false;
  if (mode === "all") return true;
  return typeof agent.metadata[DELEGATED_BY] === "string" || !!agent.parentAgentId;
}

/**
 * Phrases that say the quota itself is gone, not that a request was refused for now. Only believed
 * on their own when the usage reports have nothing to say about the provider. OpenCode Go's own
 * words are "Your OpenCode Go limit is used up" (2.0.2: before, Faro took them for no limit at all).
 */
const QUOTA_GONE =
  /usage.?limit|limit (?:reached|exceeded)|you(?:'ve| have) (?:hit|reached) (?:your|the)|out of (?:credits|usage)|insufficient_quota|exceeded your (?:current )?quota|quota (?:exceeded|exhausted|reached) for|(?:limit|quota) (?:is |has been )?used up/i;

/**
 * Whether a limit error says the quota itself is gone, not a passing rate limit. A swarm's planner
 * moves to another lane on it at once, instead of waiting out cooldowns on a gateway that stays shut
 * until its reset (2.0.2).
 */
export function quotaGone(message: string | null | undefined): boolean {
  return !!message && isLimitError(message) && QUOTA_GONE.test(message) && !/rate.?limit/i.test(message);
}

/** When Faro tries again after a passing rate limit that names no delay. */
const RATE_RETRY_MS = 2 * 60_000;
const RATE_RETRY_MIN_MS = 10_000;
const RATE_RETRY_MAX_MS = 60 * 60_000;
/** Passing rate limits in a row on one thread before Faro stops calling them passing. */
const MAX_RATE_RETRIES = 3;
/** What a limit that keeps coming back marks the provider out for: it is a guess, so a short one. */
const STUCK_MARK_MS = 30 * 60_000;
/** The resume timer waits this long past a reset; past a passing limit's retry-after, a few seconds. */
const RESET_LEAD_MS = 60_000;
const RATE_LEAD_MS = 5_000;

/**
 * What a limit error means. The quota is out only when the usage reports say the window that stops
 * this provider is spent (shared/router.ts `readQuota`): then it waits for that window's reset.
 * Otherwise it is a rate limit that will pass: it retries after the provider's own delay, or a couple
 * of minutes, and marks nothing: a 429 while the week still has 20% must not bench a vendor for days.
 */
type LimitStop = { kind: "quota"; resetsAt: string | null; until?: number } | { kind: "rate"; retryAt: string };

/** Plugins that already send "continue" after a reset. Faro sending it too would double the turn. */
const RESUMERS: Array<[RegExp, string]> = [[/usage-auto-resume/i, "Usage Auto Resume"]];
let resumerCache: { at: number; name: string | null } | null = null;

/** The name of an enabled plugin that resumes agents on this host, if there is one. */
export async function externalResumer(paseo: PaseoApi): Promise<string | null> {
  if (resumerCache && Date.now() - resumerCache.at < 60_000) return resumerCache.name;
  let name: string | null = null;
  try {
    const { config } = await paseo.config.get();
    if (config.pluginsEnabled !== false) {
      for (const [id, entry] of Object.entries(config.plugins ?? {})) {
        if (entry.enabled === false) continue;
        const hit = RESUMERS.find(([re]) => re.test(id) || re.test(entry.path));
        if (hit) {
          name = hit[1];
          break;
        }
      }
    }
  } catch (error) {
    console.error("Faro: plugin list:", error);
  }
  resumerCache = { at: Date.now(), name };
  return name;
}

function kindOf(agent: AgentLike): TaskKind {
  const stored = agent.metadata[ROUTE_META.kind];
  return typeof stored === "string" && stored in KIND_LABEL ? (stored as TaskKind) : classify(agent.title ?? "");
}

type HandoffContext = { goal: string | null; request: string | null; answer: string | null };

/** The first request (the goal), the latest request when it differs, and the latest answer. */
export async function contextOf(paseo: PaseoApi, agentId: string): Promise<HandoffContext> {
  try {
    // The last two turns for the latest exchange, then the head of the chat for the goal.
    const { request, answer, page } = await latestExchange(paseo, agentId);
    const goal = (await firstRequest(paseo, agentId, page)) ?? request;
    return { goal, request: request && request !== goal ? request : null, answer };
  } catch (error) {
    console.error("Faro: handoff timeline:", error);
    return { goal: null, request: null, answer: null };
  }
}

/** Why a thread moves to another vendor. */
export type HandoffReason = "quota" | "outage";

const WHY: Record<HandoffReason, { prompt: string; route: string }> = {
  quota: { prompt: "ran out of quota mid-task", route: "after the quota ran out" },
  outage: { prompt: "stopped mid-task because its provider's API was down", route: "while its provider was down" },
};

/** The prompt a handoff starts with: the goal, the latest exchange and the files already touched. */
export function handoffPrompt(agent: { title: string | null; id: string; provider: string; cwd: string }, ctx: HandoffContext, files: string[], reason: HandoffReason = "quota"): string {
  return [
    `Handoff: "${agent.title ?? agent.id.slice(0, 8)}" (${agent.provider}) ${WHY[reason].prompt}. Continue in the same folder: ${agent.cwd}`,
    "Check git status and git diff first to see what it left.",
    "",
    "## Original goal",
    ctx.goal?.slice(0, 5000) ?? "(unreadable)",
    ...(ctx.request ? ["", "## Latest request", ctx.request.slice(0, 3000)] : []),
    "",
    "## Its last message",
    ctx.answer?.slice(0, 4000) ?? "(unreadable)",
    ...(files.length ? ["", "## Files it changed (uncommitted)", ...files.slice(0, 40).map((f) => `- ${f}`)] : []),
  ].join("\n");
}

type LimitMark = { resumeAt: string };

function markOf(metadata: Record<string, unknown> | null | undefined): LimitMark | null {
  const raw = metadata?.[LIMIT_META];
  if (!raw || typeof raw !== "object") return null;
  const at = (raw as { resumeAt?: unknown }).resumeAt;
  return typeof at === "string" && resetTime(at) != null ? { resumeAt: at } : null;
}

/**
 * A limit push before it goes out. `workspaceId` is where the work is (the hand-off's new agent
 * lands there too): it picks the project whose level for limits decides the push.
 */
export type LimitNotice = { paseo: PaseoApi; workspaceId: string | null; title: string; body: string; key: string; agentId: string };

/** Timers past ~24 days overflow; a week is plenty for any quota window. */
const MAX_WAIT = 7 * 86400_000;

/**
 * Why a hand-off onto a model that bills extra credits (Fable, Astra, per-token lanes) may not go
 * ahead, in English, or null when it may. Faro never spends money by itself: moving a thread there
 * with no one asked needs the setting Allowed; with a tap it needs the tap on "This spends money"
 * (`confirmed`) when the setting asks; and a setting of never refuses it whoever taps.
 */
export function paidRefusal(billing: Billing | null, policy: "ask" | "never" | "allowed", automatic: boolean, confirmed: boolean): string | null {
  if (!costsExtra(billing)) return null;
  if (policy === "never") return "That model bills extra credits, and paid credits are off in Settings.";
  if (automatic) return policy === "allowed" ? null : "That model bills extra credits. Faro moves a thread onto it by itself only when Paid credits is Allowed.";
  return policy === "ask" && !confirmed ? PAID_NEEDS_TAP : null;
}

/** The one refusal a second tap can answer: the card turns it into "Spend credits: X". */
export const PAID_NEEDS_TAP = "That model bills extra credits. It needs your tap first.";

/** What a hand-off did, for whoever logs it ("Continued on X, because Personal ran out"). */
export type HandoffInfo = { paseo: PaseoApi; from: AgentLike; childId: string; lane: string; reason: HandoffReason; automatic: boolean; promptChars: number };

export class Limits {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Bumped whenever a timer is cleared: a callback that already started must not resume. */
  private epochs = new Map<string, number>();
  /** Metadata writes per agent, in call order: a slow write must not land after the one that supersedes it. */
  private patches = new Map<string, Promise<void>>();
  /** Limit failures being handled for one agent, so two hooks cannot open two cards or two resumes. */
  private handling = new Set<string>();
  /** Passing rate limits in a row per thread; a completed turn ends the run. */
  private rateHits = new Map<string, number>();
  private recovered = false;
  /** Card ids only need to be unique in one daemon run: a counter keeps two in one millisecond apart. */
  private cards = 0;
  private notify: (n: LimitNotice) => Promise<void>;
  /** Called after each hand-off lands; a failure in it never undoes the hand-off. */
  afterHandoff: ((info: HandoffInfo) => void | Promise<void>) | null = null;

  constructor(notify: (n: LimitNotice) => Promise<void>) {
    this.notify = notify;
    registerEpisodeSibling("limits", {
      present: (agentId, metadata) => this.timers.has(agentId) || markOf(metadata) !== null,
      clear: async (paseo, agentId) => {
        this.clearTimer(agentId);
        releaseEpisode("limits", agentId);
        await this.unmark(paseo, agentId);
      },
    });
  }

  /** Called when a turn failed on a quota error. Adds a card, notifies and schedules a resume. */
  async onLimit(paseo: PaseoApi, agent: AgentLike, message: string, values: FaroValues | null, pinned = false): Promise<void> {
    // Two failure hooks for one thread would open two cards and possibly two children.
    if (this.handling.has(agent.id)) return;
    this.handling.add(agent.id);
    try {
      await this.onLimitNow(paseo, agent, message, values, pinned);
    } finally {
      this.handling.delete(agent.id);
    }
  }

  private async onLimitNow(paseo: PaseoApi, agent: AgentLike, message: string, values: FaroValues | null, pinned: boolean): Promise<void> {
    // A new limit makes the previous window's resume moot: a stale timer or mark must not continue this thread.
    this.clearTimer(agent.id);
    await this.unmark(paseo, agent.id);
    // The hook's snapshot has only the turn's fields. The live one says the model and effort to keep,
    // and whether a new turn started while this failure was being handled.
    const current = await this.liveAgent(paseo, agent);
    // A turn that started while the failure was handled is working: show the card, move nothing.
    const busy = current.status === "running" || current.status === "initializing";
    // A vendor outage retry queued for this thread is moot now: this quota window owns it.
    await claimEpisode("limits", paseo, current.id, current.metadata);
    try {
      const vendor = vendorOf(current.provider, current.model ?? null);
      const kind = kindOf(current);
      const stop = await this.stopOf(paseo, current, message);
      // 1.23: the whole gateway (or login) is out, not only this thread: every next route skips its
      // paid lanes. A passing rate limit marks nothing.
      if (stop.kind === "quota") markExhausted(exhaustKeyFor(current.provider, current.model ?? null), stop.until ?? resetTime(stop.resetsAt));
      const resetsAt = stop.kind === "quota" ? stop.resetsAt : stop.retryAt;
      const ask = fallbackAsk(current.provider, current.model ?? null, vendor, providerBase(current.provider));
      const [alternative, resumedBy] = await Promise.all([
        routeNow(paseo, values, { kind, ...ask })
          .then((r) => r.picks[0] ?? null)
          .catch(() => null),
        externalResumer(paseo),
      ]);
      // A newer episode or a turn of yours took over while the reads ran: it decides now.
      if (!holdsEpisode("limits", current.id)) return;
      // With Usage Auto Resume on the host, it sends the "continue" at a quota reset; Faro only
      // offers the hand-off. It knows nothing of a passing rate limit, so Faro retries that itself.
      const auto = !busy && !!values?.autoResume && !!resetsAt && (stop.kind === "rate" || !resumedBy);
      const at = new Date().toISOString();
      // Marked open before the card lands, so the card never reads as settled in between. The local
      // snapshot carries it too: the same-vendor hand-off links its child to this card.
      current.metadata = { ...current.metadata, [LIMIT_OPEN_META]: at };
      await this.patch(paseo, current.id, { [LIMIT_OPEN_META]: at }, "Faro: limit mark:");
      try {
        await paseo.agents.ref(current.id).timeline.append({
          type: "plugin",
          id: `limit-${current.id}-${Date.now()}-${++this.cards}`,
          kind: LIMIT_KIND,
          version: 1,
          data: {
            agentId: current.id,
            provider: current.provider,
            message: message.slice(0, 280),
            resetsAt,
            alternative: alternative && alternative.score > -5 ? laneLabel(alternative) : null,
            autoResume: auto,
            resumedBy: stop.kind === "rate" ? null : resumedBy,
            at,
          },
        });
      } catch (error) {
        console.error("Faro: limit card:", error);
      }
      // Another vendor with quota: avoiding the author's vendor is only a penalty in the router, so its own lane can still top the list.
      // 2.0.1: or the same model's free twin when an OpenCode gateway ran out ("opencode-go" → "opencode"),
      // which shares the vendor by design: before, the auto hand-off never fired for it.
      const vendorAvailable = !!alternative && alternative.score > -5 && (alternative.lane.vendor !== vendor || isFreeTwin(ask.twinOf, alternative.lane.model));
      // Inside its own vendor first (1.12 G): your other account on its own, or paid credits as the
      // last resort when Settings say Allowed. Nothing named, or the setting asks, and it is null.
      // A passing rate limit moves nothing: switching accounts, and least of all spending credits, is for a spent quota.
      if (!busy && stop.kind === "quota") {
        try {
          const { unattendedContinue } = await import("./accounts");
          const same = await unattendedContinue(paseo, current, values, { vendorAvailable, pinned, still: () => holdsEpisode("limits", current.id) });
          if (same) {
            try {
              await this.afterHandoff?.({ paseo, from: current, childId: same.agentId, lane: same.lane, reason: "quota", automatic: true, promptChars: 0 });
            } catch (error) {
              console.error("Faro: handoff log:", error);
            }
            await this.notify({
              paseo,
              workspaceId: current.workspaceId,
              title: `${current.title ?? "An agent"} ran out of quota`,
              body: `Continued on ${same.lane} on its own${same.paid ? " (paid credits, as you allowed)" : ""}.`,
              key: `limit:${current.id}`,
              agentId: same.agentId,
            }).catch(() => undefined);
            return;
          }
        } catch (error) {
          console.error("Faro: same-vendor continue:", error);
          // A card tap or another episode started the move first: it owns the thread now.
          if (moveInProgress(current.id) || !holdsEpisode("limits", current.id)) return;
        }
      }
      // Unattended mode: continue on the other vendor now instead of waiting for the reset.
      // The same-vendor try above may have awaited past a turn of yours: only the owner of the thread moves it.
      if (!busy && stop.kind === "quota" && vendorAvailable && holdsEpisode("limits", current.id) && autoHandoffFor(values?.autoHandoff, current, pinned)) {
        try {
          const moved = await this.handoff(paseo, current, values, true);
          await this.notify({
            paseo,
            workspaceId: current.workspaceId,
            title: `${current.title ?? "An agent"} ran out of quota`,
            body: `Continued on ${moved.lane} on its own.`,
            key: `limit:${current.id}`,
            agentId: moved.agentId,
          }).catch(() => undefined);
          return;
        } catch (error) {
          console.error("Faro: auto handoff:", error);
          if (moveInProgress(current.id) || !holdsEpisode("limits", current.id)) return;
        }
      }
      // A turn of yours started while the hand-offs were tried: its prompt is the newer answer.
      if (!holdsEpisode("limits", current.id)) return;
      if (auto && resetsAt) await this.schedule(paseo, current.id, resetsAt, true, stop.kind === "rate" ? RATE_LEAD_MS : RESET_LEAD_MS);
      const other = alternative ? ` Or continue now on ${laneLabel(alternative)}.` : "";
      await this.notify({
        paseo,
        workspaceId: current.workspaceId,
        title: `${current.title ?? "An agent"} ${stop.kind === "rate" ? "hit a rate limit" : "ran out of quota"}`,
        body:
          stop.kind === "rate" && auto
            ? `Tries again on its own in a few minutes.${other}`
            : auto || (stop.kind === "quota" && resumedBy)
              ? `${resumedBy ? `${resumedBy} resumes it` : "Resumes on its own"} when the quota resets.${other}`
              : alternative
                ? `Continue on ${laneLabel(alternative)}.`
                : "Open it to decide.",
        key: `limit:${current.id}`,
        agentId: current.id,
      }).catch(() => undefined);
    } finally {
      releaseEpisode("limits", current.id);
    }
  }

  /** Reads the usage reports now and decides whether this limit is a spent quota or a rate limit that will pass. */
  private async stopOf(paseo: PaseoApi, agent: AgentLike, message: string): Promise<LimitStop> {
    let quotas: QuotaInfo[] = [];
    try {
      quotas = (await readFleet(paseo, true)).quotas;
    } catch {
      // No usage report: the message alone decides.
    }
    const now = Date.now();
    const read = readQuota(quotas, agent.provider, agent.model ?? null, now, providerBase(agent.provider));
    if (read.state === "spent") return { kind: "quota", resetsAt: read.resetsAt };
    // Nothing reports a window for it: a message that says the quota is gone is believed, a bare 429 is not.
    if (read.state === "unknown" && QUOTA_GONE.test(message) && !/rate.?limit/i.test(message)) return { kind: "quota", resetsAt: null };
    // The same refusal again and again with no turn completing in between is no longer passing.
    const hits = (this.rateHits.get(agent.id) ?? 0) + 1;
    if (this.rateHits.size > 500) this.rateHits.clear();
    this.rateHits.set(agent.id, hits);
    if (hits > MAX_RATE_RETRIES) return { kind: "quota", resetsAt: null, until: now + STUCK_MARK_MS };
    const wait = Math.min(RATE_RETRY_MAX_MS, Math.max(RATE_RETRY_MIN_MS, retryAfterMs(message, now) ?? RATE_RETRY_MS));
    return { kind: "rate", retryAt: new Date(now + wait).toISOString() };
  }

  /** A turn completed: its passing rate limits are over. */
  completed(agentId: string): void {
    this.rateHits.delete(agentId);
  }

  /** The failure hook's snapshot with the live model, effort, mode and status filled in. */
  private async liveAgent(paseo: PaseoApi, agent: AgentLike): Promise<AgentLike> {
    try {
      const snap = (await paseo.agents.ref(agent.id).refresh())?.agent as Record<string, any> | null | undefined;
      if (!snap) return agent;
      return {
        id: agent.id,
        workspaceId: (snap.workspaceId ?? agent.workspaceId) as string | null,
        cwd: (snap.cwd ?? agent.cwd) as string,
        provider: (snap.provider ?? agent.provider) as string,
        title: (snap.title ?? agent.title ?? null) as string | null,
        metadata: (snap.metadata ?? agent.metadata) as Record<string, unknown>,
        model: (snap.model ?? agent.model ?? null) as string | null,
        parentAgentId: (snap.parentAgentId ?? agent.parentAgentId ?? null) as string | null,
        labels: (snap.labels ?? agent.labels ?? null) as Record<string, string> | null,
        modeId: (snap.currentModeId ?? agent.modeId ?? null) as string | null,
        thinking: (snap.thinkingOptionId ?? agent.thinking ?? null) as string | null,
        status: (snap.status ?? agent.status) as string | undefined,
      };
    } catch {
      return agent;
    }
  }

  /**
   * Sends "continue" a minute (`lead`) after the reset. The time is also kept on the agent's
   * metadata, so a daemon restart picks it up again in `recover`. An unparseable time schedules nothing.
   */
  async schedule(paseo: PaseoApi, agentId: string, resetsAt: string, persist = true, lead = RESET_LEAD_MS): Promise<boolean> {
    this.clearTimer(agentId);
    const at = resetTime(resetsAt);
    if (at == null) return false;
    const wait = Math.min(Math.max(0, at - Date.now() + lead), MAX_WAIT);
    const epoch = (this.epochs.get(agentId) ?? 0) + 1;
    this.epochs.set(agentId, epoch);
    const timer = setTimeout(() => {
      // A timer replaced as it fired can still run: never delete or resume from a stale one.
      if (this.timers.get(agentId) !== timer) return;
      if ((this.epochs.get(agentId) ?? 0) !== epoch || claimedByOther("limits", agentId)) return;
      this.timers.delete(agentId);
      void this.resume(paseo, agentId, epoch).catch((error: unknown) => console.error("Faro: auto-resume failed:", error));
    }, wait);
    // A week-long timer must not hold a shutting-down daemon (or a test process) open.
    timer.unref?.();
    this.timers.set(agentId, timer);
    if (persist) await this.patch(paseo, agentId, { [LIMIT_META]: { resumeAt: new Date(at).toISOString() } }, "Faro: auto-resume mark:");
    return true;
  }

  /** The timer fired: send one "continue", unless a turn or another episode took the thread first. */
  private async resume(paseo: PaseoApi, agentId: string, epoch: number): Promise<void> {
    let status: string | undefined;
    try {
      status = ((await paseo.agents.ref(agentId).refresh())?.agent as { status?: string } | undefined)?.status;
    } catch {
      // An old API without refresh: the timer's own guarantees are all there is.
    }
    // A turn started (or the resume was cancelled) while the agent was read: no second continue.
    if ((this.epochs.get(agentId) ?? 0) !== epoch || claimedByOther("limits", agentId)) return;
    if (status === "running" || status === "initializing") {
      await this.unmark(paseo, agentId);
      return;
    }
    await this.unmark(paseo, agentId);
    // The mark's write awaited too: a turn of yours or a card tap may have cancelled the resume meanwhile.
    if ((this.epochs.get(agentId) ?? 0) !== epoch || claimedByOther("limits", agentId)) return;
    await paseo.agents
      .ref(agentId)
      .send("The limit has lifted. Continue exactly where you left off.")
      .catch((error: unknown) => console.error("Faro: auto-resume failed:", error));
  }

  /** After a daemon restart: re-arms every auto-resume still marked on an agent. Runs once. */
  async recover(paseo: PaseoApi): Promise<number> {
    if (this.recovered) return 0;
    this.recovered = true;
    let armed = 0;
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of page.entries) {
          const agent = entry.agent as { id: string; status?: string; metadata?: Record<string, unknown> | null };
          const mark = markOf(agent.metadata);
          if (!mark || this.timers.has(agent.id)) continue;
          // It ran again since: the mark is stale.
          if (agent.status === "running" || agent.status === "initializing") {
            await this.unmark(paseo, agent.id);
            continue;
          }
          await claimEpisode("limits", paseo, agent.id, agent.metadata);
          try {
            // An outage recover may have claimed the same thread while this mark was read: it wins.
            if (!holdsEpisode("limits", agent.id)) continue;
            if (await this.schedule(paseo, agent.id, mark.resumeAt, false)) armed++;
          } finally {
            releaseEpisode("limits", agent.id);
          }
        }
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
    } catch (error) {
      this.recovered = false;
      console.error("Faro: auto-resume recover:", error);
    }
    return armed;
  }

  private clearTimer(agentId: string): boolean {
    const timer = this.timers.get(agentId);
    if (timer) clearTimeout(timer);
    // A callback that already fired may still be awaiting a read: this makes it stand down.
    // Only threads that ever had a resume get an entry: an ordinary turn must not grow this map.
    if (this.epochs.has(agentId)) this.epochs.set(agentId, (this.epochs.get(agentId) ?? 0) + 1);
    return this.timers.delete(agentId);
  }

  /** Writes the limit metadata in call order for one agent, so a slow write can't undo a newer one. */
  private patch(paseo: PaseoApi, agentId: string, patch: Record<string, unknown>, errorLabel?: string): Promise<void> {
    const prev = this.patches.get(agentId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => paseo.agents.ref(agentId).setMetadata(patch as never))
      .catch((error: unknown) => {
        if (errorLabel) console.error(errorLabel, error);
      });
    this.patches.set(agentId, next);
    void next.then(() => {
      if (this.patches.get(agentId) === next) this.patches.delete(agentId);
    });
    return next;
  }

  private async unmark(paseo: PaseoApi, agentId: string): Promise<void> {
    await this.patch(paseo, agentId, { [LIMIT_META]: null });
  }

  /**
   * Stops a pending auto-resume. With `paseo`, also clears the mark a restart would re-arm: that mark
   * can outlive this process (a restart, a cancel before `recover` ran), so the timer alone can't say
   * whether anything is pending.
   */
  cancel(agentId: string, paseo?: PaseoApi | null): boolean {
    const had = this.clearTimer(agentId);
    this.rateHits.delete(agentId);
    releaseEpisode("limits", agentId);
    if (paseo) void this.unmark(paseo, agentId);
    return had;
  }

  /**
   * A new turn started: any pending auto-resume is moot, and an open limit card is settled. Ordinary
   * turns (no timer, no mark, no open card) cost no metadata write.
   */
  turnStarted(paseo: PaseoApi, agent: { id: string; metadata?: Record<string, unknown> | null }): void {
    // Any handler still deciding for this thread now knows a turn of yours came first.
    releaseEpisode("limits", agent.id);
    const had = this.clearTimer(agent.id);
    const marked = markOf(agent.metadata) !== null;
    const open = typeof agent.metadata?.[LIMIT_OPEN_META] === "string";
    if (!had && !marked && !open) return;
    const patch: Record<string, null> = {};
    if (had || marked) patch[LIMIT_META] = null;
    if (open) patch[LIMIT_OPEN_META] = null;
    void this.patch(paseo, agent.id, patch);
  }

  scheduled(agentId: string): boolean {
    return this.timers.has(agentId);
  }

  /**
   * A limit card's button: stop the auto-resume, resume now, or hand the thread to another vendor.
   * A hand-off onto a model that bills extra credits needs `confirmed` (the tap on "This spends
   * money") unless Settings say Allowed, and is refused outright when they say never.
   */
  async act(
    paseo: PaseoApi,
    input: { agentId: string; action: "handoff" | "resume" | "cancel"; confirmed?: boolean },
    values: FaroValues | null,
  ): Promise<{ ok: boolean; agentId: string | null; message: string; confirm?: boolean }> {
    const { agentId, action } = input;
    if (action === "cancel") {
      const had = this.cancel(agentId, paseo);
      return { ok: true, agentId: null, message: had ? "Auto-resume off." : "Nothing pending." };
    }
    if (action === "resume") {
      this.cancel(agentId, paseo);
      await paseo.agents.ref(agentId).send("Continue exactly where you left off.");
      return { ok: true, agentId, message: "Resumed." };
    }
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    const result = await this.handoff(
      paseo,
      {
        id: snap.id,
        workspaceId: snap.workspaceId ?? null,
        cwd: snap.cwd,
        provider: snap.provider,
        title: snap.title ?? null,
        metadata: (snap.metadata ?? {}) as Record<string, unknown>,
        model: snap.model ?? null,
        parentAgentId: (snap as { parentAgentId?: string | null }).parentAgentId ?? null,
        labels: snap.labels ?? null,
        modeId: snap.currentModeId ?? null,
      },
      values,
      false,
      "quota",
      !!input.confirmed,
    ).catch((error: unknown) => {
      // The one refusal a second tap can answer comes back as an answer, so the card can offer that tap.
      if (error instanceof Error && error.message === PAID_NEEDS_TAP && !input.confirmed) return null;
      throw error;
    });
    if (!result) return { ok: false, agentId: null, message: PAID_NEEDS_TAP, confirm: true };
    return { ok: true, agentId: result.agentId, message: `Handoff to ${result.lane}.` };
  }

  /**
   * Starts a fresh agent on another vendor with the stuck agent's goal, latest exchange and changed
   * files, under the same parent and role, and leaves a card in the stuck agent's chat.
   */
  async handoff(paseo: PaseoApi, agent: AgentLike, values: FaroValues | null, automatic = false, reason: HandoffReason = "quota", confirmed = false): Promise<{ agentId: string; lane: string }> {
    // A card's tap can race the automatic hand-off, and an account continuation can race both:
    // the shared claim keeps one child per thread.
    const release = beginMove(agent.id);
    try {
      return await this.handoffNow(paseo, agent, values, automatic, reason, confirmed);
    } finally {
      release();
    }
  }

  private async handoffNow(paseo: PaseoApi, agent: AgentLike, values: FaroValues | null, automatic: boolean, reason: HandoffReason, confirmed: boolean): Promise<{ agentId: string; lane: string }> {
    const kind = kindOf(agent);
    // A hand-off ranks lanes on current quota: this copy can otherwise be 15 minutes old and pick
    // a lane that has run out since, leaving the new thread stuck at once.
    await readFleet(paseo, true).catch(() => undefined);
    const vendor = vendorOf(agent.provider, agent.model ?? null);
    const result = await routeNow(paseo, values, { kind, ...(reason === "quota" ? fallbackAsk(agent.provider, agent.model ?? null, vendor, providerBase(agent.provider)) : { avoidVendors: [vendor] }) });
    const pick = result.picks[0];
    if (!pick || pick.score <= -5) throw new Error(result.blocked[0] ?? "No other provider has quota.");
    // Checked before anything is stopped or started, so a refusal changes nothing (the auto-resume stays armed).
    const refusal = paidRefusal(billingOf(pick.lane), values?.paidCredits ?? "ask", automatic, confirmed);
    if (refusal) throw new Error(refusal);
    // Stops the pending resume without ending the episode: a failed hand-off may arm it again.
    await this.settle(paseo, agent.id);
    const [ctx, git] = await Promise.all([contextOf(paseo, agent.id), gitSummary(agent.cwd).catch(() => null)]);
    const files = (git?.files ?? []).map((f) => `${f.status} ${f.path}`);
    const config = pickConfig(pick);
    // A full-access chat stays full access on the new vendor; other modes don't translate. A custom
    // provider counts as the one it extends (2.0.1: "claude-orq" in bypass carries bypass over).
    const fromBase = modeBaseOf(agent.provider);
    const toBase = modeBaseOf(config.provider);
    const bypass = !!agent.modeId && agent.modeId === BYPASS_MODES[fromBase] && BYPASS_MODES[toBase];
    const role = agent.labels?.[LABEL_ROLE];
    const delegatedBy = agent.metadata[DELEGATED_BY];
    const options = {
      config: { ...config, ...(bypass ? { modeId: BYPASS_MODES[toBase] } : {}) },
      prompt: handoffPrompt(agent, ctx, files, reason),
      title: `Handoff · ${agent.title ?? "agent"}`.slice(0, 70),
      ...(agent.parentAgentId ? { parent: agent.parentAgentId } : {}),
      ...(role ? { labels: { [LABEL_ROLE]: role } } : {}),
      metadata: {
        ...routeMeta(pick, kind),
        "faro.handoff.from": agent.id,
        ...(typeof delegatedBy === "string" ? { [DELEGATED_BY]: delegatedBy } : {}),
        ...(typeof agent.metadata["faro.role"] === "string" ? { "faro.role": agent.metadata["faro.role"] as string } : {}),
      },
    };
    const child = agent.workspaceId
      ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options)
      : await paseo.agents.create({ ...options, cwd: agent.cwd });
    const lane = laneLabel(pick);
    const handle = paseo.agents.ref(agent.id);
    // The handoff answers the card still open; that card folds and links here, later ones don't.
    const open = agent.metadata[LIMIT_OPEN_META];
    await this.patch(paseo, agent.id, { [HANDOFF_TO_META]: { to: child.id, limitAt: typeof open === "string" ? open : null }, [LIMIT_OPEN_META]: null });
    try {
      await handle.timeline.append({
        type: "plugin",
        id: `handoff-${child.id}`,
        kind: DELEGATION_KIND,
        version: 1,
        data: {
          childId: child.id,
          title: `Continued on ${lane}`,
          provider: config.provider,
          role: role ?? null,
          route: `${automatic ? "Automatic handoff" : "Handoff"} ${WHY[reason].route}`,
        },
      });
    } catch (error) {
      console.error("Faro: handoff card:", error);
    }
    try {
      await this.afterHandoff?.({ paseo, from: agent, childId: child.id, lane, reason, automatic, promptChars: options.prompt.length });
    } catch (error) {
      console.error("Faro: handoff log:", error);
    }
    return { agentId: child.id, lane };
  }

  /** Stops the pending resume for a move already under way; unlike `cancel`, the episode stays open. */
  private async settle(paseo: PaseoApi, agentId: string): Promise<void> {
    this.clearTimer(agentId);
    await this.unmark(paseo, agentId);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.epochs.clear();
    this.patches.clear();
    this.handling.clear();
    this.rateHits.clear();
    releaseEpisodes("limits");
    releaseMoves();
  }
}
