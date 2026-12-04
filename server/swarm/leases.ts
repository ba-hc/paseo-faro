/**
 * Leases for running swarm steps (1.23). A step that is `run` or `check` owns a lease with a
 * heartbeat, persisted in Faro's state beside the hive records. A daemon restart stops the
 * heartbeats; `recover()` re-queues the steps whose leases expired instead of leaving them `run`
 * for ever. The worktree is never deleted here: a re-queued step can be picked up again.
 */
export type StepLease = {
  id: string;
  hiveId: string;
  step: number;
  agentId: string | null;
  dir: string | null;
  branch: string | null;
  startedAt: string;
  heartbeatAt: string;
  ttlMs: number;
};

/** Where leases survive a restart. The default is memory only (tests). */
export type LeaseStore = {
  read(): Record<string, StepLease> | undefined;
  write(all: Record<string, StepLease>): void;
};

/** The key `Hives` uses in `faroState`, next to the "hive" key. */
export const HIVE_LEASE_KEY = "hive-leases";

/** Long enough for a slow check, short enough that a dead daemon does not wedge a step for long. */
export const LEASE_TTL_MS = 3 * 60_000;

export type LeaseInput = {
  hiveId: string;
  step: number;
  agentId?: string | null;
  dir?: string | null;
  branch?: string | null;
  ttlMs?: number;
};

const iso = (at: number): string => new Date(at).toISOString();

export class LeaseBook {
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly store: LeaseStore;

  constructor(opts: { now?: () => number; ttlMs?: number; store?: LeaseStore } = {}) {
    this.now = opts.now ?? Date.now;
    this.ttlMs = Number.isFinite(opts.ttlMs) && (opts.ttlMs ?? 0) > 0 ? opts.ttlMs! : LEASE_TTL_MS;
    const memory: Record<string, StepLease> = {};
    this.store = opts.store ?? {
      read: () => memory,
      write: (all) => {
        for (const key of Object.keys(memory)) delete memory[key];
        Object.assign(memory, all);
      },
    };
  }

  private all(): Record<string, StepLease> {
    const raw = this.store.read();
    return raw && typeof raw === "object" ? { ...raw } : {};
  }

  private save(all: Record<string, StepLease>): void {
    this.store.write(all);
  }

  list(): StepLease[] {
    return Object.values(this.all()).sort((a, b) => a.hiveId.localeCompare(b.hiveId) || a.step - b.step);
  }

  /** Starts (or replaces) the lease of one step and persists it at once. */
  start(input: LeaseInput): StepLease {
    const at = this.now();
    const lease: StepLease = {
      id: `${input.hiveId}:${input.step}`,
      hiveId: input.hiveId,
      step: input.step,
      agentId: input.agentId ?? null,
      dir: input.dir ?? null,
      branch: input.branch ?? null,
      startedAt: iso(at),
      heartbeatAt: iso(at),
      ttlMs: Number.isFinite(input.ttlMs) && (input.ttlMs ?? 0) > 0 ? input.ttlMs! : this.ttlMs,
    };
    const all = this.all();
    all[lease.id] = lease;
    this.save(all);
    return lease;
  }

  /** Updates the agent/worktree of a lease without moving its heartbeat. */
  update(id: string, patch: Partial<Pick<StepLease, "agentId" | "dir" | "branch" | "ttlMs">>): StepLease | null {
    const all = this.all();
    const lease = all[id];
    if (!lease) return null;
    const next: StepLease = {
      ...lease,
      ...(patch.agentId !== undefined ? { agentId: patch.agentId } : {}),
      ...(patch.dir !== undefined ? { dir: patch.dir } : {}),
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
      ...(patch.ttlMs !== undefined && Number.isFinite(patch.ttlMs) && patch.ttlMs > 0 ? { ttlMs: patch.ttlMs } : {}),
    };
    all[id] = next;
    this.save(all);
    return next;
  }

  /** Keeps a running step's lease fresh. Returns false when the lease was already reaped. */
  heartbeat(id: string): boolean {
    const all = this.all();
    const lease = all[id];
    if (!lease) return false;
    const next = { ...lease, heartbeatAt: iso(this.now()) };
    all[id] = next;
    this.save(all);
    return true;
  }

  /** Gives a step's lease back when its turn ended (success, failure or stop). */
  release(id: string): void {
    const all = this.all();
    if (!(id in all)) return;
    delete all[id];
    this.save(all);
  }

  /** Drops every lease of a hive that ended; the worktrees stay on disk. */
  releaseHive(hiveId: string): void {
    const all = this.all();
    let changed = false;
    for (const [id, lease] of Object.entries(all)) {
      if (lease.hiveId !== hiveId) continue;
      delete all[id];
      changed = true;
    }
    if (changed) this.save(all);
  }

  /** Leases whose heartbeat is older than their TTL at `at` (default: now). */
  expired(at = this.now()): StepLease[] {
    return this.list().filter((lease) => {
      const beat = Date.parse(lease.heartbeatAt);
      const ttl = Number.isFinite(lease.ttlMs) && lease.ttlMs > 0 ? lease.ttlMs : this.ttlMs;
      return !Number.isFinite(beat) || beat + ttl <= at;
    });
  }

  /**
   * The restart path: reaps every expired lease and returns them. The caller turns their steps back
   * into `wait` (queued again) instead of leaving a phantom `run` on the card.
   */
  recover(): StepLease[] {
    const gone = this.expired();
    if (!gone.length) return [];
    const all = this.all();
    for (const lease of gone) delete all[lease.id];
    this.save(all);
    return gone;
  }
}
