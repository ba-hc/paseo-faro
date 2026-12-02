/**
 * Other accounts and paid credits on the quota limit (1.12 G). Reads only what Paseo's own reports say
 * (provider names, plan labels, usage windows, balances): no key, token or login is ever opened. A
 * thread that runs out can continue on your other account of the same vendor, same model, through the
 * same hand-off a vendor change uses; paid credits only with your tap, or when Settings say Allowed.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { DELEGATION_KIND, HANDOFF_TO_META, LABEL_ROLE, LIMIT_OPEN_META, ROUTE_META, type FaroValues } from "../shared/contracts";
import { limitContinue, limitOptions, readAccounts, type AccountOut } from "../shared/account-contracts";
import { accountState, candidatesOf, cleanAccounts, laneRefusal, limitLanes, unattendedLane, type AccountDef, type AccountLane, type LimitLanes, type Policy } from "../shared/accounts";
import { billingOf, costsExtra } from "../shared/billing";
import { KIND_LABEL, classify, laneLabel, vendorOf, type TaskKind } from "../shared/router";
import { DELEGATED_BY, readFleet, routeNow } from "./fleet";
import { gitSummary } from "./git";
import { insights } from "./insights";
import { autoHandoffFor, contextOf, handoffPrompt } from "./limits";

/** The parts of an agent a continuation needs (the same shape the hand-off reads). */
export type StoppedAgent = {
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
};

export const policyOf = (values: FaroValues | null): Policy => ({ accounts: values?.otherAccounts ?? "ask", paid: values?.paidCredits ?? "ask" });
export const defsOf = (values: FaroValues | null): AccountDef[] => cleanAccounts(values?.accounts);

const RUNNING_TTL_MS = 8_000;
let running: { at: number; byProvider: Record<string, number> } | null = null;

/** Threads running right now per exact provider, so "in use" says which login is working. */
async function runningByProvider(paseo: PaseoApi): Promise<Record<string, number>> {
  if (running && Date.now() - running.at < RUNNING_TTL_MS) return running.byProvider;
  const byProvider: Record<string, number> = {};
  try {
    const page = await paseo.agents.list();
    for (const entry of page.entries) {
      const a = entry.agent as { provider?: string; status?: string; archivedAt?: string | null };
      if (a.status !== "running" || a.archivedAt || !a.provider) continue;
      byProvider[a.provider] = (byProvider[a.provider] ?? 0) + 1;
    }
  } catch (error) {
    console.error("Faro: accounts load:", error);
  }
  running = { at: Date.now(), byProvider };
  return byProvider;
}

/** The accounts you named, with what each reports, and the providers you could still name. */
export async function accountsNow(paseo: PaseoApi, values: FaroValues | null, force = false) {
  const [fleet, byProvider] = await Promise.all([readFleet(paseo, force), runningByProvider(paseo)]);
  const now = Date.now();
  const defs = defsOf(values);
  const accounts: AccountOut[] = defs.map((d) => ({ ...accountState(d, fleet.providers, fleet.quotas, now), inUse: byProvider[d.provider] ?? 0 }));
  return { accounts, candidates: candidatesOf(fleet.providers, fleet.quotas, defs, now), fetchedAt: fleet.fetchedAt };
}

/** What a stopped agent could continue on inside its vendor. */
export async function lanesFor(paseo: PaseoApi, agent: StoppedAgent, values: FaroValues | null): Promise<LimitLanes> {
  const fleet = await readFleet(paseo);
  return limitLanes({
    agentProvider: agent.provider,
    agentModel: agent.model ?? null,
    thinking: agent.thinking ?? null,
    defs: defsOf(values),
    providers: fleet.providers,
    quotas: fleet.quotas,
    policy: policyOf(values),
    now: Date.now(),
  });
}

const laneTitle = (lane: AccountLane) => [lane.name, lane.modelLabel ?? lane.model].filter(Boolean).join(" · ");

