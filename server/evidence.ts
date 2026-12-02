/**
 * The daemon's side of "Evidence under each final answer": after a turn that changed files, read
 * the turn's own timeline (the shell commands and their exit codes, never the answer's claims),
 * keep the result on the agent for Mission, the inbox and pushes, and put one quiet card after
 * the answer. No model is called.
 */
import type { PaseoApi } from "./paseo";
import { EVIDENCE_META, EVIDENCE_KIND, buildEvidence, notCoveredOf, type Evidence, type Run } from "../shared/evidence";
import { relPath } from "../shared/hardchecks";
import { claimsOf, planFollow, sureOf } from "../shared/proof";
import { driftOf, readPlan } from "./actions";
import type { TurnEntry } from "./turns";

/** A tool result as text, whatever shape the provider gave it. */
function textOf(value: unknown, max = 4000): string {
  if (typeof value === "string") return value.slice(0, max);
  if (value == null) return "";
  try {
    return JSON.stringify(value).slice(0, max);
  } catch {
    return "";
  }
}

const HELPER = /Faro verified:\s*(DONE_WITH_CONCERNS|DONE|NEEDS_CONTEXT|BLOCKED|UNVERIFIED)\b/i;
/** A command that takes a screenshot (not one that only mentions the word, like a commit message). */
const SHOT = /(?:\bplaywright\s+screenshot\b|--screenshot\b|\.faro\/shots\/|\bshot-scraper\b|\bpuppeteer\b.*\bscreenshot\b)/i;

/**
 * What a turn did, in order: the files it edited and the shell commands it ran, each marked with
 * whether it ran after the last edit (a check that passed before the final edit proves nothing
 * about it). Subagent results Faro checked and screenshots come along as extras.
 */
export function evidenceOf(entries: readonly TurnEntry[], now = new Date().toISOString(), ctx: { cwd?: string | null; plan?: string | null } = {}): Evidence | null {
  const files = new Set<string>();
  let todos: Array<{ text?: string; status?: string; completed?: boolean }> | null = null;
  const raw: Array<{ command: string; ok: boolean; exit: number | null; output: string; index: number }> = [];
  const helpers: Array<{ label: string; holds: boolean }> = [];
  let shots = false;
  let lastEdit = -1;
  let text: string | null = null;
  entries.forEach(({ item }, index) => {
    if (item.type === "assistant_message" && item.text?.trim()) text = item.text.trim();
    if (item.type === "todo" && Array.isArray((item as { items?: unknown }).items)) todos = (item as unknown as { items: Array<{ text?: string; status?: string; completed?: boolean }> }).items;
    if (item.type !== "tool_call" || !item.detail) return;
    const d = item.detail as Record<string, unknown> & { type?: string };
    const failed = item.status === "failed";
    if ((d.type === "edit" || d.type === "write") && typeof d.filePath === "string" && !failed) {
      files.add(d.filePath.replace(/\\/g, "/"));
      lastEdit = index;
    } else if (d.type === "shell" && typeof d.command === "string") {
      if (item.status === "running") return;
      const exit = typeof d.exitCode === "number" ? d.exitCode : null;
      raw.push({ command: d.command, ok: !failed && (exit === null || exit === 0), exit, output: textOf(d.output), index });
      if (!failed && SHOT.test(d.command)) shots = true;
    } else if (d.type === "unknown") {
      const m = HELPER.exec(textOf(d.output));
      if (m) {
        const status = m[1]!.toUpperCase();
        helpers.push({ label: "Faro checked a helper's claim", holds: status === "DONE" });
      }
    }
  });
  const runs: Run[] = raw.map((r) => ({ command: r.command, ok: r.ok, exit: r.exit, output: r.output, afterEdit: r.index > lastEdit }));
  // Paths the way the repo knows them, so a claim about "six schemas" can be set against what changed.
  const changed = [...files].map((p) => (ctx.cwd ? relPath(p, ctx.cwd) : p));
  const outside = todos && ctx.plan ? (driftOf(changed, ctx.plan)?.unplanned ?? []) : [];
  return buildEvidence({
    edited: files.size,
    runs,
    extras: { shots, helpers: helpers.slice(0, 2) },
    notCovered: notCoveredOf(text),
    at: now,
    sure: sureOf(text),
    claims: claimsOf(text, changed),
    plan: planFollow(todos, outside),
  });
}

/**
 * Keeps the evidence on the agent and, when cards are on, appends the strip after the answer.
 * A turn that changed no files writes nothing: a chat-only turn has nothing to prove.
 */
export async function recordEvidence(
  paseo: PaseoApi,
  agent: { id: string; background: boolean },
  turnId: string | null,
  entries: readonly TurnEntry[],
  cards: boolean,
): Promise<Evidence | null> {
  if (agent.background) return null;
  const plan = (agent as { cwd?: string | null }).cwd ? await readPlan((agent as { cwd?: string | null }).cwd!).catch(() => null) : null;
  const evidence = evidenceOf(entries, new Date().toISOString(), { cwd: (agent as { cwd?: string | null }).cwd ?? null, plan });
  const ref = paseo.agents.ref(agent.id);
  if (!evidence) return null;
  await ref.setMetadata({ [EVIDENCE_META]: evidence as unknown as Record<string, never> });
  if (!cards) return evidence;
  await ref.timeline.append({
    type: "plugin",
    id: `evidence-${turnId ?? evidence.at}`,
    kind: EVIDENCE_KIND,
    version: 1,
    data: { at: evidence.at, turnId, edited: evidence.edited, ran: evidence.ran, proofs: evidence.proofs, verdict: evidence.verdict, notCovered: evidence.notCovered, sure: evidence.sure ?? null, claims: evidence.claims ?? [], plan: evidence.plan ?? null },
  });
  return evidence;
}
