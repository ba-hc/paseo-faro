/**
 * Interrogate (Faro 1.25, after pstack's interrogate skill): adversarial findings on the working diff, kept only with proof.
 *
 * On your tap the daemon reads the diff (`git diff HEAD`, plus untracked file names), optionally asks two read-only adversaries on
 * different vendors (the same hidden helpers the critic uses: ask mode, archived when they answer), and takes any candidate findings you
 * pass. Every candidate's command is then re-run in the repository, read-only commands only, with a bounded timeout; a finding is kept
 * only when the run proves it (non-zero exit, or output that doesn't match what a correct build prints). Style nits and unproven
 * claims are dropped and counted. Reports are kept in memory, the last one for each of at most 50 repositories.
 *
 * Nothing runs unless you ask: no timer, no hook, no prompt or tool text for the lead.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { FaroValues } from "../shared/contracts";
import { normPath } from "../shared/path";
import { vendorOf } from "../shared/router";
import {
  interrogatePrompt,
  interrogateRead,
  interrogateRun,
  isSafeProofCommand,
  mergeInterrogateFindings,
  parseInterrogateAnswer,
  proofHolds,
  type InterrogateFinding,
  type InterrogateReport,
} from "../shared/pstack";
import { runHelper } from "./critic";
import { git } from "./git";
import { repoTop } from "./lab";
import type { PaseoApi } from "./paseo";
import { runShell, type ShellRun } from "./shell";

const MAX_REPOS = 50;
const MAX_DIFF = 60_000;
const PROOF_TIMEOUT_MS = 30_000;
const PROOF_PARALLEL = 2;
const OBSERVED_MAX = 4000;

export type ProofRunner = (cwd: string, command: string, timeoutMs: number) => Promise<Pick<ShellRun, "code" | "output" | "timedOut">>;

const defaultRunner: ProofRunner = (cwd, command, timeoutMs) => runShell(cwd, command, { timeoutMs, tail: OBSERVED_MAX });

/** The last report per repository, most recently written last. */
const reports = new Map<string, InterrogateReport>();
const running = new Map<string, Promise<InterrogateReport | null>>();

function keep(key: string, report: InterrogateReport): void {
  reports.delete(key);
  reports.set(key, report);
  while (reports.size > MAX_REPOS) reports.delete(reports.keys().next().value as string);
}

/** The working diff against HEAD (the whole tree when there is no commit yet), with untracked file names, cut to size. */
export async function workingDiff(top: string, run: typeof git = git): Promise<{ diff: string; files: string[] }> {
  const head = (await run(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  const diff = await run(top, head ? ["diff", "--no-ext-diff", "--no-color", "HEAD"] : ["diff", "--no-ext-diff", "--no-color"], { timeout: 20_000 }).catch(() => "");
  const names = await run(top, head ? ["diff", "--name-only", "HEAD"] : ["diff", "--name-only"], { timeout: 10_000 }).catch(() => "");
  const fresh = await run(top, ["ls-files", "--others", "--exclude-standard"], { timeout: 10_000 }).catch(() => "");
  const files = [...new Set([...names.split("\n"), ...fresh.split("\n")].map((s) => s.trim()).filter(Boolean))];
  const extra = fresh.trim() ? `\n# untracked:\n${fresh.trim()}` : "";
  const text = diff + extra;
  return { diff: text.length > MAX_DIFF ? `${text.slice(0, MAX_DIFF)}\n# (diff cut)` : text, files };
}

/** Runs `job` over `items`, at most `n` at once. */
async function pool<T>(items: readonly T[], n: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await job(items[next++]!);
  }));
}

/**
 * Re-runs each candidate's command in `top` and sets `verified` and `observed` from what really happened. The candidate's own `verified`
 * is never trusted. A command that isn't a read-only one is not run, and the finding stays unverified.
 */
export async function reverify(top: string, candidates: readonly InterrogateFinding[], opts: { runner?: ProofRunner; timeoutMs?: number } = {}): Promise<InterrogateFinding[]> {
  const runner = opts.runner ?? defaultRunner;
  const out: InterrogateFinding[] = candidates.map((c) => ({ ...c, verified: false }));
  await pool(out.map((_, i) => i), PROOF_PARALLEL, async (i) => {
    const f = out[i]!;
    if (!f.command.trim() || !isSafeProofCommand(f.command)) return;
    try {
      const r = await runner(top, f.command.trim(), opts.timeoutMs ?? PROOF_TIMEOUT_MS);
      const observed = `${r.timedOut ? "(timed out) " : ""}exit ${r.code ?? "?"}\n${r.output}`.slice(-OBSERVED_MAX);
      out[i] = { ...f, observed, verified: proofHolds(r, f.expected) };
    } catch {
      // A run that couldn't start proves nothing.
    }
  });
  return out;
}

