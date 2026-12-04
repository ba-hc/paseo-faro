/**
 * RAM telemetry and idle cleaner (1.27; the 1.26 "guard" with its limits taken out).
 *
 * Nothing here limits Faro. There is no ceiling that disables a feature, no cap on subagents or
 * worktrees, and the standby worktree pool is never disposed from here (only the plugin's unload
 * does that). 20+ parallel subagents in linked worktrees are made cheap by sharing, not by refusing:
 * affected, cochange and twice keep ONE immutable index per `${commonDir}@${head}`.
 *
 * What it does:
 * - Telemetry: `check()` / `status()` sample `process.memoryUsage()` and label the reading against
 *   two advisory marks (`softMB` 160, `hardMB` 200). The marks are labels, not limits.
 * - Idle cleaning: cleaners registered at level `"idle"` drop only what has gone stale (finished git
 *   summaries past their TTL, a highlighter nobody used for minutes, pending saves written out).
 *   `pruneIdle()` runs them on the unref'd timer, whatever the reading.
 * - Pressure: `soft` and `hard` cleaners (and the idle ones) run sooner when a reading is past a
 *   mark, at most once per cooldown unless forced, then `global.gc()` past the hard mark when Node
 *   exposes it. Callers register only cleaners that refill on demand; nothing live is shut down.
 *
 * The timer is unref'd: it never keeps a process alive, and `dispose()` releases it and every cleaner.
 */

export type RamPressure = "ok" | "soft" | "hard";
export type EvictorLevel = "idle" | "soft" | "hard";

export type RamStatus = {
  rssMB: number;
  heapUsedMB: number;
  externalMB: number;
  /** The advisory hard mark: a label for the reading, never a limit. */
  budgetMB: number;
  pressure: RamPressure;
  /** Cleaner calls since the guard was made (pressure rounds and idle prunes). */
  evictions: number;
  /** When the last pressure round ran (ms since the epoch), or null. */
  lastEvictedAt: number | null;
  /** Idle prunes run so far, and when the last one ran. */
  idlePrunes: number;
  lastPrunedAt: number | null;
  /** Always 0: Faro imposes no artificial RAM limit, throttle or subagent cap. */
  limits: 0;
};

export type MemorySample = { rss: number; heapUsed: number; external: number };

export type RamGuardOptions = {
  softMB?: number;
  hardMB?: number;
  /** Where the numbers come from; `process.memoryUsage()` by default (tests pass a synthetic reader). */
  read?: () => MemorySample;
  /** Called after a round past the hard mark; `globalThis.gc` when exposed. */
  gc?: (() => void) | null;
  now?: () => number;
  /** A level's pressure round runs at most once per cooldown unless forced (default 60 s). */
  cooldownMs?: number;
};

type Evictor = { name: string; level: EvictorLevel; fn: () => unknown };

const MB = 1024 * 1024;
const toMB = (bytes: number): number => Math.round((bytes / MB) * 10) / 10;

/** Advisory telemetry marks (MB of RSS). Labels for a reading, not limits. */
export const RAM_SOFT_MB = 160;
export const RAM_HARD_MB = 200;

function defaultRead(): MemorySample {
  const m = process.memoryUsage();
  return { rss: m.rss, heapUsed: m.heapUsed, external: m.external };
}

