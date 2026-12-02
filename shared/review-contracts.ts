import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { agentFileOut, coNoteOut, depOut, hiddenOut, secretOut } from "./safety-contracts";
import { dataOut } from "./data-contracts";

/**
 * Cards, metadata and RPCs for review and PR care (Faro 1.12): evidence under an answer, hard
 * checks, the guided review, findings, the PR watch and Approve for me. Kept apart from
 * contracts.ts so the several features that grow it don't collide.
 */

// ── Evidence under a final answer ──────────────────────────────────────────────────────────────

export const proofSchema = z.object({
  kind: z.enum(["check", "command", "shots", "helper"]),
  label: z.string().max(120),
  ok: z.boolean(),
  exit: z.number().nullable(),
  result: z.string().max(80).nullable(),
});

/** What the card under a final answer is drawn from: `Evidence` plus the turn it belongs to. */
export const evidenceCard = z.object({
  at: z.string(),
  turnId: z.string().nullable(),
  edited: z.number(),
  ran: z.number(),
  proofs: z.array(proofSchema).max(6),
  verdict: z.enum(["verified", "failed", "stale", "commands", "none"]),
  notCovered: z.string().max(260).nullable(),
  sure: z.object({ level: z.enum(["sure", "unsure", "guess"]), text: z.string().max(240), need: z.string().max(220).nullable() }).nullable().optional(),
  claims: z.array(z.object({ text: z.string().max(220), why: z.string().max(240).nullable(), bad: z.boolean(), ask: z.string().max(320) })).max(3).optional(),
  plan: z.object({ followed: z.number(), total: z.number(), outside: z.array(z.string().max(200)).max(6) }).nullable().optional(),
});

// ── Hard checks (8.5a–c) ───────────────────────────────────────────────────────────────────────

const lineRef = z.object({ path: z.string(), line: z.number(), text: z.string() });

export const hardChecksOut = z.object({
  base: z.string().nullable(),
  files: z.number(),
  skipped: z.array(lineRef.extend({ kind: z.enum(["skip", "only"]), key: z.string(), kept: z.object({ reason: z.string(), at: z.string() }).nullable() })),
  tests: z.object({ deletedFiles: z.array(z.string()), removedAssertions: z.number(), removedTests: z.number(), loosened: z.array(lineRef) }),
  ci: z.object({ touched: z.array(z.string()), weakened: z.array(lineRef.extend({ why: z.string() })) }),
  duplicates: z.array(z.object({ name: z.string(), path: z.string(), other: z.string() })),
  blind: z.array(z.string()),
  at: z.string(),
  // Faro 1.13: safety checks. Optional, so a reader that doesn't know them still parses an answer.
  /** False when Settings → Safety turned the holds off: secrets, hidden characters and lookalike packages are listed but don't hold the merge. */
  safetyHolds: z.boolean().optional(),
  secrets: z.array(secretOut).optional(),
  hidden: z.array(hiddenOut).optional(),
  deps: z.array(depOut).optional(),
  agentFiles: z.array(agentFileOut).optional(),
  coChange: z.array(coNoteOut).optional(),
  // Faro 1.17: data at risk. Optional for the same reason.
  /** False when Settings turned the data holds off: the findings are listed but don't hold the merge. */
  dataHolds: z.boolean().optional(),
  data: z.array(dataOut).optional(),
});

/** Every hard check of the folder's branch, read from git on the daemon. No model. */
export const hardChecksRpc = defineRpc({
  name: "faro.review.hard-checks",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: hardChecksOut,
});

/** Keep a skipped test as it is, with your reason (it goes to the PR as a comment), or let the hold back on. */
export const keepSkipped = defineRpc({
  name: "faro.review.keep-skip",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), key: z.string().min(1).max(600), reason: z.string().max(400).optional(), undo: z.boolean().optional() }),
  output: z.object({ message: z.string(), commented: z.boolean() }),
});

// ── Pull request: per-item Fix, Look after this PR, Waiting on…, merge ─────────────────────────

export const careModeSchema = z.enum(["react", "context", "ignore"]);
export const careSettingsSchema = z.object({
  modes: z.object({ ci: careModeSchema, review: careModeSchema, timer: careModeSchema }),
  timerMin: z.number(),
  autoMerge: z.boolean(),
  archiveOnMerge: z.boolean(),
});
export const careView = z.object({
  agentId: z.string(),
  settings: careSettingsSchema,
  /** Merged by the watch or by you: only the archive grace period is left. */
  merged: z.boolean(),
  archiveAt: z.string().nullable(),
  /** Why Merge when ready is holding off, in words (a skipped test, a conflict…). */
  held: z.string().nullable(),
  checkedAt: z.string().nullable(),
});

