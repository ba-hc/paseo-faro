import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Cards, results and RPCs for the proof lab (Faro 1.13): "Prove the tests", "Which turn broke it"
 * and "Flaky here"; and "Do the tests bite?" (Faro 1.14). The checks run on the daemon in throwaway
 * copies of the repo, never from a command a client sent. The pure logic is in shared/lab.ts.
 */

const verdict = z.enum(["proven", "not-proven", "broken", "flaky", "inconclusive", "no-tests", "only-tests", "no-check"]);
const proofTag = z.object({ ok: z.boolean(), secs: z.number().min(0), flaky: z.boolean() });

/** The result of "Prove the tests": kept on the lead agent and drawn as a card in its chat. */
export const proofRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  turn: z.number().int().min(1).nullable(),
  turnId: z.string().max(80).nullable(),
  base: z.string().max(40),
  command: z.string().max(400),
  verdict,
  why: z.string().max(400),
  tests: z.array(z.string().max(300)).max(12),
  testsTotal: z.number().int().min(0),
  changed: z.number().int().min(0),
  red: proofTag.nullable(),
  green: proofTag.nullable(),
  redTail: z.string().max(3000),
  greenTail: z.string().max(3000),
  flakyBefore: z.boolean(),
  canTell: z.boolean(),
});

/** The result of "Which turn broke it". */
export const bisectRecord = z.object({
  at: z.string(),
  command: z.string().max(400),
  outcome: z.enum(["passes-now", "already-failing", "broke", "flaky", "inconclusive"]),
  why: z.string().max(400),
  turns: z.number().int().min(0),
  turn: z
    .object({ n: z.number().int().min(1), id: z.string().max(80), prompt: z.string().max(400), at: z.string(), before: z.string().max(40), after: z.string().max(40) })
    .nullable(),
  tail: z.string().max(3000),
  stat: z.string().max(1600),
  probes: z.number().int().min(0),
  untracked: z.number().int().min(0),
});

/** The result of "Do the tests bite?": kept on the lead agent and drawn as a card in its chat. */
export const mutateRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  turn: z.number().int().min(1).nullable(),
  turnId: z.string().max(80).nullable(),
  base: z.string().max(40),
  command: z.string().max(400),
  verdict: z.enum(["bites", "some", "none", "fails-first", "no-mutants", "flaky", "inconclusive", "no-check"]),
  why: z.string().max(400),
  planned: z.number().int().min(0),
  caught: z.number().int().min(0),
  slipped: z.number().int().min(0),
  broke: z.number().int().min(0),
  untried: z.number().int().min(0),
  secs: z.number().min(0),
  slips: z.array(z.object({ path: z.string().max(400), line: z.number().int().min(1), before: z.string().max(400), after: z.string().max(400), op: z.string().max(20) })).max(12),
  canTell: z.boolean(),
});

/** A job under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const labJob = z.object({
  kind: z.enum(["proof", "bisect", "mutate"]),
  startedAt: z.string(),
  step: z.object({ code: z.string().max(20), n: z.number().int().min(0), of: z.number().int().min(0) }),
  stopping: z.boolean(),
});

/** A check that passed and failed on the same files: when each last happened. */
export const labFlake = z.object({ command: z.string().max(400), pass: z.string(), fail: z.string(), lab: z.boolean() });

/** What the Checks tab shows, read each couple of seconds while a job runs. */
export const labState = defineRpc({
  name: "faro.lab.state",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: z.object({
    /** The check the lab would run, as Faro detects it here. Shown before you tap. */
    check: z.object({ command: z.string(), source: z.string() }).nullable(),
    /** Turns Faro kept for this folder that "Which turn broke it" can look through. */
    turns: z.number().int().min(0),
    job: labJob.nullable(),
    proof: proofRecord.nullable(),
    bisect: bisectRecord.nullable(),
    /** Absent from an older daemon. */
    mutate: mutateRecord.nullable().optional(),
    flaky: labFlake.nullable(),
    /** How many check runs Faro remembers for this folder. */
    runs: z.number().int().min(0),
  }),
});

/** Starts the proof in the background. `turn`: what the lead's last turn changed; `branch`: everything since the branch forked. */
export const labProve = defineRpc({
  name: "faro.lab.prove",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), scope: z.enum(["turn", "branch"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Starts the search over the lead agent's kept turns in the background. */
export const labBisect = defineRpc({
  name: "faro.lab.bisect",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Starts "Do the tests bite?" in the background: Faro breaks lines the change added, a few at a time,
 * and runs the check on each in a throwaway copy. `scope` picks the change as Prove does.
 */
export const labMutate = defineRpc({
  name: "faro.lab.mutate",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), scope: z.enum(["turn", "branch"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the job now: the run in progress is killed and the copy is removed. */
export const labStop = defineRpc({
  name: "faro.lab.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead what a result found: a test that proves nothing, a change that fails, the turn that
 * broke it, the changes no test noticed. The text is built on the daemon from the stored result, never taken from the client. It
 * goes in at once, or at the end of the turn when the agent is working (the same queue Fix uses).
 */
export const labTell = defineRpc({
  name: "faro.lab.tell",
  input: z.object({ agentId: z.string(), kind: z.enum(["proof", "bisect", "mutate"]) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
