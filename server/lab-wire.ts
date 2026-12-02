/**
 * Faro 1.13 P, the proof lab, wired to the daemon in one place so index.server.ts needs a
 * registration block, one dispose and one line after a turn: "Prove the tests" (red, then green, in
 * throwaway copies), "Which turn broke it" (a search over the turns Faro kept) and "Flaky here" (a
 * log of every check run). Nothing here calls a model. A run starts only from a tap, or, with the
 * setting on, after a turn that changed tests and code in a repo whose check Faro may run on its own.
 *
 * The check command is detected here, on your folder: `checkCommand` when you tapped with it in
 * view, `runnableCheck` (trusted or allowed) for anything Faro starts by itself. A client never
 * sends one. Jobs run in the background and are polled; results are kept on the lead agent.
 */
import { isAbsolute } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { CHECKPOINT_META, DELEGATED_BY, type FaroValues } from "../shared/contracts";
import { BISECT_KIND, BISECT_META, PROOF_KIND, PROOF_META, bisectTell, flakes, planProof, proofTell, splitChanges, type BisectRecord, type ProofRecord } from "../shared/lab";
import { bisectRecord, labBisect, labProve, labState, labStop, labTell, proofRecord } from "../shared/lab-contracts";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { observeChecks, checkCommand, runnableCheck, type Check } from "./check";
import { baseRef } from "./hardchecks";
import { checkpointAlive, currentBranch, readCheckpoint } from "./guard";
import { LabGate, cleanStale, recordRun, repoTop, runsOf, treeOf } from "./lab";
import { Stopped, bisectWith, changesSince, proveWith, snapshotNow, untrackedCount } from "./lab-run";
import { fixDepsOf } from "./review-wire";

type Job = { kind: "proof" | "bisect"; startedAt: string; step: { code: string; n: number; of: number }; stopRequested: boolean };

