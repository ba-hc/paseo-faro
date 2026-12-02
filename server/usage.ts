/**
 * The quiet line under an answer: what the turn used (tokens, price when the provider reports one,
 * speed). It is a card appended after the answer, drawn small and shown as the "Cost of each
 * answer" setting says; with that on "Never" nothing is appended. No model is called.
 */
import type { PaseoApi } from "./paseo";
import { billingOf } from "../shared/billing";
import { USAGE_KIND, type TurnSpend } from "../shared/turns";
import type { FaroValues } from "../shared/contracts";

/** Where each turn began, to say how long it took. */
export class TurnClock {
  private started = new Map<string, number>();

  begin(agentId: string, at = Date.now()): void {
    this.started.set(agentId, at);
  }

  /** When the turn began (once), or null when this daemon run didn't see it start. */
  end(agentId: string): number | null {
    const at = this.started.get(agentId) ?? null;
    this.started.delete(agentId);
    return at;
  }

  forget(agentId: string): void {
    this.started.delete(agentId);
  }
}

/**
 * How the turn is paid for: "plan" when it runs inside a subscription (the price is what the API
 * would charge, so it reads "≈"), "api" when it is billed per token, "unknown" when Faro can't tell.
 */
export function billedOf(provider: string, model: string | null): "plan" | "api" | "unknown" {
  const kind = billingOf({ provider, model, modelLabel: null, tier: "std" });
  if (kind === "plan" || kind === "go") return "plan";
  if (kind === "extra" || kind === "per-use") return "api";
  return "unknown";
}

/** Whether a card goes under this turn's answer. */
export const wantsUsage = (values: FaroValues | null): boolean => values?.costShow !== "never" && values?.chatCards !== false;

/** Appends the line. A failure here is only a missing line. */
export async function appendUsage(
  paseo: PaseoApi,
  agent: { id: string; provider: string; model?: string | null },
  turnId: string | null,
  spend: TurnSpend,
  startedAt: number | null,
  now = Date.now(),
): Promise<void> {
  const secs = startedAt === null ? null : Math.max(0, Math.round((now - startedAt) / 100) / 10);
  const at = new Date(now).toISOString();
  try {
    await paseo.agents.ref(agent.id).timeline.append({
      type: "plugin",
      id: `usage-${turnId ?? at}`,
      kind: USAGE_KIND,
      version: 1,
      data: { at, tokens: spend.tokens, usd: spend.usd, secs, billed: billedOf(agent.provider, agent.model ?? null) },
    });
  } catch (error) {
    console.error("Faro: usage card:", error);
  }
}
