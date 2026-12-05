/**
 * The Review panel's pure logic, so it can be tested without React or the plugin SDK: reading a unified
 * diff into rows with their line numbers, the messages a batch of line comments and pstack findings
 * become, the "Held:" refusal of a merge, which actions the PR strip offers, and the list of suggested rules.
 */

// ── Words ─────────────────────────────────────────────────────────────────────────────────────

/** Cuts `text` to `max` characters, ending in an ellipsis when it was longer. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+$/g, "");
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1)).replace(/\s+$/g, "")}…`;
}

/** What went wrong, in words, from whatever an RPC or a send threw. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return raw.trim() || "Something went wrong.";
}

/** The refusal Merge raises while a skipped test (or a secret, a lookalike package…) is undecided. */
export const HELD_PREFIX = "Held:";

/**
 * The hold's own words ("Held: 1 skipped test: a.test.js:3. Unskip and fix it…") when `message` is a
 * refusal of that kind, else null. The host may put its own words in front ("Plugin RPC failed: Held: …"),
 * so a prefix that ends in a colon is allowed; "Held:" in the middle of another sentence is not a hold.
 */
export function heldText(message: string): string | null {
  const text = message.trim();
  const at = text.indexOf(HELD_PREFIX);
  if (at < 0) return null;
  const before = text.slice(0, at);
  if (before !== "" && !/:\s*$/.test(before) && !/\n\s*$/.test(before)) return null;
  return text.slice(at);
}

// ── The PR strip ──────────────────────────────────────────────────────────────────────────────

export type StripPr = { number: number; url: string; title: string; state: string; draft: boolean; mergeable: string; review: string | null };
export type StripCare = { settings: { autoMerge: boolean }; merged: boolean; held: string | null } | null;
export type StripFacts = { available: boolean; reason: string | null; pr: StripPr | null; checks: { passing: number; failing: number; pending: number }; threads: number; care: StripCare };

export type PrPhase = "open" | "merged" | "closed";
export const prPhase = (state: string): PrPhase => (state.toUpperCase() === "MERGED" ? "merged" : state.toUpperCase() === "CLOSED" ? "closed" : "open");

export type PrFact = "draft" | "merged" | "closed" | "approved" | "changes" | "required" | "conflicts";

/** What the strip says about the PR besides its title: a state that is not the plain "open", the review's verdict and a conflict. Words are the screen's, so each is an id. */
export function prFacts(pr: Pick<StripPr, "state" | "draft" | "mergeable" | "review">): PrFact[] {
  const phase = prPhase(pr.state);
  const out: PrFact[] = phase === "open" ? (pr.draft ? ["draft"] : []) : [phase];
  if (phase === "open") {
    const review = (pr.review ?? "").toUpperCase();
    if (review === "APPROVED") out.push("approved");
    else if (review === "CHANGES_REQUESTED") out.push("changes");
    else if (review === "REVIEW_REQUIRED") out.push("required");
    if (pr.mergeable.toUpperCase() === "CONFLICTING") out.push("conflicts");
  }
  return out;
}

/** What the strip offers for this PR: Fix when something fails or a comment is open, Merge on an open PR that isn't a draft, the toggles while an agent is there. */
export function stripActions(strip: StripFacts, hasAgent: boolean): { fix: boolean; merge: boolean; toggles: boolean } {
  const pr = strip.pr;
  if (!strip.available || !pr || prPhase(pr.state) !== "open") return { fix: false, merge: false, toggles: false };
  return {
    fix: hasAgent && (strip.checks.failing > 0 || strip.threads > 0),
    merge: !pr.draft,
    // The care watch is one watch: with no agent to wake it can still be turned off, but not on.
    toggles: hasAgent || strip.care !== null,
  };
}

/** The arguments of the Auto-fix toggle: on starts the watch (CI and review comments wake the agent), off stops it. */
export function autoFixCall(on: boolean): { action: "on" | "off"; modes?: { ci: "react"; review: "react" } } {
  return on ? { action: "on", modes: { ci: "react", review: "react" } } : { action: "off" };
}

/**
 * The arguments of the Merge when ready toggle. With the watch running it is a setting; without it the
 * watch is what merges, so turning the switch on starts it (with the same modes as Auto-fix) already set.
 */
export function mergeWhenReadyCall(care: StripCare, on: boolean): { action: "on" | "set"; autoMerge: boolean; modes?: { ci: "react"; review: "react" } } {
  return care ? { action: "set", autoMerge: on } : { action: "on", autoMerge: on, modes: { ci: "react", review: "react" } };
}

