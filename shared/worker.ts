/**
 * What a delegated agent claims at the end of its work, and what Faro saw for itself. Prose
 * between agents is the commonest way multi-agent work goes wrong ("DONE" with nothing changed),
 * so subagents end with a small JSON block and the daemon checks it against git and the check
 * before the parent reads it.
 */
import { compressCheckOutput } from "./compress";

export const WORKER_STATUSES = ["DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];
export type WorkerClaim = { status: WorkerStatus | null; files: string[]; check: string | null; checkPassed: boolean | null; blockers: string[] };
export type Verified = { status: WorkerStatus | "UNVERIFIED"; notes: string[] };

/** The line subagents are asked to end with. */
export const RESULT_BLOCK_HELP = [
  "End with one line, filled in:",
  'faro-result {"status":"DONE","files":["src/a.ts"],"check":"pnpm test","checkPassed":true,"blockers":[]}',
  "status is DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED. Faro checks it against git and the check.",
].join("\n");

/** The claim as that one line, for asking again or quoting it back. */
export const compactClaim = (c: WorkerClaim): string => 'faro-result ' + JSON.stringify({ status: c.status, files: c.files, check: c.check, checkPassed: c.checkPassed, blockers: c.blockers });

const statusOf = (v: unknown): WorkerStatus | null => {
  const s = typeof v === "string" ? v.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") : "";
  return (WORKER_STATUSES as readonly string[]).includes(s) ? (s as WorkerStatus) : null;
};

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, 200) : []);

/** One JSON claim, or null when the text isn't JSON. */
function claimOf(json: string): WorkerClaim | null {
  try {
    const d = JSON.parse(json) as Record<string, unknown>;
    return {
      status: statusOf(d.status),
      files: listOf(d.files),
      check: typeof d.check === "string" && d.check.trim() ? d.check.trim().slice(0, 300) : null,
      checkPassed: typeof d.checkPassed === "boolean" ? d.checkPassed : null,
      blockers: listOf(d.blockers).slice(0, 10),
    };
  } catch {
    return null;
  }
}

/** The claim in an answer: a one-line faro-result, else the old fenced block, else a "Status: X" line. */
export function parseWorkerResult(text: string | null | undefined): WorkerClaim | null {
  if (!text) return null;
  // The one-line form first: it is what Faro asks for, and the fenced form is still read for older agents.
  const inline = /(?:^|\n)\s*`?faro-result`?\s*(\{[^\n]*\})/i.exec(text);
  let claim = inline ? claimOf(inline[1]!) : null;
  if (!claim?.status) {
    const block = /```faro-result[^\S\r\n]*(?:\r?\n)?([\s\S]*?)```/i.exec(text);
    const fenced = block ? claimOf(block[1]!) : null;
    if (fenced?.status) claim = fenced;
  }
  if (claim?.status) return claim;
  const line = /(?:^|\n)\s*\**status\**\s*[:=-]\s*\**\s*(DONE_WITH_CONCERNS|DONE WITH CONCERNS|NEEDS_CONTEXT|NEEDS CONTEXT|BLOCKED|DONE)\b/i.exec(text);
  if (!line) return claim;
  // A malformed block can still carry files, a check or blockers: keep them with the prose status.
  return { status: statusOf(line[1]), files: claim?.files ?? [], check: claim?.check ?? null, checkPassed: claim?.checkPassed ?? null, blockers: claim?.blockers ?? [] };
}

const WRITES = new Set(["build", "debug", "ui", "quick"]);

/** A check excerpt longer than this is handed on as counts, failing tests and their assertions. */
export const EXCERPT_MAX = 1600;

/** The check's excerpt as the parent should read it: unchanged when short, structured when long. */
export function handoverExcerpt(excerpt: string, max = EXCERPT_MAX): string {
  if (excerpt.length <= max) return excerpt;
  return compressCheckOutput(excerpt, { maxChars: max }).text;
}

/**
 * The status the parent should trust. `changed`: files git shows changed since the agent began
 * (dirty or committed). `check`: Faro's own run, when it ran one.
 */
export function verifyClaim(claim: WorkerClaim | null, kind: string | null, changed: readonly string[], check: { ok: boolean; excerpt: string } | null): Verified {
  const notes: string[] = [];
  if (!claim?.status) {
    notes.push("It ended without a status block.");
    if (check && !check.ok) notes.push(`Faro ran the check: it fails.\n${handoverExcerpt(check.excerpt)}`);
    return { status: "UNVERIFIED", notes };
  }
  let status: Verified["status"] = claim.status;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const actual = [...new Set(changed.map(norm))];
  const listed = [...new Set(claim.files.map(norm))];
  const covers = (f: string, a: string) => a === f || a.endsWith(`/${f}`) || a.startsWith(f.endsWith("/") ? f : `${f}/`);
  // Other agents can work in the same folder, and git can't tell whose a change is. When it lists
  // its files, only those count as its work: a child that did nothing doesn't pass on a sibling's.
  const own = listed.length ? actual.filter((a) => listed.some((f) => covers(f, a))) : actual;
  if (claim.status === "DONE" && kind && WRITES.has(kind) && own.length === 0) {
    status = "UNVERIFIED";
    notes.push(listed.length && actual.length ? "It says DONE but none of the files it lists changed." : "It says DONE but git shows no file changed.");
  }
  const phantom = listed.filter((f) => !actual.some((a) => covers(f, a)));
  if (phantom.length && own.length) notes.push(`It lists ${phantom.slice(0, 5).join(", ")} but git shows no change there.`);
  const unlisted = actual.filter((a) => !listed.some((f) => covers(f, a)));
  if (listed.length && unlisted.length) notes.push(`Also changed in the folder, not listed (its own or another agent's): ${unlisted.slice(0, 5).join(", ")}${unlisted.length > 5 ? "…" : ""}.`);
  if (check) {
    if (!check.ok) {
      if (status === "DONE") status = "DONE_WITH_CONCERNS";
      notes.push(`Faro ran the check: it fails.${claim.checkPassed ? " (It said it passed.)" : ""}\n${handoverExcerpt(check.excerpt)}`);
    } else notes.push("Faro ran the check: it passes.");
  } else if (claim.status === "DONE" && claim.checkPassed !== true && kind && WRITES.has(kind)) notes.push("It doesn't say the check passed.");
  return { status, notes };
}
