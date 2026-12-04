/**
 * Rate limits in a swarm (1.23). A 429 is not a step missing: the worktree is kept, the same model
 * waits an exponential delay (with jitter, and honouring a provider's `retry-after`), then goes on.
 * When even that is not enough, a 0-token `micro` rung re-runs only Faro's checks and the merge on
 * the existing worktree before a stronger, more expensive model is asked to take over.
 *
 * All of the decisions here are pure functions of numbers and strings, so a test can play the whole
 * sequence without sleeping or spawning a model.
 */
import { isLimitError } from "../limits";
import { unownedChanges, type Ownership } from "../../shared/ownership";

export const BACKOFF_BASE_MS = 20_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const BACKOFF_JITTER = 0.2;
/** A provider's retry-after is honoured up to this; a week-long window still lets the swarm move on. */
export const RETRY_AFTER_CAP_MS = 5 * 60_000;

export type TurnLike = { status: string; error?: string | null } | null | undefined;

/**
 * A failure that means "the subscription is rate-limited", using the same detector as the rest of
 * Faro (server/limits.ts). Permission waits, stops and timeouts are not rate limits.
 */
export function isRateLimitFailure(end: TurnLike): boolean {
  if (!end) return false;
  if (end.status === "idle" || end.status === "stopped" || end.status === "permission" || end.status === "timeout") return false;
  return isLimitError(end.error);
}

const RETRY_PHRASE =
  /(?:retry[- ]after|try again(?:\s+(?:in|after))?|retry(?:\s+(?:in|after))?|resets?(?:\s+(?:in|at))?|available(?:\s+(?:in|at))?)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|secs?|m|minutes?|mins?|h|hours?)?/i;

/** `Retry-After: Wed, 21 Oct 2015 07:28:00 GMT` (an HTTP date rather than seconds). */
const RETRY_DATE = /retry[- ]after\s*[:=]\s*([A-Z][a-z]{2},[^\n]+)/i;

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

const unitOf = (unit: string | undefined): number => {
  if (!unit) return 1000;
  const key = unit.toLowerCase();
  if (key.startsWith("ms") || key.startsWith("milli")) return UNIT_MS.ms!;
  if (key.startsWith("h")) return UNIT_MS.h!;
  if (key.startsWith("m") && !key.startsWith("ms")) return UNIT_MS.m!;
  return UNIT_MS.s!;
};

/**
 * A provider's `retry-after`, in ms, from the usual wordings: `Retry-After: 120`, "try again in
 * 32s", "resets in 2m". Null when the text names no delay. A bare 429 with no delay is null, so
 * the exponential backoff decides.
 */
