/**
 * Home's turn log: one row per finished turn, 30 days, in memory and in `faro-stats.jsonl`. A write
 * is one appended line; the file is rewritten only when loading finds many expired rows.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { COUNCIL_META, CREW_META, ROUTE_META, SWARM_META } from "../shared/contracts";
import { HIVE_META } from "../shared/hive";
import { STATS_KEEP_MS, cleanRow, prettyModel, summarize, type CrewKind, type HomeStats, type TurnRow } from "../shared/home";

const MAX_ROWS = 50_000;

/** Which of Faro's modes a turn ran in, from what Faro put on the agent. */
export function crewKind(agent: { parentAgentId?: string | null; metadata?: Readonly<Record<string, unknown>> | null }): CrewKind {
  const m = agent.metadata ?? {};
  if (m[HIVE_META]) return "swarm";
  if (typeof m[SWARM_META.id] === "string") return "arena";
  if (m[COUNCIL_META.state] || m[COUNCIL_META.id]) return "council";
  if (agent.parentAgentId) return "worker";
  if (m[CREW_META] === "orchestrator") return "orchestrator";
  return "agent";
}

/** The lane name Home shows: the router's label when it routed the thread, else the model, else the provider. */
export function laneName(agent: { provider: string; metadata?: Readonly<Record<string, unknown>> | null }, model: string | null): string {
  const routed = agent.metadata?.[ROUTE_META.lane];
  return (typeof routed === "string" && routed) || prettyModel(model || agent.provider);
}

export class StatsLog {
  private rows: TurnRow[] = [];
  private file: string | null = null;
  private writing: Promise<void> = Promise.resolve();
  loaded: Promise<void> = Promise.resolve();

  enable(file: string, now = Date.now()): Promise<void> {
    this.file = file;
    const early = this.rows;
    this.loaded = (async () => {
      let text = "";
      try {
        text = await readFile(file, "utf8");
      } catch {
        return;
      }
      const cut = now - STATS_KEEP_MS;
      const kept: TurnRow[] = [];
      let dropped = 0;
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let row: TurnRow | null = null;
        try {
          row = cleanRow(JSON.parse(line));
        } catch {
          row = null;
        }
        if (row && row.at >= cut) kept.push(row);
        else dropped++;
      }
      // Turns that ended while the file was being read stay, after the old ones, and count once
      // even when their line reached the file before it was read.
      const seen = new Set(kept.map((r) => `${r.at}|${r.agent}`));
      this.rows = [...kept.slice(-MAX_ROWS), ...early.filter((r) => !seen.has(`${r.at}|${r.agent}`))];
      if (dropped > 500) await this.rewrite();
    })().catch((error) => console.error("Faro: stats load:", error));
    return this.loaded;
  }

  record(input: TurnRow): void {
    const row = cleanRow(input);
    if (!row) return;
    this.rows.push(row);
    if (this.rows.length > MAX_ROWS * 1.1) this.rows = this.rows.slice(-MAX_ROWS);
    const file = this.file;
    if (!file) return;
    const line = `${JSON.stringify(row)}\n`;
    this.writing = this.writing
      .then(() => mkdir(dirname(file), { recursive: true }))
      .then(() => appendFile(file, line))
      .catch((error) => console.error("Faro: stats write:", error));
  }

  summary(now = Date.now(), tz = 0): HomeStats {
    return summarize(this.rows, now, tz);
  }

  /** Waits for pending writes (tests, shutdown). */
  flush(): Promise<void> {
    return this.writing;
  }

  private async rewrite(): Promise<void> {
    const file = this.file;
    if (!file) return;
    const body = this.rows.map((r) => JSON.stringify(r)).join("\n");
    this.writing = this.writing.then(() => writeFile(file, body ? `${body}\n` : "")).catch((error) => console.error("Faro: stats rewrite:", error));
    await this.writing;
  }

  dispose(): void {
    this.file = null;
    this.rows = [];
  }
}

export const statsLog = new StatsLog();
