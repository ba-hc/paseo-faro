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

// ── Faro 1.24: the fast diff-hunk gate ─────────────────────────────────────────────────────────

export type DiffLine = { path: string; line: number; text?: string };

export type HunkMutant = { path: string; line: number; op: Mutant["op"]; before: string; after: string; end: "killed" | "survived" | "broke" | "untried"; hung?: boolean };

export type HunkSummary = {
  /** Faults the check gave an answer on: killed + survived. */
  tested: number;
  killed: number;
  survived: number;
  /** Faults that stopped the code building: they say nothing about the tests. */
  broke: number;
  untried: number;
  /** The check each fault was judged by, and where it came from. */
  command: string | null;
  source: "caller" | "affected" | null;
  /** Why nothing was tested, when nothing was. */
  reason: string | null;
  mutants: HunkMutant[];
};

export type HunkOptions = {
  maxMutants?: number;
  /** The check to judge each fault by. Without it the tests that reach the changed files are found and run. */
  testCmd?: string;
  /** Find the affected tests when no `testCmd` is given (default true). */
  runAffectedFirst?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** For tests: the shortest a fault's run may be allowed. */
  floorMs?: number;
};

const HUNK_MAX = 12;
const HUNK_MAX_CAP = 60;
const COMMIT = /^[0-9a-f]{40,64}$/;

const relOk = (p: string): boolean => !!p && !p.startsWith("/") && !/^[A-Za-z]:/.test(p) && !p.split("/").some((s) => s === ".." || s === "") && !p.includes("\0");

async function headCommit(cwd: string): Promise<string | null> {
  const head = (await git(cwd, ["rev-parse", "--verify", "HEAD"], { timeout: 15_000 }).catch(() => "")).trim();
  return COMMIT.test(head) ? head : null;
}

/**
 * Breaks only the lines a caller names (the lines a diff added or edited), runs only the tests that reach
 * them (or `testCmd`), and counts which faults the tests killed. Every run happens in a throwaway copy of
 * the repository (HEAD with your changes laid over it), so your folder is never written. The faults come
 * from `mutantsIn`, the same reader the full probe uses (with `faro-core.wasm` when `initWasm()` ran).
 * Paths are relative to `cwd`.
 */
