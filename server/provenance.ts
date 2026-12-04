/**
 * Provenance (Faro 1.14 C): which thread made each commit. When a turn starts Faro notes where HEAD
 * is (in memory, and in the agent's metadata so a daemon restart mid-turn loses nothing); when it
 * ends, the commits between that and HEAD are the turn's. One line per commit goes into
 * `~/.paseo/faro-provenance.jsonl`: hash, patch-id (so a rebased copy is still found), thread, model,
 * kind and what the turn was asked. Nothing in your repository changes, unless "Write a git note" is
 * on, which adds a note under `refs/notes/faro` (local: Faro never pushes it). No model, no network.
 */
import { spawn } from "node:child_process";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { normPath } from "../shared/path";
import { askOf, clipText } from "../shared/memory";
import { whyCommits, whyLine } from "../shared/why-contracts";
import { MAX_COMMITS, MAX_PROV, NOTES_REF, PROV_META, cleanProv, newest, noteText, parsePatchIds, parseProvs, parseRevList, provKey, provLine, CAPS, type ProvRecord } from "../shared/provenance";
import { writeFileAtomic } from "./atomic";
import { git } from "./git";
import { memory, projectOf, type ProjectId } from "./memory";
import { kindOf } from "./track";
import { turnEntries } from "./turns";
import { commitThreads, whyFor, whyTool, type WhyDeps } from "./why-tool";

/** The file may run this far past its limit before it is rewritten, so a full store isn't rewritten on every turn. */
const SLACK = 1.1;

// ── The file ──────────────────────────────────────────────────────────────────────────────────

/**
 * Every commit Faro credited to a thread, newest 20,000. Loaded the first time something asks,
 * appended to as records come, rewritten whole (atomically) once it runs a tenth past its limit.
 */
export class ProvStore {
  private file: string | null = null;
  private list: ProvRecord[] = [];
  private keys = new Set<string>();
  private loading: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private fileLines = 0;

  private readonly max: number;

  constructor(max = MAX_PROV) {
    this.max = max;
  }

  /** Keep the records in `file`. Until this is called (tests) they are memory only. */
  enable(file: string): void {
    this.file = file;
    this.loading = null;
    this.list = [];
    this.keys.clear();
    this.fileLines = 0;
  }

  get path(): string {
    return this.file ?? "";
  }

  ready(): Promise<void> {
    if (!this.loading) this.loading = this.load();
    return this.loading;
  }

  private async load(): Promise<void> {
    if (!this.file) return;
    let content = "";
    try {
      content = await readFile(this.file, "utf8");
    } catch {
      return;
    }
    const lines = content.split(/\r?\n/).filter((l) => l.trim()).length;
    const kept = newest(parseProvs(content), this.max);
    this.list = kept;
    this.keys = new Set(kept.map(provKey));
    this.fileLines = lines;
    // Over the limit, a hand-edited line, a repeated key: the file is rewritten to what was kept.
    if (kept.length !== lines) this.rewrite();
  }

  /** Every record, oldest first. */
  async records(): Promise<readonly ProvRecord[]> {
    await this.ready();
    return this.list;
  }

  /** Waits for what is queued to reach the disk. */
  async flush(): Promise<void> {
    for (let last = null; last !== this.writing; ) {
      last = this.writing;
      await last;
    }
  }

  private chain(step: () => Promise<void>): void {
    this.writing = this.writing.then(step).catch((error) => console.error("Faro: provenance:", error));
  }

  private rewrite(): void {
    if (!this.file) return;
    const file = this.file;
    // The snapshot is taken now, not when the queued write runs: an `add` that lands between the two
    // appends its records after this rewrite. Reading the list at execution time would write them in
    // the rewrite and append them again (a duplicate line, and a fileLines count that disagrees).
    const snapshot = this.list.slice();
    this.chain(async () => {
      await writeFileAtomic(file, snapshot.length ? `${snapshot.map(provLine).join("\n")}\n` : "");
      this.fileLines = snapshot.length;
    });
  }