const ORDER: readonly EvictorLevel[] = ["idle", "soft", "hard"];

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
  private idlePrunes = 0;
  private lastPrunedAt: number | null = null;
  private lastRound: Record<"soft" | "hard", number> = { soft: -Infinity, hard: -Infinity };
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

  /**
   * Adds (or replaces) a named cleaner; returns its remover. `idle` cleaners run on every idle prune
   * (and in pressure rounds); `soft` ones only past the soft mark; `hard` ones only past the hard mark.
   */
  registerEvictor(name: string, fn: () => unknown, level: EvictorLevel = "soft"): () => void {
    if (this.disposed) return () => undefined;
    const entry: Evictor = { name, level, fn };
    this.evictors.set(name, entry);
    return () => {
      if (this.evictors.get(name) === entry) this.evictors.delete(name);
    };
  }

  /** The names registered, idle first, then soft, then hard. */
  evictorNames(): string[] {
    const all = [...this.evictors.values()];
    return ORDER.flatMap((level) => all.filter((e) => e.level === level).map((e) => e.name));
  }

  private pressureOf(rssMB: number): RamPressure {
    if (rssMB > this.hardMB) return "hard";
    if (rssMB > this.softMB) return "soft";
    return "ok";
  }

  private runLevel(level: EvictorLevel): number {
    let n = 0;
    for (const e of [...this.evictors.values()]) {
      if (e.level !== level) continue;
      this.evictions++;
      n++;
      try {
        const out = e.fn();
        if (out && typeof (out as Promise<unknown>).then === "function") {
          (out as Promise<unknown>).then(undefined, (error) => console.error(`Faro: ram cleaner ${e.name}:`, error));
        }
      } catch (error) {
        console.error(`Faro: ram cleaner ${e.name}:`, error);
      }
    }
    return n;
  }

  private sample(): MemorySample {
    try {
      return this.read();
    } catch {
      return { rss: 0, heapUsed: 0, external: 0 };
    }
  }

  private statusOf(sample: MemorySample, pressure: RamPressure): RamStatus {
    return {
      rssMB: toMB(sample.rss),
      heapUsedMB: toMB(sample.heapUsed),
      externalMB: toMB(sample.external),
      budgetMB: this.hardMB,
      pressure,
      evictions: this.evictions,
      lastEvictedAt: this.lastEvictedAt,
      idlePrunes: this.idlePrunes,
      lastPrunedAt: this.lastPrunedAt,
      limits: 0,
    };
  }

  /**
   * Samples memory; past a mark, runs the cleaners (idle and soft past the soft mark, hard too past
   * the hard mark, then gc). `force` ignores the cooldown; under the soft mark nothing is cleaned here.
   * Never limits, throttles or disables anything.
   */
  check(force = false): RamStatus {
    const sample = this.sample();
    const rssMB = toMB(sample.rss);
    const pressure = this.disposed ? "ok" : this.pressureOf(rssMB);
    const t = this.now();
    if (pressure !== "ok") {
      let ran = false;
      if (force || t - this.lastRound.soft >= this.cooldownMs) {
        this.lastRound.soft = t;
        this.runLevel("idle");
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
    this.last = this.statusOf(sample, pressure);
    return this.last;
  }

  /**
   * Runs the idle cleaners (each drops only its stale entries) and samples, whatever the reading.
   * Returns how many cleaners ran. What the timer does every interval.
   */
  pruneIdle(): number {
    if (this.disposed) return 0;
    const n = this.runLevel("idle");
    this.idlePrunes++;
    this.lastPrunedAt = this.now();
    const sample = this.sample();
    this.last = this.statusOf(sample, this.pressureOf(toMB(sample.rss)));
    return n;
  }

  /** The last reading, or a fresh one when none was taken yet. Cleans nothing on its own. */
  status(): RamStatus {
    if (this.last) return this.last;
    const sample = this.sample();
    return this.statusOf(sample, this.pressureOf(toMB(sample.rss)));
  }

  /** Prunes idle caches and samples every `intervalMs` (default 30 s) on an unref'd timer. Idempotent. */
  start(intervalMs = 30_000): this {
    if (this.disposed || this.timer) return this;
    const timer = setInterval(() => {
      this.pruneIdle();
    }, Math.max(1_000, intervalMs));
    (timer as { unref?: () => void }).unref?.();
    this.timer = timer;
    return this;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  /** Stops the timer and forgets every cleaner; later checks only sample. */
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

/** Registers a cleaner on the plugin's guard. */
export function registerEvictor(name: string, fn: () => unknown, level: EvictorLevel = "soft"): () => void {
  return ramGuard().registerEvictor(name, fn, level);
}

/** Samples (and cleans past a mark) on the plugin's guard. */
export function checkRam(force = false): RamStatus {
  return ramGuard().check(force);
}

/** Runs the idle cleaners on the plugin's guard. */
export function pruneIdle(): number {
  return ramGuard().pruneIdle();
}

/** Disposes the plugin's guard (plugin unload). */
export function disposeRamGuard(): void {
  shared?.dispose();
  shared = null;
}
