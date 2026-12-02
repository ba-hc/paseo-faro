import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Settings the change needs" (Faro 1.18 C): the calls the Changes tab makes to the daemon. The daemon finds the environment variables
 * the branch starts to read (and the ones it stops reading) in the code, and checks where this repository declares its settings: an
 * example .env file, compose, a Dockerfile, CI, deploy files, the docs. Read with git and files on this computer; no model, nothing is
 * sent. Only names are in these answers, never a value. The logic is in `shared/envs.ts`.
 */

export const envKind = z.enum(["example", "compose", "docker", "ci", "k8s", "deploy", "docs"]);

export const envAdded = z.object({
  name: z.string().max(64),
  /** The first place the code reads it, and how many places do. */
  first: z.object({ path: z.string().max(400), line: z.number().int().min(1) }),
  places: z.number().int().min(1),
  /** `required`: the code gives no default. `default`: it gives one. `optional`: it copes without. */
  need: z.enum(["required", "default", "optional"]),
  /** Each kind of file this repository declares settings in, and whether the name is in one. */
  where: z.array(z.object({ kind: envKind, has: z.boolean() })).max(7),
  /** Whether your own .env sets it (names only): asked only of a name with no default, and only with the setting on. */
  local: z.enum(["set", "unset"]).nullable(),
});

export const envGone = z.object({ name: z.string().max(64), still: z.array(envKind).max(7) });

/**
 * The settings this folder's branch starts or stops reading, since it forked from the default branch plus what isn't committed or tracked
 * yet. `added` is empty and `gone` is empty when there is nothing to say (the card then shows nothing). `kinds` are the places this
 * repository declares settings, `example` the example file's own name. `partial` says something wasn't read (too big, too slow).
 */
export const envsRead = defineRpc({
  name: "faro.envs.read",
  input: z.object({ cwd: z.string().min(1).max(500), fresh: z.boolean().optional() }),
  output: z.object({
    added: z.array(envAdded).max(60),
    gone: z.array(envGone).max(60),
    kinds: z.array(envKind).max(7),
    example: z.string().max(200).nullable(),
    more: z.number().int().min(0),
    partial: z.boolean(),
    base: z.string().nullable(),
    at: z.string(),
  }),
});

/**
 * Sends the lead where each new setting should be declared (and what is left over), once for each list. The text is built on the daemon
 * from a fresh read, never taken from the client. It goes in at once, or at the end of the turn when the agent is working (the same queue
 * Fix uses). Only from your tap.
 */
export const envsTell = defineRpc({
  name: "faro.envs.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type EnvsOut = z.output<typeof envsRead.output>;
export type EnvAddedOut = z.output<typeof envAdded>;
export type EnvGoneOut = z.output<typeof envGone>;