  /** Keeps the records it doesn't hold yet. Returns how many were new. */
  async add(records: readonly ProvRecord[]): Promise<number> {
    await this.ready();
    const fresh: ProvRecord[] = [];
    for (const r of records) {
      if (this.keys.has(provKey(r))) continue;
      this.keys.add(provKey(r));
      fresh.push(r);
    }
    if (!fresh.length) return 0;
    this.list.push(...fresh);
    while (this.list.length > this.max) this.keys.delete(provKey(this.list.shift()!));
    const file = this.file;
    if (file) {
      this.chain(async () => {
        await mkdir(dirname(file), { recursive: true });
        await appendFile(file, `${fresh.map(provLine).join("\n")}\n`, "utf8");
        this.fileLines += fresh.length;
        if (this.fileLines > this.max * SLACK) this.rewrite();
      });
    }
    return fresh.length;
  }
}

export const provenance = new ProvStore();

// ── Git ───────────────────────────────────────────────────────────────────────────────────────

const PATCH_MAX = 4000;
const patchCache = new Map<string, string>();

/**
 * Runs `git log -p` for these commits straight into `git patch-id --stable`, so a large diff never
 * has to fit in memory. Null when either did not finish cleanly (git missing, a timeout, a bad hash).
 */
function patchIdOutput(cwd: string, hashes: readonly string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const base = { cwd, windowsHide: true } as const;
    const log = spawn("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", "log", "-p", "--no-color", "--no-ext-diff", "--no-textconv", "--no-merges", "--no-walk=unsorted", ...hashes, "--"], { ...base, stdio: ["ignore", "pipe", "ignore"] });
    const id = spawn("git", ["patch-id", "--stable"], { ...base, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    let closed = 0;
    let failed = false;
    let done = false;
    const finish = (text: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      log.kill();
      id.kill();
      resolve(text);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    const closing = (code: number | null) => {
      if (code !== 0) failed = true;
      if (++closed === 2) finish(failed ? null : out);
    };
    id.stdout.setEncoding("utf8");
    id.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    // `git patch-id` may stop reading (an error in a diff); the writer's broken pipe is not ours to report.
    id.stdin.on("error", () => undefined);
    log.stdout.on("error", () => undefined);
    log.stdout.pipe(id.stdin);
    log.on("error", () => finish(null));
    id.on("error", () => finish(null));
    log.on("close", closing);
    id.on("close", closing);
  });
}

/**
 * `git patch-id --stable` of each commit, keyed by the hash as given (short or full). A commit with
 * no patch (a merge, an empty one) is left out. A commit's patch-id never changes, so what was read
 * is kept for the session.
 */
export async function patchIdsOf(cwd: string, hashes: readonly string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const ask: string[] = [];
  const key = (hash: string) => `${normPath(cwd)}|${hash}`;
  for (const hash of new Set(hashes.filter((h) => /^[0-9a-f]{4,64}$/i.test(h)).map((h) => h.toLowerCase()))) {
    const hit = patchCache.get(key(hash));
    if (hit === undefined) ask.push(hash);
    else if (hit) result.set(hash, hit);
  }
  if (!ask.length) return result;
  const text = await patchIdOutput(cwd, ask, 20_000);
  // A failed read is not kept: only a real answer is.
  if (text === null) return result;
  const byCommit = parsePatchIds(text);
  for (const hash of ask) {
    const patch = [...byCommit].find(([sha]) => sha.startsWith(hash))?.[1] ?? "";
    patchCache.set(key(hash), patch);
    if (patchCache.size > PATCH_MAX) patchCache.delete(patchCache.keys().next().value as string);
    if (patch) result.set(hash, patch);
  }
  return result;
}

/** For tests: forget the patch-ids read so far. */
export function resetPatchCache(): void {
  patchCache.clear();
}

/** HEAD's hash; "" for a repository with no commit yet; null when git couldn't say. */
async function readHead(run: typeof git, cwd: string): Promise<string | null> {
  try {
    return (await run(cwd, ["rev-parse", "--verify", "-q", "HEAD"], { timeout: 3000 })).trim();
  } catch (error) {
    // `--verify -q` exits 1 and says nothing when there is no such commit.
    return (error as { code?: unknown }).code === 1 ? "" : null;
  }
}

// ── The recorder ──────────────────────────────────────────────────────────────────────────────

type HookAgent = { id: string; title: string | null; cwd: string; provider: string; background: boolean; metadata?: Readonly<Record<string, unknown>> | null };

/** Where a turn began: HEAD (empty for a repository with no commit yet), the work tree, when, and which turn. */
type Begun = { agentId: string; turnId: string | null; sha: string; top: string; at: number; shared: boolean };

