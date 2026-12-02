/**
 * Faro 1.14 A, "Do the tests bite?", over the sandbox in lab.ts. Passing tests prove little if they
 * would pass with the code broken, so this breaks it: it takes the lines the change added in source
 * files (shared/mutate.ts picks them and the fault for each), makes one copy of your files as they
 * are, runs the check on it unchanged (it has to pass), then for each fault writes it into the copy,
 * runs the check and puts the file back. A fault the check fails on, or hangs on, was caught; one it
 * passes slipped through; one that stopped the code compiling says nothing about the tests and isn't
 * counted. Your own files are never written.
 *
 * Like the other lab searches it takes the command as an argument: the daemon detects it on your
 * folder (never from a client) and passes it in.
 */
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDiff } from "../shared/hardchecks";
import { failureTail, mutateOutcome, mutateWhy, overlayOf, type Change, type MutateSlip, type MutateVerdict } from "../shared/lab";
import { applyMutant, brokeBuild, isSourcePath, planMutants, shown, type Mutant, type SourceFile } from "../shared/mutate";
import { git } from "./git";
import { RUN_TIMEOUT_MS, createSandbox, recordRun, repoTop } from "./lab";
import { Stopped, changesSince, halt, type RunCtx } from "./lab-run";

/** About how long the whole probe may take; once it is spent, the faults not yet tried are left. */
export const MUTATE_BUDGET_MS = 15 * 60_000;
/** A fault's run may take this many times the unchanged run, but never less than a minute. */
const PATIENCE = 3;
const FLOOR_MS = 60_000;
const MAX_FILES = 80;
/** More changed files than this aren't copied into a throwaway folder (Prove's limit too). */
const MAX_CHANGES = 2000;
const MAX_FILE_BYTES = 400_000;
const SLIPS_SHOWN = 12;

export type MutantEnd = "caught" | "slipped" | "broke" | "untried";

export type MutateCore = {
  verdict: MutateVerdict;
  why: string;
  base: string;
  planned: number;
  caught: number;
  slipped: number;
  broke: number;
  untried: number;
  /** How long the unchanged check took, in seconds. */
  secs: number;
  slips: MutateSlip[];
  /** What the unchanged check printed when it failed. */
  tail: string;
  /** Every fault and how it ended, in file and line order. `hung` marks one the check never finished. */
  results: Array<Mutant & { end: MutantEnd; hung?: boolean }>;
};

export type MutateCtx = RunCtx & {
  base: string;
  /** The changes since `base`, when the caller read them already. */
  changes?: readonly Change[];
  /** The most faults to try. */
  max: number;
  budgetMs?: number;
  /** For tests: the shortest a fault's run may be allowed, and a clock. */
  floorMs?: number;
  clock?: () => number;
};

