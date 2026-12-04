/**
 * RAM guard (1.26): keeps the daemon-side plugin under a 200 MB resident ceiling.
 *
 * Subsystems register eviction callbacks that only drop caches (git summaries, interrogate and
 * blast-radius reports, Shiki colours and grammars, pending track saves, standby worktrees). A
 * check samples `process.memoryUsage()`: above `softMB` (160) the soft evictors run, above `hardMB`
 * (200) the hard ones run too, followed by `global.gc()` when Node was started with --expose-gc.
 * One round per pressure level per cooldown, unless forced. The timer is unref'd: the guard never
 * keeps a process alive, and `dispose()` releases the timer and every evictor.
 */

export type RamPressure = "ok" | "soft" | "hard";
export type EvictorLevel = "soft" | "hard";

export type RamStatus = {
  rssMB: number;
  heapUsedMB: number;
  externalMB: number;
  budgetMB: number;
  pressure: RamPressure;
  /** Evictor calls since the guard was made. */
  evictions: number;
  /** When the last eviction round ran (ms since the epoch), or null. */
  lastEvictedAt: number | null;
};

export type MemorySample = { rss: number; heapUsed: number; external: number };

export type RamGuardOptions = {
  softMB?: number;
  hardMB?: number;
  /** Where the numbers come from; `process.memoryUsage()` by default (tests pass a synthetic reader). */
  read?: () => MemorySample;
  /** Called after a hard round; `globalThis.gc` when exposed. */
  gc?: (() => void) | null;
  now?: () => number;
  /** A level's round runs at most once per cooldown unless forced (default 60 s). */
  cooldownMs?: number;
};

type Evictor = { name: string; level: EvictorLevel; fn: () => unknown };

const MB = 1024 * 1024;
const toMB = (bytes: number): number => Math.round((bytes / MB) * 10) / 10;

export const RAM_SOFT_MB = 160;
export const RAM_HARD_MB = 200;

function defaultRead(): MemorySample {
  const m = process.memoryUsage();
  return { rss: m.rss, heapUsed: m.heapUsed, external: m.external };
}

export class RamGuard {
  readonly softMB: number;
  readonly hardMB: number;
  private readonly read: () => MemorySample;
  private readonly gc: (() => void) | null;
  private readonly now: () => number;
  private readonly cooldownMs: number;
  private readonly evictors = new Map<string, Evictor>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private evictions = 0;
  private lastEvictedAt: number | null = null;
  private lastRound: Record<EvictorLevel, number> = { soft: -Infinity, hard: -Infinity };
  private last: RamStatus | null = null;
  private disposed = false;

  constructor(opts: RamGuardOptions = {}) {
    this.softMB = Math.max(1, opts.softMB ?? RAM_SOFT_MB);
    this.hardMB = Math.max(this.softMB, opts.hardMB ?? RAM_HARD_MB);
    this.read = opts.read ?? defaultRead;
    const exposed = (globalThis as { gc?: () => void }).gc;
    this.gc = opts.gc === undefined ? (typeof exposed === "function" ? exposed : null) : opts.gc;
    this.now = opts.now ?? Date.now;
    this.cooldownMs = Math.max(0, opts.cooldownMs ?? 60_000);
  }

  /** Adds (or replaces) a named evictor; returns its remover. Hard evictors run only above `hardMB`. */
  registerEvictor(name: string, fn: () => unknown, level: EvictorLevel = "soft"): () => void {
    if (this.disposed) return () => undefined;
    const entry: Evictor = { name, level, fn };
    this.evictors.set(name, entry);
    return () => {
      if (this.evictors.get(name) === entry) this.evictors.delete(name);
    };
  }

  /** The names registered, soft first. */
  evictorNames(): string[] {
    const all = [...this.evictors.values()];
    return [...all.filter((e) => e.level === "soft"), ...all.filter((e) => e.level === "hard")].map((e) => e.name);
  }

