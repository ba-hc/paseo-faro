import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Callers not updated" (Faro 1.15 C): the calls the Changes tab makes to the daemon. The daemon reads
 * the branch's diff with git, finds the public functions whose shape changed (removed, renamed, other
 * parameters) and searches the tracked files by name for the uses that still have the old shape. Git is
 * read and nothing else: no model, no network. The logic is in `shared/ripple.ts`.
 */

export const rippleUse = z.object({ path: z.string(), line: z.number(), text: z.string() });

/** What happened to a function, as a kind and what the words need (`to` for a rename, `n` for a count of parameters). */
export const rippleHow = z.object({
  kind: z.enum(["removed", "renamed", "more", "fewer", "changed"]),
  to: z.string().optional(),
  n: z.number().optional(),
});

export const rippleSymbol = z.object({
  name: z.string(),
  /** The type of a Go method. */
  owner: z.string().nullable(),
  /** Where it is defined (or was). */
  path: z.string(),
  how: rippleHow,
  /** Null when the search couldn't be made. At most 20 are listed; `total` says how many there are. */
  uses: z.object({ total: z.number(), files: z.number(), list: z.array(rippleUse).max(20) }).nullable(),
});

/**
 * What this folder's branch changed the shape of, and where the old shape is still used. Read from git
 * (cached until a file changes); nothing here holds a merge. `more` counts changed functions beyond the
 * 12 that are searched for.
 */
export const rippleRead = defineRpc({
  name: "faro.ripple.read",
  input: z.object({ cwd: z.string().min(1).max(500), fresh: z.boolean().optional() }),
  output: z.object({ symbols: z.array(rippleSymbol).max(12), more: z.number(), at: z.string() }),
});

/**
 * Sends the lead what the card shows: each function with the uses still written for its old shape, and
 * a request to update them or say why they are fine. The text is built on the daemon from a fresh read,
 * never taken from the client. It goes in at once, or at the end of the turn when the agent is working
 * (the same queue Fix uses). Only from your tap.
 */
export const rippleTell = defineRpc({
  name: "faro.ripple.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

export type RippleOut = z.output<typeof rippleRead.output>;
export type RippleSymbolOut = z.output<typeof rippleSymbol>;
