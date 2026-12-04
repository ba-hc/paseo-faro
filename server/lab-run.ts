/**
 * The proof lab's two searches, over the sandbox in lab.ts. "Prove the tests" runs the check twice
 * on the old code: with only the changed tests (red, expected to fail) and with the whole change
 * (green, expected to pass). "Which turn broke it" runs it on the tree before each kept turn and
 * on the tree now, and halves the range to the first turn after which it fails.
 *
 * Both take the command as an argument. The daemon detects it on your folder (never from a
 * client) and passes it in; these functions run whatever they are given, so a test can bypass
 * trust and a caller can't.
 */
import {
  bisectTurns,
  failureTail,
  gate,
  mergeChanges,
  overlayOf,
  parseNameStatus,
  planProof,
  proofVerdict,
  splitChanges,
  tailLines,
  type BisectOutcome,
  type Change,
  type Gated,
  type Probe,
  type ProofTag,
  type Verdict,
} from "../shared/lab";
import { git } from "./git";
import { RUN_TIMEOUT_MS, createSandbox, recordRun, repoTop, treeOfCommit } from "./lab";

/** Thrown when a Stop was asked: before a run starts, or in the middle of one (its process tree is killed). */
export class Stopped extends Error {
  constructor() {
    super("Stopped.");
    this.name = "Stopped";
  }
}

export type RunCtx = {
  cwd: string;
  command: string;
  /** What the job is doing now, as a code the client words: "copy", "red", "green", "again", "now", "state", "confirm". */
  step?: (code: string, n?: number, of?: number) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the run in progress is killed at once instead of being waited for. */
  signal?: AbortSignal;
  timeoutMs?: number;
};

export const halt = (ctx: RunCtx): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

const asProbe = (r: { ok: boolean; timedOut: boolean; ms: number; output: string; code: number | null }): Probe => ({ ok: r.ok, timedOut: r.timedOut, ms: r.ms, output: r.output, code: r.code });
const secs = (ms: number): number => Math.max(1, Math.round(ms / 1000));

// ── What changed ───────────────────────────────────────────────────────────────────────────────

