import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** RPCs for "What worked for you" (Faro 1.13): the scoreboard in Settings → Routing, and forgetting it. */

const laneStat = z.object({
  lane: z.string(),
  kind: z.string(),
  turns: z.number(),
  good: z.number(),
  bad: z.number(),
  rate: z.number(),
  nudge: z.number(),
  reason: z.string().nullable(),
});

/** Every model and kind of task with a record, most turns first. Read from the daemon's file; no model. */
export const trackTableRpc = defineRpc({
  name: "faro.track.table",
  input: z.object({}),
  output: z.object({ rows: z.array(laneStat), outcomes: z.number() }),
});

/** Drops every outcome: routing goes back to quota, kind and vendor alone. */
export const trackForget = defineRpc({
  name: "faro.track.forget",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});
