import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Lines no test ran" (Faro 1.15): the calls the Checks tab makes to the daemon. The daemon runs the
 * folder's coverage command once in a throwaway copy, only on your tap, and says which of the lines
 * the change added never ran. The command is detected on the daemon (from the trusted
 * .faro/config.json, or from the repo's own files) and never taken from a client. The pure logic is
 * in shared/coverage.ts.
 */

const verdict = z.enum(["covered", "gaps", "not-measured", "no-lines", "no-command", "inconclusive"]);

/** One file the change added lines to: how many ran, never ran or weren't measured, and where the ones that never ran are. */
export const coverageFile = z.object({
  path: z.string().max(400),
  /** The report lists the file at all. */
  measured: z.boolean(),
  ran: z.number().int().min(0),
  never: z.number().int().min(0),
  unmeasured: z.number().int().min(0),
  ranges: z.array(z.tuple([z.number().int().min(1), z.number().int().min(1)])).max(40),
});

/** The last result for a folder, kept on the daemon (it survives a restart). */
export const coverageRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  turn: z.number().int().min(1).nullable(),
  base: z.string().max(40),
  command: z.string().max(400),
  source: z.string().max(200),
  verdict,
  why: z.string().max(400),
  /** The command exited with an error (or ran out of time) though it left a report. */
  failed: z.boolean(),
  secs: z.number().min(0),
  /** Lines the change added that count, split by what the report says. */
  lines: z.number().int().min(0),
  ran: z.number().int().min(0),
  never: z.number().int().min(0),
  unmeasured: z.number().int().min(0),
  /** The files, the ones with lines that never ran first; at most 80. */
  files: z.array(coverageFile).max(80),
  /** How many files had lines that count (more than `files` holds when it was cut). */
  filesTotal: z.number().int().min(0),
  /** The last lines of the run, when it failed and nothing could be measured. */
  tail: z.string().max(3000),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
  canTell: z.boolean(),
});

export type CoverageResult = z.output<typeof coverageRecord>;

/** A run under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const coverageJob = z.object({
  startedAt: z.string(),
  step: z.object({ code: z.string().max(20), n: z.number().int().min(0), of: z.number().int().min(0) }),
  stopping: z.boolean(),
});

/** What the Checks tab shows, read each couple of seconds while a run is under way. */
export const coverageState = defineRpc({
  name: "faro.coverage.state",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: z.object({
    /** The command Faro would run here and the report it reads, as Faro finds them. Shown before you tap. */
    setup: z.object({ command: z.string(), report: z.string(), source: z.string() }).nullable(),
    /** Why there is none, in a sentence. */
    why: z.string().nullable(),
    /** Turns Faro kept for this folder: with some, "Last turn" is a choice. */
    turns: z.number().int().min(0),
    job: coverageJob.nullable(),
    result: coverageRecord.nullable(),
  }),
});

/** Starts the measuring in the background. `turn`: what the lead's last turn changed; `branch`: everything since the branch forked. */
export const coverageRun = defineRpc({
  name: "faro.coverage.run",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), scope: z.enum(["turn", "branch"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the command in progress is killed and the copy is removed. */
export const coverageStop = defineRpc({
  name: "faro.coverage.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead the lines that never ran, asking for tests that run them. The text is built on
 * the daemon from the stored result, never taken from the client. It goes in at once, or at the end
 * of the turn when the agent is working (the same queue Fix and the lab's Tell use).
 */
export const coverageTell = defineRpc({
  name: "faro.coverage.tell",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
