import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * The calls Settings makes for "Where the time went" (Faro 1.15 B): each project's recent turns split
 * by kind of work, with the one suggestion its numbers support, and forgetting a project's record. The
 * arithmetic is in `shared/profile.ts`; the record stays in `~/.paseo/faro-profile.json`. No model is called.
 */

/** Milliseconds per kind of work, over the project's recorded turns. */
const millis = z.object({
  check: z.number(),
  command: z.number(),
  read: z.number(),
  edit: z.number(),
  web: z.number(),
  agents: z.number(),
  waiting: z.number(),
  thinking: z.number(),
});

/** A suggestion from the numbers: agents run a slow check again and again, and a quicker one would save about `savedMs` a turn. */
export const profileAdvice = z.object({
  kind: z.literal("check"),
  share: z.number(),
  runMs: z.number(),
  runs: z.number(),
  savedMs: z.number(),
  what: z.string().nullable(),
});

export const profileProject = z.object({
  /** The repository's key, what `faro.profile.forget` takes. */
  project: z.string(),
  name: z.string(),
  /** The project's folder as written. */
  root: z.string(),
  turns: z.number(),
  totalMs: z.number(),
  ms: millis,
  last: z.string(),
  advice: profileAdvice.nullable(),
});

/** Projects with recorded turns, the newest first. */
export const profileProjects = defineRpc({
  name: "faro.profile.projects",
  input: z.object({}),
  output: z.object({ projects: z.array(profileProject), turns: z.number() }),
});

/** Drops one project's record. The turns' summaries on the agents stay. */
export const profileForget = defineRpc({
  name: "faro.profile.forget",
  input: z.object({ project: z.string().min(1).max(1000) }),
  output: z.object({ ok: z.boolean() }),
});
