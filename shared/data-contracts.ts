import { z } from "zod";

/**
 * Data at risk (Faro 1.17). The findings travel inside `faro.review.hard-checks` (`data`, with
 * `dataHolds`), like the 1.13 safety findings; keeping one with a reason goes through
 * `faro.safety.keep`, with the key the finding came with. This is only the shape of one finding.
 */
export const dataOut = z.object({
  path: z.string(),
  line: z.number(),
  kind: z.enum(["drop-table", "drop-database", "drop-column", "truncate", "delete-all", "update-all", "type-change", "not-null", "rename", "drop-index", "drop-constraint", "unique", "reset"]),
  target: z.string(),
  text: z.string(),
  severity: z.enum(["holds", "warn"]),
  why: z.string(),
  key: z.string(),
  kept: z.object({ reason: z.string(), at: z.string() }).nullable(),
});
