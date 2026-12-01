/**
 * Mission Control's rules without React (1.12 C): the keys that move through the board, what a
 * working card's line says, how a decision reads, and what each row opens in the peek. Pure, so
 * the tests can run it.
 */
import type { Label } from "../shared/interrupt";
import { isToday, needRank, type DecisionHow, type NeedType, type TalkEvent } from "../shared/mission";
import type { PulseAgent } from "../shared/attention";
import { driftOpen, readDrift } from "../shared/contract";
import { readEvidence, verdictWords } from "../shared/evidence";
import { readWait, type WaitWhat } from "../shared/prcare";
import { itemType, type AgentLike } from "./attention";
import { agentBucket, byActivity, type Bucket } from "./tokens";

// ── The keyboard (4.4) ────────────────────────────────────────────────────────────────────────

export type KbKey = { key: string; mod: boolean; alt: boolean; shift?: boolean; typing: boolean; dialog: boolean; repeat: boolean };

export type KbAct = "down" | "up" | "left" | "right" | "home" | "end" | "look" | "open" | "leave";

/**
 * What a key does on Mission, or null when it isn't ours: nothing with ⌘/Ctrl or Alt, nothing while
 * you type or a dialog is up, and a held key moves once per repeat only for the arrows.
 */
export function kbAct(k: KbKey): KbAct | null {
  if (k.mod || k.alt || k.typing || k.dialog) return null;
  switch (k.key) {
    case "ArrowDown":
    case "j":
      return "down";
    case "ArrowUp":
    case "k":
      return "up";
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "Home":
      return "home";
    case "End":
      return "end";
    case " ":
    case "Spacebar":
      return k.repeat ? null : "look";
    case "Enter":
      return k.repeat ? null : "open";
    case "Escape":
      return "leave";
    default:
      return null;
  }
}

/**
 * Where a move lands. `lanes` are the columns of the board in reading order (needs you, working,
 * done), or one list. Up and down walk every card in order and stop at the ends; left and right
 * jump to the next lane that has cards, to the same row or the last one in it. With nothing
 * focused, down and Home take the first card and up and End the last.
 */
export function kbMove(lanes: ReadonlyArray<readonly string[]>, current: string | null, act: KbAct): string | null {
  const flat = lanes.flat();
  if (!flat.length) return null;
  const at = current === null ? -1 : flat.indexOf(current);
  switch (act) {
    case "home":
      return flat[0]!;
    case "end":
      return flat[flat.length - 1]!;
    case "down":
      return flat[at < 0 ? 0 : Math.min(flat.length - 1, at + 1)]!;
    case "up":
      return flat[at < 0 ? flat.length - 1 : Math.max(0, at - 1)]!;
    case "left":
    case "right": {
      if (at < 0) return act === "right" ? flat[0]! : flat[flat.length - 1]!;
      const lane = lanes.findIndex((l) => l.includes(current!));
      const row = lanes[lane]!.indexOf(current!);
      const step = act === "right" ? 1 : -1;
      for (let i = lane + step; i >= 0 && i < lanes.length; i += step) {
        const to = lanes[i]!;
        if (to.length) return to[Math.min(row, to.length - 1)]!;
      }
      return current;
    }
    default:
      return current;
  }
}

/** The keys that mean "I am moving through Mission": they start the keyboard, the others only act on it. */
export const kbStarts = (act: KbAct | null): boolean => act === "down" || act === "up" || act === "home" || act === "end";

// ── What a row opens (4.3) ────────────────────────────────────────────────────────────────────

export type MissionPeekKind = "ask" | "work" | "done";

/** A thread that needs you opens its answer card, a working one its live steps, a finished one its summary. */
export function peekKindOf(bucket: Bucket): MissionPeekKind {
  return bucket === "needs" ? "ask" : bucket === "running" ? "work" : "done";
}

// ── A working card's line (4.2) ───────────────────────────────────────────────────────────────

export type LiveLine = { kind: "think" | "compact" | "tool" | "none"; text?: string; secs?: number };

const secsSince = (iso: string | null, now: number): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : null;
};

/**
 * What the stream says the thread is doing right now: thinking, compacting, or a tool with the
 * time it has run. Nothing when the feed doesn't know the thread. No model reads anything.
 */
export function liveLine(p: PulseAgent | null, working: boolean, now: number): LiveLine {
  if (!working || !p) return { kind: "none" };
  if (p.tool) return { kind: "tool", text: p.tool, secs: secsSince(p.toolSince ?? p.lastOutputAt, now) ?? 0 };
  if (p.phase === "compact") return { kind: "compact" };
  if (p.phase === "think") return { kind: "think" };
  return { kind: "none" };
}

