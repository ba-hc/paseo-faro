/**
 * The pull request of a workspace's branch, read with the GitHub CLI on the daemon: no OAuth of
 * Faro's own and no model call. Checks, unresolved review threads, "Fix CI" (the failed job's log,
 * trimmed, handed to the agent), "Watch until green" (up to N fixes, then a push when it is green
 * or stuck) and merge.
 */
import type { PaseoApi } from "./paseo";
import { failureExcerpt } from "../shared/clean";
import { GH_MISSING, gh } from "./shell";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { heldPhrase, heldWords, isHold, type HeldCounts } from "../shared/hardchecks";
import { mergeHold } from "./hardchecks";
import { PRFIX_META, combineFix, mergeFix, queuedFixKeys, readPendingFix, type FixPart, type PendingFix } from "../shared/prfix";

export type CheckSummary = { passing: number; failing: number; pending: number; failed: string[] };
/** `id` is GitHub's thread id: it is what a per-comment Fix names. Absent on older reads. */
export type ReviewThread = { path: string; line: number | null; author: string; body: string; id?: string };
/** A failing check with where to read it: its job's name, the workflow it belongs to and its page. */
export type FailedCheck = { name: string; workflow: string | null; url: string | null };
export type PrInfo = {
  number: number;
  url: string;
  title: string;
  state: string;
  draft: boolean;
  mergeable: string;
  review: string | null;
  branch: string;
  head: string;
};
export type PrStatus = {
  available: boolean;
  reason: string | null;
  pr: PrInfo | null;
  checks: CheckSummary;
  threads: ReviewThread[];
  watching: { attempts: number; max: number } | null;
  /** The failing checks one by one, so each can have its own Fix. */
  failedChecks?: FailedCheck[];
  /**
   * False when the unresolved review comments couldn't be read just now: merging must wait for
   * another read rather than treat "unknown" as "none". Absent from older daemons.
   */
  threadsKnown?: boolean;
};

const EMPTY_CHECKS: CheckSummary = { passing: 0, failing: 0, pending: 0, failed: [] };
const FAIL = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const PASS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

type RollupEntry = { name?: string; context?: string; status?: string; conclusion?: string | null; state?: string; workflowName?: string; detailsUrl?: string; targetUrl?: string };

/** The failing entries of a statusCheckRollup, with their workflow and page. Exported for tests. */
export function failedChecks(rollup: readonly RollupEntry[] | null | undefined): FailedCheck[] {
  const out: FailedCheck[] = [];
  for (const c of rollup ?? []) {
    if (!FAIL.has((c.conclusion || c.state || "").toUpperCase())) continue;
    out.push({ name: c.name ?? c.context ?? "check", workflow: c.workflowName || null, url: c.detailsUrl || c.targetUrl || null });
    if (out.length >= 8) break;
  }
  return out;
}

/** Counts a statusCheckRollup. Exported for tests. */
export function summarizeChecks(rollup: readonly RollupEntry[] | null | undefined): CheckSummary {
  const out: CheckSummary = { passing: 0, failing: 0, pending: 0, failed: [] };
  for (const c of rollup ?? []) {
    const verdict = (c.conclusion || c.state || "").toUpperCase();
    const name = c.name ?? c.context ?? "check";
    if (FAIL.has(verdict)) {
      out.failing++;
      if (out.failed.length < 8) out.failed.push(name);
    } else if (PASS.has(verdict) && (c.status ?? "COMPLETED").toUpperCase() === "COMPLETED") out.passing++;
    else out.pending++;
  }
  return out;
}

