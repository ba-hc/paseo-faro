import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * "Checked by Faro" (Faro 1.14): the block a pull request description ends with. The daemon reads
 * what it knows (the check runs it recorded, the proof lab's verdict, the hard checks and safety
 * findings, the collision radar, which models worked on the thread) and writes it as markdown; the
 * words are built in `shared/ship.ts`. Reads only: nothing runs, nothing is pushed or sent.
 */

/**
 * The block for the folder's branch, from the thread `agentId` (for the proof and the models).
 * `markdown` is empty when the `prEvidence` setting is off or Faro knows nothing worth saying; the
 * caller then asks for the description exactly as it did before.
 */
export const shipEvidence = defineRpc({
  name: "faro.ship.evidence",
  input: z.object({ cwd: z.string().max(500), agentId: z.string().max(200).nullable().optional() }),
  output: z.object({
    /** Faro's `prEvidence` setting. */
    enabled: z.boolean(),
    markdown: z.string().max(12_000),
    /** How many lines the block has. */
    lines: z.number().int().min(0),
    /** When Faro read it, ISO. */
    at: z.string(),
  }),
});

export type ShipEvidence = z.output<typeof shipEvidence.output>;
