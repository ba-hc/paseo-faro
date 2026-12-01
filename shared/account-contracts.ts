/** The wire shapes for accounts (1.12 G): the account rows, what a stopped thread may continue on, and the tap that continues it. */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const balance = z.object({ unit: z.enum(["usd", "credits", "requests", "tokens"]), used: z.number().nullable(), remaining: z.number().nullable(), limit: z.number().nullable() });

export const accountOut = z.object({
  provider: z.string(),
  name: z.string(),
  kind: z.enum(["plan", "credits"]),
  family: z.string(),
  vendor: z.string(),
  title: z.string(),
  label: z.string(),
  plan: z.string().nullable(),
  left: z.number().nullable(),
  window: z.string().nullable(),
  resetsAt: z.string().nullable(),
  problem: z.string().nullable(),
  out: z.boolean(),
  balance: balance.nullable(),
  present: z.boolean(),
  /** Running threads on this login right now. */
  inUse: z.number(),
});
export type AccountOut = z.output<typeof accountOut>;

export const candidateOut = z.object({ provider: z.string(), label: z.string(), family: z.string(), plan: z.string().nullable(), left: z.number().nullable() });

/** The accounts you named with what each reports, and the providers you could still name. */
export const readAccounts = defineRpc({
  name: "faro.accounts",
  input: z.object({ force: z.boolean().optional() }),
  output: z.object({ accounts: z.array(accountOut), candidates: z.array(candidateOut), fetchedAt: z.string() }),
});

export const laneOut = z.object({
  provider: z.string(),
  key: z.string(),
  name: z.string(),
  kind: z.enum(["plan", "credits"]),
  model: z.string().nullable(),
  modelLabel: z.string().nullable(),
  same: z.boolean(),
  thinking: z.string().nullable(),
  left: z.number().nullable(),
  resetsAt: z.string().nullable(),
  balance: balance.nullable(),
  billing: z.enum(["plan", "go", "per-use", "extra", "free"]).nullable(),
});
export type LaneOut = z.output<typeof laneOut>;

/** What a thread stopped by a quota limit may continue on inside its own vendor: another account, paid credits. */
export const limitOptions = defineRpc({
  name: "faro.limit-options",
  input: z.object({ agentId: z.string() }),
  output: z.object({
    family: z.string(),
    policy: z.object({ accounts: z.enum(["ask", "own", "never"]), paid: z.enum(["ask", "never", "allowed"]) }),
    account: laneOut.nullable(),
    paid: laneOut.nullable(),
    accounts: z.array(accountOut),
    /**
     * The other vendor Faro would hand this thread to (the card's "Continue on …"), with how that lane is
     * billed. `paid` is a lane that costs money on top of a plan (extra credits, per-token): Faro asks first.
     */
    vendor: z.object({ label: z.string(), billing: z.enum(["plan", "go", "per-use", "extra", "free"]).nullable(), paid: z.boolean() }).nullable(),
  }),
});

/** Continues the thread on another account or on paid credits. Paid credits need `confirmed` unless Settings allow them. */
export const limitContinue = defineRpc({
  name: "faro.limit-continue",
  input: z.object({ agentId: z.string(), lane: z.enum(["account", "paid"]), confirmed: z.boolean().optional() }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), message: z.string() }),
});
