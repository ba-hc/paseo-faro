/**
 * The strike ledger for orchestrator-mode delegates (2.0). Until now the loops in the Orchestrator's
 * prompt (repair, try another vendor, escalate, stop) were a promise the model kept or didn't: its own
 * `attempt` count was trusted, nothing remembered which lane failed, nothing capped the fan-out. This
 * module is the memory behind `faro_delegate({ retry_of })`: pure and in memory (no clock of its own, no
 * Paseo), so every rule below is a unit test.
 *
 * A task is one retry chain, keyed by the id of its first delegate. Each try (a delegate) records its
 * lane, vendor and outcome:
 *
 * - strike: it ended on its own work and failed in a way its own report or a check Faro ran pins on
 *   it: it said BLOCKED or NEEDS_CONTEXT; it said DONE and git shows none of its files changed; it
 *   reports its own check failing; or Faro's check is red and the failing output names a file the
 *   worker changed.
 * - neutral: not the worker's fault, so no strike and no avoided vendor: a provider rate limit, quota
 *   stop or outage; a thread that errored or stopped before finishing; no status block to judge; or a
 *   red check that names none of the worker's files (a sibling's half-edit in a shared folder, or a
 *   failure that was there before). Attribution is by file name against the check's output, because
 *   whether the check was green before the worker began isn't cheaply known.
 * - clean: finished with nothing against it.
 *
 * The daemon, not the model, then derives: the try number, the vendors to avoid (those whose try was a
 * strike; for a review, the vendors that wrote), an escalation to a stronger lane at the second strike,
 * and a refusal of the fourth try. Around that sit the counters every loop needs: at most two fix and
 * two review delegates per task, six tries in all, and, for an isolated orchestrator, twelve workers and
 * thirty minutes from its first delegate. Reviews and fixes attach to a task through `retry_of`; a
 * delegate that names none starts a task of its own, so the worker and time caps are the backstop for a
 * lead that never links them.
 *
 * A strike also keeps the outside signal that pinned it (the tail of Faro's own check run, the blocker
 * the worker reported) and the files it changed. `healBrief` turns the last two into a short block the
 * daemon appends to the next write try's task: a model's self-correction needs a real signal, and the
 * lead would otherwise have to paste the failure into its retry itself.
 */

/** Strikes after which a task gets no further try: the third strike is the last, the fourth try is refused. */
export const MAX_STRIKES = 3;
/** At this many strikes the next try escalates to a stronger lane. */
export const ESCALATE_AT_STRIKES = 2;
/** Fix delegates (retries that follow a try, a review or a strike) one task may have. */
export const MAX_FIXES_PER_TASK = 2;
/** Review delegates one task may have; a review that hit a provider limit and said nothing doesn't count. */
export const MAX_REVIEWS_PER_TASK = 2;
/** Writing tries one task may have, strikes or not: the ceiling under the strike rule, for a chain of non-strikes. */
export const MAX_TRIES_PER_TASK = 6;
/** Workers one isolated orchestrator may start. */
export const MAX_WORKERS_PER_THREAD = 12;
/** How long an isolated orchestrator may keep starting work, from its first delegate. */
export const TASK_WALL_MS = 30 * 60_000;
/** Tasks and threads kept; past the bound the oldest goes (24/7: a fixed footprint). */
export const LEDGER_TASKS = 500;
export const LEDGER_THREADS = 200;
const ENTRIES_PER_TASK = 16;
/** What a strike keeps of its evidence: the last lines of a check's output (or a blocker), and the files it changed. */
const EVIDENCE_LINES = 15;
const EVIDENCE_CHARS = 700;
const EVIDENCE_FILES = 12;
/** What a retry's brief carries: the newest strikes of the task, and this many characters in all. */
export const HEAL_TRIES = 2;
export const HEAL_MAX_CHARS = 1500;
/** An excerpt shorter than this says too little to be worth a place in the brief. */
const HEAL_MIN_EXCERPT = 60;
const HEAL_FILES_CHARS = 200;

