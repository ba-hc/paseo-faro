/**
 * A thread's lifecycle, worked out from the agent data and never set by hand: Needs you (a permission
 * or question waits), Working, Failed, Unread (finished since you last opened it) and Settled. Pure on
 * purpose, so the sidebar, Home and the tests read one rule. Three small pieces live here: the phase of
 * an agent and of a thread, the "last seen" store behind Unread, and the hold that gives Archive an Undo.
 */
import type { WorkspaceIndicator } from "@getpaseo/plugin";
import type { WaitingKind } from "../shared/waiting";
import type { AgentView } from "./data";

export type Phase = "needs" | "working" | "failed" | "unread" | "settled";

/** How pressing each phase is: the row of a thread with several agents shows the highest. */
const RANK: Record<Phase, number> = { needs: 4, failed: 3, working: 2, unread: 1, settled: 0 };
export const phaseRank = (p: Phase): number => RANK[p];

/** An agent's last activity in ms, 0 when the daemon sent none. */
export const activityOf = (a: { lastActivityAt?: string | null; updatedAt?: string | null }): number => Date.parse(a.lastActivityAt || a.updatedAt || "") || 0;

export type AgentFacts = {
  /** `agentView(a)`: the status plus the mirrored wait and the recap. */
  view: Pick<AgentView, "status" | "waiting" | "recap">;
  /** Its last activity, ms. */
  at: number;
  /** The activity time you had open or read it at (its own clock, so no skew), null when never on this device. */
  seenAt: number | null;
  /** False for a helper under a lead: its finishing is not news. */
  topLevel: boolean;
};

/**
 * One agent's phase. A wait, an error and a running turn are the daemon's word and always show. A
 * finished turn is Unread only while the daemon still flags it and nothing you opened since has caught
 * up with it: opening it here settles it at once, opening it elsewhere settles it through the flag.
 */
export function phaseOf(f: AgentFacts): Phase {
  const s = f.view.status;
  if (s === "needs") return "needs";
  if (s === "failed") return "failed";
  if (s === "running") return "working";
  if (s === "unread" && f.topLevel && !(f.seenAt !== null && f.seenAt >= f.at)) return "unread";
  return "settled";
}

/** Most pressing first, then the most recently active: the agent a thread's row speaks for. */
export function comparePhase(a: AgentFacts, b: AgentFacts): number {
  return RANK[phaseOf(b)] - RANK[phaseOf(a)] || b.at - a.at;
}

export type Ask = { kind: WaitingKind; text: string | null };

/**
 * What waits on you, as the second line of a row: the command, the request's title or the question,
 * on one line. `text` is null when the daemon flagged a permission the mirror has nothing more about.
 */
export function askOf(view: Pick<AgentView, "waiting" | "recap">): Ask {
  const one = (s: string | null | undefined) => (s ? s.replace(/\s+/g, " ").trim() || null : null);
  const w = view.waiting;
  if (w) return { kind: w.kind, text: one(w.command) ?? one(w.title) ?? one(view.recap?.question) };
  const q = one(view.recap?.question);
  return q ? { kind: "question", text: q } : { kind: "permission", text: null };
}

export type Thread = {
  phase: Phase;
  /** Set only while the phase is "needs". */
  ask: Ask | null;
};

/**
 * A thread (a workspace) from its agents and the workspace's own indicator, which Paseo rolls up over
 * every agent in it. A live state in either wins; "attention" alone counts as Unread only when no agent
 * is known to say whether you already read it.
 */
export function threadOf(indicator: WorkspaceIndicator | null | undefined, agents: readonly AgentFacts[]): Thread {
  let best: AgentFacts | null = null;
  for (const a of agents) if (!best || comparePhase(a, best) < 0) best = a;
  const own: Phase = best ? phaseOf(best) : "settled";
  const said: Phase | null =
    indicator === "needs_input" ? "needs" : indicator === "failed" ? "failed" : indicator === "running" ? "working" : indicator === "attention" && !agents.length ? "unread" : null;
  const phase = said && RANK[said] > RANK[own] ? said : own;
  if (phase !== "needs") return { phase, ask: null };
  // The wait text comes from the agent that is waiting; an indicator alone has none.
  return { phase, ask: best && own === "needs" ? askOf(best.view) : { kind: "permission", text: null } };
}

