/**
 * A vendor whose API is down or overloaded. Claude Code and Codex already retry inside their CLI,
 * so Faro only sees the failure after they gave up. What it does with it is up to the setting
 * "When a vendor is down":
 * - Off (the default): a card with Retry now and Continue on another model; nothing is sent.
 * - Retry: waits 10 s, 20 s, 40 s, 80 s, 160 s and 320 s, each time sending "continue" once. After
 *   the sixth failure it stops and asks you ("Vendor down"). Until then it is passive: no ping.
 * - Hand off: continues on another vendor at once, the way a quota limit does.
 * A retry never runs if you wrote something since or the agent is working, and a completed turn
 * clears it. Several agents on one vendor don't retry in the same second.
 */
import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, READ_ONLY_ROLES, SWARM_META, COUNCIL_META, type FaroValues } from "../shared/contracts";
import { VENDOR_LABEL, vendorOf } from "../shared/router";
import { OUTAGE_KIND, OUTAGE_META, OUTAGE_TRIES, OUTAGE_WAITS, readOutage, type OutageState } from "../shared/turns";
import { isLimitError } from "./limits";

/** A provider's own outage, not an error from code under test. Quota errors are the limit card's. */
const OUTAGE =
  /overloaded_error|\boverloaded\b|\bapi_error\b|(?:status|error|http)[ :]{0,3}(?:500|502|503|504|529)\b|internal server error|service unavailable|bad gateway|gateway time-?out|upstream (?:connect|request) (?:error|timeout)|temporarily unavailable|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|connection (?:error|reset|refused|closed)|network (?:error|is unreachable)|unable to connect/i;
/** Error text from code under test, not from the provider. */
const PROJECT = /QuotaExceededError|DOMException|localStorage|sessionStorage|IndexedDB|AssertionError|expect(?:ed)?\(|\bat \S+ \(\S+:\d+:\d+\)/;

export function isOutageError(message: string | null | undefined): boolean {
  if (!message || PROJECT.test(message) || isLimitError(message)) return false;
  return OUTAGE.test(message);
}

const COMPANY: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", google: "Google", github: "GitHub Copilot", deepseek: "DeepSeek" };

/** The vendor as a person says it: "Anthropic's API". */
export function outageWho(provider: string, model: string | null): string {
  const vendor = vendorOf(provider, model);
  return COMPANY[vendor] ?? VENDOR_LABEL[vendor] ?? provider.split("/")[0] ?? provider;
}

export const CONTINUE_TEXT = "Continue exactly where you left off.";

type OutageAgent = {
  id: string;
  title?: string | null;
  provider: string;
  model?: string | null;
  cwd?: string;
  workspaceId?: string | null;
  background?: boolean;
  parentAgentId?: string | null;
  labels?: Record<string, string> | null;
  metadata?: Readonly<Record<string, unknown>> | null;
  status?: string;
  lastUserMessageAt?: string | null;
};

export type OutageDeps = {
  values: () => Promise<FaroValues | null>;
  /** Hands the thread to another vendor; throws when none has quota. */
  handoff: (paseo: PaseoApi, agent: OutageAgent, automatic: boolean) => Promise<{ agentId: string; lane: string }>;
  /** The model another vendor could carry it on, or null. */
  alternative: (paseo: PaseoApi, agent: OutageAgent) => Promise<string | null>;
  now?: () => number;
  /** Spread over a few seconds so agents on one vendor don't retry together. */
  jitter?: (agentId: string) => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
};

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;

const hash = (s: string) => [...s].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7);

/** Seats, candidates and helpers fail into their own flows; their vendor is the point of them. */
export function ownFlow(agent: Pick<OutageAgent, "labels" | "metadata" | "background">): boolean {
  if (agent.background) return true;
  const role = agent.labels?.[LABEL_ROLE] ?? agent.metadata?.["faro.role"];
  if (typeof role === "string" && (READ_ONLY_ROLES.has(role) || role === "swarm" || role === "distiller")) return true;
  return typeof agent.metadata?.[SWARM_META.id] === "string" || typeof agent.metadata?.[COUNCIL_META.id] === "string";
}

export class Outages {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Retries Faro sent itself: the turn they start is not you answering. */
  private own = new Set<string>();
  private recovered = false;
  private readonly deps: OutageDeps;
  private readonly now: () => number;