// ── Reading a unified diff ────────────────────────────────────────────────────────────────────

export type CodeRow = { kind: "ctx" | "add" | "del"; text: string; oldNo: number | null; newNo: number | null };
export type DiffRow = { kind: "hunk"; text: string } | { kind: "note"; text: string } | CodeRow;

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const FILE_HEADER = /^(index |--- |\+\+\+ |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files )/;

/**
 * A unified diff as rows. Code rows carry the line numbers of both sides (a removed line has only the
 * old one, an added line only the new one). `diff --git` and the other file headers are dropped, a
 * `@@` line is a hunk row, and anything else outside a hunk ("(binary or empty)") is a note. The
 * daemon shows an untracked file as bare "+line" rows with no header at all; those number from 1.
 */
export function parseDiff(diff: string): DiffRow[] {
  const lines = diff.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (!lines.length) return [];

  const bare = !lines[0]!.startsWith("diff --git ") && !lines.some((l) => l.startsWith("@@")) && lines.every((l) => l.startsWith("+"));
  if (bare) return lines.map((l, i) => ({ kind: "add", text: l.slice(1), oldNo: null, newNo: i + 1 }));

  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) {
      if (line.trim() && !FILE_HEADER.test(line)) rows.push({ kind: "note", text: line });
      continue;
    }
    const mark = line[0];
    if (mark === "+") rows.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    else if (mark === "-") rows.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    else if (mark === " " || line === "") rows.push({ kind: "ctx", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
    else if (mark === "\\") continue; // "\ No newline at end of file"
    else rows.push({ kind: "note", text: line });
  }
  return rows;
}

export type Side = "new" | "old";
export type Target = { side: Side; line: number };

/** The line a comment on this row is about: the new side's line, or the old one for a removed line. Null for rows nobody comments on. */
export function targetOf(row: DiffRow): Target | null {
  if (row.kind === "add" || row.kind === "ctx") return row.newNo === null ? null : { side: "new", line: row.newNo };
  if (row.kind === "del") return row.oldNo === null ? null : { side: "old", line: row.oldNo };
  return null;
}

export const targetKey = (target: Target): string => `${target.side}:${target.line}`;

// ── Line comments, batched ────────────────────────────────────────────────────────────────────

export type ReviewComment = { id: string; path: string; side: Side; line: number; text: string; /** The code line it is about, for the message; may be "". */ code: string };

/** What one batch holds. The tab's saved state caps it too, and a saved batch over the cap reads back as empty. */
export const MAX_COMMENTS = 200;

/** The batch with this comment added, or null when it is full: refused, never saved. */
export function withComment(list: readonly ReviewComment[], comment: ReviewComment): ReviewComment[] | null {
  return list.length >= MAX_COMMENTS ? null : [...list, comment];
}

/** Files in the order their first comment came, lines ascending (the new side before the old at one number). */
export function sortComments(comments: readonly ReviewComment[]): ReviewComment[] {
  const order = new Map<string, number>();
  for (const c of comments) if (!order.has(c.path)) order.set(c.path, order.size);
  return [...comments].sort((a, b) => order.get(a.path)! - order.get(b.path)! || a.line - b.line || (a.side === b.side ? 0 : a.side === "new" ? -1 : 1));
}

/** The one message a batch becomes: a short header, then `- path:line — comment` per item with the code line quoted under it. */
export function commentsMessage(comments: readonly ReviewComment[]): string {
  const items = sortComments(comments).map((c) => {
    const where = `${c.path}:${c.line}${c.side === "old" ? " (removed line)" : ""}`;
    const lines = [`- ${where} — ${c.text.trim().replace(/\r?\n/g, "\n  ")}`];
    const code = clip(c.code.trim(), 200);
    if (code) lines.push(`  > ${code}`);
    return lines.join("\n");
  });
  return [`Review comments on the changes (${items.length}):`, "", ...items].join("\n");
}

// ── pstack findings ───────────────────────────────────────────────────────────────────────────

export type FindingLike = {
  id: string;
  title: string;
  command: string;
  expected: string;
  observed: string;
  files?: readonly string[];
  /** pstack re-ran its command and the failure held. Only an explicit false is worded as unproven. */
  verified?: boolean;
};

const reproduced = (f: Pick<FindingLike, "verified">): boolean => f.verified !== false;

/** "src/a.ts:12" or "src/a.ts:12-18" as a path and a line; a bare path has no line. */
export function parseCite(cite: string): { path: string; line: number | null } {
  const m = /^(.*?):(\d+)(?:[-–]\d+)?(?::\d+)?$/.exec(cite.trim());
  return m && m[1] ? { path: m[1], line: Number(m[2]) } : { path: cite.trim(), line: null };
}