/** owner, repo and number from a PR URL, on github.com or a configured GitHub Enterprise host. */
export function parsePrUrl(url: string): { owner: string; repo: string; number: number } | null {
  const m = /^https?:\/\/[^/\s]+\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?=[/?#]|$)/i.exec(url.trim());
  if (!m) return null;
  const number = Number(m[3]);
  return Number.isSafeInteger(number) ? { owner: m[1]!, repo: m[2]!, number } : null;
}

const THREADS_QUERY =
  "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved path line comments(first:1){nodes{body author{login}}}}}}}}";

/** Unresolved review threads, or null when they couldn't be read this time. */
async function unresolvedThreads(cwd: string, url: string): Promise<ReviewThread[] | null> {
  const ref = parsePrUrl(url);
  if (!ref) return null;
  const res = await gh(cwd, ["api", "graphql", "-f", `query=${THREADS_QUERY}`, "-F", `o=${ref.owner}`, "-F", `r=${ref.repo}`, "-F", `n=${ref.number}`]);
  if (!res.ok) return null;
  try {
    type Node = { id?: string; isResolved: boolean; path: string; line: number | null; comments: { nodes: Array<{ body: string; author: { login: string } | null }> } };
    const nodes = (JSON.parse(res.stdout) as { data: { repository: { pullRequest: { reviewThreads: { nodes: Node[] } } } } }).data.repository.pullRequest.reviewThreads.nodes;
    return nodes
      .filter((n) => !n.isResolved)
      .map((n) => ({ ...(n.id ? { id: n.id } : {}), path: n.path, line: n.line, author: n.comments.nodes[0]?.author?.login ?? "someone", body: (n.comments.nodes[0]?.body ?? "").slice(0, 800) }));
  } catch {
    return null;
  }
}

/** The PR for the folder's current branch, or why there is none. `run` is the GitHub CLI call (tests give their own). */
export async function prStatus(cwd: string, run: typeof gh = gh): Promise<PrStatus> {
  const view = await run(cwd, ["pr", "view", "--json", "number,url,title,state,isDraft,mergeable,reviewDecision,headRefName,headRefOid,statusCheckRollup"]);
  const watch = watches()[norm(cwd)];
  const watching = watch ? { attempts: watch.attempts, max: watch.max } : null;
  if (!view.ok) {
    const err = view.stderr;
    // No PR, or no GitHub remote for one to live on: nothing to show, not an error. Asked first: gh's own
    // "none of the git remotes…" line ends with "gh auth login", and the no-PR line quotes the branch name.
    const nothing = /no pull requests? found|no git remotes|none of the git remotes|not a git repository/i.test(err);
    const reason = view.missing
      ? GH_MISSING
      : nothing
        ? null
        : /not logged in|not logged into|authentication required|bad credentials|http 401|gh auth login/i.test(err)
          ? "gh isn't signed in: run gh auth login on the host."
          : err.split("\n")[0]?.slice(0, 200) || "No pull request.";
    return { available: !reason || /no pull/i.test(reason), reason, pr: null, checks: EMPTY_CHECKS, threads: [], watching };
  }
  try {
    const d = JSON.parse(view.stdout) as {
      number: number;
      url: string;
      title: string;
      state: string;
      isDraft: boolean;
      mergeable: string;
      reviewDecision: string | null;
      headRefName: string;
      headRefOid: string;
      statusCheckRollup: RollupEntry[] | null;
    };
    const pr: PrInfo = {
      number: d.number,
      url: d.url,
      title: d.title,
      state: d.state,
      draft: d.isDraft,
      mergeable: d.mergeable,
      review: d.reviewDecision || null,
      branch: d.headRefName,
      head: d.headRefOid,
    };
    const threads = d.state === "OPEN" ? await unresolvedThreads(cwd, d.url) : [];
    return { available: true, reason: null, pr, checks: summarizeChecks(d.statusCheckRollup), threads: threads ?? [], threadsKnown: d.state !== "OPEN" || threads !== null, watching, failedChecks: failedChecks(d.statusCheckRollup) };
  } catch {
    return { available: true, reason: "Couldn't read gh's answer.", pr: null, checks: EMPTY_CHECKS, threads: [], watching };
  }
}

/** The failed jobs' logs for the PR's head commit, trimmed to the lines that matter. */
export async function failedLog(cwd: string, head: string): Promise<{ jobs: string[]; excerpt: string } | null> {
  const list = await gh(cwd, ["run", "list", "--commit", head, "--json", "databaseId,name,conclusion,status", "--limit", "20"]);
  if (!list.ok) return null;
  let runs: Array<{ databaseId: number; name: string; conclusion: string; status: string }> = [];
  try {
    runs = JSON.parse(list.stdout);
  } catch {
    return null;
  }
  const failed = runs.filter((r) => FAIL.has((r.conclusion ?? "").toUpperCase())).slice(0, 2);
  if (!failed.length) return null;
  const parts: string[] = [];
  for (const run of failed) {
    const log = await gh(cwd, ["run", "view", String(run.databaseId), "--log-failed"], 60_000);
    if (log.ok && log.stdout.trim()) parts.push(`### ${run.name}\n${failureExcerpt(log.stdout, 3000)}`);
  }
  return { jobs: failed.map((r) => r.name), excerpt: parts.join("\n\n") || "(the log couldn't be read; open the run on GitHub)" };
}

/** The message Fix CI sends. Exported for tests. */
export function fixCiPrompt(pr: { number: number; url: string }, jobs: readonly string[], excerpt: string): string {
  return [
    `CI failed on PR #${pr.number} (${jobs.join(", ") || "a job"}): ${pr.url}`,
    "",
    "The failing part of the log:",
    "```",
    excerpt.slice(0, 6000),
    "```",
    "",
    "Find the root cause and fix it with the smallest change. Run the project check, then commit and push to this branch. Don't skip or weaken the failing test.",
  ].join("\n");
}

/** The message "Address review" sends. Exported for tests. */
export function reviewPrompt(pr: { number: number }, threads: readonly ReviewThread[]): string {
  return [
    `PR #${pr.number} has ${threads.length} unresolved review comment${threads.length === 1 ? "" : "s"}:`,
    "",
    ...threads.slice(0, 20).map((t) => `- ${t.path}${t.line ? `:${t.line}` : ""} (${t.author}): ${t.body.replace(/\s+/g, " ").slice(0, 400)}`),
    "",
    "Address each one or say why not. Run the project check, then commit and push.",
  ].join("\n");
}

// ── Watch until green ───────────────────────────────────────────────────────────────────────────

type Watch = { cwd: string; agentId: string; attempts: number; max: number; fixedSha: string | null; startedAt: string; sendErrors?: number; readErrors?: number };
/** Fix CI couldn't reach the agent this many ticks in a row: stop and say so instead of retrying forever. */
const MAX_SEND_ERRORS = 3;
/** A read that couldn't answer, or an agent that couldn't be read, this many looks in a row ends the watch. */
const MAX_READ_ERRORS = 3;
const WATCH_KEY = "prWatch";
const norm = normPath;
let watchSeq = 0;
/** Unique per watch, even when one is started in the same millisecond as the one it replaces. */
const watchToken = (): string => `${Date.now().toString(36)}-${(++watchSeq).toString(36)}`;
function watches(): Record<string, Watch> {
  return { ...((faroState.get(WATCH_KEY) as unknown as Record<string, Watch> | undefined) ?? {}) };
}
function saveWatches(all: Record<string, Watch>): void {
  faroState.set(WATCH_KEY, JSON.parse(JSON.stringify(all)));
}

export type PrNotice = { title: string; body: string; key: string; agentId: string };

export class PrWatch {
  private ticking = false;
  private readonly notify: (note: PrNotice) => Promise<void>;
  /** GitHub, injectable so a test can watch a PR without gh. */
  private readonly read: (cwd: string) => Promise<PrStatus>;

  constructor(notify: (note: PrNotice) => Promise<void>, read: (cwd: string) => Promise<PrStatus> = prStatus) {
    this.notify = notify;
    this.read = read;
  }

  watch(cwd: string, agentId: string, max: number): void {
    const all = watches();
    const cap = Number.isFinite(max) ? Math.trunc(max) : 3;
    all[norm(cwd)] = { cwd, agentId, attempts: 0, max: Math.max(1, Math.min(5, cap)), fixedSha: null, startedAt: watchToken() };
    saveWatches(all);
  }

  unwatch(cwd: string): boolean {
    const all = watches();
    const had = !!all[norm(cwd)];
    delete all[norm(cwd)];
    saveWatches(all);
    return had;
  }

  /** Sends Fix CI to the agent. Returns what happened, for a toast. */
  async fix(paseo: PaseoApi, cwd: string, agentId: string, status?: PrStatus): Promise<string> {
    const s = status ?? (await this.read(cwd));
    if (!s.pr) return s.reason ?? "No pull request for this branch.";
    if (s.pr.state !== "OPEN") return `PR #${s.pr.number} is ${s.pr.state.toLowerCase()}.`;
    if (!s.checks.failing) return s.checks.pending ? "Checks are still running." : "Nothing is failing.";
    const log = await failedLog(cwd, s.pr.head);
    const jobs = log?.jobs.length ? log.jobs : s.checks.failed;
    await paseo.agents.ref(agentId).send(fixCiPrompt(s.pr, jobs, log?.excerpt ?? "(no failed run found for the head commit; the failure may come from an external check)"));
    return `Sent ${jobs.length} failing job${jobs.length === 1 ? "" : "s"} to the agent.`;
  }

  /** Every couple of minutes: green → push and stop; red on a new commit → one more fix; out of tries → push and stop. */
  async tick(paseo: PaseoApi): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const [key, seen] of Object.entries(watches())) {
        let w = seen;
        const done = async (title: string, body: string) => {
          // A watch started meanwhile (Start again, or a new thread) owns the folder now: this look
          // must not remove it or report on it.
          if (watches()[key]?.startedAt !== w.startedAt) return;
          this.unwatchKey(key);
          return this.notify({ title, body, key: `pr:${key}:${title}`.slice(0, 128), agentId: w.agentId });
        };
        // A single timeout, auth hiccup or daemon restart is not the end of a watch: only the third
        // look in a row that couldn't answer is.
        const bump = async (reason: string): Promise<void> => {
          const n = (w.readErrors ?? 0) + 1;
          if (n >= MAX_READ_ERRORS) {
            await done("PR watch stopped", reason);
            return;
          }
          const all = watches();
          if (all[key]?.startedAt !== w.startedAt) return;
          all[key] = { ...all[key]!, readErrors: n };
          saveWatches(all);
          w = { ...w, readErrors: n };
        };
        const clear = (): void => {
          if (!w.readErrors) return;
          const all = watches();
          if (all[key]?.startedAt !== w.startedAt) return;
          all[key] = { ...all[key]!, readErrors: 0 };
          saveWatches(all);
          w = { ...w, readErrors: 0 };
        };
        let s: PrStatus | null;
        try {
          s = await this.read(w.cwd);
        } catch {
          s = null;
        }
        if (!s) {
          await bump(`Faro couldn't read the pull request ${MAX_READ_ERRORS} times in a row.`);
          continue;
        }
        if (!s.pr && s.available === false) {
          await bump(s.reason ?? `Faro couldn't read the pull request ${MAX_READ_ERRORS} times in a row.`);
          continue;
        }
        if (!s.pr) {
          await done("PR watch stopped", s.reason ?? "There's no pull request for this branch.");
          continue;
        }
        if (s.pr.state !== "OPEN") {
          await done(`PR #${s.pr.number} ${s.pr.state.toLowerCase()}`, s.pr.title);
          continue;
        }
        if (!s.checks.pending && !s.checks.failing) {
          await done(`PR #${s.pr.number} is green`, `${s.pr.title}${w.attempts ? ` · after ${w.attempts} fix${w.attempts === 1 ? "" : "es"}` : ""}`);
          continue;
        }
        let refreshed: { agent?: unknown } | null;
        try {
          refreshed = await paseo.agents.ref(w.agentId).refresh();
        } catch {
          await bump(`Faro couldn't read the agent that fixes it ${MAX_READ_ERRORS} times in a row.`);
          continue;
        }
        const agent = refreshed?.agent as { status?: string; archivedAt?: string | null } | undefined;
        clear();
        // An archived thread is done working: watching its branch would only poll GitHub forever.
        if (!agent || agent.archivedAt) {
          await done("PR watch stopped", "The agent fixing it is gone.");
          continue;
        }
        if (s.checks.pending) continue;
        // Already sent this commit's failure: wait for the agent's push.
        if (w.fixedSha === s.pr.head) continue;
        if (agent.status === "running") continue;
        if (w.attempts >= w.max) {
          await done(`PR #${s.pr.number} is still red`, `${w.attempts} fixes tried; ${s.checks.failed.join(", ") || "checks"} still failing. It needs you.`);
          continue;
        }
        // The watch was stopped while this look was reading: don't send a fix nobody watches.
        if (watches()[key]?.startedAt !== w.startedAt) continue;
        // Only a fix that reached the agent spends a try; a send that failed is retried next tick.
        const error = await this.fix(paseo, w.cwd, w.agentId, s).then(
          () => null,
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
        const all = watches();
        if (all[key]?.startedAt !== w.startedAt) continue;
        if (error === null) {
          all[key] = { ...all[key]!, attempts: w.attempts + 1, fixedSha: s.pr.head, sendErrors: 0 };
          saveWatches(all);
          continue;
        }
        console.error("Faro: PR fix:", error);
        const errors = (w.sendErrors ?? 0) + 1;
        if (errors >= MAX_SEND_ERRORS) {
          await done("PR watch stopped", `Fix CI couldn't reach the agent ${errors} times: ${error.slice(0, 200)}`);
          continue;
        }
        all[key] = { ...all[key]!, sendErrors: errors };
        saveWatches(all);
      }
    } finally {
      this.ticking = false;
    }
  }

  private unwatchKey(key: string): void {
    const all = watches();
    delete all[key];
    saveWatches(all);
  }
}