export async function mutateDiffHunks(cwd: string, diffLines: readonly DiffLine[], opts: HunkOptions = {}): Promise<HunkSummary> {
  const max = Math.max(1, Math.min(HUNK_MAX_CAP, Math.floor(opts.maxMutants ?? HUNK_MAX)));
  const out = (more: Partial<HunkSummary>): HunkSummary => ({ tested: 0, killed: 0, survived: 0, broke: 0, untried: 0, command: null, source: null, reason: null, mutants: [], ...more });

  // The named lines, per file, with the text the caller saw when it gave one.
  const wanted = new Map<string, Map<number, string | undefined>>();
  for (const d of diffLines) {
    const path = String(d?.path ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
    if (!relOk(path) || !isSourcePath(path) || !Number.isInteger(d.line) || d.line < 1) continue;
    const lines = wanted.get(path) ?? new Map<number, string | undefined>();
    lines.set(d.line, typeof d.text === "string" ? d.text : undefined);
    wanted.set(path, lines);
  }
  if (!wanted.size) return out({ reason: mutateWhy.noMutants });

  const files: SourceFile[] = [];
  for (const [path, lines] of [...wanted].slice(0, MAX_FILES)) {
    const file = join(cwd, ...path.split("/"));
    // A link isn't followed: what it leads to isn't this file.
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const content = await readFile(file, "utf8").catch(() => null);
    if (content === null) continue;
    const rows = content.split("\n");
    // A line whose text isn't what the caller saw has moved on: it is left alone.
    const added = [...lines].filter(([n, text]) => text === undefined || (rows[n - 1] ?? "").replace(/\r$/, "") === text.replace(/\r$/, "")).map(([n]) => n);
    if (added.length) files.push({ path, content, added });
  }
  const plan = planMutants(files, max);
  if (!plan.length) return out({ reason: mutateWhy.noMutants });

  // The check: the caller's, or the tests that reach the changed files.
  let command: string | null = opts.testCmd?.trim() || null;
  let source: HunkSummary["source"] = command ? "caller" : null;
  let commands: Array<{ dir: string; text: string }> = command ? [{ dir: "", text: command }] : [];
  if (!command && opts.runAffectedFirst !== false) {
    const { computeAffected } = await import("./affected");
    const touched = [...new Set(plan.map((m) => m.path))].map((path): Change => ({ status: "M", path }));
    const answer = await computeAffected(cwd, touched).catch(() => null);
    commands = (answer?.commands ?? []).filter((c) => !c.dir || relOk(c.dir)).map((c) => ({ dir: c.dir, text: c.text }));
    if (commands.length) {
      command = commands.map((c) => (c.dir ? `(cd ${c.dir}) ${c.text}` : c.text)).join(" && ");
      source = "affected";
    }
  }
  const untried = (reason: string): HunkSummary =>
    out({ untried: plan.length, command, source, reason, mutants: plan.map((m) => ({ path: m.path, line: m.line, op: m.op, ...shown(m), end: "untried" as const })) });
  if (!commands.length) return untried("No test reaches these lines and no test command was given.");

  const head = await headCommit(cwd);
  if (!head) return untried("This folder isn't in a git repository with a commit.");
  const changes = await changesSince(cwd, head);
  const sandbox = await createSandbox(cwd, head, opts.signal);
  try {
    // Your files as they are: HEAD with every change laid over it.
    await sandbox.overlay(overlayOf(changes));
    const { runLine } = await import("./affected");
    const runAll = async (timeoutMs: number): Promise<{ ok: boolean; timedOut: boolean; output: string; ms: number }> => {
      const started = Date.now();
      let output = "";
      for (const c of commands) {
        const dir = c.dir ? join(sandbox.runDir, ...c.dir.split("/")) : sandbox.runDir;
        const left = timeoutMs - (Date.now() - started);
        if (left <= 0) return { ok: false, timedOut: true, output, ms: Date.now() - started };
        const r = await runLine(dir, c.text, { timeoutMs: left, ...(opts.signal ? { signal: opts.signal } : {}) });
        if (r.stopped) throw new Stopped();
        output += `${r.output}\n`;
        if (!r.ok) return { ok: false, timedOut: r.timedOut, output, ms: Date.now() - started };
      }
      return { ok: true, timedOut: false, output, ms: Date.now() - started };
    };
    const first = await runAll(opts.timeoutMs ?? RUN_TIMEOUT_MS);
    if (!first.ok) return untried(first.timedOut ? mutateWhy.baselineSlow : mutateWhy.failsFirst);
    const patience = Math.min(RUN_TIMEOUT_MS, Math.max(opts.floorMs ?? FLOOR_MS, PATIENCE * first.ms));
    const mutants: HunkMutant[] = [];
    for (const m of plan) {
      const row = { path: m.path, line: m.line, op: m.op, ...shown(m) };
      const file = join(sandbox.runDir, ...m.path.split("/"));
      // Never write through a link: in the copy a link can lead into your folder.
      const plain = (await lstat(file).catch(() => null))?.isFile() === true;
      const original = plain ? await readFile(file).catch(() => null) : null;
      const broken = original ? applyMutant(original.toString("utf8"), m) : null;
      if (!original || broken === null || opts.signal?.aborted) {
        mutants.push({ ...row, end: "untried" });
        continue;
      }
      await writeFile(file, broken);
      // The copy goes back to your files, whatever happened: the next fault starts from them.
      const r = await runAll(patience).finally(() => writeFile(file, original));
      if (r.timedOut) mutants.push({ ...row, end: "killed", hung: true });
      else if (r.ok) mutants.push({ ...row, end: "survived" });
      else mutants.push({ ...row, end: brokeBuild(r.output, m.path) ? "broke" : "killed" });
    }
    const count = (end: HunkMutant["end"]): number => mutants.filter((x) => x.end === end).length;
    const killed = count("killed");
    const survived = count("survived");
    return out({ tested: killed + survived, killed, survived, broke: count("broke"), untried: count("untried"), command, source, mutants });
  } finally {
    await sandbox.dispose();
  }
}

/** The lines your folder adds or edits against HEAD (untracked source files: every line), relative to `cwd`, ready for `mutateDiffHunks`. */
export async function changedLinesOf(cwd: string): Promise<DiffLine[]> {
  const head = await headCommit(cwd);
  const at = head ? await repoTop(cwd) : null;
  if (!head || !at) return [];
  const sources = await sourcesOf(at.top, head, await changesSince(cwd, head));
  const lead = at.prefix ? `${at.prefix.replace(/\/+$/, "")}/` : "";
  const out: DiffLine[] = [];
  for (const f of sources) {
    if (lead && !f.path.startsWith(lead)) continue;
    const rows = f.content.split("\n");
    for (const line of f.added) out.push({ path: f.path.slice(lead.length), line, text: (rows[line - 1] ?? "").replace(/\r$/, "") });
  }
  return out;
}
