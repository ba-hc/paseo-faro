/**
 * Where you are, as far as Faro's always-mounted pieces can tell: which of Faro's screens is open,
 * and which workspace and thread the sidebar has open. Sounds use it to stay quiet for the thread
 * you are in; the island uses it to know whether a workspace header is on screen. Each piece that
 * knows part of it (the sidebar view, the header items) says so here. One window runs a Faro copy
 * per host, so the store lives on `globalThis`.
 */
import { useSyncExternalStore } from "react";

export type Here = {
  /** One of Faro's screens (`home`, `inbox`, `mission`, `next`) is open, or none. */
  screen: string | null;
  /** The workspace and the thread the Faro sidebar has open; null when it isn't mounted or none is. */
  workspaceKey: string | null;
  agentId: string | null;
};

type Store = { value: Here; listeners: Set<() => void> };
const NOWHERE: Here = { screen: null, workspaceKey: null, agentId: null };

const store = (): Store => {
  const g = globalThis as unknown as { __faroHere?: Store };
  return (g.__faroHere ??= { value: NOWHERE, listeners: new Set() });
};

export const getHere = (): Here => store().value;

/** Merges what one piece knows; a field left out stays as it was. Re-renders only when something changed. */
export function setHere(patch: Partial<Here>): void {
  const s = store();
  const next = { ...s.value, ...patch };
  if (next.screen === s.value.screen && next.workspaceKey === s.value.workspaceKey && next.agentId === s.value.agentId) return;
  s.value = next;
  for (const l of Array.from(s.listeners)) l();
}

export function useHere(): Here {
  return useSyncExternalStore(
    (fn) => {
      const s = store();
      s.listeners.add(fn);
      return () => {
        s.listeners.delete(fn);
      };
    },
    getHere,
    getHere,
  );
}
