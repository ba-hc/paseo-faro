/**
 * When you last had each thread open, and how big its diff was then (8.2a): what "Since you looked"
 * measures from. Kept per device in localStorage (and in memory when that is blocked); one window
 * runs a Faro copy per host, so the store lives on `globalThis`.
 */
import type { Looked } from "./load-state";

const KEY = "faro.looked.v1";
const LIMIT = 200;
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const storage = (): Storage | null => (globalThis as { localStorage?: Storage }).localStorage ?? null;

type Store = { marks: Map<string, Looked> };

function store(): Store {
  const g = globalThis as unknown as { __faroLooked?: Store };
  if (g.__faroLooked) return g.__faroLooked;
  const marks = new Map<string, Looked>();
  try {
    const raw = JSON.parse(storage()?.getItem(KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      for (const e of raw) {
        if (!Array.isArray(e) || typeof e[0] !== "string" || !e[1] || typeof e[1] !== "object") continue;
        const v = e[1] as { at?: unknown; stat?: { additions?: unknown; deletions?: unknown } | null };
        if (typeof v.at !== "number") continue;
        const stat = v.stat && typeof v.stat.additions === "number" && typeof v.stat.deletions === "number" ? { additions: v.stat.additions, deletions: v.stat.deletions } : null;
        marks.set(e[0], { at: v.at, stat });
      }
    }
  } catch {
    // Unreadable or blocked storage: start empty.
  }
  return (g.__faroLooked = { marks });
}

/** When the thread was last open, or null if you never looked at it on this device. */
export const lookedAt = (agentId: string): Looked | null => store().marks.get(agentId) ?? null;

/** The thread is open right now: stamp it. The oldest stamps go past the limit. */
export function markLooked(agentId: string, stat: Looked["stat"], now = Date.now()): void {
  const s = store();
  s.marks.delete(agentId);
  s.marks.set(agentId, { at: now, stat });
  while (s.marks.size > LIMIT) s.marks.delete(s.marks.keys().next().value!);
  try {
    storage()?.setItem(KEY, JSON.stringify([...s.marks]));
  } catch {
    // Kept in memory for this session.
  }
}
