/**
 * Swarms (1.12): one task, split by a planner into small steps that cheap models build at once,
 * each in its own worktree. Faro runs the project check on each step, merges what passes into the
 * swarm's own worktree, and checks the whole at the end. Your branch is never touched and nothing
 * is pushed. It starts only from your tap on Home.
 *
 * 1.20: steps roll instead of waiting for a whole wave (`rollingStarts` in shared/plan.ts), each
 * merges the moment it passes, and deterministic gates sit around the models: the plan's lint,
 * the check on your branch before any worker, each step's scope, and the hard checks at merge.
 *
 * This file holds the pure pieces and the RPCs; the runner is `server/hive.ts`.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { heldItems, isTestFile, type HardChecks } from "./hardchecks";
import { needsCycle, overlapPaths, planBatches, planPath, wavesOf } from "./plan";

/** Metadata on every agent of a swarm: `{ id, role: "planner" | "worker", step? }`. */
export const HIVE_META = "faro.hive";
/** The plan the planner writes, in the swarm's worktree. Never committed. */
export const HIVE_PLAN = ".faro/swarm.md";
export const HIVE_SIZES = [3, 4, 6, 8] as const;
export const HIVE_DEFAULT_SIZE = 4;
/** At most this many steps: past it a swarm is a project, and the planner is told so. */
export const HIVE_MAX_STEPS = 16;

export type HiveStepState = "wait" | "run" | "check" | "ok" | "failed" | "skipped";

/**
 * What Faro's own gates said about a swarm before it spent anything (1.20): the plan's lint, the
 * check on the base, how wide the plan runs. `n` is how many steps or paths; the card words each.
 */
export const HIVE_GATES = ["lint-fixed", "unscoped", "cycle", "unknown", "serial", "base-flaky", "base-red"] as const;
export type HiveGateKey = (typeof HIVE_GATES)[number];
export const hiveGate = z.object({ k: z.enum(HIVE_GATES), n: z.number() });
export type HiveGate = z.infer<typeof hiveGate>;

/** Tokens and dollars, summed from models' usage totals (1.21); `usd` null when none reported a price. */
const spendShape = z.object({ tokens: z.number(), usd: z.number().nullable() });

