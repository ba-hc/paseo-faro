/**
 * Workspace actions that used to wake the main agent, done on the daemon instead: Verify runs the
 * check with no model, Commit goes to a short-lived fast agent that only sees the diff, and the
 * composer's Tools attach a diff or a failure without the agent reading files to find them.
 */
import type { PaseoApi } from "./paseo";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { CHECK_META, type FaroValues } from "../shared/contracts";
import { failureExcerpt, stripAnsi } from "../shared/clean";
import { isSecretPath } from "../shared/redact";
import { laneLabel, pickConfig } from "../shared/router";
import { checkCommand, lastCheckRun, runCheck, type CheckRun } from "./check";
import { routeMeta, routeNow } from "./fleet";
import { git, gitSummary } from "./git";
import { insights } from "./insights";
import { projectConfig } from "./project";
import { steering } from "./steer";
import { realUnder } from "./trust";

const NL = "\n";
const DIFF_MAX = 12_000;
const ATTACH_MAX = 8_000;

// ── Verify ─────────────────────────────────────────────────────────────────────────────────────

/** What an agent gets when its check fails: the command and the lines that matter, nothing else. */
export function failurePrompt(run: Pick<CheckRun, "command" | "code" | "timedOut" | "output">): string {
  const why = run.timedOut ? "timed out" : `exits ${run.code ?? "with an error"}`;
  return [
    `\`${run.command}\` ${why}. Fix what your changes broke, run it again and quote the result.`,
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
  insights.record("localChecks");
  if (run.ok) insights.record("localPasses");
  if (agentId) {
    await paseo.agents
      .ref(agentId)
      .setMetadata({ [CHECK_META]: { ok: run.ok, command: run.command, ms: run.ms, at: new Date().toISOString() } })
      .catch(() => undefined);
  }
  const secs = Math.max(1, Math.round(run.ms / 1000));
  if (run.ok) {
    insights.record("verifySaved");
    return { ...run, sent: false, message: `Passed in ${secs} s, no model needed.` };
  }
  if (!agentId) return { ...run, sent: false, message: "Failed." };
  await steering.send(paseo, { agentId, text: failurePrompt(run), mode: "steer", hold: false }, 0);
  return { ...run, sent: true, message: "Failed: sent the failing lines to the agent." };
}

// ── Commit on a fast model ─────────────────────────────────────────────────────────────────────

/** The brief a fast committer gets: the diff, the staging state and the repo's own message style. */
export function commitPrompt(input: { staged: boolean; stat: string; diff: string; subjects: string[]; untracked: string[]; cut: boolean }): string {
  return [
    "Commit the current changes in this repo. Don't push and don't edit any file.",
    input.staged
      ? "1. Only what's staged is meant to go in. Commit exactly that."
      : "1. Nothing is staged. Stage these changes (`git add -A`), leaving out anything that looks unintended (secrets, build output, editor files). Say what you left out.",
    input.subjects.length
      ? `2. One commit message in the style of the repo's recent ones:${NL}${input.subjects.map((s) => `   - ${s}`).join(NL)}`
      : "2. One conventional commit message (type: summary).",
    "3. Commit, then reply with the hash and the subject only.",
    "",
    "## Changes (gathered by Faro; don't re-read the files unless the diff is cut)",
    input.stat.trim(),
    ...(input.untracked.length ? ["", `New files: ${input.untracked.slice(0, 30).join(", ")}${input.untracked.length > 30 ? ", …" : ""}`] : []),
    "",
    "```diff",
    input.diff.trim(),
    "```",
    ...(input.cut ? ["(diff cut; run `git diff` for the rest)"] : []),
  ].join(NL);
}

async function commitMaterial(cwd: string) {
  const stagedStat = await git(cwd, ["diff", "--staged", "--stat"]).catch(() => "");
  const staged = !!stagedStat.trim();
  const base = staged ? ["diff", "--staged"] : ["diff", "HEAD"];
  const [stat, diff, log, status] = await Promise.all([
    staged ? Promise.resolve(stagedStat) : git(cwd, ["diff", "HEAD", "--stat"]).catch(() => ""),
    git(cwd, [...base, "-M"]).catch(() => ""),
    git(cwd, ["log", "-5", "--pretty=format:%s"]).catch(() => ""),
    git(cwd, ["status", "--porcelain=v1", "-unormal"]).catch(() => ""),
  ]);
  const untracked = staged
    ? []
    : status
        .split(/\r?\n/)
        .filter((l) => l.startsWith("?? "))
        .map((l) => l.slice(3));
  const cut = diff.length > DIFF_MAX;
  return {
    staged,
    stat,
    diff: cut ? diff.slice(0, DIFF_MAX) : diff,
    cut,
    subjects: log.split(/\r?\n/).filter(Boolean),
    untracked,
  };
}

/** Starts the fast committer in the workspace, under the main agent so its card shows there. */
export async function quickCommit(
  paseo: PaseoApi,
  values: FaroValues | null,
  input: { workspaceId: string; cwd: string; parentAgentId?: string | null },
): Promise<{ agentId: string | null; message: string; noModel?: boolean }> {
  if (!isAbsolute(input.cwd)) throw new Error("The folder must be an absolute path.");
  const summary = await gitSummary(input.cwd);
  if (!summary.isRepo) throw new Error("Not a git repo.");
  if (summary.files.length === 0) return { agentId: null, message: "Nothing to commit." };
  const material = await commitMaterial(input.cwd);
  if (!material.stat.trim() && material.untracked.length === 0) return { agentId: null, message: "Nothing to commit." };
  const pick = (await routeNow(paseo, values, { kind: "quick" })).picks[0];
  if (!pick || pick.score <= -5) return { agentId: null, message: "No fast model has quota.", noModel: true };
  const created = await paseo.workspaces.ref(input.workspaceId).agents.create({
    config: pickConfig(pick),
    prompt: commitPrompt(material),
    title: `Commit · ${summary.branch ?? "changes"}`.slice(0, 70),
    ...(input.parentAgentId ? { parent: input.parentAgentId } : {}),
    metadata: { ...routeMeta(pick, "quick"), "faro.role": "committer" },
  });
  insights.record("fastCommits");
  return { agentId: created.id, message: `Committing on ${laneLabel(pick)}.` };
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

// ── Composer attachments ───────────────────────────────────────────────────────────────────────

export async function attach(cwd: string, what: "diff" | "failure"): Promise<{ text: string | null; message: string }> {
  if (!isAbsolute(cwd)) return { text: null, message: "No folder for this chat." };
  if (what === "failure") {
    const run = lastCheckRun(cwd);
    if (!run) return { text: null, message: "No check has run here yet. Run it from the Overview panel." };
    if (run.ok) return { text: null, message: `The last check passed (${run.command}).` };
    return {
      text: [`The last check failed: \`${run.command}\` (${run.timedOut ? "timed out" : `exit ${run.code ?? "?"}`}, ${run.at}).`, "", "```text", failureExcerpt(run.output, 3000), "```"].join(NL),
      message: "Attached the last failure.",
    };
  }
  const summary = await gitSummary(cwd);
  if (!summary.isRepo) return { text: null, message: "Not a git repo." };
  if (summary.files.length === 0) return { text: null, message: "No changes." };
  const [stat, diff] = await Promise.all([git(cwd, ["diff", "HEAD", "--stat"]).catch(() => ""), git(cwd, ["diff", "--no-color", "HEAD", "-M"]).catch(() => "")]);
  const untracked = summary.files.filter((f) => f.status === "A" && !stat.includes(f.path)).map((f) => f.path);
  const body = diff.length > ATTACH_MAX ? `${diff.slice(0, ATTACH_MAX)}${NL}… (cut; ${diff.length - ATTACH_MAX} more characters)` : diff;
  return {
    text: [
      `Current changes on \`${summary.branch ?? "HEAD"}\`:`,
      "",
      stat.trim(),
      ...(untracked.length ? ["", `New files: ${untracked.slice(0, 30).join(", ")}`] : []),
      "",
      "```diff",
      stripAnsi(body),
      "```",
    ].join(NL),
    message: `Attached the diff (${summary.files.length} files).`,
  };
}

export async function projectTools(cwd: string) {
  if (!isAbsolute(cwd)) return { snippets: [], lastFailure: false, changed: 0 };
  const [config, summary] = await Promise.all([projectConfig(cwd).catch(() => null), gitSummary(cwd).catch(() => null)]);
  const run = lastCheckRun(cwd);
  return { snippets: config?.snippets ?? [], lastFailure: !!run && !run.ok, changed: summary?.files.length ?? 0 };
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
