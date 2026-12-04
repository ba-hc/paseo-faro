/**
 * "Breaks together" (1.14) on the daemon. The radar says two branches merge cleanly; this finds out
 * whether the merge still works. It builds the merge as a commit that nothing points at (`git
 * merge-tree` already wrote the tree; `commit-tree` gives it two parents), makes a throwaway copy of
 * it with the proof lab's sandbox, and runs the project's check there. When that fails it runs each
 * side alone, so the answer says who to blame: both pass alone and fail merged ("Breaks together"),
 * a side fails by itself, or Faro could not say and tells why.
 *
 * Nothing here touches your branches, refs, index or files: the commit is unreachable (git collects
 * it later), the copy lives in the system's temp folder and is always removed. The command is the
 * project's check, detected on the daemon (never one a client sent). One pair at a time, through the
 * lab's gate, and only from a tap or, with the `radarTogether` setting on, for a pair that has new
 * files after a turn in a repository whose check Faro may run by itself.
 */
import { normPath } from "../shared/path";
import { parseMergeTree } from "../shared/radar";
import type { RadarView } from "../shared/radar-contracts";
import { redactSecrets } from "../shared/redact";
import {
  KEEP_RESULTS,
  failingTail,
  judge,
  knownRun,
  probeOf,
  readKept,
  confirmed,
  shaKey,
  type Alone,
  type Judged,
  type NotChecked,
  type TogetherResult,
} from "../shared/together";
import type { RunRecord } from "../shared/lab";
import type { Check } from "./check";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, recordRun, repoTop, runsOf, treeOfCommit } from "./lab";
import { FIXED, gitReady, gitx, wireSide, type CleanPair } from "./radar";

/** The first line of an error, masked and short: what a card says when a copy couldn't be made. */
const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

// ── The merge, as a commit nothing points at ───────────────────────────────────────────────────

export type Built = { ok: true; tree: string; commit: string } | { ok: false; code: NotChecked; detail: string };

/**
 * The merge of two commits as a commit: the tree `git merge-tree --write-tree` printed, with both as
 * parents. No ref, no branch, nothing in any worktree changes; the same two commits give the same
 * merge commit (fixed identity and date), and git's garbage collection removes it later.
 */
export async function buildMerge(dir: string, a: string, b: string): Promise<Built> {
  const out = await gitx(dir, ["merge-tree", "--write-tree", "--name-only", "-z", a, b], { timeout: 30_000 });
  const merge = parseMergeTree(out.stdout, out.code);
  if (merge.error) return { ok: false, code: "merge", detail: redactSecrets(merge.error).slice(0, 300) };
  if (!merge.clean || !merge.tree) return { ok: false, code: "conflict", detail: "" };
  const made = await gitx(dir, ["-c", "commit.gpgsign=false", "commit-tree", merge.tree, "-p", a, "-p", b, "-m", "faro: together"], { env: { GIT_OPTIONAL_LOCKS: "0", ...FIXED }, timeout: 15_000 });
  const commit = made.stdout.trim();
  if (made.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(commit)) return { ok: false, code: "merge", detail: redactSecrets(made.stderr.trim().split(/\r?\n/)[0] ?? "").slice(0, 300) };
  return { ok: true, tree: merge.tree, commit };
}

// ── One pair ───────────────────────────────────────────────────────────────────────────────────

class Halt extends Error {}

export type PairRun = {
  pair: CleanPair;
  /** The check, detected on the daemon under the rule that fits how this run started. */
  command: string;
  timeoutMs?: number;
  /** Where the run is: "merge", or "a" / "b" for a side run alone. */
  step?: (code: "merge" | "a" | "b") => void;
  /** True once Faro is shutting down: checked between runs. */
  stopped?: () => boolean;
  /** Aborts the run in progress (its process tree is killed), so a shutdown doesn't wait out a long check. */
  signal?: AbortSignal;
  now?: () => number;
};

/** A pair that could not be checked, and why. */
export function notChecked(command: string, code: NotChecked, detail = "", at = new Date().toISOString()): TogetherResult {
  return { verdict: "not-checked", side: null, code, detail: redactSecrets(detail).slice(0, 300), command: command.slice(0, 300), tail: "", at, runs: 0 };
}

