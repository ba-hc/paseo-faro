/**
 * Faro 1.12 E: what a turn costs and leaves behind. Usage per answer and per mission (with its
 * budget), the ring of per-turn checkpoints behind "Restore files" and "Branch from here", the
 * handoff sheet, the log line on a model change, and a vendor that is down. Plain data and pure
 * functions shared by the daemon and the client; nothing here calls a model, a shell or git.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BUDGET_META, budgetShare, readSpent, type Budget } from "./contract";

// ── Usage: what one turn used ─────────────────────────────────────────────────────────────────

/** A quiet line under an answer: tokens, price and speed. */
export const USAGE_KIND = "faro-usage";
export const usageCard = z.object({
  at: z.string(),
  tokens: z.number().min(0),
  /** What the provider reported for this turn; null when it reports no price. */
  usd: z.number().min(0).nullable(),
  secs: z.number().min(0).nullable(),
  /** "plan": inside a subscription, so the price is what the API would charge. "api": billed per token. */
  billed: z.enum(["plan", "api", "unknown"]),
});

/**
 * Agent metadata: the last total cost seen, so a turn's price is the change since, and what the
 * agent has used since Faro began counting (for the totals on Mission cards).
 */
export const USAGE_META = "faro.usage";

export type UsageTotals = { tokens: number; usd: number | null };

/** What an agent has used in all, or null before its first counted turn. Faro 1.11 wrote nothing here. */
export function readUsageTotals(metadata: Readonly<Record<string, unknown>> | null | undefined): UsageTotals | null {
  const raw = metadata?.[USAGE_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tokens = num(r.tokens);
  return tokens === null ? null : { tokens, usd: num(r.usd) };
}

export type UsageRead = { input: number; output: number; cached: number; cost: number | null };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** An agent's `lastUsage`, or null when it holds no tokens (a streaming update carries only the context window). */
export function readUsage(raw: unknown): UsageRead | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const input = num(r.inputTokens);
  const output = num(r.outputTokens);
  if (input === null || output === null) return null;
  return { input, output, cached: num(r.cachedInputTokens) ?? 0, cost: num(r.totalCostUsd) };
}

export type UsageSeen = { key: string; cost: number | null };
export type TurnSpend = { tokens: number; usd: number | null; input: number; output: number; cached: number };

const keyOf = (u: UsageRead) => `${u.input}|${u.output}|${u.cached}|${u.cost ?? ""}`;

/**
 * What the turn that just ended used. `lastUsage` is the last report, not a log: the same report
 * read twice (a turn that sent none, a second read) counts once. Tokens are this turn's; Claude
 * Code's cost is a running total for the session, so a turn's price is the change since the last
 * one seen. A total that went down is a session that started over: it counts whole.
 *
 * `disjointCache`: the provider reports cached reads apart from input (Claude Code). They are the
 * bulk of what a long turn moves, so they count as tokens; elsewhere they are part of the input.
 * `fresh`: the agent started in this daemon run, so its first total is all this turn's.
 */
export function turnSpend(seen: UsageSeen | null, u: UsageRead, opts: { disjointCache: boolean; fresh?: boolean }): { spend: TurnSpend | null; seen: UsageSeen } {
  const key = keyOf(u);
  if (seen && seen.key === key) return { spend: null, seen };
  const tokens = u.input + u.output + (opts.disjointCache ? u.cached : 0);
  let usd: number | null = null;
  if (u.cost !== null) {
    const prev = seen?.cost ?? (opts.fresh ? 0 : null);
    usd = prev === null ? null : u.cost >= prev ? u.cost - prev : u.cost;
  }
  const next: UsageSeen = { key, cost: u.cost ?? seen?.cost ?? null };
  if (tokens <= 0) return { spend: null, seen: next };
  return { spend: { tokens, usd, input: u.input, output: u.output, cached: u.cached }, seen: next };
}