export type TryRole = "write" | "review";
export type TryOutcome = "pending" | "strike" | "clean" | "neutral";
export type Verdict = {
  outcome: Exclude<TryOutcome, "pending">;
  reason: string;
  /** A strike's outside signal: the tail of the failing check's output, the blocker it reported, or what git showed. */
  evidence?: string;
  /** With evidence: the files git shows the worker changed, at most EVIDENCE_FILES. */
  changed?: string[];
};

export type TryEntry = {
  id: string;
  role: TryRole;
  lane: string;
  vendor: string;
  outcome: TryOutcome;
  reason: string;
  /** A retry that follows a try that counted: it spends the task's fix allowance. */
  fix: boolean;
  at: number;
  /** Strikes only: what pinned it (see `Verdict`), for the next try's brief. */
  evidence?: string;
  changed?: string[];
};

type Task = { root: string; thread: string; startedAt: number; entries: TryEntry[] };

/** What the daemon measured for one thread, for the closing footer. */
export type ThreadStats = {
  bornAt: number;
  cwd: string | null;
  baseHead: string | null;
  firstAt: number | null;
  spawned: number;
  retried: number;
  repaired: number;
  escalated: number;
  refused: number;
  reproduced: number;
  dropped: number;
};

// ── What a finished try was ─────────────────────────────────────────────────────────────────────

const WRITING = new Set(["build", "debug", "ui", "quick"]);

export type TryEvidence = {
  /** How its turn ended: finished, errored, or anything else (cancelled, archived). */
  ended: "idle" | "error" | "other";
  /** A provider quota, rate limit or outage in the error: never the worker's doing. */
  providerStop?: boolean;
  kind: string | null;
  /** What the worker said it was (DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT, BLOCKED), null with no status block. */
  said: string | null;
  /** The worker's own `checkPassed`. */
  checkPassedSaid?: boolean | null;
  /** The status Faro verified (DONE, ... or UNVERIFIED). */
  verified?: string | null;
  /** Files git shows the worker changed. */
  changed: readonly string[];
  /** Faro's own run of the project check, when it ran one. */
  check?: { ok: boolean; excerpt: string } | null;
  blocker?: string | null;
};

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();

/** Folders of other people's code: a failure in one of them is not the worker's, whatever the file is called. */
const FOREIGN = /(?:^|\/)(?:node_modules|vendor|bower_components|site-packages|third_party)\//;
/** A path as the output prints it: segments of letters (any script), digits, marks, dots, dashes, @ and +, joined by slashes. `\w` alone would cut `src/diseño.ts` at the `ñ`. */
const PATH_TOKEN = /[\p{L}\p{M}\p{N}_@+~.-]+(?:\/[\p{L}\p{M}\p{N}_@+~.-]+)*/gu;

/**
 * Whether a failing check's output names a file the worker changed. The output's own paths are read as
 * whole paths, and one counts when it is the file's path, ends with it (an absolute path) or is the end
 * of it (a path relative to a package, or a bare name in a stack frame) at a `/`, never a name that merely
 * appears inside another path or word. Paths in node_modules, vendor and the like never count.
 */
export function namesOwnFile(excerpt: string, files: readonly string[]): boolean {
  const mentioned = (norm(excerpt).match(PATH_TOKEN) ?? []).map((t) => t.replace(/\.+$/, "")).filter((t) => t.length >= 3 && !FOREIGN.test(t));
  if (!mentioned.length) return false;
  return files.some((f) => {
    const path = norm(f);
    if (path.length < 3 || FOREIGN.test(path)) return false;
    // A bare word ("build", "test") is a file only with an extension: it is a path's end, not any word in the output.
    return mentioned.some((t) => t === path || t.endsWith(`/${path}`) || ((t.includes("/") || /\.\w+$/.test(t)) && path.endsWith(`/${t}`)));
  });
}

const short = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The last lines of an output, where a check's summary and the failures that remain are: at most `lines` lines
 * and `chars` characters, starting on a whole line when it has to cut.
 */
function tailOf(text: string, lines: number, chars: number): string {
  const out = text.replace(/\r\n?/g, "\n").trim().split("\n").slice(-lines).join("\n").trim();
  if (out.length <= chars) return out;
  const cut = out.slice(out.length - Math.max(0, chars - 1));
  const nl = cut.indexOf("\n");
  return `…${nl >= 0 ? cut.slice(nl) : cut}`;
}