/** The branch's PR with each failing check and review comment on its own, and the care it is under. */
export const prFull = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  pr: z
    .object({
      number: z.number(),
      url: z.string(),
      title: z.string(),
      state: z.string(),
      draft: z.boolean(),
      mergeable: z.string(),
      review: z.string().nullable(),
      branch: z.string(),
      head: z.string(),
    })
    .nullable(),
  checks: z.object({ passing: z.number(), failing: z.number(), pending: z.number(), failed: z.array(z.string()) }),
  threads: z.array(z.object({ id: z.string().optional(), path: z.string(), line: z.number().nullable(), author: z.string(), body: z.string() })),
  watching: z.object({ attempts: z.number(), max: z.number() }).nullable(),
  failedChecks: z.array(z.object({ name: z.string(), workflow: z.string().nullable(), url: z.string().nullable(), excerpt: z.string().nullable() })),
  care: careView.nullable(),
  /** What holds the merge: skipped tests nobody decided about, and (1.13) secrets, hidden characters and lookalike packages nobody kept, and (1.17) data at risk. */
  hold: z.object({
    n: z.number(),
    items: z.array(z.string()),
    counts: z.object({ secrets: z.number(), hidden: z.number(), deps: z.number(), skipped: z.number(), data: z.number().optional() }).optional(),
  }),
});

export const readPrFull = defineRpc({
  name: "faro.pr.read",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional() }),
  output: prFull,
});

/** Fix one failing check, one review comment, or all of them as one message; queued for the end of the turn while the thread works. */
export const fixPr = defineRpc({
  name: "faro.pr.fix",
  input: z.object({
    cwd: z.string(),
    agentId: z.string(),
    /** Empty means everything that is open. */
    items: z.array(z.union([z.object({ kind: z.literal("check"), name: z.string().max(200) }), z.object({ kind: z.literal("thread"), key: z.string().max(300) })])).max(24),
  }),
  output: z.object({ message: z.string(), queued: z.boolean(), sent: z.number() }),
});

/** Squash-merge, held while a skipped test is undecided. `anyway` is your second tap; it leaves a line in the thread and on the PR. */
export const mergePrHeld = defineRpc({
  name: "faro.pr.merge",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), anyway: z.boolean().optional() }),
  output: z.object({ message: z.string(), merged: z.boolean() }),
});

/** Look after this PR: turn it on or off, set what each event does, merge when ready, archive on merge, look now. */
export const careAction = defineRpc({
  name: "faro.pr.care",
  input: z.object({
    cwd: z.string(),
    agentId: z.string().nullable().optional(),
    action: z.enum(["on", "off", "set", "check", "cancel-archive"]),
    modes: z.object({ ci: careModeSchema.optional(), review: careModeSchema.optional(), timer: careModeSchema.optional() }).optional(),
    timerMin: z.number().optional(),
    autoMerge: z.boolean().optional(),
    archiveOnMerge: z.boolean().optional(),
  }),
  output: z.object({ message: z.string(), care: careView.nullable() }),
});

/** A line in the thread about the PR: CI failed, a review landed, it merged, a skip was kept. Texts come from `code`, so each screen translates its own. */
export const PR_EVENT_KIND = "faro-pr-event";
export const prEventCard = z.object({
  at: z.string(),
  tone: z.enum(["ok", "bad", "note", "warn"]),
  code: z.string().max(40),
  vars: z.record(z.string(), z.union([z.string(), z.number()])),
  how: z.enum(["woke", "queued", "context", "asked", "you"]).nullable(),
});

/** The banner under a turn that ended with the thread waiting on a PR; live from `faro.prwait` on the agent. */
export const WAIT_KIND = "faro-prwait";
export const waitCard = z.object({ pr: z.number(), turnAt: z.string() });

// ── Reading marks (7.3) ────────────────────────────────────────────────────────────────────────

export const markSchema = z.object({ viewed: z.boolean(), changed: z.boolean(), opened: z.boolean() });

/** Which of these files you marked viewed, and which changed since, read against what is on disk now. */
export const reviewMarks = defineRpc({
  name: "faro.review.marks",
  input: z.object({ cwd: z.string(), paths: z.array(z.string().max(500)).max(120) }),
  output: z.object({ marks: z.record(z.string(), markSchema) }),
});

/** Mark a file viewed as it is now, take the mark back, or note that its diff was opened. */
export const reviewMark = defineRpc({
  name: "faro.review.mark",
  input: z.object({ cwd: z.string(), path: z.string().min(1).max(500), what: z.enum(["view", "unview", "open"]) }),
  output: z.object({ mark: markSchema }),
});

