import type { PaseoApi } from "@getpaseo/client";
import { LABEL_ROLE, ROLE_JUDGE, SWARM_META, type FaroProfile, type FaroValues } from "../shared/contracts";
import { laneLabel, pickConfig, vendorOf } from "../shared/router";
import { readProfiles } from "./faro";
import { routeMeta, routeNow } from "./fleet";
import { gitSummary } from "./git";

/** One model's attempt in a best-of-N arena. */
type Candidate = { agentId: string; workspaceId: string | null; cwd: string; provider: string; title: string | null; state: "running" | "done" | "failed" };

/** A best-of-N run, keyed by the swarm id Faro stored on each candidate. */
type Arena = {
  id: string;
  size: number;
  prompt: string;
  root: string;
  projectId: string | null;
  title: string;
  candidates: Map<string, Candidate>;
  judged: boolean;
};

type AgentLike = { id: string; workspaceId?: string | null; cwd: string; provider: string; title?: string | null; metadata?: Record<string, unknown> | null };

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

/** Reads the arena fields Faro stored on a candidate, or null when the agent is not one. */
function arenaOf(agent: AgentLike): Omit<Arena, "candidates" | "judged"> | null {
  const m = agent.metadata ?? {};
  const id = text(m[SWARM_META.id]);
  const root = text(m[SWARM_META.root]);
  if (!id || !root) return null;
  return {
    id,
    size: Math.max(2, Number(m[SWARM_META.size]) || 2),
    prompt: text(m[SWARM_META.prompt]) ?? "",
    root,
    projectId: text(m[SWARM_META.project]),
    title: text(m[SWARM_META.title]) ?? "Arena",
  };
}

export class Arenas {
  private arenas = new Map<string, Arena>();

  /** Registers a new candidate. Returns false for agents outside any arena. */
  track(agent: AgentLike, state: Candidate["state"] = "running"): Arena | null {
    const info = arenaOf(agent);
    if (!info) return null;
    let arena = this.arenas.get(info.id);
    if (!arena) {
      arena = { ...info, candidates: new Map(), judged: false };
      this.arenas.set(info.id, arena);
    }
    const prev = arena.candidates.get(agent.id);
    arena.candidates.set(agent.id, {
      agentId: agent.id,
      workspaceId: agent.workspaceId ?? null,
      cwd: agent.cwd,
      provider: agent.provider,
      title: agent.title ?? prev?.title ?? null,
      state: prev && state === "running" && prev.state !== "running" ? prev.state : state,
    });
    return arena;
  }

  /**
   * After a daemon restart the map is empty. Rebuild one arena from the agent list so the judge
   * still sees every candidate, not only the one that just finished.
   */
  async recover(paseo: PaseoApi, swarmId: string): Promise<void> {
    if (this.arenas.get(swarmId)?.candidates.size) return;
    try {
      const page = await paseo.agents.list();
      let judged = false;
      for (const entry of page.entries as Array<{ agent: AgentLike & { status?: string } }>) {
        const agent = entry.agent;
        if (text(agent.metadata?.["faro.arena"]) === swarmId) judged = true;
        if (text(agent.metadata?.[SWARM_META.id]) !== swarmId) continue;
        const status = agent.status ?? "";
        this.track(agent, status === "running" || status === "initializing" ? "running" : status === "error" ? "failed" : "done");
      }
      // A judge from before the restart already covers this arena.
      const arena = this.arenas.get(swarmId);
      if (arena && judged) arena.judged = true;
    } catch (error) {
      console.error("Faro: arena recover:", error);
    }
  }

  /** Marks a candidate finished and returns its arena when every candidate is done and unjudged. */
  finish(agent: AgentLike, failed: boolean): Arena | null {
    const arena = this.track(agent, failed ? "failed" : "done");
    if (!arena || arena.judged) return null;
    const all = [...arena.candidates.values()];
    if (all.length < arena.size || all.some((c) => c.state === "running")) return null;
    arena.judged = true;
    return arena;
  }