export const hiveStep = z.object({
  text: z.string(),
  files: z.array(z.string()),
  needs: z.array(z.number()),
  wave: z.number(),
  state: z.enum(["wait", "run", "check", "ok", "failed", "skipped"]),
  agentId: z.string().nullable(),
  /** The model that built it, as its id ("claude-haiku-5-5", "deepseek/deepseek-v4.1-flash"): the card names it. */
  model: z.string().nullable(),
  /** Its vendor ("anthropic", "deepseek"), for the mark beside the name. */
  vendor: z.string().nullable().default(null),
  note: z.string().nullable(),
  /** Seconds it took, once it ended. */
  secs: z.number().nullable(),
  /** When a model started on it (ISO), for the card's timeline; null before it starts. */
  at: z.string().nullable().default(null),
  /**
   * How far it had to go: built on the first pass, fixed by the same model after Faro's check
   * failed, or handed to a model one tier up (HIVE_LADDER).
   */
  rung: z.enum(["first", "repair", "escalate"]).default("first"),
  /** What its models (the cheap one, and one a tier up) spent on it so far (1.21). */
  spend: spendShape.nullable().default(null),
  /**
   * A 429 cooldown, while its provider's quota is cooling down (1.23): the DAG shows a countdown
   * chip, and clears it the moment the model runs again. Absent on records from before.
   */
  rate: z
    .object({
      attempt: z.number(),
      maxAttempts: z.number().optional(),
      until: z.string(),
      lastError: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type HiveStep = z.infer<typeof hiveStep>;

export const hiveView = z.object({
  id: z.string(),
  task: z.string(),
  state: z.enum(["planning", "building", "checking", "done", "partial", "failed", "stopped"]),
  message: z.string(),
  size: z.number(),
  workspaceId: z.string(),
  cwd: z.string(),
  branch: z.string().nullable(),
  planner: z.object({
    agentId: z.string().nullable(),
    model: z.string().nullable(),
    vendor: z.string().nullable().default(null),
    state: z.enum(["run", "ok", "failed"]),
    /** Seconds the plan took, once it came (or didn't). It starts with the swarm. */
    secs: z.number().nullable().default(null),
  }),
  steps: z.array(hiveStep),
  /** The project check: null when the repo has none Faro may run, and the steps are merged unchecked. */
  check: z.string().nullable(),
  /** The check on the merged whole, once every step is in. */
  final: z.object({ ok: z.boolean(), output: z.string() }).nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  /** What the gates before the build said (1.20). Records from before read as none. */
  gates: z.array(hiveGate).default([]),
  /**
   * What the swarm's models spent so far, summed from each one's usage totals (1.21): null until one
   * reported a turn; `usd` null when none reported a price. Records from before read as none.
   */
  spend: spendShape.nullable().default(null),
});
export type HiveView = z.infer<typeof hiveView>;
export type HiveSpend = NonNullable<HiveView["spend"]>;

/**
 * The swarm's spend from its models' totals (null for one not read): null when none reported a
 * turn; the dollars are what the models that report a price spent, null when none does.
 */
export function hiveSpend(totals: ReadonlyArray<{ tokens: number; usd: number | null } | null | undefined>): HiveSpend | null {
  const seen = totals.filter((t): t is { tokens: number; usd: number | null } => !!t && t.tokens > 0);
  if (!seen.length) return null;
  const priced = seen.filter((t) => t.usd !== null);
  return { tokens: seen.reduce((n, t) => n + t.tokens, 0), usd: priced.length ? priced.reduce((n, t) => n + (t.usd ?? 0), 0) : null };
}

/** A read that missed a model (a refresh failed) never makes the total go down. */
export function laterSpend(before: HiveSpend | null, next: HiveSpend | null): HiveSpend | null {
  if (!next) return before;
  if (!before || next.tokens >= before.tokens) return next;
  return before;
}

export const hiveStart = defineRpc({
  name: "faro.hive.start",
  input: z.object({ cwd: z.string(), projectId: z.string(), task: z.string().min(1).max(8000), size: z.number().int().min(2).max(8) }),
  output: z.object({ id: z.string(), workspaceId: z.string() }),
});

/** The swarm whose worktree this workspace is, or null. */
export const hiveRead = defineRpc({
  name: "faro.hive.read",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ hive: hiveView.nullable() }),
});

export const hiveStop = defineRpc({
  name: "faro.hive.stop",
  input: z.object({ id: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** One step's diff against its base, capped at 50 files / 120 KB (kebab-case: the SDK's RPC name guard is lowercase only). */
export const hiveStepDiff = defineRpc({
  name: "faro.hive.step-diff",
  input: z.object({ id: z.string(), stepIndex: z.number().int().min(0) }),
  output: z.object({
    ok: z.boolean(),
    diff: z
      .object({
        stepIndex: z.number(),
        title: z.string(),
        files: z.array(z.object({ path: z.string(), adds: z.number(), dels: z.number() })),
        patch: z.string(),
        truncated: z.boolean().optional(),
      })
      .nullable(),
    message: z.string(),
  }),
});

/** Selective re-run of the failed steps of a finished swarm, in their preserved worktrees. */
export const hiveRetry = defineRpc({
  name: "faro.hive.retry",
  input: z.object({ id: z.string(), steps: z.array(z.number().int().min(0)).optional() }),
  output: z.object({ ok: z.boolean(), retried: z.array(z.number()), message: z.string() }),
});

// ── Pure pieces ───────────────────────────────────────────────────────────────────────────────

/** What the planner is told. It plans; it doesn't build. */
export function plannerPrompt(task: string, size: number): string {
  return [
    `You plan a Faro swarm. Up to ${size} small, cheaper models will build your steps at the same time, each alone in its own git worktree, without seeing each other's work until Faro merges it. You don't build anything yourself.`,
    "",
    "## The task",
    task.trim(),
    "",
    "## What to do",
    "1. Read the code the task touches: enough to name files, not to solve it.",
    `2. Write the plan to \`${HIVE_PLAN}\` as a checklist, one step per line, 2 to ${HIVE_MAX_STEPS} steps:`,
    "   `- [ ] <what to do, in one sentence a junior could follow> (files: path/a.ts, path/b.ts; needs: 1, 2)`",
    "   - `files:` the files or folders that step may edit. Two steps that run together must not share a file.",
    "   - `needs:` the step numbers (from 1) it waits for, only when it truly uses their result. Leave it out otherwise: steps with no `needs` run at once.",
    "   - Each step must stand alone: a model that sees only that line and the task can do it in under 15 minutes.",
    "   - Prefer many independent steps over a chain. Put tests with the code they test, or in their own step that `needs` it.",
    "3. Don't edit any other file, don't commit, don't push.",
    "4. Finish with one line: how many steps, and how many can start at once.",
  ].join("\n");
}

/** What a worker is told: its step, the plan for context, and the rules of the swarm. */
export function workerPrompt(task: string, plan: string, step: { index: number; text: string; files: readonly string[] }, check: string | null): string {
  return [
    `You build step ${step.index + 1} of a Faro swarm. Other models build the other steps at the same time, each in its own worktree. Faro merges your branch when you finish${check ? " and the check passes" : ""}.`,
    "",
    "## The task, for context",
    task.length > 1500 ? `${task.slice(0, 1500)}…` : task,
    "",
    "## The whole plan, for context only",
    plan.length > 5000 ? `${plan.slice(0, 5000)}\n…` : plan,
    "",
    "## Your step",
    step.text,
    ...(step.files.length ? ["", `Edit only: ${step.files.join(", ")}. Another model may be editing anything else.`] : []),
    "Read only what this step needs: start from its files and follow imports from there; don't survey the repo. Every file you read is paid for again on each turn.",
    "",
    check
      ? `Do only this step, then run \`${check}\` and fix what your change broke. Never skip, weaken or delete a test to make it pass. Don't commit, push or edit the plan: Faro commits for you.`
      : "Do only this step and check it the way the repo allows (a test, a build, running it). Don't commit, push or edit the plan: Faro commits for you.",
    "End with two lines: what you changed, and what you checked.",
  ].join("\n");
}

/**
 * A step that misses goes up a ladder before it counts as failed: one more turn for the cheap model
 * that built it, with what Faro's check said (its context is warm, so it costs little), then one
 * model a tier up in the same worktree. A blind retry pays more everywhere; this pays only where a
 * real check said the cheap model missed.
 */
export type HiveRung = "first" | "repair" | "escalate";
/** At most this share of a swarm's steps may go a tier up: past it the plan or the lane is the problem. */
export const HIVE_ESCALATE_SHARE = 0.3;

/**
 * How many steps of a swarm of `total` may be handed a tier up: 30 %, and always at least one. A
 * swarm of less than one whole step has none (O3, 1.25), so 0 <= result <= total for every real total.
 * Pure, for tests.
 */
export function escalationsAllowed(total: number): number {
  if (!Number.isFinite(total) || total < 1) return 0;
  return Math.max(1, Math.ceil(Math.floor(total) * HIVE_ESCALATE_SHARE));
}

/**
 * Why Faro didn't take a step (1.20): its check failed, it changed nothing, it edited files outside
 * its step (`scope`), or its diff holds the merge (`hold`: a weakened or skipped test, a secret).
 */
export type HiveMiss = "check" | "empty" | "scope" | "hold";

/** What the model that built a step is told when Faro didn't take it. `overran`: Faro stopped it at its time budget. Pure, for tests. */
export function repairPrompt(
  step: { text: string; files: readonly string[] },
  check: string | null,
  failure: string | null,
  kind: HiveMiss = failure === null ? "empty" : "check",
  overran = false,
): string {
  const scope = step.files.length ? ` Stay inside your step (${step.files.join(", ")}).` : " Stay inside your step.";
  const late = overran ? ["Faro stopped your last turn: it ran past the time this step should take. Do the smallest change that does the step."] : [];
  const fence = (text: string | null) => (text ? ["```", text, "```"] : []);
  if (kind === "empty" || failure === null) {
    return [...late, `Faro sees no change in your worktree, so step "${step.text}" isn't done. Do it now.${scope}`, "End with two lines: what you changed, and what you checked."].join("\n");
  }
  if (kind === "scope") {
    return [
      ...late,
      "Faro found edits outside your step. Other models may be working on those files at this moment:",
      ...fence(failure),
      `Undo them (\`git checkout -- <file>\`, or delete a file you added), and do your step in its own files.${scope}`,
      "End with two lines: what you changed, and what you checked.",
    ].join("\n");
  }
  if (kind === "hold") {
    return [
      ...late,
      "Faro won't merge your step as it is:",
      ...fence(failure),
      `Put back the tests or assertions you removed, skipped or loosened, and take out anything secret. Make the code pass the tests as they were.${scope}`,
      "Run the check again, then end with two lines: what you changed, and what you checked.",
    ].join("\n");
  }
  return [
    ...late,
    `Faro ran \`${check ?? "the check"}\` on your step and it fails:`,
    ...fence(failure),
    `Fix what makes it fail with the smallest change.${scope} Never skip, weaken or delete a test to make it pass.`,
    "Run the check again, then end with two lines: what you changed, and what you checked.",
  ].join("\n");
}

/** The same step for a model one tier up, in the worktree the cheaper one left. Pure, for tests. */
export function escalatePrompt(
  task: string,
  plan: string,
  step: { index: number; text: string; files: readonly string[] },
  check: string | null,
  failure: string | null,
  tried: string,
  kind: HiveMiss = failure === null ? "empty" : "check",
): string {
  const where =
    kind === "empty" || failure === null
      ? `A cheaper model (${tried}) tried this step in this worktree and changed nothing that counts.`
      : kind === "scope"
        ? `A cheaper model (${tried}) did this step in this worktree, uncommitted, and also edited files outside it:`
        : kind === "hold"
          ? `A cheaper model (${tried}) did this step in this worktree, uncommitted, and Faro won't merge it as it is:`
          : `A cheaper model (${tried}) did this step in this worktree, uncommitted, and \`${check ?? "the check"}\` still fails:`;
  return [
    workerPrompt(task, plan, step, check),
    "",
    "## Where it stands",
    where,
    ...(kind === "empty" || failure === null ? [] : ["```", failure, "```"]),
    "Read what it left (`git diff`) first: keep what is right, fix what is wrong. Never skip, weaken or delete a test to make it pass.",
  ].join("\n");
}

// ── Gates that cost no model (1.20) ───────────────────────────────────────────────────────────

/** What the plan's lint found. `clashes` (same-wave steps on the same file) is only reported: the scheduler keeps them apart. */
export type PlanLint = { unscoped: number[]; cycle: number[]; unknown: Array<{ step: number; path: string }>; clashes: Array<[number, number]> };

/** True when the planner should fix its plan before anything is built. */
export const lintNeedsFix = (l: PlanLint): boolean => l.unscoped.length + l.cycle.length + l.unknown.length > 0;

/** The repository's files and folders, from `git ls-files`, to tell a real path from a made-up one. */
export function repoPaths(lsFiles: readonly string[]): { files: Set<string>; dirs: Set<string> } {
  const files = new Set<string>();
  const dirs = new Set<string>();
  for (const raw of lsFiles) {
    const p = hivePath(raw);
    if (!p) continue;
    files.add(p);
    for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) dirs.add(p.slice(0, i));
  }
  return { files, dirs };
}

/**
 * A plan path for comparing with git's. Windows treats case as part of the folder path but not of
 * the file it names, so `src/Foo.ts` and `src/foo.ts` are one file there; a step must not fail its
 * scope gate over that spelling.
 */
const hivePath = (p: string): string => {
  const clean = planPath(p);
  return process.platform === "win32" ? clean.toLowerCase() : clean;
};

/** A path a plan may name: a file or folder git knows, or a new file in a folder that exists (a glob counts from its fixed part). */
export function pathKnown(path: string, repo: { files: ReadonlySet<string>; dirs: ReadonlySet<string> }): boolean {
  let p = hivePath(path);
  const glob = p.search(/[*?[{]/);
  if (glob >= 0) p = p.slice(0, glob).replace(/\/[^/]*$/, "").replace(/\/+$/, "");
  if (!p) return true;
  if (repo.files.has(p) || repo.dirs.has(p)) return true;
  const slash = p.lastIndexOf("/");
  return slash < 0 || repo.dirs.has(p.slice(0, slash));
}

/**
 * The plan's lint, before any worker starts: a step with no `files:` (it would have to run
 * alone), waits in a circle, and paths that aren't in the repo and whose folder doesn't exist
 * either. Pure, for tests.
 */
export function lintPlan(steps: ReadonlyArray<{ needs: readonly number[]; files: readonly string[] }>, known: (path: string) => boolean): PlanLint {
  const waves = wavesOf(steps);
  const clashes: Array<[number, number]> = [];
  for (let i = 0; i < steps.length; i++) for (let j = i + 1; j < steps.length; j++) if (waves[i] === waves[j] && overlapPaths(steps[i]!.files, steps[j]!.files)) clashes.push([i, j]);
  return {
    unscoped: steps.flatMap((s, i) => (s.files.length ? [] : [i])),
    cycle: needsCycle(steps),
    unknown: steps.flatMap((s, i) => s.files.filter((f) => !known(f)).map((path) => ({ step: i, path }))),
    clashes,
  };
}

/** What the planner is told when its plan fails the lint: once, while its context is warm. Pure, for tests. */
export function lintPrompt(lint: PlanLint): string {
  const n = (i: number) => i + 1;
  return [
    `Faro read \`${HIVE_PLAN}\` before starting any worker and found:`,
    ...(lint.unscoped.length ? [`- ${lint.unscoped.length === 1 ? `Step ${n(lint.unscoped[0]!)} names` : `Steps ${lint.unscoped.map(n).join(", ")} name`} no \`files:\`. A step without files can touch anything, so it would have to run alone.`] : []),
    ...(lint.cycle.length ? [`- Steps ${lint.cycle.map(n).join(", ")} wait for each other in a circle (\`needs:\`). Nothing could start them.`] : []),
    ...lint.unknown.slice(0, 8).map((u) => `- Step ${n(u.step)} names \`${u.path}\`, which isn't in the repo, and neither is its folder.`),
    "",
    `Fix \`${HIVE_PLAN}\` in place, same format: give every step its \`files:\`, break the circle, correct a wrong path (keep a new folder only if the step creates it). Don't build anything, don't commit.`,
    "End with one line: what you changed.",
  ].join("\n");
}

/** The gates the plan leaves on the card once it is final; `fixed`: how many issues the planner's second turn fixed. Pure, for tests. */
export function lintGates(lint: PlanLint, fixed: number): Array<{ k: HiveGateKey; n: number }> {
  return [
    ...(fixed > 0 ? [{ k: "lint-fixed" as const, n: fixed }] : []),
    ...(lint.unscoped.length ? [{ k: "unscoped" as const, n: lint.unscoped.length }] : []),
    ...(lint.cycle.length ? [{ k: "cycle" as const, n: lint.cycle.length }] : []),
    ...(lint.unknown.length ? [{ k: "unknown" as const, n: lint.unknown.length }] : []),
  ];
}

/** How many steps can run at once at most, with the swarm's rule that a step without files runs alone. 1 means one agent would do it for less. */
export function widestRun(steps: ReadonlyArray<{ needs: readonly number[]; files: readonly string[] }>, cap: number): number {
  return Math.max(0, ...planBatches(steps, cap, { strict: true }).map((b) => b.length));
}

/** Lockfiles a step may change along with the manifest it names in the same folder. */
const LOCK_OF: Record<string, string> = {
  "package-lock.json": "package.json",
  "npm-shrinkwrap.json": "package.json",
  "pnpm-lock.yaml": "package.json",
  "yarn.lock": "package.json",
  "bun.lock": "package.json",
  "bun.lockb": "package.json",
  "Cargo.lock": "Cargo.toml",
  "go.sum": "go.mod",
  "poetry.lock": "pyproject.toml",
  "uv.lock": "pyproject.toml",
  "Gemfile.lock": "Gemfile",
  "composer.lock": "composer.json",
};
/** The same table keyed in lower case: on Windows `hivePath` lower-cases every path it compares. */
const LOCK_OF_LOWER: Record<string, string> = Object.fromEntries(Object.entries(LOCK_OF).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]));

/** "src/csv.test.ts" → "csv": a test's subject, to let a step add the test for a file it owns. */
const stemOf = (p: string): string =>
  (p.split("/").pop() ?? p)
    .replace(/\.[^.]+$/, "")
    .replace(/[._-](?:test|spec)$/i, "")
    .replace(/^test_/i, "")
    .replace(/(?:Test|Tests|Spec)$/, "")
    .toLowerCase();

/**
 * Files a step changed outside its `files:` (1.20): what turns into a conflict with a step running
 * next to it. In scope: a listed file, anything inside a listed folder, the lockfile beside a listed
 * manifest, and a test whose subject is a listed file. A step with no files has no scope to check.
 * Pure, for tests.
 */
export function outOfScope(changed: readonly string[], files: readonly string[]): string[] {
  if (!files.length) return [];
  const listed = files.map(hivePath).filter(Boolean);
  const stems = new Set(listed.map(stemOf).filter((s) => s.length >= 2));
  return changed.filter((raw) => {
    const p = hivePath(raw);
    if (!p || p.startsWith(".faro/")) return false;
    if (overlapPaths([p], listed)) return false;
    const slash = p.lastIndexOf("/");
    const dir = slash < 0 ? "" : p.slice(0, slash + 1);
    const name = p.slice(slash + 1);
    const manifest = process.platform === "win32" ? LOCK_OF_LOWER[name.toLowerCase()] : LOCK_OF[name];
    if (manifest && listed.includes(`${dir}${manifest}`)) return false;
    if (isTestFile(p) && stems.has(stemOf(p))) return false;
    return true;
  });
}

/** A step whose own words ask to remove or replace tests: its removed tests are its job, not a shortcut. */
const REMOVES_TESTS = /\b(remove|delete|drop|replace|rewrite|consolidate|merge|quita|elimina|borra|reemplaza|reescribe)\b[^.]*\b(tests?|specs?|pruebas?)\b|\b(tests?|specs?|pruebas?)\b[^.]*\b(removed|deleted|dropped|replaced|rewritten)\b/i;

/**
 * What holds a step's merge, read from its own diff (`readHardChecks` with the step's fork as the
 * base): everything that holds a pull request (skipped tests, secrets, hidden characters, lookalike
 * packages, data at risk) plus, for a swarm, tests or assertions taken out or loosened, unless the
 * step's text asks for that. A cheap model's easiest way past a check is to weaken the test.
 * Pure, for tests.
 */
export function stepHolds(h: Pick<HardChecks, "skipped" | "tests"> & Partial<HardChecks>, stepText: string): string[] {
  const out = heldItems(h).map((where) => `held: ${where}`);
  const t = h.tests;
  const asked = REMOVES_TESTS.test(stepText);
  if (!asked) {
    for (const f of t.deletedFiles) out.push(`test file deleted: ${f}`);
    if (t.removedTests > 0) out.push(t.removedTests === 1 ? "1 test removed" : `${t.removedTests} tests removed`);
    if (t.removedAssertions > 0) out.push(t.removedAssertions === 1 ? "1 assertion removed" : `${t.removedAssertions} assertions removed`);
  }
  // A loosened assertion holds even when the step was asked to rewrite tests: rewriting is not weakening.
  for (const l of t.loosened) out.push(`assertion loosened: ${l.path}:${l.line} ${l.text}`);
  return out.slice(0, 12);
}

/** A step's time is never cut shorter than this. */
export const HIVE_BUDGET_FLOOR_MS = 10 * 60_000;
/** Before any sibling has finished, a turn may take this long. */
export const HIVE_BUDGET_FIRST_MS = 45 * 60_000;

/**
 * A turn a provider cut short on a quota/rate limit is not a miss: the same model continues after a
 * short cooldown, up to LIMIT_RETRIES times, before the step/build counts it against the model.
 * Shared by the swarm runner and parallel builds so both back off the same way.
 */
export const LIMIT_CONTINUE_TEXT = "Continue exactly where you left off.";
export const LIMIT_RETRY_MS = 20_000;
export const LIMIT_RETRIES = 2;

/**
 * How long one turn of a step may run before Faro stops it and the ladder takes over: three times
 * the median of the steps already merged, never under ten minutes, and 45 minutes until one has
 * merged. A slow but correct worker is measured against its siblings, not a constant. Pure, for tests.
 */
export function stepBudgetMs(finishedSecs: readonly number[]): number {
  const secs = finishedSecs.filter((s) => Number.isFinite(s) && s > 0).sort((a, b) => a - b);
  if (!secs.length) return HIVE_BUDGET_FIRST_MS;
  const mid = secs.length % 2 ? secs[(secs.length - 1) / 2]! : (secs[secs.length / 2 - 1]! + secs[secs.length / 2]!) / 2;
  return Math.max(HIVE_BUDGET_FLOOR_MS, Math.round(mid * 3 * 1000));
}

/** "2 fixed after the check, 1 by a stronger model", or "" when every step went through first time. Pure, for tests. */
export function ladderNote(steps: ReadonlyArray<{ state: HiveStepState; rung?: HiveRung }>): string {
  const ok = steps.filter((s) => s.state === "ok");
  const repaired = ok.filter((s) => s.rung === "repair").length;
  const escalated = ok.filter((s) => s.rung === "escalate").length;
  return [repaired ? `${repaired} fixed after the check` : "", escalated ? `${escalated} by a stronger model` : ""].filter(Boolean).join(", ");
}

/** Steps that can't run because a step they need failed or was skipped. Pure, for tests. */
export function blockedBy(needs: readonly number[], bad: ReadonlySet<number>): number | null {
  for (const n of needs) if (bad.has(n)) return n;
  return null;
}

/** "4 of 7 merged · 2 building", for a card or a push. */
export function hiveLine(steps: ReadonlyArray<{ state: HiveStepState }>): { done: number; total: number; running: number; failed: number } {
  return {
    done: steps.filter((s) => s.state === "ok").length,
    total: steps.length,
    running: steps.filter((s) => s.state === "run" || s.state === "check").length,
    failed: steps.filter((s) => s.state === "failed" || s.state === "skipped").length,
  };
}

/** The swarm's id: short, sortable, safe in a branch name. */
export function hiveId(now = Date.now(), rand = Math.random()): string {
  return `hv-${now.toString(36)}-${Math.floor(rand * 36 ** 4).toString(36).padStart(4, "0")}`;
}
