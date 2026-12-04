/**
 * `faro_affected` (Faro 1.16 B): the test files that import the code an agent changed, with one chain each
 * and the command that runs just those, read from the repository's imports by `server/affected.ts`. Plain
 * text, short. The same file wires the Checks tab's calls: `faro.affected.read` (the card),
 * `faro.affected.run` and `.stop` (one run in a throwaway copy, behind the lab's gate), and
 * `faro.affected.tell` (queue the list to the lead, the way the lab's Tell does). Nothing here calls a model,
 * pushes or sends anything off this computer; a run starts only from a tap.
 */
import { isAbsolute } from "node:path";
import { defineAgentTool, type AgentToolDefinition, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { MAX_LISTED, affectedText, affectedWhy, answerFor, everythingText, tellText, tooBigText, type Answer } from "../shared/affected";
import { affectedRead, affectedRecord, affectedRun, affectedStop, affectedTell, type AffectedResult } from "../shared/affected-contracts";
import { READ_ONLY_ROLES, type FaroValues } from "../shared/contracts";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readRing, type RingEntry } from "../shared/turns";
import { branchChanges, changesIn, computeAffected, pathChanges, runAffectedWith, type Changed } from "./affected";
import { checkCommand } from "./check";
import { projectPath } from "./context-tool";
import { checkpointAlive } from "./guard";
import { gitTopOf } from "./git";
import { LabGate, RUN_TIMEOUT_MS, repoTop } from "./lab";
import { Stopped } from "./lab-run";
import type { PaseoApi } from "./paseo";
import { fixDepsOf } from "./review-wire";
import { faroState } from "./state";
import { trustState } from "./trust";

