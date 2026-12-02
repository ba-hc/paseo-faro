import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * The calls the Overview's commit rows and the "Why" screen make to the daemon (Faro 1.14 C). The
 * logic is in `shared/provenance.ts` and `server/why-tool.ts`; the records are Faro's own file
 * (`~/.paseo/faro-provenance.jsonl`). Git is read, never written, and no model is called.
 */

/** The thread that made a commit, as far as Faro recorded it. */
export const whyThreadSchema = z.object({
  title: z.string(),
  agentId: z.string(),
  /** The model's name, else the provider's; empty when unknown. */
  model: z.string(),
  /** plan, build, debug, review, ui, explore or quick. */
  kind: z.string(),
  /** When the turn ended. */
  at: z.string(),
  /** Several threads were working in the same folder then, so this is one of the candidates. */
  shared: z.boolean(),
});

/**
 * For each commit hash (short or full) of the project `cwd` belongs to: the thread that made it,
 * or null for one Faro has no record of (made by hand, or before Faro recorded commits). A commit
 * that was rebased or cherry-picked is found by its change.
 */
export const whyCommits = defineRpc({
  name: "faro.why.commits",
  input: z.object({
    cwd: z.string().min(1).max(500),
    hashes: z.array(z.string().regex(/^[0-9a-fA-F]{4,64}$/)).max(40),
  }),
  output: z.object({
    items: z.array(z.object({ hash: z.string(), thread: whyThreadSchema.nullable() })),
  }),
});

/**
 * Why a line (or, with no line, the last five commits of a file) is the way it is: the same words
 * the `faro_why` tool gives an agent. `path` is relative to the project; a path outside it is refused
 * (`ok` false, with the reason in `text`).
 */
export const whyLine = defineRpc({
  name: "faro.why.line",
  input: z.object({
    cwd: z.string().min(1).max(500),
    path: z.string().min(1).max(300),
    line: z.number().int().min(1).max(10_000_000).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    text: z.string(),
    /** The commit that last changed the line (short), when there is one. */
    commit: z.string().nullable(),
    thread: whyThreadSchema.nullable(),
  }),
});

export type WhyThread = z.output<typeof whyThreadSchema>;
export type WhyCommitsAnswer = z.output<typeof whyCommits.output>;
