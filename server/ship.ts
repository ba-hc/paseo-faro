/**
 * Faro 1.14 D, "Checked by Faro", on the daemon: gathers what Faro knows about a branch and hands
 * it to `shared/ship.ts`, which words it. Everything is read, nothing is run: the check runs Faro
 * recorded (`runsOf`) and the id of the files now (`treeOf`), the proof lab's verdict on the lead
 * agent, the hard checks and safety findings, the collision radar's last look, and which models
 * worked on the thread. A read that is slow or fails leaves its line out; it never holds the others.
 *
 * `faro.ship.evidence` is what Open PR asks for before it writes the description. The same block is
 * available to other daemon code through `block()`, for a pull request Faro opens as a draft.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { DELEGATED_BY, type FaroValues } from "../shared/contracts";
import { readEvidence } from "../shared/evidence";
import { MUTATE_META, PROOF_META, type RunRecord } from "../shared/lab";
import { mutateRecord, proofRecord } from "../shared/lab-contracts";
import { readRing } from "../shared/turns";
import { shipEvidence } from "../shared/ship-contracts";
import { shipBlock, shipLines, type ShipFacts, type ShipHard, type ShipRadar, type ShipWorker } from "../shared/ship";
import { latestBoot } from "./boot";
import { latestProblems } from "./problems";
import { latestSize } from "./size";
import { latestCoverage } from "./coverage";
import { fragileEvidence } from "./fragile";
import { houseEvidence } from "./house";
import { twiceEvidence } from "./twice";
import { envsEvidence } from "./envs";
import { latestBench } from "./bench";
import { breakingEvidence } from "./breaking";
import { readHardChecks } from "./hardchecks";
import { runsOf, treeOf } from "./lab";
import type { RadarState } from "./radar";

export type ShipAgent = { provider: string; model: string | null; workspaceId: string | null; metadata: Record<string, unknown> };

/** What the gather reads, so a test can hand it a repository and a few runs instead of a daemon. */
export type ShipIo = {
  now: () => number;
  tree: (cwd: string) => Promise<string | null>;
  runs: (cwd: string) => readonly RunRecord[];
  hard: (cwd: string) => Promise<ShipHard | null>;
  agent: (id: string) => Promise<ShipAgent | null>;
  /** The threads the lead delegated to, archived ones included: they worked on it too. */
  threads: (leadId: string) => Promise<ShipWorker[]>;
  radar: (who: { cwd: string; workspaceId: string | null }) => Promise<ShipRadar | null>;
  /** "Lines no test ran": the folder's last result (1.15). */
  coverage?: (cwd: string) => ShipFacts["cover"];
  /** "New problems": the folder's last comparison (1.16). */
  problems?: (cwd: string) => ShipFacts["problems"];
  /** "Build size": the folder's last comparison (1.17). */
  size?: (cwd: string) => ShipFacts["size"];
  /** "Faster or slower": the folder's last benchmark comparison (1.18). */
  bench?: (cwd: string) => ShipFacts["bench"];
  /** "Does it start?": the folder's last start (1.16). */
  boot?: (cwd: string) => ShipFacts["boot"];
  /** "Handle with care": the line for the branch's fragile files (1.16). */
  fragile?: (cwd: string) => Promise<string | null>;
  /** "House checks": the line for the repo's own rules found on the change (1.17). */
  house?: (cwd: string) => Promise<string | null>;
  /** "Breaking for clients": the line for the API contracts the change touches (1.17). */
  breaking?: (cwd: string) => Promise<string | null>;
  /** "Written twice": the line for new code that repeats code already in the repo (1.18). */
  twice?: (cwd: string) => Promise<string | null>;
  /** "Settings the change needs": the line for the environment variables the change starts or stops reading (1.18). */
  envs?: (cwd: string) => Promise<string | null>;
};