// ── Merge ──────────────────────────────────────────────────────────────────────────────────────

export type MergeDeps = {
  status: (cwd: string) => Promise<PrStatus>;
  /** What holds the merge: skipped tests nobody decided about (8.5c), and since 1.13 secrets, hidden characters and lookalike packages nobody kept. */
  hold: (cwd: string) => Promise<{ n: number; items: string[]; counts?: HeldCounts }>;
  gh: typeof gh;
};

export type MergeResult = { message: string; merged: boolean; anyway: boolean; held: number; number: number | null; counts?: HeldCounts | null };

/**
 * Squash-merges the PR, only as it was shown: open, not a draft, no conflicts, no check failing
 * or still running, and the head commit the status was read at (a push in between refuses).
 * A skipped test the diff added holds the merge until you decide (Unskip and fix, or keep it
 * skipped with a reason): the refusal starts with "Held:". `anyway` merges past that hold, and the
 * result says so, so the thread and the PR can carry a line about it.
 */
export async function mergePrDetailed(cwd: string, opts: { anyway?: boolean } = {}, deps: Partial<MergeDeps> = {}): Promise<MergeResult> {
  const status = deps.status ?? prStatus;
  const run = deps.gh ?? gh;
  const s = await status(cwd);
  const none = (message: string): MergeResult => ({ message, merged: false, anyway: false, held: 0, number: s.pr?.number ?? null });
  if (!s.pr) return none(s.reason ?? "No pull request for this branch.");
  if (s.pr.state !== "OPEN") return none(`PR #${s.pr.number} is ${s.pr.state.toLowerCase()}.`);
  if (s.pr.draft) throw new Error(`PR #${s.pr.number} is a draft. Mark it ready for review first.`);
  if (s.pr.mergeable === "CONFLICTING") throw new Error(`PR #${s.pr.number} has conflicts with its base.`);
  if (s.checks.failing) throw new Error(`${s.checks.failing} check${s.checks.failing === 1 ? " is" : "s are"} failing.`);
  if (s.checks.pending) throw new Error(`${s.checks.pending} check${s.checks.pending === 1 ? " is" : "s are"} still running.`);
  // A read that failed says nothing about the unresolved comments: never merge as if there were none.
  if (s.threadsKnown === false) throw new Error(`Faro couldn't read the review comments on PR #${s.pr.number} just now; try again in a moment.`);
  const hold = await (deps.hold ?? mergeHold)(cwd);
  // Skipped tests only read as in 1.12; a secret, hidden characters or a lookalike package say what they are.
  const counts: HeldCounts = hold.counts ?? { secrets: 0, hidden: 0, deps: 0, skipped: hold.n };
  if (hold.n > 0 && !opts.anyway) {
    const where = hold.items.slice(0, 3).join(", ");
    const ask = counts.skipped === hold.n ? "Unskip and fix it, or keep it skipped with a reason." : "Fix it, or keep it with a reason in the Overview's hard checks.";
    throw new Error(`${heldWords(counts)}${where ? `: ${where}` : ""}. ${ask}`);
  }
  // SHA-1 and SHA-256 repositories both have full object ids: never merge a different commit than the one shown.
  const pinned = /^[0-9a-f]{40,64}$/i.test(s.pr.head) ? ["--match-head-commit", s.pr.head] : [];
  const res = await run(cwd, ["pr", "merge", String(s.pr.number), "--squash", ...pinned], 60_000);
  if (!res.ok) throw new Error(res.stderr.split("\n")[0]?.slice(0, 300) || "gh couldn't merge it.");
  const anyway = hold.n > 0;
  return { message: anyway ? `Merged PR #${s.pr.number} anyway: ${heldPhrase(counts)} left as it was.` : `Merged PR #${s.pr.number}.`, merged: true, anyway, held: hold.n, number: s.pr.number, counts: anyway ? counts : null };
}

