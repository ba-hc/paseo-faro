/**
 * How a model is paid for, as far as Faro can tell from where it runs. Paseo sends no prices and
 * none are kept here: a table of per-token rates would go stale and the picker would show figures
 * nobody can stand behind. The kind of charge is known for sure, and it's what decides a pick:
 * included in a plan you already pay for, or money on top.
 */
import { subscriptionOf, type Lane } from "./router";

export type Billing = "plan" | "go" | "per-use" | "extra" | "free";

/** CLIs that run on a subscription you sign in with. */
const PLANS = new Set(["claude", "codex", "antigravity", "copilot", "muse"]);

/** A free or preview build says so in its id: "grok-code-free", "minimax:free". */
const FREE = /\bfree\b/;

/**
 * The kind of charge for a lane, or null when Faro can't tell (Pi, an OpenCode model on your own
 * API key or login, a provider it doesn't know).
 */
export function billingOf(lane: Pick<Lane, "provider" | "model" | "modelLabel" | "tier">): Billing | null {
  const model = (lane.model ?? "").toLowerCase();
  const id = `${model} ${(lane.modelLabel ?? "").toLowerCase()}`.replace(/[-_:/]/g, " ");
  if (FREE.test(id)) return "free";
  const plan = subscriptionOf(lane.provider);
  if (plan === "opencode") {
    // OpenCode Go is a flat subscription; OpenCode Zen ("opencode/…") bills per token.
    if (model.startsWith("opencode-go/")) return "go";
    if (model.startsWith("opencode/")) return "per-use";
    return null;
  }
  if (!PLANS.has(plan)) return null;
  // Fable and friends draw on the plan's extra credits, not its usual quota.
  return lane.tier === "ultra" ? "extra" : "plan";
}

/** Whether a pick costs money beyond what you already pay each month. */
export const costsExtra = (b: Billing | null): boolean => b === "per-use" || b === "extra";

/** The short badge, in English (the client translates it). */
export const BILLING_BADGE: Readonly<Record<Billing, string>> = {
  plan: "Plan",
  go: "Go",
  "per-use": "Per use",
  extra: "Extra",
  free: "Free",
};

/** What the badge means, for its tooltip and for screen readers. English; translated by the client. */
export const BILLING_HINT: Readonly<Record<Billing, string>> = {
  plan: "Included in your subscription",
  go: "Included in OpenCode Go",
  "per-use": "Billed per token (OpenCode Zen)",
  extra: "Bills extra credits",
  free: "Free preview: its terms may let the provider keep prompts",
};
