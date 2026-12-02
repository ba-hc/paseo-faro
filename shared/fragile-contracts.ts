import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Handle with care" (Faro 1.16 D): the calls the Changes tab makes to the daemon. The daemon reads the
 * repository's own git history once per commit (which files were fixed often, reverted, or fixed within a
 * week of a change; no model, no network) and says which of the files this branch changes are among them.
 * The logic is in `shared/fragile.ts`.
 */

export const fragileLevel = z.enum(["fragile", "watch", "calm"]);

export const fragileFile = z.object({
  /** From the repository's top. */
  path: z.string(),
  level: fragileLevel,
  /** Orders files within a level; not a measure of anything on its own. */
  score: z.number(),
  commits: z.number(),
  /** Fix commits, reverts included. */
  fixes: z.number(),
  reverts: z.number(),
  /** Fixes that came within a week of a change. */
  soon: z.number(),
  authors: z.number(),
  /** In English: "Fixed 9 times this year, 4 of them within a week of a change". The screens build it again in the reader's language from the counts. */
  line: z.string(),
  /** The last fixes' subjects, newest first, with secrets masked and cut to 100 characters; `at` is Unix seconds. */
  last: z.array(z.object({ subject: z.string(), at: z.number() })).max(3),
});

/**
 * The files this folder's branch changes (since it forked from the default branch, plus what isn't committed
 * yet; `uncommitted` is only the latter) that the history says break often, fragile first. Calm files are only
 * counted. `ready` is false while the history is still being read (a large repository's first look) or when
 * there is none to read: ask again later.
 */
export const fragileRead = defineRpc({
  name: "faro.fragile.read",
  input: z.object({ cwd: z.string().min(1).max(500), scope: z.enum(["branch", "uncommitted"]).optional() }),
  output: z.object({ files: z.array(fragileFile).max(40), more: z.number(), calm: z.number(), ready: z.boolean(), at: z.string() }),
});

/**
 * Asks the lead, once for each list of files, to add or point to a test that covers what it changed in them and to
 * re-read their last fixes before changing their code again. The text is built on the daemon from the history,
 * never taken from the client. It goes in at once, or at the end of the turn when the agent is working (the same
 * queue Fix uses). Only from your tap.
 */
export const fragileTell = defineRpc({
  name: "faro.fragile.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type FragileOut = z.output<typeof fragileRead.output>;
export type FragileFileOut = z.output<typeof fragileFile>;
