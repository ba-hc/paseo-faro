/**
 * Workspace actions that used to wake the main agent, done on the daemon instead: Verify runs the
 * check with no model, and the composer's Tools attach a diff or a failure without the agent
 * reading files to find them.
 */
import type { PaseoApi } from "./paseo";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { CHECK_META } from "../shared/contracts";
import { failureExcerpt, stripAnsi } from "../shared/clean";
import { isSecretPath } from "../shared/redact";
import { checkCommand, runCheck, type CheckRun } from "./check";
import { git, gitSummary } from "./git";
import { steering } from "./steer";
import { realUnder } from "./trust";

const NL = "\n";

// ── Verify ─────────────────────────────────────────────────────────────────────────────────────

/** What an agent gets when its check fails: the command and the lines that matter, nothing else. */
export function failurePrompt(run: Pick<CheckRun, "command" | "code" | "timedOut" | "output" | "vacuous">): string {
  // A green run that ran no tests (shared/vacuous.ts) still exits 0: say what is wrong, not "exits 0".
  const head = run.vacuous
    ? `\`${run.command}\` passes but runs no tests (${run.vacuous}), though this repo has test files. Find why they don't run (a filter, a glob, the runner's config, deleted tests), fix it, run it again and quote the result.`
    : `\`${run.command}\` ${run.timedOut ? "timed out" : `exits ${run.code ?? "with an error"}`}. Fix what your changes broke, run it again and quote the result.`;
  return [
    head,
    "",
    "```text",
    failureExcerpt(run.output, 2500),
    "```",
  ].join(NL);
}

export type VerifyResult = CheckRun & { sent: boolean; message: string };

/**
 * The daemon runs the check: a pass costs no model turn and is recorded on the agent; a failure
 * goes to the agent as `failurePrompt`. With no check to run, the agent verifies as before.
 */
export async function verify(paseo: PaseoApi, cwd: string, agentId: string | null): Promise<VerifyResult> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  const check = await checkCommand(cwd);
  if (!check) {
    if (!agentId) return { command: null, ok: false, code: null, output: "", ms: 0, timedOut: false, sent: false, message: "No check found. Add one line to .faro/check." };
    // Through the steer module, so a message that joins a running turn leaves its "Steered" line.
    await steering.send(paseo, { agentId, text: "Run the tests, typecheck and lint, fix what fails, and quote the output.", mode: "steer", hold: false }, 0);
    return { command: null, ok: false, code: null, output: "", ms: 0, timedOut: false, sent: true, message: "No check found: asked the agent to verify." };
  }
  // Verify is a button you pressed, with the check named on it.
  const run = await runCheck(cwd, { asked: true });
  if (agentId) {
    await paseo.agents
      .ref(agentId)
      .setMetadata({ [CHECK_META]: { ok: run.ok, command: run.command, ms: run.ms, at: new Date().toISOString() } })
      .catch(() => undefined);
  }
  const secs = Math.max(1, Math.round(run.ms / 1000));
  if (run.ok) {
    return { ...run, sent: false, message: `Passed in ${secs} s, no model needed.` };
  }
  if (!agentId) return { ...run, sent: false, message: "Failed." };
  await steering.send(paseo, { agentId, text: failurePrompt(run), mode: "steer", hold: false }, 0);
  return { ...run, sent: true, message: "Failed: sent the failing lines to the agent." };
}

const FILE_DIFF_MAX = 12_000;

/**
 * One changed file's diff, for a tap on its row in the Overview panel. Only paths git reports as
 * changed are read, so the client can't ask for an arbitrary file; a new file shows its first lines.
 */