/** What Faro's own check run says when it failed: nothing from a green run, which is no evidence of a failure. */
const failing = (check: TryEvidence["check"]) => (check && !check.ok ? tailOf(check.excerpt, EVIDENCE_LINES, EVIDENCE_CHARS) : "");

/** A strike with the evidence that pins it, when there is some: kept bounded here, so the ledger's memory stays as small as it was. */
function struck(reason: string, evidence: string | undefined, changed: readonly string[]): Verdict {
  if (!evidence) return { outcome: "strike", reason };
  return { outcome: "strike", reason, evidence, ...(changed.length ? { changed: changed.slice(0, EVIDENCE_FILES) } : {}) };
}

/** Strike, neutral or clean for a finished try, by the rule at the top of this file. */
export function classifyTry(e: TryEvidence): Verdict {
  if (e.providerStop) return { outcome: "neutral", reason: "provider limit or outage" };
  if (e.ended !== "idle") return { outcome: "neutral", reason: "its thread stopped before it finished" };
  if (e.kind === "review") return { outcome: "clean", reason: "review finished" };
  if (e.said === "BLOCKED" || e.said === "NEEDS_CONTEXT") {
    const why = e.blocker?.trim();
    return struck(short(`said ${e.said}${why ? `: ${why}` : ""}`), why ? short(why, EVIDENCE_CHARS) : undefined, e.changed);
  }
  if (!e.kind || !WRITING.has(e.kind)) return { outcome: "clean", reason: "read-only work finished" };
  if (e.said === null) return { outcome: "neutral", reason: "no status block to judge" };
  if (e.said === "DONE" && e.verified === "UNVERIFIED") return struck("said DONE, git shows none of its files changed", "It said DONE, but git shows no file changed since it started.", []);
  if (e.checkPassedSaid === false) return struck("its own check failed", failing(e.check), e.changed);
  if (e.check && !e.check.ok) {
    if (e.changed.length && namesOwnFile(e.check.excerpt, e.changed)) return struck("the check fails in a file it changed", failing(e.check), e.changed);
    return { outcome: "neutral", reason: "the check is red but names none of its files" };
  }
  return { outcome: "clean", reason: "finished, nothing against it" };
}

// ── What a retry is told ────────────────────────────────────────────────────────────────────────

const HEAL_INTRO = "Faro: an earlier try of this task failed. Start from the current tree; keep what already works.";
/** One line, and no code fence the evidence could close early. */
const flat = (text: string) => text.replace(/\s+/g, " ").replace(/`{3,}/g, "'''").trim();
const stop = (text: string) => (/[.…]$/.test(text) ? text : `${text}.`);

/** What a strike's evidence is, from how it was pinned: the label above it, or null for the one-liner that needs none. */
function evidenceLabel(reason: string): string | null {
  if (/^said (BLOCKED|NEEDS_CONTEXT)/.test(reason)) return "It reported:";
  if (/^said DONE/.test(reason)) return null;
  return "Check output (tail):";
}

/** One strike as the brief shows it, within `room` characters; the excerpt gives way before anything else. Null when it can't fit. */
function healEntry(e: TryEntry, room: number): string | null {
  const head = `- ${flat(e.lane || e.vendor || "a worker")}: ${stop(flat(e.reason))}`;
  const files = e.changed?.length ? `\n  Files it changed: ${short(e.changed.map(flat).join(", "), HEAL_FILES_CHARS)}` : "";
  const proof = (e.evidence ?? "").trim();
  const label = evidenceLabel(e.reason);
  if (!label) {
    const out = `${head}\n  ${flat(proof)}${files}`;
    return out.length <= room ? out : null;
  }
  const body = proof.replace(/`{3,}/g, "'''");
  const frame = (text: string) => `\n  ${label}\n  \`\`\`\n${text.split("\n").map((line) => `  ${line}`).join("\n")}\n  \`\`\``;
  // The indent and fences cost a little: shrink the excerpt (keeping its tail) by what the first try overshot.
  for (let allow = Math.min(body.length, room); allow >= Math.min(HEAL_MIN_EXCERPT, body.length) && allow > 0; ) {
    const out = `${head}${frame(tailOf(body, EVIDENCE_LINES, allow))}${files}`;
    if (out.length <= room) return out;
    allow -= out.length - room;
  }
  return null;
}

