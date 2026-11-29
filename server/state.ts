/**
 * A tiny JSON file for daemon state that should survive a restart or a sleep: when the last digest
 * went out and what it said. Kept in Faro's own folder (`~/.paseo/faro-state.json`), never in a
 * repo. Until `enable` runs (tests), it is memory only.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

class FaroState {
  private data: Record<string, Json> = {};
  private file: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  loaded: Promise<void> = Promise.resolve();

  enable(file: string): Promise<void> {
    this.file = file;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, Json>;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) this.data = { ...raw, ...this.data };
      } catch {
        // No file yet.
      }
    })();
    return this.loaded;
  }

  get<T extends Json>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  set(key: string, value: Json): void {
    this.data[key] = value;
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, 1000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async save(): Promise<void> {
    if (!this.file) return;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(this.file, JSON.stringify(this.data), "utf8");
    } catch (error) {
      console.error("Faro: state:", error);
    }
  }
}

export const faroState = new FaroState();
