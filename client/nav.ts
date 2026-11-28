import type { AgentRef, PluginOpenScreenInput } from "@getpaseo/plugin/client";

/**
 * Shared client state set at contribute time or by always-mounted surfaces, so timeline cards
 * (which receive no navigation) and transformers (which are synchronous) can use it.
 */
let open: ((input: PluginOpenScreenInput) => void) | null = null;
let openAgentFn: ((agentId: string, serverId?: string) => void) | null = null;
let cards = true;

export function setOpenScreen(fn: ((input: PluginOpenScreenInput) => void) | null): void {
  open = fn;
}

export function openFaro(screenId: "home" | "mission", params?: Record<string, string>): void {
  open?.({ screenId, ...(params ? { params } : {}) });
}

export function setAgentOpener(fn: ((agentId: string, serverId?: string) => void) | null): void {
  if (fn) openAgentFn = fn;
}

export function openAgent(agentId: string, serverId?: string): boolean {
  if (!openAgentFn) return false;
  openAgentFn(agentId, serverId);
  return true;
}

export function setCardsEnabled(value: boolean): void {
  cards = value;
}

export function cardsEnabled(): boolean {
  return cards;
}

type Navigation = { openAgent: (input: { agentId: string; serverId?: string }) => void } | undefined;

/** Lets surfaces that receive navigation share it with timeline cards. */
export function shareNavigation(navigation: Navigation): void {
  if (navigation) setAgentOpener((agentId, serverId) => navigation.openAgent({ agentId, ...(serverId ? { serverId } : {}) }));
}

let openRef: ((ref: AgentRef) => void) | null = null;

/** The sidebar view's ref-based navigation, preferred when present. */
export function setRefOpener(fn: (ref: AgentRef) => void): void {
  openRef = fn;
}

export function openAgentRef(ref: AgentRef): boolean {
  if (openRef) {
    openRef(ref);
    return true;
  }
  return openAgent(ref.id, ref.hostId);
}
