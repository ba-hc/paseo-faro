/**
 * Per-subscription lanes for swarms (1.23). A plan may have eight steps, but one Claude or Codex
 * subscription can only carry so many agents at once: every worker takes a permit for its lane
 * before it starts and gives it back when its turn ends. Waiters are served first-come, first-served
 * across swarms, so one big hive cannot starve another one.
 *
 * The broker is deliberately in-memory: permits live only while the daemon does. Persisted work is
 * the swarm's worktree and its step leases (`server/swarm/leases.ts`), not a semaphore.
 */
import { subscriptionOf } from "../../shared/router";

/** Default agents per subscription. A vendor may be a pool across several CLIs. */
export const swarmSubCaps: Readonly<Record<string, number>> = Object.freeze({
  claude: 3,
  anthropic: 3,
  codex: 3,
  openai: 3,
  deepseek: 4,
  opencode: 4,
  google: 3,
  gemini: 3,
  default: 3,
});

/** The little of a router lane the broker needs. Extra fields are ignored. */
export type SwarmLane = {
  key?: string;
  provider?: string;
  vendor?: string;
  /** An explicit account/pool ("codex-lb"); wins over provider and vendor. */
  subscription?: string;
};

/** What a caller holds until it calls `release`. */
export type LanePermit = {
  id: number;
  lane: string;
  owner: string;
  acquiredAt: number;
  released: boolean;
  /** Gives the permit back; safe to call twice. */
  release(): boolean;
};

export type LaneWaiter = { owner: string; ticket: number; since: number };

export type LaneSnapshot = {
  lane: string;
  cap: number;
  running: number;
  waiting: number;
  holders: Array<{ id: number; owner: string; since: number }>;
  queue: LaneWaiter[];
};

export type LaneBrokerSnapshot = {
  lanes: LaneSnapshot[];
  running: number;
  waiting: number;
};

/** The account a lane draws on: its explicit subscription, else the provider's plan, else vendor. */
export function laneAccount(lane: SwarmLane): string {
  if (lane.subscription) return lane.subscription.trim().toLowerCase() || "default";
  const provider = (lane.provider ?? lane.key ?? "").trim();
  if (provider) {
    const account = subscriptionOf(provider).trim().toLowerCase();
    if (account) return account;
  }
  return (lane.vendor ?? "default").trim().toLowerCase() || "default";
}

/** A stable map key for a lane object or a lane string ("claude/opus" is the claude plan). */
export function laneKey(lane: SwarmLane | string): string {
  if (typeof lane !== "string") return laneAccount(lane);
  const raw = lane.trim();
  return subscriptionOf(raw).trim().toLowerCase() || raw.toLowerCase() || "default";
}

/** A clear abort error (`name === "AbortError"`), whether or not the runtime has DOMException. */
export function laneAbortError(): Error {
  const error = new Error("Waiting for a subscription slot was cancelled.");
  error.name = "AbortError";
  return error;
}

type Waiter = {
  lane: string;
  owner: string;
  ticket: number;
  since: number;
  signal: AbortSignal | null;
  settled: boolean;
  resolve: (permit: LanePermit) => void;
  reject: (error: Error) => void;
  onAbort: (() => void) | null;
};

type LaneState = {
  cap: number;
  holders: LanePermit[];
  waiters: Waiter[];
};

export type LaneBrokerOptions = { caps?: Record<string, number>; now?: () => number };

export class LaneBroker {
  private readonly caps: Readonly<Record<string, number>>;
  /** Keys the caller set, checked before the defaults so `{ anthropic: 5 }` beats the claude default. */
  private readonly overrides: Readonly<Record<string, number>>;
  private readonly lanes = new Map<string, LaneState>();
  private readonly now: () => number;
  private permits = 0;
  private tickets = 0;

  /** `caps` overrides `swarmSubCaps` by account or vendor; `{ caps, now }` is accepted too. */
  constructor(capsOrOptions: Record<string, number> | LaneBrokerOptions = {}, now: () => number = Date.now) {
    const options: LaneBrokerOptions =
      "caps" in capsOrOptions || "now" in capsOrOptions
        ? (capsOrOptions as LaneBrokerOptions)
        : { caps: capsOrOptions as Record<string, number>, now };
    const overrides: Record<string, number> = {};
    for (const [key, value] of Object.entries(options.caps ?? {})) {
      if (Number.isFinite(value)) overrides[key.toLowerCase()] = Math.max(1, Math.floor(value));
    }
    this.overrides = overrides;
    this.caps = { ...swarmSubCaps, ...overrides };
    this.now = options.now ?? now;
  }

  /** The cap for a lane, before it has any holders. */
  capFor(lane: SwarmLane | string): number {
    const key = laneKey(lane);
    const vendor = typeof lane === "string" ? "" : (lane.vendor ?? "").toLowerCase();
    const cap =
      this.overrides[key] ??
      (vendor ? this.overrides[vendor] : undefined) ??
      this.caps[key] ??
      (vendor ? this.caps[vendor] : undefined) ??
      this.caps.default ??
      swarmSubCaps.default!;
    return Math.max(1, Math.floor(cap));
  }

  private state(lane: SwarmLane | string): LaneState {
    const key = laneKey(lane);
    let state = this.lanes.get(key);
    if (!state) {
      state = { cap: this.capFor(lane), holders: [], waiters: [] };
      this.lanes.set(key, state);
    }
    return state;
  }

