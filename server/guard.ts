import { isAbsolute } from "node:path";
import { normPath } from "../shared/path";
import { recordUntracked } from "./created";
import { git } from "./git";

/**
 * What Faro watches across turns, without calling any model:
 * - a checkpoint of the working tree before each turn, so a bad turn can be rewound;
 * - an agent going in circles (same files, same failing check, three turns running);
 * - a delegated thread that comes back BLOCKED, with concerns, or fails twice;
 * - two agents in one folder editing the same files.
 * Each one ends in a quiet card with a button. Nothing here blocks a turn.
 */

// ── What one turn did, read from its timeline ──────────────────────────────────────────────────

type Detail = { type?: string; filePath?: string; command?: string; exitCode?: number | null; output?: string };
type Entry = { item: { type: string; text?: string; status?: string; detail?: Detail }; turnId?: string | null };

export type TurnFacts = {
  text: string | null;
  /** Files the agent edited or wrote this turn, relative to `cwd` when inside it. */
  edited: string[];
  /** The last check-like command that failed, normalised, or null when the last one passed or none ran. */
  failing: string | null;
  /** The last check-like command that passed, normalised, or null when the last one failed or none ran. */
  passed: string | null;
};

/** Test, build and lint runners: the commands whose failure means "the check is red". */
const CHECK_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|verify|lint|build|typecheck|ci)\b|\b(?:vitest|jest|mocha|pytest|tsc|eslint|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|vet|build)|mvn|gradlew?|dotnet\s+(?:test|build)|flutter\s+test|dart\s+test|composer\s+test|phpunit|rspec|make\s+(?:test|check))\b/i;

function relative(path: string, cwd: string): string {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = norm(path);
  const base = norm(cwd);
  const win = /^[a-z]:\//i.test(base);
  const same = win ? p.toLowerCase().startsWith(`${base.toLowerCase()}/`) : p.startsWith(`${base}/`);
  return same ? p.slice(base.length + 1) : p;
}

/** "npm test -- --run  2>&1 | tail" → "npm test -- --run": the same check however it was piped. */
export function checkKey(command: string): string {
  return command
    .split(/\s*(?:\|\||&&|;|\|)\s*/)
    .map((part) => part.replace(/\s+\d?>\S*/g, "").replace(/\s+/g, " ").trim())
    .filter((part) => CHECK_CMD.test(part))
    .join(" && ");
}

export function turnFacts(entries: readonly Entry[], cwd: string): TurnFacts {
  const edited = new Set<string>();
  let failing: string | null = null;
  let passed: string | null = null;
  let text: string | null = null;
  for (const { item } of entries) {
    if (item.type === "assistant_message" && item.text?.trim()) text = item.text.trim();
    if (item.type !== "tool_call" || !item.detail) continue;
    const d = item.detail;
    if ((d.type === "edit" || d.type === "write") && d.filePath && item.status !== "failed") edited.add(relative(d.filePath, cwd));
    if (d.type === "shell" && d.command) {
      const key = checkKey(d.command);
      if (!key) continue;
      const failed = item.status === "failed" || (typeof d.exitCode === "number" && d.exitCode !== 0);
      failing = failed ? key : null;
      passed = failed ? null : key;
    }
  }
  return { text, edited: [...edited].sort(), failing, passed };
}

// ── Going in circles ───────────────────────────────────────────────────────────────────────────

/** "Still failing", "sigue fallando": the answer admits the check is still red. */
const STILL = /\b(?:still (?:fail\w*|red|broken|erroring)|same (?:error|failure)|sigue(?:n)? fallando|todav[ií]a falla\w*|mismo error|a[uú]n falla\w*)\b/i;

export function stillFailing(text: string | null): boolean {
  return !!text && STILL.test(text);
}

type Round = { files: string; failing: string };

/**
 * Three turns in a row on the same files with the same red check: more of the same won't fix it.
 * Flags once per streak; a turn that touches other files, or passes, starts over.
 */
