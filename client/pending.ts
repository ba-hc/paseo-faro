/**
 * Agents archived in Mission Control that are still inside their Undo window. They aren't archived
 * on the host yet, so every count in the window (Home, the sidebar, the title badge) leaves them
 * out until the archive lands or Undo brings them back. One store per window: the app loads one
 * copy of Faro per host, and an archive in one copy must reach the counts drawn by another.
 */
import { useSyncExternalStore } from "react";

type Store = { ids: ReadonlySet<string>; owners: Map<string, ReadonlySet<string>>; listeners: Set<() => void> };
const store = (): Store => {
  const g = globalThis as unknown as { __faroPendingArchive?: Store };
  return (g.__faroPendingArchive ??= { ids: new Set(), owners: new Map(), listeners: new Set() });
};

/** Sets one screen's pending ids (keyed by owner, so two Mission screens don't erase each other). */
export function setPendingArchives(owner: string, ids: Iterable<string>): void {
  const s = store();
  const next = new Set(ids);
  if (next.size) s.owners.set(owner, next);
  else s.owners.delete(owner);
  const all = new Set<string>();
  for (const set of s.owners.values()) for (const id of set) all.add(id);
  if (all.size === s.ids.size && [...all].every((id) => s.ids.has(id))) return;
  s.ids = all;
  for (const l of s.listeners) l();
}

const subscribe = (listener: () => void) => {
  const s = store();
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
  };
};
const read = () => store().ids;

/** The agent ids waiting out their Undo window; counts should skip them. */
export function usePendingArchives(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, read);
}
