/**
 * The review at the end of a swarm (2.0). Called from `Hives.run` once every step merged and the check
 * on the merged whole passed, and only then:
 *
 * 1. one reviewer, from a vendor that built none of the merged steps (else the one that built the
 *    fewest), starts in the merged worktree with the goal, the merged diff and the reply format that
 *    asks for findings with a command. A second vendor is cheap insurance, not proof;
 * 2. Faro runs each finding's command (`proveReview`, as for an orchestrator's review) where it may run
 *    the repo's own code (`mayRunRepoCode`: you trusted its .faro files or allowed its check) and keeps
 *    only the findings that fail. Anywhere else nothing runs and nothing is fixed: the findings are
 *    reported as unproven;
 * 3. when something reproduced, one fixer (not the reviewer's vendor if avoidable) gets exactly those
 *    findings. Afterwards Faro looks at the tree again: no test weakened, the check passes, the
 *    findings' commands pass. Then the fix is committed; otherwise the worktree goes back to the commit
 *    it was at, and the findings are reported as open. One round, never a second.
 *
 * Every step has a counter or a clock: one reviewer, one fixer, each capped in wall time, a diff capped
 * in size. The `Hives` runner supplies what only it owns (the lane broker, the wait with its rate-limit
 * handling and Stop, the budget) through `ReviewHost`; nothing here throws: a failure is a review that
 * says so.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FaroValues } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import {
  HIVE_FIX_TIMEOUT_MS,
  HIVE_REVIEW_CEILING,
  HIVE_REVIEW_DIFF_BYTES,
  HIVE_REVIEW_DIFF_FILES,
  HIVE_REVIEW_MIN_STEPS,
  HIVE_REVIEW_NEEDS_CHECK,
  HIVE_REVIEW_TIMEOUT_MS,
  fixerCandidates,
  hiveReview,
  reviewFixPrompt,
  reviewPrompt,
  reviewerCandidates,
  stepHolds,
  type HiveReview,
  type ReviewDiff,
} from "../shared/hive";
import { costClass, spendAllows } from "../shared/prices";
import { formatReproduced } from "../shared/review-format";
import type { Pick as RoutePick, RouteRequest, RouteResult } from "../shared/router";
import { stageTask } from "./autorun";
import { mayRunRepoCode, runCheck } from "./check";
import { prefsOf, proveReview, REVIEW_REPRO_BUDGET_MS, REVIEW_REPRO_TIMEOUT_MS, type ReproDeps } from "./fleet";
import { COMMIT_TIMEOUT_MS, git } from "./git";
import { readHardChecks } from "./hardchecks";
import { isLimitError } from "./limits";
import { parseStructuredReview, verifyReviewRepro, type ProvenFinding } from "./reviewer";
import type { LanePermit } from "./swarm/lanes";
import { isTrusted } from "./trust";

/** A git read of the merged worktree may take this long; a huge generated file must not hang the swarm's end. */
const GIT_MS = 30_000;
/** The fix's commit message. */
const FIX_COMMIT = "Swarm: fix what the review reproduced";
/** How much of the check's output the swarm's record keeps after a kept fix (as it keeps after the first check). */
const FINAL_EXCERPT_CHARS = 1200;
/** Findings named in a note. */
const NOTE_FINDINGS = 3;

/** How a turn ended, as the swarm's wait reports it. */
export type ReviewEnd = { status: string; error?: string | null; overran?: boolean };