/**
 * Builds the merge of the pair and runs the check on it in a throwaway copy; when it fails, runs
 * each side alone (a side whose exact files Faro's run log already has a result for is not run
 * again). The copy is always removed. Never throws: a copy that couldn't be made is an answer.
 */
export async function checkPair(o: PairRun): Promise<TogetherResult> {
  const { pair, command } = o;
  const timeoutMs = o.timeoutMs ?? RUN_TIMEOUT_MS;
  const when = () => new Date((o.now ?? Date.now)()).toISOString();
  let runs = 0;
  const halt = () => {
    if (o.stopped?.()) throw new Halt();
  };
  try {
    if (!(await gitReady()).ok) return notChecked(command, "git-old", "", when());
    const merge = await buildMerge(pair.dir, pair.aSha, pair.bSha);
    if (!merge.ok) return notChecked(command, merge.code, merge.detail, when());

    /** Every run Faro logged for the folders of the pair: the same files and command are the same answer. */
    const logged = (): RunRecord[] => {
      const dirs = new Map<string, string>();
      for (const d of [pair.dir, pair.aDir, pair.bDir]) if (d) dirs.set(normPath(d), d);
      return [...dirs.values()].flatMap((d) => runsOf(d));
    };
    const dirOf = (side: "a" | "b") => (side === "a" ? pair.aDir : pair.bDir) ?? pair.dir;

    /** A copy of `commit` made from `dir` (its dependency folders are linked in); the check runs in it, twice when it fails. */
    const gated = async (dir: string, commit: string, tree: string | null, step: "merge" | "a" | "b") => {
      halt();
      o.step?.(step);
      const sandbox = await createSandbox(dir, commit);
      try {
        return await confirmed(async () => {
          halt();
          runs++;
          const r = await sandbox.run(command, timeoutMs, o.signal);
          if (r.stopped) throw new Halt();
          // The same note the lab makes of its own runs, so "Flaky here" and the next check see this one.
          if (tree && !r.timedOut) recordRun(dir, { tree, command, ok: r.ok, at: new Date().toISOString(), ms: r.ms, lab: true });
          return probeOf(r);
        });
      } finally {
        await sandbox.dispose();
      }
    };

    const judged: Judged = await judge({
      merged: async () => {
        if (knownRun(logged(), merge.tree, command) === "pass") return { first: { ok: true, timedOut: false, ms: 0, output: "", code: 0 }, again: null, flaky: false, timedOut: false, ok: true };
        return gated(pair.dir, merge.commit, merge.tree, "merge");
      },
      alone: async (side): Promise<Alone> => {
        const sha = side === "a" ? pair.aSha : pair.bSha;
        const tree = await treeOfCommit(pair.dir, sha);
        const known = tree ? knownRun(logged(), tree, command) : null;
        if (known) return { ok: known === "pass", timedOut: false, flaky: false, output: "", code: null, known: true };
        const g = await gated(dirOf(side), sha, tree, side);
        return { ok: g.ok, timedOut: g.timedOut, flaky: g.flaky, output: g.first.output, code: g.first.code ?? null, known: false };
      },
    });
    const tail = judged.verdict === "breaks" || judged.verdict === "fails-alone" ? failingTail(judged.output) : "";
    return { verdict: judged.verdict, side: judged.side, code: judged.code, detail: "", command: command.slice(0, 300), tail, at: when(), runs };
  } catch (error) {
    if (error instanceof Halt) return notChecked(command, "stopped", "", when());
    return notChecked(command, "copy", firstLine(error), when());
  }
}

// ── What is asked, queued, kept ────────────────────────────────────────────────────────────────

export type TogetherDeps = {
  /** At most one check per repository, shared with the proof lab. */
  gate: LabGate;
  /** The project's check: "asked" is a tap (a detected one counts: you saw it), "auto" only one Faro may run on its own. */
  command: (dir: string, mode: "asked" | "auto") => Promise<Check | null>;
  /** Where results are kept across a restart. */
  store?: { read: () => unknown; write: (value: unknown) => void };
  timeoutMs?: number;
  now?: () => number;
};

type Job = { pair: CleanPair; mode: "asked" | "auto" };