export class Thrash {
  private rounds = new Map<string, Round[]>();
  private flagged = new Map<string, string>();
  private readonly streak: number;

  constructor(streak = 3) {
    this.streak = streak;
  }

  /** Records a finished turn; true when this one completes a streak not flagged before. */
  push(agentId: string, facts: Pick<TurnFacts, "edited" | "failing" | "text">): boolean {
    const failing = facts.failing ?? (stillFailing(facts.text) ? "(said still failing)" : null);
    if (!failing || facts.edited.length === 0) {
      this.rounds.delete(agentId);
      this.flagged.delete(agentId);
      return false;
    }
    const round = { files: facts.edited.join("\n"), failing };
    const list = [...(this.rounds.get(agentId) ?? []), round].slice(-this.streak);
    this.rounds.set(agentId, list);
    if (list.length < this.streak) return false;
    const same = list.every((r) => r.files === round.files && r.failing === round.failing);
    // A different round breaks the streak: the next three identical ones are a new one and can flag.
    if (!same) {
      this.flagged.delete(agentId);
      return false;
    }
    const key = `${round.files}|${round.failing}`;
    if (this.flagged.get(agentId) === key) return false;
    this.flagged.set(agentId, key);
    return true;
  }

  forget(agentId: string): void {
    this.rounds.delete(agentId);
    this.flagged.delete(agentId);
  }
}

// ── Workhorse in trouble ───────────────────────────────────────────────────────────────────────

export type WorkerStatus = "DONE" | "DONE_WITH_CONCERNS" | "NEEDS_CONTEXT" | "BLOCKED";

