import type { PaseoApi } from "@getpaseo/client";
import { LIMIT_KIND, ROUTE_META, type FaroValues } from "../shared/contracts";
import { KIND_LABEL, classify, healthByProvider, laneLabel, pickConfig, subscriptionOf, vendorOf, type TaskKind } from "../shared/router";
import { readFleet, routeMeta, routeNow } from "./fleet";

/** Provider errors that mean "this subscription is out of quota for now". */
const LIMIT = /rate.?limit|usage.?limit|quota|\b429\b|too many requests|limit (?:reached|exceeded)|you(?:'ve| have) hit|out of (?:credits|usage)|try again (?:at|in)|resets? (?:at|in)/i;

export function isLimitError(message: string | null | undefined): boolean {
  return !!message && LIMIT.test(message);
}

type AgentLike = { id: string; workspaceId: string | null; cwd: string; provider: string; title: string | null; metadata: Record<string, unknown> };

/** When the provider's tightest window resets, from Paseo's usage reports. */
async function resetFor(paseo: PaseoApi, provider: string): Promise<string | null> {
  try {
    const fleet = await readFleet(paseo, true);
    const health = healthByProvider(fleet.quotas, Date.now()).get(subscriptionOf(provider));
    if (health?.resetsAt && Date.parse(health.resetsAt) > Date.now()) return health.resetsAt;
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

/** Pulls the latest request and the latest answer from an agent's timeline. */
async function contextOf(paseo: PaseoApi, agentId: string): Promise<{ first: string | null; last: string | null }> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 400 });
    const items = page.entries.map((e) => e.item as { type: string; text?: string });
    const first = [...items].reverse().find((i) => i.type === "user_message")?.text ?? null;
    const last = [...items].reverse().find((i) => i.type === "assistant_message")?.text ?? null;
    return { first, last };
  } catch (error) {
    console.error("Faro: handoff timeline:", error);
    return { first: null, last: null };
  }
}

export class Limits {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private notify: (n: { title: string; body: string; key: string; agentId: string }) => Promise<void>;

  constructor(notify: (n: { title: string; body: string; key: string; agentId: string }) => Promise<void>) {
    this.notify = notify;
  }

  /** Called when a turn failed on a quota error. Adds a card, notifies and schedules a resume. */
  async onLimit(paseo: PaseoApi, agent: AgentLike, message: string, values: FaroValues | null): Promise<void> {
    const vendor = vendorOf(agent.provider, null);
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
        },
      });
    } catch (error) {
      console.error("Faro: limit card:", error);
    }
    if (auto && resetsAt) this.schedule(paseo, agent.id, resetsAt);
    await this.notify({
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

  schedule(paseo: PaseoApi, agentId: string, resetsAt: string): void {
    this.cancel(agentId);
    // A minute of slack after the reset; timers past ~24 days overflow, so cap them.
    const wait = Math.min(Math.max(0, Date.parse(resetsAt) - Date.now() + 60_000), 7 * 86400_000);
    this.timers.set(
      agentId,
      setTimeout(() => {
        this.timers.delete(agentId);
        void paseo.agents
          .ref(agentId)
          .send("Your quota reset. Continue exactly where you left off.")
          .catch((error: unknown) => console.error("Faro: no se pudo reanudar:", error));
      }, wait),
    );
  }

  cancel(agentId: string): boolean {
    const timer = this.timers.get(agentId);
    if (timer) clearTimeout(timer);
    return this.timers.delete(agentId);
  }

  scheduled(agentId: string): boolean {
    return this.timers.has(agentId);
  }

  /** Starts a fresh agent on another vendor with the stuck agent's request and last answer. */
  async handoff(paseo: PaseoApi, agent: AgentLike, values: FaroValues | null): Promise<{ agentId: string; lane: string }> {
    this.cancel(agent.id);
    const kind = kindOf(agent);
    const result = await routeNow(paseo, values, { kind, avoidVendors: [vendorOf(agent.provider, null)] });
    const pick = result.picks[0];
    if (!pick || pick.score <= -5) throw new Error(result.blocked[0] ?? "No other provider has quota.");
    const { first, last } = await contextOf(paseo, agent.id);
    const prompt = [
      `Handoff: "${agent.title ?? agent.id.slice(0, 8)}" (${agent.provider}) ran out of quota mid-task. Continue in the same folder: ${agent.cwd}`,
      "Check git status and git diff first to see what it left.",
      "",
      "## Last user request",
      first?.slice(0, 6000) ?? "(unreadable)",
      "",
      "## Its last message",
      last?.slice(0, 4000) ?? "(unreadable)",
    ].join("\n");
    const options = {
      config: pickConfig(pick),
      prompt,
      title: `Handoff · ${agent.title ?? "agent"}`.slice(0, 70),
      metadata: { ...routeMeta(pick, kind), "faro.handoff.from": agent.id },
    };
    const child = agent.workspaceId
      ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options)
      : await paseo.agents.create({ ...options, cwd: agent.cwd });
    return { agentId: child.id, lane: laneLabel(pick) };
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