// ── Last seen ─────────────────────────────────────────────────────────────────────────────────

export const SEEN_PREFIX = "faro.seen.";
/** Entries kept per device; past it the oldest go (one pass per page load). */
export const SEEN_MAX = 500;

/** The part of the Storage API the store needs, so a test can hand it a fake. */
export type SeenStorage = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/**
 * Per agent, the last activity you had seen when you opened it. Kept in localStorage on the web with an
 * in-memory fallback (private mode, native, a full disk). `version` changes on every write so a view can
 * subscribe once and re-read whatever it needs.
 */
export function createSeenStore(storage: SeenStorage | null) {
  const mem = new Map<string, number>();
  const listeners = new Set<() => void>();
  let version = 0;
  let pruned = false;

  function prune(): void {
    pruned = true;
    if (!storage) return;
    try {
      const rows: Array<[string, number]> = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k?.startsWith(SEEN_PREFIX)) rows.push([k, Number(storage.getItem(k)) || 0]);
      }
      if (rows.length <= SEEN_MAX) return;
      rows.sort((a, b) => a[1] - b[1]);
      for (const [k] of rows.slice(0, rows.length - Math.floor(SEEN_MAX * 0.8))) storage.removeItem(k);
    } catch {
      // Storage unreadable: nothing to trim.
    }
  }

  function get(key: string): number | null {
    const known = mem.get(key);
    if (known !== undefined) return known;
    try {
      const raw = storage?.getItem(SEEN_PREFIX + key);
      const n = raw == null ? Number.NaN : Number(raw);
      if (Number.isFinite(n)) {
        mem.set(key, n);
        return n;
      }
    } catch {
      // Memory only.
    }
    return null;
  }

  /** Records that the activity at `at` was seen. Never moves backwards. Returns whether anything changed. */
  function mark(key: string, at: number): boolean {
    if (!Number.isFinite(at) || at < 0) return false;
    const cur = get(key);
    if (cur !== null && cur >= at) return false;
    mem.set(key, at);
    try {
      storage?.setItem(SEEN_PREFIX + key, String(at));
      if (!pruned) prune();
    } catch {
      // Memory only.
    }
    version++;
    for (const l of [...listeners]) l();
    return true;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }

  return { get, mark, subscribe, version: (): number => version };
}

const deviceStorage = (): SeenStorage | null => {
  try {
    return (globalThis as { localStorage?: SeenStorage }).localStorage ?? null;
  } catch {
    return null;
  }
};

/** The store this device uses. */
export const seen = createSeenStore(deviceStorage());

// ── Archive with an Undo ──────────────────────────────────────────────────────────────────────

export type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void };
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export const UNDO_MS = 5_000;

/**
 * Runs `run` after `ms` unless cancelled first. `flush` runs it now (the row went away before the time
 * was up: what you saw as archived must still happen). Each of them is a no-op once nothing is pending,
 * so a double press or a late unmount can never run it twice.
 */
export function holdThenRun(run: () => void, ms: number = UNDO_MS, timers: Timers = realTimers) {
  let handle: unknown = null;
  let pending = false;
  const settle = (fire: boolean): boolean => {
    if (!pending) return false;
    pending = false;
    timers.clear(handle);
    handle = null;
    if (fire) run();
    return true;
  };
  return {
    start(): boolean {
      if (pending) return false;
      pending = true;
      handle = timers.set(() => void settle(true), ms);
      return true;
    },
    cancel: (): boolean => settle(false),
    flush: (): boolean => settle(true),
    isPending: (): boolean => pending,
  };
}