/** The merge as the Merge button and the older RPC use it: the message only. */
export async function mergePr(cwd: string, opts: { anyway?: boolean } = {}, deps: Partial<MergeDeps> = {}): Promise<string> {
  return (await mergePrDetailed(cwd, opts, deps)).message;
}

export { isHold };

// ── A comment on the PR ────────────────────────────────────────────────────────────────────────

/** A comment on the folder's PR, written by an action of yours (a skip you kept, with your reason). */
export async function commentPr(cwd: string, body: string, deps: { status?: (cwd: string) => Promise<PrStatus>; gh?: typeof gh } = {}): Promise<boolean> {
  const s = await (deps.status ?? prStatus)(cwd);
  if (!s.pr || s.pr.state !== "OPEN") return false;
  const res = await (deps.gh ?? gh)(cwd, ["pr", "comment", String(s.pr.number), "--body", body.slice(0, 4000)], 30_000);
  return res.ok;
}

// ── A draft PR ─────────────────────────────────────────────────────────────────────────────────

export type OpenDraftPrInput = {
  cwd: string;
  /** The branch the PR merges into: a stacked PR names the one below it. */
  base: string;
  /** The branch with the work. It has to be on the remote already unless `push` is set. */
  head: string;
  title: string;
  body: string;
  /** Push `head` to origin first. Off unless the caller was told to by you: nothing here pushes on its own. */
  push?: boolean;
};

