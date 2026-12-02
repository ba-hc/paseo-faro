import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Split into a stack" (Faro 1.18): the calls the Changes tab makes to the daemon. The daemon plans a stack of small
 * branches from the commits of a big branch, with git and no model; on your tap it checks that each piece builds on its
 * own, in a throwaway copy, and on your tap, after you confirm the names, it makes the local branches. The check command
 * is found on the daemon (a trusted .faro file, or one you allowed) and never taken from a client; the branch names are
 * rebuilt on the daemon and must be the ones you confirmed. Faro never pushes, never touches your working tree, index or
 * HEAD, and never overwrites or deletes a branch. The pure logic is in shared/stack.ts.
 */

const vars = z.record(z.string(), z.union([z.string(), z.number()]));

/** A reason a piece holds what it holds, in English with `{name}` places and the facts that fill them. */
export const stackReason = z.object({ key: z.string().max(300), vars });

export const stackFile = z.object({
  path: z.string().max(600),
  /** Where it was, when the file moved. */
  was: z.string().max(600).nullable(),
  status: z.enum(["A", "M", "D", "R"]),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  /** A lockfile, generated or vendored file: shown, not counted in the piece's size. */
  bulk: z.boolean(),
});

export const stackPiece = z.object({
  n: z.number().int().min(1),
  title: z.string().max(200),
  /** The first files, in path order; `filesTotal` says how many there are. */
  files: z.array(stackFile).max(60),
  filesTotal: z.number().int().min(0),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  lines: z.number().int().min(0),
  /** Changed lines in lockfiles and generated files. */
  bulk: z.number().int().min(0),
  large: z.boolean(),
  reasons: z.array(stackReason).max(12),
  uses: z.array(z.number().int()).max(60),
  commit: z.string().max(64).nullable(),
  /** The branch Faro would make for it, and whether a branch of that name exists already. */
  name: z.string().max(200),
  exists: z.boolean(),
});

export const stackVerdict = z.enum(["builds", "fails", "slow", "none"]);

export const stackPieceResult = z.object({
  n: z.number().int().min(1),
  verdict: stackVerdict,
  secs: z.number().min(0),
  /** The first lines of what the check printed when it failed, secrets masked. */
  tail: z.string().max(2500),
});

/** The last check of each piece for a folder, kept on the daemon (it survives a restart), with the commit it was made for. */
export const stackCheckRecord = z.object({
  at: z.string(),
  head: z.string().max(64),
  base: z.string().max(64),
  /** The pieces it was about (`planKey`): a different plan is a different result. */
  key: z.string().max(16),
  command: z.string().max(400).nullable(),
  source: z.string().max(200).nullable(),
  results: z.array(stackPieceResult).max(80),
  /** Whether the check passes on the base branch as it is: when it doesn't, a piece failing says little. Null when it wasn't run. */
  baseBuilds: z.boolean().nullable(),
  advice: z.array(z.object({ from: z.number().int(), into: z.number().int() })).max(80),
});

export type StackCheckRecord = z.output<typeof stackCheckRecord>;
export type StackPieceView = z.output<typeof stackPiece>;

/** A check under way: what it is doing now, the pieces done so far, and whether a Stop was asked. */
export const stackJob = z.object({
  startedAt: z.string(),
  /** copy (making the copy for piece n), run (the check on piece n), base (the check on the base branch, to compare). */
  step: z.object({ code: z.enum(["copy", "run", "base"]), n: z.number().int().min(0), of: z.number().int().min(0) }),
  stopping: z.boolean(),
  done: z.array(stackPieceResult).max(80),
});

/**
 * What the Changes tab shows: the plan for this folder's branch, read from git and kept for the commit. `status` is
 * "small" when the branch isn't big (the card stays quiet), "none" outside a branch or without a default branch to
 * compare with, "whole" when it is big but can't be split (`why` says why), "toobig" past 1,500 files, else "stack". `why` is a sentence in English with `{n}` places the screen fills.
 */
export const stackState = defineRpc({
  name: "faro.stack.state",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({
    enabled: z.boolean(),
    status: z.enum(["none", "small", "whole", "stack", "toobig"]),
    why: z.string().nullable(),
    branch: z.string().nullable(),
    /** The commits the plan is about, 12 characters each. */
    base: z.string().nullable(),
    head: z.string().nullable(),
    /** Changed files in all; for "toobig", how many there are. */
    files: z.number().int().min(0),
    lines: z.number().int().min(0),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    target: z.number().int().min(0),
    /** The branch's own commits already split it, and are the pieces. */
    fromCommits: z.boolean(),
    pieces: z.array(stackPiece).max(80),
    /** Files with changes that aren't committed: left out of the plan. */
    uncommitted: z.number().int().min(0),
    /** The command Faro would run on each piece, and where it found it; `why` when there is none. */
    check: z.object({ command: z.string().nullable(), source: z.string().nullable(), why: z.string().nullable() }),
    job: stackJob.nullable(),
    /** The last check, only when it was made for this commit and these pieces. */
    result: stackCheckRecord.nullable(),
    /** Why the last check couldn't finish (a copy that couldn't be made, a full disk), when that is so. */
    error: z.string().nullable(),
  }),
});

/** Starts checking each piece in the background, one throwaway copy per piece. */
export const stackCheck = defineRpc({
  name: "faro.stack.check",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** Stops the check now: the run in progress is killed and the copy is removed. */
export const stackStop = defineRpc({
  name: "faro.stack.stop",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/**
 * Makes the local branches, one commit each, after you confirmed their names. `head` and `names` are what the card
 * showed: the daemon plans again, and makes nothing when the branch moved, a name differs or a branch of that name
 * exists. It writes only new branches, with git's plumbing and a temporary index; your files, your index and HEAD are
 * not touched, nothing is pushed, nothing is overwritten or deleted.
 */
export const stackMake = defineRpc({
  name: "faro.stack.make",
  input: z.object({ cwd: z.string().min(1).max(500), head: z.string().min(7).max(64), names: z.array(z.string().min(1).max(200)).min(2).max(80) }),
  output: z.object({
    ok: z.boolean(),
    /** The sentence in English with `{name}` places, and the facts that fill them: the screen says it in the reader's language. */
    message: z.string(),
    vars,
    branches: z.array(z.object({ n: z.number().int().min(1), name: z.string(), commit: z.string(), title: z.string() })).max(80),
  }),
});