/** What the swarm runner lends the review. */
export type ReviewHost = {
  values: FaroValues | null;
  /** The merged worktree: where the reviewer reads and the fixer writes. */
  cwd: string;
  task: string;
  /** The project check; the review is skipped without one (HIVE_REVIEW_NEEDS_CHECK). */
  check: string | null;
  /** The commit the swarm's worktree branched from: the merged diff is against it. */
  base: string | null;
  /** Each step's state and the vendor that last held it. */
  steps: ReadonlyArray<{ state: string; vendor: string | null }>;
  /** Tests: how a finding's command runs, and whether Faro may run the repo's own code. */
  repro?: ReproDeps;
  /** Tests: the reviewer's and the fixer's wall clock, instead of minutes. */
  reviewMs?: number;
  fixMs?: number;
  halted(): boolean;
  budgetReason(): string | null;
  route(req: RouteRequest): Promise<RouteResult>;
  /** A slot on the lane's subscription, or null when it is full. */
  reserve(lane: RoutePick["lane"]): LanePermit | null;
  /** Starts an agent in the merged worktree; resolves to its id. The reviewer starts read-only. */
  start(role: "reviewer" | "fixer", pick: RoutePick, prompt: string, title: string): Promise<string>;
  /** Waits for its turn within `ms`: rate limits, the cap and Stop are the swarm's. */
  wait(agentId: string, ms: number): Promise<ReviewEnd>;
  archive(agentId: string): Promise<void>;
  /** The text of what it answered, or null. */
  answer(agentId: string, end: ReviewEnd): Promise<string | null>;
  /** The job's result, or null when Stop was pressed first. */
  raced<T>(job: Promise<T>): Promise<T | null>;
  progress(message: string): void;
  /** Reads what the swarm's models spent so far, so a budget ceiling sees the review's turns. */
  spent(): Promise<void>;
};

export type ReviewOutcome = {
  /** What to record on the swarm; null when there was nothing to review (and nothing to say). */
  review: HiveReview | null;
  /** Stop was pressed while it ran. */
  stopped: boolean;
  /** The check on the merged whole after a kept fix, for the swarm's record. */
  final: { ok: boolean; output: string } | null;
};

const laneName = (p: RoutePick): string => p.lane.modelLabel ?? p.lane.model ?? p.lane.provider;
const firstLine = (text: unknown): string => (text instanceof Error ? text.message : String(text)).split("\n")[0]!.slice(0, 160);
const whereOf = (f: { file: string; line?: number }): string => `${f.file}${f.line ? `:${f.line}` : ""}`;
const scratch = (path: string): boolean => path === ".faro" || path.startsWith(".faro/");

// ── The tree: what it is now, and putting it back ─────────────────────────────────────────────

/** `ref` is the branch HEAD was on (`refs/heads/x`), or "HEAD" when it was detached. */
type Snap = { head: string; ref: string; untracked: Set<string> };

/** The ref HEAD points at (`refs/heads/x`), or "HEAD" when detached. Unlike `symbolic-ref -q`, a detached HEAD is an answer, not a failed exit. */
async function refNow(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--symbolic-full-name", "HEAD"], { timeout: GIT_MS })).trim();
}

async function untrackedNow(cwd: string): Promise<string[]> {
  return (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: GIT_MS })).split("\0").filter(Boolean);
}

/** Tracked files with uncommitted changes. A read that fails counts as dirty: nothing may rely on a tree it can't see. */
async function trackedDirty(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=no"], { timeout: GIT_MS })).length > 0;
  } catch {
    return true;
  }
}

/** The commit and branch the worktree is on and the untracked files it holds, to go back to. Null when git can't say. */
async function snapshot(cwd: string): Promise<Snap | null> {
  try {
    const head = (await git(cwd, ["rev-parse", "HEAD"], { timeout: GIT_MS })).trim();
    return head ? { head, ref: await refNow(cwd), untracked: new Set(await untrackedNow(cwd)) } : null;
  } catch {
    return null;
  }
}

/**
 * Puts this worktree (and only this one) back to a snapshot: the branch and commit it was at, and no file
 * that was not there. Faro's own `.faro/` files stay. True when there was something to undo. A fixer that
 * switched branches leaves that branch where the fixer put it: only the snapshot's own branch is reset.
 */
async function undo(cwd: string, snap: Snap): Promise<boolean> {
  let moved = true;
  let off = false;
  let fresh: string[] = [];
  try {
    moved = (await git(cwd, ["rev-parse", "HEAD"], { timeout: GIT_MS })).trim() !== snap.head;
    off = (await refNow(cwd)) !== snap.ref;
    fresh = (await untrackedNow(cwd)).filter((p) => !snap.untracked.has(p) && !scratch(p) && !p.split("/").includes(".."));
  } catch {
    // An unreadable tree is reset below as if it had changed.
  }
  if (!moved && !off && !fresh.length && !(await trackedDirty(cwd))) return false;
  if (off) {
    // Back onto the branch (or the detached commit) first: a reset now would drag the fixer's branch to the old commit. HEAD alone moves, so the reset below sets the tree.
    const back = snap.ref === "HEAD" ? git(cwd, ["checkout", "-q", "-f", "--detach", snap.head], { timeout: COMMIT_TIMEOUT_MS }) : git(cwd, ["symbolic-ref", "HEAD", snap.ref], { timeout: GIT_MS });
    if (!(await back.then(() => true, () => false))) return true;
  }
  await git(cwd, ["reset", "--hard", "-q", snap.head], { timeout: COMMIT_TIMEOUT_MS }).catch(() => undefined);
  for (const path of fresh) await rm(join(cwd, path), { force: true }).catch(() => undefined);
  return true;
}