/**
 * What the daemon appends to a write retry's task: the evidence of the task's newest strikes (at most
 * HEAL_TRIES, newest first, `max` characters in all), so the worker starts from the real failure and the
 * lead pastes nothing. Null when no strike has evidence, and once a clean try followed a strike: that
 * strike was repaired, and what it left is history, not a brief for a later fix.
 */
export function healBrief(entries: readonly TryEntry[], max = HEAL_MAX_CHARS): string | null {
  const writes = entries.filter((e) => e.role === "write");
  const standing = writes.slice(writes.map((e) => e.outcome).lastIndexOf("clean") + 1);
  let out = HEAL_INTRO;
  let used = 0;
  for (const e of standing.filter((s) => s.outcome === "strike" && s.evidence?.trim()).slice(-HEAL_TRIES).reverse()) {
    const block = healEntry(e, max - out.length - 1);
    if (!block) break;
    out += `\n${block}`;
    used++;
  }
  return used ? out : null;
}

// ── The ledger ──────────────────────────────────────────────────────────────────────────────────

export type PlanRequest = {
  /** The agent that delegates: an orchestrator or an Orchestrator-mode lead. */
  thread: string;
  /** The routed kind of the new delegate. */
  kind: string;
  /** The earlier delegate this one retries, fixes or reviews. */
  retryOf?: string | null;
  /** An isolated orchestrator: the worker and wall-time caps apply to its thread. */
  capThread?: boolean;
};

/** A slot taken for a delegate about to start: `confirm` it with the agent's id, or `release` it. */
export type Reservation = { thread: string; task: Task; entry: TryEntry; created: boolean; retried: boolean; escalated: boolean };

export type Plan =
  | { ok: false; reason: "workers" | "wall" | "strikes" | "fixes" | "reviews" | "tries" | "running"; text: string }
  | {
      ok: true;
      /** The task's root id, or null for a first try (its own id once it starts). */
      root: string | null;
      /** The try number, from the ledger: non-neutral writing tries so far, plus one. */
      attempt: number;
      strikes: number;
      /** Strike the next try is on: two strikes escalate it. */
      escalate: boolean;
      /** Vendors the router should keep off this try, softly. */
      avoid: string[];
      fix: boolean;
      /** One line for the lead, or null for a plain first try. */
      note: string | null;
      /** The evidence of the task's strikes for the new worker's task (healBrief); null for a review, a first try or no evidence. */
      heal: string | null;
      reservation: Reservation;
    };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function bound<K, V>(map: Map<K, V>, max: number, drop: (key: K, value: V) => void): void {
  while (map.size > max) {
    const oldest = map.entries().next().value as [K, V];
    map.delete(oldest[0]);
    drop(oldest[0], oldest[1]);
  }
}

const strikeReasons = (task: Task) =>
  task.entries
    .filter((e) => e.outcome === "strike")
    .map((e) => `${e.lane || e.vendor || "a worker"}: ${e.reason}`)
    .join("; ");

/** A settled strike's evidence goes onto its entry; only strikes keep any, and the file list stays short. */
function keepEvidence(entry: TryEntry, verdict: Verdict): void {
  if (verdict.outcome !== "strike" || !verdict.evidence?.trim()) return;
  entry.evidence = tailOf(verdict.evidence, EVIDENCE_LINES, EVIDENCE_CHARS);
  if (verdict.changed?.length) entry.changed = verdict.changed.slice(0, EVIDENCE_FILES).map((path) => path.slice(0, HEAL_FILES_CHARS));
}

export class StrikeLedger {
  private readonly tasks = new Map<string, Task>();
  private readonly byTry = new Map<string, string>();
  private readonly threads = new Map<string, ThreadStats>();
  private readonly clock: () => number;
  private readonly maxTasks: number;
  private readonly maxThreads: number;

