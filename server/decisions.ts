/**
 * Home's decisions (2.0): what waits on you besides a permission or a question, in one call. PRs under care come
 * from their last look (no GitHub call). For the folders Home asks about (the threads in its Now list), the PR is
 * read with the GitHub CLI at most every two minutes per folder, a folder outside git never. pstack findings that
 * reproduced in the last day come from memory. Nothing here merges, fixes or sends: the rows' buttons do, by the
 * RPCs they already had.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { normPath } from "../shared/path";
import { homeDecisions, type DecisionFindings, type DecisionPr } from "../shared/review-contracts";
import { recentReports } from "./interrogate";
import { repoTop } from "./lab";
import { prStatus, type PrStatus } from "./pr";

/** How long a folder's PR read stands before it is read again. */
export const DECISION_TTL_MS = 120_000;
const DAY = 24 * 3600 * 1000;

type Read = { at: number; pr: DecisionPr | null };
const reads = new Map<string, Read>();
const inflight = new Map<string, Promise<DecisionPr | null>>();

/**
 * A folder's PR as a decision, or null: open, and either red (a failing check or an open comment) or ready (green or
 * no checks, nothing open, not a draft, mergeable, no changes requested). Still running is no decision yet.
 */
export function prDecision(cwd: string, s: Pick<PrStatus, "pr" | "checks" | "threads">): DecisionPr | null {
  const pr = s.pr;
  if (!pr || pr.state !== "OPEN") return null;
  const threads = s.threads.length;
  const base = { cwd, agentId: null, number: pr.number, title: pr.title.slice(0, 300), failed: s.checks.failed.slice(0, 8), threads, held: null };
  if (s.checks.failing > 0 || threads > 0) return { ...base, state: "red" };
  if (s.checks.pending > 0 || pr.draft || pr.mergeable !== "MERGEABLE" || pr.review === "CHANGES_REQUESTED") return null;
  return { ...base, state: "ready" };
}

async function readFolder(cwd: string, now: number, status: typeof prStatus): Promise<DecisionPr | null> {
  const key = normPath(cwd);
  const known = reads.get(key);
  if (known && now - known.at < DECISION_TTL_MS) return known.pr;
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    // A chat or any folder outside git has no PR: no gh call for it.
    const pr = (await repoTop(cwd).catch(() => null)) ? prDecision(cwd, await status(cwd)) : null;
    reads.set(key, { at: Date.now(), pr });
    while (reads.size > 64) reads.delete(reads.keys().next().value as string);
    return pr;
  })()
    .catch(() => null)
    .finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

export type DecisionDeps = {
  /** The PRs under care that wait on you (pr-wire's `waiting`). */
  waiting: () => ReadonlyArray<{ cwd: string; agentId: string; number: number; state: "ready" | "held" | "red"; failed: string[]; threads: number; held: string | null }>;
  /** For tests: the PR read. */
  status?: typeof prStatus;
  now?: () => number;
};

export async function decisions(cwds: readonly string[], deps: DecisionDeps): Promise<{ prs: DecisionPr[]; findings: DecisionFindings[] }> {
  const now = deps.now?.() ?? Date.now();
  const cared = deps.waiting().map((w) => ({ ...w, title: "" }));
  const caredKeys = new Set(cared.map((w) => normPath(w.cwd)));
  // A folder under care is already counted, from its own last look.
  const asked = [...new Set(cwds.filter((c) => c.trim() && !caredKeys.has(normPath(c))))].slice(0, 8);
  const read = await Promise.all(asked.map((cwd) => readFolder(cwd, now, deps.status ?? prStatus)));
  const prs = [...cared, ...read.filter((p): p is DecisionPr => p !== null)].slice(0, 20);
  const findings = recentReports(now - DAY)
    .slice(0, 10)
    .map((r) => {
      const kept = r.findings.filter((f) => f.verified);
      return {
        cwd: r.cwd,
        ranAt: r.ranAt,
        count: kept.length,
        items: kept.slice(0, 3).map((f) => ({ id: f.id.slice(0, 200), title: f.title.slice(0, 300), where: f.files?.find((x) => x.trim())?.slice(0, 300) ?? null })),
      };
    });
  return { prs, findings };
}

export function registerDecisions(server: PluginServerContext, deps: DecisionDeps): void {
  server.handle(homeDecisions, async ({ cwds }) => decisions(cwds, deps));
}

/** For tests. */
export function resetDecisions(): void {
  reads.clear();
  inflight.clear();
}
