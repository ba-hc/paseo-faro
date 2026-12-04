/**
 * "Look after this PR" and "Waiting on…": what a pull request did since Faro last looked, what to
 * do about each event (react, keep as context, ignore), and what the thread is waiting on. Pure,
 * so the daemon's watch and its tests share it; nothing here reads GitHub or touches an agent.
 */

export type Mode = "react" | "context" | "ignore";
export type CareModes = { ci: Mode; review: Mode; timer: Mode };
export const MODES: readonly Mode[] = ["react", "context", "ignore"];

/** CI and reviews wake the thread; the timer only leaves a note for the next turn. */
export const DEFAULT_MODES: CareModes = { ci: "react", review: "react", timer: "context" };
export const DEFAULT_TIMER_MIN = 30;
export const TIMER_CHOICES: readonly number[] = [15, 30, 60, 120];

/** Written on the agent while its thread waits on a PR: `PrWait`. Not `faro.waiting`, which holds a permission request. */
export const PRWAIT_META = "faro.prwait";
/** Events kept for the next turn, `{ items: [{ at, text }] }`. */
export const PRCONTEXT_META = "faro.prContext";

/** The state of a PR as far as the watch cares: no logs, no bodies. */
export type PrSnap = {
  number: number;
  head: string;
  state: string;
  draft: boolean;
  mergeable: string;
  review: string | null;
  /** Checks as one word: still running, all green, at least one red, or none exist. */
  checks: "pending" | "pass" | "fail" | "none";
  failed: string[];
  /** Unresolved review threads, by key. */
  threads: string[];
  /** False when the unresolved threads couldn't be read: "none" and "unknown" must not look the same. */
  threadsKnown: boolean;
};

type StatusLike = {
  pr: { number: number; head: string; state: string; draft: boolean; mergeable: string; review: string | null } | null;
  checks: { passing: number; failing: number; pending: number; failed: string[] };
  threads: ReadonlyArray<{ id?: string; path: string; line: number | null }>;
  threadsKnown?: boolean;
};

/** A status as a snapshot; null when there is no PR. */
export function snapOf(s: StatusLike): PrSnap | null {
  if (!s.pr) return null;
  const { checks } = s;
  const word: PrSnap["checks"] = checks.pending > 0 ? "pending" : checks.failing > 0 ? "fail" : checks.passing > 0 ? "pass" : "none";
  return {
    number: s.pr.number,
    head: s.pr.head,
    state: s.pr.state,
    draft: s.pr.draft,
    mergeable: s.pr.mergeable,
    review: s.pr.review,
    checks: word,
    failed: checks.failed.slice(0, 8),
    threads: s.threads.map((t) => t.id ?? `${t.path}:${t.line ?? 0}`).slice(0, 100),
    threadsKnown: s.threadsKnown !== false,
  };
}

export type CareEvent =
  | { kind: "ci"; result: "pass" | "fail"; failed: string[] }
  | { kind: "review"; fresh: string[]; decision: string | null; approved: boolean }
  | { kind: "timer"; what: "running" | "failed" | "no review" | "ready" }
  | { kind: "merged" }
  | { kind: "closed" };

/**
 * What happened between two looks. The first look only records an open PR (turning the watch on
 * while CI is already red is not news; the panel shows it); a first look that finds the PR already
 * merged or closed ends the watch instead of leaving it to poll a PR that has nothing left to do.
 * Checks finishing, new unresolved threads, a changed decision and a due timer are events; a merge
 * or a close ends the watch.
 */
export function detect(prev: PrSnap | null, cur: PrSnap, opts: { now: number; timerMin: number; timerAt: number | null }): CareEvent[] {
  if (cur.state !== "OPEN") {
    const end: CareEvent[] = prev && prev.state !== "OPEN" ? [] : [{ kind: cur.state === "MERGED" ? "merged" : "closed" }];
    return end;
  }
  if (!prev) return [];
  const out: CareEvent[] = [];
  const finished = cur.checks === "pass" || cur.checks === "fail";
  if (finished && (prev.checks === "pending" || prev.head !== cur.head)) out.push({ kind: "ci", result: cur.checks === "pass" ? "pass" : "fail", failed: cur.failed });
  const fresh = cur.threads.filter((k) => !prev.threads.includes(k));
  const decided = cur.review !== prev.review;
  if (fresh.length || (decided && cur.review === "CHANGES_REQUESTED")) out.push({ kind: "review", fresh, decision: cur.review, approved: false });
  else if (decided && cur.review === "APPROVED") out.push({ kind: "review", fresh: [], decision: cur.review, approved: true });
  if (opts.timerAt !== null && opts.timerMin > 0 && opts.now - opts.timerAt >= opts.timerMin * 60_000) {
    out.push({ kind: "timer", what: cur.checks === "pending" ? "running" : cur.checks === "fail" ? "failed" : cur.review === "APPROVED" || (cur.review === null && cur.checks === "pass") ? "ready" : "no review" });
  }
  return out;
}

/** Good news never wakes anyone: a pass, an approval, a merge. Whether it leaves a line depends only on Ignore. */
export const isQuiet = (e: CareEvent): boolean => e.kind === "merged" || e.kind === "closed" || (e.kind === "ci" && e.result === "pass") || (e.kind === "review" && e.approved);

/** Which mode governs an event. A merge and a close aren't up to a mode. */
export function modeFor(e: CareEvent, modes: CareModes): Mode | null {
  return e.kind === "merged" || e.kind === "closed" ? null : modes[e.kind === "review" ? "review" : e.kind];
}

/**
 * Whether "Merge when ready" may merge: open, not a draft, no conflict, every check green (none
 * running, none failed, at least one that passed), nothing left unresolved (and that list actually
 * read), and the review approved or not required. Anything short of that waits. The merge itself
 * re-reads all of it.
 */
