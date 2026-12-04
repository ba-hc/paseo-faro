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

/** The host this copy of Faro serves, outside React (keyboard shortcuts). */
export const getThisHost = (): string | null => thisHost;

// Module-level subscribe/read functions: an inline arrow is a new `subscribe` every render, and
// useSyncExternalStore unsubscribes and subscribes again each time it changes.
const subscribeThisHost = (fn: () => void): (() => void) => {
  hostListeners.add(fn);
  return () => {
    hostListeners.delete(fn);
  };
};
const readThisHost = (): string | null => thisHost;

export function useThisHost(): string | null {
  return useSyncExternalStore(subscribeThisHost, readThisHost, readThisHost);
}

export function setOpenScreen(fn: ((input: PluginOpenScreenInput) => void) | null): void {
  open = fn;
}

export function openFaro(screenId: "home" | "mission" | "inbox" | "contract", params?: Record<string, string>): void {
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

// ── Home on a project ─────────────────────────────────────────────────────────────────────────

/** What a "+" asked Home for: the project, and optionally a mode (Arena) and the text typed so far. */
export type HomeAsk = { id: string; mode: string | null; prompt: string | null };

let homeProject: HomeAsk | null = null;
const homeProjectListeners = new Set<() => void>();

/**
 * The sidebar's per-project "+": opens Home with that project chosen. The id rides along as
 * `params.project` (with a fresh `n`, so a second press on the same project still lands) and is
 * also held here: a Home that is already mounted may not get new params, so it is told directly.
 * The composer's Arena button also passes the mode and what was typed.
 */
export function openHomeOnProject(projectId: string, extra?: { mode?: string; prompt?: string }): void {
  homeProject = { id: projectId, mode: extra?.mode ?? null, prompt: extra?.prompt ?? null };
  for (const fn of homeProjectListeners) fn();
  openFaro("home", { project: projectId, n: String(Date.now()) });
}

/** What the last "+" asked for, once: Home calls it on mount and when told. */
export function takeHomeProject(): HomeAsk | null {
  const ask = homeProject;
  homeProject = null;
  return ask;
}

/** Calls `fn` each time a "+" asks Home for a project. Returns the cleanup. */
export function onHomeProject(fn: () => void): () => void {
  homeProjectListeners.add(fn);
  return () => {
    homeProjectListeners.delete(fn);
  };
}

// ── Touch ─────────────────────────────────────────────────────────────────────────────────────

type MediaQuery = { matches: boolean; addEventListener?(type: "change", fn: () => void): void; removeEventListener?(type: "change", fn: () => void): void };
/** One shared query list for every caller, made again only if `matchMedia` itself is replaced. */
let coarseCache: { mm: unknown; query: MediaQuery | null } | null = null;
const coarseQuery = (): MediaQuery | null => {
  const mm = (globalThis as { matchMedia?: (q: string) => MediaQuery }).matchMedia;
  if (coarseCache && coarseCache.mm === mm) return coarseCache.query;
  const query = typeof mm === "function" ? mm.call(globalThis, "(any-pointer: coarse)") : null;
  coarseCache = { mm, query };
  return query;
};
const subscribeCoarse = (fn: () => void): (() => void) => {
  const q = coarseQuery();
  q?.addEventListener?.("change", fn);
  return () => q?.removeEventListener?.("change", fn);
};
const readCoarse = (): boolean => coarseQuery()?.matches ?? true;
const readCoarseServer = (): boolean => true;

/**
 * True where hover can't be relied on: native, and any web device with a touch pointer (an iPad,
 * a touchscreen laptop). Hover-only controls stay visible there.
 */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, readCoarse, readCoarseServer);
}

// ── Read marks ────────────────────────────────────────────────────────────────────────────────

/**
 * The plugin SDK can't clear Paseo's unread state (only opening an agent does), so "Mark all read"
 * keeps its own marks: agent id → the activity time it was read at. New activity makes it unread
 * again. Kept per device in localStorage and on `globalThis`, so every host's copy agrees.
 */
type ReadStore = { marks: Map<string, string>; listeners: Set<() => void>; version: number };
const READ_KEY = "faro.read.v1";
const READ_LIMIT = 500;
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const storage = (): Storage | null => (globalThis as { localStorage?: Storage }).localStorage ?? null;

function readStore(): ReadStore {
  const g = globalThis as unknown as { __faroRead?: ReadStore };
  if (g.__faroRead) return g.__faroRead;
  const marks = new Map<string, string>();
  try {
    const raw = JSON.parse(storage()?.getItem(READ_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) for (const e of raw) if (Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") marks.set(e[0], e[1]);
  } catch {
    // Unreadable or blocked storage: start empty.
  }
  return (g.__faroRead = { marks, listeners: new Set(), version: 0 });
}

export function markAgentsRead(agents: ReadonlyArray<{ id: string; lastActivityAt: string }>): void {
  if (!agents.length) return;
  const s = readStore();
  for (const a of agents) {
    s.marks.delete(a.id);
    s.marks.set(a.id, a.lastActivityAt);
  }
  // Oldest marks go first; they belong to agents long since read or archived.
  while (s.marks.size > READ_LIMIT) s.marks.delete(s.marks.keys().next().value!);
  try {
    storage()?.setItem(READ_KEY, JSON.stringify([...s.marks]));
  } catch {
    // Kept in memory for this session.
  }
  s.version++;
  for (const fn of s.listeners) fn();
}

/** Marked read since its last activity. */
export function isMarkedRead(agent: { id: string; lastActivityAt: string }): boolean {
  const at = readStore().marks.get(agent.id);
  return !!at && at >= agent.lastActivityAt;
}

/** Re-renders when marks change; read `isMarkedRead` during render after calling it. */
const subscribeReadMarks = (fn: () => void): (() => void) => {
  const s = readStore();
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
  };
};
const readMarksVersion = (): number => readStore().version;

export function useReadMarks(): number {
  return useSyncExternalStore(subscribeReadMarks, readMarksVersion, readMarksVersion);
}

let openSettingsFn: (() => void) | null = null;

/** Faro's settings screen opener, set by the client entry. */
export function setOpenSettings(fn: (() => void) | null): void {
  openSettingsFn = fn;
}

export function openFaroSettings(): void {
  openSettingsFn?.();
}
