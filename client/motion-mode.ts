/**
 * The Motion setting (Settings → Appearance → Motion), held where the app's reduced-motion store
 * can read it without a hook. A small mounted watcher copies the device setting in here; ui.tsx's
 * `useReducedMotion` asks `holdsStill` (glyph-state.ts) with this value and the system's, so Reduced
 * stills every slide and spring the app has, and Calm lets them play but drops the loops.
 */
import type { MotionMode } from "../shared/attention";

type Store = { mode: MotionMode; listeners: Set<() => void> };

/** One window runs a Faro copy per host; they share one setting. */
const store = (): Store => {
  const g = globalThis as unknown as { __faroMotion?: Store };
  return (g.__faroMotion ??= { mode: "full", listeners: new Set() });
};

export const getMotionSetting = (): MotionMode => store().mode;

export function setMotionSetting(mode: MotionMode): void {
  const s = store();
  if (s.mode === mode) return;
  s.mode = mode;
  for (const l of Array.from(s.listeners)) l();
}

export function subscribeMotionSetting(listener: () => void): () => void {
  const s = store();
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
  };
}