/** "12.4k", "1.2M", "830". */
export function tokenText(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** "$0.08", "$1.24", "$0.004". */
export function usdText(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

/** Tokens a second over the turn, or null when the turn was too short to say. */
export function tokenRate(tokens: number, secs: number | null): number | null {
  if (secs === null || secs < 2 || tokens <= 0) return null;
  return Math.round(tokens / secs);
}

// ── The mission's budget: spend, 80 % and 100 % ───────────────────────────────────────────────

/** What a mission has spent, on the lead's `faro.budget` (the contract's milestone tracker reads `tokens` and `usd`). */
export type BudgetState = { tokens: number; usd?: number; turns: number; warnedAt?: string; stoppedAt?: string; blindAt?: string };

/** Never trusts a field: Faro 1.11 wrote nothing here, and the contract card only reads two numbers. */
export function readBudgetState(metadata: Readonly<Record<string, unknown>> | null | undefined): BudgetState {
  const raw = metadata?.[BUDGET_META];
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const spent = readSpent(metadata);
  const at = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 40) : undefined);
  const turns = typeof r.turns === "number" && Number.isInteger(r.turns) && r.turns >= 0 ? r.turns : 0;
  return {
    tokens: spent?.tokens ?? 0,
    ...(spent?.usd !== undefined ? { usd: spent.usd } : {}),
    turns,
    ...(at(r.warnedAt) ? { warnedAt: at(r.warnedAt)! } : {}),
    ...(at(r.stoppedAt) ? { stoppedAt: at(r.stoppedAt)! } : {}),
    ...(at(r.blindAt) ? { blindAt: at(r.blindAt)! } : {}),
  };
}

/** The state with a turn's spend added. A price only counts once a provider has reported one. */
export function addSpend(state: BudgetState, spend: TurnSpend): BudgetState {
  return {
    ...state,
    tokens: state.tokens + spend.tokens,
    ...(spend.usd !== null ? { usd: (state.usd ?? 0) + spend.usd } : {}),
    turns: state.turns + 1,
  };
}

export const BUDGET_WARN = 0.8;
export const BUDGET_STOP = 1;

export type BudgetStep =
  | { kind: "none" }
  /** It crossed 80 %: ask. */
  | { kind: "warn"; share: number }
  /** It crossed 100 %: stop. */
  | { kind: "stop"; share: number }
  /** A dollar budget with a model that reports no price: it can't be checked, and the user is told once. */
  | { kind: "blind" };

/**
 * What a turn changes about the budget. Each step fires once: 80 % asks, 100 % stops, and a turn
 * that jumps past both only stops. A budget in dollars on a model that reports none says so once.
 */
export function budgetStep(budget: Budget | null, before: BudgetState, after: BudgetState, spend: TurnSpend): BudgetStep {
  if (!budget) return { kind: "none" };
  if (budget.kind === "usd" && after.usd === undefined && spend.usd === null) return before.blindAt ? { kind: "none" } : { kind: "blind" };
  const share = budgetShare(budget, { tokens: after.tokens, ...(after.usd !== undefined ? { usd: after.usd } : {}) });
  if (share === null) return { kind: "none" };
  if (share >= BUDGET_STOP && !before.stoppedAt) return { kind: "stop", share };
  if (share >= BUDGET_WARN && !before.warnedAt && !before.stoppedAt) return { kind: "warn", share };
  return { kind: "none" };
}

/** A mission that hit its budget: Faro's own sends (the queue, Auto-Run, linked starts) hold. */
export const budgetStopped = (metadata: Readonly<Record<string, unknown>> | null | undefined): boolean => !!readBudgetState(metadata).stoppedAt;

/** The budget after "Add 50 %": half again, in steps that read well (0.5M tokens, $1). */
export function raisedBudget(b: Budget): Budget {
  const more = b.amount / 2;
  const step = b.kind === "usd" ? 1 : 0.5;
  const amount = Math.max(step, Math.round(more / step) * step);
  const next = Math.round((b.amount + amount) * 100) / 100;
  return { kind: b.kind, amount: Math.min(b.kind === "usd" ? 10_000 : 1_000, next) };
}

export const BUDGET_STEER = "Budget reached: stop at the next safe point, and write a short summary of what is done and what is left. Don't start anything new.";

/** A card in the lead's chat when the budget asks (80 %), stops (100 %) or can't be checked. Live: the state is read from the agent. */
export const BUDGET_KIND = "faro-budget";
export const budgetCard = z.object({ at: z.string(), step: z.enum(["warn", "stop", "blind"]) });