function kindOf(agent: StoppedAgent): TaskKind {
  const stored = agent.metadata[ROUTE_META.kind];
  return typeof stored === "string" && stored in KIND_LABEL ? (stored as TaskKind) : classify(agent.title ?? "");
}

/**
 * Starts a fresh agent on the other login with the stopped agent's goal, latest exchange and changed
 * files, same model and effort, under the same parent and role, and leaves a card in the stopped
 * agent's chat. The same hand-off a vendor change makes; the rules about what Faro may do without you
 * are checked first (`laneRefusal`), so a bad call here refuses instead of spending.
 */
export async function continueOn(
  paseo: PaseoApi,
  agent: StoppedAgent,
  lanes: LimitLanes,
  which: "account" | "paid",
  opts: { automatic?: boolean; confirmed?: boolean } = {},
): Promise<{ agentId: string; lane: string }> {
  const refusal = laneRefusal(lanes, which, !!opts.confirmed);
  if (refusal) throw new Error(refusal);
  const lane = which === "account" ? lanes.account! : lanes.paid!;
  const [ctx, git] = await Promise.all([contextOf(paseo, agent.id), gitSummary(agent.cwd).catch(() => null)]);
  const files = (git?.files ?? []).map((f) => `${f.status} ${f.path}`);
  const kind = kindOf(agent);
  // Both logins run the same CLI, so its modes mean the same: a full-access chat stays full access.
  const mode = agent.modeId ?? undefined;
  const role = agent.labels?.[LABEL_ROLE];
  const delegatedBy = agent.metadata[DELEGATED_BY];
  const why = which === "paid" ? "paid credits, with your go-ahead" : "your other account of the same vendor";
  const options = {
    config: { provider: lane.key, ...(lane.thinking ? { thinkingOptionId: lane.thinking } : {}), ...(mode ? { modeId: mode } : {}) },
    prompt: handoffPrompt(agent, ctx, files),
    title: `Handoff · ${agent.title ?? "agent"}`.slice(0, 70),
    ...(agent.parentAgentId ? { parent: agent.parentAgentId } : {}),
    ...(role ? { labels: { [LABEL_ROLE]: role } } : {}),
    metadata: {
      [ROUTE_META.lane]: laneTitle(lane),
      [ROUTE_META.kind]: kind,
      [ROUTE_META.why]: why,
      "faro.handoff.from": agent.id,
      ...(typeof delegatedBy === "string" ? { [DELEGATED_BY]: delegatedBy } : {}),
      ...(typeof agent.metadata["faro.role"] === "string" ? { "faro.role": agent.metadata["faro.role"] as string } : {}),
    },
  };
  const child = agent.workspaceId ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options) : await paseo.agents.create({ ...options, cwd: agent.cwd });
  const handle = paseo.agents.ref(agent.id);
  const open = agent.metadata[LIMIT_OPEN_META];
  await handle.setMetadata({ [HANDOFF_TO_META]: { to: child.id, limitAt: typeof open === "string" ? open : null }, [LIMIT_OPEN_META]: null }).catch(() => undefined);
  try {
    await handle.timeline.append({
      type: "plugin",
      id: `handoff-${child.id}`,
      kind: DELEGATION_KIND,
      version: 1,
      data: {
        childId: child.id,
        title: `Continued on ${laneTitle(lane)}`,
        provider: lane.provider,
        role: role ?? null,
        route: opts.automatic ? `Automatic handoff: ${why}` : `Handoff after the quota ran out: ${why}`,
      },
    });
  } catch (error) {
    console.error("Faro: account handoff card:", error);
  }
  insights.record("handoffs");
  if (opts.automatic) insights.record("autoHandoffs");
  return { agentId: child.id, lane: laneTitle(lane) };
}

/**
 * For a limit hit with nobody to ask: continues on the other account when you chose "On their own", or
 * on paid credits when you chose "Allowed", unattended hand-off is on and no other vendor has quota.
 * Null means nothing here applies and the caller carries on as before. Council seats, arena
 * candidates and pinned threads never move on their own.
 */
