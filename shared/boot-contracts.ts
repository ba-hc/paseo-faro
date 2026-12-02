import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Does it start?" (Faro 1.16): the calls the Checks tab makes to the daemon. The daemon starts the
 * folder's app once from a throwaway copy on a free port, only on your tap, asks it for a page on this
 * computer and says whether it started; when it didn't, it tries the base. The command is found on the
 * daemon (the trusted .faro/config.json's `boot`, or a dev or start script, or Django's runserver) and
 * never taken from a client. The pure logic is in shared/boot.ts.
 */

const verdict = z.enum(["starts", "page-fails", "no-start", "inconclusive"]);
/** The values a sentence with `{name}` in it takes. */
const vars = z.record(z.string().max(40), z.union([z.string().max(300), z.number()]));
const lines = z.array(z.string().max(300)).max(12);

/** One page it was asked for: the status it answered, how long that took, or how the request ended without one. */
export const bootPage = z.object({
  path: z.string().max(200),
  status: z.number().int().min(100).max(599).nullable(),
  ms: z.number().int().min(0),
  error: z.enum(["reset", "refused", "timeout", "other"]).nullable(),
});

/** The same check on the base of the change: how it ended and what it printed. */
export const bootBase = z.object({
  /** The commit it ran at (12 characters). */
  commit: z.string().max(40),
  verdict,
  why: z.string().max(400),
  vars,
  secs: z.number().min(0),
  lines,
});

/** The last result for a folder, kept on the daemon (it survives a restart). */
export const bootRecord = z.object({
  at: z.string(),
  command: z.string().max(400),
  source: z.string().max(200),
  /** The time it was given to come up. */
  seconds: z.number().int().min(0),
  verdict,
  /** The sentence that says why (English, with `{name}` values in `vars`, for a translation to find). */
  why: z.string().max(400),
  vars,
  /** How long it took to be ready, or to give up. */
  secs: z.number().min(0),
  readyBy: z.enum(["url", "pattern", "port"]).nullable(),
  /** The address it was asked at, without the path. */
  url: z.string().max(200).nullable(),
  pages: z.array(bootPage).max(3),
  /** The lines that look like an error, at most 12; with none, the last it printed when it stopped. */
  lines,
  /** The exit code when it stopped before it was ready. */
  code: z.number().int().nullable(),
  /** Something still answered on its port after the process was stopped. */
  left: z.boolean(),
  base: bootBase.nullable(),
  /** Why the base wasn't tried (a sentence), when it would have been. */
  baseWhy: z.string().max(200).nullable(),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
  canTell: z.boolean(),
});

export type BootResult = z.output<typeof bootRecord>;

/** A run under way: what it is doing now (a code the client words), where, and whether a Stop was asked. */
export const bootJob = z.object({
  startedAt: z.string(),
  step: z.object({
    /** copy, start, wait, ask. */
    code: z.string().max(20),
    /** The address it waits for, or the page it asks. */
    detail: z.string().max(200),
    /** It is the run on the base. */
    base: z.boolean(),
  }),
  stopping: z.boolean(),
});

/** What the Checks tab shows, read each couple of seconds while a run is under way. */
export const bootState = defineRpc({
  name: "faro.boot.state",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    /** The command Faro would run here and where it was found. Shown before you tap. */
    setup: z.object({ command: z.string(), source: z.string(), seconds: z.number().int(), url: z.string().nullable(), paths: z.array(z.string()) }).nullable(),
    /** Why there is none, in a sentence. */
    why: z.string().nullable(),
    job: bootJob.nullable(),
    result: bootRecord.nullable(),
  }),
});

/** Starts the check in the background. */
export const bootRun = defineRpc({
  name: "faro.boot.run",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the app and its processes are killed and the copy is removed. */
export const bootStop = defineRpc({
  name: "faro.boot.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead the verdict, the error lines and whether it started before this change. The text is
 * built on the daemon from the stored result, never taken from the client. It goes in at once, or at
 * the end of the turn when the agent is working (the same queue Fix and the lab's Tell use).
 */
export const bootTell = defineRpc({
  name: "faro.boot.tell",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
