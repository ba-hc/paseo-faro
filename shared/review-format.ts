/**
 * Reproduced-only review (2.0). A reviewer's opinion is cheap and its false positives cost the lead's
 * context and a fix round, so an orchestrator's review delegates are asked for findings that carry a
 * command, the daemon runs each command, and only the ones that fail reach the lead (research: a
 * finding counts when something reproduces it, the validator is deterministic, not a second opinion).
 * This file is the pure half: the brief block, the split into reproduced and dropped, and the text the
 * lead reads. Running the commands (trust, timeout) is server/fleet.ts, with `verifyReviewRepro`.
 */

/** Set on a review delegate that was asked for this format: only those are filtered when they finish. */
export const REVIEW_FORMAT_META = "faro.review.format";
export const REVIEW_FORMAT_VALUE = "repro";

/** The most findings a reviewer is asked for. */
export const REVIEW_MAX_FINDINGS = 8;

export const REVIEW_FORMAT = [
  `Reply format. Read-only: change nothing. At most ${REVIEW_MAX_FINDINGS} findings. End with ONE json array in a fenced block, one object per finding: {"file":"src/a.ts","line":12,"sev":"high","repro_cmd":"node --test tests/a.test.mjs","fix":"one-line fix"} (sev: high, medium or low).`,
  "repro_cmd: one plain test or type-check command (node --test, npm test, pytest, vitest run, tsc --noEmit, cargo test, go test; no pipes, chaining or paths outside the project) that FAILS now because of the bug and should pass once it is fixed. Faro re-runs it: a finding whose command passes, or that has none, is dropped before the lead sees it. Leave out what you can't show failing.",
].join("\n");

/** The brief with the format appended once. */
export function withReviewFormat(task: string): string {
  return task.includes(REVIEW_FORMAT) ? task : `${task.trimEnd()}\n\n${REVIEW_FORMAT}`;
}

/** What the split needs of a finding: the shape `parseStructuredReview` and `verifyReviewRepro` give. */
export type ReviewFinding = {
  file: string;
  line?: number;
  sev: string;
  fix: string;
  repro_cmd?: string;
  /** True when the command failed (the problem shows), false when it passed, null when it wasn't run. */
  proven?: boolean | null;
  reason?: string;
  proof?: string;
};

/** Findings whose command failed, and the rest. Only a failing command is evidence. */
export function reproducedOnly<T extends ReviewFinding>(findings: readonly T[]): { reproduced: T[]; dropped: T[] } {
  const reproduced: T[] = [];
  const dropped: T[] = [];
  for (const f of findings) (f.proven === true ? reproduced : dropped).push(f);
  return { reproduced, dropped };
}

/** Why a finding was dropped, in the words the lead reads. */
function dropReason(f: ReviewFinding): string {
  if (f.proven === false) return "passed when run";
  const why = f.reason ?? "";
  if (/no repro command/i.test(why)) return "no failing command";
  if (/^refused/i.test(why)) return "command not allowed";
  if (/^not run/i.test(why)) return "not run";
  return "command could not be run";
}

/** "2 without a failing command, 1 passed when run", most common first. */
export function dropSummary(dropped: readonly ReviewFinding[]): string {
  const counts = new Map<string, number>();
  for (const f of dropped) counts.set(dropReason(f), (counts.get(dropReason(f)) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([why, n]) => `${n} ${why}`)
    .join(", ");
}

const PROOF_CHARS = 240;
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * What the lead reads once the commands ran: the reproduced findings in full (file:line, command, a
 * short proof, the fix) and one line counting the rest, which are not shown.
 */
export function formatReproduced(reproduced: readonly ReviewFinding[], dropped: readonly ReviewFinding[]): string {
  const total = reproduced.length + dropped.length;
  const lines: string[] = [];
  const gone = dropped.length ? ` ${dropped.length} dropped, not shown (${dropSummary(dropped)}).` : "";
  if (!reproduced.length) {
    lines.push(`Faro re-ran the commands of ${total} finding${total === 1 ? "" : "s"}: none reproduced.${gone} Nothing to fix from this review.`);
    return lines.join("\n");
  }
  lines.push(`Faro re-ran each finding's command: ${reproduced.length} reproduced.${gone}`);
  reproduced.forEach((f, i) => {
    lines.push(`${i + 1}. [${f.sev}] ${f.file}${f.line ? `:${f.line}` : ""}: ${oneLine(f.fix || "(no fix given)", 300)}`);
    lines.push(`   repro: ${oneLine(f.repro_cmd ?? "", 200)} (${oneLine(f.reason ?? "fails", 80)})`);
    if (f.proof) lines.push(`   ${oneLine(f.proof, PROOF_CHARS)}`);
  });
  return lines.join("\n");
}
