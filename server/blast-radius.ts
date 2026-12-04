/**
 * Blast radius (Faro 1.25, after pstack's blast-radius skill): which boundaries a grep can't follow the change crosses, the one fact it is
 * safe because of, and how strong that proof is.
 *
 * On your tap the daemon reads the branch diff (since it forked from the default branch, plus what isn't committed or tracked yet) and
 * sorts the changed files onto the boundaries in `shared/pstack.ts`: wire contracts and RPC schemas, shared types, the WASM/FFI boundary,
 * the native sidecar, lifecycle hooks, config and scripts, UI chrome. Each changed line range is cited (level 2); a boundary file whose
 * importers are found and all part of the diff is walked (level 3); the project's trusted check passing with the change is an executed
 * proof (level 4). Level 5, a live repro, is never claimed by the daemon on its own.
 *
 * Reports are kept in memory, the last one for each of at most 50 repositories. No timer, no hook, nothing in a prompt.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { normPath } from "../shared/path";
import {
  BLAST_BOUNDARIES,
  blastRead,
  blastRisksOf,
  blastRun,
  boundaryOf,
  gradeProof,
  inferSafeBecause,
  type BlastRadiusReport,
} from "../shared/pstack";
import { runnableCheck } from "./check";
import { git } from "./git";
import { baseRef } from "./hardchecks";
import { repoTop } from "./lab";
import { runShell, type ShellRun } from "./shell";

const MAX_REPOS = 50;
const MAX_FILES = 400;
const PROOF_TIMEOUT_MS = 3 * 60_000;
const PROOF_OUTPUT_MAX = 4000;
/** Boundary files whose importers are looked for: the ones whose callers live elsewhere. */
const WALKED = new Set(["wire", "type", "sidecar", "ffi-wasm"]);
const MAX_WALKED = 12;

type Run = typeof git;
export type BlastProofRunner = (cwd: string, command: string, timeoutMs: number) => Promise<Pick<ShellRun, "code" | "output" | "timedOut" | "ok">>;

const defaultRunner: BlastProofRunner = (cwd, command, timeoutMs) => runShell(cwd, command, { timeoutMs, tail: PROOF_OUTPUT_MAX });

const reports = new Map<string, BlastRadiusReport>();
const running = new Map<string, Promise<BlastRadiusReport | null>>();

function keep(key: string, report: BlastRadiusReport): void {
  reports.delete(key);
  reports.set(key, report);
  while (reports.size > MAX_REPOS) reports.delete(reports.keys().next().value as string);
}

/** The first changed line of each file in a `-U0` diff: `path` → line. */
export function firstHunks(diff: string): Map<string, number> {
  const out = new Map<string, number>();
  let path: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      path = p === "/dev/null" ? null : p.replace(/^b\//, "");
      continue;
    }
    if (line.startsWith("--- ")) {
      const p = line.slice(4).trim();
      // A deleted file is cited at its old line.
      if (p !== "/dev/null") path = p.replace(/^a\//, "");
      continue;
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m && path && !out.has(path)) out.set(path, Math.max(1, Number(m[2]) || Number(m[1]) || 1));
  }
  return out;
}