const RESULT_CACHE = 200;
/** The pairs the setting already looked at: old ones are forgotten, or the set grows with every commit. */
const SEEN_CACHE = 500;
/** The pairs whose note was told: old ones go for the same reason. */
const TOLD_CACHE = 500;

/** A result as the wire carries it: masked again and held to the contract's limits. */
const wireResult = (r: TogetherResult) => ({ ...r, tail: redactSecrets(r.tail).slice(-4000), detail: redactSecrets(r.detail).slice(0, 300), command: redactSecrets(r.command).slice(0, 300) });

/**
 * The queue of pairs to check, one at a time, and what was found, by the pair of commits it is about.
 * A pair whose side changed since shows its old answer as stale; the same two commits are never
 * checked twice by the setting (a tap asks again only when the answer was "not checked").
 */
export class Together {
  private readonly deps: TogetherDeps;
  /** The answers, by the two commits; the newest last. */
  private readonly results = new Map<string, { id: string; result: TogetherResult }>();
  /** The commits of each pair's latest answer: what a changed pair shows as stale. */
  private readonly latest = new Map<string, string>();
  private readonly told = new Set<string>();
  /** Pairs the setting already tried at these commits (an answer that said nothing is not tried again). */
  private readonly seen = new Set<string>();
  private readonly queue: Job[] = [];
  private current: { id: string; step: "merge" | "a" | "b" | "copy" } | null = null;
  private draining: Promise<void> | null = null;
  private disposed = false;
  /** Aborted on shutdown: the check that is running is stopped and its copy removed. */
  private readonly stop = new AbortController();

  constructor(deps: TogetherDeps) {
    this.deps = deps;
  }

  /** Brings in what an earlier run kept. Safe to call again: what is already known stays. */
  load(): void {
    const kept = readKept(this.deps.store?.read());
    if (!kept.length) return;
    const known = [...this.results];
    this.results.clear();
    for (const k of kept) {
      this.results.set(k.key, { id: k.id, result: k.result });
      this.latest.set(k.id, k.key);
    }
    for (const [key, v] of known) {
      this.results.delete(key);
      this.results.set(key, v);
      this.latest.set(v.id, key);
    }
  }

  private save(): void {
    const list = [...this.results].slice(-KEEP_RESULTS).map(([key, v]) => ({ id: v.id, key, result: v.result }));
    try {
      this.deps.store?.write({ v: 1, list });
    } catch (error) {
      console.error("Faro: together:", error);
    }
  }

  /** What was found for the pair at its current commits, or for the commits before (stale). */
  resultFor(pair: CleanPair): { result: TogetherResult; stale: boolean } | null {
    const exact = this.results.get(shaKey(pair.aSha, pair.bSha));
    if (exact) return { result: exact.result, stale: false };
    const before = this.latest.get(pair.id);
    const old = before ? this.results.get(before) : null;
    return old ? { result: old.result, stale: true } : null;
  }

  status(id: string): "idle" | "queued" | "running" {
    if (this.current?.id === id) return "running";
    return this.queue.some((j) => j.pair.id === id) ? "queued" : "idle";
  }

  /** What the pair that is running is doing now, for a screen that wants to say it. */
  get step(): string | null {
    return this.current?.step ?? null;
  }

  markTold(pair: CleanPair): void {
    const key = shaKey(pair.aSha, pair.bSha);
    // Re-adding moves it to the newest end: a pair told again is not the next one forgotten.
    this.told.delete(key);
    this.told.add(key);
    while (this.told.size > TOLD_CACHE) this.told.delete(this.told.values().next().value as string);
  }

  isTold(pair: CleanPair): boolean {
    return this.told.has(shaKey(pair.aSha, pair.bSha));
  }

  /** Remembers that the setting tried these commits, dropping the oldest keys past the cap. */
  private rememberSeen(key: string): void {
    this.seen.delete(key);
    this.seen.add(key);
    while (this.seen.size > SEEN_CACHE) this.seen.delete(this.seen.values().next().value as string);
  }