/** The three answers on a budget card. `keep` carries on past 80 %, `more` adds half again, `stop` ends it now. */
export const budgetAct = defineRpc({
  name: "faro.budget-act",
  input: z.object({ agentId: z.string(), action: z.enum(["keep", "more", "stop"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

// ── Turn checkpoints: Restore files and Branch from here ──────────────────────────────────────

/** Agent metadata: the last turns' checkpoints, newest last. */
export const RING_META = "faro.rewind";
export const RING_SIZE = 10;

export type RingEntry = {
  /** The turn's id, or its start time when Paseo gave none. */
  id: string;
  /** Which turn Faro has kept for this chat: 1 for the first it recorded. */
  n: number;
  at: string;
  /** What you asked, shortened. The full text is read from the chat when it comes back to the composer. */
  p: string;
  head: string;
  stash: string | null;
  branch: string | null;
  cwd: string;
  /** Files the turn edited. */
  files: number;
  /** The blob that lists the untracked files there were before the turn (see server/created.ts); absent when Faro couldn't list them. */
  u?: string;
  /** Set once files were restored to before this turn: it is no longer on disk. */
  r?: string;
};

const SHA = /^[0-9a-f]{7,40}$/i;
const BRANCH = /^(?!-)(?!.*\.\.)[\w./@+-]{1,200}$/;

export function readRing(metadata: Readonly<Record<string, unknown>> | null | undefined): RingEntry[] {
  const raw = metadata?.[RING_META];
  if (!Array.isArray(raw)) return [];
  const out: RingEntry[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.at !== "string" || typeof r.head !== "string" || typeof r.cwd !== "string") continue;
    if (!SHA.test(r.head) || (r.stash != null && (typeof r.stash !== "string" || !SHA.test(r.stash)))) continue;
    // A checkpoint an older Faro wrote can't say which branch it was on; a rewind needs to know.
    if (typeof r.branch !== "string" && r.branch !== null) continue;
    if (typeof r.branch === "string" && !BRANCH.test(r.branch)) continue;
    out.push({
      id: r.id.slice(0, 80),
      n: typeof r.n === "number" && r.n >= 1 ? Math.floor(r.n) : out.length + 1,
      at: r.at,
      p: typeof r.p === "string" ? r.p.slice(0, 160) : "",
      head: r.head,
      stash: (r.stash as string | null | undefined) ?? null,
      branch: r.branch as string | null,
      cwd: r.cwd,
      files: typeof r.files === "number" && r.files >= 0 ? Math.floor(r.files) : 0,
      ...(typeof r.u === "string" && SHA.test(r.u) ? { u: r.u } : {}),
      ...(typeof r.r === "string" ? { r: r.r } : {}),
    });
  }
  return out.slice(-RING_SIZE);
}

/** The number the next turn gets. */
export const nextTurnNumber = (ring: readonly RingEntry[]): number => (ring.at(-1)?.n ?? 0) + 1;

/** Adds a turn to the ring: the same turn twice replaces itself, and the oldest fall off. Returns the ring and what fell off. */
export function pushRing(ring: readonly RingEntry[], entry: RingEntry): { ring: RingEntry[]; dropped: RingEntry[] } {
  const without = ring.filter((e) => e.id !== entry.id);
  const all = [...without, entry];
  return { ring: all.slice(-RING_SIZE), dropped: all.slice(0, Math.max(0, all.length - RING_SIZE)) };
}

/**
 * Whether a checkpoint belongs to a turn that ran from `startedAt` to `endedAt`. Every turn
 * overwrites the agent's one checkpoint when it starts, so one read after a newer turn began
 * would file that turn's checkpoint under this one.
 */
export function checkpointBelongs(cpAt: string, startedAt: number | null, endedAt: number): boolean {
  const t = Date.parse(cpAt);
  if (!Number.isFinite(t) || t > endedAt + 2000) return false;
  return startedAt === null ? endedAt - t < 6 * 3_600_000 : t >= startedAt - 15_000;
}

/** Marks the restored turn and every later one: their changes are no longer on disk. */
export function markRestored(ring: readonly RingEntry[], id: string, at: string): RingEntry[] {
  const i = ring.findIndex((e) => e.id === id);
  return ring.map((e, j) => (i >= 0 && j >= i ? { ...e, r: at } : e));
}

export function clearRestored(ring: readonly RingEntry[], at: string): RingEntry[] {
  return ring.map((e) => {
    if (e.r !== at) return e;
    const { r: _r, ...rest } = e;
    return rest;
  });
}

/** A small marker where the files were put back. */
export const RESTORED_KIND = "faro-restored";
export const restoredCard = z.object({ at: z.string(), turn: z.number().int().min(1).nullable(), files: z.number().int().min(0), undone: z.boolean().optional() });

export const turnsList = defineRpc({
  name: "faro.turns-list",
  input: z.object({ agentId: z.string() }),
  output: z.object({
    turns: z.array(
      z.object({
        id: z.string(),
        n: z.number().int().min(1),
        at: z.string(),
        prompt: z.string(),
        files: z.number().int().min(0),
        /** Commits made since that turn began, which a restore moves the branch back over. */
        commits: z.number().int().min(0),
        restored: z.boolean(),
        /** The checkpoint is on a branch other than the one checked out now. */
        elsewhere: z.boolean(),
        /**
         * The files this turn (and any later one) created that a restore with `removeCreated` would
         * move out: `count` of them, and the first `paths` (at most 20, relative to the thread's folder).
         * Null when Faro can't tell: a checkpoint from before 2.0, a repo with more than 20,000
         * untracked files, or git didn't answer. Then `removeCreated` does nothing for that turn.
         */
        created: z.object({ count: z.number().int().min(0), paths: z.array(z.string()) }).nullable(),
      }),
    ),
    /** Another agent is working in this folder. */
    shared: z.array(z.string()),
    busy: z.boolean(),
  }),
});

export const turnRestore = defineRpc({
  name: "faro.turn-restore",
  input: z.object({
    agentId: z.string(),
    turnId: z.string().max(80),
    action: z.enum(["restore", "undo"]),
    force: z.boolean().optional(),
    /**
     * With "restore": also take the files the turn created out of the folder (see `created` in the
     * list). They are moved into the repository's .git/faro/trash, never deleted; Undo puts them back.
     * Default false: only tracked files are restored, as before.
     */
    removeCreated: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    /** Your prompt for that turn, to put back in the composer. */
    prompt: z.string().nullable(),
    /** Whether an undo is waiting. */
    undo: z.boolean(),
    /** Another agent edits in this folder: restoring needs `force`. */
    needsForce: z.boolean().optional(),
    /** How many created files were moved out; present only when `removeCreated` was asked. */
    removed: z.number().int().min(0).optional(),
  }),
});

/** A new thread from a turn's checkpoint, on its own branch and worktree. */
export const turnBranch = defineRpc({
  name: "faro.turn-branch",
  input: z.object({ agentId: z.string(), turnId: z.string().max(80) }),
  output: z.object({ ok: z.boolean(), message: z.string(), agentId: z.string().nullable() }),
});

export const BRANCH_META = "faro.branch";
/** "Branched from" on the new thread, and "Branched to" on the old one. */
export const BRANCH_KIND = "faro-branch";
export const branchCard = z.object({
  dir: z.enum(["from", "to"]),
  otherId: z.string(),
  title: z.string().nullable(),
  turn: z.number().int().min(1),
  branch: z.string().nullable(),
});

export function readBranch(metadata: Readonly<Record<string, unknown>> | null | undefined): { fromId: string; title: string | null; turn: number } | null {
  const raw = metadata?.[BRANCH_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  return typeof r.fromId === "string" && typeof r.turn === "number" ? { fromId: r.fromId, title: typeof r.title === "string" ? r.title : null, turn: r.turn } : null;
}

/** The branch name for a turn's branch: "feature-b3" from "feature" and turn 3. */
export function branchName(base: string | null, n: number): string {
  const stem = (base ?? "work").replace(/[^\w./@+-]/g, "-").replace(/\.{2,}/g, ".").replace(/^[-.]+/, "").slice(0, 60) || "work";
  return `${stem}-b${n}`;
}

// ── The handoff sheet ─────────────────────────────────────────────────────────────────────────

/** The new thread's first card: goal, what was done, the files to read first. */
export const HANDOFF_KIND = "faro-handoff";
export const handoffCard = z.object({
  fromId: z.string(),
  title: z.string().nullable(),
  goal: z.string(),
  done: z.array(z.string()).max(12),
  next: z.string(),
  files: z.array(z.string()).max(20),
});

/** What the sheet opens with, read from the thread without a model: its first request, its recap and what changed. */
export const handoffPrepare = defineRpc({
  name: "faro.handoff-prepare",
  input: z.object({ agentId: z.string() }),
  output: z.object({
    title: z.string(),
    goal: z.string(),
    done: z.array(z.string()).max(12),
    next: z.string(),
    files: z.array(z.string()).max(40),
    /** Models that could take it, best first. */
    lanes: z.array(z.object({ key: z.string(), label: z.string(), vendor: z.string(), current: z.boolean() })).max(8),
    busy: z.boolean(),
  }),
});

export const handoffStart = defineRpc({
  name: "faro.handoff-start",
  input: z.object({
    agentId: z.string(),
    goal: z.string().min(1).max(2000),
    done: z.array(z.string().max(300)).max(12),
    next: z.string().max(1000),
    files: z.array(z.string().max(300)).max(20),
    /** A lane key from `handoffPrepare`; empty keeps the thread's own model. */
    lane: z.string().max(160).optional(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string(), agentId: z.string().nullable() }),
});

/** The sheet's estimate of what the new thread starts with, in tokens (a quarter of its characters). */
export function handoffTokens(h: { goal: string; done: readonly string[]; next: string; files: readonly string[] }): number {
  const chars = h.goal.length + h.next.length + h.done.reduce((n, d) => n + d.length + 3, 0) + h.files.reduce((n, f) => n + f.length + 3, 0) + 420;
  return Math.ceil(chars / 4);
}

/** The prompt a new thread starts with: the sheet as you edited it. */
export function handoffPromptFrom(h: { title: string; cwd: string; goal: string; done: readonly string[]; next: string; files: readonly string[] }): string {
  const NL = String.fromCharCode(10);
  return [
    `You continue the work of "${h.title}" in ${h.cwd}, from a handoff its owner checked, with a clean context on purpose.`,
    "Check git status and git diff first. If they disagree with this note, the repo wins.",
    "",
    "## Goal",
    h.goal,
    ...(h.done.length ? ["", "## Done so far", ...h.done.map((d) => `- ${d}`)] : []),
    ...(h.next.trim() ? ["", "## Next", h.next.trim()] : []),
    ...(h.files.length ? ["", "## Read these first", ...h.files.map((f) => `- ${f}`)] : []),
  ].join(NL);
}

// ── A log line on a model or account change ───────────────────────────────────────────────────

export const SWITCH_KIND = "faro-switch";
export const switchCard = z.object({
  at: z.string(),
  from: z.string(),
  to: z.string(),
  /** Why, in English: "Personal ran out", "you switched", "the guard flagged a loop". */
  why: z.string(),
  /** What the new model reads again, cold: tokens and their share of the window. */
  reread: z.object({ tokens: z.number().min(0), share: z.number().min(0).max(1).nullable() }).nullable(),
});

/** Logged by the composer after it changed the model of a running thread. */
export const switchLog = defineRpc({
  name: "faro.switch-log",
  input: z.object({ agentId: z.string(), from: z.string().max(120), to: z.string().max(120), why: z.string().max(120).optional() }),
  output: z.object({ ok: z.boolean() }),
});

/** What a cold cache costs: the whole context read again, as tokens and a share of the window. */
export function rereadOf(usage: { contextWindowUsedTokens?: number; contextWindowMaxTokens?: number } | null | undefined): { tokens: number; share: number | null } | null {
  const used = num(usage?.contextWindowUsedTokens);
  if (!used) return null;
  const max = num(usage?.contextWindowMaxTokens);
  return { tokens: Math.round(used), share: max && max > 0 ? Math.min(1, used / max) : null };
}

// ── A vendor that is down ─────────────────────────────────────────────────────────────────────

export const OUTAGE_META = "faro.outage";
/** How long it waits before each try, in seconds. After the last, it asks you. */
export const OUTAGE_WAITS: readonly number[] = [10, 20, 40, 80, 160, 320];
export const OUTAGE_TRIES = OUTAGE_WAITS.length;

export type OutageState = {
  /** The vendor, as a person says it: "Anthropic". */
  who: string;
  /** Tries made so far. */
  att: number;
  max: number;
  /** When the next try runs, or null when none is scheduled. */
  nextAt: string | null;
  since: string;
  /** `waiting`: a try is scheduled. `down`: it gave up and asks you. `held`: auto-retry is off; you decide. */
  state: "waiting" | "down" | "held";
  /** The model another vendor could carry it on. */
  alt: string | null;
  message: string;
  /** When Faro last sent its own "continue": that message is not you writing, whatever stamps it. */
  sentAt?: string;
};

export function readOutage(metadata: Readonly<Record<string, unknown>> | null | undefined): OutageState | null {
  const raw = metadata?.[OUTAGE_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.who !== "string" || typeof r.since !== "string") return null;
  const state = r.state === "down" || r.state === "held" ? r.state : "waiting";
  return {
    who: r.who.slice(0, 40),
    att: typeof r.att === "number" && r.att >= 0 ? Math.min(99, Math.floor(r.att)) : 0,
    max: typeof r.max === "number" && r.max >= 1 ? Math.min(99, Math.floor(r.max)) : OUTAGE_TRIES,
    nextAt: typeof r.nextAt === "string" ? r.nextAt : null,
    since: r.since,
    state,
    alt: typeof r.alt === "string" && r.alt ? r.alt.slice(0, 80) : null,
    message: typeof r.message === "string" ? r.message.slice(0, 280) : "",
    ...(typeof r.sentAt === "string" && Number.isFinite(Date.parse(r.sentAt)) ? { sentAt: r.sentAt } : {}),
  };
}

/** Seconds before try number `att` (1-based), or null past the last. */
export const outageWait = (att: number): number | null => OUTAGE_WAITS[att - 1] ?? null;

/** The outage as a row's second line: "Anthropic overloaded · try 3 of 6", or "Anthropic is down". English; translated where drawn. */
export function outageLine(o: OutageState): { key: "retrying" | "down" | "held"; who: string; att: number; max: number } {
  return { key: o.state === "waiting" ? "retrying" : o.state, who: o.who, att: Math.max(1, o.att), max: o.max };
}

/** What a thread says in Needs you once the tries are over. */
export const OUTAGE_LABEL = "Vendor down";

export const outageCard = z.object({ at: z.string(), kind: z.enum(["down", "back"]).optional() });
export const OUTAGE_KIND = "faro-outage";

export const outageAct = defineRpc({
  name: "faro.outage-act",
  input: z.object({ agentId: z.string(), action: z.enum(["retry", "handoff", "cancel"]) }),
  output: z.object({ ok: z.boolean(), message: z.string(), agentId: z.string().nullable() }),
});

// ── What the transcript shows ─────────────────────────────────────────────────────────────────

export type Density = "full" | "quiet" | "zen";

/** A tool call or thought as the transformer sees it. */
export type StepLike = { type: string; status?: string; detail?: { type?: string; exitCode?: number | null } };

/** A step that failed: its status, or a shell command that exited non-zero. */
export function stepFailed(item: StepLike): boolean {
  if (item.status === "failed") return true;
  const d = item.detail;
  return item.type === "tool_call" && d?.type === "shell" && typeof d.exitCode === "number" && d.exitCode !== 0;
}

/**
 * Whether a transcript row hides at this density. "quiet" hides the steps that passed; "zen" also
 * the thinking. Failures, interrupted steps and anything still running stay: a row that vanished
 * while it ran would look like a stall, and approvals live outside the transcript altogether.
 */
export function hidesStep(density: Density, item: StepLike, phase: "streaming" | "complete"): boolean {
  if (density === "full") return false;
  if (item.type === "tool_call") return item.status === "completed" && !stepFailed(item);
  if (item.type === "reasoning") return density === "zen" && phase === "complete" && item.status !== "loading";
  return false;
}
