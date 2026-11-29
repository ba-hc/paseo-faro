/**
 * Faro Insights: counts of what Faro saved, by day, so Settings can say "this week: 68% of
 * delegations on workhorses, 14 checks without a model, 3 quota handoffs".
 *
 * Counts only, no prompts or paths. In memory until `enable` names a file (the daemon does; tests
 * don't), then written a couple of seconds after the last change. Four weeks are kept.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { InsightCounts } from "../shared/contracts";

export type InsightEvent = keyof InsightCounts;

const KEEP_DAYS = 28;
const SAVE_DELAY_MS = 2000;

export const EMPTY_COUNTS: InsightCounts = {
  delegations: 0,
  workhorse: 0,
  localChecks: 0,
  localPasses: 0,
  verifySaved: 0,
  handoffs: 0,
  autoHandoffs: 0,
  councilSkips: 0,
  fastCommits: 0,
  fastDistills: 0,
};

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

class Insights {
  private days = new Map<string, InsightCounts>();
  private file: string | null = null;
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Persist to `file`, loading what it already holds. */
  enable(file: string): Promise<void> {
    if (this.file === file && this.loaded) return this.loaded;
    this.file = file;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, Partial<InsightCounts>>;
        for (const [day, counts] of Object.entries(raw)) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !counts || typeof counts !== "object") continue;
          const mine = this.days.get(day) ?? { ...EMPTY_COUNTS };
          for (const key of Object.keys(EMPTY_COUNTS) as InsightEvent[]) {
            const n = Number(counts[key]);
            if (Number.isFinite(n) && n > 0) mine[key] += n;
          }
          this.days.set(day, mine);
        }
      } catch {
        // No file yet, or unreadable: start counting from here.
      }
    })();
    return this.loaded;
  }

  record(event: InsightEvent, n = 1, at = Date.now()): void {
    const day = dayOf(at);
    const counts = this.days.get(day) ?? { ...EMPTY_COUNTS };
    counts[event] += n;
    this.days.set(day, counts);
    this.prune(at);
    this.scheduleSave();
  }

  /** The sum over the last `days` days, today included. */
  summary(days = 7, now = Date.now()): InsightCounts {
    const total = { ...EMPTY_COUNTS };
    const from = dayOf(now - (days - 1) * 86400_000);
    for (const [day, counts] of this.days) {
      if (day < from) continue;
      for (const key of Object.keys(total) as InsightEvent[]) total[key] += counts[key];
    }
    return total;
  }

  private prune(now: number): void {
    const from = dayOf(now - KEEP_DAYS * 86400_000);
    for (const day of [...this.days.keys()]) if (day < from) this.days.delete(day);
  }

  private scheduleSave(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, SAVE_DELAY_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async save(): Promise<void> {
    const file = this.file;
    if (!file) return;
    try {
      await this.loaded;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(Object.fromEntries(this.days)), "utf8");
    } catch (error) {
      console.error("Faro: insights:", error);
    }
  }

  /** Tests. */
  reset(): void {
    this.days.clear();
  }
}

export const insights = new Insights();