/** The merged diff against the commit the swarm started from: its stat and a patch capped at HIVE_REVIEW_DIFF_BYTES. */
async function mergedDiff(cwd: string, base: string | null): Promise<ReviewDiff | null> {
  if (!base) return null;
  const opts = { timeout: GIT_MS };
  const names = await git(cwd, ["diff", "--no-ext-diff", "--name-only", "-z", base, "HEAD"], opts).catch(() => null);
  if (names === null) return null;
  const files = names.split("\0").filter(Boolean).length;
  if (!files) return { stat: "", patch: "", files: 0, cut: false };
  const stat = await git(cwd, ["diff", "--no-ext-diff", `--stat=120,80,${HIVE_REVIEW_DIFF_FILES}`, base, "HEAD"], opts).catch(() => "");
  const text = await git(cwd, ["diff", "--no-ext-diff", "--no-textconv", base, "HEAD"], opts).catch(() => null);
  // A patch git could not buffer is still a diff: say it was cut, and the stat still lists the files.
  if (text === null) return { stat, patch: "", files, cut: true };
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= HIVE_REVIEW_DIFF_BYTES) return { stat, patch: text, files, cut: false };
  // Cut on a byte boundary, then step back off a split code point so the text never grows past the cap.
  let patch = bytes.subarray(0, HIVE_REVIEW_DIFF_BYTES).toString("utf8");
  while (Buffer.byteLength(patch, "utf8") > HIVE_REVIEW_DIFF_BYTES) patch = patch.slice(0, -1);
  return { stat, patch, files, cut: true };
}

/** Each finding's command run again, bounded as the first run was (REVIEW_REPRO_*); a repeated command runs once. */
async function rerun(host: ReviewHost, findings: readonly ProvenFinding[]): Promise<ProvenFinding[]> {
  const started = Date.now();
  const memo = new Map<string, ProvenFinding>();
  const out: ProvenFinding[] = [];
  // The first run was allowed by the same rule; the fixer's change may have moved it, so ask again.
  const trusted = await (host.repro?.trusted ?? mayRunRepoCode)(host.cwd).catch(() => false);
  for (const f of findings) {
    const cmd = f.repro_cmd?.trim() ?? "";
    let hit = cmd ? memo.get(cmd) : undefined;
    if (!hit) {
      const left = REVIEW_REPRO_BUDGET_MS - (Date.now() - started);
      hit =
        left >= 1000
          ? await verifyReviewRepro(host.cwd, f, { trusted, timeoutMs: Math.min(REVIEW_REPRO_TIMEOUT_MS, left), ...(host.repro?.exec ? { exec: host.repro.exec } : {}) })
          : { ...f, proven: null, reason: "not run: out of time" };
      if (cmd) memo.set(cmd, hit);
    }
    out.push({ ...f, proven: hit.proven, reason: hit.reason });
  }
  return out;
}

// ── The review ────────────────────────────────────────────────────────────────────────────────

const quiet = (): ReviewOutcome => ({ review: null, stopped: false, final: null });
const stoppedOutcome = (): ReviewOutcome => ({ review: null, stopped: true, final: null });
const outcome = (fields: Partial<HiveReview>, final: ReviewOutcome["final"] = null): ReviewOutcome => ({ review: hiveReview.parse(fields), stopped: false, final });

/** Why a turn that did not finish gave no answer, in the swarm's words. */
function whyNot(end: ReviewEnd, what: string, ms: number): string {
  if (end.overran) return `No answer within ${Math.max(1, Math.round(ms / 60_000))} min.`;
  if (end.status === "permission") return `It waited for a permission a ${what} can't get.`;
  if (isLimitError(end.error)) return "Its provider is rate-limited.";
  return `It stopped: ${(end.error ?? end.status).split("\n")[0]!.slice(0, 120)}`;
}

