/**
 * Swarms (1.12): one task, split by a planner into small steps that cheap models build at once,
 * each in its own worktree. Faro runs the project check on each step, merges what passes into the
 * swarm's own worktree in waves, and checks the whole at the end. Your branch is never touched and
 * nothing is pushed. It starts only from your tap on Home.
 *
 * This file holds the pure pieces and the RPCs; the runner is `server/hive.ts`.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Metadata on every agent of a swarm: `{ id, role: "planner" | "worker", step? }`. */
export const HIVE_META = "faro.hive";
/** The plan the planner writes, in the swarm's worktree. Never committed. */
export const HIVE_PLAN = ".faro/swarm.md";
export const HIVE_SIZES = [3, 4, 6, 8] as const;
export const HIVE_DEFAULT_SIZE = 4;
/** At most this many steps: past it a swarm is a project, and the planner is told so. */
export const HIVE_MAX_STEPS = 16;

export type HiveStepState = "wait" | "run" | "check" | "ok" | "failed" | "skipped";
export type HiveState = "planning" | "building" | "checking" | "done" | "partial" | "failed" | "stopped";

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
});
export type HiveView = z.infer<typeof hiveView>;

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

/** How many steps of a swarm of `total` may be handed a tier up. Pure, for tests. */
export function escalationsAllowed(total: number): number {
  return Math.max(1, Math.ceil(total * HIVE_ESCALATE_SHARE));
}

/** What the model that built a step is told when Faro's check fails on it, or it changed nothing. Pure, for tests. */
export function repairPrompt(step: { text: string; files: readonly string[] }, check: string | null, failure: string | null): string {
  const scope = step.files.length ? ` Stay inside your step (${step.files.join(", ")}).` : " Stay inside your step.";
  if (failure === null) {
    return [`Faro sees no change in your worktree, so step "${step.text}" isn't done. Do it now.${scope}`, "End with two lines: what you changed, and what you checked."].join("\n");
  }
  return [
    `Faro ran \`${check ?? "the check"}\` on your step and it fails:`,
    "```",
    failure,
    "```",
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
): string {
  return [
    workerPrompt(task, plan, step, check),
    "",
    "## Where it stands",
    failure === null
      ? `A cheaper model (${tried}) tried this step in this worktree and changed nothing that counts.`
      : `A cheaper model (${tried}) did this step in this worktree, uncommitted, and \`${check ?? "the check"}\` still fails:`,
    ...(failure === null ? [] : ["```", failure, "```"]),
    "Read what it left (`git diff`) first: keep what is right, fix what is wrong. Never skip, weaken or delete a test to make it pass.",
  ].join("\n");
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
