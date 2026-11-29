import type { PaseoApi } from "./paseo";
import { LABEL_ROLE, ROLE_JUDGE, SWARM_META, type FaroProfile, type FaroValues } from "../shared/contracts";
import { laneLabel, pickConfig, vendorOf } from "../shared/router";
import { readProfiles } from "./faro";
import { routeMeta, routeNow } from "./fleet";
import { gitSummary } from "./git";
import { runCheck, type CheckRun } from "./check";
import { failureExcerpt } from "../shared/clean";
import { inBatches } from "./batch";

/** One model's attempt in a best-of-N arena. `archived`: the user archived it before it finished. */
type Candidate = {
  agentId: string;
  workspaceId: string | null;
  cwd: string;
  provider: string;
  model: string | null;
  title: string | null;
  state: "running" | "done" | "failed" | "archived";
};

/** A best-of-N run, keyed by the swarm id Faro stored on each candidate. */
export type Arena = {
  id: string;
  size: number;
  prompt: string;
  root: string;
  projectId: string | null;
  title: string;
  candidates: Map<string, Candidate>;
  judged: boolean;
};

type AgentLike = {
  id: string;
  workspaceId?: string | null;
  cwd: string;
  provider: string;
  model?: string | null;
  title?: string | null;
  metadata?: Record<string, unknown> | null;
};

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

/** Arena ids already judged, kept after the arena itself is dropped. A cap keeps it small. */
const JUDGED_CAP = 500;

export class Arenas {
  private arenas = new Map<string, Arena>();
  private judgedIds = new Set<string>();

  /** Registers a new candidate. Returns null for agents outside any arena. */
  track(agent: AgentLike, state: Candidate["state"] = "running"): Arena | null {
    const info = arenaOf(agent);
    if (!info || this.judgedIds.has(info.id)) return null;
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
      model: agent.model ?? prev?.model ?? null,
      title: agent.title ?? prev?.title ?? null,
      state: prev && state === "running" && prev.state !== "running" ? prev.state : state,
    });
    return arena;
  }

  /** Every agent on the host, page by page. */
  private async listAll(paseo: PaseoApi): Promise<Array<AgentLike & { status?: string; archivedAt?: string | null }>> {
    const out: Array<AgentLike & { status?: string; archivedAt?: string | null }> = [];
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ filter: { includeArchived: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const entry of page.entries as Array<{ agent: AgentLike & { status?: string; archivedAt?: string | null } }>) out.push(entry.agent);
      const info = (page as { pageInfo?: { hasMore?: boolean; nextCursor?: string | null } }).pageInfo;
      cursor = info?.hasMore ? (info.nextCursor ?? undefined) : undefined;
    } while (cursor);
    return out;
  }

  /**
   * After a daemon restart the map is empty. Rebuild one arena from the agent list so the judge
   * still sees every candidate, not only the one that just finished. `force` re-reads it even when
   * the arena is known, to confirm a candidate that never registered really doesn't exist.
   */
  async recover(paseo: PaseoApi, swarmId: string, force = false): Promise<void> {
    if (this.judgedIds.has(swarmId)) return;
    if (!force && this.arenas.get(swarmId)?.candidates.size) return;
    try {
      let judged = false;
      for (const agent of await this.listAll(paseo)) {
        if (text(agent.metadata?.["faro.arena"]) === swarmId) judged = true;
        if (text(agent.metadata?.[SWARM_META.id]) !== swarmId) continue;
        const status = agent.status ?? "";
        const known = this.arenas.get(swarmId)?.candidates.get(agent.id);
        // What the hooks saw this session beats a listing that may lag behind them.
        if (known && known.state !== "running") continue;
        this.track(
          agent,
          agent.archivedAt ? "archived" : status === "running" || status === "initializing" ? "running" : status === "error" ? "failed" : "done",
        );
      }
      // A judge from before the restart already covers this arena.
      const arena = this.arenas.get(swarmId);
      if (arena && judged) this.close(arena);
    } catch (error) {
      console.error("Faro: arena recover:", error);
    }
  }

  /** Every candidate stopped running, and as many registered as the arena expects. */
  private ready(arena: Arena): boolean {
    const all = [...arena.candidates.values()];
    return all.length >= arena.size && !all.some((c) => c.state === "running");
  }

  /** Judged: its candidates leave memory, only the id stays so it is never judged twice. */
  private close(arena: Arena): void {
    arena.judged = true;
    this.arenas.delete(arena.id);
    this.judgedIds.add(arena.id);
    if (this.judgedIds.size > JUDGED_CAP) this.judgedIds.delete(this.judgedIds.values().next().value!);
  }

  /** Marks a candidate finished and returns its arena when every candidate is done and unjudged. */
  finish(agent: AgentLike, failed: boolean): Arena | null {
    const arena = this.track(agent, failed ? "failed" : "done");
    if (!arena || arena.judged || !this.ready(arena)) return null;
    this.close(arena);
    return arena;
  }

  /**
   * `finish`, plus the case where fewer candidates exist than the arena expected: a launch that
   * failed half-way. When everyone registered has stopped, a fresh listing confirms nobody else
   * is coming, and the arena settles with the candidates it has.
   */
  async settle(paseo: PaseoApi, agent: AgentLike, failed: boolean): Promise<Arena | null> {
    const swarmId = text(agent.metadata?.[SWARM_META.id]);
    if (!swarmId) return null;
    await this.recover(paseo, swarmId);
    const done = this.finish(agent, failed);
    if (done) return done;
    const arena = this.arenas.get(swarmId);
    if (!arena || arena.judged) return null;
    const all = [...arena.candidates.values()];
    if (all.length >= arena.size || all.some((c) => c.state === "running")) return null;
    await this.recover(paseo, swarmId, true);
    const again = this.arenas.get(swarmId);
    if (!again || again.judged || [...again.candidates.values()].some((c) => c.state === "running")) return null;
    this.close(again);
    return again;
  }

  /**
   * A candidate was archived. It no longer holds the arena open: it counts as finished, and the
   * arena is returned when that was the last one running.
   */
  async forget(paseo: PaseoApi | null, agentId: string): Promise<Arena | null> {
    for (const arena of this.arenas.values()) {
      const c = arena.candidates.get(agentId);
      if (!c) continue;
      if (c.state === "running") c.state = "archived";
      if (arena.judged) return null;
      if (this.ready(arena)) {
        this.close(arena);
        return arena;
      }
      if (!paseo || [...arena.candidates.values()].some((x) => x.state === "running")) return null;
      // Fewer registered than expected: confirm nobody else is coming before settling.
      await this.recover(paseo, arena.id, true);
      const again = this.arenas.get(arena.id);
      if (!again || again.judged || [...again.candidates.values()].some((x) => x.state === "running")) return null;
      this.close(again);
      return again;
    }
    return null;
  }
}