/** The files the branch changed since it forked (or since HEAD when there is no default branch), plus untracked ones, and their first changed lines. */
async function changedFiles(top: string, run: Run): Promise<{ files: string[]; hunks: Map<string, number> }> {
  const head = (await run(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  const base = head ? ((await baseRef(top, run)) ?? head) : null;
  const target = base ? [base] : [];
  const [names, diff, fresh] = await Promise.all([
    run(top, ["diff", "--name-only", "--no-ext-diff", ...target], { timeout: 15_000 }).catch(() => ""),
    run(top, ["diff", "-U0", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", ...target], { timeout: 20_000 }).catch(() => ""),
    run(top, ["ls-files", "--others", "--exclude-standard"], { timeout: 10_000 }).catch(() => ""),
  ]);
  const files = [...new Set([...names.split("\n"), ...fresh.split("\n")].map((s) => s.trim().replace(/\\/g, "/")).filter(Boolean))].slice(0, MAX_FILES);
  const hunks = firstHunks(diff);
  for (const f of fresh.split("\n").map((s) => s.trim()).filter(Boolean)) if (!hunks.has(f)) hunks.set(f, 1);
  return { files, hunks };
}

/**
 * Who imports a changed boundary file: a fixed-string `git grep` for its module name (the file name without its extension). Null when
 * git can't say. The files of the diff itself are left out of `outside`, so an empty `outside` means every caller moved with the change.
 */
async function importersOf(top: string, path: string, changed: ReadonlySet<string>, run: Run): Promise<{ all: string[]; outside: string[] } | null> {
  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.(d\.ts|tsx?|mjs|cjs|jsx?|rs|proto)$/, "");
  if (!base || base.length < 3 || /^(index|mod|lib|main|types?)$/.test(base)) return null;
  let out = "";
  try {
    out = await run(top, ["grep", "-l", "-F", "-e", `/${base}"`, "-e", `/${base}'`, "-e", `/${base}.`, "--", "*.ts", "*.tsx", "*.js", "*.mjs", "*.rs"], { timeout: 15_000 });
  } catch (error) {
    // 1 is "found nothing".
    if ((error as { code?: unknown }).code !== 1) return null;
  }
  const all = out.split("\n").map((s) => s.trim().replace(/\\/g, "/")).filter((p) => p && p !== path);
  return { all, outside: all.filter((p) => !changed.has(p)) };
}

export type BlastOptions = {
  /** The command run as the executed proof (the project's trusted check). None: the report stops at level 2 or 3. */
  proofCommand?: string | null;
  runner?: BlastProofRunner;
  run?: Run;
  timeoutMs?: number;
  now?: number;
};

/** The blast radius of `cwd`'s branch and working changes. Null when `cwd` isn't in a repository. Keeps the report. */
export async function analyzeBlastRadius(cwd: string, opts: BlastOptions = {}): Promise<BlastRadiusReport | null> {
  const found = await repoTop(cwd);
  if (!found) return null;
  const top = found.top;
  const key = normPath(top);
  const pending = running.get(key);
  if (pending) return pending;
  const job = compute(top, opts)
    .then((report) => {
      keep(key, report);
      return report;
    })
    .finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

async function compute(top: string, opts: BlastOptions): Promise<BlastRadiusReport> {
  const run = opts.run ?? git;
  const { files, hunks } = await changedFiles(top, run);
  const cite = (p: string): string => (hunks.has(p) ? `${p}:${hunks.get(p)}` : p);
  const proofCommand = opts.proofCommand?.trim() || undefined;
  const { risks, touched } = blastRisksOf(files, proofCommand, cite);

  // Walk the importers of each boundary file whose callers live elsewhere.
  const changed = new Set(files);
  const cleared: string[] = [];
  const walkable = files.filter((p) => WALKED.has(boundaryOf(p) ?? "")).slice(0, MAX_WALKED);
  let walkedAll = walkable.length > 0;
  for (const p of walkable) {
    const who = await importersOf(top, p, changed, run);
    if (!who) {
      walkedAll = false;
      continue;
    }
    if (who.outside.length === 0) cleared.push(`${p}: every importer (${who.all.length}) changed with it`);
    else {
      walkedAll = false;
      const risk = risks.find((r) => r.boundary === boundaryOf(p));
      if (risk) risk.title = `${risk.title}; importers outside the diff: ${who.outside.slice(0, 3).join(", ")}${who.outside.length > 3 ? ` (+${who.outside.length - 3})` : ""}`.slice(0, 300);
    }
  }
  for (const b of BLAST_BOUNDARIES) if (!touched.includes(b)) cleared.push(`No ${b} boundary touched`);

  let proofOk: boolean | null = null;
  let proofOutput: string | undefined;
  if (proofCommand && files.length) {
    try {
      const r = await (opts.runner ?? defaultRunner)(top, proofCommand, opts.timeoutMs ?? PROOF_TIMEOUT_MS);
      proofOk = r.code === 0 && !r.timedOut;
      proofOutput = `${r.timedOut ? "(timed out) " : ""}exit ${r.code ?? "?"}\n${r.output}`.slice(-PROOF_OUTPUT_MAX);
    } catch (error) {
      proofOk = false;
      proofOutput = error instanceof Error ? error.message.slice(0, PROOF_OUTPUT_MAX) : String(error).slice(0, PROOF_OUTPUT_MAX);
    }
  }
  const proofLevel = gradeProof({ cited: files.length > 0 && hunks.size > 0, walked: walkedAll && touched.length > 0, executed: proofOk === true });
  return {
    cwd: top,
    ranAt: opts.now ?? Date.now(),
    safeBecause: inferSafeBecause({ touched, changed: files.length, proofOk, proofCommand }).slice(0, 600),
    proofLevel,
    ...(proofCommand && proofOk !== null ? { proofCommand } : {}),
    ...(proofOutput !== undefined ? { proofOutput } : {}),
    boundariesChecked: [...BLAST_BOUNDARIES],
    risks,
    cleared: cleared.slice(0, 20).map((c) => c.slice(0, 300)),
  };
}

/** The last report for `cwd`'s repository, or null. */
export async function lastBlastRadius(cwd: string): Promise<BlastRadiusReport | null> {
  const found = await repoTop(cwd);
  return found ? (reports.get(normPath(found.top)) ?? null) : null;
}

export function registerBlastRadius(server: PluginServerContext, _deps: Record<string, never> = {}): { dispose(): void } {
  server.handle(blastRun, async ({ cwd, prove }) => {
    try {
      // The executed proof is the project's own check, and only once you trusted it: a client never names the command.
      const top = (await repoTop(cwd))?.top ?? null;
      const check = prove !== false && top ? await runnableCheck(top).catch(() => null) : null;
      const report = await analyzeBlastRadius(cwd, { proofCommand: check?.command ?? null });
      if (!report) return { ok: false, message: "This folder isn't in a git repository.", report: null };
      return { ok: true, message: `Proof level ${report.proofLevel}; ${report.risks.length} boundar${report.risks.length === 1 ? "y" : "ies"} at risk.`, report };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.split("\n")[0]! : String(error), report: null };
    }
  });
  server.handle(blastRead, async ({ cwd }) => ({ report: await lastBlastRadius(cwd).catch(() => null) }));
  return {
    dispose() {
      running.clear();
    },
  };
}

/** Tests. */
export function resetBlastRadius(): void {
  reports.clear();
  running.clear();
}