/** A read that takes longer than `ms`, or fails, is `none`: the block says less, never waits. */
async function within<T>(job: Promise<T>, ms: number, none: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      job.catch(() => none),
      new Promise<T>((done) => {
        timer = setTimeout(() => done(none), ms);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A synchronous reader can throw before `within` ever sees a promise: its line is left out instead. */
async function optional<T>(read: (() => T) | undefined): Promise<Awaited<T> | null> {
  if (!read) return null;
  try {
    return (await Promise.resolve().then(read)) ?? null;
  } catch {
    return null;
  }
}

/** Everything the block is made of, read now. */
export async function gatherShip(io: ShipIo, input: { cwd: string; agentId?: string | null }): Promise<ShipFacts> {
  const { cwd } = input;
  const agentId = input.agentId || null;
  const [tree, hard, agent] = await Promise.all([
    within(io.tree(cwd), 20_000, null),
    within(io.hard(cwd), 25_000, null),
    agentId ? within(io.agent(agentId), 5_000, null) : Promise.resolve(null),
  ]);
  const [threads, radar, fragile, house, breaking, envs, twice] = await Promise.all([
    agent && agentId ? within(io.threads(agentId), 8_000, [] as ShipWorker[]) : Promise.resolve([] as ShipWorker[]),
    within(io.radar({ cwd, workspaceId: agent?.workspaceId ?? null }), 3_000, null),
    io.fragile ? within(io.fragile(cwd), 8_000, null) : Promise.resolve(null),
    io.house ? within(io.house(cwd), 8_000, null) : Promise.resolve(null),
    io.breaking ? within(io.breaking(cwd), 12_000, null) : Promise.resolve(null),
    io.envs ? within(io.envs(cwd), 8_000, null) : Promise.resolve(null),
    // The first read of a commit builds its index (seconds on a big repo); later reads come from the cache.
    io.twice ? within(io.twice(cwd), 15_000, null) : Promise.resolve(null),
  ]);
  // These readers are synchronous: a throw is caught here, not left to crash the whole gather.
  const [cover, boot, problems, size, bench] = await Promise.all([
    optional(io.coverage && (() => io.coverage!(cwd))),
    optional(io.boot && (() => io.boot!(cwd))),
    optional(io.problems && (() => io.problems!(cwd))),
    optional(io.size && (() => io.size!(cwd))),
    optional(io.bench && (() => io.bench!(cwd))),
  ]);
  const proof = agent ? proofRecord.safeParse(agent.metadata[PROOF_META]) : null;
  const bite = agent ? mutateRecord.safeParse(agent.metadata[MUTATE_META]) : null;
  return {
    now: io.now(),
    tree,
    runs: io.runs(cwd),
    evidence: agent ? readEvidence(agent.metadata) : null,
    // Reading the proof needs the agent: without one it is unknown, which is not the same as "not run".
    proof: agent ? (proof?.success ? proof.data : null) : undefined,
    bite: bite?.success ? bite.data : null,
    cover,
    boot,
    problems,
    size,
    bench,
    fragile,
    house,
    breaking,
    envs,
    twice,
    hard,
    radar,
    who: agent ? { lead: { provider: agent.provider, model: agent.model, turns: readRing(agent.metadata).at(-1)?.n ?? null }, threads } : null,
  };
}

/** The markdown, and how many lines it has. Empty when Faro knows nothing worth saying. */
export async function shipFor(io: ShipIo, input: { cwd: string; agentId?: string | null }): Promise<{ markdown: string; lines: number }> {
  const facts = await gatherShip(io, input);
  const markdown = shipBlock(facts);
  return { markdown, lines: markdown ? shipLines(facts).length : 0 };
}

// ── The collision radar's last look, as lines ──────────────────────────────────────────────────

/**
 * The branches this workspace will conflict with, from the radar's last look. Null when Faro can't
 * say: the radar is off or hasn't looked, git is too old for it, or it couldn't compare every
 * workspace (an empty answer then would not mean "no conflicts").
 */
export function radarHitsOf(state: Pick<RadarState, "at" | "needsGit" | "checked" | "skipped" | "collisions"> | null | undefined, who: { workspaceId: string | null }): ShipRadar | null {
  if (!state || state.needsGit || !who.workspaceId) return null;
  const hits: ShipRadar["hits"] = [];
  for (const c of state.collisions) {
    const mine = c.a.workspaceId === who.workspaceId ? c.a : c.b.workspaceId === who.workspaceId ? c.b : null;
    if (!mine) continue;
    const other = mine === c.a ? c.b : c.a;
    hits.push({
      other: other.main ? other.branch || "main" : other.branch || other.title || "another branch",
      files: c.conflicts.slice(0, 6).map((f) => f.path),
      total: c.conflicts.length,
    });
  }
  if (!hits.length && (state.checked === 0 || state.skipped > 0)) return null;
  return { at: state.at, hits };
}

// ── Reading the daemon ─────────────────────────────────────────────────────────────────────────

type ListedAgent = { id?: string; provider?: string; model?: string | null; background?: boolean; metadata?: Record<string, unknown> | null };

const MAX_PAGES = 5;

/** The real reads: git and Faro's own records on this computer, and the daemon's agent list. */
export function daemonIo(paseo: PaseoApi, deps: { radarFor?: ShipIo["radar"] } = {}): ShipIo {
  return {
    now: Date.now,
    tree: (cwd) => treeOf(cwd),
    runs: (cwd) => runsOf(cwd),
    hard: (cwd) => readHardChecks(cwd),
    agent: async (id) => {
      const snap = (await paseo.agents.ref(id).refresh().catch(() => null))?.agent as { provider?: string; model?: string | null; workspaceId?: string | null; metadata?: Record<string, unknown> | null } | undefined;
      return snap ? { provider: snap.provider ?? "", model: snap.model ?? null, workspaceId: snap.workspaceId ?? null, metadata: snap.metadata ?? {} } : null;
    },
    threads: async (leadId) => {
      const out: ShipWorker[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await paseo.agents.list({ filter: { includeArchived: true }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of result.entries) {
          const a = (entry as { agent: unknown }).agent as ListedAgent;
          if (!a.background && a.metadata?.[DELEGATED_BY] === leadId) out.push({ provider: a.provider ?? "", model: a.model ?? null });
        }
        cursor = result.pageInfo.hasMore ? (result.pageInfo.nextCursor ?? undefined) : undefined;
        if (!cursor) break;
      }
      return out;
    },
    radar: deps.radarFor ?? (async () => null),
    coverage: (cwd) => latestCoverage(cwd),
    fragile: (cwd) => fragileEvidence(cwd),
    house: (cwd) => houseEvidence(cwd),
    breaking: (cwd) => breakingEvidence(cwd),
    envs: (cwd) => envsEvidence(cwd),
    twice: (cwd) => twiceEvidence(cwd),
    boot: (cwd) => latestBoot(cwd),
    problems: (cwd) => latestProblems(cwd),
    size: (cwd) => latestSize(cwd),
    bench: (cwd) => latestBench(cwd),
  };
}

export type ShipDeps = {
  /** Faro's settings, or null when they can't be read (the block is then on, as its default). */
  values: () => Promise<FaroValues | null>;
  /** The collision radar's last look at this workspace (`radarHitsOf` on the radar's state). Without it the block has no Conflicts line. */
  radarFor?: ShipIo["radar"];
};

export type ShipWire = {
  /** The block for a folder's branch, for daemon code that opens a pull request itself. Empty when the setting is off. */
  block(paseo: PaseoApi, cwd: string, agentId?: string | null): Promise<string>;
};

/** Registers `faro.ship.evidence`. */
export function registerShip(server: PluginServerContext, deps: ShipDeps): ShipWire {
  const block = async (paseo: PaseoApi, cwd: string, agentId: string | null): Promise<{ enabled: boolean; markdown: string; lines: number }> => {
    if ((await deps.values().catch(() => null))?.prEvidence === false) return { enabled: false, markdown: "", lines: 0 };
    // Absolute POSIX paths, drive-letter paths and Windows UNC paths (\\server\share) all count.
    if (!cwd || !/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(cwd)) return { enabled: true, markdown: "", lines: 0 };
    try {
      const made = await shipFor(daemonIo(paseo, { radarFor: deps.radarFor }), { cwd, agentId });
      return { enabled: true, ...(made.markdown.length > 12_000 ? { markdown: "", lines: 0 } : made) };
    } catch (error) {
      console.error("Faro: checked by Faro:", error);
      return { enabled: true, markdown: "", lines: 0 };
    }
  };
  server.handle(shipEvidence, async ({ cwd, agentId }, { paseo }) => ({ ...(await block(paseo, cwd, agentId ?? null)), at: new Date().toISOString() }));
  return { block: async (paseo, cwd, agentId) => (await block(paseo, cwd, agentId ?? null)).markdown };
}
