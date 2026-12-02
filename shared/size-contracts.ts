import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Build size" (Faro 1.17): the calls the Checks tab makes to the daemon. The daemon builds the project
 * twice, only on your tap, each time in a throwaway copy (the old code where the branch forked, and your
 * files as they are), and compares what the two builds wrote, file by file, gzipped as a browser
 * downloads it. The command and the folders are found on the daemon (the trusted .faro/config.json's
 * `size`, or the package.json build script) and never taken from a client. The pure logic is in
 * shared/size.ts.
 */

const verdict = z.enum(["same", "bigger", "smaller", "unknown"]);
const kind = z.enum(["js", "css", "html", "wasm", "fonts", "images", "maps", "other"]);
const sized = z.object({ raw: z.number().int().min(0), gzip: z.number().int().min(0) });
/** Files, bytes and gzipped bytes of one side. */
export const sizeSum = z.object({ files: z.number().int().min(0), raw: z.number().int().min(0), gzip: z.number().int().min(0) });

/** One file that differs between the builds, by its name with the hash taken out. `delta` is in gzip bytes. */
export const sizeChange = z.object({
  name: z.string().max(400),
  kind,
  status: z.enum(["grown", "shrunk", "added", "removed"]),
  old: sized.nullable(),
  now: sized.nullable(),
  delta: z.number().int(),
});

/** The last result for a folder, kept on the daemon (it survives a restart). */
export const sizeRecord = z.object({
  at: z.string(),
  /** The commit the old code is read from (12 characters). */
  base: z.string().max(40),
  command: z.string().max(400),
  source: z.string().max(200),
  /** The folders that were read, relative to where the build ran (up to 4). */
  dirs: z.array(z.string().max(200)).max(4),
  verdict,
  /** The sentence that says why (English, for a translation to find). */
  why: z.string().max(400),
  old: sizeSum,
  now: sizeSum,
  /** Each kind either build has files of, the biggest first. */
  kinds: z.array(z.object({ kind, old: sizeSum, now: sizeSum })).max(8),
  /** The files that differ, the biggest change first; at most 40. */
  changes: z.array(sizeChange).max(40),
  /** How many files differ in all (more than `changes` holds when it was cut). */
  changesTotal: z.number().int().min(0),
  counts: z.object({ grown: z.number().int().min(0), shrunk: z.number().int().min(0), added: z.number().int().min(0), removed: z.number().int().min(0) }),
  /** Files over 20 MB that were left out of the sizes, on either side. */
  skipped: z.number().int().min(0),
  /** How long each build took, in seconds; null when it wasn't run. Rough: it depends on what else the computer did. */
  secs: z.object({ old: z.number().min(0).nullable(), now: z.number().min(0).nullable() }),
  /** The side whose build failed or ran out of time, with the end of what it printed. */
  failedOn: z.enum(["old", "now"]).nullable(),
  tail: z.string().max(3000),
  /** The id of the files it ran on (`treeOf`), to tell later whether they have changed. */
  tree: z.string().max(80).nullable(),
  canTell: z.boolean(),
});

export type SizeResult = z.output<typeof sizeRecord>;

/** A run under way: what it is doing now (a code the client words), and whether a Stop was asked. */
export const sizeJob = z.object({
  startedAt: z.string(),
  /** copy-old, build-old, read-old, copy-new, build-new, read-new. */
  step: z.object({ code: z.string().max(20) }),
  stopping: z.boolean(),
});

/** What the Checks tab shows, read each couple of seconds while a run is under way. */
export const sizeState = defineRpc({
  name: "faro.size.state",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    /** The command Faro would run here, the folders it reads and where it found them. Shown before you tap. `exact`: only those folders; otherwise the build's own is found after it runs. */
    setup: z.object({ command: z.string(), dirs: z.array(z.string()), exact: z.boolean(), source: z.string() }).nullable(),
    /** Why there is none, in a sentence. */
    why: z.string().nullable(),
    job: sizeJob.nullable(),
    result: sizeRecord.nullable(),
  }),
});

/** Starts the comparison in the background. */
export const sizeRun = defineRpc({
  name: "faro.size.run",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the run now: the build in progress is killed and the copies are removed. */
export const sizeStop = defineRpc({
  name: "faro.size.stop",
  input: z.object({ cwd: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Sends the lead which files grew and by how much, asking it to check whether the growth is needed. The
 * text is built on the daemon from the stored result, never taken from the client. It goes in at once,
 * or at the end of the turn when the agent is working (the same queue Fix and the lab's Tell use), and
 * is not queued twice.
 */
export const sizeTell = defineRpc({
  name: "faro.size.tell",
  input: z.object({ cwd: z.string(), agentId: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});