export async function fileDiff(cwd: string, path: string): Promise<{ diff: string; cut: boolean }> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  const summary = await gitSummary(cwd);
  const file = summary.files.find((f) => f.path === path);
  if (!file) throw new Error("That file has no changes.");
  let diff = (await git(cwd, ["diff", "--no-color", "HEAD", "-M", "--", path]).catch(() => "")).trim();
  if (!diff) {
    // Untracked: no diff against HEAD yet, so its content as additions. lstat first: reading a
    // symlink would show whatever it points at, which may be outside the repo or a secret.
    const full = join(cwd, path);
    const info = await lstat(full).catch(() => null);
    if (info?.isSymbolicLink()) diff = "(symlink: not followed)";
    else if (!info?.isFile()) diff = "(not a file)";
    else {
      const real = await realUnder(cwd, full);
      if (!real) diff = "(symlink: not followed)";
      else {
        const text = await readFile(real, "utf8").catch(() => "");
        diff = text ? text.split(/\r?\n/).slice(0, 400).map((l) => `+${l}`).join("\n") : "(binary or empty)";
      }
    }
  }
  // A diff is shown as it is: cleanOutput would fold repeated or passing-looking lines into one.
  const clean = stripAnsi(diff);
  return clean.length > FILE_DIFF_MAX ? { diff: clean.slice(0, FILE_DIFF_MAX), cut: true } : { diff: clean, cut: false };
}

// ── Scope drift ────────────────────────────────────────────────────────────────────────────────

const LOCKS: ReadonlyArray<[RegExp, string[]]> = [
  [/(?:^|\/)package-lock\.json$|(?:^|\/)pnpm-lock\.yaml$|(?:^|\/)yarn\.lock$|(?:^|\/)bun\.lockb?$/, ["package.json"]],
  [/(?:^|\/)Cargo\.lock$/, ["Cargo.toml"]],
  [/(?:^|\/)poetry\.lock$|(?:^|\/)uv\.lock$/, ["pyproject.toml"]],
  [/(?:^|\/)go\.sum$/, ["go.mod"]],
  [/(?:^|\/)Gemfile\.lock$/, ["Gemfile"]],
  [/(?:^|\/)composer\.lock$/, ["composer.json"]],
];

/** Paths named in a plan: anything that looks like a file or folder path. */
export function planPaths(plan: string): string[] {
  const out = new Set<string>();
  for (const m of plan.matchAll(/(?:^|[\s`"'(\[])((?:[\w.@-]+\/)*[\w.@-]+(?:\.[A-Za-z0-9]{1,8}|\/))(?=$|[\s`"'),:;\]]|[.!?](?:\s|$))/gm)) {
    const p = m[1]!.replace(/^\.\//, "");
    if (/^\d+(?:\.\d+)*$/.test(p) || /^https?:/.test(p) || p.length < 3) continue;
    out.add(p);
  }
  return [...out];
}

/**
 * Changes that look out of scope: secrets and env files, a lockfile whose manifest didn't change,
 * and (when .faro/plan.md names files) files the plan never mentions. Null when nothing stands out.
 */
export function driftOf(changed: readonly string[], plan: string | null): { sensitive: string[]; unplanned: string[]; planned: number } | null {
  const files = changed.filter((f) => !f.startsWith(".faro/"));
  const sensitive = files.filter((f) => {
    if (isSecretPath(f)) return true;
    const lock = LOCKS.find(([re]) => re.test(f));
    if (!lock) return false;
    const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "";
    return !lock[1].some((manifest) => changed.includes(`${dir}${manifest}`));
  });
  const paths = plan ? planPaths(plan) : [];
  const covered = (f: string) => paths.some((p) => f === p || (p.endsWith("/") ? f.startsWith(p) : f.endsWith(`/${p}`) || f === p));
  const unplanned = paths.length ? files.filter((f) => !covered(f) && !sensitive.includes(f)) : [];
  if (!sensitive.length && !unplanned.length) return null;
  return { sensitive, unplanned: unplanned.slice(0, 40), planned: paths.length };
}

export async function readPlan(cwd: string): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    const text = await readFile(join(cwd, ".faro", "plan.md"), "utf8");
    return text.slice(0, 64 * 1024);
  } catch {
    return null;
  }
}
