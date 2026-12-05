/**
 * The client's shared state: the plugin context, one ticker for relative times, agent status, the
 * fleet snapshot (cached per host and on disk, so the model picker opens with data at once), and the
 * choices a new thread remembers.
 */
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { readFleet } from "../shared/contracts";
import { readRecap, type Recap } from "../shared/recap";
import { readWaiting, type Waiting } from "../shared/waiting";
import type { C } from "./kit";

// ── The plugin context ────────────────────────────────────────────────────────────────────────

let client: PluginClientContext | null = null;
export const setClient = (next: PluginClientContext | null) => void (client = next);
export const getClient = () => client;

export function openScreen(screenId: string, params: Record<string, string> = {}): void {
  client?.openScreen({ screenId, params: { ...params, n: String(Date.now()) } });
}

// ── One ticker for every "3m ago" ─────────────────────────────────────────────────────────────

type Listen = boolean | { capture?: boolean; passive?: boolean };
type VisDoc = { hidden?: boolean; hasFocus?: () => boolean; addEventListener(type: string, fn: () => void, options?: Listen): void; removeEventListener(type: string, fn: () => void, options?: Listen): void };
const visDoc = (globalThis as { document?: VisDoc }).document;
/** A hidden tab or a backgrounded window: timers skip their work until it shows again. */
const pageHidden = () => visDoc?.hidden === true;

// ── Presence ──────────────────────────────────────────────────────────────────────────────────

/** Visible and focused: someone could be looking at this page (a hidden tab, or another window in front, is not). */
export const pageShown = () => !pageHidden() && (typeof visDoc?.hasFocus === "function" ? visDoc.hasFocus() : true);

/** What says a hand is on the window. A pointer move is also input, but at most once per `MOVE_EVERY`. */
const PRESENCE_INPUT = ["pointerdown", "keydown", "touchstart", "wheel"] as const;
const MOVE_EVERY = 5_000;
const LISTEN: Listen = { capture: true, passive: true };

/**
 * Tells the daemon whether you are at this window, so pushes stay quiet and finishes are batched while
 * you are looking (the daemon forgets a window after 90 s without a beat). A beat every 30 s while the
 * page is visible, focused and used; one "away" as soon as it is hidden or loses focus, or when there has
 * been no input for `idleMs` (an open tab nobody touches is not someone looking; the beat notices it, so
 * "away" can come up to one beat late). The next input says "here" again at once, and so does coming
 * back to the window. Stopping says "away" once more if the last word was "here". Web only: the apps
 * get pushes from Paseo itself when they are in the background.
 */
export function startPresence(send: (focused: boolean) => void, beatMs = 30_000, idleMs = 120_000): () => void {
  const g = globalThis as { addEventListener?: (t: string, fn: () => void) => void; removeEventListener?: (t: string, fn: () => void) => void };
  const doc = visDoc;
  if (!doc || typeof g.addEventListener !== "function") return () => undefined;
  let lastInput = Date.now();
  let lastMove = Number.NEGATIVE_INFINITY;
  const here = () => pageShown() && Date.now() - lastInput < idleMs;
  let last: boolean | null = null;
  const report = () => {
    const now = here();
    // Repeat "here" as the beat; say "away" once.
    if (now || last !== false) send(now);
    last = now;
  };
  // Leaving the window is "away" at once; coming back to it counts as being there.
  const change = () => {
    if (pageShown()) lastInput = Date.now();
    report();
  };
  const input = () => {
    lastInput = Date.now();
    if (last === false) report();
  };
  const move = () => {
    const at = Date.now();
    if (at - lastMove < MOVE_EVERY) return;
    lastMove = at;
    input();
  };
  report();
  const id = setInterval(report, beatMs);
  doc.addEventListener("visibilitychange", change);
  g.addEventListener("focus", change);
  g.addEventListener("blur", change);
  for (const type of PRESENCE_INPUT) doc.addEventListener(type, input, LISTEN);
  doc.addEventListener("pointermove", move, LISTEN);
  return () => {
    clearInterval(id);
    doc.removeEventListener("visibilitychange", change);
    g.removeEventListener?.("focus", change);
    g.removeEventListener?.("blur", change);
    for (const type of PRESENCE_INPUT) doc.removeEventListener(type, input, LISTEN);
    doc.removeEventListener("pointermove", move, LISTEN);
    // The daemon would wait out its 90 s for a window that is gone.
    if (last === true) send(false);
    last = false;
  };
}

function subscribeShown(listener: () => void): () => void {
  const g = globalThis as { addEventListener?: (t: string, fn: () => void) => void; removeEventListener?: (t: string, fn: () => void) => void };
  visDoc?.addEventListener("visibilitychange", listener);
  g.addEventListener?.("focus", listener);
  g.addEventListener?.("blur", listener);
  return () => {
    visDoc?.removeEventListener("visibilitychange", listener);
    g.removeEventListener?.("focus", listener);
    g.removeEventListener?.("blur", listener);
  };
}

