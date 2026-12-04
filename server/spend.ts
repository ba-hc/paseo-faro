/**
 * Where the subscriptions go: agent turns and minutes per project and flow (chat, captain,
 * delegated work, critics, council, arena, Auto-Run, schedules), kept per day in faro-state. Plus
 * a soft per-agent turn budget (one push when an agent passes it), what each turn used in tokens
 * and dollars, and a mission's budget: it asks at 80 % and stops at 100 %.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { DELEGATED_BY } from "../shared/contracts";
import { BUDGET_META, CONTRACT_META, MISSION_FILE, MISSION_META, budgetText, contractOf, formatMission, progressOf, resolveDrift, type Contract } from "../shared/contract";
import {
  BUDGET_KIND,
  BUDGET_STEER,
  USAGE_META,
  addSpend,
  budgetStep,
  raisedBudget,
  readBudgetState,
  readUsage,
  readUsageTotals,
  tokenText,
  turnSpend,
  usdText,
  type BudgetState,
  type BudgetStep,
  type TurnSpend,
  type UsageSeen,
} from "../shared/turns";
import { faroState } from "./state";

const STATE_KEY = "spend";
const KEEP_DAYS = 90;

type DayRows = Record<string, { turns: number; ms: number }>;

/** The flow an agent belongs to, from its labels and metadata. Exported for tests. */
export function flowOf(agent: { parentAgentId?: string | null; labels?: Readonly<Record<string, string>> | null; metadata?: Readonly<Record<string, unknown>> | null }): string {
  const m = agent.metadata ?? {};
  const role = agent.labels?.["faro/role"] ?? (typeof m["faro.role"] === "string" ? (m["faro.role"] as string) : null);
  // Present means part of it: Auto-Run stores a folder, a schedule stores an object.
  if (m["faro.autorun"] != null) return "auto-run";
  if (m["faro.schedule"] != null) return "schedule";
  if (m["faro.harvest"] != null) return "someday";
  if (typeof m["faro.council.id"] === "string" || role === "council" || role === "council-chair") return "council";
  // A swarm of cheap models (Home → Swarm): its planner and workers, booked apart from chat.
  if (role === "hive") return "swarm";
  if (typeof m["faro.swarm.id"] === "string" || role === "swarm" || role === "judge") return "arena";
  if (role === "critic") return "critic";
  if (role === "captain") return "captain";
  if (typeof m["faro.delegatedBy"] === "string") return "delegated";
  return agent.parentAgentId ? "thread" : "chat";
}

