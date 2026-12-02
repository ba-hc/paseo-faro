import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Tests for this change" (Faro 1.16 B): the calls the Checks tab makes to the daemon. The daemon reads the
 * folder's imports with git and the files themselves (no model, no network), finds the test files that reach
 * what changed, and names the command that runs just those. It runs that command once in a throwaway copy,
 * only on your tap. The command is built on the daemon from what it found in the repo (vitest, jest, mocha,
 * `node --test`, pytest, Go) and never taken from a client. The pure logic is in shared/affected.ts.
 */

/** A test file that reaches the change, and the chain that leads to it: `[test, a, changed]`, each importing the next. */
export const affectedTest = z.object({
  path: z.string().max(400),
  chain: z.array(z.string().max(400)).max(14),
});

/** A command Faro would run: one per test runner that has files. `dir` is where, relative to the project (empty for the project itself). */
export const affectedCommand = z.object({
  runner: z.string().max(20),
  dir: z.string().max(400),
  text: z.string().max(7200),
  files: z.number().int().min(0),
});

/** The last run for a folder, kept on the daemon (it survives a restart). */
export const affectedRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  /** Every command passed. */
  ok: z.boolean(),
  timedOut: z.boolean(),
  secs: z.number().min(0),
  /** How many test files the commands ran. */
  files: z.number().int().min(0),
  /** The command lines, as they ran. */
  commands: z.array(z.string().max(7200)).max(6),
  /** The last 40 lines of what the failing command (or the last one) printed, secrets masked. */
  tail: z.string().max(12000),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
});

export type AffectedResult = z.output<typeof affectedRecord>;

/** A run under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const affectedJob = z.object({
  startedAt: z.string(),
  step: z.object({ code: z.string().max(20), n: z.number().int().min(0), of: z.number().int().min(0) }),
  stopping: z.boolean(),
});

/** An English key and the file or count that fills it in: "{file} changed, and every test depends on it". */
const reason = z.object({ key: z.string().max(300), file: z.string().max(400), n: z.number().int().min(0) });

/**
 * What the Checks tab shows, read each couple of seconds while a run is under way. `scope`: `turn` is what the
 * lead's last turn changed, `branch` everything since the branch forked and what isn't committed. `why` is a
 * sentence for when there is nothing to list; `everything` and `tooBig` say why a list can't be given.
 */
export const affectedRead = defineRpc({
  name: "faro.affected.read",
  input: z.object({ cwd: z.string().min(1).max(500), scope: z.enum(["turn", "branch"]), agentId: z.string().max(200).nullable().optional(), fresh: z.boolean().optional() }),
  output: z.object({
    scope: z.enum(["turn", "branch"]),
    /** Turns Faro kept for this folder: with some, "Last turn" is a choice. */
    turns: z.number().int().min(0),
    /** How many files changed. */
    changed: z.number().int().min(0),
    /** The test files that reach the change, at most 200, each with one chain. */
    tests: z.array(affectedTest).max(200),
    total: z.number().int().min(0),
    everything: reason.nullable(),
    tooBig: z.object({ key: z.string().max(300), n: z.number().int().min(0) }).nullable(),
    why: z.string().max(400).nullable(),
    /** Said under the list when the scope is narrower than asked (no main branch to compare with). */
    note: z.string().max(400).nullable(),
    /** The commands that run those files. Empty when there is none to name (the `why` or `noCommand` says why). */
    commands: z.array(affectedCommand).max(6),
    noCommand: z.string().max(400).nullable(),
    /** Faro may run them in a copy from here: false when the repo's .faro files aren't trusted. */
    runnable: z.boolean(),
    blocked: z.string().max(400).nullable(),
    /** There is something to tell the agent. */
    canTell: z.boolean(),
    job: affectedJob.nullable(),
    result: affectedRecord.nullable(),
    at: z.string(),
  }),
});

/** Runs the commands once, in a throwaway copy, in the background. The daemon finds them again; the client sends only the scope. */
export const affectedRun = defineRpc({
  name: "faro.affected.run",
  input: z.object({ cwd: z.string().min(1).max(500), scope: z.enum(["turn", "branch"]), agentId: z.string().max(200).nullable().optional() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the command in progress is killed and the copy is removed. */
export const affectedStop = defineRpc({
  name: "faro.affected.stop",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead the list and the command, asking it to run those while it works and the project check once
 * at the end. The text is built on the daemon from a fresh read, never taken from the client. It goes in at
 * once, or at the end of the turn when the agent is working (the same queue Fix and the lab's Tell use).
 */
export const affectedTell = defineRpc({
  name: "faro.affected.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200), scope: z.enum(["turn", "branch"]).optional() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type AffectedView = z.output<typeof affectedRead.output>;
