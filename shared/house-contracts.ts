import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "House checks" (Faro 1.17 D): the calls the Changes tab makes to the daemon. The daemon runs the repo's own
 * pattern checks (`checks` in the trusted .faro/config.json) on the lines the branch adds, with git and nothing
 * else, and keeps the review notes you send the lead so it can notice the rule you keep writing by hand. No model
 * reads any of it and nothing leaves the machine. The logic is in `shared/house.ts`.
 */

/** A line that broke a check, with secrets masked and cut to 160 characters. */
export const houseFindingOut = z.object({ path: z.string().max(400), line: z.number().int().min(1), text: z.string().max(200) });

/** The findings of one check: `total` can be more than the 30 listed. */
export const houseGroupOut = z.object({
  check: z.string().max(80),
  message: z.string().max(240),
  total: z.number().int().min(1),
  findings: z.array(houseFindingOut).max(30),
});

/** A check the config has and Faro runs. */
export const houseCheckOut = z.object({ name: z.string().max(80), message: z.string().max(240), paths: z.array(z.string().max(200)).max(20), exclude: z.array(z.string().max(200)).max(20) });

/** The check a suggestion proposes: the rule's words as an escaped literal pattern, for the folder the noted files share. */
export const houseProposedCheck = z.object({ name: z.string().max(80), pattern: z.string().max(200), paths: z.array(z.string().max(200)).max(1), message: z.string().max(240) });

/** A rule the notes say you keep writing. `key` is what remembers it was dismissed or accepted. */
export const houseSuggestionOut = z.object({
  key: z.string().max(300),
  rule: z.string().max(200),
  count: z.number().int().min(1),
  days: z.number().int().min(1),
  threads: z.number().int().min(0),
  examples: z.array(z.object({ path: z.string().max(400), line: z.number().int().min(1).nullable() })).max(3),
  check: houseProposedCheck.nullable(),
});

/**
 * What the Changes tab shows: the house checks that found something, by check; the checks Faro runs here (names
 * only matter for "3 rules, nothing found"); any `checks` entry the config has that Faro refused (`checks[1].pattern`);
 * and the rule the review notes suggest, if any. `canAdd` says whether Faro could write the suggestion into
 * `.faro/config.json` now, and why not. With the setting off, or with an untrusted config, there are no checks.
 */
export const houseRead = defineRpc({
  name: "faro.house.read",
  input: z.object({ cwd: z.string().min(1).max(500) }),
  output: z.object({
    enabled: z.boolean(),
    checks: z.array(houseCheckOut).max(20),
    groups: z.array(houseGroupOut).max(20),
    refused: z.array(z.string().max(80)).max(40),
    suggestion: houseSuggestionOut.nullable(),
    canAdd: z.object({ ok: z.boolean(), why: z.string().max(300).nullable() }),
    at: z.string(),
  }),
});

/**
 * Keeps the review notes you just sent the lead, to learn from: at most 30, each cut to 600 characters, secrets
 * masked, with the thread they were written in and the day. Called by the Changes tab when you send a review.
 * Nothing is kept with the setting off.
 */
export const houseNote = defineRpc({
  name: "faro.house.note",
  input: z.object({
    cwd: z.string().min(1).max(500),
    agentId: z.string().min(1).max(200).optional(),
    notes: z
      .array(
        z.object({
          path: z.string().max(400),
          line: z.number().int().min(0).nullable(),
          note: z.string().max(600),
          excerpt: z.string().max(400),
        }),
      )
      .max(30),
  }),
  output: z.object({ stored: z.number().int().min(0) }),
});

/**
 * Sends the lead the lines that broke a house rule, asking for them to be changed or marked `faro-allow:` with a
 * reason. The text is built on the daemon from a fresh read, never taken from the client. It goes in at once, or at
 * the end of the turn when the agent is working (the same queue Fix uses), once for each list. Only from your tap.
 */
export const houseTell = defineRpc({
  name: "faro.house.tell",
  input: z.object({ cwd: z.string().min(1).max(500), agentId: z.string().min(1).max(200) }),
  output: z.object({ ok: z.boolean(), message: z.string(), queued: z.boolean() }),
});

/**
 * Writes the suggested rule into `rules` in `.faro/config.json` (and the check into `checks` with `withCheck`),
 * keeping the rest of the file as it is, and trusts the file again in the same step. The rule and the check are
 * rebuilt on the daemon from the notes, never taken from the client. Refused when the file is untrusted or changed
 * since you trusted it, and never written over a file that isn't valid JSON. Only from your tap.
 */
export const houseAccept = defineRpc({
  name: "faro.house.accept",
  input: z.object({ cwd: z.string().min(1).max(500), key: z.string().min(1).max(300), withCheck: z.boolean() }),
  output: z.object({ ok: z.boolean(), message: z.string(), trusted: z.boolean() }),
});

/** "Not now": the suggestion is never offered again. */
export const houseDismiss = defineRpc({
  name: "faro.house.dismiss",
  input: z.object({ cwd: z.string().min(1).max(500), key: z.string().min(1).max(300) }),
  output: z.object({ ok: z.boolean() }),
});

export type HouseView = z.output<typeof houseRead.output>;
export type HouseGroupView = z.output<typeof houseGroupOut>;
export type HouseSuggestionView = z.output<typeof houseSuggestionOut>;