/** Files that differ between `base` and your folder as it is now: tracked changes and untracked files. */
export async function changesSince(cwd: string, base: string): Promise<Change[]> {
  if (!/^[0-9a-f]{40,64}$/i.test(base)) throw new Error("That isn't a commit.");
  const [raw, others] = await Promise.all([
    git(cwd, ["diff", "--name-status", "-z", "--no-renames", base, "--"], { timeout: 30_000 }),
    git(cwd, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"], { timeout: 30_000 }).catch(() => ""),
  ]);
  return mergeChanges(parseNameStatus(raw), others.split("\0").filter(Boolean));
}

/** How many files git doesn't track yet (not counting ignored ones). */
export async function untrackedCount(cwd: string): Promise<number> {
  const raw = await git(cwd, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"], { timeout: 30_000 }).catch(() => "");
  return raw.split("\0").filter(Boolean).length;
}

/** The commit for the tree as it is now: a stash commit made without touching anything, or HEAD when clean. */
export async function snapshotNow(cwd: string): Promise<string> {
  const stash = (await git(cwd, ["stash", "create", "Faro lab"], { timeout: 30_000 }).catch(() => "")).trim();
  if (/^[0-9a-f]{40,64}$/i.test(stash)) return stash;
  const head = (await git(cwd, ["rev-parse", "HEAD"])).trim();
  if (!/^[0-9a-f]{40,64}$/i.test(head)) throw new Error("This repository has no commit yet.");
  return head;
}

// ── Prove the tests ────────────────────────────────────────────────────────────────────────────

const MAX_CHANGES = 2000;

export type ProveCore = {
  verdict: Verdict;
  why: string;
  base: string;
  tests: string[];
  testsTotal: number;
  changed: number;
  red: ProofTag | null;
  green: ProofTag | null;
  redTail: string;
  greenTail: string;
  /** The id of the files the green run saw: the change as it is in your folder. */
  greenTree: string | null;
};

const tag = (g: Gated): ProofTag => ({ ok: g.first.ok, secs: secs(g.first.ms), flaky: g.flaky });

/** A copy at `base`, translating a canceled `git worktree add` into the job's own Stopped. */
async function sandboxFor(ctx: RunCtx, base: string) {
  try {
    return await createSandbox(ctx.cwd, base, ctx.signal);
  } catch (error) {
    if (ctx.signal?.aborted || ctx.stopped?.()) throw new Stopped();
    throw error;
  }
}

/** One side: a copy at `base` with `plan` applied, the check run in it (twice when the first answer was the unexpected one). */
async function side(ctx: RunCtx, base: string, plan: { write: readonly string[]; remove: readonly string[] }, code: "red" | "green", suspect: (first: Probe) => boolean): Promise<{ gated: Gated; tree: string | null }> {
  halt(ctx);
  ctx.step?.(code);
  const sandbox = await sandboxFor(ctx, base);
  try {
    await sandbox.overlay(plan);
    const tree = await sandbox.tree();
    let runs = 0;
    const gated = await gate(async () => {
      halt(ctx);
      if (runs++) ctx.step?.("again");
      const r = await sandbox.run(ctx.command, ctx.timeoutMs ?? RUN_TIMEOUT_MS, ctx.signal);
      if (r.stopped) throw new Stopped();
      if (tree && !r.timedOut) recordRun(ctx.cwd, { tree, command: ctx.command, ok: r.ok, at: new Date().toISOString(), ms: r.ms, lab: true });
      return asProbe(r);
    }, suspect);
    return { gated, tree };
  } finally {
    await sandbox.dispose();
  }
}

/**
 * Red, then green, on copies of `base`. The changes come from `changes` when the caller read them
 * already, otherwise from git. A verdict that needs no run (no tests, only tests) comes back at once.
 */
export async function proveWith(ctx: RunCtx & { base: string; changes?: readonly Change[] }): Promise<ProveCore> {
  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  const { tests, rest } = splitChanges(changes);
  // The files the proof is about: tests added or changed. A deleted one is applied to red but isn't one of them.
  const names = tests.filter((c) => c.status !== "D").map((c) => c.path);
  const core = { base: ctx.base.slice(0, 12), tests: names.slice(0, 12), testsTotal: names.length, changed: rest.length, red: null, green: null, redTail: "", greenTail: "", greenTree: null };
  const plan = planProof(changes, true);
  if (plan) return { ...core, ...plan };
  if (changes.length > MAX_CHANGES) return { ...core, verdict: "inconclusive", why: `${changes.length} files changed: too many to copy into a throwaway folder.` };
  ctx.step?.("copy");
  // Red: only the tests, so a test that needs the change must fail. Green: everything.
  const red = await side(ctx, ctx.base, overlayOf(tests), "red", (first) => first.ok);
  const green = await side(ctx, ctx.base, overlayOf(changes), "green", (first) => !first.ok);
  const { verdict, why } = proofVerdict(red.gated, green.gated);
  return {
    ...core,
    verdict,
    why,
    red: tag(red.gated),
    green: tag(green.gated),
    redTail: tailLines(red.gated.first.output),
    greenTail: green.gated.first.ok ? "" : failureTail(green.gated.first.output),
    greenTree: green.tree,
  };
}

// ── Which turn broke it ────────────────────────────────────────────────────────────────────────

export type BisectCore = {
  outcome: BisectOutcome["kind"];
  /** The ring index of the turn after which it fails, when it does. */
  turn: number | null;
  why: string;
  probes: number;
  /** What the check printed in the first failing state. */
  tail: string;
  /** `git diff --stat` between the last passing state and the first failing one. */
  stat: string;
};

export const BISECT_WHY: Readonly<Record<BisectOutcome["kind"], string>> = {
  "passes-now": "The check passes on the files as they are now, in a clean copy.",
  "already-failing": "The check fails on the files from before the oldest turn Faro kept.",
  broke: "It passes just before that turn and fails right after it.",
  flaky: "The check gave different answers on two runs of the same files, so the search can't tell.",
  inconclusive: "The check ran past its time limit in a copy.",
};

/**
 * `commits` are the states, oldest first: the tree before each kept turn, then the tree now (last).
 * Each probe is a fresh copy of one commit, with nothing overlaid. Untracked files are in no state.
 */
export async function bisectWith(ctx: RunCtx & { commits: readonly string[] }): Promise<BisectCore> {
  const turns = ctx.commits.length - 1;
  const outputs = new Map<number, string>();
  const byCommit = new Map<string, Probe>();
  const state = async (i: number, fresh: boolean): Promise<Probe> => {
    halt(ctx);
    const commit = ctx.commits[i]!;
    const hit = fresh ? undefined : byCommit.get(commit);
    if (hit) {
      outputs.set(i, hit.output);
      return hit;
    }
    if (fresh) ctx.step?.("confirm");
    else if (i === turns) ctx.step?.("now");
    else ctx.step?.("state", i + 1, turns);
    const sandbox = await sandboxFor(ctx, commit);
    try {
      const tree = await treeOfCommit(ctx.cwd, commit);
      const r = await sandbox.run(ctx.command, ctx.timeoutMs ?? RUN_TIMEOUT_MS, ctx.signal);
      if (r.stopped) throw new Stopped();
      if (tree && !r.timedOut) recordRun(ctx.cwd, { tree, command: ctx.command, ok: r.ok, at: new Date().toISOString(), ms: r.ms, lab: true });
      const probe = asProbe(r);
      if (!fresh) byCommit.set(commit, probe);
      outputs.set(i, probe.output);
      return probe;
    } finally {
      await sandbox.dispose();
    }
  };
  const { outcome, probes } = await bisectTurns(turns, (i) => state(i, false), (i) => state(i, true));
  const turn = outcome.kind === "broke" ? outcome.turn : null;
  const failing = turn === null ? (outcome.kind === "already-failing" ? 0 : null) : turn + 1;
  const tail = failing !== null && outputs.has(failing) ? failureTail(outputs.get(failing)!) : "";
  let stat = "";
  if (turn !== null) {
    stat = (await git(ctx.cwd, ["diff", "--stat=100", "--no-color", ctx.commits[turn]!, ctx.commits[turn + 1]!, "--"], { timeout: 30_000 }).catch(() => "")).trim().slice(0, 1500);
  }
  return { outcome: outcome.kind, turn, why: outcome.kind === "inconclusive" && outcome.why ? outcome.why : BISECT_WHY[outcome.kind], probes, tail, stat };
}

/** Whether `cwd` is in a git repository at all (the lab needs one). */
export async function inRepo(cwd: string): Promise<boolean> {
  return (await repoTop(cwd)) !== null;
}