  private pressureOf(rssMB: number): RamPressure {
    if (rssMB > this.hardMB) return "hard";
    if (rssMB > this.softMB) return "soft";
    return "ok";
  }

  private runLevel(level: EvictorLevel): void {
    for (const e of [...this.evictors.values()]) {
      if (e.level !== level) continue;
      this.evictions++;
      try {
        const out = e.fn();
        if (out && typeof (out as Promise<unknown>).then === "function") {
          (out as Promise<unknown>).then(undefined, (error) => console.error(`Faro: ram guard ${e.name}:`, error));
        }
      } catch (error) {
        console.error(`Faro: ram guard ${e.name}:`, error);
      }
    }
  }

  /**
   * Samples memory and evicts by pressure. `force` ignores the cooldown (a round still needs
   * pressure: nothing is evicted while RSS is under `softMB`).
   */
  check(force = false): RamStatus {
    let sample: MemorySample;
    try {
      sample = this.read();
    } catch {
      sample = { rss: 0, heapUsed: 0, external: 0 };
    }
    const rssMB = toMB(sample.rss);
    const pressure = this.disposed ? "ok" : this.pressureOf(rssMB);
    const t = this.now();
    if (pressure !== "ok") {
      let ran = false;
      if (force || t - this.lastRound.soft >= this.cooldownMs) {
        this.lastRound.soft = t;
        this.runLevel("soft");
        ran = true;
      }
      if (pressure === "hard" && (force || t - this.lastRound.hard >= this.cooldownMs)) {
        this.lastRound.hard = t;
        this.runLevel("hard");
        try {
          this.gc?.();
        } catch {
          // A gc hook that throws changes nothing.
        }
        ran = true;
      }
      if (ran) this.lastEvictedAt = t;
    }
    this.last = {
      rssMB,
      heapUsedMB: toMB(sample.heapUsed),
      externalMB: toMB(sample.external),
      budgetMB: this.hardMB,
      pressure,
      evictions: this.evictions,
      lastEvictedAt: this.lastEvictedAt,
    };
    return this.last;
  }

  /** The last check's status, or a fresh one when none ran yet. Evicts nothing on its own. */
  status(): RamStatus {
    if (this.last) return this.last;
    const sample = this.read();
    return {
      rssMB: toMB(sample.rss),
      heapUsedMB: toMB(sample.heapUsed),
      externalMB: toMB(sample.external),
      budgetMB: this.hardMB,
      pressure: this.pressureOf(toMB(sample.rss)),
      evictions: this.evictions,
      lastEvictedAt: this.lastEvictedAt,
    };
  }

  /** Checks every `intervalMs` (default 30 s) on an unref'd timer. Idempotent. */
  start(intervalMs = 30_000): this {
    if (this.disposed || this.timer) return this;
    const timer = setInterval(() => this.check(), Math.max(1_000, intervalMs));
    (timer as { unref?: () => void }).unref?.();
    this.timer = timer;
    return this;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  /** Stops the timer and forgets every evictor; later checks only sample. */
  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.evictors.clear();
  }
}

// ── The process-wide guard ─────────────────────────────────────────────────────────────────────

let shared: RamGuard | null = null;

/** The plugin's guard: made on first use, replaced after `disposeRamGuard()`. */
export function ramGuard(): RamGuard {
  if (!shared) shared = new RamGuard();
  return shared;
}

/** Registers an evictor on the plugin's guard. */
export function registerEvictor(name: string, fn: () => unknown, level: EvictorLevel = "soft"): () => void {
  return ramGuard().registerEvictor(name, fn, level);
}

/** Samples and evicts on the plugin's guard. */
export function checkRam(force = false): RamStatus {
  return ramGuard().check(force);
}

/** Disposes the plugin's guard (plugin unload). */
export function disposeRamGuard(): void {
  shared?.dispose();
  shared = null;
}