// ── Decisions and events (4.6, 4.13) ──────────────────────────────────────────────────────────

/** "Allowed {what}": what Faro did for you, as an English template the screen translates. */
export function decisionWords(how: DecisionHow): string {
  switch (how) {
    case "default":
      return "Used the default for {what}";
    case "approve":
      return "Approved {what}";
    case "merge":
      return "Merged {what}";
    default:
      return "Allowed {what}";
  }
}

/** Why Faro could do it without you: the rule, or the files the thread made. English; screens translate. */
export function decisionWhy(how: DecisionHow, pattern: string | null): Label {
  switch (how) {
    case "own":
      return { text: "Files this thread made" };
    case "default":
      return { text: "The default it stated" };
    case "approve":
      return { text: "Approve for me" };
    case "merge":
      return { text: "Merge when ready" };
    default:
      return pattern ? { text: "Always {rule}", vars: { rule: pattern } } : { text: "An Always rule" };
  }
}

/** One log line for the graph's caption: Faro's own words for a decision, the message as sent for the rest. */
export function eventCaption(e: TalkEvent): { say: Label | null; plain: string } {
  if (e.kind === "decision") {
    const how = (e.rule ?? "").split(":")[0] as DecisionHow;
    return { say: { text: decisionWords(["rule", "own", "default", "approve", "merge"].includes(how) ? how : "rule"), vars: { what: e.text } }, plain: "" };
  }
  if (e.kind === "coordinate") return { say: { text: "Asked both to coordinate before editing the shared files again." }, plain: "" };
  return { say: null, plain: e.text };
}

/** The events of today, newest first: what "Resolved without you" counts. */
export const resolvedToday = (events: readonly TalkEvent[], now: Date): TalkEvent[] => events.filter((e) => e.kind === "decision" && isToday(e.at, now)).reverse();

// ── The one line under a card or row (drift, waiting, verdict) ────────────────────────────────

export type StatusLine =
  /** It did something its contract didn't allow, and waits on you. */
  | { kind: "drift"; did: string | null }
  /** After its turn the thread waits on its PR: checks, a review, you, or nothing (ready). */
  | { kind: "wait"; what: WaitWhat; pr: number }
  /** The turn changed files: what actually ran (Verified, a check failed, No checks ran...). */
  | { kind: "verdict"; title: string; ran: number; tone: "ok" | "warn" | "bad" | "quiet" };

/**
 * The most important thing to say about a thread under its title, one line: an open drift first,
 * then what it waits on, then (for a finished thread that changed files) what its checks showed.
 */
export function statusLine(metadata: Readonly<Record<string, unknown>> | null | undefined, bucket: Bucket): StatusLine | null {
  const drift = readDrift(metadata);
  if (drift && drift.state === "open") return { kind: "drift", did: drift.did };
  const wait = readWait(metadata);
  if (wait && bucket !== "running") return { kind: "wait", what: wait.what, pr: wait.pr };
  const evidence = bucket === "rest" ? readEvidence(metadata) : null;
  if (evidence && evidence.edited > 0) {
    const words = verdictWords(evidence);
    return { kind: "verdict", title: words.title, ran: evidence.ran, tone: words.tone };
  }
  return null;
}

// ── What a thread that needs you waits on ─────────────────────────────────────────────────────

/** The kind of wait: the inbox's kinds, plus a drift off the plan. */
export function needTypeOf(agent: AgentLike): NeedType {
  return driftOpen(agent.metadata) ? "drift" : itemType(agent);
}

/** Needs you, blocked ones first (failures, then limits, drifts, approvals, questions), then the newest. */
export const needsOrder = (a: AgentLike & { lastActivityAt: string }, b: AgentLike & { lastActivityAt: string }): number => needRank(needTypeOf(a)) - needRank(needTypeOf(b)) || byActivity(a as never, b as never);

const BUCKET_RANK: Readonly<Record<Bucket, number>> = { needs: 0, running: 1, rest: 2 };

/**
 * Mission's whole order in one comparator: what needs you first (blocked ones leading), then what
 * works, then what finished, the newest first inside each. One total order, so grouping the sorted
 * list by bucket keeps each group's order.
 */
export function byNeedRank(a: Parameters<typeof agentBucket>[0] & AgentLike, b: Parameters<typeof agentBucket>[0] & AgentLike): number {
  const ba = agentBucket(a);
  const bb = agentBucket(b);
  return BUCKET_RANK[ba] - BUCKET_RANK[bb] || (ba === "needs" ? needRank(needTypeOf(a)) - needRank(needTypeOf(b)) : 0) || byActivity(a, b);
}
