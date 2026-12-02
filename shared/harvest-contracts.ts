import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { SOMEDAY_KINDS } from "./harvest";

/**
 * RPCs for Someday and quota harvest (Faro 1.13): the list of small tasks that wait for spare quota,
 * and what the quota says right now. The list lives in `~/.paseo/faro-someday.json` on the host;
 * nothing here starts a model except `faro.someday.run`, which you tap.
 */

const kind = z.enum(SOMEDAY_KINDS);

const run = z.object({
  at: z.string(),
  agentId: z.string(),
  lane: z.string(),
  auto: z.boolean(),
  window: z.string().nullable(),
  plan: z.string().optional(),
  verdict: z.enum(["no change", "check passes", "check fails", "no check", "failed", "stopped"]).optional(),
  commits: z.number().optional(),
  dirty: z.number().optional(),
});

export const somedayTask = z.object({
  id: z.string(),
  text: z.string(),
  cwd: z.string(),
  kind,
  addedAt: z.string(),
  triedAt: z.string().optional(),
  error: z.string().optional(),
  runs: z.array(run),
});

/** The tasks that wait (oldest first, the order they will be taken) and the ones that ran (newest first). */
export const somedayList = defineRpc({
  name: "faro.someday.list",
  input: z.object({}),
  output: z.object({ waiting: z.array(somedayTask), done: z.array(somedayTask) }),
});

/** Adds a task. The kind is guessed from the words unless given. The folder must exist on the host. */
export const somedayAdd = defineRpc({
  name: "faro.someday.add",
  input: z.object({ text: z.string().min(1).max(8000), cwd: z.string().min(1).max(500), kind: kind.optional() }),
  output: z.object({ task: somedayTask }),
});

export const somedayRemove = defineRpc({
  name: "faro.someday.remove",
  input: z.object({ id: z.string().min(1).max(80) }),
  output: z.object({ ok: z.boolean() }),
});

/** Starts a waiting task now, on the best model your plan includes, whatever the quota says. Your tap. */
export const somedayRun = defineRpc({
  name: "faro.someday.run",
  input: z.object({ id: z.string().min(1).max(80) }),
  output: z.object({ message: z.string(), agentId: z.string(), lane: z.string() }),
});

const other = z.object({
  name: z.string(),
  short: z.string(),
  left: z.number().nullable(),
  keeps: z.number().nullable(),
  need: z.number(),
  ok: z.boolean(),
  earlier: z.boolean(),
});

/** What the quota says now: each plan with a window about to reset, whether Faro would use it, and the caps. */
export const harvestStatus = defineRpc({
  name: "faro.harvest.status",
  input: z.object({}),
  output: z.object({
    on: z.boolean(),
    waiting: z.number(),
    running: z.number(),
    startsToday: z.number(),
    daily: z.number(),
    sources: z.array(
      z.object({
        subscription: z.string(),
        plan: z.string(),
        ok: z.boolean(),
        reset: z.object({ id: z.string(), label: z.string(), name: z.string(), minutes: z.number(), left: z.number(), resetsAt: z.string() }),
        others: z.array(other),
        reason: z.string(),
      }),
    ),
  }),
});