/** The "Status: …" line Faro's subagent note asks for. */
export function statusOf(text: string | null): WorkerStatus | null {
  if (!text) return null;
  const m = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:Status|Estado)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__|`)?\s*(DONE_WITH_CONCERNS|NEEDS_CONTEXT|BLOCKED|DONE)\b/im.exec(text);
  return (m?.[1] as WorkerStatus | undefined) ?? null;
}

/** Failed turns per thread, so the second failure (not the first) raises the escalation card. */
export class Strikes {
  private counts = new Map<string, number>();
  fail(agentId: string): number {
    const n = (this.counts.get(agentId) ?? 0) + 1;
    this.counts.set(agentId, n);
    return n;
  }
  clear(agentId: string): void {
    this.counts.delete(agentId);
  }
}

/** Why a thread should go to a stronger model, or null when it shouldn't. */
export function escalationReason(status: WorkerStatus | null, failures: number): string | null {
  // A worker that says DONE finished its job: earlier failures on the way are not a reason.
  if (status === "DONE") return null;
  if (status === "BLOCKED") return "came back BLOCKED";
  if (status === "DONE_WITH_CONCERNS") return "finished with concerns";
  if (failures >= 2) return `failed ${failures} times`;
  return null;
}

// ── Two agents, one folder ─────────────────────────────────────────────────────────────────────

export type Touch = { agentId: string; title: string; cwd: string; files: readonly string[]; at: number };

/** How long an edit counts as a collision with another agent in the same folder. */
export const TOUCH_WINDOW_MS = 30 * 60_000;

/**
 * The other agents in the same folder that edited any of `mine.files` in the last `windowMs`.
 * Worktrees have their own folder, so they never collide here.
 */
export function overlaps(mine: Touch, others: Iterable<Touch>, windowMs = TOUCH_WINDOW_MS): Array<{ agentId: string; title: string; files: string[] }> {
  const files = new Set(mine.files.map(normPath));
  const cwd = normPath(mine.cwd);
  const out: Array<{ agentId: string; title: string; files: string[] }> = [];
  for (const o of others) {
    if (o.agentId === mine.agentId || normPath(o.cwd) !== cwd || Math.abs(mine.at - o.at) > windowMs) continue;
    const shared = o.files.filter((f) => files.has(normPath(f)));
    if (shared.length) out.push({ agentId: o.agentId, title: o.title, files: shared });
  }
  return out;
}

// ── Checkpoints ────────────────────────────────────────────────────────────────────────────────

/**
 * The tree before a turn: HEAD plus, when the tree was dirty, a dangling stash commit holding it,
 * and the branch that was checked out (null on a detached HEAD). `branch` is undefined only on a
 * checkpoint an older Faro wrote, which can't say which branch it was taken on. `untracked` is the
 * blob that lists the untracked, non-ignored files there were (see created.ts): without it a restore
 * can't tell which files the turn created.
 */
export type Checkpoint = { at: string; head: string; stash: string | null; cwd: string; branch?: string | null; untracked?: string };

/** A branch name as `git symbolic-ref --short` prints it; anything else isn't trusted from metadata. */
const BRANCH = /^(?!-)(?!.*\.\.)[\w./@+-]{1,200}$/;

export function readCheckpoint(value: unknown): Checkpoint | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<Checkpoint>;
  if (typeof v.at !== "string" || typeof v.head !== "string" || typeof v.cwd !== "string") return null;
  if (!/^[0-9a-f]{7,40}$/i.test(v.head) || (v.stash != null && !/^[0-9a-f]{7,40}$/i.test(v.stash))) return null;
  if (v.branch != null && (typeof v.branch !== "string" || !BRANCH.test(v.branch))) return null;
  return {
    at: v.at,
    head: v.head,
    stash: v.stash ?? null,
    cwd: v.cwd,
    ...(v.branch !== undefined ? { branch: v.branch } : {}),
    ...(typeof v.untracked === "string" && /^[0-9a-f]{7,40}$/i.test(v.untracked) ? { untracked: v.untracked } : {}),
  };
}

/** The checked-out branch, or null on a detached HEAD. */
export async function currentBranch(cwd: string): Promise<string | null> {
  const name = (await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim();
  return name || null;
}

/**
 * `git stash create` writes a commit for the dirty tree without touching it, the index or the
 * stash list: invisible until a rewind needs it. Untracked files are not in it; their names are
 * listed alongside (unless `untracked` is false, as for an undo point), to tell later which files a
 * turn created.
 */
export async function takeCheckpoint(cwd: string, at = new Date().toISOString(), opts: { untracked?: boolean } = {}): Promise<Checkpoint | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    const head = (await git(cwd, ["rev-parse", "HEAD"])).trim();
    if (!head) return null;
    const branch = await currentBranch(cwd);
    // Together: the list is bounded to 1.5 s, and a turn start never waits for the two one after the other.
    const [made, untracked] = await Promise.all([git(cwd, ["stash", "create", "Faro checkpoint"]), opts.untracked === false ? null : recordUntracked(cwd)]);
    return { at, head, stash: made.trim() || null, cwd, branch, ...(untracked ? { untracked } : {}) };
  } catch {
    return null;
  }
}

/**
 * Puts tracked files back as they were before the turn. What is there now is first saved as a
 * real stash entry ("Faro: before rewind"), so a rewind is itself undoable with `git stash pop`;
 * commits the turn made stay reachable from the reflog. Files the turn created stay put here;
 * `Rewinds.restore` moves them out when asked (see created.ts).
 */
export async function rewindTo(cp: Checkpoint): Promise<string> {
  // `reset --hard` moves whatever branch is checked out: rewinding on another branch would point
  // that branch at the checkpoint's commit and drop its own commits from it.
  if (cp.branch === undefined) throw new Error("This checkpoint was made by an older Faro and doesn't say which branch it was on. Rewind is off for it; the next turn makes a new one.");
  const branch = await currentBranch(cp.cwd);
  if (branch !== cp.branch) {
    const was = cp.branch ? `branch ${cp.branch}` : "a detached HEAD";
    const is = branch ? `${branch} is checked out now` : "HEAD is detached now";
    throw new Error(`That turn began on ${was}, and ${is}. Switch back first: rewinding here would move ${branch ?? "HEAD"} instead.`);
  }
  const now = (await git(cp.cwd, ["stash", "create", "Faro: before rewind"])).trim();
  const head = (await git(cp.cwd, ["rev-parse", "HEAD"])).trim();
  if (!now && head === cp.head && !cp.stash) return "Nothing changed since that turn began.";
  if (now) await git(cp.cwd, ["stash", "store", "-m", `Faro: before rewind (HEAD ${head.slice(0, 12)})`, now]);
  await git(cp.cwd, ["reset", "--hard", "--quiet", cp.head]);
  if (cp.stash) {
    try {
      await git(cp.cwd, ["stash", "apply", "--quiet", cp.stash]);
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).split("\n")[0]?.trim().slice(0, 200) ?? "";
      throw new PartialRewind(
        [
          `Reset to ${cp.head.slice(0, 8)}, but the changes you had before that turn didn't apply back cleanly${why ? ` (${why})` : ""}.`,
          `They are in commit ${cp.stash.slice(0, 12)}: git stash apply ${cp.stash.slice(0, 12)} brings them back.`,
          now ? 'What was there before the rewind is in git stash list, as "Faro: before rewind".' : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    }
  }
  const moved = head !== cp.head ? ` HEAD moved back from ${head.slice(0, 8)}.` : "";
  return `Rewound to before the turn.${moved}${now ? " What was there is saved as a stash: git stash pop brings it back." : ""}`;
}