  constructor(opts: { now?: () => number; maxTasks?: number; maxThreads?: number } = {}) {
    this.clock = opts.now ?? (() => Date.now());
    this.maxTasks = Math.max(1, Math.floor(opts.maxTasks ?? LEDGER_TASKS));
    this.maxThreads = Math.max(1, Math.floor(opts.maxThreads ?? LEDGER_THREADS));
  }

  /** The thread's counters, created on first use. */
  private thread(id: string): ThreadStats {
    let t = this.threads.get(id);
    if (!t) {
      t = { bornAt: this.clock(), cwd: null, baseHead: null, firstAt: null, spawned: 0, retried: 0, repaired: 0, escalated: 0, refused: 0, reproduced: 0, dropped: 0 };
      this.threads.set(id, t);
      bound(this.threads, this.maxThreads, () => undefined);
    }
    return t;
  }

  /** Marks a thread's start: where it works and the commit it began from, for the footer's diff. */
  seed(id: string, info: { cwd?: string | null; baseHead?: string | null } = {}): void {
    const t = this.thread(id);
    if (info.cwd && !t.cwd) t.cwd = info.cwd;
    if (info.baseHead && !t.baseHead) t.baseHead = info.baseHead;
  }

  /** A copy of a thread's counters, or null for a thread that never delegated. */
  stats(id: string): ThreadStats | null {
    const t = this.threads.get(id);
    return t ? { ...t } : null;
  }

  /** The task a delegate belongs to, when it is one this ledger knows and `thread` started. */
  taskOf(id: string, thread?: string): { root: string; entries: readonly TryEntry[] } | null {
    const root = this.byTry.get(id);
    const task = root ? this.tasks.get(root) : undefined;
    if (!task || (thread !== undefined && task.thread !== thread)) return null;
    return { root: task.root, entries: task.entries.map((e) => ({ ...e })) };
  }

  entry(id: string): TryEntry | null {
    const task = this.tasks.get(this.byTry.get(id) ?? "");
    const found = task?.entries.find((e) => e.id === id);
    return found ? { ...found } : null;
  }