// ── Since I looked (8.2b) ──────────────────────────────────────────────────────────────────────

const changedFile = z.object({ path: z.string(), status: z.string(), additions: z.number(), deletions: z.number() });

/** You opened or left the Changes tab: what you saw becomes the point "Since I looked" compares with. */
export const reviewLook = defineRpc({
  name: "faro.review.look",
  input: z.object({ cwd: z.string(), phase: z.enum(["enter", "leave"]) }),
  output: z.object({ at: z.string().nullable() }),
});

/** Files changed since you last looked at this folder's Changes. */
export const reviewSince = defineRpc({
  name: "faro.review.since",
  input: z.object({ cwd: z.string() }),
  output: z.object({ at: z.string().nullable(), base: z.string().nullable(), files: z.array(changedFile), additions: z.number(), deletions: z.number() }),
});

export const reviewSinceDiff = defineRpc({
  name: "faro.review.since-diff",
  input: z.object({ cwd: z.string(), path: z.string().min(1).max(1000) }),
  output: z.object({ diff: z.string(), cut: z.boolean() }),
});

// ── Guided review and findings (7.1, 7.2) ──────────────────────────────────────────────────────

export const reviewStop = z.object({
  file: z.string(),
  line: z.number(),
  risk: z.number().min(0).max(2),
  title: z.string(),
  detail: z.string(),
  deeper: z.string().nullable(),
  helper: z.boolean(),
  /** Lines around the stop as "<number>\t<text>". */
  excerpt: z.array(z.string()).max(8),
});
export const reviewFinding = z.object({
  id: z.string(),
  file: z.string(),
  line: z.number().nullable(),
  severity: z.number().min(0).max(2),
  confidence: z.number(),
  title: z.string(),
  why: z.string(),
  state: z.enum(["open", "fixing", "fixed", "invalid"]),
  sha: z.string().nullable(),
});

/** The branch's review, as it stands: running, ready (and whether the branch moved since), or failed with the reviewer's own words. */
export const reviewRead = defineRpc({
  name: "faro.review.read",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    status: z.enum(["none", "running", "ready", "failed"]),
    by: z.string().nullable(),
    at: z.string().nullable(),
    stale: z.boolean(),
    error: z.string().nullable(),
    plain: z.string().nullable(),
    stops: z.array(reviewStop),
    findings: z.array(reviewFinding),
    order: z.array(z.object({ path: z.string(), group: z.enum(["start", "then", "folded"]) })),
  }),
});

/** Starts a reviewer from another vendor on the branch's diff. Only you start one: it costs a turn on another subscription. */
export const reviewStart = defineRpc({
  name: "faro.review.start",
  input: z.object({ cwd: z.string(), workspaceId: z.string(), agentId: z.string().nullable().optional(), again: z.boolean().optional() }),
  output: z.object({ message: z.string(), by: z.string() }),
});

/** Fix findings (queued for the end of the turn while the thread works), mark them not valid (they won't come back on this branch), or let them back in. */
export const reviewFindingAction = defineRpc({
  name: "faro.review.finding",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), ids: z.array(z.string().max(40)).max(24), action: z.enum(["fix", "invalid", "open"]) }),
  output: z.object({ message: z.string(), queued: z.boolean(), sent: z.number() }),
});

// ── Approve for me (7.8) ───────────────────────────────────────────────────────────────────────

/** The log card Approve for me adds to a thread; its lines are read live from `faro.approvals` on the agent. */
export const approvalsCard = z.object({ id: z.string(), at: z.string() });

/** Turn Approve for me on or off for one thread. It only turns on while Faro's setting allows it. */
export const approveSet = defineRpc({
  name: "faro.approve.set",
  input: z.object({ agentId: z.string(), on: z.boolean() }),
  output: z.object({ message: z.string(), on: z.boolean() }),
});

/** Turn it back on after it paused itself (three blocks in a row). */
export const approveResume = defineRpc({
  name: "faro.approve.resume",
  input: z.object({ agentId: z.string() }),
  output: z.object({ message: z.string() }),
});

// ── Plan assumptions (8.4d) ────────────────────────────────────────────────────────────────────

/** Mark a plan's assumption not true: the plan request is denied with "Not true: … Replan around it." */
export const assumptionNo = defineRpc({
  name: "faro.review.assumption",
  input: z.object({ agentId: z.string(), requestId: z.string().min(1).max(200), text: z.string().min(1).max(300) }),
  output: z.object({ message: z.string() }),
});