/** The reset happened but the pre-turn changes didn't reapply: the checkpoint is spent, the work is in git. */
export class PartialRewind extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartialRewind";
  }
}

// ── Many turns back, with an undo ──────────────────────────────────────────────────────────────

/** A name that is safe inside a ref: letters, digits, dash and underscore. */
const refPart = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "x";

/**
 * Keeps a checkpoint's commits reachable. `stash create` commits are dangling, and git's gc
 * removes dangling objects after a couple of weeks, which would turn an old turn's Restore into an
 * error. A ref under refs/faro/ is invisible to branches, tags and `git log`.
 */
export async function pinCheckpoint(cp: Checkpoint, name: string): Promise<void> {
  const base = `refs/faro/ckpt/${refPart(name)}`;
  await git(cp.cwd, ["update-ref", `${base}/head`, cp.head]);
  if (cp.stash) await git(cp.cwd, ["update-ref", `${base}/stash`, cp.stash]);
  // The list of untracked files is a blob: a ref to it keeps it, like the commits.
  if (cp.untracked) await git(cp.cwd, ["update-ref", `${base}/untracked`, cp.untracked]).catch((error) => console.error("Faro: pin untracked list:", error));
}

/** Lets go of what `pinCheckpoint` kept. */
export async function unpinCheckpoint(cwd: string, name: string): Promise<void> {
  const base = `refs/faro/ckpt/${refPart(name)}`;
  for (const part of ["head", "stash", "untracked"]) await git(cwd, ["update-ref", "-d", `${base}/${part}`]).catch(() => undefined);
}

/** Commits made since `head`, which a restore to it moves the branch back over. Zero when git can't say. */
export async function commitsSince(cwd: string, head: string): Promise<number> {
  const n = Number((await git(cwd, ["rev-list", "--count", `${head}..HEAD`]).catch(() => "0")).trim());
  return Number.isFinite(n) ? n : 0;
}

/**
 * How many tracked files differ now from the tree a checkpoint holds: what a turn changed, read
 * from git instead of the turn's whole timeline (a tool-heavy turn is megabytes). Zero when git can't say.
 */
