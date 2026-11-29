/**
 * Where the subscriptions go: agent turns and minutes per project and flow (chat, captain,
 * delegated work, critics, council, arena, Auto-Run, schedules), kept per day in faro-state. Plus
 * a soft per-agent turn budget: one push when an agent passes it.
 */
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
  if (typeof m["faro.council.id"] === "string" || role === "council" || role === "council-chair") return "council";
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

export class Spend {
  private started = new Map<string, number>();
  private turns = new Map<string, number>();
  private warned = new Set<string>();

  turnStarted(agentId: string, at = Date.now()): void {
    this.started.set(agentId, at);
  }

  /** Records the turn; returns the agent's turn count this daemon run. */
  turnEnded(agent: Parameters<typeof flowOf>[0] & { id: string; cwd?: string | null }, at = Date.now()): number {
    const began = this.started.get(agent.id);
    this.started.delete(agent.id);
    const ms = began ? Math.min(at - began, 3 * 3_600_000) : 0;
    const key = `${projectOf(agent.cwd)}\u0000${flowOf(agent)}`;
    const all = { ...((faroState.get(STATE_KEY) as unknown as Record<string, DayRows> | undefined) ?? {}) };
    const d = day(at);
    const rows = { ...(all[d] ?? {}) };
    const cur = rows[key] ?? { turns: 0, ms: 0 };
    rows[key] = { turns: cur.turns + 1, ms: cur.ms + ms };
    all[d] = rows;
    for (const k of Object.keys(all).sort().slice(0, Math.max(0, Object.keys(all).length - KEEP_DAYS))) delete all[k];
    faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
    const n = (this.turns.get(agent.id) ?? 0) + 1;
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
    const from = day(now - (days - 1) * 86_400_000);
    const sum = new Map<string, { turns: number; ms: number }>();
    for (const [d, rows] of Object.entries(all)) {
      if (d < from) continue;
      for (const [k, v] of Object.entries(rows)) {
        const cur = sum.get(k) ?? { turns: 0, ms: 0 };
        sum.set(k, { turns: cur.turns + v.turns, ms: cur.ms + v.ms });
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