export function retryAfterMs(message: string | null | undefined, now = Date.now()): number | null {
  if (!message) return null;
  const dated = RETRY_DATE.exec(message);
  if (dated) {
    const at = Date.parse(dated[1]!);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const match = RETRY_PHRASE.exec(message);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.max(0, Math.round(value * unitOf(match[2])));
}

export type BackoffOptions = {
  /** 0 for the first retry: base, then 2×, 4×… capped at `maxMs`. */
  attempt?: number;
  baseMs?: number;
  maxMs?: number;
  /** ± this share, so swarms don't retry in lockstep. 0 is deterministic. */
  jitter?: number;
  random?: () => number;
  /** The provider's message, read for a retry-after. */
  message?: string | null;
  now?: number;
  /** Clamp a retry-after; null honours it whole (tests), a number keeps the daemon responsive. */
  retryAfterCapMs?: number | null;
};

/** The delay before the next turn: retry-after first, else exponential with jitter. */
export function backoffDelay(opts: BackoffOptions = {}): number {
  const base = Number.isFinite(opts.baseMs) && (opts.baseMs ?? 0) > 0 ? opts.baseMs! : BACKOFF_BASE_MS;
  const max = Number.isFinite(opts.maxMs) && (opts.maxMs ?? 0) >= base ? opts.maxMs! : Math.max(base, BACKOFF_MAX_MS);
  const retry = retryAfterMs(opts.message, opts.now);
  if (retry !== null) {
    const cap = opts.retryAfterCapMs === null ? retry : Math.max(0, opts.retryAfterCapMs ?? RETRY_AFTER_CAP_MS);
    return Math.max(0, Math.min(retry, cap));
  }
  const attempt = Math.max(0, Math.floor(opts.attempt ?? 0));
  const raw = Math.min(max, base * 2 ** Math.min(attempt, 20));
  const jitter = Math.min(1, Math.max(0, opts.jitter ?? BACKOFF_JITTER));
  const r = Math.min(1, Math.max(0, opts.random?.() ?? Math.random()));
  return Math.max(0, Math.round(Math.min(max, raw * (1 - jitter + 2 * jitter * r))));
}

/** What the ladder should do after a rate-limited turn. */
export type RateLimitState = {
  /** Continuations already spent on the same model. */
  attempts: number;
  maxAttempts: number;
  /** Whether a micro rung has already run for this step. */
  microTried?: boolean;
  /** A worktree with work in it exists, so checks/merge can run with no model. */
  canMicro?: boolean;
  /** A stronger rung may still take the step (the swarm's escalation share). */
  canEscalate?: boolean;
};

export type RateLimitAction =
  | { kind: "wait"; attempt: number; reason: string }
  | { kind: "micro"; tokens: 0; reason: string }
  | { kind: "escalate"; reason: string }
  | { kind: "fail"; reason: string };

/** 429 → backoff → micro (0 tokens) → escalate → fail, in that order. Pure, for tests. */
export function nextRateLimitAction(state: RateLimitState): RateLimitAction {
  const attempts = Math.max(0, Math.floor(state.attempts));
  const max = Math.max(0, Math.floor(state.maxAttempts));
  if (attempts < max) {
    return { kind: "wait", attempt: attempts, reason: "The provider is rate-limited: waiting for the quota to cool down." };
  }
  if (state.canMicro && !state.microTried) {
    return {
      kind: "micro",
      tokens: 0,
      reason: "The provider is rate-limited: checking its worktree and merging it with no model first.",
    };
  }
  if (state.canEscalate) {
    return { kind: "escalate", reason: "The worktree did not pass its checks: handing the step to a stronger model." };
  }
  return { kind: "fail", reason: "The provider stayed rate-limited and no rung is left." };
}

/** A micro rung: no prompt, no model, no tokens; only the checks and the merge on the worktree. */
export type MicroPlan = { rung: "micro"; prompt: null; tokens: 0; checks: true; merge: true; reason: string };

export function microPlan(hasWorktree: boolean): MicroPlan | null {
  if (!hasWorktree) return null;
  return {
    rung: "micro",
    prompt: null,
    tokens: 0,
    checks: true,
    merge: true,
    reason: "Re-running only Faro's checks and the merge on the existing worktree: no model, no tokens.",
  };
}

export type MicroCheck = { ok: boolean; command?: string | null; failure?: string | null };

export type MicroFacts = {
  /** `stageTask` found something staged (its count). Needed when a worktree has no fork to diff against. */
  staged?: boolean | number;
  changed: readonly string[];
  /** Paths `outOfScope` already found outside the step. */
  outside?: readonly string[];
  holds?: readonly string[];
  check?: MicroCheck | null;
  /** Optional ownership claim; any changed path outside it holds the merge. */
  ownership?: Ownership;
  owner?: string;
};

export type MicroResult = { ok: true } | { ok: false; kind: "empty" | "scope" | "hold" | "check"; failure: string | null; note: string };

/**
 * Faro's look at a worktree with no model: nothing changed, a path outside the step's claim, a
 * weakened test/secret, or a failed check. The same rules as the normal verdict, shared so a micro
 * merge can never be more permissive than a model's.
 */
export function microOutcome(facts: MicroFacts): MicroResult {
  const changed = facts.changed.filter((p) => !!p);
  if (!changed.length && !facts.staged) return { ok: false, kind: "empty", failure: null, note: "It changed nothing." };
  const outside = [
    ...new Set([
      ...(facts.outside ?? []),
      ...(facts.ownership && facts.owner ? unownedChanges(facts.ownership, facts.owner, changed) : []),
    ]),
  ];
  if (outside.length) {
    return {
      ok: false,
      kind: "scope",
      failure: outside.slice(0, 20).join("\n"),
      note: `It edited files outside its step: ${outside.slice(0, 3).join(", ")}${outside.length > 3 ? ", …" : ""}`,
    };
  }
  const holds = facts.holds ?? [];
  if (holds.length) return { ok: false, kind: "hold", failure: holds.join("\n"), note: `Held before merging: ${holds[0]}` };
  const check = facts.check;
  if (check && !check.ok && check.command) {
    const first = (check.failure ?? "").split("\n")[0] ?? "";
    return { ok: false, kind: "check", failure: check.failure ?? null, note: `The check failed: ${first}` };
  }
  return { ok: true };
}
