/**
 * The last 200 things Faro logged, kept in memory for Settings → Diagnostics, so a problem can be
 * read without SSH or the daemon's log file. Faro's messages already start with "Faro: council:",
 * "Faro: limit:"…; `capture` mirrors those console lines here with that area as a tag, so every
 * existing call site is covered without rewriting it. Other plugins' output is left alone.
 */

export type LogEntry = { at: string; level: "error" | "warn" | "info"; area: string; text: string };

const MAX = 200;
const ring: LogEntry[] = [];

function format(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Adds an entry. `area` is a short subsystem tag: council, arena, router, limits… */
export function log(level: LogEntry["level"], area: string, ...parts: unknown[]): void {
  const text = parts.map(format).join(" ").replace(/\s+/g, " ").trim().slice(0, 600);
  ring.push({ at: new Date().toISOString(), level, area, text });
  if (ring.length > MAX) ring.splice(0, ring.length - MAX);
}

export function recentLogs(limit = MAX): LogEntry[] {
  return ring.slice(-limit).reverse();
}

/** "Faro: council brief ab12:" → "council". */
export function areaOf(first: string): string | null {
  if (/^Arena\b/.test(first)) return "arena";
  const m = /^Faro\b(?::\s*([\w-]+))?/.exec(first);
  if (!m) return null;
  return (m[1] ?? "faro").toLowerCase();
}

/** Mirrors Faro's console lines into the ring; returns the function that undoes it. */
export function capture(target: Pick<Console, "error" | "warn" | "log"> = console): () => void {
  const original = { error: target.error, warn: target.warn, log: target.log };
  const wrap =
    (level: LogEntry["level"], fn: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      fn.apply(target, args);
      const first = typeof args[0] === "string" ? args[0] : "";
      const area = areaOf(first);
      if (area) log(level, area, first.replace(/^(?:Faro|Arena):?\s*/, ""), ...args.slice(1));
    };
  target.error = wrap("error", original.error);
  target.warn = wrap("warn", original.warn);
  target.log = wrap("info", original.log);
  return () => {
    target.error = original.error;
    target.warn = original.warn;
    target.log = original.log;
  };
}

/** Tests. */
export function clearLogs(): void {
  ring.length = 0;
}