export type Adversary = (top: string, diff: string, intent: string) => Promise<InterrogateFinding[]>;

export type InterrogateOptions = {
  intent?: string;
  candidates?: readonly InterrogateFinding[];
  adversary?: Adversary | null;
  runner?: ProofRunner;
  timeoutMs?: number;
  now?: number;
};

/** Interrogates `cwd`'s working diff and keeps the report. Null when `cwd` isn't in a repository. */
export async function interrogate(cwd: string, opts: InterrogateOptions = {}): Promise<InterrogateReport | null> {
  const found = await repoTop(cwd);
  if (!found) return null;
  const top = found.top;
  const key = normPath(top);
  const pending = running.get(key);
  if (pending) return pending;
  const job = (async () => {
    const intent = (opts.intent ?? "").slice(0, 2000);
    const { diff } = await workingDiff(top);
    const fromAdversaries = opts.adversary && diff.trim() ? await opts.adversary(top, diff, intent).catch(() => []) : [];
    const candidates = [...(opts.candidates ?? []), ...fromAdversaries];
    const checked = await reverify(top, candidates, { runner: opts.runner, timeoutMs: opts.timeoutMs });
    const merged = mergeInterrogateFindings(checked);
    const report: InterrogateReport = {
      cwd: top,
      ranAt: opts.now ?? Date.now(),
      intent,
      vendors: merged.vendors,
      findings: merged.findings.slice(0, 40),
      droppedCount: merged.droppedCount,
      droppedReasons: merged.droppedReasons,
    };
    keep(key, report);
    return report;
  })().finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

/** 2.0, Home's decisions: the reports written since `since` (ms) whose findings include one that reproduced, newest first. */
export function recentReports(since: number): InterrogateReport[] {
  return [...reports.values()].filter((r) => r.ranAt >= since && r.findings.some((f) => f.verified)).reverse();
}

/** The last report for `cwd`'s repository, or null. */
export async function lastInterrogate(cwd: string): Promise<InterrogateReport | null> {
  const found = await repoTop(cwd);
  return found ? (reports.get(normPath(found.top)) ?? null) : null;
}

/**
 * Two read-only adversaries on different vendors: the second is routed away from the first one's vendor. Each answer's findings carry the
 * vendor that wrote them; they are re-run before any is kept.
 */
export function helperAdversary(paseo: PaseoApi, values: FaroValues | null): Adversary {
  return async (top, diff, intent) => {
    const prompt = interrogatePrompt(intent, diff);
    const out: InterrogateFinding[] = [];
    const avoid: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await runHelper(paseo, values, { cwd: top, prompt, title: `Interrogate ${i + 1}`, kind: "review", avoidVendors: avoid, ceiling: "max" });
      const label = r.label ?? "";
      const head = label.split(" · ")[0]!.trim().toLowerCase();
      // The lab behind the lane ("anthropic", "openai", "deepseek"…), so the second run is routed to another one.
      const vendor = label ? vendorOf(head, label) : `adversary-${i + 1}`;
      if (label) avoid.push(vendor);
      out.push(...parseInterrogateAnswer(r.text, vendor, `a${i + 1}-`));
    }
    return out;
  };
}

export type InterrogateDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export function registerInterrogate(server: PluginServerContext, deps: InterrogateDeps): { dispose(): void } {
  server.handle(interrogateRun, async ({ cwd, intent, candidates, adversaries }, { paseo }) => {
    try {
      const values = adversaries ? await deps.values().catch(() => null) : null;
      const report = await interrogate(cwd, {
        intent,
        candidates: candidates ?? [],
        adversary: adversaries ? helperAdversary(paseo as PaseoApi, values) : null,
      });
      if (!report) return { ok: false, message: "This folder isn't in a git repository.", report: null };
      const n = report.findings.length;
      return { ok: true, message: n ? `${n} proven finding${n === 1 ? "" : "s"}, ${report.droppedCount} dropped.` : `No proven finding; ${report.droppedCount} dropped.`, report };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.split("\n")[0]! : String(error), report: null };
    }
  });
  server.handle(interrogateRead, async ({ cwd }) => ({ report: await lastInterrogate(cwd).catch(() => null) }));
  return {
    dispose() {
      running.clear();
    },
  };
}

/** Tests. */
export function resetInterrogate(): void {
  reports.clear();
  running.clear();
}