  constructor(deps: OutageDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  private arm(paseo: PaseoApi, agentId: string, ms: number): void {
    this.clear(agentId);
    const set = this.deps.setTimer ?? setTimeout;
    const jitter = this.deps.jitter ? this.deps.jitter(agentId) : hash(agentId) % 4000;
    const timer = set(() => {
      this.timers.delete(agentId);
      void this.tryNow(paseo, agentId).catch((error) => console.error("Faro: outage retry:", error));
    }, ms + jitter);
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(agentId, timer);
  }

  private clear(agentId: string): boolean {
    const timer = this.timers.get(agentId);
    if (timer) clearTimeout(timer);
    return this.timers.delete(agentId);
  }

  scheduled(agentId: string): boolean {
    return this.timers.has(agentId);
  }

  private async write(paseo: PaseoApi, agentId: string, state: OutageState | null): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .setMetadata({ [OUTAGE_META]: state ? plain(state) : null })
      .catch((error: unknown) => console.error("Faro: outage mark:", error));
  }

  private async card(paseo: PaseoApi, agentId: string, kind: "down" | "back" | undefined, at: string): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: `outage-${agentId.slice(0, 8)}-${kind ?? "start"}-${at}`, kind: OUTAGE_KIND, version: 1, data: { at, ...(kind ? { kind } : {}) } })
      .catch((error: unknown) => console.error("Faro: outage card:", error));
  }

  /**
   * A turn failed. Returns true when this was an outage Faro is handling quietly (a retry is
   * scheduled, or it handed the thread on), so the generic failure notice stays away; false when
   * the failure should be raised as usual (not an outage, the setting is off, or the tries ran out).
   */
  async onFailed(paseo: PaseoApi, agent: OutageAgent, message: string, values: FaroValues | null): Promise<boolean> {
    if (!isOutageError(message) || ownFlow(agent)) return false;
    const mode = values?.outage ?? "off";
    const snap = ((await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as OutageAgent | undefined) ?? agent;
    const prev = readOutage(snap.metadata);
    const at = new Date(this.now()).toISOString();
    const who = outageWho(agent.provider, snap.model ?? agent.model ?? null);
    const base = { who, since: prev?.since ?? at, max: OUTAGE_TRIES, message: message.replace(/\s+/g, " ").trim().slice(0, 280) };
    const alt = await this.deps.alternative(paseo, snap).catch(() => null);

    if (mode === "handoff") {
      try {
        await this.deps.handoff(paseo, snap, true);
        this.clear(agent.id);
        await this.write(paseo, agent.id, null);
        return true;
      } catch (error) {
        // No other vendor has quota: it is held for you, like any other failure.
        console.error("Faro: outage handoff:", error);
      }
    }
    if (mode !== "retry") {
      this.clear(agent.id);
      await this.write(paseo, agent.id, { ...base, att: 0, nextAt: null, state: "held", alt });
      if (!prev) await this.card(paseo, agent.id, undefined, at);
      return false;
    }

    // The try that just failed, if one was sent; the next is the one after it.
    const att = this.own.delete(agent.id) || (prev && prev.state === "waiting" && prev.nextAt === null) ? (prev?.att ?? 0) + 1 : 1;
    const wait = OUTAGE_WAITS[att - 1];
    if (wait === undefined) {
      this.clear(agent.id);
      await this.write(paseo, agent.id, { ...base, att: OUTAGE_TRIES, nextAt: null, state: "down", alt });
      await this.card(paseo, agent.id, "down", at);
      return false;
    }
    const nextAt = new Date(this.now() + wait * 1000).toISOString();
    await this.write(paseo, agent.id, { ...base, att, nextAt, state: "waiting", alt });
    if (!prev) await this.card(paseo, agent.id, undefined, at);
    this.arm(paseo, agent.id, wait * 1000);
    return true;
  }

  /** The timer ran out (or Retry now): sends "continue" once, unless it no longer makes sense. */
  async tryNow(paseo: PaseoApi, agentId: string): Promise<{ sent: boolean; why: string }> {
    const ref = paseo.agents.ref(agentId);
    const snap = (await ref.refresh().catch(() => null))?.agent as OutageAgent | undefined;
    const state = readOutage(snap?.metadata);
    if (!snap || !state) return { sent: false, why: "There is no outage here." };
    if (snap.status === "running" || snap.status === "initializing") {
      this.clear(agentId);
      await this.write(paseo, agentId, null);
      return { sent: false, why: "It is working again." };
    }
    // You wrote something since it failed: the retry would answer a question nobody asked.
    const wrote = Date.parse(snap.lastUserMessageAt ?? "");
    if (Number.isFinite(wrote) && wrote > Date.parse(state.since)) {
      this.clear(agentId);
      await this.write(paseo, agentId, null);
      return { sent: false, why: "You wrote since it failed." };
    }
    this.own.add(agentId);
    // The state now has no next try: a failure from here is the try itself failing.
    await this.write(paseo, agentId, { ...state, nextAt: null, state: state.state === "down" || state.state === "held" ? state.state : "waiting" });
    try {
      await ref.send(CONTINUE_TEXT);
    } catch (error) {
      this.own.delete(agentId);
      throw error;
    }
    return { sent: true, why: "Retrying." };
  }

  /** A turn started. One Faro sent is its own retry; any other is you, which ends the wait. */
  turnStarted(paseo: PaseoApi, agent: OutageAgent): void {
    if (this.own.has(agent.id)) return;
    if (!this.timers.has(agent.id) && !readOutage(agent.metadata)) return;
    this.clear(agent.id);
    void this.write(paseo, agent.id, null);
  }

  /** A turn completed: the vendor is back. */
  async onCompleted(paseo: PaseoApi, agent: OutageAgent): Promise<void> {
    this.own.delete(agent.id);
    const had = this.clear(agent.id);
    const state = readOutage(agent.metadata) ?? readOutage(((await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as OutageAgent | undefined)?.metadata);
    if (!state && !had) return;
    await this.write(paseo, agent.id, null);
    if (state && state.att > 0) await this.card(paseo, agent.id, "back", new Date(this.now()).toISOString());
  }

  /** A card's buttons. */
  async act(paseo: PaseoApi, agentId: string, action: "retry" | "handoff" | "cancel"): Promise<{ ok: boolean; message: string; agentId: string | null }> {
    const ref = paseo.agents.ref(agentId);
    const snap = (await ref.refresh().catch(() => null))?.agent as OutageAgent | undefined;
    if (!snap) return { ok: false, message: "That agent is gone.", agentId: null };
    const state = readOutage(snap.metadata);
    if (action === "cancel") {
      this.clear(agentId);
      if (state) await this.write(paseo, agentId, { ...state, nextAt: null, state: "held" });
      return { ok: true, message: "No more automatic tries.", agentId: null };
    }
    if (action === "handoff") {
      const moved = await this.deps.handoff(paseo, snap, false);
      this.clear(agentId);
      await this.write(paseo, agentId, null);
      return { ok: true, message: `Continued on ${moved.lane}.`, agentId: moved.agentId };
    }
    this.clear(agentId);
    const r = await this.tryNow(paseo, agentId);
    // Pressed on a card whose state is gone (a restart cleared it): still a plain retry.
    if (!state && !r.sent && r.why === "There is no outage here.") {
      if (snap.status === "running") return { ok: false, message: "It is working.", agentId: null };
      await ref.send(CONTINUE_TEXT);
      return { ok: true, message: "Retrying.", agentId: null };
    }
    return { ok: r.sent, message: r.sent ? "Retrying now." : r.why, agentId: null };
  }

  /** After a daemon restart: re-arms the tries that were waiting. Runs once. */
  async recover(paseo: PaseoApi): Promise<number> {
    if (this.recovered) return 0;
    this.recovered = true;
    let armed = 0;
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of page.entries) {
          const a = entry.agent as OutageAgent;
          const state = readOutage(a.metadata);
          if (!state || state.state !== "waiting" || !state.nextAt || this.timers.has(a.id)) continue;
          if (a.status === "running") {
            await this.write(paseo, a.id, null);
            continue;
          }
          this.arm(paseo, a.id, Math.max(0, Date.parse(state.nextAt) - this.now()));
          armed++;
        }
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
    } catch (error) {
      this.recovered = false;
      console.error("Faro: outage recover:", error);
    }
    return armed;
  }

  forget(agentId: string): void {
    this.clear(agentId);
    this.own.delete(agentId);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
