/**
 * The rules of the Checkpoints screen with no React: the order of the turns, what a tap on Restore
 * does (ask first, then run, or force what the server refused), and when Restore is off.
 */

export type TurnLike = { id: string; n: number; at: string };

/** Newest first. The server lists oldest first; the turn number is what orders them, the time breaks a tie. */
export function newestFirst<T extends TurnLike>(turns: readonly T[]): T[] {
  return [...turns].sort((a, b) => b.n - a.n || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
}

/**
 * What a tap on a row's Restore does. The first tap only asks (the button reads "Restore files?" for a
 * few seconds). The second runs it, with `force` when the server has just refused this row because
 * another agent works in the folder: that takes its own second tap, never the first.
 */
export type Tap = "arm" | "run" | "force";
export function tapRestore(armed: string | null, forceFor: string | null, id: string): Tap {
  if (armed !== id) return "arm";
  return forceFor === id ? "force" : "run";
}

/** The row a restore may now force: only the one the server refused for another agent's sake. */
export const forceAfter = (result: { needsForce?: boolean }, id: string): string | null => (result.needsForce ? id : null);

/** Restore is off while the agent works, while a restore or a branch runs, and for a turn on another branch. */
export const restoreOff = (row: { elsewhere: boolean }, agentBusy: boolean, locked: boolean): boolean => agentBusy || locked || row.elsewhere;

/**
 * What an Undo needs after a restore: the turn to name and, when the prompt was put back in the empty
 * box, that prompt, to take out again. Null when the server has nothing to undo.
 */
export function undoAfter(result: { ok: boolean; undo: boolean }, turnId: string, promptPut: string | null): { turnId: string; prompt: string | null } | null {
  return result.ok && result.undo ? { turnId, prompt: promptPut } : null;
}

/**
 * Which answer to the list read may still be used: only the newest one asked. Opening another thread
 * asks again, so a slow answer for the thread you left never shows under the one you are on (where
 * Restore would send its turn ids), and an older read never lands over a newer one.
 */
export function newestRead(): { start: () => number; isNewest: (id: number) => boolean } {
  let n = 0;
  return { start: () => ++n, isNewest: (id) => id === n };
}

/** Which turns the list holds. A note or a pending force is about this list: when it changes they are stale. */
export const listSignature = (turns: readonly { id: string }[]): string => turns.map((x) => x.id).join(",");