export async function unattendedContinue(
  paseo: PaseoApi,
  agent: StoppedAgent,
  values: FaroValues | null,
  ctx: { vendorAvailable: boolean; pinned?: boolean },
): Promise<{ agentId: string; lane: string; paid: boolean } | null> {
  if (!values || (values.otherAccounts === "never" && values.paidCredits !== "allowed")) return null;
  const lanes = await lanesFor(paseo, agent, values);
  const which = unattendedLane(lanes, ctx.vendorAvailable, {
    accounts: autoHandoffFor("all", agent, !!ctx.pinned),
    paid: autoHandoffFor(values.autoHandoff, agent, !!ctx.pinned),
  });
  if (!which) return null;
  const moved = await continueOn(paseo, agent, lanes, which, { automatic: true, confirmed: true });
  return { ...moved, paid: which === "paid" };
}

export type AccountsDeps = {
  values: () => Promise<FaroValues | null>;
  /** Stops a pending auto-resume of the stopped thread, as the vendor hand-off does. */
  cancelResume: (agentId: string, paseo: PaseoApi) => void;
};

async function stoppedAgent(paseo: PaseoApi, agentId: string): Promise<StoppedAgent> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current() as (Record<string, unknown> & { id: string; cwd: string; provider: string }) | null;
  if (!snap) throw new Error("Agent not found.");
  return {
    id: snap.id,
    workspaceId: (snap.workspaceId as string | null | undefined) ?? null,
    cwd: snap.cwd,
    provider: snap.provider,
    title: (snap.title as string | null | undefined) ?? null,
    metadata: (snap.metadata ?? {}) as Record<string, unknown>,
    model: (snap.model as string | null | undefined) ?? null,
    parentAgentId: (snap.parentAgentId as string | null | undefined) ?? null,
    labels: (snap.labels as Record<string, string> | null | undefined) ?? null,
    modeId: (snap.currentModeId as string | null | undefined) ?? null,
    thinking: (snap.thinkingOptionId as string | null | undefined) ?? null,
  };
}

/** The RPCs behind accounts: the list, what a stopped thread may continue on, and the tap that continues it. */
export function registerAccounts(server: PluginServerContext, deps: AccountsDeps): void {
  server.handle(readAccounts, async ({ force }, { paseo }) => accountsNow(paseo, await deps.values(), !!force));
  server.handle(limitOptions, async ({ agentId }, { paseo }) => {
    const values = await deps.values();
    const agent = await stoppedAgent(paseo, agentId);
    const lanes = await lanesFor(paseo, agent, values);
    const byProvider = await runningByProvider(paseo);
    // The vendor hand-off the card offers, and whether it would bill money on top of a plan (Fable, Astra, per-token lanes).
    const vendor = await routeNow(paseo, values, { kind: kindOf(agent), avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] })
      .then((r) => {
        const pick = r.picks[0];
        if (!pick || pick.score <= -5) return null;
        const billing = billingOf(pick.lane);
        return { label: laneLabel(pick), billing, paid: costsExtra(billing) };
      })
      .catch(() => null);
    return {
      family: lanes.family,
      policy: lanes.policy,
      account: lanes.account,
      paid: lanes.paid,
      accounts: lanes.accounts.map((a) => ({ ...a, inUse: byProvider[a.provider] ?? 0 })),
      vendor,
    };
  });
  server.handle(limitContinue, async ({ agentId, lane, confirmed }, { paseo }) => {
    const values = await deps.values();
    const agent = await stoppedAgent(paseo, agentId);
    const lanes = await lanesFor(paseo, agent, values);
    // Checked before anything is stopped, so a refused tap changes nothing.
    const refusal = laneRefusal(lanes, lane, !!confirmed);
    if (refusal) throw new Error(refusal);
    deps.cancelResume(agentId, paseo);
    const moved = await continueOn(paseo, agent, lanes, lane, { confirmed: !!confirmed });
    return { ok: true, agentId: moved.agentId, message: `Continued on ${moved.lane}.` };
  });
}