  /**
   * Queues pairs to be checked, one at a time. A tap asks for every pair that has no answer for its
   * current commits (or only a "not checked"); the setting asks once per pair of commits, and never
   * for a side that is mid-turn. Returns how many were queued.
   */
  request(pairs: readonly CleanPair[], mode: "asked" | "auto"): number {
    if (this.disposed) return 0;
    let queued = 0;
    for (const pair of pairs) {
      const key = shaKey(pair.aSha, pair.bSha);
      if (this.status(pair.id) !== "idle") continue;
      const known = this.results.get(key)?.result;
      if (mode === "auto") {
        if (this.seen.has(key) || (known && known.verdict !== "not-checked") || pair.a.running || pair.b.running) continue;
      } else if (known && known.verdict !== "not-checked") continue;
      this.queue.push({ pair, mode });
      queued++;
    }
    if (queued) this.kick();
    return queued;
  }

  /** Resolves when nothing is queued or running (for tests, and for a clean stop). */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    this.stop.abort();
  }

  private kick(): void {
    if (this.draining) return;
    this.draining = (async () => {
      try {
        for (let job = this.queue.shift(); job && !this.disposed; job = this.queue.shift()) {
          await this.run(job).catch((error) => console.error("Faro: together:", error));
        }
      } finally {
        this.current = null;
        this.draining = null;
      }
    })();
  }

  private keep(pair: CleanPair, result: TogetherResult): void {
    const key = shaKey(pair.aSha, pair.bSha);
    this.results.delete(key);
    this.results.set(key, { id: pair.id, result });
    this.latest.set(pair.id, key);
    while (this.results.size > RESULT_CACHE) {
      const [oldest, v] = this.results.entries().next().value as [string, { id: string }];
      this.results.delete(oldest);
      if (this.latest.get(v.id) === oldest) this.latest.delete(v.id);
    }
    this.save();
  }

  private async run(job: Job): Promise<void> {
    const { pair, mode } = job;
    const key = shaKey(pair.aSha, pair.bSha);
    this.current = { id: pair.id, step: "copy" };
    const at = () => new Date((this.deps.now ?? Date.now)()).toISOString();
    let result: TogetherResult;
    const check = await this.deps.command(pair.dir, mode).catch(() => null);
    if (!check) {
      // The setting says nothing about a repository with no check it may run: that is not news.
      if (mode === "auto") return this.rememberSeen(key);
      result = notChecked("", "no-check", "", at());
    } else {
      const top = await repoTop(pair.dir);
      const release = top ? this.deps.gate.acquire(top.top) : "This folder isn't in a git repository.";
      if (typeof release === "string") {
        // Busy now: the setting tries again at the next look; a tap is told.
        if (mode === "auto") return;
        result = notChecked(check.command, "busy", release, at());
      } else {
        try {
          result = await checkPair({
            pair,
            command: check.command,
            timeoutMs: this.deps.timeoutMs,
            step: (code) => void (this.current = { id: pair.id, step: code }),
            stopped: () => this.disposed,
            signal: this.stop.signal,
            now: this.deps.now,
          });
        } finally {
          release();
        }
      }
    }
    // A shutdown stopped it: what it says is about a run that didn't finish.
    if (this.disposed) return;
    if (mode === "auto") {
      this.rememberSeen(key);
      // Only an answer is worth keeping that nobody asked for.
      if (result.verdict === "not-checked") return;
    }
    this.keep(pair, result);
  }

  /** The clean pairs as the wire carries them, with what was found. Pairs with news come first. */
  items(cleans: readonly CleanPair[], commands: ReadonlyMap<string, string | null>): RadarView["together"] {
    const rows = cleans.map((p) => {
      const found = this.resultFor(p);
      return {
        id: p.id,
        a: wireSide(p.a),
        b: wireSide(p.b),
        aAt: p.aAt,
        bAt: p.bAt,
        command: commands.get(normPath(p.dir)) ?? null,
        state: this.status(p.id),
        result: found ? wireResult(found.result) : null,
        stale: found?.stale ?? false,
        told: this.isTold(p),
      };
    });
    const rank = (r: (typeof rows)[number]) => (r.result?.verdict === "breaks" ? 0 : r.state !== "idle" ? 1 : r.result ? 2 : 3);
    return rows
      .map((r, i) => ({ r, i }))
      .sort((p, q) => rank(p.r) - rank(q.r) || p.i - q.i)
      .slice(0, 80)
      .map((x) => x.r);
  }
}
