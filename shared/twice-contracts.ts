import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Written twice" (Faro 1.18 B): the calls the Changes tab makes to the daemon. The daemon compares the lines this
 * branch adds with the code that was in the repository where the branch forked, and with the branch's other new code,
 * with git, and says which new blocks repeat code that is already there. No model, no network. The logic is in
 * `shared/twice.ts` and `server/twice.ts`.
 */

const place = z.object({ path: z.string(), start: z.number(), end: z.number() });

export const twiceMatch = z.object({
  id: z.string(),
  /** In the code that was already here, or in other new code of this branch. */
  where: z.enum(["repo", "branch"]),
  /** The new code, and the code it repeats (in the files as they are now). */
  at: place,
  like: place,
  /** The same code (names and values too), or the same shape with names or values changed. */
  kind: z.enum(["copy", "shape"]),
  /** Percent, 0 to 100. */
  similarity: z.number(),
  tokens: z.number(),
  lines: z.number(),
  /** Other places that repeat the same code. */
  others: z.number(),
  /** Both places are tests. */
  tests: z.boolean(),
  /** The first lines of each, with secrets masked. */
  atText: z.array(z.string()).max(8),
  likeText: z.array(z.string()).max(8),
});

/**
 * The new code of this folder's branch (since it forked from the default branch, plus what isn't committed or tracked)
 * that repeats code already in the repository or other new code, the best twenty, tests last. `ready` is false while
 * the old code is still being read for the first time (the card asks again soon); `partial` says the reading ran out
 * of time and `capped` that the repository was more than the index takes. Kept until a changed file changes.
 */
export const twiceRead = defineRpc({
  name: "faro.twice.read",
  input: z.object({ cwd: z.string().min(1).max(500), fresh: z.boolean().optional() }),
  output: z.object({
    matches: z.array(twiceMatch).max(20),
    total: z.number(),
    partial: z.boolean(),
    capped: z.boolean(),
    ready: z.boolean(),
    files: z.number(),
    base: z.string().nullable(),
    at: z.string(),
  }),
});

/**
 * Sends the lead the best few repeats ("Reuse `a` instead of the copy in `b`, or say why both are needed"), once for each
 * list. The text is built on the daemon from a fresh read, never taken from the client. It goes in at once, or at the end
 * of the turn when the agent is working (the same queue Fix uses). Only from your tap.
 */
export const twiceTell = defineRpc({
  name: "faro.twice.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type TwiceOut = z.output<typeof twiceRead.output>;
export type TwiceMatchOut = z.output<typeof twiceMatch>;
