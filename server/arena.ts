import type { PaseoApi } from "./paseo";
import { JUDGE_META, LABEL_ROLE, ROLE_JUDGE, SWARM_META, type ArenaWhy, type FaroProfile, type FaroValues } from "../shared/contracts";
import { laneLabel, pickConfig, vendorOf } from "../shared/router";
import { readProfiles } from "./faro";
import { routeMeta, routeNow } from "./fleet";
import { git, gitSummary } from "./git";
import { runCheck, type CheckRun } from "./check";
import { failureExcerpt } from "../shared/clean";
import { inBatches } from "./batch";
import { treeOf } from "./lab";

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

/** A swarm's size from metadata: at least two, at most the 16 a person can reasonably compare. */
function arenaSize(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(16, Math.max(2, Math.floor(n))) : 2;
}

/** Reads the arena fields Faro stored on a candidate, or null when the agent is not one. */
function arenaOf(agent: AgentLike): Omit<Arena, "candidates" | "judged"> | null {
  const m = agent.metadata ?? {};
  const id = text(m[SWARM_META.id]);
  const root = text(m[SWARM_META.root]);
  if (!id || !root) return null;
  return {
    id,
    size: arenaSize(m[SWARM_META.size]),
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
  /** Arenas Faro decided without a judge, kept for "Judge anyway" (the oldest go first). */
  private decided = new Map<string, Arena>();

  /** Keeps an arena Faro decided by its check, so "Judge anyway" finds its candidates. */
  remember(arena: Arena): void {
    this.decided.set(arena.id, arena);
    if (this.decided.size > 50) this.decided.delete(this.decided.keys().next().value!);
  }

  /**
   * An arena and its judges as the agent list has them, without touching what is tracked: for
   * "Judge anyway" after a restart, and for a second judge when the first was unsure.
   */
  async load(paseo: PaseoApi, swarmId: string): Promise<{ arena: Arena | null; judges: string[] }> {
    const kept = this.decided.get(swarmId);
    const judges: string[] = [];
    let arena: Arena | null = kept ? { ...kept, candidates: new Map(kept.candidates) } : null;
    for (const agent of await this.listAll(paseo)) {
      if (text(agent.metadata?.["faro.arena"]) === swarmId && !agent.archivedAt) judges.push(agent.id);
      if (kept || text(agent.metadata?.[SWARM_META.id]) !== swarmId) continue;
      const info = arenaOf(agent);
      if (!info) continue;
      arena ??= { ...info, candidates: new Map(), judged: true };
      const status = agent.status ?? "";
      arena.candidates.set(agent.id, {
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        cwd: agent.cwd,
        provider: agent.provider,
        model: agent.model ?? null,
        title: agent.title ?? null,
        state: agent.archivedAt ? "archived" : status === "running" || status === "initializing" ? "running" : status === "error" ? "failed" : "done",
      });
    }
    return { arena, judges };
  }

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
      // An archive is the user's decision: a late turn/finish hook must not bring the candidate
      // back into the comparison (its worktree may already be gone).
      state: prev?.state === "archived" ? "archived" : prev && state === "running" && prev.state !== "running" ? prev.state : state,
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
      // Archive is the user's final word, whether the attempt was still running or had finished:
      // it must neither hold the arena open nor be compared as a live candidate.
      if (c.state !== "archived") c.state = "archived";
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

// ── Before a judge: what the check already decides (1.20) ─────────────────────────────────────

/** How many tests a check's output says failed, from the summary lines test runners print; null when it says no number. Pure, for tests. */
export function failedTests(output: string): number | null {
  const counts: number[] = [];
  // "3 failed" (jest, vitest, pytest, cargo), "3 failing" (mocha), "Tests: 3 failed", "3 tests failed".
  for (const m of output.matchAll(/\b(\d+)\s+(?:tests?\s+)?(?:failed|failing|failures?)\b/gi)) counts.push(Number(m[1]));
  // node:test and TAP: "# fail 3".
  for (const m of output.matchAll(/^#\s*fail\s+(\d+)/gim)) counts.push(Number(m[1]));
  // unittest: "FAILED (failures=2, errors=1)".
  for (const m of output.matchAll(/FAILED\s*\(([^)]*)\)/g)) {
    const f = Number(/failures=(\d+)/.exec(m[1]!)?.[1] ?? 0) + Number(/errors=(\d+)/.exec(m[1]!)?.[1] ?? 0);
    if (f) counts.push(f);
  }
  // go test: one "--- FAIL:" per test.
  const go = output.match(/^\s*--- FAIL:/gm)?.length ?? 0;
  if (go) counts.push(go);
  const real = counts.filter((n) => Number.isFinite(n));
  return real.length ? Math.max(...real) : null;
}

/**
 * One candidate as the pre-pass sees it: its check (`ok` null when none ran or it timed out),
 * the failed tests it reports, how many lines it changed, and its files' tree id.
 */
export type ArenaRow = { agentId: string; ok: boolean | null; failed: number | null; size: number | null; tree: string | null };
export type ArenaPick = { agentId: string; why: ArenaWhy };

/**
 * What the check already decides, so no judge is started (1.20):
 * - exactly one candidate that changed something passes: that one;
 * - every one fails: the closest, by failed tests, then by the smaller diff;
 * - the ones that pass made the same change (one tree): either.
 * Anything else, or any candidate whose check didn't run, goes to a judge. Pure, for tests.
 */
export function arenaPrePass(rows: ReadonlyArray<ArenaRow>): ArenaPick | null {
  if (rows.length < 2 || rows.some((r) => r.ok === null)) return null;
  const real = rows.filter((r) => r.size !== 0);
  if (!real.length) return null;
  const pass = real.filter((r) => r.ok);
  if (pass.length === 1) return { agentId: pass[0]!.agentId, why: "only-pass" };
  if (pass.length === 0) {
    const big = Number.POSITIVE_INFINITY;
    const ranked = [...real].sort((a, b) => (a.failed ?? big) - (b.failed ?? big) || (a.size ?? big) - (b.size ?? big));
    const [best, next] = ranked;
    if (!best || best.failed === null) return null;
    if (next && next.failed === best.failed && next.size === best.size) return null;
    return { agentId: best.agentId, why: "closest" };
  }
  if (pass.every((r) => r.tree && r.tree === pass[0]!.tree)) return { agentId: pass[0]!.agentId, why: "same" };
  return null;
}

/** True when a judge's answer ends unsure ("CONFIDENCE: low"): a stronger judge takes a second look. Pure, for tests. */
export function judgeUnsure(answer: string | null | undefined): boolean {
  const all = [...(answer ?? "").matchAll(/\bconfidence\b\s*\**\s*[:：=-]\s*\**\s*`?\s*(high|medium|low)\b/gi)];
  return all.length > 0 && all.at(-1)![1]!.toLowerCase() === "low";
}

/** Each candidate's check, summary, size and tree, read once: the pre-pass and the judge's brief share it. */
export type ArenaRead = {
  candidates: Candidate[];
  checks: Array<CheckRun | null>;
  summaries: Array<Awaited<ReturnType<typeof gitSummary>>>;
  rows: ArenaRow[];
  base: Awaited<ReturnType<typeof gitSummary>>;
};

/** Lines changed since the fork from the arena's root, untracked files included: the tree against the fork. */
async function diffSize(cwd: string, rootHead: string | null, tree: string | null): Promise<number | null> {
  if (!rootHead || !tree) return null;
  try {
    const fork = (await git(cwd, ["merge-base", "HEAD", rootHead])).trim();
    if (!fork) return null;
    const stat = await git(cwd, ["diff", "--numstat", fork, tree]);
    return stat
      .split("\n")
      .map((l) => l.split("\t"))
      .reduce((sum, [a, d]) => sum + (Number(a) || 0) + (Number(d) || 0), 0);
  } catch {
    return null;
  }
}

/** The project's check in every worktree, on the daemon, two at a time, with each one's size and tree. */
export async function readArena(arena: Arena): Promise<ArenaRead> {
  // An archived candidate's worktree may be gone; the rest are compared.
  const candidates = [...arena.candidates.values()].filter((c) => c.state !== "archived");
  const base = await gitSummary(arena.root);
  const rootHead = (await git(arena.root, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
  const checks = await inBatches(
    candidates.map((c) => () => runCheck(c.cwd).catch((): CheckRun | null => null)),
    2,
  );
  const summaries = await Promise.all(candidates.map((c) => gitSummary(c.cwd)));
  const read = await Promise.all(
    candidates.map(async (c, i): Promise<ArenaRow> => {
      const run = checks[i] ?? null;
      const tree = await treeOf(c.cwd).catch(() => null);
      return {
        agentId: c.agentId,
        ok: run?.command && !run.timedOut ? run.ok : null,
        failed: run?.command && !run.ok ? failedTests(run.output) : run?.ok ? 0 : null,
        size: await diffSize(c.cwd, rootHead, tree),
        tree,
      };
    }),
  );
  // The pre-pass picks a winner without a judge: a candidate whose turn failed half-way is never that, even when
  // its partial change passes the check. It stays in `candidates`, `checks` and `summaries`, so a judge still sees it.
  const rows = read.filter((_, i) => candidates[i]!.state !== "failed");
  return { candidates, checks, summaries, rows, base };
}

/**
 * Starts a read-only judge in the project's root folder that compares every candidate. It starts on
 * a mid-tier model (1.20) and says how sure it is; only when it says it is unsure does a max-tier
 * judge (`escalate`) take a second look. `read`: the checks the pre-pass already ran.
 */
export async function startJudge(
  paseo: PaseoApi,
  arena: Arena,
  values: FaroValues | null = null,
  opts: { read?: ArenaRead; escalate?: boolean; after?: string } = {},
): Promise<{ agentId: string; workspaceId: string; lane: string } | null> {
  // Nothing to compare: don't spend a judge (or every candidate's check) on one candidate.
  if (!opts.read && [...arena.candidates.values()].filter((c) => c.state !== "archived").length < 2) return null;
  const read = opts.read ?? (await readArena(arena));
  const candidates = read.candidates;
  if (candidates.length < 2) return null;
  const usedVendors = new Set(candidates.map((c) => providerVendor(c.provider, c.model)));

  // The router knows which subscriptions have quota left; profiles are the fallback.
  let config: { provider: string; thinkingOptionId?: string } | null = null;
  let lane = "";
  let meta: Record<string, string> = {};
  // "std": unsure, it hands over to a max-tier judge; "max": the last word; "profile": no router data.
  // An escalated judge is always the last word, even if the router had to fall back to a lower tier.
  let tier: "std" | "max" | "profile" = opts.escalate ? "max" : "profile";
  try {
    const result = await routeNow(paseo, values, { kind: "review", avoidVendors: [...usedVendors], ...(opts.escalate ? {} : { ceiling: "std" as const }) }, arena.root);
    const pick = result.picks[0];
    if (pick && pick.score > -5) {
      config = pickConfig(pick);
      lane = laneLabel(pick);
      meta = routeMeta(pick, "review");
      tier = opts.escalate || pick.lane.tier === "max" || pick.lane.tier === "ultra" ? "max" : "std";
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

  const root = read.base;
  // The project's check ran in every worktree, on the daemon, before the judge wakes: real PASS/FAIL
  // instead of the judge spending turns running it, and candidates that don't build are flagged.
  const checks = read.checks;
  const lines = await Promise.all(
    candidates.map(async (c, i) => {
      const g = read.summaries[i] ?? (await gitSummary(c.cwd));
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
    ...(opts.escalate ? ["", "A first judge compared them and wasn't sure. Look harder at what tells them apart."] : []),
    "",
    "End with one line, `CONFIDENCE: high`, `CONFIDENCE: medium` or `CONFIDENCE: low`: low when the rubric can't tell the best apart or you couldn't check what matters.",
  ].join("\n");

  const agent = {
    config,
    prompt,
    title: `Judge · ${arena.title}`.slice(0, 70),
    labels: { [LABEL_ROLE]: ROLE_JUDGE },
    metadata: { ...meta, "faro.role": ROLE_JUDGE, "faro.arena": arena.id, [JUDGE_META.tier]: tier, ...(opts.after ? { [JUDGE_META.after]: opts.after } : {}) },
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