  forget(agentId: string): void {
    for (const arena of this.arenas.values()) arena.candidates.delete(agentId);
  }
}

/** A judge from another vendor than the candidates when the host has one, else the default. */
function pickJudge(profiles: FaroProfile[], defaultId: string | null, used: Set<string>): FaroProfile | null {
  const vendor = (p: FaroProfile) => p.provider.split("/")[0] ?? p.provider;
  const usedVendors = new Set([...used].map((p) => p.split("/")[0] ?? p));
  return profiles.find((p) => !usedVendors.has(vendor(p))) ?? profiles.find((p) => p.id === defaultId) ?? profiles[0] ?? null;
}

/** Starts a read-only judge in the project's root folder that compares every candidate. */
export async function startJudge(
  paseo: PaseoApi,
  arena: Arena,
  values: FaroValues | null = null,
): Promise<{ agentId: string; workspaceId: string; lane: string } | null> {
  const candidates = [...arena.candidates.values()];

  // The router knows which subscriptions have quota left; profiles are the fallback.
  let config: { provider: string; thinkingOptionId?: string } | null = null;
  let lane = "";
  let meta: Record<string, string> = {};
  try {
    const result = await routeNow(paseo, values, { kind: "review", avoidVendors: [...new Set(candidates.map((c) => vendorOf(c.provider, null)))] });
    const pick = result.picks[0];
    if (pick && pick.score > -5) {
      config = pickConfig(pick);
      lane = laneLabel(pick);
      meta = routeMeta(pick, "review");
    }
  } catch (error) {
    console.error("Faro: judge routing failed, using profiles:", error);
  }
  if (!config) {
    const { profiles, defaultId } = await readProfiles(paseo);
    const judge = pickJudge(profiles, defaultId, new Set(candidates.map((c) => c.provider)));
    if (!judge) throw new Error("No agent profile for the judge.");
    config = { provider: judge.provider, ...(judge.thinkingOptionId ? { thinkingOptionId: judge.thinkingOptionId } : {}) };
    lane = judge.name;
  }

  const root = await gitSummary(arena.root);
  const lines = await Promise.all(
    candidates.map(async (c, i) => {
      const g = await gitSummary(c.cwd);
      const branch = g.branch ? `branch \`${g.branch}\`` : "no branch";
      const state = c.state === "failed" ? " · failed" : "";
      return `${i + 1}. ${c.title ?? c.agentId.slice(0, 8)} · ${c.provider} · ${branch} · +${g.additions} −${g.deletions} uncommitted${state}\n   Folder: ${c.cwd}`;
    }),
  );
  const prompt = [
    `Judge the arena "${arena.title}". ${candidates.length} candidates got the same task, each in its own worktree.`,
    "",
    `Base: branch \`${root.branch ?? "main"}\` of ${arena.root}. Use \`git merge-base\` for the exact fork point.`,
    "",
    "## Candidates",
    ...lines,
    "",
    "## Task",
    arena.prompt || "(task text not saved)",
  ].join("\n");

  const agent = {
    config,
    prompt,
    title: `Judge · ${arena.title}`.slice(0, 70),
    labels: { [LABEL_ROLE]: ROLE_JUDGE },
    metadata: { ...meta, "faro.role": ROLE_JUDGE, "faro.arena": arena.id },
  };
  try {
    const ws = await paseo.workspaces.create({
      source: { kind: "directory", path: arena.root, ...(arena.projectId ? { projectId: arena.projectId } : {}) },
      title: `Judge · ${arena.title}`.slice(0, 70),
    });
    const created = await ws.agents.create(agent);
    return { agentId: created.id, workspaceId: ws.id, lane };
  } catch (error) {
    // The root folder may already be open elsewhere; judge from the first candidate's workspace.
    const host = candidates.find((c) => c.workspaceId)?.workspaceId;
    if (!host) throw error;
    const created = await paseo.workspaces.ref(host).agents.create(agent);
    return { agentId: created.id, workspaceId: host, lane };
  }
}