const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)[\w./@+-]{1,200}$/;

/**
 * Opens a DRAFT pull request with the GitHub CLI and returns where it is. A draft can't merge and
 * asks nobody for a review, so it is safe to create on your behalf; it still goes to the remote, so
 * the caller decides (from an action of yours) whether to `push` the head branch first.
 * Arguments go to gh as an array, never through a shell. Exported for the stacked-PR flow.
 */
export async function openDraftPr(
  input: OpenDraftPrInput,
  deps: { gh?: typeof gh; push?: (cwd: string, head: string) => Promise<void> } = {},
): Promise<{ url: string; number: number }> {
  const { cwd, base, head } = input;
  if (!BRANCH.test(base) || !BRANCH.test(head)) throw new Error("That isn't a branch name.");
  if (base === head) throw new Error("A pull request needs two different branches.");
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 240);
  if (!title) throw new Error("A pull request needs a title.");
  if (input.push) {
    const push =
      deps.push ??
      (async (dir: string, branch: string) => {
        const { git } = await import("./git");
        await git(dir, ["push", "--set-upstream", "origin", branch], { timeout: 120_000 });
      });
    await push(cwd, head);
  }
  const res = await (deps.gh ?? gh)(cwd, ["pr", "create", "--draft", "--base", base, "--head", head, "--title", title, "--body", input.body.slice(0, 60_000)], 60_000);
  if (!res.ok) throw new Error(res.stderr.split("\n").find((l) => l.trim())?.slice(0, 300) || "gh couldn't open the pull request.");
  const found = /https?:\/\/[^\s]+\/pull\/\d+/i.exec(res.stdout)?.[0] ?? "";
  const ref = parsePrUrl(found);
  if (!ref || !found) throw new Error("gh didn't say where the pull request is.");
  // Keep the host gh answered with: a GitHub Enterprise URL stays on its own server.
  return { url: found, number: ref.number };
}

