import type { AgentRef, PluginOpenScreenInput } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";

/**
 * Shared client state set at contribute time or by always-mounted surfaces, so timeline cards
 * (which receive no navigation) and transformers (which are synchronous) can use it.
 */
let open: ((input: PluginOpenScreenInput) => void) | null = null;
/**
 * Agent openers by host. With two hosts in one window each surface registers its own, so one host
 * mounting a screen no longer replaces the other's; an agent opens through its own host's opener.
 */
const openers = new Map<string, (agentId: string, serverId?: string) => void>();
let latestOpener: ((agentId: string, serverId?: string) => void) | null = null;
let cards = true;

/**
 * The host this copy of Faro was loaded for. Each host gets its own copy (and its own module
 * state), and the sidebar view, which spans hosts, gets no `host` prop: Home's header item, which
 * does, publishes it here so the sidebar's queries share their cache keys with Home and Settings.
 */
let thisHost: string | null = null;
const hostListeners = new Set<() => void>();

export function setThisHost(id: string): void {
  if (thisHost === id) return;
  thisHost = id;
  for (const fn of hostListeners) fn();
}

export function useThisHost(): string | null {
  return useSyncExternalStore(
    (fn) => {
      hostListeners.add(fn);
      return () => hostListeners.delete(fn);
    },
    () => thisHost,
    () => thisHost,
  );
}

export function setOpenScreen(fn: ((input: PluginOpenScreenInput) => void) | null): void {
  open = fn;
}

export function openFaro(screenId: "home" | "mission", params?: Record<string, string>): void {
  open?.({ screenId, ...(params ? { params } : {}) });
}

/** Registers an opener; the returned function removes it (only if it is still the one registered). */
export function setAgentOpener(fn: ((agentId: string, serverId?: string) => void) | null, hostId = "default"): () => void {
  if (!fn) return () => undefined;
  openers.set(hostId, fn);
  latestOpener = fn;
  return () => {
    if (openers.get(hostId) === fn) openers.delete(hostId);
    if (latestOpener === fn) latestOpener = [...openers.values()].pop() ?? null;
  };
}

export function openAgent(agentId: string, serverId?: string): boolean {
  const fn = (serverId ? openers.get(serverId) : undefined) ?? latestOpener;
  if (!fn) return false;
  fn(agentId, serverId);
  return true;
}

export function setCardsEnabled(value: boolean): void {
  cards = value;
}

export function cardsEnabled(): boolean {
  return cards;
}

type Navigation = { openAgent: (input: { agentId: string; serverId?: string }) => void } | undefined;

/** Lets surfaces that receive navigation share it with timeline cards. Returns the cleanup. */
export function shareNavigation(navigation: Navigation, hostId?: string): () => void {
  if (!navigation) return () => undefined;
  return setAgentOpener((agentId, serverId) => navigation.openAgent({ agentId, ...(serverId ? { serverId } : {}) }), hostId);
}

let openRef: ((ref: AgentRef) => void) | null = null;

/** The sidebar view's ref-based navigation, preferred when present. Returns the cleanup. */
export function setRefOpener(fn: (ref: AgentRef) => void): () => void {
  openRef = fn;
  return () => {
    if (openRef === fn) openRef = null;
  };
}

export function openAgentRef(ref: AgentRef): boolean {
  if (openRef) {
    openRef(ref);
    return true;
  }
  return openAgent(ref.id, ref.hostId);
}