type Fix = {
  fixer: string | null;
  fixed: number;
  reverted: boolean;
  note: string;
  /** The findings that still fail (all of them unless the fix was kept). */
  left: readonly ProvenFinding[];
  final: ReviewOutcome["final"];
  stopped: boolean;
};

/**
 * The one fix round. The fixer starts in the merged worktree with the reproduced findings. Its change
 * (committed by the fixer or not) is kept when no test was weakened, the repo's command files are still trusted, the check passes and
 * at least one finding's command now passes; in every other case the worktree goes back to the commit
 * it was at and the findings stay open. Never throws.
 */
async function fixRound(host: ReviewHost, reviewer: RoutePick, findings: readonly ProvenFinding[]): Promise<Fix> {
  const open = (note: string, fixer: string | null = null, more: Partial<Fix> = {}): Fix => ({ fixer, fixed: 0, reverted: false, note, left: findings, final: null, stopped: false, ...more });
  await host.spent();
  const budget = host.budgetReason();
  if (budget) return open(`The swarm's budget was reached (${budget}): they stay open.`);
  if (host.halted()) return open("", null, { stopped: true });
  const spend = prefsOf(host.values).spend ?? "cheap";
  const allowed = (p: RoutePick) => spendAllows(costClass(p.lane.provider, p.lane.model, p.lane.base), spend);
  const routed = await host.route({ kind: "build", avoidVendors: [reviewer.lane.vendor], count: 6 }).catch(() => null);
  const candidates = fixerCandidates(routed?.ranked ?? [], { key: reviewer.lane.key, vendor: reviewer.lane.vendor }, allowed);
  if (!candidates.length) return open("No model has quota for the fix: they stay open.");
  let chosen: (typeof candidates)[number] | null = null;
  let permit: LanePermit | null = null;
  for (const c of candidates) {
    permit = host.reserve(c.pick.lane);
    if (permit) {
      chosen = c;
      break;
    }
  }
  if (!chosen || !permit) return open("Every build lane is busy: they stay open.");
  const fixer = laneName(chosen.pick);
  const pre = await snapshot(host.cwd);
  if (!pre) {
    permit.release();
    return open("The merged worktree can't be read: they stay open.", null);
  }
  let id: string | null = null;
  try {
    host.progress(`${fixer} is fixing ${findings.length} reproduced finding${findings.length === 1 ? "" : "s"} from the review.`);
    id = await host.start("fixer", chosen.pick, reviewFixPrompt(host.task, findings, host.check), `⬡ Fix · ${host.task.split("\n")[0]}`);
    const fixMs = host.fixMs ?? HIVE_FIX_TIMEOUT_MS;
    const end = await host.wait(id, fixMs);
    await host.spent();
    if (end.status === "stopped" || host.halted()) {
      await host.archive(id).catch(() => undefined);
      await undo(host.cwd, pre);
      return open("", fixer, { stopped: true });
    }
    /** The fix did not make it: back to where the worktree was. `reverted` only when there was something to undo. */
    const undone = async (why: string): Promise<Fix> => {
      const touched = await undo(host.cwd, pre);
      return open(`${why}${touched ? " Undone." : ""}`, fixer, { reverted: touched });
    };
    if (end.overran || end.status !== "idle") return undone(whyNot(end, "fixer", fixMs));
    // A fixer that committed its fix anyway: its commits go back into the index, so the change is judged like any other.
    // On another branch (a switch, a detached HEAD), a soft reset or Faro's commit would land on a branch that isn't the swarm's.
    if ((await refNow(host.cwd)) !== pre.ref) return undone("The fixer moved the worktree off the commit it started from: they stay open.");
    const head = (await git(host.cwd, ["rev-parse", "HEAD"], { timeout: GIT_MS })).trim();
    if (head !== pre.head) {
      const descends = await git(host.cwd, ["merge-base", "--is-ancestor", pre.head, "HEAD"], { timeout: GIT_MS }).then(
        () => true,
        () => false,
      );
      if (!descends) return undone("The fixer moved the worktree off the commit it started from: they stay open.");
      await git(host.cwd, ["reset", "--soft", pre.head], { timeout: COMMIT_TIMEOUT_MS });
    }
    await stageTask(host.cwd);
    // What lay untracked before the fixer started (the swarm's own plan, say) is not its change: out of the commit.
    const before = [...pre.untracked];
    for (let i = 0; i < before.length; i += 100) {
      await git(host.cwd, ["reset", "-q", "--", ...before.slice(i, i + 100).map((p) => `:(top,literal)${p}`)], { timeout: COMMIT_TIMEOUT_MS }).catch(() => undefined);
    }
    const staged = (await git(host.cwd, ["diff", "--cached", "--name-only", "-z"], { timeout: GIT_MS })).split("\0").filter(Boolean);
    if (!staged.length) return undone("The fixer changed nothing: they stay open.");
    const holds = stepHolds(await readHardChecks(host.cwd, { fresh: true, holdsOnly: true, base: pre.head }), "");
    if (holds.length) return undone(`Its change would hold the merge (${holds[0]}).`);
    if (!(await (host.repro?.trusted ?? isTrusted)(host.cwd).catch(() => false))) return undone("Its change touched the repo's command files, which are no longer trusted.");
    host.progress("Checking the review's fix on the merged work.");
    const run = await host.raced(runCheck(host.cwd).catch((e: unknown) => ({ ok: false, output: firstLine(e) })));
    if (run === null || host.halted()) {
      await undo(host.cwd, pre);
      return open("", fixer, { stopped: true });
    }
    if (!run.ok) return undone("The check failed after the fix.");
    const again = await host.raced(rerun(host, findings));
    if (again === null || host.halted()) {
      await undo(host.cwd, pre);
      return open("", fixer, { stopped: true });
    }
    const fixed = again.filter((f) => f.proven === false).length;
    if (!fixed) return undone("None of the findings' commands passes after the fix.");
    try {
      await git(host.cwd, ["commit", "-q", "-m", FIX_COMMIT], { timeout: COMMIT_TIMEOUT_MS });
    } catch (error) {
      return undone(`The commit was refused (${firstLine(error)}).`);
    }
    return {
      fixer,
      fixed,
      reverted: false,
      note: `Kept: the check passes and ${fixed} of ${findings.length} commands now pass.`,
      left: again.filter((f) => f.proven !== false),
      final: { ok: true, output: failureExcerpt(run.output ?? "", FINAL_EXCERPT_CHARS) },
      stopped: false,
    };
  } catch (error) {
    const touched = await undo(host.cwd, pre);
    return open(`The fix round failed (${firstLine(error)}).${touched ? " Undone." : ""}`, fixer, { reverted: touched });
  } finally {
    permit.release();
  }
}

