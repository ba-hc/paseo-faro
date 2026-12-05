import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { MEMORY_KINDS } from "./memory";

/**
 * The calls Recall and Settings make to the daemon (Faro 1.13 M): search what earlier threads of a
 * project asked and found, forget it, and the corrections you made in more than one thread. The
 * logic is in `shared/memory.ts`; the records stay in `~/.paseo/faro-memory.jsonl`. No model is called.
 */

const kind = z.enum(MEMORY_KINDS);

export const memoryHitSchema = z.object({
  id: z.string(),
  kind,
  project: z.string(),
  /** The project's folder as written, for its name. */
  root: z.string(),
  agentId: z.string(),
  /** The thread's title when it was recorded. */
  title: z.string(),
  at: z.string(),
  /** What was asked, found and said to do next: the sentence that matched, or the start. */
  ask: z.string(),
  found: z.string(),
  next: z.string(),
  files: z.array(z.string()),
  /** The words of the query this record has, for marking them. */
  terms: z.array(z.string()),
  score: z.number(),
});

/**
 * Looks in this project's memory (the one `cwd` belongs to) or in all of it. An empty query lists the
 * newest. `kinds` narrows it (Recall's notes list asks for notes and decisions). Corrections are never results.
 */
export const memorySearch = defineRpc({
  name: "faro.memory.search",
  input: z.object({
    query: z.string().max(300),
    cwd: z.string().max(500).optional(),
    everywhere: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(12),
    kinds: z.array(kind).max(4).optional(),
  }),
  output: z.object({
    hits: z.array(memoryHitSchema),
    /** `project` when it looked in one project; `everywhere` when it looked in all. */
    scope: z.enum(["project", "everywhere"]),
    /** The project it looked in, by its folder's name, or null. */
    name: z.string().nullable(),
    /** How many records that scope holds (all kinds but corrections). */
    total: z.number(),
  }),
});

/** Removes one record. */
export const memoryForget = defineRpc({
  name: "faro.memory.forget",
  input: z.object({ id: z.string().min(1).max(80) }),
  output: z.object({ ok: z.boolean() }),
});

/** Removes everything remembered of the project `cwd` belongs to, corrections included. */
export const memoryForgetProject = defineRpc({
  name: "faro.memory.forget-project",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({ removed: z.number() }),
});

/** How much is remembered, in total and by project. */
export const memoryStats = defineRpc({
  name: "faro.memory.stats",
  input: z.object({}),
  output: z.object({
    total: z.number(),
    bytes: z.number(),
    kinds: z.object({ turn: z.number(), note: z.number(), decision: z.number(), rule: z.number() }),
    projects: z.array(z.object({ project: z.string(), root: z.string(), name: z.string(), count: z.number(), notes: z.number(), last: z.string() })).max(200),
    path: z.string(),
  }),
});

export const suggestionSchema = z.object({
  key: z.string(),
  project: z.string(),
  /** The project's folder as written: where CREW.md lives. */
  root: z.string(),
  text: z.string(),
  threads: z.number(),
  last: z.string(),
  titles: z.array(z.string()).max(4),
});

/**
 * Corrections you made in two or more threads of one project ("never push to main"), for CREW.md. For
 * the project `cwd` belongs to, or every project without it. Ones you dismissed or CREW.md already holds are left out.
 */
export const memorySuggestions = defineRpc({
  name: "faro.memory.suggestions",
  input: z.object({ cwd: z.string().max(500).optional() }),
  output: z.object({ items: z.array(suggestionSchema).max(20) }),
});

/** "Not a rule": this one, and any alike, never comes back. */
export const memoryDismissSuggestion = defineRpc({
  name: "faro.memory.dismiss-suggestion",
  input: z.object({ project: z.string().min(1).max(500), text: z.string().min(1).max(400) }),
  output: z.object({ ok: z.boolean() }),
});

/**
 * "Add to rules" (Loop 3): writes one suggestion into the repo's `.faro/config.json`, the file that is injected into
 * agents, through the same path as an accepted House Check (so the file is trusted again in the same step), and
 * stops offering it. Only a sentence `faro.memory.suggestions` offers for this folder's project is written; `message`
 * says what happened, or why nothing did (an untrusted or changed `.faro` file, a worktree that uses its main checkout's).
 */
export const memoryAcceptRule = defineRpc({
  name: "faro.memory.accept-rule",
  input: z.object({ cwd: z.string().min(1).max(500), text: z.string().min(1).max(400) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** A note from you for the next agent in a project (it reads it with `faro_recall`). */
export const memoryNote = defineRpc({
  name: "faro.memory.note",
  input: z.object({ cwd: z.string().min(1).max(500), text: z.string().min(1).max(500), files: z.array(z.string().max(200)).max(12).optional() }),
  output: z.object({ ok: z.boolean(), id: z.string().nullable() }),
});