  /**
   * Decides a delegate before it starts: refuses it past a cap, or reserves its slot and says which
   * try it is, what to avoid and whether to escalate. Synchronous, so two calls fired together can't both
   * take the last slot.
   */
  plan(req: PlanRequest): Plan {
    const now = this.clock();
    const review = req.kind === "review";
    const known = req.retryOf ? this.byTry.get(req.retryOf) : undefined;
    const existing = known ? this.tasks.get(known) : undefined;
    const task = existing && existing.thread === req.thread ? existing : null;
    const stats = this.thread(req.thread);

    if (req.capThread) {
      if (stats.firstAt !== null && now - stats.firstAt >= TASK_WALL_MS) {
        return { ok: false, reason: "wall", text: `Faro: ${Math.round((now - stats.firstAt) / 60_000)} minutes since your first worker, the ${TASK_WALL_MS / 60_000}-minute cap. Start nothing new: end with your final summary of what is done and what is left for the user.` };
      }
      if (stats.spawned >= MAX_WORKERS_PER_THREAD) {
        return { ok: false, reason: "workers", text: `Faro: ${MAX_WORKERS_PER_THREAD} workers started for this job, the cap. Don't start another: verify and merge the slices that are done, and end your summary with what is left for the user.` };
      }
    }

    let strikes = 0;
    let tries = 0;
    let fix = false;
    let avoid: string[] = [];
    if (task) {
      const writes = task.entries.filter((e) => e.role === "write");
      const pending = writes.find((e) => e.outcome === "pending");
      if (!review && pending) {
        return { ok: false, reason: "running", text: `Faro: a try of this task is still running${pending.id ? ` (${pending.id})` : ""}. Collect it with faro_result first: two workers on one task would overwrite each other.` };
      }
      strikes = writes.filter((e) => e.outcome === "strike").length;
      tries = writes.filter((e) => e.outcome !== "neutral").length;
      if (review) {
        const reviews = task.entries.filter((e) => e.role === "review" && e.outcome !== "neutral").length;
        if (reviews >= MAX_REVIEWS_PER_TASK) {
          return { ok: false, reason: "reviews", text: `Faro: this task already had ${plural(reviews, "review")}, the cap. Apply the findings that reproduced, run the checks and report; don't ask for another review.` };
        }
        avoid = [...new Set(writes.map((e) => e.vendor).filter((v) => v && v !== "other"))];
      } else {
        if (strikes >= MAX_STRIKES) {
          return { ok: false, reason: "strikes", text: `Faro: ${MAX_STRIKES} strikes on this task (${strikeReasons(task)}), so no ${MAX_STRIKES + 1}th try. Don't delegate it again: tell the user what blocks it and what was tried, or ask what they want.` };
        }
        if (writes.length >= MAX_TRIES_PER_TASK) {
          return { ok: false, reason: "tries", text: `Faro: ${MAX_TRIES_PER_TASK} tries on this task, the cap. Report to the user instead of delegating it again.` };
        }
        fix = task.entries.some((e) => e.outcome !== "neutral");
        const fixes = writes.filter((e) => e.fix).length;
        if (fix && fixes >= MAX_FIXES_PER_TASK) {
          return { ok: false, reason: "fixes", text: `Faro: this task already had ${plural(fixes, "fix delegate")}, the cap. Stop fixing: report what still fails to the user, or ask them.` };
        }
        avoid = [...new Set(writes.filter((e) => e.outcome === "strike").map((e) => e.vendor).filter((v) => v && v !== "other"))];
      }
    }

    const escalate = !review && strikes >= ESCALATE_AT_STRIKES;
    const attempt = tries + 1;
    // Read before the slot below joins the task: a first try and a review carry no brief.
    const heal = task && !review ? healBrief(task.entries) : null;
    let note: string | null = null;
    if (task && review) {
      note = `Faro: review ${task.entries.filter((e) => e.role === "review").length + 1} of ${MAX_REVIEWS_PER_TASK} for this task${avoid.length ? `, kept off ${avoid.join(", ")} (they wrote it)` : ""}.`;
    } else if (task) {
      note = [
        `Faro: try ${attempt}${strikes ? `, after ${plural(strikes, "strike")} (${strikeReasons(task)})` : ""}.`,
        avoid.length ? `Kept off ${avoid.join(", ")}.` : "",
        escalate ? "Escalated to a stronger lane; if this one fails too, Faro stops the task." : "",
      ]
        .filter(Boolean)
        .join(" ");
    }

    const entry: TryEntry = { id: "", role: review ? "review" : "write", lane: "", vendor: "", outcome: "pending", reason: "", fix, at: now };
    const resolved: Task = task ?? { root: "", thread: req.thread, startedAt: now, entries: [] };
    resolved.entries.push(entry);
    // The reservation takes the slot now: the counters move before the caller's first await.
    const retried = !!task && !review;
    if (stats.firstAt === null) stats.firstAt = now;
    stats.spawned++;
    if (retried) stats.retried++;
    if (escalate) stats.escalated++;
    return { ok: true, root: task ? task.root : null, attempt, strikes, escalate, avoid, fix, note, heal, reservation: { thread: req.thread, task: resolved, entry, created: !task, retried, escalated: escalate } };
  }

  /**
   * The brief a retry of the task `id` belongs to should carry, in at most `max` characters: for a caller whose
   * task is long and has less room than `plan` left (healBrief says how it is built).
   */
  heal(id: string, max = HEAL_MAX_CHARS): string | null {
    const task = this.tasks.get(this.byTry.get(id) ?? "");
    return task ? healBrief(task.entries, max) : null;
  }