/**
 * The review, start to finish. Returns `review: null` when there is nothing to say: a swarm of one
 * step, a repo with no check, a merged diff that is empty, or Stop. Never throws.
 */
export async function reviewSwarm(host: ReviewHost): Promise<ReviewOutcome> {
  try {
    return await review(host);
  } catch (error) {
    return host.halted() ? stoppedOutcome() : outcome({ state: "failed", note: `The review failed (${firstLine(error)}).` });
  }
}

async function review(host: ReviewHost): Promise<ReviewOutcome> {
  const skip = (note: string) => outcome({ state: "skipped", note });
  if (host.steps.length < HIVE_REVIEW_MIN_STEPS || (HIVE_REVIEW_NEEDS_CHECK && !host.check) || host.halted()) return quiet();
  const diff = await mergedDiff(host.cwd, host.base);
  if (!diff || !diff.files) return quiet();
  const before = await snapshot(host.cwd);
  if (!before) return skip("The merged worktree can't be read.");
  if (await trackedDirty(host.cwd)) return skip("The merged worktree has uncommitted changes.");
  const budget = host.budgetReason();
  if (budget) return skip(`The swarm's budget was reached: ${budget}.`);

  // 1. Who reviews: a vendor that built none of it, else the one that built the fewest.
  const built: Record<string, number> = {};
  for (const s of host.steps) if (s.state === "ok" && s.vendor) built[s.vendor] = (built[s.vendor] ?? 0) + 1;
  const spend = prefsOf(host.values).spend ?? "cheap";
  const allowed = (p: RoutePick) => spendAllows(costClass(p.lane.provider, p.lane.model, p.lane.base), spend);
  const routed = await host.route({ kind: "review", avoidVendors: Object.keys(built), ceiling: HIVE_REVIEW_CEILING, count: 6 }).catch(() => null);
  const ranked = routed?.ranked ?? [];
  if (!reviewerCandidates(ranked, built).length) return skip("No model has quota to review it.");
  const candidates = reviewerCandidates(ranked, built, allowed);
  if (!candidates.length) return skip("The spend setting allows no review lane.");
  let picked: (typeof candidates)[number] | null = null;
  let permit: LanePermit | null = null;
  for (const c of candidates) {
    permit = host.reserve(c.pick.lane);
    if (permit) {
      picked = c;
      break;
    }
  }
  if (!picked || !permit) return skip("Every review lane is busy.");
  const reviewer = picked.pick;
  const lane = laneName(reviewer);
  const vendor = reviewer.lane.vendor;
  const fail = (note: string) => outcome({ state: "failed", lane, vendor, note });

  // 2. The reviewer reads the merged diff, in the merged worktree, read-only.
  let id: string | null = null;
  let text = "";
  let stray = false;
  try {
    host.progress(`${lane} is reviewing the merged diff.`);
    try {
      id = await host.start("reviewer", reviewer, reviewPrompt(host.task, diff), `⬡ Review · ${host.task.split("\n")[0]}`);
    } catch (error) {
      return fail(`It couldn't start: ${firstLine(error)}`);
    }
    const reviewMs = host.reviewMs ?? HIVE_REVIEW_TIMEOUT_MS;
    const end = await host.wait(id, reviewMs);
    await host.spent();
    if (end.status === "stopped" || host.halted()) {
      await host.archive(id).catch(() => undefined);
      return stoppedOutcome();
    }
    // Read-only is a request, not a wall (a provider without an ask mode): what it wrote is undone.
    stray = await undo(host.cwd, before);
    if (end.overran || end.status !== "idle") return fail(whyNot(end, "reviewer", reviewMs));
    text = ((await host.answer(id, end).catch(() => null)) ?? "").trim();
    if (!text) return fail("It answered nothing.");
  } finally {
    permit.release();
  }
  const undid = stray ? " It edited files: Faro undid that." : "";

  // 3. Only what reproduces counts.
  const findings = parseStructuredReview(text);
  if (!findings.length) return outcome({ lane, vendor, note: `It named nothing it could show failing.${undid}` });
  const proof = await host.raced(proveReview(id, null, host.cwd, text, host.repro ?? {}).catch(() => null));
  if (host.halted()) return stoppedOutcome();
  if (!proof) return outcome({ lane, vendor, found: findings.length, unproven: findings.length, note: `Faro couldn't run its findings' commands: treat them as unproven.${undid}` });
  if (!proof.checked) {
    const where = proof.findings.slice(0, NOTE_FINDINGS).map(whereOf).join(", ");
    const more = proof.findings.length > NOTE_FINDINGS ? ` and ${proof.findings.length - NOTE_FINDINGS} more` : "";
    return outcome({ lane, vendor, found: proof.findings.length, unproven: proof.findings.length, note: `${proof.note} Not fixed: ${where}${more}.${undid}` });
  }
  const { reproduced, dropped } = proof;
  const counts = { lane, vendor, found: reproduced.length + dropped.length, reproduced: reproduced.length, dropped: dropped.length };
  if (!reproduced.length) return outcome({ ...counts, note: `${formatReproduced(reproduced, dropped)}${undid}` });

  // 4. One fix round for what reproduced.
  const fix = await fixRound(host, reviewer, reproduced);
  if (fix.stopped) return stoppedOutcome();
  const still = fix.left.length ? ` Open: ${fix.left.slice(0, NOTE_FINDINGS).map(whereOf).join(", ")}${fix.left.length > NOTE_FINDINGS ? ` and ${fix.left.length - NOTE_FINDINGS} more` : ""}.` : "";
  return outcome({ ...counts, fixer: fix.fixer, fixed: fix.fixed, reverted: fix.reverted, note: `${fix.note}${still}${undid}` }, fix.final);
}