/** Whether the page is visible and focused right now, and re-renders when that changes. Always true where there is no page (the apps). */
export const usePageShown = (): boolean => useSyncExternalStore(subscribeShown, pageShown, () => true);

const tickListeners = new Set<() => void>();
let tickNow = Date.now();
let tickTimer: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  tickNow = Date.now();
  for (const l of tickListeners) l();
}
const tickOnShow = () => void (pageHidden() ? null : tick());

function subscribeTick(listener: () => void): () => void {
  tickListeners.add(listener);
  if (!tickTimer) {
    tickTimer = setInterval(() => void (pageHidden() ? null : tick()), 30_000);
    visDoc?.addEventListener("visibilitychange", tickOnShow);
  }
  return () => {
    tickListeners.delete(listener);
    if (!tickListeners.size && tickTimer) {
      clearInterval(tickTimer);
      visDoc?.removeEventListener("visibilitychange", tickOnShow);
      tickTimer = null;
    }
  };
}

/**
 * Runs `fn` now and every `ms` while the page shows; a page that comes back after a full period runs it
 * at once. `ms` null stops it (a finished swarm stops asking).
 */
export function useEvery(fn: () => void, ms: number | null, deps: readonly unknown[]): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms == null) return;
    let last = Date.now();
    const run = () => {
      last = Date.now();
      ref.current();
    };
    run();
    const id = setInterval(() => void (pageHidden() ? null : run()), ms);
    const onShow = () => void (!pageHidden() && Date.now() - last >= ms ? run() : null);
    visDoc?.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(id);
      visDoc?.removeEventListener("visibilitychange", onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

/** Now, updated every 30 s while something shows a relative time. */
export function useNow(): number {
  return useSyncExternalStore(subscribeTick, () => tickNow, () => tickNow);
}

// ── Agent status ──────────────────────────────────────────────────────────────────────────────

export type Status = "needs" | "failed" | "running" | "unread" | "idle";

export type AgentView = {
  status: Status;
  waiting: Waiting | null;
  recap: Recap | null;
};

/** Intl formatters are slow to build; Home formats dozens of dates a render, so each kind is built once. */
const formats = new Map<string, Intl.DateTimeFormat>();
export function fmtDate(lang: string, opts: Intl.DateTimeFormatOptions, d: Date | number): string {
  const key = lang + JSON.stringify(opts);
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat(lang, opts)));
  return f.format(d);
}

export function agentView(a: Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason" | "metadata">): AgentView {
  const waiting = readWaiting(a.metadata);
  const recap = readRecap(a.metadata);
  let status: Status;
  if (waiting || a.attentionReason === "permission") status = "needs";
  else if (a.status === "error" || a.attentionReason === "error") status = "failed";
  else if (a.status === "running" || a.status === "initializing") status = "running";
  else if (a.requiresAttention && recap?.question) status = "needs";
  else if (a.requiresAttention) status = "unread";
  else status = "idle";
  return { status, waiting, recap };
}

export function workspaceStatus(w: Pick<PluginWorkspaceSnapshot, "indicator">): Status {
  switch (w.indicator) {
    case "needs_input":
      return "needs";
    case "failed":
      return "failed";
    case "running":
      return "running";
    case "attention":
      return "unread";
    default:
      return "idle";
  }
}

export function statusColor(c: C, s: Status): string {
  return s === "needs" ? c.statusWarning : s === "failed" ? c.statusDanger : s === "running" ? c.accent : s === "unread" ? c.statusSuccess : c.border;
}

/** Top-level, visible agents: no helpers, no workers Faro started under a lead. */
export const isTopLevel = (a: Pick<PluginAgentSnapshot, "background" | "parentAgentId" | "status">) => !a.background && !a.parentAgentId && a.status !== "closed";

// ── The fleet snapshot ────────────────────────────────────────────────────────────────────────

export type Fleet = { providers: Array<{ provider: string; label: string; status: string; enabled: boolean; models: Array<{ id: string; label: string; isDefault?: boolean; selectable?: boolean; thinking: string[]; defaultThinking?: string | null }> }>; quotas: Array<{ sourceId: string; label: string; status: string; problem: string | null; plan: string | null; windows: Array<{ id: string; label: string; remainingPct: number | null; resetsAt: string | null; runsOutAt: string | null; durationSeconds?: number | null }> }>; fetchedAt: string };

const FLEET_KEY = "faro.fleet.v2";
const FLEET_FRESH_MS = 60_000;
/** A 60 s tick (Home's) lands a little short of 60 s after the last answer; that answer counts as old by then. */
const FLEET_TICK_SLACK_MS = 2_000;
const fleets = new Map<string, { data: Fleet; at: number }>();
const fleetListeners = new Set<() => void>();
const fleetPending = new Map<string, Promise<void>>();