export type LabDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export type LabWire = {
  /** From `agent.turn.after`, for a completed turn: with Prove after turns on, proves it in the background. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, values: FaroValues | null): void;
  dispose(): void;
};

type HookAgent = { id: string; cwd?: string | null; background?: boolean; parentAgentId?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;
const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerLab(server: PluginServerContext, deps: LabDeps): LabWire {
  const gate = new LabGate(2);
  const jobs = new Map<string, Job>();
  /** Results for a folder with no lead agent to keep them on. */
  const memory = new Map<string, { proof?: ProofRecord; bisect?: BisectRecord }>();
  let disposed = false;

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

  type Snap = { status?: string; cwd?: string; metadata?: Record<string, unknown> | null };
  const read = async (paseo: PaseoApi, agentId: string): Promise<Snap | null> => ((await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined) ?? null;

  /** The turns Faro kept for this folder that are still on disk (a restore marks the rest). */
  const keptTurns = (meta: Record<string, unknown> | null | undefined, cwd: string): RingEntry[] => readRing(meta).filter((e) => !e.r && normPath(e.cwd) === normPath(cwd));

  const keep = async (paseo: PaseoApi, cwd: string, agentId: string | null, kind: "proof" | "bisect", record: ProofRecord | BisectRecord, card: boolean): Promise<void> => {
    // Kept within the card's own limits, so a long command or path can't make the result unreadable.
    const fit = { command: record.command.slice(0, 400), why: record.why.slice(0, 400) };
    const data = plain(kind === "proof" ? proofRecord.parse({ ...record, ...fit, tests: (record as ProofRecord).tests.map((t) => t.slice(0, 300)) }) : bisectRecord.parse({ ...record, ...fit }));
    if (agentId) {
      const ref = paseo.agents.ref(agentId);
      await ref.setMetadata({ [kind === "proof" ? PROOF_META : BISECT_META]: data }).catch((e: unknown) => console.error("Faro: lab result:", e));
      if (card) {
        await ref.timeline
          .append({ type: "plugin", id: `${kind}-${record.at}`, kind: kind === "proof" ? PROOF_KIND : BISECT_KIND, version: 1, data })
          .catch((e: unknown) => console.error("Faro: lab card:", e));
      }
    } else {
      const mine = memory.get(normPath(cwd)) ?? {};
      memory.set(normPath(cwd), kind === "proof" ? { ...mine, proof: record as ProofRecord } : { ...mine, bisect: record as BisectRecord });
    }
  };

  /** Runs `work` as the folder's job: one per repository, two in all, polled by the panel. */
  const start = async (cwd: string, kind: Job["kind"], work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "The lab is already running here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { kind, startedAt: new Date().toISOString(), step: { code: "copy", n: 0, of: 0 }, stopRequested: false };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: lab:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: kind === "proof" ? "Running the check in throwaway copies. Your files aren't touched." : "Running the check on the turns Faro kept, in throwaway copies. Your files aren't touched." };
  };

  const ctxOf = (cwd: string, command: string, job: Job) => ({
    cwd,
    command,
    step: (code: string, n = 0, of = 0) => void (job.step = { code, n, of }),
    stopped: () => job.stopRequested || disposed,
  });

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
        // Where the old code is: the checkpoint before the lead's last turn, or where the branch forked.
        let from = o.from ?? null;
        if (!from && o.scope === "turn" && o.agentId) {
          const e = keptTurns((await read(o.paseo, o.agentId))?.metadata, o.cwd).at(-1);
          if (e && (await checkpointAlive({ at: e.at, head: e.head, stash: e.stash, cwd: e.cwd, branch: e.branch }))) from = { base: e.stash ?? e.head, turn: e.n, turnId: e.id };
        }
        if (!from && o.scope === "turn") {
          await save(bare("Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.", "", "inconclusive"), false);
          return;
        }
        if (!from) {
          const base = await baseRef(o.cwd);
          if (!base) {
            await save(bare("There is no main branch to compare with here.", "", "inconclusive"), false);
            return;
          }
          from = { base, turn: null, turnId: null };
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
    return { ok: true, message: "Stopping after the run in progress." };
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
    const runs = runsOf(cwd);
    const flake = flakes(runs)[0] ?? null;
    const job = jobs.get(key) ?? null;
    return {
      check: check ? { command: check.command, source: check.source } : null,
      turns: snap ? keptTurns(meta, cwd).length : 0,
      job: job ? { kind: job.kind, startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null,
      proof: proof.success ? proof.data : (mem?.proof ?? null),
      bisect: bisect.success ? bisect.data : (mem?.bisect ?? null),
      flaky: flake ? { command: flake.command, pass: flake.pass, fail: flake.fail, lab: flake.lab } : null,
      runs: runs.length,
    };
  });

  // ── Tell the agent ──

  server.handle(labTell, async ({ agentId, kind }, { paseo }) => {
    const snap = await read(paseo, agentId);
    if (!snap) return { ok: false, message: "That agent is gone.", queued: false };
    const stored = kind === "proof" ? proofRecord.safeParse(snap.metadata?.[PROOF_META]) : bisectRecord.safeParse(snap.metadata?.[BISECT_META]);
    if (!stored.success) return { ok: false, message: "There is no result to send.", queued: false };
    const text = kind === "proof" ? proofTell(stored.data as ProofRecord) : bisectTell(stored.data as BisectRecord);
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
      if (!snap || !cp || busy(snap.status) || !(await checkpointAlive(cp))) return;
      // Faro starts this on its own, so only a check it may run on its own: trusted files, or one you allowed.
      const check = await runnableCheck(cwd).catch(() => null);
      if (!check) return;
      const base = cp.stash ?? cp.head;
      const { tests, rest } = splitChanges(await changesSince(cwd, base));
      if (!tests.length || !rest.length) return;
      // The ring entry is written by the turns module about now; its number is for the card.
      await new Promise((done) => setTimeout(done, 2500));
      const entry = keptTurns((await read(paseo, agent.id))?.metadata, cwd).find((e) => e.id === (turnId ?? cp.at));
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
          return !now || busy(now.status) || readCheckpoint(now.metadata?.[CHECKPOINT_META])?.at !== cp.at;
        },
      });
    })().catch((error) => console.error("Faro: lab auto:", error));
  };

  return {
    afterTurn,
    dispose() {
      disposed = true;
      unobserve();
      for (const job of jobs.values()) job.stopRequested = true;
    },
  };
}
