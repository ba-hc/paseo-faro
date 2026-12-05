import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * RPCs and cards for PR care (Faro 1.12): the pull request's state, Fix, Merge when ready and the watch.
 * Kept apart from contracts.ts so the several features that grow it don't collide.
 */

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

/**
 * The PR strip's read: what a one-line strip shows (number, state, checks, open comments, whether anyone looks after it) without the
 * panel's weight (no failing job logs, no hard checks), so a strip can ask often. `pr` is null when the branch has no PR; `available`
 * is false (with `reason`) when the GitHub CLI is missing or not signed in.
 */
export const prStrip = defineRpc({
  name: "faro.pr.strip",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    pr: z.object({ number: z.number(), url: z.string(), title: z.string(), state: z.string(), draft: z.boolean(), mergeable: z.string(), review: z.string().nullable() }).nullable(),
    checks: z.object({ passing: z.number(), failing: z.number(), pending: z.number() }),
    /** Unresolved review comments. */
    threads: z.number(),
    /** The care this PR is under: `care.settings.autoMerge` is Merge when ready. Null when nobody looks after it. */
    care: careView.nullable(),
  }),
});

/** A line in the thread about the PR: CI failed, a review landed, it merged, a skip was kept. Texts come from `code`, so each screen translates its own. */
export const PR_EVENT_KIND = "faro-pr-event";
/** The banner under a turn that ended with the thread waiting on a PR; live from `faro.prwait` on the agent. */
export const WAIT_KIND = "faro-prwait";
// ── Home's decisions (2.0) ────────────────────────────────────────────────────────────────────

/** A pull request that waits on you: ready to merge, a merge Merge when ready held back, or red with nobody fixing it. */
export const decisionPr = z.object({
  cwd: z.string(),
  /** The thread that looks after it, when it is under care; else the client knows the thread from the folder it asked about. */
  agentId: z.string().nullable(),
  number: z.number(),
  title: z.string().max(300),
  state: z.enum(["ready", "held", "red"]),
  /** Failing checks by name (red), at most eight. */
  failed: z.array(z.string().max(200)).max(8),
  /** Unresolved review comments. */
  threads: z.number(),
  /** Why the merge was held (held). */
  held: z.string().max(400).nullable(),
});
export type DecisionPr = z.output<typeof decisionPr>;

/** pstack findings that reproduced in a repository in the last day. */
export const decisionFindings = z.object({
  cwd: z.string(),
  ranAt: z.number(),
  count: z.number(),
  /** The first few, for the row. */
  items: z.array(z.object({ id: z.string().max(200), title: z.string().max(300), where: z.string().max(300).nullable() })).max(3),
});
export type DecisionFindings = z.output<typeof decisionFindings>;

/**
 * What waits on you besides permissions and questions: PRs (those under care from the last look, and those of the
 * folders asked about, read at most every two minutes each) and the findings pstack reproduced today. One call,
 * so Home's Now can list every decision with its action.
 */
export const homeDecisions = defineRpc({
  name: "faro.home.decisions",
  input: z.object({ cwds: z.array(z.string().max(500)).max(8) }),
  output: z.object({ prs: z.array(decisionPr).max(20), findings: z.array(decisionFindings).max(10) }),
});