  /** The delegate started: records its agent, lane and vendor in the slot `plan` reserved. */
  confirm(res: Reservation, started: { id: string; lane: string; vendor: string }): void {
    res.entry.id = started.id;
    res.entry.lane = started.lane;
    res.entry.vendor = started.vendor;
    const task = res.task;
    if (res.created) {
      task.root = started.id;
      this.tasks.set(task.root, task);
      bound(this.tasks, this.maxTasks, (_key, old) => {
        for (const e of old.entries) if (this.byTry.get(e.id) === old.root) this.byTry.delete(e.id);
      });
    }
    this.byTry.set(started.id, task.root);
    // A chain never grows past its cap: the oldest settled entry after the root makes room (the root's id stays the task's key).
    while (task.entries.length > ENTRIES_PER_TASK) {
      const at = task.entries.findIndex((e, i) => i > 0 && e.outcome !== "pending" && e !== res.entry);
      if (at < 0) break;
      const [gone] = task.entries.splice(at, 1);
      if (gone && this.byTry.get(gone.id) === task.root) this.byTry.delete(gone.id);
    }
  }

  /** The delegate never started (no lane, or the call failed): the slot and the counters go back. */
  release(res: Reservation): void {
    const at = res.task.entries.indexOf(res.entry);
    if (at >= 0) res.task.entries.splice(at, 1);
    const stats = this.threads.get(res.thread);
    if (!stats) return;
    stats.spawned = Math.max(0, stats.spawned - 1);
    if (res.retried) stats.retried = Math.max(0, stats.retried - 1);
    if (res.escalated) stats.escalated = Math.max(0, stats.escalated - 1);
  }

  /** A refusal the footer should count. */
  refused(thread: string): void {
    this.thread(thread).refused++;
  }

  /** Review findings the daemon re-ran: how many reproduced and how many were dropped. */
  noteFindings(thread: string, reproduced: number, dropped: number): void {
    const t = this.thread(thread);
    t.reproduced += Math.max(0, reproduced);
    t.dropped += Math.max(0, dropped);
  }

  /**
   * A pending try ended. The first verdict stands: asking again (a peek, then the final read) changes
   * nothing. False when the id isn't tracked or was already settled.
   */
  settle(id: string, verdict: Verdict): boolean {
    const task = this.tasks.get(this.byTry.get(id) ?? "");
    const entry = task?.entries.find((e) => e.id === id);
    if (!task || !entry || entry.outcome !== "pending") return false;
    entry.outcome = verdict.outcome;
    entry.reason = verdict.reason;
    keepEvidence(entry, verdict);
    const here = task.entries.indexOf(entry);
    if (verdict.outcome === "clean" && entry.role === "write" && task.entries.some((e, i) => i < here && e.role === "write" && e.outcome === "strike")) {
      const stats = this.threads.get(task.thread);
      if (stats) stats.repaired++;
    }
    return true;
  }

  /**
   * An earlier delegate this ledger never saw (before a restart, or started another way) joins as a task
   * of its own with the outcome the caller worked out, so the retry after it has something to count.
   * Not a new worker: no counter moves.
   */
  adopt(thread: string, id: string, info: { role: TryRole; lane: string; vendor: string; verdict: Verdict }): string {
    const known = this.byTry.get(id);
    if (known) return known;
    const now = this.clock();
    const entry: TryEntry = { id, role: info.role, lane: info.lane, vendor: info.vendor, outcome: info.verdict.outcome, reason: info.verdict.reason, fix: false, at: now };
    keepEvidence(entry, info.verdict);
    this.thread(thread);
    this.tasks.set(id, { root: id, thread, startedAt: now, entries: [entry] });
    this.byTry.set(id, id);
    bound(this.tasks, this.maxTasks, (_key, old) => {
      for (const e of old.entries) if (this.byTry.get(e.id) === old.root) this.byTry.delete(e.id);
    });
    return id;
  }

  /** A thread is done (its agent was archived): its counters and its tasks go. A try's own id is kept. */
  forget(id: string): void {
    if (!this.threads.delete(id)) return;
    for (const [root, task] of this.tasks) {
      if (task.thread !== id) continue;
      this.tasks.delete(root);
      for (const e of task.entries) if (this.byTry.get(e.id) === root) this.byTry.delete(e.id);
    }
  }

  sizes(): { tasks: number; tries: number; threads: number } {
    return { tasks: this.tasks.size, tries: this.byTry.size, threads: this.threads.size };
  }
}