/** The one static line added to an agent's instructions while the tool is on. */
export const AFFECTED_NOTE = "- `faro_affected` lists the test files that import the code you changed and the command that runs just those: run them while you work, and the project check once before you finish.";

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => redactSecrets(String(error instanceof Error ? error.message : error).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

export type AffectedToolDeps = {
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tool until it reopens. */
  enabled: () => Promise<boolean>;
};

/** `faro_affected`, for agents that work in a git project. */
export function affectedTool(deps: AffectedToolDeps): AgentToolDefinition {
  return defineAgentTool({
    name: "faro_affected",
    title: "Which tests reach my change",
    description:
      "Which test files import the code you changed, directly or through other files, read from this repository's own imports (TypeScript and JavaScript, Python, Go), with one chain each and the command that runs just those. Run those while you work and the project check once before you finish, instead of the whole suite after every edit. With no paths it uses your uncommitted changes plus the branch's since it forked. It says 'run everything' when a file every test depends on changed (package.json, a tsconfig, a lockfile, a runner's config). Tests that run your code as a program, or read a file when they run, aren't found by imports. Plain text; no model, no network.",
    input: z.object({
      paths: z.array(z.string().min(1).max(300)).max(40).optional().describe("Only these files (relative to the project's root), as if they were what changed; leave out for everything this branch changed"),
    }),
    async execute({ paths }, { agent }) {
      if (!(await deps.enabled())) return { text: "The affected-tests tool is turned off in Faro's settings." };
      const cwd = agent.cwd;
      try {
        if (!cwd || !isAbsolute(cwd) || !(await repoTop(cwd))) return { text: affectedWhy.noGit };
        let changes;
        if (paths?.length) {
          const mine = paths.map((p) => (/[\0\r\n]/.test(p) ? null : projectPath(p, cwd))).filter((p): p is string => !!p);
          if (!mine.length) return { text: "Those paths are outside this project. Give paths relative to the project's root." };
          changes = await pathChanges(cwd, mine);
        } else changes = (await branchChanges(cwd)).changes;
        const [answer, check] = await Promise.all([computeAffected(cwd, changes), checkCommand(cwd).catch(() => null)]);
        return { text: redactSecrets(affectedText(answer, { check: check?.command ?? null })) };
      } catch {
        return { isError: true, text: "Couldn't read this repository's imports." };
      }
    },
  });
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "affectedResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last run. */
export function noteAffected(cwd: string, record: AffectedResult): void {
  const all = stored();
  all[normPath(cwd)] = record;
  const keys = Object.keys(all);
  if (keys.length > FOLDERS_KEPT) {
    const at = (key: string): string => String((all[key] as { at?: unknown } | undefined)?.at ?? "");
    for (const key of keys.sort((a, b) => (at(a) < at(b) ? -1 : 1)).slice(0, keys.length - FOLDERS_KEPT)) delete all[key];
  }
  faroState.set(RESULTS_KEY, JSON.parse(JSON.stringify(all)));
}

/**
 * The last run for a folder, with `tree`: the id of the files it ran on (`treeOf` in lab.ts). The result is
 * about those files; compare `tree` with `treeOf(cwd)` to know whether they are still the ones.
 */
export function latestAffected(cwd: string): AffectedResult | null {
  const parsed = affectedRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; step: { code: string; n: number; of: number }; stopRequested: boolean; abort: AbortController };

export type AffectedDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
  /** The lab's gate, so a run and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type AffectedWire = {
  /** `faro_affected`, for the `agent.open.before` hook to offer while Settings has it on. */
  tools(): AgentToolDefinition[];
  /** Whether an agent that is being opened should get the tool: a git project, not a read-only helper. */
  wants(o: { cwd: string; role: string | undefined; kind: string | null }): Promise<boolean>;
  dispose(): void;
};

/** One-line words for a result that can't be run, said in a toast. */
const NOTHING = "There are no test files to run for this change.";

export function registerAffected(server: PluginServerContext, deps: AffectedDeps): AffectedWire {
  const gate = deps.gate ?? new LabGate(1);
  const tool = affectedTool({ enabled: async () => (await deps.values())?.affectedTool !== false });
  const jobs = new Map<string, Job>();
  /** One Tell at a time per agent, so two taps can't both read an empty queue and add the same list twice. */
  const tells = new Map<string, Promise<unknown>>();
  const serialTell = <T>(agentId: string, job: () => Promise<T>): Promise<T> => {
    const run = (tells.get(agentId) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tells.set(agentId, tail);
    void tail.then(() => {
      if (tells.get(agentId) === tail) tells.delete(agentId);
    });
    return run;
  };
  let disposed = false;

  type Snap = { status?: string; metadata?: Record<string, unknown> | null };
  const read = async (paseo: PaseoApi, agentId: string): Promise<Snap | null> => ((await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined) ?? null;

  /** The turns Faro kept for this folder that are still on disk (a restore marks the rest). */
  const keptTurns = (meta: Record<string, unknown> | null | undefined, cwd: string): RingEntry[] => readRing(meta).filter((e) => !e.r && normPath(e.cwd) === normPath(cwd));

  /** What changed in the scope: the lead's last turn (from its checkpoint), or the branch and what isn't committed. */
  const changedFor = async (paseo: PaseoApi, cwd: string, agentId: string | null | undefined, scope: "turn" | "branch", snap: Snap | null): Promise<Changed> => {
    if (scope === "branch") return branchChanges(cwd);
    const e = agentId ? keptTurns((snap ?? (await read(paseo, agentId)))?.metadata, cwd).at(-1) : undefined;
    if (e && (await checkpointAlive({ at: e.at, head: e.head, stash: e.stash, cwd: e.cwd, branch: e.branch }))) {
      return { changes: await changesIn(cwd, e.stash ?? e.head), base: e.stash ?? e.head, note: null };
    }
    return { changes: [], base: null, note: affectedWhy.noTurn };
  };

  /** Faro's own runs need the repo's .faro files trusted, the way Measure does: what runs is what the trust card showed. */
  const untrusted = async (cwd: string): Promise<boolean> => {
    const state = await trustState(cwd).catch(() => null);
    return !!state && (state.files.length > 0 || state.oversized.length > 0) && !state.trusted;
  };

  const answerOf = async (cwd: string, got: Changed, fresh: boolean): Promise<Answer> => (got.changes.length ? computeAffected(cwd, got.changes, { fresh }) : answerFor({ graph: null, changes: [], runners: [] }));

  // The card reads the same answer the tool gives, with the lists; it works whether or not the tool is on.
  server.handle(affectedRead, async ({ cwd, scope, agentId, fresh }, { paseo }) => {
    const at = new Date().toISOString();
    const snap = agentId ? await read(paseo, agentId) : null;
    const turns = snap ? keptTurns(snap.metadata, cwd).length : 0;
    const job = jobs.get(normPath(cwd)) ?? null;
    const empty = { scope, turns, changed: 0, tests: [], total: 0, everything: null, tooBig: null, why: null, note: null, commands: [], noCommand: null, runnable: false, blocked: null, canTell: false, job: job ? { startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null, result: latestAffected(cwd), at };
    if (!isAbsolute(cwd) || !(await repoTop(cwd))) return { ...empty, why: affectedWhy.noGit };
    const got = await changedFor(paseo, cwd, agentId, scope, snap);
    const answer = await answerOf(cwd, got, fresh === true);
    const blocked = (await untrusted(cwd)) ? affectedWhy.untrusted : null;
    return {
      ...empty,
      changed: answer.changed,
      tests: answer.tests.slice(0, MAX_LISTED).map((t) => ({ path: t.path.slice(0, 400), chain: t.chain.slice(0, 14).map((p) => p.slice(0, 400)) })),
      total: answer.tests.length,
      everything: answer.everything ? { key: answer.everything.key, file: answer.everything.file.slice(0, 400), n: answer.everything.n } : null,
      tooBig: answer.tooBig,
      // With nothing changed, the reason the scope is empty (no kept turn) is the better sentence.
      why: got.changes.length ? answer.none : (got.note ?? answer.none),
      note: got.changes.length ? got.note : null,
      commands: answer.commands.map((c) => ({ runner: c.runner, dir: c.dir, text: redactSecrets(c.text).slice(0, 7200), files: c.files.length })),
      noCommand: answer.noCommand,
      runnable: !blocked && answer.commands.length > 0 && !answer.everything && !answer.tooBig,
      blocked,
      canTell: tellText(answer) !== null,
    };
  });

  /** A result, kept within the card's own limits so a long command or path can't make it unreadable. */
  const keep = (cwd: string, scope: "turn" | "branch", commands: readonly string[], core: { ok: boolean; timedOut: boolean; secs: number; tail: string; tree: string | null; files: number }, at: string): void => {
    const record: AffectedResult = {
      at,
      scope,
      ok: core.ok,
      timedOut: core.timedOut,
      secs: core.secs,
      files: core.files,
      commands: commands.slice(0, 6).map((c) => redactSecrets(c).slice(0, 7200)),
      tail: redactSecrets(core.tail).slice(0, 12_000),
      tree: core.tree,
    };
    try {
      noteAffected(cwd, affectedRecord.parse(record));
    } catch (error) {
      console.error("Faro: affected result:", error);
    }
  };

  server.handle(affectedRun, async ({ cwd, scope, agentId }, { paseo }) => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const top = await repoTop(cwd);
    if (!top) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    // You tapped Run with the command in view on the Checks tab: it is found again here, on the daemon.
    if (await untrusted(cwd)) return { ok: false, message: affectedWhy.untrusted };
    const got = await changedFor(paseo, cwd, agentId, scope, null);
    if (!got.changes.length) return { ok: false, message: got.note ?? affectedWhy.noChanges };
    const answer = await computeAffected(cwd, got.changes, { fresh: true });
    if (answer.everything) return { ok: false, message: `Run the whole check instead: ${everythingText(answer.everything)}.` };
    if (answer.tooBig) return { ok: false, message: tooBigText(answer.tooBig) };
    if (!answer.commands.length) return { ok: false, message: answer.noCommand ?? answer.none ?? NOTHING };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already running tests here." };
    const release = gate.acquire(top.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), step: { code: "copy", n: 0, of: 0 }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    const lines = answer.commands.map((c) => (c.dir ? `cd ${c.dir} && ${c.text}` : c.text));
    void (async () => {
      const at = new Date().toISOString();
      try {
        const core = await runAffectedWith({
          cwd,
          commands: answer.commands,
          step: (code, n = 0, of = 0) => void (job.step = { code, n, of }),
          stopped: () => job.stopRequested || disposed,
          // A Stop kills the run in progress; it doesn't wait for it.
          signal: job.abort.signal,
          timeoutMs: RUN_TIMEOUT_MS,
        });
        keep(cwd, scope, lines, core, at);
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, scope, lines, { ok: false, timedOut: false, secs: 0, tail: `Faro couldn't finish: ${firstLine(error)}`, tree: null, files: 0 }, at);
        console.error("Faro: affected tests:", error);
      }
    })().finally(() => {
      jobs.delete(key);
      release();
    });
    return { ok: true, message: "Running the tests that reach your change in a throwaway copy. Your files aren't touched." };
  });

  server.handle(affectedStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The command in progress is killed now, its copy removed, and the run ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue
  // Fix uses. The text is built here from a fresh read; the client sends only whom to tell.
  server.handle(affectedTell, async ({ cwd, agentId, scope }, { paseo }) =>
    serialTell(agentId, async () => {
      const via = fixDepsOf(paseo);
      try {
        const agent = await via.agent(agentId);
        if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
        const got = await changedFor(paseo, cwd, agentId, scope ?? "branch", null);
        const [answer, check] = await Promise.all([answerOf(cwd, got, true), checkCommand(cwd).catch(() => null)]);
        const text = tellText(answer, { check: check?.command ?? null });
        if (!text) return { ok: false, message: "There is nothing to send: no test file reaches this change.", queued: false };
        const message = redactSecrets(text);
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
    }),
  );

  return {
    tools: () => [tool],
    async wants({ cwd, role, kind }) {
      // Council seats, critics, judges and side questions only read; a quick or explore task keeps its tools few.
      if ((role && READ_ONLY_ROLES.has(role)) || kind === "explore" || kind === "quick") return false;
      if (!cwd || !isAbsolute(cwd)) return false;
      // A project is a git repository: a folder with no `.git` has no history to read changes from.
      return !!(await gitTopOf(cwd));
    },
    dispose() {
      disposed = true;
      for (const job of jobs.values()) {
        job.stopRequested = true;
        job.abort.abort();
      }
    },
  };
}
