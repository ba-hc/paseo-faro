/**
 * What every working thread is doing (the daemon's `faro.pulse` feed), held where any row can read
 * its own thread without a subscription of its own. A thread's entry keeps its identity while its
 * values don't change, so a row redraws only when its own thread moves. One window runs a Faro copy
 * per host; the store lives on `globalThis` and the copies share it.
 */
import { useSyncExternalStore } from "react";
import type { PulseAgent } from "../shared/attention";

type Store = { agents: ReadonlyMap<string, PulseAgent>; live: boolean; listeners: Set<() => void> };

const store = (): Store => {
  const g = globalThis as unknown as { __faroPulse?: Store };
  return (g.__faroPulse ??= { agents: new Map(), live: false, listeners: new Set() });
};

const same = (a: PulseAgent, b: PulseAgent) => a.phase === b.phase && a.tool === b.tool && a.toolSince === b.toolSince && a.lastOutputAt === b.lastOutputAt;

/** A new snapshot from the daemon. Threads whose state didn't change keep their entry as it was. */
export function setPulse(agents: Readonly<Record<string, PulseAgent>>): void {
  const s = store();
  const next = new Map<string, PulseAgent>();
  let changed = !s.live || Object.keys(agents).length !== s.agents.size;
  for (const [id, now] of Object.entries(agents)) {
    const was = s.agents.get(id);
    if (was && same(was, now)) next.set(id, was);
    else {
      next.set(id, now);
      changed = true;
    }
  }
  if (!changed) return;
  s.agents = next;
  s.live = true;
  for (const l of Array.from(s.listeners)) l();
}

/** The feed closed (the host went away): nothing is known, so no row guesses. */
export function clearPulse(): void {
  const s = store();
  if (!s.live && s.agents.size === 0) return;
  s.agents = new Map();
  s.live = false;
  for (const l of Array.from(s.listeners)) l();
}

export const pulseOf = (id: string | null | undefined): PulseAgent | null => (id ? (store().agents.get(id) ?? null) : null);

const subscribe = (fn: () => void) => {
  const s = store();
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
  };
};

/** One thread's pulse, or null when the feed doesn't know it (not working, or no feed). */
export function usePulse(id: string | null | undefined): PulseAgent | null {
  return useSyncExternalStore(subscribe, () => pulseOf(id), () => null);
}
