/**
 * Faro 1.14 D, "Usually about 6 min", on the daemon. Every turn that completes adds its duration to
 * a list kept per project, kind of work and model (the last 40, in `~/.paseo/faro-eta.json`, written
 * whole or not at all). When a turn starts and its key already has five or more, the agent gets
 * `faro.eta = { startedAt, usualMs, longMs, n }` (the median and the 90th percentile); it is
 * cleared when the turn ends. The time a turn spent waiting on your permission answer is left out,
 * so a long wait for you doesn't read as a slow agent. The arithmetic is in `shared/eta.ts`.
 *
 * Nothing here calls a model, and nothing leaves the machine. With the `eta` setting off nothing is
 * recorded and nothing is written to an agent.
 */
import { readFile } from "node:fs/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { ETA_META, ETA_SHOW_MIN_MS, addDuration, etaKey, etaStats, readEtaStore, type EtaStats, type EtaStore } from "../shared/eta";
import { trackLane } from "../shared/track";
import { writeFileAtomic } from "./atomic";
import { projectOf } from "./spend";
import { kindOf } from "./track";
import type { TurnEntry } from "./turns";

const SAVE_DELAY_MS = 2000;

/** The durations of finished turns, by key, kept on disk. */
export class Durations {
  private data: EtaStore = {};
  private file: string | null = null;
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by a forget or reset, so a load already reading the old file can't put it back. */
  private generation = 0;

  /** Loads the file once. Durations added before it finished loading are kept after it. */
  enable(file: string): Promise<void> {
    if (this.file === file && this.loaded) return this.loaded;
    this.file = file;
    const generation = ++this.generation;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as { keys?: unknown };
        // Forget (or another enable) ran while the file was being read: its answer is the old state.
        if (generation !== this.generation) return;
        const read = readEtaStore(raw.keys);
        // What this run added meanwhile goes after what was on disk, so it counts as the newest.
        let merged = read;
        for (const [key, list] of Object.entries(this.data)) for (const ms of list) merged = addDuration(merged, key, ms);
        this.data = merged;
      } catch {
        // No file yet, or unreadable: start from here.
      }
    })();
    return this.loaded;
  }

  ready(): Promise<void> {
    return this.loaded ?? Promise.resolve();
  }

  /** The usual and the long end for a key, or null with fewer than five turns on record. */
  stats(key: string): EtaStats | null {
    return etaStats(this.data[key] ?? []);
  }

  add(key: string, ms: number): void {
    this.data = addDuration(this.data, key, ms);
    this.save();
  }

  count(): number {
    return Object.keys(this.data).length;
  }

  forget(): void {
    this.generation++;
    this.data = {};
    this.save();
  }

  private save(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.write();
    }, SAVE_DELAY_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async write(): Promise<void> {
    // A save can be asked for while the file is still being read (a turn ends right after a restart).
    // Wait for the merge, or this would write only the new durations over the history on disk.
    if (this.loaded) await this.loaded.catch(() => undefined);
    const file = this.file;
    if (!file) return;
    try {
      await writeFileAtomic(file, JSON.stringify({ v: 1, keys: this.data }));
    } catch (error) {
      console.error("Faro: eta save:", error);
    }
  }

  /** Writes now what is waiting for the timer. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.write();
  }

  /** Tests. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.generation++;
    this.data = {};
    this.file = null;
    this.loaded = null;
  }
}

export const durations = new Durations();

// ── The turns in flight ────────────────────────────────────────────────────────────────────────

type Run = {
  startedAt: number;
  turnId: string | null;
  /** The setting was off when the turn began: nothing is recorded or written. */
  off: boolean;
  key: string | null;
  /** What was written on the agent, so a wait for your answer can move it. */
  eta: { startedAt: string; usualMs: number; longMs: number; n: number } | null;
  /** Permission requests open now, and since when the first of them. */
  open: Set<string>;
  pausedAt: number | null;
  waitedMs: number;
  /** The write at the start of the turn: the end of the turn waits for it so a quick turn doesn't leave a stale line. */
  writing: Promise<void>;
};

type HookAgent = { id: string; provider: string; cwd: string; background: boolean; metadata: Record<string, unknown> };

export type EtaDeps = {
  /** Faro's settings, or null when they can't be read (the line is then on, as its default). */
  values: () => Promise<FaroValues | null>;
  /** Where the durations live; omit in tests to keep them in memory. */
  file?: string;
  store?: Durations;
  now?: () => number;
};

export type EtaWire = {
  store: Durations;
  dispose(): void;
};

