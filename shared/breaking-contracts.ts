import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Breaking for clients" (Faro 1.17 C): the calls the Changes tab makes to the daemon. The daemon reads the API
 * contract files the branch changed (OpenAPI or Swagger, GraphQL schemas, protobuf) as they were at the branch's base
 * and as they are now, with git, and says which differences break a client built for the old contract. No model, no
 * network. The logic is in `shared/breaking.ts` and the files it reads.
 */

/** The facts a finding's sentence is made of; the screens say it again in the reader's language from `kind` and these. */
const facts = z.record(z.string(), z.union([z.string(), z.number()]));

export const breakingFinding = z.object({
  /** The file the change is in: the new one, or the old one when the thing was removed. */
  file: z.string(),
  kind: z.string(),
  /** What changed, as code: `GET /users/{id}`, `Query.user`, `users.v1.User.email = 3`. */
  pointer: z.string(),
  d: facts,
  /** The sentence, in English. */
  words: z.string(),
  breaking: z.boolean(),
  /** In the new file, or in the old one when `lineIn` says so (something removed). Null when it can't be found. */
  line: z.number().nullable(),
  lineIn: z.enum(["new", "old"]),
  /** It was marked deprecated before it was removed. */
  deprecated: z.boolean().optional(),
});

export const breakingNote = z.object({ kind: z.string(), d: facts });

export const breakingFile = z.object({
  /** From the folder the agent works in. */
  path: z.string(),
  /** Where it was, when the file moved. */
  was: z.string().nullable(),
  format: z.enum(["openapi", "graphql", "proto"]),
  status: z.enum(["compared", "added", "removed", "unreadable", "skipped"]),
  /** Why nothing was compared, when nothing was. */
  why: breakingNote.nullable(),
  notes: z.array(breakingNote).max(10),
  /** Breaking ones first, then the rest in the order they were found. */
  findings: z.array(breakingFinding).max(400),
  /** Safe changes beyond the ones listed. */
  more: z.number(),
});

/**
 * The contract files this folder's branch changed (since it forked from the default branch, plus what isn't committed),
 * each with what changed in it, the ones with breaking changes first. Read from git and kept until a contract file
 * changes; `changed` is 0 when the branch touched none (the card then shows nothing). At most 50 files of 2 MB are read,
 * in 10 seconds; `skipped` says what wasn't.
 */
export const breakingRead = defineRpc({
  name: "faro.breaking.read",
  input: z.object({ cwd: z.string().min(1).max(500), fresh: z.boolean().optional() }),
  output: z.object({
    files: z.array(breakingFile).max(60),
    breaking: z.number(),
    safe: z.number(),
    changed: z.number(),
    skipped: z.array(z.object({ path: z.string(), why: breakingNote })).max(60),
    base: z.string().nullable(),
    at: z.string(),
  }),
});

/**
 * Sends the lead the breaking changes, once for each list, with a request to keep the old shape working (a new
 * version, a deprecation first, an optional field) or to say who has to update. The text is built on the daemon from a
 * fresh read, never taken from the client. It goes in at once, or at the end of the turn when the agent is working (the
 * same queue Fix uses). Only from your tap.
 */
export const breakingTell = defineRpc({
  name: "faro.breaking.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type BreakingOut = z.output<typeof breakingRead.output>;
export type BreakingFindingOut = z.output<typeof breakingFinding>;
export type BreakingFileOut = z.output<typeof breakingFile>;