// ── Fix per check and per comment ──────────────────────────────────────────────────────────────

/**
 * A failed run's log by job. `gh run view --log-failed` prefixes each line with the job, the step
 * and a timestamp, separated by tabs; the job's own lines are what its Fix is shown. Exported for tests.
 */
export function splitFailedLog(log: string): Record<string, string> {
  const jobs: Record<string, string[]> = {};
  for (const raw of log.split(/\r?\n/)) {
    const m = /^([^\t]+)\t[^\t]*\t(.*)$/.exec(raw);
    if (!m) continue;
    const text = m[2]!.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, "");
    (jobs[m[1]!] ??= []).push(text);
  }
  const out: Record<string, string> = {};
  for (const [job, lines] of Object.entries(jobs)) out[job] = failureExcerpt(lines.join("\n"), 3000);
  return out;
}

const excerpts = new Map<string, { at: number; jobs: Record<string, string> }>();
const EXCERPT_MS = 10 * 60_000;

/** The failing jobs' log excerpts for a commit, once per commit for ten minutes. Empty when gh can't read them. */
export async function jobExcerpts(cwd: string, head: string, deps: { gh?: typeof gh; now?: number } = {}): Promise<Record<string, string>> {
  const run = deps.gh ?? gh;
  const now = deps.now ?? Date.now();
  const key = `${normPath(cwd)}:${head}`;
  const hit = excerpts.get(key);
  if (hit && now - hit.at < EXCERPT_MS) return hit.jobs;
  const list = await run(cwd, ["run", "list", "--commit", head, "--json", "databaseId,name,conclusion,status", "--limit", "20"]);
  let runs: Array<{ databaseId: number; conclusion: string }> = [];
  try {
    runs = list.ok ? JSON.parse(list.stdout) : [];
  } catch {
    runs = [];
  }
  const jobs: Record<string, string> = {};
  for (const r of runs.filter((x) => FAIL.has((x.conclusion ?? "").toUpperCase())).slice(0, 3)) {
    const log = await run(cwd, ["run", "view", String(r.databaseId), "--log-failed"], 60_000);
    if (log.ok && log.stdout.trim()) Object.assign(jobs, splitFailedLog(log.stdout));
  }
  excerpts.set(key, { at: now, jobs });
  if (excerpts.size > 20) excerpts.delete(excerpts.keys().next().value as string);
  return jobs;
}