/** Where a finding points, as the first file it cites with its line: "src/a.ts:12", or null when it cites none. */
export function findingWhere(f: Pick<FindingLike, "files">): string | null {
  const first = f.files?.find((x) => x.trim());
  if (!first) return null;
  const { path, line } = parseCite(first);
  return line === null ? path : `${path}:${line}`;
}

const fence = (text: string): string => text.replace(/```/g, "'''");

function findingBlock(f: FindingLike, n: number, tag: boolean): string {
  const cites = (f.files ?? []).map((x) => x.trim()).filter(Boolean);
  const shown = cites.slice(0, 5).join(", ") + (cites.length > 5 ? ` (+${cites.length - 5})` : "");
  const lines = [`${n}. ${clip(f.title.trim(), 200) || "Untitled finding"}${shown ? ` — ${shown}` : ""}`];
  if (tag) lines.push(reproduced(f) ? "   Reproduced when re-run." : "   Not reproduced, check before fixing.");
  const command = clip(f.command.trim(), 300);
  if (command) lines.push(`   Reproduce: \`${command.replace(/`/g, "'")}\``);
  const expected = clip(f.expected.trim(), 300);
  if (expected) lines.push(`   Expected: ${expected.replace(/\r?\n/g, " ")}`);
  const observed = clip(f.observed.trim(), 600);
  if (observed) lines.push("   Observed:", "   ```text", ...fence(observed).split(/\r?\n/).map((l) => `   ${l}`), "   ```");
  return lines.join("\n");
}

/**
 * One message for one finding or all of them: where each points and how to reproduce it, trimmed. It says per finding
 * whether it reproduced: an unproven one is never sent as if it had.
 */
export function findingsMessage(findings: readonly FindingLike[]): string {
  const n = findings.length;
  const proven = findings.filter(reproduced).length;
  const issues = n === 1 ? "an issue" : `${n} issues`;
  const it = n === 1 ? "it" : "each";
  const head =
    proven === n
      ? `pstack found ${issues} in the working diff, and ${it} reproduced when re-run. Please fix ${n === 1 ? "it" : "them"}:`
      : proven === 0
        ? `pstack found ${issues} in the working diff, but ${n === 1 ? "it did not reproduce" : "none reproduced"} when re-run. Check ${it} before fixing:`
        : `pstack found ${issues} in the working diff: ${proven} reproduced when re-run, ${n - proven} did not. Each is marked below. Fix the ones that reproduced; check the others before fixing:`;
  return [head, "", ...findings.map((f, i) => findingBlock(f, i + 1, proven !== n))].join("\n");
}

// ── Suggested rules ───────────────────────────────────────────────────────────────────────────

/** What the panel needs of a suggested rule (`faro.memory.suggestions`): its key, its project, its words, and in how many threads it was seen. */
export type RuleLike = { key: string; project: string; text: string; threads?: number };

/** The list without the suggestion that was added or dismissed; the same list when the key isn't in it. */
export function withoutRule<T extends Pick<RuleLike, "key">>(items: readonly T[], key: string): T[] {
  return items.some((x) => x.key === key) ? items.filter((x) => x.key !== key) : [...items];
}

/** How many threads a suggestion was seen in, for "seen in N threads"; null when it carries no count. */
export function ruleThreads(item: Pick<RuleLike, "threads">): number | null {
  const n = item.threads;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

// ── Changed files ─────────────────────────────────────────────────────────────────────────────

export type ChangedFile = { path: string; status: string; additions: number; deletions: number };
export type Source = "work" | "turn";

const sig = (files: readonly ChangedFile[]) => files.map((f) => `${f.path}\0${f.additions}\0${f.deletions}`).join("\n");

/**
 * Which list to show first and whether to offer the other: the uncommitted changes win when there are
 * any, the agent's last turn otherwise; the choice only appears when the two lists really differ (a
 * commit in between makes them differ).
 */
export function pickSource(work: readonly ChangedFile[], turn: readonly ChangedFile[], picked: Source | null): { source: Source; toggle: boolean } {
  const toggle = work.length > 0 && turn.length > 0 && sig(work) !== sig(turn);
  if (toggle && picked) return { source: picked, toggle };
  return { source: work.length > 0 || turn.length === 0 ? "work" : "turn", toggle };
}

/** The one-letter status git gives a file, as a letter to show (R and C lose their score). */
export const statusLetter = (status: string): string => (status.trim()[0] ?? "M").toUpperCase();