  /**
   * A permit for `lane`, waiting in FIFO order when the subscription is full. `signal` cancels a
   * wait (`AbortError`); a permit already granted is not revoked by a later abort.
   */
  acquire(lane: SwarmLane | string, signal?: AbortSignal | null, owner = "swarm"): Promise<LanePermit> {
    const key = laneKey(lane);
    const state = this.state(lane);
    if (signal?.aborted) return Promise.reject(laneAbortError());
    return new Promise<LanePermit>((resolve, reject) => {
      const waiter: Waiter = {
        lane: key,
        owner,
        ticket: ++this.tickets,
        since: this.now(),
        signal: signal ?? null,
        settled: false,
        resolve,
        reject,
        onAbort: null,
      };
      if (signal) {
        waiter.onAbort = () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const at = state.waiters.indexOf(waiter);
          if (at >= 0) state.waiters.splice(at, 1);
          reject(laneAbortError());
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      state.waiters.push(waiter);
      this.pump(state);
    });
  }

  /**
   * A permit without waiting, or null when the subscription is full or someone is already queued
   * (a new caller never jumps the FIFO queue). Used when a step changes vendor: its existing agent
   * is idle by then, and a step that cannot get a slot stays on its first lane.
   */
  tryAcquire(lane: SwarmLane | string, owner = "swarm"): LanePermit | null {
    const state = this.state(lane);
    if (state.waiters.length || state.holders.length >= state.cap) return null;
    const permit: LanePermit = {
      id: ++this.permits,
      lane: laneKey(lane),
      owner,
      acquiredAt: this.now(),
      released: false,
      release: () => this.release(permit),
    };
    state.holders.push(permit);
    return permit;
  }

  /** Gives one permit back. Also accepts the lane (object or account string) for a simple `release(lane)`. */
  release(permitOrLane: LanePermit | SwarmLane | string, owner?: string): boolean {
    const permit =
      typeof permitOrLane === "object" && permitOrLane !== null && "lane" in permitOrLane && "id" in permitOrLane && "released" in permitOrLane
        ? (permitOrLane as LanePermit)
        : null;
    let state: LaneState | undefined;
    let index = -1;
    if (permit) {
      if (permit.released) return false;
      state = this.lanes.get(permit.lane);
      if (!state) return false;
      index = state.holders.findIndex((p) => p.id === permit.id);
    } else {
      const lane = permitOrLane as SwarmLane | string;
      state = this.state(lane);
      const holders = state.holders;
      index = owner === undefined ? (holders.length ? 0 : -1) : holders.findIndex((p) => p.owner === owner);
    }
    if (!state || index < 0) return false;
    const [released] = state.holders.splice(index, 1);
    if (!released) return false;
    released.released = true;
    this.pump(state);
    return true;
  }

  /**
   * The plugin is unloading: every queued wait is rejected with an abort error, so no swarm in the
   * old instance keeps waiting on a slot that will never be granted. Permits already held stay.
   */
  dispose(): void {
    for (const state of this.lanes.values()) {
      const waiters = state.waiters.splice(0);
      for (const waiter of waiters) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
        waiter.reject(laneAbortError());
      }
    }
  }

  /** Grants queued permits while there is room, oldest first. */
  private pump(state: LaneState): void {
    while (state.holders.length < state.cap && state.waiters.length) {
      const waiter = state.waiters.shift()!;
      if (waiter.settled) continue;
      waiter.settled = true;
      if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
      const permit: LanePermit = {
        id: ++this.permits,
        lane: waiter.lane,
        owner: waiter.owner,
        acquiredAt: this.now(),
        released: false,
        release: () => this.release(permit),
      };
      state.holders.push(permit);
      waiter.resolve(permit);
    }
  }

  /** Running holders and queued hives per lane, for a card or a diagnostics panel. */
  snapshot(): LaneBrokerSnapshot {
    const lanes: LaneSnapshot[] = [...this.lanes.entries()]
      .map(([lane, state]) => ({
        lane,
        cap: state.cap,
        running: state.holders.length,
        waiting: state.waiters.length,
        holders: state.holders.map((p) => ({ id: p.id, owner: p.owner, since: p.acquiredAt })),
        queue: state.waiters.map((w) => ({ owner: w.owner, ticket: w.ticket, since: w.since })),
      }))
      .sort((a, b) => a.lane.localeCompare(b.lane));
    return {
      lanes,
      running: lanes.reduce((n, l) => n + l.running, 0),
      waiting: lanes.reduce((n, l) => n + l.waiting, 0),
    };
  }

  /** One lane's snapshot, or null when nothing has used it. */
  laneSnapshot(lane: SwarmLane | string): LaneSnapshot | null {
    const key = laneKey(lane);
    return this.snapshot().lanes.find((l) => l.lane === key) ?? null;
  }

  /** Cancels every waiter (a daemon stopping) without touching running permits. */
  cancelWaiters(): void {
    for (const state of this.lanes.values()) {
      for (const waiter of state.waiters.splice(0)) {
        if (waiter.settled) continue;
        waiter.settled = true;
        if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
        waiter.reject(laneAbortError());
      }
    }
  }
}