/** A judge from another vendor than the candidates when the host has one, else the default. */
function pickJudge(profiles: FaroProfile[], defaultId: string | null, usedVendors: Set<string>): FaroProfile | null {
  return profiles.find((p) => !usedVendors.has(providerVendor(p.provider, null))) ?? profiles.find((p) => p.id === defaultId) ?? profiles[0] ?? null;
}

/**
 * The vendor behind a provider: "opencode/deepseek-v4" or "opencode" running a DeepSeek model is
 * DeepSeek, not OpenCode, so the judge doesn't share a vendor with a candidate through a gateway.
 */
function providerVendor(provider: string, model: string | null): string {
  const slash = provider.indexOf("/");
  return vendorOf(provider, model ?? (slash >= 0 ? provider.slice(slash + 1) : null));
}

/** The check result under a candidate: PASS with its time, or FAIL with the lines that matter. */
export function checkLines(run: CheckRun | null): string[] {
  if (!run?.command) return [];
  const secs = Math.max(1, Math.round(run.ms / 1000));
  if (run.ok) return [`   Check: PASS (${secs} s)`];
  const why = run.timedOut ? "timed out" : `exit ${run.code ?? "?"}`;
  const excerpt = failureExcerpt(run.output, 700)
    .split("\n")
    .map((l) => `     ${l}`)
    .join("\n");
  return [`   Check: FAIL (${why}, ${secs} s)`, excerpt];
}

/** Starts a read-only judge in the project's root folder that compares every candidate. */
export async function startJudge(
  paseo: PaseoApi,
  arena: Arena,
  values: FaroValues | null = null,
): Promise<{ agentId: string; workspaceId: string; lane: string } | null> {
  // An archived candidate's worktree may be gone; the judge compares the rest.
  const candidates = [...arena.candidates.values()].filter((c) => c.state !== "archived");
  if (candidates.length === 0) return null;
  const usedVendors = new Set(candidates.map((c) => providerVendor(c.provider, c.model)));

  // The router knows which subscriptions have quota left; profiles are the fallback.
  let config: { provider: string; thinkingOptionId?: string } | null = null;
  let lane = "";
  let meta: Record<string, string> = {};
  try {
    const result = await routeNow(paseo, values, { kind: "review", avoidVendors: [...usedVendors] });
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
    const judge = pickJudge(profiles, defaultId, usedVendors);
    if (!judge) throw new Error("No agent profile for the judge.");
    config = { provider: judge.provider, ...(judge.thinkingOptionId ? { thinkingOptionId: judge.thinkingOptionId } : {}) };
    lane = judge.name;
  }

  const root = await gitSummary(arena.root);
  // The project's check in every worktree, on the daemon, before the judge wakes: real PASS/FAIL
  // instead of the judge spending turns running it, and candidates that don't build are flagged.
  const checks = await inBatches(
    candidates.map((c) => () => runCheck(c.cwd).catch((): CheckRun | null => null)),
    2,
  );
  const lines = await Promise.all(
    candidates.map(async (c, i) => {
      const g = await gitSummary(c.cwd);
      const branch = g.branch ? `branch \`${g.branch}\`` : "no branch";
      const state = c.state === "failed" ? " · failed" : "";
      return [
        `${i + 1}. ${c.title ?? c.agentId.slice(0, 8)} · ${c.provider} · ${branch} · +${g.additions} −${g.deletions} uncommitted${state}`,
        `   Folder: ${c.cwd}`,
        ...checkLines(checks[i] ?? null),
      ].join("\n");
    }),
  );
  const ran = checks.find((r) => r?.command)?.command ?? null;
  const prompt = [
    `Judge the arena "${arena.title}". ${candidates.length} candidates got the same task, each in its own worktree.`,
    "",
    `Base: branch \`${root.branch ?? "main"}\` of ${arena.root}. Use \`git merge-base\` for the exact fork point.`,
    ...(ran
      ? [
          "",
          `Faro already ran \`${ran}\` in each worktree (results below, measured). Don't re-run it for a candidate unless you need more output. A candidate whose check fails is out unless every candidate fails; then compare how close each got.`,
        ]
      : []),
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
