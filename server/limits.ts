import type { PaseoApi } from "./paseo";
import { billingOf, costsExtra, type Billing } from "../shared/billing";
import { BYPASS_MODES, DELEGATION_KIND, HANDOFF_TO_META, LABEL_ROLE, LIMIT_KIND, LIMIT_META, LIMIT_OPEN_META, ROUTE_META, type FaroValues } from "../shared/contracts";
import { KIND_LABEL, classify, healthByProvider, laneLabel, pickConfig, subscriptionOf, vendorOf, type TaskKind } from "../shared/router";
import { DELEGATED_BY, readFleet, routeMeta, routeNow } from "./fleet";
import { gitSummary } from "./git";
import { firstRequest, latestExchange } from "./timeline";
import { insights } from "./insights";

/**
 * Provider errors that mean "this subscription is out of quota for now". Strong phrases are enough
 * on their own; weak ones (a bare 429, "quota", "try again in") need a second weak one, so a
 * project's own error that merely mentions a quota or prints a 429 isn't taken for the provider's.
 */
const STRONG =
  /usage.?limit|rate.?limit(?:ed)?\b|too many requests|limit (?:reached|exceeded)|you(?:'ve| have) (?:hit|reached) (?:your|the)|out of (?:credits|usage)|insufficient_quota|exceeded your (?:current )?quota|quota (?:exceeded|exhausted|reached) for/i;
const WEAK = [/\b429\b/, /\bquota\b/i, /try again (?:at|in)\b/i, /resets? (?:at|in)\b/i];
/** Error text from code under test, not from the provider. */
const PROJECT = /QuotaExceededError|DOMException|localStorage|sessionStorage|IndexedDB|AssertionError|expect(?:ed)?\(|\bat \S+ \(\S+:\d+:\d+\)/;

export function isLimitError(message: string | null | undefined): boolean {
  if (!message || PROJECT.test(message)) return false;
  if (STRONG.test(message)) return true;
  return WEAK.filter((re) => re.test(message)).length >= 2;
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
};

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

/** When the provider's tightest window resets, from Paseo's usage reports. */
async function resetFor(paseo: PaseoApi, provider: string): Promise<string | null> {
  try {
    const fleet = await readFleet(paseo, true);
    const health = healthByProvider(fleet.quotas, Date.now()).get(subscriptionOf(provider));
    const at = resetTime(health?.resetsAt);
    if (health?.resetsAt && at != null && at > Date.now()) return health.resetsAt;
  } catch {
    // No usage report: the card still offers a hand-off.
  }
  return null;
}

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
  return policy === "ask" && !confirmed ? "That model bills extra credits. It needs your tap first." : null;
}

/** What a hand-off did, for whoever logs it ("Continued on X, because Personal ran out"). */
export type HandoffInfo = { paseo: PaseoApi; from: AgentLike; childId: string; lane: string; reason: HandoffReason; automatic: boolean; promptChars: number };

export class Limits {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private recovered = false;
  private notify: (n: LimitNotice) => Promise<void>;
  /** Called after each hand-off lands; a failure in it never undoes the hand-off. */
  afterHandoff: ((info: HandoffInfo) => void | Promise<void>) | null = null;

  constructor(notify: (n: LimitNotice) => Promise<void>) {
    this.notify = notify;
  }

  /** Called when a turn failed on a quota error. Adds a card, notifies and schedules a resume. */
  async onLimit(paseo: PaseoApi, agent: AgentLike, message: string, values: FaroValues | null, pinned = false): Promise<void> {
    const vendor = vendorOf(agent.provider, agent.model ?? null);
    const kind = kindOf(agent);
    const [resetsAt, alternative, resumedBy] = await Promise.all([
      resetFor(paseo, agent.provider),
      routeNow(paseo, values, { kind, avoidVendors: [vendor] })
        .then((r) => r.picks[0] ?? null)
        .catch(() => null),
      externalResumer(paseo),
    ]);
    // With Usage Auto Resume on the host, it sends the "continue"; Faro only offers the hand-off.
    const auto = !!values?.autoResume && !!resetsAt && !resumedBy;
    const at = new Date().toISOString();
    // Marked open before the card lands, so the card never reads as settled in between.
    await paseo.agents
      .ref(agent.id)
      .setMetadata({ [LIMIT_OPEN_META]: at })
      .catch((error: unknown) => console.error("Faro: limit mark:", error));
    try {
      await paseo.agents.ref(agent.id).timeline.append({
        type: "plugin",
        id: `limit-${agent.id}-${Date.now()}`,
        kind: LIMIT_KIND,
        version: 1,
        data: {
          agentId: agent.id,
          provider: agent.provider,
          message: message.slice(0, 280),
          resetsAt,
          alternative: alternative && alternative.score > -5 ? laneLabel(alternative) : null,
          autoResume: auto,
          resumedBy,
          at,
        },
      });
    } catch (error) {
      console.error("Faro: limit card:", error);
    }
    // Another vendor with quota: avoiding the author's vendor is only a penalty in the router, so its own lane can still top the list.
    const vendorAvailable = !!alternative && alternative.score > -5 && alternative.lane.vendor !== vendor;
    // Inside its own vendor first (1.12 G): your other account on its own, or paid credits as the
    // last resort when Settings say Allowed. Nothing named, or the setting asks, and it is null.
    try {
      const { unattendedContinue } = await import("./accounts");
      const same = await unattendedContinue(paseo, agent, values, { vendorAvailable, pinned });
      if (same) {
        try {
          await this.afterHandoff?.({ paseo, from: agent, childId: same.agentId, lane: same.lane, reason: "quota", automatic: true, promptChars: 0 });
        } catch (error) {
          console.error("Faro: handoff log:", error);
        }
        await this.notify({
          paseo,
          workspaceId: agent.workspaceId,
          title: `${agent.title ?? "An agent"} ran out of quota`,
          body: `Continued on ${same.lane} on its own${same.paid ? " (paid credits, as you allowed)" : ""}.`,
          key: `limit:${agent.id}`,
          agentId: same.agentId,
        }).catch(() => undefined);
        return;
      }
    } catch (error) {
      console.error("Faro: same-vendor continue:", error);
    }
    // Unattended mode: continue on the other vendor now instead of waiting for the reset.
    if (vendorAvailable && autoHandoffFor(values?.autoHandoff, agent, pinned)) {
      try {
        const moved = await this.handoff(paseo, agent, values, true);
        await this.notify({
          paseo,
          workspaceId: agent.workspaceId,
          title: `${agent.title ?? "An agent"} ran out of quota`,
          body: `Continued on ${moved.lane} on its own.`,
          key: `limit:${agent.id}`,
          agentId: moved.agentId,
        }).catch(() => undefined);
        return;
      } catch (error) {
        console.error("Faro: auto handoff:", error);
      }
    }
    if (auto && resetsAt) await this.schedule(paseo, agent.id, resetsAt);
    await this.notify({
      paseo,
      workspaceId: agent.workspaceId,
      title: `${agent.title ?? "An agent"} ran out of quota`,
      body: auto || resumedBy
        ? `${resumedBy ? `${resumedBy} resumes it` : "Resumes on its own"} when the quota resets.${alternative ? ` Or continue now on ${laneLabel(alternative)}.` : ""}`
        : alternative
          ? `Continue on ${laneLabel(alternative)}.`
          : "Open it to decide.",
      key: `limit:${agent.id}`,
      agentId: agent.id,
    }).catch(() => undefined);
  }

  /**
   * Sends "continue" a minute after the reset. The time is also kept on the agent's metadata, so
   * a daemon restart picks it up again in `recover`. An unparseable time schedules nothing.
   */
  async schedule(paseo: PaseoApi, agentId: string, resetsAt: string, persist = true): Promise<boolean> {
    this.clearTimer(agentId);
    const at = resetTime(resetsAt);
    if (at == null) return false;
    const wait = Math.min(Math.max(0, at - Date.now() + 60_000), MAX_WAIT);
    this.timers.set(
      agentId,
      setTimeout(() => {
        this.timers.delete(agentId);
        void this.unmark(paseo, agentId);
        void paseo.agents
          .ref(agentId)
          .send("Your quota reset. Continue exactly where you left off.")
          .catch((error: unknown) => console.error("Faro: auto-resume failed:", error));
      }, wait),
    );
    if (persist) {
      await paseo.agents
        .ref(agentId)
        .setMetadata({ [LIMIT_META]: { resumeAt: new Date(at).toISOString() } })
        .catch((error: unknown) => console.error("Faro: auto-resume mark:", error));
    }
    return true;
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
          if (agent.status === "running") {
            await this.unmark(paseo, agent.id);
            continue;
          }
          if (await this.schedule(paseo, agent.id, mark.resumeAt, false)) armed++;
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
    return this.timers.delete(agentId);
  }

  private async unmark(paseo: PaseoApi, agentId: string): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .setMetadata({ [LIMIT_META]: null })
      .catch(() => undefined);
  }

  /** Stops a pending auto-resume. With `paseo`, also clears the mark a restart would re-arm. */
  cancel(agentId: string, paseo?: PaseoApi | null): boolean {
    const had = this.clearTimer(agentId);
    if (had && paseo) void this.unmark(paseo, agentId);
    return had;
  }

  /**
   * A new turn started: any pending auto-resume is moot, and an open limit card is settled. The
   * open mark is only written back when there is one, so ordinary turns cost no metadata write.
   */
  turnStarted(paseo: PaseoApi, agent: { id: string; metadata?: Record<string, unknown> | null }): void {
    this.cancel(agent.id, paseo);
    if (typeof agent.metadata?.[LIMIT_OPEN_META] !== "string") return;
    void paseo.agents
      .ref(agent.id)
      .setMetadata({ [LIMIT_OPEN_META]: null })
      .catch(() => undefined);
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
  ): Promise<{ ok: boolean; agentId: string | null; message: string }> {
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
    );
    return { ok: true, agentId: result.agentId, message: `Handoff to ${result.lane}.` };
  }

  /**
   * Starts a fresh agent on another vendor with the stuck agent's goal, latest exchange and changed
   * files, under the same parent and role, and leaves a card in the stuck agent's chat.
   */
  async handoff(paseo: PaseoApi, agent: AgentLike, values: FaroValues | null, automatic = false, reason: HandoffReason = "quota", confirmed = false): Promise<{ agentId: string; lane: string }> {
    const kind = kindOf(agent);
    const result = await routeNow(paseo, values, { kind, avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] });
    const pick = result.picks[0];
    if (!pick || pick.score <= -5) throw new Error(result.blocked[0] ?? "No other provider has quota.");
    // Checked before anything is stopped or started, so a refusal changes nothing (the auto-resume stays armed).
    const refusal = paidRefusal(billingOf(pick.lane), values?.paidCredits ?? "ask", automatic, confirmed);
    if (refusal) throw new Error(refusal);
    this.cancel(agent.id, paseo);
    const [ctx, git] = await Promise.all([contextOf(paseo, agent.id), gitSummary(agent.cwd).catch(() => null)]);
    const files = (git?.files ?? []).map((f) => `${f.status} ${f.path}`);
    const config = pickConfig(pick);
    // A full-access chat stays full access on the new vendor; other modes don't translate.
    const fromBase = agent.provider.split("/")[0] ?? agent.provider;
    const toBase = config.provider.split("/")[0] ?? config.provider;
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
    await handle
      .setMetadata({ [HANDOFF_TO_META]: { to: child.id, limitAt: typeof open === "string" ? open : null }, [LIMIT_OPEN_META]: null })
      .catch(() => undefined);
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
    insights.record("handoffs");
    if (automatic) insights.record("autoHandoffs");
    try {
      await this.afterHandoff?.({ paseo, from: agent, childId: child.id, lane, reason, automatic, promptChars: options.prompt.length });
    } catch (error) {
      console.error("Faro: handoff log:", error);
    }
    return { agentId: child.id, lane };
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
