/**
 * Faro 1.13 P, the proof lab, wired to the daemon in one place so index.server.ts needs a
 * registration block, one dispose and one line after a turn: "Prove the tests" (red, then green, in
 * throwaway copies), "Which turn broke it" (a search over the turns Faro kept), "Flaky here" (a
 * log of every check run) and, from 1.14, "Do the tests bite?" (the check run on small faults put into
 * what the change added). Nothing here calls a model. A run starts only from a tap, or, with the
 * setting on, after a turn that changed tests and code in a repo whose check Faro may run on its own.
 * Stop kills the run in progress at once, not after it.
 *
 * The check command is detected here, on your folder: `checkCommand` when you tapped with it in
 * view, `runnableCheck` (trusted or allowed) for anything Faro starts by itself. A client never
 * sends one. Jobs run in the background and are polled; results are kept on the lead agent.
 */
import { isAbsolute } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { CHECKPOINT_META, DELEGATED_BY, type FaroValues } from "../shared/contracts";
import { BISECT_KIND, BISECT_META, MUTATE_KIND, MUTATE_META, PROOF_KIND, PROOF_META, bisectTell, flakes, mutateTell, mutateWhy, planProof, proofTell, ranMutate, splitChanges, type BisectRecord, type MutateRecord, type ProofRecord } from "../shared/lab";
import { bisectRecord, labBisect, labMutate, labProve, labState, labStop, labTell, mutateRecord, proofRecord } from "../shared/lab-contracts";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { observeChecks, checkCommand, runnableCheck, type Check } from "./check";
import { baseRef } from "./hardchecks";
import { checkpointAlive, currentBranch, readCheckpoint } from "./guard";
import { LabGate, cleanStale, recordRun, repoTop, runsOf, treeOf } from "./lab";
import { changedLinesOf, mutateDiffHunks, mutateWith, type DiffLine, type HunkOptions, type HunkSummary } from "./lab-mutate";
import { Stopped, bisectWith, changesSince, proveWith, snapshotNow, untrackedCount } from "./lab-run";
import { fixDepsOf } from "./review-wire";

type Job = { kind: "proof" | "bisect" | "mutate"; startedAt: string; step: { code: string; n: number; of: number }; stopRequested: boolean; abort: AbortController };

export type LabDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export type LabWire = {
  /** From `agent.turn.after`, for a completed turn: with Prove after turns on, proves it in the background. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, values: FaroValues | null): void;
  /** The gate that keeps at most one lab job per repository and two in all: anything else that runs the check in a copy goes through it. */
  gate: LabGate;
  /**
   * Faro 1.24, the fast diff-hunk gate: breaks only the given lines (or, without them, the lines your folder adds
   * against HEAD) and runs only the tests that reach them. Goes through the gate like every other lab job.
   */
  hunkGate(cwd: string, lines?: readonly DiffLine[], opts?: HunkOptions): Promise<HunkSummary | { refused: string }>;
  dispose(): void;
};

/** The diff-hunk gate on a folder, outside any gate: the lines given, or what the folder adds against HEAD. */
export async function diffHunkGate(cwd: string, lines?: readonly DiffLine[], opts: HunkOptions = {}): Promise<HunkSummary> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  return mutateDiffHunks(cwd, lines ?? (await changedLinesOf(cwd)), opts);
}

