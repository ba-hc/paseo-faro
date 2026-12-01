/**
 * A line in the chat whenever the model or account behind a thread changes: from, to, why, and what
 * the new one reads again with a cold cache. Appended after a hand-off (quota, outage or the
 * handoff sheet), after a model change from the composer, and when the guard escalates a thread.
 * Tokens and the share of the window only: Faro keeps no price list, so there are no dollars.
 */
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { SWITCH_KIND, rereadOf } from "../shared/turns";

export type SwitchInput = { from: string; to: string; why: string; /** Tokens the new model starts with, when it is not the whole context (a handoff). */ startTokens?: number };

export const wantsSwitchLog = (values: FaroValues | null): boolean => values?.logSwitches !== false && values?.chatCards !== false;

/**
 * Appends the line to `agentId`'s chat. On a model change inside one thread the whole context is
 * read again, from the agent's last usage; a new thread reads only its handoff note.
 */
export async function recordSwitch(paseo: PaseoApi, agentId: string, input: SwitchInput, values: FaroValues | null, now = Date.now()): Promise<boolean> {
  if (!wantsSwitchLog(values)) return false;
  let reread: { tokens: number; share: number | null } | null = null;
  if (typeof input.startTokens === "number") reread = { tokens: Math.round(input.startTokens), share: null };
  else {
    const usage = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent.lastUsage;
    reread = rereadOf(usage);
  }
  const at = new Date(now).toISOString();
  try {
    await paseo.agents.ref(agentId).timeline.append({
      type: "plugin",
      id: `switch-${now}`,
      kind: SWITCH_KIND,
      version: 1,
      data: { at, from: input.from.slice(0, 120), to: input.to.slice(0, 120), why: input.why.slice(0, 120), reread },
    });
    return true;
  } catch (error) {
    console.error("Faro: switch line:", error);
    return false;
  }
}

/** Why a hand-off happened, in the words the line uses. */
export const switchWhy = (reason: "quota" | "outage" | "sheet", automatic: boolean): string =>
  reason === "quota" ? (automatic ? "its quota ran out" : "you moved it after its quota ran out") : reason === "outage" ? (automatic ? "its vendor was down" : "you moved it while its vendor was down") : "you handed it off";
