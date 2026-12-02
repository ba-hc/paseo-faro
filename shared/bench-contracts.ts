import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Faster or slower" (Faro 1.18): the calls the Checks tab makes to the daemon. The daemon runs the
 * repo's benchmarks on the old code and on your files, only on your tap, each in a throwaway copy, in
 * the order old, new, new, old for every round, and compares each benchmark's timings with the noise
 * taken into account. The command is found on the daemon (the trusted .faro/config.json's `bench`, or
 * what the repo's own files show) and never taken from a client. The pure logic is in shared/bench.ts.
 */

const verdict = z.enum(["slower", "faster", "same", "noisy", "failed", "no-benchmarks", "stopped"]);
const format = z.enum(["go", "criterion", "libtest", "pytest", "vitest", "whole"]);
const pair = z.object({ old: z.number().min(0), now: z.number().min(0) });

/** One benchmark: the median time of one operation on each side (nanoseconds), the change and its 95 % interval (fractions). */
export const benchRow = z.object({
  name: z.string().max(200),
  verdict: z.enum(["slower", "faster", "same", "noisy"]),
  old: z.number().min(0),
  now: z.number().min(0),
  change: z.number(),
  lo: z.number(),
  hi: z.number(),
  /** How much each side's runs differ from each other (MAD / median). */
  spread: pair,
  /** How many runs each side has of it. */
  runs: z.object({ old: z.number().int().min(0), now: z.number().int().min(0) }),
  /** Why it is noisy, when it is. */
  cause: z.enum(["few", "spread", "wide", "zero"]).nullable(),
  /** Go's B/op and allocs/op, when both sides print them. */
  bytes: pair.nullable(),
  allocs: pair.nullable(),
});

/** The last result for a folder, kept on the daemon (it survives a restart). */
export const benchRecord = z.object({
  at: z.string(),
  scope: z.enum(["turn", "branch"]),
  turn: z.number().int().min(1).nullable(),
  /** The commit the old code is read from (12 characters). */
  base: z.string().max(40),
  command: z.string().max(400),
  source: z.string().max(200),
  /** How what the command printed was read; `whole` is the time of the command itself. */
  format,
  verdict,
  /** The sentence that says why (English, for a translation to find). */
  why: z.string().max(400),
  /** What counts as a change, in percent. */
  minChange: z.number().min(0),
  /** Rounds done, and rounds planned; each round is old, new, new, old. */
  rounds: z.object({ done: z.number().int().min(0), planned: z.number().int().min(0) }),
  /** The 15 minute limit ended the run before the planned rounds were done. */
  endedEarly: z.boolean(),
  /** How long the whole run took, in seconds. */
  secs: z.number().min(0),
  /** The benchmarks both sides have, the slower ones first; at most 200. */
  benchmarks: z.array(benchRow).max(200),
  /** How many there were in all (more than `benchmarks` holds when it was cut). */
  total: z.number().int().min(0),
  counts: z.object({ slower: z.number().int().min(0), faster: z.number().int().min(0), same: z.number().int().min(0), noisy: z.number().int().min(0) }),
  /** Benchmarks only the new code has, and only the old code has; at most 20 names each. */
  added: z.array(z.string().max(200)).max(20),
  addedTotal: z.number().int().min(0),
  removed: z.array(z.string().max(200)).max(20),
  removedTotal: z.number().int().min(0),
  /** The side whose command failed or ran out of time, with the end of what it printed. */
  failedOn: z.enum(["old", "now"]).nullable(),
  tail: z.string().max(3000),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
  canTell: z.boolean(),
});

export type BenchResult = z.output<typeof benchRecord>;
export type BenchRowResult = z.output<typeof benchRow>;

/** A run under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const benchJob = z.object({
  startedAt: z.string(),
  scope: z.enum(["turn", "branch"]),
  /** "copy-old", "copy-new", "warm-old", "warm-new", "round" (`n` of `of`) or "read". */
  step: z.object({ code: z.string().max(20), n: z.number().int().min(0), of: z.number().int().min(0) }),
  stopping: z.boolean(),
});

/** What the Checks tab shows, read each couple of seconds while a run is under way. */
export const benchState = defineRpc({
  name: "faro.bench.state",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: z.object({
    /** What Faro would run here and where it found it. Shown before you tap. */
    setup: z.object({ command: z.string(), format: z.enum(["auto", "go", "criterion", "libtest", "pytest", "vitest", "whole"]), source: z.string(), rounds: z.number().int(), minChange: z.number() }).nullable(),
    /** Other benchmarks the repo shows, which a config's `bench` would run instead. */
    also: z.array(z.object({ command: z.string(), source: z.string() })).max(5),
    /** Benchmarks Faro knows of but can't run here, and why (`exe`: the tool isn't on this computer; `node`: not in node_modules). */
    skipped: z.array(z.object({ label: z.string().max(80), why: z.enum(["exe", "node"]) })),
    /** Why there is nothing to run, in a sentence. */
    why: z.string().nullable(),
    /** Turns Faro kept for this folder: with some, "Last turn" is a choice. */
    turns: z.number().int().min(0),
    job: benchJob.nullable(),
    result: benchRecord.nullable(),
  }),
});

/** Starts the run in the background. `turn`: against the code before the lead's last turn; `branch`: against where the branch forked. */
export const benchRun = defineRpc({
  name: "faro.bench.run",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), scope: z.enum(["turn", "branch"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the command in progress is killed (its whole process tree) and the copies are removed. */
export const benchStop = defineRpc({
  name: "faro.bench.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead which benchmarks got slower and by how much, asking it to check whether the slowdown is
 * expected. The text is built on the daemon from the stored result, never taken from the client. It goes
 * in at once, or at the end of the turn when the agent is working (the same queue Fix and the lab's Tell
 * use), and is not queued twice.
 */
export const benchTell = defineRpc({
  name: "faro.bench.tell",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