/** What Fix sends for one failing check. Exported for tests. */
export function fixCheckPrompt(pr: { number: number; url: string }, check: { name: string; workflow?: string | null }, excerpt: string | null): string {
  return [
    `CI check "${check.name}"${check.workflow ? ` (workflow ${check.workflow})` : ""} failed on PR #${pr.number}: ${pr.url}`,
    "",
    ...(excerpt ? ["The failing part of its log:", "```", excerpt.slice(0, 5000), "```", ""] : ["(Its log couldn't be read here; open the run on GitHub.)", ""]),
    "Find the root cause and fix it with the smallest change. Run the project check, then commit and push to this branch. Don't skip or weaken the failing test.",
  ].join("\n");
}

/** One review comment, as a message of its own. Exported for tests. */
export function fixThreadPrompt(pr: { number: number }, thread: ReviewThread): string {
  return reviewPrompt(pr, [thread]);
}

/** Several fixes as one message: the failing checks and the review comments, in one pass. Exported for tests. */
export function fixAllPrompt(pr: { number: number; url: string }, checks: ReadonlyArray<{ name: string; workflow?: string | null; excerpt: string | null }>, threads: readonly ReviewThread[]): string {
  const out = [`PR #${pr.number} has ${checks.length + threads.length} things to fix: ${pr.url}`, ""];
  if (checks.length) {
    out.push("## Failing checks", "");
    for (const c of checks) {
      out.push(`### ${c.name}${c.workflow ? ` (${c.workflow})` : ""}`);
      out.push(...(c.excerpt ? ["```", c.excerpt.slice(0, 2500), "```"] : ["(its log couldn't be read here)"]), "");
    }
  }
  if (threads.length) {
    out.push("## Unresolved review comments", "");
    for (const t of threads.slice(0, 20)) out.push(`- ${t.path}${t.line ? `:${t.line}` : ""} (${t.author}): ${t.body.replace(/\s+/g, " ").slice(0, 400)}`);
    out.push("");
  }
  out.push("Fix all of it in one pass with the smallest changes. Run the project check, then commit and push to this branch. Don't skip or weaken a failing test; for a review comment, address it or say why not.");
  return out.join("\n");
}