type HookAgent = { id: string; cwd?: string | null; background?: boolean; parentAgentId?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;
const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerLab(server: PluginServerContext, deps: LabDeps): LabWire {
  const gate = new LabGate(2);
  const jobs = new Map<string, Job>();
  /** Results for a folder with no lead agent to keep them on. */
  const memory = new Map<string, { proof?: ProofRecord; bisect?: BisectRecord; mutate?: MutateRecord }>();
  const MEMORY_MAX = 200;
  let disposed = false;
  /** The one delay in this module (waiting for the turn ring to be written); cleared on dispose. */
  const waits = new Set<{ timer: ReturnType<typeof setTimeout>; done: () => void }>();
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const wait = {
        done: resolve,
        timer: setTimeout(() => {
          waits.delete(wait);
          resolve();
        }, ms),
      };
      // Never keep the daemon (or a test process) alive only for this delay.
      (wait.timer as { unref?: () => void }).unref?.();
      waits.add(wait);
    });

  // A copy a crashed daemon left behind is removed once, now.
  void cleanStale().catch((error) => console.error("Faro: lab sweep:", error));

  // Every check run Faro makes is noted with the id of the files it ran on: the same files that both
  // passed and failed make the check flaky here. The id is taken when the run starts.
  const unobserve = observeChecks({
    start: (cwd) => treeOf(cwd).catch(() => null),
    done: (cwd, run, started) => {
      if (!run.command || run.timedOut) return;
      const command = run.command;
      void Promise.resolve(started).then((tree) => {
        if (typeof tree === "string" && tree) recordRun(cwd, { tree, command, ok: run.ok, at: new Date().toISOString(), ms: run.ms });
      });
    },
  });

  type Snap = { status?: string; cwd?: string; metadata?: Record<string, unknown> | null; archivedAt?: string | null };
  const read = async (paseo: PaseoApi, agentId: string): Promise<Snap | null> => ((await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined) ?? null;

  /** The turns Faro kept for this folder that are still on disk (a restore marks the rest). */
  const keptTurns = (meta: Record<string, unknown> | null | undefined, cwd: string): RingEntry[] => readRing(meta).filter((e) => !e.r && normPath(e.cwd) === normPath(cwd));

  const META = { proof: PROOF_META, bisect: BISECT_META, mutate: MUTATE_META } as const;
  const CARD = { proof: PROOF_KIND, bisect: BISECT_KIND, mutate: MUTATE_KIND } as const;

  const keep = async (paseo: PaseoApi, cwd: string, agentId: string | null, kind: Job["kind"], record: ProofRecord | BisectRecord | MutateRecord, card: boolean): Promise<void> => {
    // Kept within the card's own limits, so a long command or path can't make the result unreadable.
    const fit = { command: record.command.slice(0, 400), why: record.why.slice(0, 400) };
    const data = plain(
      kind === "proof"
        ? proofRecord.parse({ ...record, ...fit, tests: (record as ProofRecord).tests.map((t) => t.slice(0, 300)) })
        : kind === "bisect"
          ? bisectRecord.parse({ ...record, ...fit })
          : mutateRecord.parse({ ...record, ...fit }),
    );
    if (agentId) {
      const ref = paseo.agents.ref(agentId);
      await ref.setMetadata({ [META[kind]]: data }).catch((e: unknown) => console.error("Faro: lab result:", e));
      if (card) {
        await ref.timeline.append({ type: "plugin", id: `${kind}-${record.at}`, kind: CARD[kind], version: 1, data }).catch((e: unknown) => console.error("Faro: lab card:", e));
      }
    } else {
      const key = normPath(cwd);
      const mine = memory.get(key) ?? {};
      if (!memory.has(key) && memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value!);
      memory.set(key, { ...mine, [kind]: record });
    }
  };

  /** Runs `work` as the folder's job: one per repository, two in all, polled by the panel. */
  const start = async (cwd: string, kind: Job["kind"], work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    // A restart can begin during the git round-trip above; don't start a job into a disposed wire.
    if (disposed) return { ok: false, message: "Faro is restarting." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "The lab is already running here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { kind, startedAt: new Date().toISOString(), step: { code: "copy", n: 0, of: 0 }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: lab:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    if (kind === "mutate") return { ok: true, message: "Breaking your change in a few small ways and running the check in throwaway copies. Your files aren't touched." };
    return { ok: true, message: kind === "proof" ? "Running the check in throwaway copies. Your files aren't touched." : "Running the check on the turns Faro kept, in throwaway copies. Your files aren't touched." };
  };

  const ctxOf = (cwd: string, command: string, job: Job) => ({
    cwd,
    command,
    step: (code: string, n = 0, of = 0) => void (job.step = { code, n, of }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the run in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  type From = { base: string; turn: number | null; turnId: string | null };

  /** Where the old code is: the checkpoint before the lead's last turn, or where the branch forked. A string says why there is none. */
  const findFrom = async (paseo: PaseoApi, cwd: string, agentId: string | null, scope: "turn" | "branch"): Promise<From | string> => {
    if (scope === "turn") {
      if (agentId) {
        const e = keptTurns((await read(paseo, agentId))?.metadata, cwd).at(-1);
        if (e && (await checkpointAlive({ at: e.at, head: e.head, stash: e.stash, cwd: e.cwd, branch: e.branch }))) return { base: e.stash ?? e.head, turn: e.n, turnId: e.id };
      }
      return "Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.";
    }
    const base = await baseRef(cwd);
    return base ? { base, turn: null, turnId: null } : "There is no main branch to compare with here.";
  };

  // ── Prove the tests ──

  type ProveOptions = {
    paseo: PaseoApi;
    cwd: string;
    agentId: string | null;
    scope: "turn" | "branch";
    /** The command, detected by the caller under the rule that fits how this run started. */
    check: Check | null;
    /** Set for a run Faro started by itself: a result is dropped when a newer turn began meanwhile. */
    stale?: () => Promise<boolean>;
    /** Where the old code comes from, when the caller knows it (a turn that just ended). */
    from?: { base: string; turn: number | null; turnId: string | null };
  };

  const startProof = (o: ProveOptions): Promise<{ ok: boolean; message: string }> =>
    start(o.cwd, "proof", async (job) => {
      const at = new Date().toISOString();
      const save = async (record: ProofRecord, card: boolean) => {
        if (o.stale && (await o.stale())) return;
        await keep(o.paseo, o.cwd, o.agentId, "proof", record, card);
      };
      const bare = (why: string, base: string, verdict: ProofRecord["verdict"]): ProofRecord => ({
        at, scope: o.scope, turn: null, turnId: null, base, command: o.check?.command ?? "", verdict, why, tests: [], testsTotal: 0, changed: 0, red: null, green: null, redTail: "", greenTail: "", flakyBefore: false, canTell: false,
      });
      try {
        const from = o.from ?? (await findFrom(o.paseo, o.cwd, o.agentId, o.scope));
        if (typeof from === "string") {
          await save(bare(from, "", "inconclusive"), false);
          return;
        }
        const changes = await changesSince(o.cwd, from.base);
        const pre = planProof(changes, !!o.check);
        const { tests, rest } = splitChanges(changes);
        if (pre || !o.check) {
          const names = tests.filter((c) => c.status !== "D").map((c) => c.path);
          await save({ ...bare(pre?.why ?? "There is no check to run here.", from.base.slice(0, 12), pre?.verdict ?? "no-check"), turn: from.turn, turnId: from.turnId, tests: names.slice(0, 12), testsTotal: names.length, changed: rest.length }, false);
          return;
        }
        const core = await proveWith({ ...ctxOf(o.cwd, o.check.command, job), base: from.base, changes });
        const history = core.greenTree ? flakes(runsOf(o.cwd)).some((f) => f.tree === core.greenTree && !f.lab) : false;
        const record: ProofRecord = {
          at,
          scope: o.scope,
          turn: from.turn,
          turnId: from.turnId,
          base: core.base,
          command: o.check.command,
          verdict: core.verdict,
          why: core.why,
          tests: core.tests,
          testsTotal: core.testsTotal,
          changed: core.changed,
          red: core.red,
          green: core.green,
          redTail: core.redTail,
          greenTail: core.greenTail,
          flakyBefore: history,
          canTell: false,
        };
        record.canTell = proofTell(record) !== null;
        await save(record, !!record.red && !!record.green);
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        await save(bare(`Faro couldn't finish: ${firstLine(error)}`, "", "inconclusive"), false).catch(() => undefined);
        throw error;
      }
    });

  server.handle(labProve, async ({ cwd, agentId, scope }, { paseo }) => {
    // You tapped Prove with the command in view on the Checks tab: it may be a detected one.
    const check = isAbsolute(cwd) ? await checkCommand(cwd).catch(() => null) : null;
    return startProof({ paseo, cwd, agentId: agentId ?? null, scope, check });
  });

  // ── Do the tests bite? ──

  type MutateOptions = {
    paseo: PaseoApi;
    cwd: string;
    agentId: string | null;
    scope: "turn" | "branch";
    /** The command, detected by the caller: it runs only from a tap, so a detected check may run. */
    check: Check | null;
    /** The most faults to try (the setting). */
    max: number;
  };

  const startMutate = (o: MutateOptions): Promise<{ ok: boolean; message: string }> =>
    start(o.cwd, "mutate", async (job) => {
      const at = new Date().toISOString();
      const bare = (why: string, base: string, verdict: MutateRecord["verdict"], from?: From): MutateRecord => ({
        at, scope: o.scope, turn: from?.turn ?? null, turnId: from?.turnId ?? null, base, command: o.check?.command ?? "", verdict, why, planned: 0, caught: 0, slipped: 0, broke: 0, untried: 0, secs: 0, slips: [], canTell: false,
      });
      try {
        const from = await findFrom(o.paseo, o.cwd, o.agentId, o.scope);
        if (typeof from === "string") {
          await keep(o.paseo, o.cwd, o.agentId, "mutate", bare(from, "", "inconclusive"), false);
          return;
        }
        if (!o.check) {
          await keep(o.paseo, o.cwd, o.agentId, "mutate", bare(mutateWhy.noCheck, from.base.slice(0, 12), "no-check", from), false);
          return;
        }
        const core = await mutateWith({ ...ctxOf(o.cwd, o.check.command, job), base: from.base, max: o.max });
        const record: MutateRecord = {
          at,
          scope: o.scope,
          turn: from.turn,
          turnId: from.turnId,
          base: core.base,
          command: o.check.command,
          verdict: core.verdict,
          why: core.why,
          planned: core.planned,
          caught: core.caught,
          slipped: core.slipped,
          broke: core.broke,
          untried: core.untried,
          secs: core.secs,
          slips: core.slips,
          canTell: false,
        };
        record.canTell = mutateTell(record) !== null;
        await keep(o.paseo, o.cwd, o.agentId, "mutate", record, ranMutate(record.verdict, record.planned));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        await keep(o.paseo, o.cwd, o.agentId, "mutate", bare(`Faro couldn't finish: ${firstLine(error)}`, "", "inconclusive"), false).catch(() => undefined);
        throw error;
      }
    });

  server.handle(labMutate, async ({ cwd, agentId, scope }, { paseo }) => {
    // You tapped it with the command in view on the Checks tab: it may be a detected one, as with Prove.
    const check = isAbsolute(cwd) ? await checkCommand(cwd).catch(() => null) : null;
    const values = await deps.values().catch(() => null);
    return startMutate({ paseo, cwd, agentId: agentId ?? null, scope, check, max: values?.labMutants ?? 6 });
  });

  // ── Which turn broke it ──

  server.handle(labBisect, async ({ cwd, agentId }, { paseo }) => {
    const check = isAbsolute(cwd) ? await checkCommand(cwd).catch(() => null) : null;
    if (!check) return { ok: false, message: "There is no check to run here." };
    const snap = await read(paseo, agentId);
    if (!snap) return { ok: false, message: "That agent is gone." };
    const branch = await currentBranch(cwd).catch(() => null);
    // Only the turns whose files are still on this branch and in git, oldest first, ending at the newest that is.
    let turns = keptTurns(snap.metadata, cwd).filter((e) => e.branch === branch);
    const alive: RingEntry[] = [];
    for (const e of [...turns].reverse()) {
      if (!(await checkpointAlive({ at: e.at, head: e.head, stash: e.stash, cwd: e.cwd, branch: e.branch }))) break;
      alive.unshift(e);
    }
    turns = alive;
    if (!turns.length) return { ok: false, message: "Faro has no kept turn for this folder to look through." };
    return start(cwd, "bisect", async (job) => {
      const at = new Date().toISOString();
      const empty = (why: string): BisectRecord => ({ at, command: check.command, outcome: "inconclusive", why, turns: turns.length, turn: null, tail: "", stat: "", probes: 0, untracked: 0 });
      try {
        const now = await snapshotNow(cwd);
        const commits = [...turns.map((e) => e.stash ?? e.head), now];
        const core = await bisectWith({ ...ctxOf(cwd, check.command, job), commits });
        const e = core.turn === null ? null : turns[core.turn]!;
        const record: BisectRecord = {
          at,
          command: check.command,
          outcome: core.outcome,
          why: core.why,
          turns: turns.length,
          turn: e && core.turn !== null ? { n: e.n, id: e.id, prompt: redactSecrets(e.p), at: e.at, before: commits[core.turn]!.slice(0, 12), after: core.turn + 1 === turns.length ? "now" : commits[core.turn + 1]!.slice(0, 12) } : null,
          tail: core.tail,
          stat: core.stat,
          probes: core.probes,
          untracked: await untrackedCount(cwd),
        };
        await keep(paseo, cwd, agentId, "bisect", record, true);
      } catch (error) {
        if (error instanceof Stopped) return;
        await keep(paseo, cwd, agentId, "bisect", empty(`Faro couldn't finish: ${firstLine(error)}`), false).catch(() => undefined);
        throw error;
      }
    });
  });

  server.handle(labStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The run in progress is killed now, its copy removed, and the job ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  // ── What the Checks tab shows ──

  server.handle(labState, async ({ cwd, agentId }, { paseo }) => {
    const key = normPath(cwd);
    const check = isAbsolute(cwd) ? await checkCommand(cwd).catch(() => null) : null;
    const snap = agentId ? await read(paseo, agentId) : null;
    const meta = snap?.metadata ?? null;
    const mem = memory.get(key);
    const proof = proofRecord.safeParse(meta?.[PROOF_META]);
    const bisect = bisectRecord.safeParse(meta?.[BISECT_META]);
    const mutate = mutateRecord.safeParse(meta?.[MUTATE_META]);
    const runs = runsOf(cwd);
    const flake = flakes(runs)[0] ?? null;
    const job = jobs.get(key) ?? null;
    return {
      check: check ? { command: check.command, source: check.source } : null,
      turns: snap ? keptTurns(meta, cwd).length : 0,
      job: job ? { kind: job.kind, startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null,
      proof: proof.success ? proof.data : (mem?.proof ?? null),
      bisect: bisect.success ? bisect.data : (mem?.bisect ?? null),
      mutate: mutate.success ? mutate.data : (mem?.mutate ?? null),
      flaky: flake ? { command: flake.command, pass: flake.pass, fail: flake.fail, lab: flake.lab } : null,
      runs: runs.length,
    };
  });

  // ── Tell the agent ──

  server.handle(labTell, async ({ agentId, kind }, { paseo }) => {
    const snap = await read(paseo, agentId);
    if (!snap) return { ok: false, message: "That agent is gone.", queued: false };
    const stored = kind === "proof" ? proofRecord.safeParse(snap.metadata?.[PROOF_META]) : kind === "bisect" ? bisectRecord.safeParse(snap.metadata?.[BISECT_META]) : mutateRecord.safeParse(snap.metadata?.[MUTATE_META]);
    if (!stored.success) return { ok: false, message: "There is no result to send.", queued: false };
    const text = kind === "proof" ? proofTell(stored.data as ProofRecord) : kind === "bisect" ? bisectTell(stored.data as BisectRecord) : mutateTell(stored.data as MutateRecord);
    if (!text) return { ok: false, message: "This result has nothing to tell the agent.", queued: false };
    // Sent now, or queued for the end of the turn when the agent is working, through the same send and
    // queue Fix uses. Not through Fix's merge: its combined message is worded for a pull request and says to push.
    const via = fixDepsOf(paseo);
    const message = redactSecrets(text);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  // ── After a turn (with Prove after turns on) ──

  const afterTurn: LabWire["afterTurn"] = (paseo, agent, turnId, values) => {
    if (disposed || values?.labProve !== "auto") return;
    if (agent.background || agent.parentAgentId || typeof agent.metadata?.[DELEGATED_BY] === "string" || !agent.cwd) return;
    const cwd = agent.cwd;
    void (async () => {
      const snap = await read(paseo, agent.id);
      const cp = readCheckpoint(snap?.metadata?.[CHECKPOINT_META]);
      if (!snap || snap.archivedAt || !cp || busy(snap.status) || !(await checkpointAlive(cp))) return;
      // Faro starts this on its own, so only a check it may run on its own: trusted files, or one you allowed.
      const check = await runnableCheck(cwd).catch(() => null);
      if (!check) return;
      const base = cp.stash ?? cp.head;
      const { tests, rest } = splitChanges(await changesSince(cwd, base));
      if (!tests.length || !rest.length) return;
      // The ring entry is written by the turns module about now; its number is for the card.
      await pause(2500);
      if (disposed) return;
      // Archived during the wait: its card is gone, so don't spend a proof on it.
      const latest = await read(paseo, agent.id);
      if (!latest || latest.archivedAt) return;
      const entry = keptTurns(latest.metadata, cwd).find((e) => e.id === (turnId ?? cp.at));
      await startProof({
        paseo,
        cwd,
        agentId: agent.id,
        scope: "turn",
        check,
        from: { base, turn: entry?.n ?? null, turnId: entry?.id ?? turnId ?? null },
        // A newer turn replaces the checkpoint: this proof is about files that have moved on.
        stale: async () => {
          const now = await read(paseo, agent.id);
          return !now || !!now.archivedAt || busy(now.status) || readCheckpoint(now.metadata?.[CHECKPOINT_META])?.at !== cp.at;
        },
      });
    })().catch((error) => console.error("Faro: lab auto:", error));
  };

  return {
    afterTurn,
    gate,
    async hunkGate(cwd, lines, opts) {
      if (disposed) return { refused: "Faro is shutting down." };
      const at = isAbsolute(cwd) ? await repoTop(cwd) : null;
      if (!at) return { refused: "This folder isn't in a git repository." };
      const release = gate.acquire(at.top);
      if (typeof release === "string") return { refused: release };
      try {
        return await diffHunkGate(cwd, lines, opts);
      } finally {
        release();
      }
    },
    dispose() {
      disposed = true;
      unobserve();
      for (const wait of waits) {
        clearTimeout(wait.timer);
        wait.done();
      }
      waits.clear();
      memory.clear();
      for (const job of jobs.values()) {
        job.stopRequested = true;
        job.abort.abort();
      }
    },
  };
}
