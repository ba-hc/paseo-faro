import { z } from "zod";

/**
 * "Lines no test ran" (Faro 1.15): the shape of the last coverage result for a folder. The daemon
 * runs the folder's coverage command once in a throwaway copy and says which of the lines the change
 * added never ran. The pure logic is in shared/coverage.ts.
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