/** One entry per turn, so a follow-up that starts before the last one's hook has run doesn't overwrite it. */
const turnKey = (agentId: string, turnId: string | null): string => `${agentId}|${turnId ?? ""}`;

export type ProvenanceDeps = {
  values: () => Promise<FaroValues | null>;
  store?: ProvStore;
  run?: typeof git;
  project?: (cwd: string) => Promise<ProjectId>;
  now?: () => number;
};

/** A turn that began more than this long ago does not count as "at the same time". */
const STALE_MS = 12 * 3_600_000;

/**
 * What the agent metadata kept of where a turn began, when the daemon restarted since. It counts only
 * for the turn it was written for: a note left by a turn that never ended is not this turn's start.
 */
function fromMetadata(meta: unknown, agentId: string, turnId: string | null): Begun | null {
  if (!meta || typeof meta !== "object") return null;
  const m = meta as Record<string, unknown>;
  if (typeof m.sha !== "string" || typeof m.top !== "string" || !m.top || typeof m.at !== "number") return null;
  if ((typeof m.turn === "string" ? m.turn : null) !== turnId) return null;
  return { agentId, turnId, sha: m.sha, top: m.top, at: m.at, shared: m.shared === true };
}

export class Provenance {
  private readonly active = new Map<string, Begun>();
  readonly deps: ProvenanceDeps;
  private readonly store: ProvStore;
  private readonly run: typeof git;
  private readonly now: () => number;
  private readonly projectFor: (cwd: string) => Promise<ProjectId>;
  private warnedNotes = false;

  constructor(deps: ProvenanceDeps) {
    this.deps = deps;
    this.store = deps.store ?? provenance;
    this.run = deps.run ?? git;
    this.now = deps.now ?? Date.now;
    this.projectFor = deps.project ?? projectOf;
  }

  /** A turn starts: note HEAD. Never throws. */
  async begin(paseo: PaseoApi | null, agent: HookAgent, turnId: string | null = null): Promise<void> {
    try {
      if ((await this.deps.values())?.provenance === false || agent.background || !agent.cwd) return;
      // Both at once: the turn waits on this, and neither needs the other.
      const [top, sha] = await Promise.all([
        this.run(agent.cwd, ["rev-parse", "--show-toplevel"], { timeout: 3000 }).then((out) => out.trim(), () => ""),
        readHead(this.run, agent.cwd),
      ]);
      if (!top || sha === null) return;
      const at = this.now();
      const mine: Begun = { agentId: agent.id, turnId, sha, top, at, shared: false };
      // Two threads in one folder at once: neither can say for sure which one made a commit there.
      for (const other of this.active.values()) {
        if (other.agentId !== agent.id && normPath(other.top) === normPath(top) && at - other.at < STALE_MS) other.shared = mine.shared = true;
      }
      this.active.set(turnKey(agent.id, turnId), mine);
      if (this.active.size > 500) this.active.delete(this.active.keys().next().value as string);
      void paseo?.agents.ref(agent.id).setMetadata({ [PROV_META]: { sha, top, at, turn: turnId, ...(mine.shared ? { shared: true } : {}) } }).catch(() => undefined);
    } catch (error) {
      console.error("Faro: provenance:", error instanceof Error ? error.message : error);
    }
  }

