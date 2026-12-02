/**
 * The app's first entrance waits while the intro plays: Home's pieces and the sidebar's rows come
 * in as the veil lifts, not underneath it where nobody sees them. One window runs a Faro copy per
 * host, so the stage lives on `globalThis` and every copy waits on the same intro.
 */
import { useEffect, useState } from "react";

type Stage = { held: object | null; listeners: Set<() => void> };

const stage = (): Stage => {
  const g = globalThis as { __faroStage?: Stage };
  g.__faroStage ??= { held: null, listeners: new Set() };
  return g.__faroStage;
};

function notify(): void {
  for (const fn of Array.from(stage().listeners)) fn();
}

/** The intro takes the stage. The release it returns is safe to call twice or after another hold. */
export function holdStage(): () => void {
  const s = stage();
  const token = {};
  s.held = token;
  notify();
  return () => {
    if (s.held !== token) return;
    s.held = null;
    notify();
  };
}

export const stageHeld = (): boolean => stage().held !== null;

/** True while the intro holds the stage; the entrance plays when it turns false. */
export function useStageHeld(): boolean {
  const [held, setHeld] = useState(stageHeld);
  useEffect(() => {
    const s = stage();
    const on = () => setHeld(s.held !== null);
    s.listeners.add(on);
    on();
    return () => {
      s.listeners.delete(on);
    };
  }, []);
  return held;
}
