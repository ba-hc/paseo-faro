/**
 * What a delegated agent claims at the end of its work, and what Faro saw for itself. Prose
 * between agents is the commonest way multi-agent work goes wrong ("DONE" with nothing changed),
 * so subagents end with a small JSON block and the daemon checks it against git and the check
 * before the parent reads it.
 */

export const WORKER_STATUSES = ["DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];
export type WorkerClaim = { status: WorkerStatus | null; files: string[]; check: string | null; checkPassed: boolean | null; blockers: string[] };
export type Verified = { status: WorkerStatus | "UNVERIFIED"; notes: string[] };

/** The block subagents are asked to end with. */
export const RESULT_BLOCK_HELP = [
  "End with this block, filled in (JSON):",
  "```faro-result",
  '{"status": "DONE", "files": ["src/a.ts"], "check": "pnpm test", "checkPassed": true, "blockers": []}',
  "```",
  "status is DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED. Faro checks it against git and the check.",
].join("\n");

const statusOf = (v: unknown): WorkerStatus | null => {
  const s = typeof v === "string" ? v.trim().toUpperCase().replace(/[\s-]+/g, "_") : "";
  return (WORKER_STATUSES as readonly string[]).includes(s) ? (s as WorkerStatus) : null;
};

/** The claim in an answer: the faro-result block, else a "Status: X" line. */
export function parseWorkerResult(text: string | null | undefined): WorkerClaim | null {
  if (!text) return null;
  const block = /```faro-result\s*\n([\s\S]*?)```/i.exec(text);
  if (block) {
    try {
      const d = JSON.parse(block[1]!) as Record<string, unknown>;
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, 200) : []);
      return {
        status: statusOf(d.status),
        files: list(d.files),
        check: typeof d.check === "string" && d.check.trim() ? d.check.trim().slice(0, 300) : null,
        checkPassed: typeof d.checkPassed === "boolean" ? d.checkPassed : null,
        blockers: list(d.blockers).slice(0, 10),
      };
    } catch {
      // Fall through to the prose line.
    }
  }
  const line = /(?:^|\n)\s*\**status\**\s*[:=-]\s*\**\s*(DONE_WITH_CONCERNS|DONE WITH CONCERNS|NEEDS_CONTEXT|NEEDS CONTEXT|BLOCKED|DONE)\b/i.exec(text);
  return line ? { status: statusOf(line[1]), files: [], check: null, checkPassed: null, blockers: [] } : null;
}

const WRITES = new Set(["build", "debug", "ui", "quick"]);

/**
 * The status the parent should trust. `changed`: files git shows changed since the agent began
 * (dirty or committed). `check`: Faro's own run, when it ran one.
 */
export function verifyClaim(claim: WorkerClaim | null, kind: string | null, changed: readonly string[], check: { ok: boolean; excerpt: string } | null): Verified {
  const notes: string[] = [];
  if (!claim?.status) {
    notes.push("It ended without a status block.");
    if (check && !check.ok) notes.push(`Faro ran the check: it fails.\n${check.excerpt}`);
    return { status: "UNVERIFIED", notes };
  }
  let status: Verified["status"] = claim.status;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const actual = new Set(changed.map(norm));
  if (claim.status === "DONE" && kind && WRITES.has(kind) && actual.size === 0) {
    status = "UNVERIFIED";
    notes.push("It says DONE but git shows no file changed.");
  }
  const phantom = claim.files.map(norm).filter((f) => !actual.has(f) && ![...actual].some((a) => a.endsWith(`/${f}`)));
  if (phantom.length && actual.size) notes.push(`It lists ${phantom.slice(0, 5).join(", ")} but git shows no change there.`);
  const unlisted = [...actual].filter((a) => !claim.files.map(norm).some((f) => a === f || a.endsWith(`/${f}`)));
  if (claim.files.length && unlisted.length) notes.push(`Also changed, not listed: ${unlisted.slice(0, 5).join(", ")}${unlisted.length > 5 ? "…" : ""}.`);
  if (check) {
    if (!check.ok) {
      if (status === "DONE") status = "DONE_WITH_CONCERNS";
      notes.push(`Faro ran the check: it fails.${claim.checkPassed ? " (It said it passed.)" : ""}\n${check.excerpt}`);
    } else notes.push("Faro ran the check: it passes.");
  } else if (claim.status === "DONE" && claim.checkPassed !== true && kind && WRITES.has(kind)) notes.push("It doesn't say the check passed.");
  return { status, notes };
}