/** Added line numbers per file, from the diff against `base` (untracked files: every line). */
async function addedLines(top: string, base: string, paths: readonly string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  for (let i = 0; i < paths.length; i += 100) {
    // The prefixes are named so a git set to `diff.mnemonicPrefix` (c/ w/) or `diff.noprefix` reads the same as any other.
    const args = ["--literal-pathspecs", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", base, "--"];
    const raw = await git(top, [...args, ...paths.slice(i, i + 100)], { timeout: 30_000 }).catch(() => "");
    for (const f of parseDiff(raw)) out.set(f.path, f.added.map((l) => l.line));
  }
  return out;
}

/** The source files a change touched, as they are in your folder, with the lines it added. */
async function sourcesOf(top: string, base: string, changes: readonly Change[]): Promise<SourceFile[]> {
  const wanted = changes.filter((c) => c.status !== "D" && isSourcePath(c.path)).slice(0, MAX_FILES);
  if (!wanted.length) return [];
  const diffed = await addedLines(top, base, wanted.map((c) => c.path));
  const out: SourceFile[] = [];
  for (const c of wanted) {
    const file = join(top, ...c.path.split("/"));
    // A link isn't followed: what it leads to isn't this file.
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const content = await readFile(file, "utf8").catch(() => null);
    if (content === null) continue;
    // A file git has no diff for is new to it (untracked): all of it was added.
    const added = diffed.get(c.path) ?? (c.status === "A" ? Array.from({ length: content.split("\n").length }, (_, i) => i + 1) : []);
    if (added.length) out.push({ path: c.path, content, added });
  }
  return out;
}

const secs = (ms: number): number => Math.max(1, Math.round(ms / 1000));

export async function mutateWith(ctx: MutateCtx): Promise<MutateCore> {
  const now = ctx.clock ?? Date.now;
  const began = now();
  const budget = ctx.budgetMs ?? MUTATE_BUDGET_MS;
  const base = ctx.base.slice(0, 12);
  const none = (verdict: MutateVerdict, why: string, more: Partial<MutateCore> = {}): MutateCore => ({ verdict, why, base, planned: 0, caught: 0, slipped: 0, broke: 0, untried: 0, secs: 0, slips: [], tail: "", results: [], ...more });

  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  if (!changes.length) return none("no-mutants", mutateWhy.noChanges);
  if (changes.length > MAX_CHANGES) return none("inconclusive", `${changes.length} files changed: too many to copy into a throwaway folder.`);
  ctx.step?.("copy");
  const top = (await repoTop(ctx.cwd))?.top;
  if (!top) throw new Error("This folder isn't in a git repository.");
  const plan = planMutants(await sourcesOf(top, ctx.base, changes), ctx.max);
  if (!plan.length) return none("no-mutants", mutateWhy.noMutants);

  halt(ctx);
  const sandbox = await createSandbox(ctx.cwd, ctx.base);
  try {
    // Your files as they are: the old code with every change laid over it, the way Prove's second run is.
    await sandbox.overlay(overlayOf(changes));
    const tree = await sandbox.tree();
    const run = async (timeoutMs: number) => {
      halt(ctx);
      const r = await sandbox.run(ctx.command, timeoutMs, ctx.signal);
      if (r.stopped) throw new Stopped();
      return r;
    };
    // Only the runs on your files as they are are noted: a copy with a fault in it is a state nobody will have.
    const note = (r: { ok: boolean; ms: number; timedOut: boolean }): void => {
      if (tree && !r.timedOut) recordRun(ctx.cwd, { tree, command: ctx.command, ok: r.ok, at: new Date().toISOString(), ms: r.ms, lab: true });
    };

    ctx.step?.("baseline");
    const first = await run(ctx.timeoutMs ?? RUN_TIMEOUT_MS);
    note(first);
    if (first.timedOut) return none("inconclusive", mutateWhy.baselineSlow, { planned: plan.length, secs: secs(first.ms) });
    if (!first.ok) return none("fails-first", mutateWhy.failsFirst, { planned: plan.length, secs: secs(first.ms), tail: failureTail(first.output) });

    const patience = Math.min(RUN_TIMEOUT_MS, Math.max(ctx.floorMs ?? FLOOR_MS, PATIENCE * first.ms));
    const results: MutateCore["results"] = [];
    for (let i = 0; i < plan.length; i++) {
      const m = plan[i]!;
      if (now() - began >= budget) {
        results.push({ ...m, end: "untried" });
        continue;
      }
      halt(ctx);
      ctx.step?.("mutant", i + 1, plan.length);
      const file = join(sandbox.dir, ...m.path.split("/"));
      // Never write through a link: in the copy a link can lead into your folder.
      const plain = (await lstat(file).catch(() => null))?.isFile() === true;
      const original = plain ? await readFile(file).catch(() => null) : null;
      const broken = original ? applyMutant(original.toString("utf8"), m) : null;
      // The file isn't what Faro read (it moved on, or the copy lacks it): leave this one.
      if (!original || broken === null) {
        results.push({ ...m, end: "untried" });
        continue;
      }
      await writeFile(file, broken);
      // The copy goes back to your files, whatever happened: the next fault starts from them.
      const r = await run(patience).finally(() => writeFile(file, original));
      if (r.timedOut) results.push({ ...m, end: "caught", hung: true });
      else if (r.ok) results.push({ ...m, end: "slipped" });
      else results.push({ ...m, end: brokeBuild(r.output, m.path) ? "broke" : "caught" });
    }

    const count = (end: MutantEnd): number => results.filter((r) => r.end === end).length;
    const core = { planned: plan.length, caught: count("caught"), slipped: count("slipped"), broke: count("broke"), untried: count("untried"), secs: secs(first.ms), results };
    const slips = results.filter((r) => r.end === "slipped").slice(0, SLIPS_SHOWN).map((m): MutateSlip => ({ path: m.path.slice(0, 400), line: m.line, ...shown(m), op: m.op }));

    // A check that failed on a fault might only have failed: ask the unchanged files once more.
    if (core.caught > 0) {
      ctx.step?.("again");
      const again = await run(patience);
      note(again);
      if (!again.ok) return none("flaky", mutateWhy.flaky, { ...core, slips });
    }
    const { verdict, why } = mutateOutcome(core);
    return none(verdict, why, { ...core, slips });
  } finally {
    await sandbox.dispose();
  }
}