  /** A turn ended, whatever its outcome: the commits it made get their records. Returns them. Never throws. */
  async end(paseo: PaseoApi, agent: HookAgent, turnId: string | null): Promise<ProvRecord[]> {
    try {
      const key = turnKey(agent.id, turnId);
      const begun = this.active.get(key) ?? fromMetadata(agent.metadata?.[PROV_META], agent.id, turnId);
      this.active.delete(key);
      if (!begun) return [];
      // HEAD first, before anything slow: a follow-up turn may be about to commit.
      const reading = readHead(this.run, begun.top);
      // The note of where a turn began goes with the turn, unless the thread's next one has already written its own.
      if (![...this.active.values()].some((other) => other.agentId === agent.id)) void paseo.agents.ref(agent.id).setMetadata({ [PROV_META]: null }).catch(() => undefined);
      const values = await this.deps.values();
      const head = await reading;
      if (values?.provenance === false || !head || head === begun.sha) return [];
      // Commits dated before the turn began came in with a merge or a checkout, not from the turn.
      const since = Math.floor(begun.at / 1000) - 2;
      const out = await this.run(begun.top, ["rev-list", `--max-count=${MAX_COMMITS}`, `--max-age=${since}`, begun.sha ? `${begun.sha}..${head}` : head], { timeout: 10_000 }).catch(() => "");
      const shas = parseRevList(out);
      if (!shas.length) return [];

      const entries = await turnEntries(paseo, agent.id, turnId).catch(() => []);
      const ask = clipText(askOf(entries), CAPS.ask);
      const model = ((await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent as { model?: string | null } | undefined)?.model ?? "";
      const project = await this.projectFor(begun.top);
      const patches = await patchIdsOf(begun.top, shas);
      const at = new Date(this.now()).toISOString();
      const records = shas
        .map((sha) =>
          cleanProv({
            sha,
            patch: patches.get(sha) ?? "",
            agentId: agent.id,
            title: agent.title?.trim() || ask.split("\n")[0] || "Untitled",
            provider: agent.provider,
            model,
            kind: kindOf(agent.metadata, entries),
            turnId,
            ask,
            at,
            repo: begun.top,
            project: project.project,
            ...(begun.shared ? { shared: true as const } : {}),
          }),
        )
        .filter((r): r is ProvRecord => !!r);
      await this.store.add(records);
      if (values?.provenanceNotes) await this.writeNotes(begun.top, records);
      return records;
    } catch (error) {
      console.error("Faro: provenance:", error instanceof Error ? error.message : error);
      return [];
    }
  }

  /** A short note on each commit under `refs/notes/faro`. Local only; a repository that won't take one (no git identity) is left alone. */
  private async writeNotes(top: string, records: readonly ProvRecord[]): Promise<void> {
    for (const r of records) {
      try {
        await this.run(top, ["notes", `--ref=${NOTES_REF}`, "add", "-f", "-m", noteText(r), r.sha], { timeout: 8000 });
      } catch (error) {
        if (!this.warnedNotes) console.error("Faro: provenance: couldn't write a git note:", error instanceof Error ? error.message.split("\n")[0] : error);
        this.warnedNotes = true;
        return;
      }
    }
  }

  forget(agentId: string): void {
    for (const [key, begun] of this.active) if (begun.agentId === agentId) this.active.delete(key);
  }

  /** Tests: where a thread's turn is known to have begun. */
  began(agentId: string, turnId: string | null = null): Begun | undefined {
    return this.active.get(turnKey(agentId, turnId));
  }
}

// ── Wiring ────────────────────────────────────────────────────────────────────────────────────

export type ProvenanceWire = {
  /** `faro_why`, for `agent.open.before`. */
  tools(): AgentToolDefinition[];
  recorder: Provenance;
  dispose(): void;
};

export function registerProvenance(server: PluginServerContext, deps: ProvenanceDeps & { memory?: WhyDeps["memory"] }): ProvenanceWire {
  const store = deps.store ?? provenance;
  const recorder = new Provenance({ ...deps, store });
  const why: WhyDeps = { prov: store, memory: deps.memory ?? memory, patchIds: patchIdsOf, ...(deps.project ? { project: deps.project } : {}) };
  const tool = whyTool({ ...why, enabled: async () => (await deps.values())?.provenance !== false });

  // ── RPCs ── (reading what was recorded works while recording is off)
  server.handle(whyCommits, async ({ cwd, hashes }) => ({ items: await commitThreads(cwd, hashes, why) }));
  server.handle(whyLine, async ({ cwd, path, line }) => whyFor(cwd, path, line ?? null, why));

  // ── Hooks ──
  const removers: Array<() => void> = [];
  removers.push(
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      await recorder.begin(paseo, agent as HookAgent, turnId);
    }),
  );
  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo }) => {
      // Not awaited: the commits are read after the turn, and nothing waits on them.
      void recorder.end(paseo, agent as HookAgent, turnId);
    }),
  );
  removers.push(
    server.addHook("agent.archive.after", async ({ agent }) => {
      recorder.forget(agent.id);
    }),
  );

  return {
    tools: () => [tool],
    recorder,
    dispose() {
      for (const remove of removers) remove();
      removers.length = 0;
    },
  };
}