function loadFleets(): void {
  if (fleets.size) return;
  try {
    const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(FLEET_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, { data: Fleet; at: number }>;
    for (const [host, entry] of Object.entries(saved)) if (entry?.data?.providers) fleets.set(host, { data: entry.data, at: 0 });
  } catch {
    // Unreadable: the first answer fills it.
  }
}

function saveFleets(): void {
  try {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(FLEET_KEY, JSON.stringify(Object.fromEntries(fleets)));
  } catch {
    // Storage full or blocked: memory only.
  }
}

/**
 * How old the numbers really are: the daemon may answer from its own cache, so the snapshot's own time
 * counts, not when the answer arrived. Never later than now (a daemon clock ahead of ours), now when it has none.
 */
function snapshotAt(data: Fleet): number {
  const at = Date.parse(data.fetchedAt);
  return Number.isFinite(at) ? Math.min(at, Date.now()) : Date.now();
}

/**
 * The host's providers and quotas, at once from the cache (memory, then disk), refreshed in the
 * background when older than a minute or when `force` is set.
 */
export function useFleet(hostId: string): { fleet: Fleet | null; refresh: (force?: boolean) => void } {
  loadFleets();
  const read = useRpc(readFleet);
  const readRef = useRef(read);
  readRef.current = read;
  const fleet = useSyncExternalStore(
    (l) => {
      fleetListeners.add(l);
      return () => fleetListeners.delete(l);
    },
    () => fleets.get(hostId)?.data ?? null,
    () => null,
  );
  const refresh = (force = false) => {
    const cur = fleets.get(hostId);
    if (!force && cur && Date.now() - cur.at < FLEET_FRESH_MS - FLEET_TICK_SLACK_MS) return;
    if (fleetPending.has(hostId)) return;
    const job = readRef
      .current({ force })
      .then((data) => {
        fleets.set(hostId, { data: data as Fleet, at: snapshotAt(data as Fleet) });
        saveFleets();
        for (const l of fleetListeners) l();
      })
      .catch(() => undefined)
      .finally(() => fleetPending.delete(hostId));
    fleetPending.set(hostId, job);
  };
  useEffect(() => {
    refresh(false);
    // Only the host matters; refresh reads the latest RPC through the ref.
  }, [hostId]);
  return { fleet, refresh };
}

// ── What a new thread remembers ───────────────────────────────────────────────────────────────

export type Mode = "single" | "orchestrator" | "swarm" | "arena" | "council" | "chat";
export type ModelChoice = { kind: "auto" } | { kind: "lane"; key: string; label: string; thinking: string | null };

export const AUTO: ModelChoice = { kind: "auto" };

export type Prefs = {
  mode: Mode;
  /** The model picked by hand, per host: a lane key means something only on the host that offered it. */
  models: Record<string, ModelChoice>;
  worktree: boolean;
  /** Last project per host. */
  project: Record<string, string>;
  /** Lane keys picked by hand, newest first. */
  recent: string[];
  /** The model a new main agent starts on, per host (Home). Auto unless picked. */
  mainModels: Record<string, ModelChoice>;
};

const PREFS_KEY = "faro.prefs.v2";
const DEFAULT_PREFS: Prefs = { mode: "single", models: {}, worktree: false, project: {}, recent: [], mainModels: {} };
let prefs: Prefs | null = null;
const prefListeners = new Set<() => void>();

function loadPrefs(): Prefs {
  if (prefs) return prefs;
  try {
    const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(PREFS_KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<Prefs>) : null;
    // The old single `model` is dropped: nobody can say which host it was picked on.
    prefs = saved
      ? { ...DEFAULT_PREFS, ...saved, models: saved.models && typeof saved.models === "object" ? saved.models : {}, mainModels: saved.mainModels && typeof saved.mainModels === "object" ? saved.mainModels : {} }
      : DEFAULT_PREFS;
  } catch {
    prefs = DEFAULT_PREFS;
  }
  return prefs;
}

export function setPrefs(patch: Partial<Prefs>): void {
  prefs = { ...loadPrefs(), ...patch };
  try {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Memory only.
  }
  for (const l of prefListeners) l();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      prefListeners.add(l);
      return () => prefListeners.delete(l);
    },
    loadPrefs,
    loadPrefs,
  );
}

/** The model remembered for this host: Auto when none, or none picked here. */
export const modelFor = (p: Pick<Prefs, "models">, hostId: string): ModelChoice => p.models?.[hostId] ?? AUTO;

export function setModelFor(hostId: string, model: ModelChoice): void {
  setPrefs({ models: { ...loadPrefs().models, [hostId]: model } });
}

/** The model a new main agent starts on, on this host. */
export const mainModelFor = (p: Pick<Prefs, "mainModels">, hostId: string): ModelChoice => p.mainModels?.[hostId] ?? AUTO;

export function setMainModelFor(hostId: string, model: ModelChoice): void {
  setPrefs({ mainModels: { ...loadPrefs().mainModels, [hostId]: model } });
}

export function rememberLane(key: string): void {
  const cur = loadPrefs().recent.filter((k) => k !== key);
  setPrefs({ recent: [key, ...cur].slice(0, 5) });
}

// ── Small hooks ───────────────────────────────────────────────────────────────────────────────

/** The value once it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}
