/**
 * Fixes queued behind a running turn, as the daemon and the panel both read them. Where Fix queues
 * its message while the thread works: on the agent, next to the queue item it put there, so every
 * device can say "Fix queued for when this turn ends" for exactly the checks and comments in it.
 */

export const PRFIX_META = "faro.prfix";

export type FixPart = { key: string; text: string };
export type PendingFix = { parts: FixPart[]; combined: string; at: string };

/** One message for several fixes: the part itself when there is one, a numbered list when there are more. */
export function combineFix(parts: readonly FixPart[]): string {
  if (parts.length === 1) return parts[0]!.text;
  return [`Fix these ${parts.length} problems on the pull request in one pass, then push once:`, "", ...parts.map((p, i) => `### ${i + 1}\n${p.text}`)].join("\n");
}

/** Reads the pending fix back from agent metadata, tolerating anything. */
export function readPendingFix(metadata: Readonly<Record<string, unknown>> | null | undefined): PendingFix | null {
  const raw = metadata?.[PRFIX_META] as Partial<PendingFix> | null | undefined;
  if (!raw || typeof raw.combined !== "string" || !Array.isArray(raw.parts)) return null;
  const parts = raw.parts.filter((p): p is FixPart => !!p && typeof (p as FixPart).key === "string" && typeof (p as FixPart).text === "string").slice(0, 12);
  return parts.length ? { parts, combined: raw.combined, at: typeof raw.at === "string" ? raw.at : "" } : null;
}

/**
 * The keys of the fixes still waiting for the end of the turn. A fix only counts while its message
 * is still in the agent's queue: the queue may have sent it since.
 */
export function queuedFixKeys(metadata: Readonly<Record<string, unknown>> | null | undefined, queue: readonly string[]): Set<string> {
  const pending = readPendingFix(metadata);
  return pending && queue.includes(pending.combined) ? new Set(pending.parts.map((p) => p.key)) : new Set();
}

/**
 * What to queue when a fix is asked for while the thread works. A fix already waiting is kept and
 * the new one joins it ("fix both"): the old queue item goes, one combined message takes its place.
 * `duplicate` when every part is queued already.
 */
export function mergeFix(pending: PendingFix | null, queue: readonly string[], incoming: readonly FixPart[], now = new Date().toISOString()): { next: PendingFix; replace: number; duplicate: boolean } {
  const at = pending ? queue.indexOf(pending.combined) : -1;
  const kept = pending && at >= 0 ? pending.parts : [];
  const have = new Set(kept.map((p) => p.key));
  const fresh = incoming.filter((p) => !have.has(p.key));
  const parts = [...kept, ...fresh];
  return { next: { parts, combined: combineFix(parts), at: now }, replace: at, duplicate: fresh.length === 0 && at >= 0 };
}
