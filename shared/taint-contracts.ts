import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The Rule of Two (Faro 1.13): the card a full-access agent leaves, and starting its tracking over. */

const leg = z.enum(["untrusted", "secrets", "egress"]);

/**
 * In the chat after a turn that read untrusted content, touched a secret and sent data out without
 * asking (full access, or a rule of the provider's own). `at` is when Faro noticed; it matches
 * `warned` on the agent's `faro.taint` mark, so the card folds once that is reset.
 */
export const taintCard = z.object({
  at: z.string(),
  legs: z.array(z.object({ leg, what: z.string().max(200) })).max(3),
});

/** Forgets what Faro tracked for the agent: you looked, and the session is clean as far as you are concerned. */
export const taintReset = defineRpc({
  name: "faro.taint.reset",
  input: z.object({ agentId: z.string() }),
  output: z.object({ ok: z.boolean() }),
});
