/**
 * A tiny JSON file for daemon state that should survive a restart or a sleep: when the last digest
 * went out and what it said. Kept in Faro's own folder (`~/.paseo/faro-state.json`), never in a
 * repo. Until `enable` runs (tests), it is memory only.
 */
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "./atomic";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

class FaroState {
  private data: Record<string, Json> = {};
  private file: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The write in flight (or the last one): saves run one after another, never two at once. */
  private writing: Promise<void> = Promise.resolve();
  /** Something changed since the last write began. */
  private dirty = false;
  loaded: Promise<void> = Promise.resolve();

  enable(file: string): Promise<void> {
    this.file = file;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, Json>;
        // What was set before the file was read wins; every other key on disk is kept.
        if (raw && typeof raw === "object" && !Array.isArray(raw)) this.data = { ...raw, ...this.data };
      } catch {
        // No file yet.
      }
    })();
    return this.loaded;
  }

  /** Whether a file backs this state (`enable` ran and `dispose` didn't): unit tests without it stay memory-only. */
  get enabled(): boolean {
    return this.file !== null;
  }

  get<T extends Json>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  set(key: string, value: Json): void {
    this.data[key] = value;
    this.dirty = true;
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, 1000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Writes what changed now instead of in a second, and waits for every write so far. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.dirty) await this.save();
    else await this.writing;
  }

  /** Flushes and stops: later `set`s stay in memory only (the plugin is unloading). */
  async dispose(): Promise<void> {
    await this.flush();
    this.file = null;
  }

  private save(): Promise<void> {
    const file = this.file;
    if (!file) return this.writing;
    const next = this.writing.then(async () => {
      // Never before the file was read: a write made earlier would drop every key already on disk.
      await this.loaded.catch(() => undefined);
      if (!this.dirty) return;
      this.dirty = false;
      try {
        await writeFileAtomic(file, JSON.stringify(this.data));
      } catch (error) {
        this.dirty = true;
        console.error("Faro: state:", error);
      }
    });
    this.writing = next;
    return next;
  }
}

export const faroState = new FaroState();