/** Everything a turn start learns: its key (project, kind, model) and so how long turns like it took. */
async function keyOf(paseo: PaseoApi, agent: HookAgent): Promise<string> {
  const ref = paseo.agents.ref(agent.id);
  const [page, snap] = await Promise.all([
    ref.timeline.refetch({ direction: "tail", limit: 1 }).catch(() => null),
    ref.refresh().catch(() => null),
  ]);
  // The kind is how Faro routed the thread, or what the words you just wrote suggest; the request is the newest entry when a turn begins.
  const entries = ((page?.entries ?? []) as unknown as TurnEntry[]).filter((e) => e.item.type === "user_message");
  const model = (snap?.agent as { model?: string | null } | undefined)?.model ?? null;
  return etaKey(projectOf(agent.cwd), kindOf(agent.metadata, entries), trackLane(agent.provider, model));
}

/** Registers the two hooks (and the permission pair) that time turns. */
export function registerEta(server: PluginServerContext, deps: EtaDeps): EtaWire {
  const store = deps.store ?? durations;
  const now = deps.now ?? Date.now;
  if (deps.file) void store.enable(deps.file);
  const runs = new Map<string, Run>();
  const removers: Array<() => void> = [];

  removers.push(
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      if (agent.background) return;
      const run: Run = { startedAt: now(), turnId, off: false, key: null, eta: null, open: new Set(), pausedAt: null, waitedMs: 0, writing: Promise.resolve() };
      runs.set(agent.id, run);
      run.writing = (async () => {
        if ((await deps.values().catch(() => null))?.eta === false) {
          run.off = true;
          return;
        }
        await store.ready();
        run.key = await keyOf(paseo, agent as HookAgent);
        const stats = store.stats(run.key);
        // A usual time under half a minute is over before the line is read. A line left from the turn before goes.
        if (!stats || stats.usualMs < ETA_SHOW_MIN_MS) {
          if (agent.metadata?.[ETA_META] != null) await paseo.agents.ref(agent.id).setMetadata({ [ETA_META]: null });
          return;
        }
        run.eta = { startedAt: new Date(run.startedAt).toISOString(), usualMs: stats.usualMs, longMs: stats.longMs, n: stats.n };
        // The turn may already be over (a very short one): then nothing is written, so nothing is left behind.
        if (runs.get(agent.id) === run) await paseo.agents.ref(agent.id).setMetadata({ [ETA_META]: run.eta });
      })().catch((error) => console.error("Faro: eta:", error));
      // Paseo doesn't wait for this hook, so waiting here costs the turn nothing; the end of the turn waits on the same promise.
      await run.writing;
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      const run = runs.get(agent.id);
      // The end of an older turn that arrives after the next one began isn't this turn's end.
      if (!run || (run.turnId && turnId && run.turnId !== turnId)) return;
      runs.delete(agent.id);
      await run.writing;
      if (!run.off) {
        if (run.pausedAt !== null) run.waitedMs += now() - run.pausedAt;
        // Only a turn that finished counts: a failed or stopped one says nothing about how long this work takes.
        if (outcome.kind === "completed" && run.key) store.add(run.key, now() - run.startedAt - run.waitedMs);
      }
      // A newer turn may have started meanwhile and written its own line: leave that one. A line left from
      // before the setting went off goes too.
      if ((run.eta || agent.metadata?.[ETA_META] != null) && !runs.has(agent.id)) {
        await paseo.agents.ref(agent.id).setMetadata({ [ETA_META]: null }).catch((error: unknown) => console.error("Faro: eta clear:", error));
      }
    }),
  );

  // The time a turn waits for your answer to a permission request isn't the agent's.
  removers.push(
    server.addHook("agent.permission.before", async ({ agent, request }) => {
      const run = runs.get(agent.id);
      if (!run || run.off) return;
      if (!run.open.size) run.pausedAt = now();
      run.open.add(String((request as { id?: unknown }).id ?? `open-${run.open.size}`));
    }),
  );
  removers.push(
    server.addHook("agent.permission.after", async ({ agent, requestId }, { paseo }) => {
      const run = runs.get(agent.id);
      if (!run || run.off || !run.open.size) return;
      if (!run.open.delete(String(requestId))) run.open.delete(run.open.values().next().value as string);
      if (run.open.size || run.pausedAt === null) return;
      run.waitedMs += now() - run.pausedAt;
      run.pausedAt = null;
      // Moves the line along: the time spent waiting for you isn't counted against this turn.
      if (run.eta) await paseo.agents.ref(agent.id).setMetadata({ [ETA_META]: { ...run.eta, waitedMs: run.waitedMs } }).catch(() => undefined);
    }),
  );

  return {
    store,
    dispose() {
      for (const remove of removers) remove();
      runs.clear();
      void store.flush();
    },
  };
}
