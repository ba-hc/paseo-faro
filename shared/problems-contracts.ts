import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "New problems" (Faro 1.16): the calls the Checks tab makes to the daemon. The daemon runs the
 * repo's own type checker and linters on the old code and on your files as they are now, each in a
 * throwaway copy, only on your tap, and splits what they report into new, fixed and already there.
 * The commands are detected on the daemon (from the trusted .faro/config.json, or from the repo's
 * own files) and never taken from a client. The pure logic is in shared/problems.ts.
 */

const verdict = z.enum(["clean", "new", "unknown"]);

/** One thing a tool reported, with the path relative to the repository. */
export const problemItem = z.object({
  path: z.string().max(400),
  line: z.number().int().min(1),
  col: z.number().int().min(1).optional(),
  code: z.string().max(60).optional(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string().max(400),
  /** The tool that said it (a tool's `id`). */
  tool: z.string().max(120).optional(),
});

/** A tool Faro would run here, and where it found it. */
export const problemTool = z.object({
  id: z.string().max(120),
  label: z.string().max(80),
  command: z.string().max(400),
  source: z.string().max(200),
  /** It is given the changed files only, on both sides. */
  files: z.boolean(),
  /** It builds the project again in each copy. */
  recompiles: z.boolean(),
});

/** One tool's part of a result. */
export const problemToolResult = z.object({
  id: z.string().max(120),
  label: z.string().max(80),
  command: z.string().max(400),
  source: z.string().max(200),
  status: z.enum(["compared", "failed"]),
  /** Which side it couldn't run on, when it couldn't. */
  side: z.enum(["old", "new", "both"]).nullable(),
  /** Why, in a sentence of Faro's. */
  why: z.string().max(400),
  /** The last lines it printed, when it failed. */
  tail: z.string().max(800),
  /** How many problems it reported on the old code and on your files. */
  base: z.number().int().min(0),
  now: z.number().int().min(0),
  fresh: z.number().int().min(0),
  fixed: z.number().int().min(0),
  kept: z.number().int().min(0),
  secs: z.number().min(0),
});

/** The last result for a folder, kept on the daemon (it survives a restart). */
export const problemsRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  turn: z.number().int().min(1).nullable(),
  base: z.string().max(40),
  verdict,
  why: z.string().max(400),
  secs: z.number().min(0),
  tools: z.array(problemToolResult).max(8),
  /** The new problems, by file and line; at most 200. */
  fresh: z.array(problemItem).max(200),
  /** How many there were (more than `fresh` holds when it was cut). */
  freshTotal: z.number().int().min(0),
  /** The ones that are gone; at most 100. */
  fixed: z.array(problemItem).max(100),
  fixedTotal: z.number().int().min(0),
  /** How many were there before and still are. */
  kept: z.number().int().min(0),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
  canTell: z.boolean(),
});

export type ProblemsResult = z.output<typeof problemsRecord>;
export type ProblemsItem = z.output<typeof problemItem>;

/** A run under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const problemsJob = z.object({
  startedAt: z.string(),
  scope: z.enum(["turn", "branch"]),
  /** "copy-old", "run-old", "copy-new", "run-new" or "read"; `n` of `of` is the tool, `label` its name. */
  step: z.object({ code: z.string().max(20), n: z.number().int().min(0), of: z.number().int().min(0), label: z.string().max(80) }),
  stopping: z.boolean(),
});

/** What the Checks tab shows, read each couple of seconds while a run is under way. */
export const problemsState = defineRpc({
  name: "faro.problems.state",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: z.object({
    /** The tools Faro would run here and where it found each. Shown before you tap. */
    tools: z.array(problemTool),
    /** Tools Faro knows of but can't run here, and why (`node`: not in node_modules; `exe`: not on this computer). */
    skipped: z.array(z.object({ label: z.string().max(80), why: z.enum(["node", "exe"]) })),
    /** Why there are none, in a sentence. */
    why: z.string().nullable(),
    /** Turns Faro kept for this folder: with some, "Last turn" is a choice. */
    turns: z.number().int().min(0),
    job: problemsJob.nullable(),
    result: problemsRecord.nullable(),
  }),
});

/** Starts the comparing in the background. `turn`: against the code before the lead's last turn; `branch`: against where the branch forked. */
export const problemsRun = defineRpc({
  name: "faro.problems.run",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), scope: z.enum(["turn", "branch"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the tool in progress is killed and the copies are removed. */
export const problemsStop = defineRpc({
  name: "faro.problems.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead the new problems, asking for them to be fixed. The text is built on the daemon
 * from the stored result, never taken from the client. It goes in at once, or at the end of the
 * turn when the agent is working (the same queue Fix and the lab's Tell use), and only once.
 */
export const problemsTell = defineRpc({
  name: "faro.problems.tell",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