/** The project name: the repo folder, with a worktree's suffix dropped. */
export function projectOf(cwd: string | null | undefined): string {
  if (!cwd) return "(none)";
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  const wt = parts.lastIndexOf("worktrees");
  // Paseo keeps worktrees under …/<repo>/worktrees/<name> or …/worktrees/<repo>/<name>.
  if (wt > 0 && parts.length - wt === 2) return parts[wt - 1]!;
  if (wt >= 0 && parts.length - wt === 3) return parts[wt + 1]!;
  return parts[parts.length - 1] || "(none)";
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
/** A stored number that can still be used: nothing from a corrupt row becomes NaN in a total. */
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const safeAt = (at: number): number => (Number.isFinite(at) ? at : Date.now());

export class Spend {
  private started = new Map<string, number>();
  private turns = new Map<string, number>();
  private warned = new Set<string>();

  turnStarted(agentId: string, at = Date.now()): void {
    this.started.set(agentId, safeAt(at));
  }

  /** Records the turn; returns the agent's turn count this daemon run. */
  turnEnded(agent: Parameters<typeof flowOf>[0] & { id: string; cwd?: string | null }, at = Date.now()): number {
    const ended = safeAt(at);
    const began = this.started.get(agent.id);
    this.started.delete(agent.id);
    // A clock that moved back (or a bogus timestamp) must not subtract minutes from the day.
    const ms = began === undefined ? 0 : Math.min(Math.max(0, ended - began), 3 * 3_600_000);
    const key = `${projectOf(agent.cwd)}\u0000${flowOf(agent)}`;
    const all = { ...((faroState.get(STATE_KEY) as unknown as Record<string, DayRows> | undefined) ?? {}) };
    const d = day(ended);
    const rows = { ...(all[d] ?? {}) };
    const cur = rows[key] ?? { turns: 0, ms: 0 };
    rows[key] = { turns: (finite(cur.turns) ?? 0) + 1, ms: (finite(cur.ms) ?? 0) + ms };
    all[d] = rows;
    for (const k of Object.keys(all).sort().slice(0, Math.max(0, Object.keys(all).length - KEEP_DAYS))) delete all[k];
    faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
    const n = (finite(this.turns.get(agent.id)) ?? 0) + 1;
    this.turns.set(agent.id, n);
    return n;
  }

  /** True once, the turn an agent passes the budget. */
  overBudget(agentId: string, turns: number, budget: number): boolean {
    if (budget <= 0 || turns <= budget || this.warned.has(agentId)) return false;
    this.warned.add(agentId);
    return true;
  }

  forget(agentId: string): void {
    this.started.delete(agentId);
    this.turns.delete(agentId);
    this.warned.delete(agentId);
  }

  rows(days: number, now = Date.now()): Array<{ project: string; flow: string; turns: number; minutes: number }> {
    const all = (faroState.get(STATE_KEY) as unknown as Record<string, DayRows> | undefined) ?? {};
    const span = Number.isFinite(days) && days > 0 ? Math.floor(days) : 1;
    const from = day(safeAt(now) - (span - 1) * 86_400_000);
    const sum = new Map<string, { turns: number; ms: number }>();
    for (const [d, rows] of Object.entries(all)) {
      if (d < from) continue;
      for (const [k, v] of Object.entries(rows)) {
        const cur = sum.get(k) ?? { turns: 0, ms: 0 };
        sum.set(k, { turns: cur.turns + (finite(v?.turns) ?? 0), ms: cur.ms + (finite(v?.ms) ?? 0) });
      }
    }
    return [...sum.entries()]
      .map(([k, v]) => {
        const [project, flow] = k.split("\u0000");
        return { project: project ?? "", flow: flow ?? "", turns: v.turns, minutes: Math.round(v.ms / 60_000) };
      })
      .sort((a, b) => b.turns - a.turns);
  }
}

// ── What each turn used ────────────────────────────────────────────────────────────────────────

type UsageAgent = { id: string };

/**
 * Reads what the turn that just ended used from the agent's `lastUsage`, once per report. Memory
 * is per daemon run; the last total cost seen is also kept on the agent (`faro.usage`), so a price
 * is still the change since the last turn after a restart.
 */
export class UsageMeter {
  private seen = new Map<string, UsageSeen>();
  /** Agents created in this daemon run: their first total cost is all one turn's. */
  private fresh = new Set<string>();

  created(agentId: string): void {
    this.fresh.add(agentId);
  }

  async read(paseo: PaseoApi, agent: UsageAgent, disjointCache: boolean): Promise<(TurnSpend & { model: string | null }) | null> {
    const ref = paseo.agents.ref(agent.id);
    const snap = (await ref.refresh().catch(() => null))?.agent as { lastUsage?: unknown; model?: string | null; metadata?: Record<string, unknown> | null } | undefined;
    const usage = readUsage(snap?.lastUsage);
    if (!usage) return null;
    const stored = snap?.metadata?.[USAGE_META] as { cost?: unknown } | undefined;
    const persisted: UsageSeen | null = typeof stored?.cost === "number" ? { key: "", cost: stored.cost } : null;
    const before = this.seen.get(agent.id) ?? persisted;
    const { spend, seen } = turnSpend(before, usage, { disjointCache, fresh: !before && this.fresh.has(agent.id) });
    this.seen.set(agent.id, seen);
    if (spend) {
      // The running totals ride along with the cost baseline: one small write per counted turn.
      const totals = readUsageTotals(snap?.metadata);
      const priced = finite(spend.usd);
      const usd = priced !== null ? (finite(totals?.usd) ?? 0) + priced : totals?.usd;
      await ref
        .setMetadata({ [USAGE_META]: { ...(seen.cost !== null ? { cost: seen.cost } : {}), tokens: (finite(totals?.tokens) ?? 0) + (finite(spend.tokens) ?? 0), ...(typeof usd === "number" ? { usd } : {}) } })
        .catch(() => undefined);
    } else if (seen.cost !== null && seen.cost !== before?.cost) {
      const totals = readUsageTotals(snap?.metadata);
      await ref.setMetadata({ [USAGE_META]: { cost: seen.cost, ...(totals ? { tokens: totals.tokens, ...(totals.usd !== null ? { usd: totals.usd } : {}) } : {}) } }).catch(() => undefined);
    }
    return spend ? { ...spend, model: snap?.model ?? null } : null;
  }

  forget(agentId: string): void {
    this.seen.delete(agentId);
    this.fresh.delete(agentId);
  }
}

// ── A mission's budget ─────────────────────────────────────────────────────────────────────────

export type BudgetAgent = { id: string; title?: string | null; cwd?: string | null; workspaceId?: string | null; metadata?: Readonly<Record<string, unknown>> | null; status?: string };
export type BudgetNote = { title: string; body: string; key: string };

export type BudgetDeps = {
  /** A push at the level of a question (it needs you), or nothing when that level keeps it in the inbox. */
  alert: (paseo: PaseoApi, agent: BudgetAgent, note: BudgetNote) => Promise<void>;
  now?: () => number;
};

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;

const spentText = (b: BudgetState, kind: "tokens" | "usd") => (kind === "usd" ? usdText(b.usd ?? 0) : `${tokenText(b.tokens)} tokens`);

/**
 * The spend of a mission and its budget. A mission is the lead that holds a confirmed contract and
 * the threads it delegated to; every turn of those adds to the lead's `faro.budget`. At 80 % the
 * user is asked (a card and a push at the level of a question); at 100 % the mission is stopped:
 * its progress reads "stopped", the agents that are mid-turn are told once to wrap up, and Faro's
 * own sends hold. Only a lead with a contract that has a budget is ever stopped. Checked at the end
 * of each turn: a single long turn can run past it, because nothing reports spend while it runs.
 */
export class Budgets {
  private chains = new Map<string, Promise<unknown>>();
  private readonly deps: BudgetDeps;
  private readonly now: () => number;

  constructor(deps: BudgetDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  private chain<T>(id: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    const settled = next.catch(() => undefined);
    this.chains.set(id, settled);
    void settled.then(() => {
      if (this.chains.get(id) === settled) this.chains.delete(id);
    });
    return next;
  }

  /** The lead of the mission an agent works for: itself, or the agent that delegated it (up to three steps). */
  async leadOf(paseo: PaseoApi, agent: BudgetAgent): Promise<BudgetAgent | null> {
    let cur: BudgetAgent = agent;
    for (let depth = 0; depth < 4; depth++) {
      if (contractOf(cur.metadata)) return cur;
      const parent = cur.metadata?.[DELEGATED_BY];
      if (typeof parent !== "string") return null;
      const snap = (await paseo.agents.ref(parent).refresh().catch(() => null))?.agent as BudgetAgent | undefined;
      if (!snap) return null;
      cur = { ...snap, id: parent };
    }
    return null;
  }

  /** Adds a turn's spend to its mission. Returns what it did: nothing, an ask, a stop, or a note that a dollar budget can't be checked. */
  async record(paseo: PaseoApi, agent: BudgetAgent, spend: TurnSpend): Promise<BudgetStep> {
    const lead = await this.leadOf(paseo, agent);
    if (!lead) return { kind: "none" };
    return this.chain(lead.id, async () => {
      const ref = paseo.agents.ref(lead.id);
      const fresh = ((await ref.refresh().catch(() => null))?.agent as BudgetAgent | undefined) ?? lead;
      const contract = contractOf(fresh.metadata);
      if (!contract) return { kind: "none" as const };
      // Never let a bad report (a NaN from a provider) poison the mission's stored totals.
      const spendSafe: TurnSpend = { ...spend, tokens: finite(spend.tokens) ?? 0, usd: finite(spend.usd) };
      const before = readBudgetState(fresh.metadata);
      let after = addSpend(before, spendSafe);
      const step = budgetStep(contract.budget, before, after, spendSafe);
      const at = new Date(this.now()).toISOString();
      if (step.kind === "warn") after = { ...after, warnedAt: at };
      if (step.kind === "stop") after = { ...after, warnedAt: after.warnedAt ?? at, stoppedAt: at };
      if (step.kind === "blind") after = { ...after, blindAt: at };
      await ref.setMetadata({ [BUDGET_META]: plain(after) });
      if (step.kind === "none") return step;
      const title = fresh.title ?? lead.title ?? "A mission";
      const kind = contract.budget?.kind ?? "tokens";
      await ref.timeline
        .append({ type: "plugin", id: `budget-${contract.id}-${step.kind}`, kind: BUDGET_KIND, version: 1, data: { at, step: step.kind } })
        .catch((e: unknown) => console.error("Faro: budget card:", e));
      if (step.kind === "warn") {
        await this.deps
          .alert(paseo, { ...fresh, id: lead.id }, { title: `${title} used ${Math.round(step.share * 100)}% of its budget`, body: `${spentText(after, kind)} of ${budgetText(contract.budget!)}. Keep going, add more or stop.`, key: `budget:${lead.id}:warn` })
          .catch((e) => console.error("Faro: budget notice:", e));
      } else if (step.kind === "stop") {
        await this.halt(paseo, lead.id, fresh, at);
        await this.deps
          .alert(paseo, { ...fresh, id: lead.id }, { title: `${title} reached its budget`, body: `${spentText(after, kind)} of ${budgetText(contract.budget!)}. It stopped; add more to carry on.`, key: `budget:${lead.id}:stop` })
          .catch((e) => console.error("Faro: budget notice:", e));
      }
      return step;
    });
  }

  /** The mission reads "stopped", and what is mid-turn is told once to wrap up. An idle agent is left alone: a message would start a turn that spends more. */
  private async halt(paseo: PaseoApi, leadId: string, lead: BudgetAgent, at: string): Promise<void> {
    const ref = paseo.agents.ref(leadId);
    const progress = progressOf(lead.metadata);
    if (progress && (progress.st === "run" || progress.st === "drift")) {
      await ref.setMetadata({ [MISSION_META]: plain(resolveDrift(progress, "stop", at)) }).catch((e: unknown) => console.error("Faro: budget stop:", e));
    }
    const running = new Set<string>();
    if (lead.status === "running") running.add(leadId);
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of page.entries) {
          const a = entry.agent as { id: string; status?: string; metadata?: Record<string, unknown> | null };
          if (a.status === "running" && a.metadata?.[DELEGATED_BY] === leadId) running.add(a.id);
        }
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
    } catch (e) {
      console.error("Faro: budget list:", e);
    }
    for (const id of running) await paseo.agents.ref(id).send(BUDGET_STEER, { activeTurnBehavior: "steer" }).catch((e: unknown) => console.error("Faro: budget steer:", e));
  }

  /** A budget card's button. */
  async act(paseo: PaseoApi, agentId: string, action: "keep" | "more" | "stop"): Promise<{ ok: boolean; message: string }> {
    return this.chain(agentId, async () => {
      const ref = paseo.agents.ref(agentId);
      const agent = (await ref.refresh().catch(() => null))?.agent as BudgetAgent | undefined;
      const contract = contractOf(agent?.metadata);
      if (!agent || !contract?.budget) return { ok: false, message: "There is no budget on this mission." };
      const state = readBudgetState(agent.metadata);
      const at = new Date(this.now()).toISOString();
      if (action === "keep") return { ok: true, message: state.stoppedAt ? "It stays stopped." : "Carrying on. It stops at 100%." };
      if (action === "stop") {
        if (state.stoppedAt) return { ok: true, message: "It is already stopped." };
        await ref.setMetadata({ [BUDGET_META]: plain({ ...state, warnedAt: state.warnedAt ?? at, stoppedAt: at }) });
        await this.halt(paseo, agentId, agent, at);
        return { ok: true, message: "Stopped the mission." };
      }
      const budget = raisedBudget(contract.budget);
      const next: Contract = { ...contract, budget };
      const { warnedAt: _w, stoppedAt: _s, ...rest } = state;
      await ref.setMetadata({ [CONTRACT_META]: plain(next), [BUDGET_META]: plain(rest) });
      // The mission we stopped carries on from where it was; one you stopped yourself stays stopped.
      const progress = progressOf(agent.metadata);
      if (state.stoppedAt && progress?.st === "stopped") {
        const { finishedAt: _f, ...open } = progress;
        await ref.setMetadata({ [MISSION_META]: plain({ ...open, st: "run" }) }).catch(() => undefined);
      }
      if (agent.cwd) await writeFile(join(agent.cwd, MISSION_FILE), formatMission(next), "utf8").catch(() => undefined);
      return { ok: true, message: `Budget raised to ${budgetText(budget)}.` };
    });
  }
}
