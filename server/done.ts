import { COUNCIL_META, DELEGATED_BY, RESTART_META, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_SWARM, SWARM_META } from "../shared/contracts";
import type { Recap } from "../shared/recap";

/**
 * The push when an agent finishes a turn. Paseo's own "Agent finished" is off by default and
 * names no agent, so Faro sends one built from the recap: enough to decide from the lock screen
 * whether the agent needs you.
 */

const BODY_MAX = 220;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function folder(path: string): string | null {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || null;
}

export function doneNote(title: string | null, cwd: string, recap: Recap | null): { title: string; body: string } {
  const name = title?.trim() || "Agent";
  const where = folder(cwd);
  const head = where && !name.toLowerCase().includes(where.toLowerCase()) ? `${name} · ${where}` : name;
  if (recap?.question) {
    // A taste call says so, and shows no pick: the push can't anchor a choice that is yours.
    const options = (recap.choices ?? []).map((c) => `${c.letter}) ${c.text}`).join("\n");
    return { title: `${head} asks`, body: clip([recap.taste ? `Your call: ${recap.question}` : recap.question, options].filter(Boolean).join("\n"), BODY_MAX) };
  }
  // The Next line is what you act on: it keeps its room and the gist gets what is left.
  const tail = recap?.unverified ? "\nNot verified." : "";
  const next = recap?.next ? clip(`Next: ${recap.next}`, 100) : null;
  const room = BODY_MAX - tail.length - (next ? next.length + 1 : 0);
  const gist = recap?.gist ? clip(recap.gist, Math.max(40, room)) : null;
  const body = [gist, next].filter((l): l is string => !!l).join("\n") || "Finished.";
  return { title: head, body: `${clip(body, BODY_MAX - tail.length)}${tail}` };
}

/** The push when a turn fails: who, and the error's first line, so you know whether to open it now. */
export function failNote(title: string | null, cwd: string, message: string): { title: string; body: string } {
  const name = title?.trim() || "Agent";
  const where = folder(cwd);
  const head = where && !name.toLowerCase().includes(where.toLowerCase()) ? `${name} · ${where}` : name;
  const first = message.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return { title: `${head} failed`, body: clip(first || "The turn ended with an error.", BODY_MAX) };
}

/**
 * Whether the switch for this turn's end is on. One that ends on a question waits on you like a
 * mid-turn question, so Notify when needed decides it; a plain finish, Notify when an agent finishes.
 */
export function finishPushOn(values: { notifyDone?: boolean; notifyNeedsYou?: boolean } | null, asks: boolean): boolean {
  return !!(asks ? values?.notifyNeedsYou : values?.notifyDone);
}

type DoneAgent = { parentAgentId: string | null; background: boolean; metadata: Record<string, unknown> };

/**
 * Agents whose finish is told some other way: threads report to their parent and arrive as one
 * "threads done" push, council seats and arena candidates end in their own card, and a restart
 * announces the agent that carries on.
 */
export function quietFinish(agent: DoneAgent): boolean {
  if (agent.background || agent.parentAgentId) return true;
  if (typeof agent.metadata[DELEGATED_BY] === "string") return true;
  if (typeof agent.metadata[COUNCIL_META.id] === "string" || typeof agent.metadata[SWARM_META.id] === "string") return true;
  if (agent.metadata[RESTART_META]) return true;
  // Auto-Run pushes once for the whole plan; scheduled jobs and Someday runs (quota harvest) report through the digest.
  if (agent.metadata["faro.autorun"] || agent.metadata["faro.schedule"] || agent.metadata["faro.harvest"]) return true;
  // A swarm pushes once, when the whole of it is merged.
  if (agent.metadata["faro.hive"]) return true;
  const role = agent.metadata["faro.role"];
  return role === ROLE_COUNCIL || role === ROLE_COUNCIL_CHAIR || role === ROLE_SWARM;
}