export function readyToMerge(s: PrSnap): boolean {
  return s.state === "OPEN" && !s.draft && s.mergeable !== "CONFLICTING" && s.checks === "pass" && s.threadsKnown && s.threads.length === 0 && (s.review === "APPROVED" || s.review === null);
}

// ── What the thread waits on ───────────────────────────────────────────────────────────────────

export type WaitWhat = "checks" | "review" | "you" | "ready";

/**
 * What a thread is waiting on after its turn: the checks still running; you, when something failed
 * or a comment is open and no fix is queued for it; a review, when the checks are green and nobody
 * approved yet; else the PR is ready to merge.
 */
export function waitOn(s: PrSnap, o: { fixQueued: boolean }): WaitWhat {
  if (s.checks === "pending") return "checks";
  if ((s.checks === "fail" || s.threads.length > 0) && !o.fixQueued) return "you";
  if (s.checks === "fail" || s.threads.length > 0) return "checks";
  if (s.review === "APPROVED") return "ready";
  if (s.review === "REVIEW_REQUIRED" || s.review === "CHANGES_REQUESTED") return "review";
  // No review is required: nothing left to wait for.
  return "ready";
}

/**
 * `at`: the last time the daemon looked. `turnAt`: the turn whose end put the banner in the chat,
 * so only that banner is live and older ones fold. `timerAt`: when the next timer note is due.
 */
export type PrWait = { pr: number; what: WaitWhat; wakes: string[]; at: string; turnAt: string | null; timerAt: string | null; v?: 1 };

/** English wake phrases for the banner ("when CI finishes"); the client translates each. */
export function wakesOf(modes: CareModes, timerAtLabel: string | null): string[] {
  const out: string[] = [];
  if (modes.ci !== "ignore") out.push("when CI finishes");
  if (modes.review !== "ignore") out.push("when a review arrives");
  if (modes.timer !== "ignore" && timerAtLabel) out.push(`at ${timerAtLabel}`);
  return out;
}

export function readWait(metadata: Readonly<Record<string, unknown>> | null | undefined): PrWait | null {
  const raw = metadata?.[PRWAIT_META] as Partial<PrWait> | null | undefined;
  if (!raw || typeof raw.pr !== "number" || typeof raw.at !== "string") return null;
  const what: WaitWhat[] = ["checks", "review", "you", "ready"];
  if (!what.includes(raw.what as WaitWhat)) return null;
  return {
    v: 1,
    pr: raw.pr,
    what: raw.what as WaitWhat,
    wakes: Array.isArray(raw.wakes) ? raw.wakes.filter((w): w is string => typeof w === "string").slice(0, 4) : [],
    at: raw.at,
    turnAt: typeof raw.turnAt === "string" ? raw.turnAt : null,
    timerAt: typeof raw.timerAt === "string" ? raw.timerAt : null,
  };
}

/** The line for the sidebar, Mission and the banner title: "Waiting for checks on #13". English; screens translate by key. */
export const WAIT_TEXT: Record<WaitWhat, string> = {
  checks: "Waiting for checks on #{n}",
  review: "Waiting for a review on #{n}",
  you: "Waiting for you on #{n}",
  ready: "Ready to merge #{n}",
};

/** The one-line English for a PR event, for what is kept as context and for logs. Screens translate their own from `code`. */
export function eventText(code: string, vars: Readonly<Record<string, string | number>>): string {
  const n = vars.n ?? "?";
  switch (code) {
    case "ci-failed":
      return `CI failed on #${n}: ${vars.what ?? "a check"}`;
    case "ci-passed":
      return `All checks passed on #${n}`;
    case "review-comments":
      return `${vars.k ?? "New"} new review comment${vars.k === 1 ? "" : "s"} on #${n}`;
    case "changes-requested":
      return `Changes requested on #${n}`;
    case "approved":
      return `Approved #${n}`;
    case "timer":
      return `Checked #${n}: ${vars.what ?? "no news"}`;
    case "merged":
      return `Merged #${n}`;
    case "closed":
      return `#${n} was closed`;
    default:
      return `#${n}: ${code}`;
  }
}

// ── What the care is set to ────────────────────────────────────────────────────────────────────

export type CareSettings = { modes: CareModes; timerMin: number; autoMerge: boolean; archiveOnMerge: boolean };

/** Settings from the client, never trusted: unknown modes fall back, the timer is one of the choices. */
export function cleanCare(input: Partial<{ modes: Partial<Record<keyof CareModes, unknown>>; timerMin: unknown; autoMerge: unknown; archiveOnMerge: unknown }> | null | undefined, base: CareSettings = { modes: DEFAULT_MODES, timerMin: DEFAULT_TIMER_MIN, autoMerge: false, archiveOnMerge: false }): CareSettings {
  const mode = (v: unknown, fallback: Mode): Mode => (MODES as readonly unknown[]).includes(v) ? (v as Mode) : fallback;
  const timer = typeof input?.timerMin === "number" && TIMER_CHOICES.includes(input.timerMin) ? input.timerMin : base.timerMin;
  return {
    modes: { ci: mode(input?.modes?.ci, base.modes.ci), review: mode(input?.modes?.review, base.modes.review), timer: mode(input?.modes?.timer, base.modes.timer) },
    timerMin: timer,
    // Merging and archiving need a yes: anything but a literal true is a no.
    autoMerge: input?.autoMerge === undefined ? base.autoMerge : input.autoMerge === true,
    archiveOnMerge: input?.archiveOnMerge === undefined ? base.archiveOnMerge : input.archiveOnMerge === true,
  };
}