export const threadKey = (t: ReviewThread): string => t.id ?? `${t.path}:${t.line ?? 0}`;

export { PRFIX_META, combineFix, mergeFix, queuedFixKeys, readPendingFix, type FixPart, type PendingFix };

export type FixDeps = {
  /** The agent: its status and metadata, fresh. `archived`: the thread is archived, so nothing may be sent to it. */
  agent: (agentId: string) => Promise<{ status: string | undefined; metadata: Record<string, unknown> | null; archived?: boolean } | null>;
  send: (agentId: string, text: string) => Promise<void>;
  queue: {
    read: (agentId: string) => Promise<string[]>;
    add: (agentId: string, text: string) => Promise<void>;
    remove: (agentId: string, index: number) => Promise<void>;
  };
  setPending: (agentId: string, value: PendingFix | null) => Promise<void>;
};

/** One send/queue operation per agent at a time: two Fix buttons must not both read the same queue and each add an item. */
const fixQueue = new Map<string, Promise<unknown>>();
function inFixQueue<T>(agentId: string, job: () => Promise<T>): Promise<T> {
  const prev = fixQueue.get(agentId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(job);
  const settled = next.catch(() => undefined);
  fixQueue.set(agentId, settled);
  void settled.then(() => {
    if (fixQueue.get(agentId) === settled) fixQueue.delete(agentId);
  });
  return next;
}

/**
 * Sends fixes to the agent now, or, while it works, queues them for the end of its turn (Faro's
 * own queue: it sends when the turn ends well and waits when it asks you something). A second
 * fix asked for meanwhile replaces the first with one message covering both.
 */
export function sendFix(agentId: string, parts: readonly FixPart[], deps: FixDeps): Promise<{ queued: boolean; merged: boolean; duplicate: boolean }> {
  return inFixQueue(agentId, () => sendFixNow(agentId, parts, deps));
}

async function sendFixNow(agentId: string, parts: readonly FixPart[], deps: FixDeps): Promise<{ queued: boolean; merged: boolean; duplicate: boolean }> {
  const snap = await deps.agent(agentId);
  if (!snap) throw new Error("The agent isn't there.");
  if (snap.archived) throw new Error("The agent is archived.");
  const busy = snap.status === "running" || snap.status === "initializing";
  if (!busy) {
    await deps.send(agentId, combineFix(parts));
    await deps.setPending(agentId, null).catch(() => undefined);
    return { queued: false, merged: false, duplicate: false };
  }
  const queue = await deps.queue.read(agentId);
  const { next, replace, duplicate } = mergeFix(readPendingFix(snap.metadata), queue, parts);
  if (duplicate) return { queued: true, merged: false, duplicate: true };
  let merged = false;
  if (replace >= 0) {
    const old = queue[replace]!;
    // The queue moves underneath us: a turn ending sends its first item, so the index read above
    // may name another message now. Find the item being replaced as the queue is at this moment,
    // and only add the new one when it already went out: never remove a message that isn't ours.
    const live = await deps.queue.read(agentId);
    const at = live.indexOf(old);
    if (at >= 0) {
      merged = true;
      await deps.queue.remove(agentId, at);
      try {
        await deps.queue.add(agentId, next.combined);
      } catch (error) {
        await deps.queue.add(agentId, old).catch(() => undefined);
        throw error;
      }
    } else await deps.queue.add(agentId, next.combined);
  } else await deps.queue.add(agentId, next.combined);
  await deps.setPending(agentId, next);
  return { queued: true, merged, duplicate: false };
}