export async function changedSince(cp: Checkpoint): Promise<number> {
  try {
    const out = await git(cp.cwd, ["diff", "--name-only", cp.stash ?? cp.head, "--"]);
    return out.split(/\r?\n/).filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** Whether a checkpoint's commits are still in the repository. */
export async function checkpointAlive(cp: Checkpoint): Promise<boolean> {
  try {
    await git(cp.cwd, ["cat-file", "-e", `${cp.head}^{commit}`]);
    if (cp.stash) await git(cp.cwd, ["cat-file", "-e", `${cp.stash}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rewinds to a checkpoint and says how to undo it: the tree as it was just before, as a checkpoint
 * of its own. Undoing is rewinding to that one, so it carries the same guards (the branch must be
 * the same, and what is there then is saved as a stash first).
 */
export async function rewindWithUndo(cp: Checkpoint): Promise<{ message: string; undo: Checkpoint | null }> {
  const undo = await takeCheckpoint(cp.cwd, undefined, { untracked: false });
  const message = await rewindTo(cp);
  return { message, undo };
}

// ── Calm pushes ────────────────────────────────────────────────────────────────────────────────

export type Note = { title: string; body: string; key: string; open?: { type: "agent"; agentId: string } };

/**
 * Finishes wait a few seconds so a burst arrives as one push, and none arrive while you are
 * looking at Paseo: a client reports focus, and the report expires on its own if it goes quiet.
 */
export class Calm {
  private queue: Note[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private focus = new Map<string, number>();
  private readonly send: (note: Note) => Promise<void>;
  private readonly delayMs: number;
  private readonly now: () => number;
  private readonly focusTtlMs: number;
  private readonly maxWaitMs: number;
  /** When the oldest queued finish arrived: a steady stream still goes out within maxWaitMs. */
  private firstAt: number | null = null;

  constructor(send: (note: Note) => Promise<void>, delayMs = 12_000, now: () => number = Date.now, focusTtlMs = 90_000, maxWaitMs = 60_000) {
    this.send = send;
    this.delayMs = delayMs;
    this.now = now;
    this.focusTtlMs = focusTtlMs;
    this.maxWaitMs = maxWaitMs;
  }

  /** A client says whether its window has focus; it repeats while it does. */
  presence(client: string, focused: boolean, busy = false): void {
    if (focused) this.focus.set(client, this.now());
    else this.focus.delete(client);
    if (focused && busy) this.busyAt.set(client, this.now());
    else this.busyAt.delete(client);
  }

  private busyAt = new Map<string, number>();

  /**
   * A focused client is typing or working through the inbox. It says so when that starts and again
   * with each 30 s presence beat, so the mark outlives one beat and lapses only if the beats stop.
   */
  busy(): boolean {
    const t = this.now();
    for (const [client, at] of this.busyAt) {
      if (t - at <= 45_000 && this.focus.has(client)) return true;
      this.busyAt.delete(client);
    }
    return false;
  }

  focused(): boolean {
    const t = this.now();
    for (const [client, at] of this.focus) {
      if (t - at <= this.focusTtlMs) return true;
      this.focus.delete(client);
    }
    return false;
  }

  /**
   * Queues a finish; the timer restarts with each one, so a burst waits for the last, but never
   * past maxWaitMs from the first: finishes every few seconds would otherwise hold the push forever.
   */
  add(note: Note): void {
    this.queue = [...this.queue.filter((n) => n.open?.agentId !== note.open?.agentId || !note.open), note];
    const now = this.now();
    this.firstAt ??= now;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.delayMs, this.firstAt + this.maxWaitMs - now));
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /** What would go out now: nothing while focused, one note as is, several as one. */
  drain(): Note | null {
    const notes = this.queue;
    this.queue = [];
    this.firstAt = null;
    if (!notes.length || this.focused()) return null;
    if (notes.length === 1) return notes[0]!;
    return {
      title: `${notes.length} agents finished`,
      body: notes.map((n) => `${n.title}: ${n.body.split("\n")[0]}`).join("\n"),
      key: `done-batch:${notes.map((n) => n.key).join("|")}`.slice(0, 128),
    };
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const note = this.drain();
    if (!note) return;
    // A send that throws synchronously must not turn the timer's `void flush()` into an unhandled rejection.
    try {
      await this.send(note);
    } catch (error) {
      console.error("Faro: push:", error);
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.firstAt = null;
  }
}
