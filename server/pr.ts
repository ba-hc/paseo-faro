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

export type CheckSummary = { passing: number; failing: number; pending: number; failed: string[] };
export type ReviewThread = { path: string; line: number | null; author: string; body: string };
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
};

const EMPTY_CHECKS: CheckSummary = { passing: 0, failing: 0, pending: 0, failed: [] };
const FAIL = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const PASS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

type RollupEntry = { name?: string; context?: string; status?: string; conclusion?: string | null; state?: string };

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

/** owner, repo and number from a PR URL. */
export function parsePrUrl(url: string): { owner: string; repo: string; number: number } | null {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

const THREADS_QUERY =
  "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved path line comments(first:1){nodes{body author{login}}}}}}}}";

async function unresolvedThreads(cwd: string, url: string): Promise<ReviewThread[]> {
  const ref = parsePrUrl(url);
  if (!ref) return [];
  const res = await gh(cwd, ["api", "graphql", "-f", `query=${THREADS_QUERY}`, "-F", `o=${ref.owner}`, "-F", `r=${ref.repo}`, "-F", `n=${ref.number}`]);
  if (!res.ok) return [];
  try {
    type Node = { isResolved: boolean; path: string; line: number | null; comments: { nodes: Array<{ body: string; author: { login: string } | null }> } };
    const nodes = (JSON.parse(res.stdout) as { data: { repository: { pullRequest: { reviewThreads: { nodes: Node[] } } } } }).data.repository.pullRequest.reviewThreads.nodes;
    return nodes
      .filter((n) => !n.isResolved)
      .map((n) => ({ path: n.path, line: n.line, author: n.comments.nodes[0]?.author?.login ?? "someone", body: (n.comments.nodes[0]?.body ?? "").slice(0, 800) }));
  } catch {
    return [];
  }
}

/** The PR for the folder's current branch, or why there is none. */
export async function prStatus(cwd: string): Promise<PrStatus> {
  const view = await gh(cwd, ["pr", "view", "--json", "number,url,title,state,isDraft,mergeable,reviewDecision,headRefName,headRefOid,statusCheckRollup"]);
  const watch = watches()[norm(cwd)];
  const watching = watch ? { attempts: watch.attempts, max: watch.max } : null;
  if (!view.ok) {
    const err = view.stderr;
    const reason = view.missing
      ? GH_MISSING
      : /auth|login/i.test(err)
        ? "gh isn't signed in: run gh auth login on the host."
        : /no pull requests? found/i.test(err)
          ? null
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
    return { available: true, reason: null, pr, checks: summarizeChecks(d.statusCheckRollup), threads, watching };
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

type Watch = { cwd: string; agentId: string; attempts: number; max: number; fixedSha: string | null; startedAt: string; sendErrors?: number };
/** Fix CI couldn't reach the agent this many ticks in a row: stop and say so instead of retrying forever. */
const MAX_SEND_ERRORS = 3;
const WATCH_KEY = "prWatch";
const norm = normPath;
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

  constructor(notify: (note: PrNotice) => Promise<void>) {
    this.notify = notify;
  }

  watch(cwd: string, agentId: string, max: number): void {
    const all = watches();
    all[norm(cwd)] = { cwd, agentId, attempts: 0, max: Math.max(1, Math.min(5, max)), fixedSha: null, startedAt: new Date().toISOString() };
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
    const s = status ?? (await prStatus(cwd));
    if (!s.pr) return s.reason ?? "No pull request for this branch.";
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
      for (const [key, w] of Object.entries(watches())) {
        const s = await prStatus(w.cwd).catch(() => null);
        if (!s) continue;
        const done = (title: string, body: string) => {
          this.unwatchKey(key);
          return this.notify({ title, body, key: `pr:${key}:${title}`.slice(0, 128), agentId: w.agentId });
        };
        if (!s.pr) {
          if (s.reason) await done("PR watch stopped", s.reason);
          continue;
        }
        if (s.pr.state !== "OPEN") {
          await done(`PR #${s.pr.number} ${s.pr.state.toLowerCase()}`, s.pr.title);
          continue;
        }
        if (s.checks.pending) continue;
        if (!s.checks.failing) {
          await done(`PR #${s.pr.number} is green`, `${s.pr.title}${w.attempts ? ` · after ${w.attempts} fix${w.attempts === 1 ? "" : "es"}` : ""}`);
          continue;
        }
        // Already sent this commit's failure: wait for the agent's push.
        if (w.fixedSha === s.pr.head) continue;
        const agent = (await paseo.agents.ref(w.agentId).refresh().catch(() => null))?.agent as { status?: string } | undefined;
        if (!agent) {
          await done("PR watch stopped", "The agent fixing it is gone.");
          continue;
        }
        if (agent.status === "running") continue;
        if (w.attempts >= w.max) {
          await done(`PR #${s.pr.number} is still red`, `${w.attempts} fixes tried; ${s.checks.failed.join(", ") || "checks"} still failing. It needs you.`);
          continue;
        }
        // Only a fix that reached the agent spends a try; a send that failed is retried next tick.
        const error = await this.fix(paseo, w.cwd, w.agentId, s).then(
          () => null,
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
        const all = watches();
        if (!all[key]) continue;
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

/**
 * Squash-merges the PR, only as it was shown: open, not a draft, no conflicts, no check failing
 * or still running, and the head commit the status was read at (a push in between refuses).
 */
export async function mergePr(cwd: string): Promise<string> {
  const s = await prStatus(cwd);
  if (!s.pr) return s.reason ?? "No pull request for this branch.";
  if (s.pr.state !== "OPEN") return `PR #${s.pr.number} is ${s.pr.state.toLowerCase()}.`;
  if (s.pr.draft) throw new Error(`PR #${s.pr.number} is a draft. Mark it ready for review first.`);
  if (s.pr.mergeable === "CONFLICTING") throw new Error(`PR #${s.pr.number} has conflicts with its base.`);
  if (s.checks.failing) throw new Error(`${s.checks.failing} check${s.checks.failing === 1 ? " is" : "s are"} failing.`);
  if (s.checks.pending) throw new Error(`${s.checks.pending} check${s.checks.pending === 1 ? " is" : "s are"} still running.`);
  const pinned = /^[0-9a-f]{40}$/i.test(s.pr.head) ? ["--match-head-commit", s.pr.head] : [];
  const res = await gh(cwd, ["pr", "merge", String(s.pr.number), "--squash", ...pinned], 60_000);
  if (!res.ok) throw new Error(res.stderr.split("\n")[0]?.slice(0, 300) || "gh couldn't merge it.");
  return `Merged PR #${s.pr.number}.`;
}
