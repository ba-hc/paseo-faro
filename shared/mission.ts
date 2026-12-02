/**
 * Mission Control's logic without React or the daemon (1.12 C, Ola 4): the colour of a card's pull
 * request, which waits go first, the Captain's brief, the one-line orders it understands, CREW.md,
 * the log of who told whom what and the graph drawn from it, linked cards and the last steps a
 * working thread took. Pure, so the daemon, the screens and the tests share one answer.
 */
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { parseWake, wakeLabel, type AlertType, type Label, type Wake } from "./interrupt";

// ── Settings (per device) ─────────────────────────────────────────────────────────────────────

export const faroMission = defineSettings({
  id: "faro-mission",
  scope: "device",
  version: 1,
  schema: z.object({
    /** Resting on a card shows its live transcript, its ask or its finish without opening it. */
    peek: z.boolean().default(true),
    /** Failures, limits and stopped threads go to the top. */
    blockedFirst: z.boolean().default(true),
    /** A line on each working card: what it is doing now, read from its stream (no model). */
    line: z.enum(["off", "live"]).default("live"),
    /** Cards that touch the same files, listed above the lanes with a Coordinate button. */
    sameFiles: z.boolean().default(false),
    /** The Captain's brief: open or folded. */
    brief: z.boolean().default(true),
  }),
});
export type MissionValues = z.output<typeof faroMission.schema>;

// ── A card's pull request (4.1) ───────────────────────────────────────────────────────────────

export type PrTone = "waiting" | "ready" | "merged";

/** What the light read of a PR gives: enough to colour it and say why, nothing about its code. */
export type PrFacts = {
  number: number;
  state: string;
  draft: boolean;
  mergeable: string;
  review: string | null;
  checks: { passing: number; failing: number; pending: number };
};

export type PrChip = { n: number; tone: PrTone; why: Label; /** "Merge when ready" is on for it. */ auto: boolean };

/**
 * Yellow while it waits on something, green once nothing is left to wait for, purple when merged.
 * A closed PR has no chip. `auto`: Faro merges it itself when it turns green.
 */
export function prChip(f: PrFacts, auto: boolean): PrChip | null {
  const n = f.number;
  if (f.state === "MERGED") return { n, tone: "merged", why: { text: "Merged" }, auto: false };
  if (f.state !== "OPEN") return null;
  const { passing, failing, pending } = f.checks;
  const total = passing + failing + pending;
  const wait = (why: Label): PrChip => ({ n, tone: "waiting", why, auto });
  if (f.draft) return wait({ text: "A draft" });
  if (f.mergeable === "CONFLICTING") return wait({ text: "Has conflicts with its base" });
  if (failing > 0) return wait(failing === 1 ? { text: "1 check failing" } : { text: "{k} checks failing", vars: { k: failing } });
  if (pending > 0) return wait({ text: "{done} of {total} checks passed, {run} running", vars: { done: passing, total, run: pending } });
  if (f.review === "CHANGES_REQUESTED") return wait({ text: "Changes requested" });
  if (f.review === "REVIEW_REQUIRED") return wait({ text: "Waiting for a review" });
  if (total === 0 && f.review === null) return { n, tone: "ready", why: { text: "No checks on it, nothing left to wait for" }, auto };
  return { n, tone: "ready", why: f.review === "APPROVED" ? { text: "Checks green and approved" } : { text: "Checks green" }, auto };
}

/** The branches nobody opens a PR from: main stays out of the PR lookups. */
export const TRUNK_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "trunk", "develop", "dev", "HEAD"]);

/** Whether a card's branch can have a PR of its own worth looking up. */
export const hasOwnBranch = (branch: string | null | undefined): boolean => !!branch && !TRUNK_BRANCHES.has(branch);

// ── What waits first (4.10) ───────────────────────────────────────────────────────────────────

/** What a thread that needs you waits on: the inbox's kinds plus "off the plan". */
export type NeedType = AlertType | "drift";

/** Failures first, then what stopped it, then what it did off the plan, approvals, and questions last. */
export const NEED_RANK: Readonly<Record<NeedType, number>> = { failure: 0, limit: 1, drift: 2, destructive: 3, permission: 4, plan: 5, question: 6, finished: 7 };

export const needRank = (type: NeedType): number => NEED_RANK[type] ?? 9;

/** The same list with the ones that block the most first; ties keep their order. */
export function sortNeeds<T extends { type: NeedType }>(items: readonly T[]): T[] {
  return items.map((x, i) => [x, i] as const).sort((a, b) => needRank(a[0].type) - needRank(b[0].type) || a[1] - b[1]).map((p) => p[0]);
}

/**
 * The order the Working lane shows: blocked threads first when that is on. While a pointer rests
 * on the lane (`hold`) the order it had stays, with threads that arrived since at the end and
 * threads that left gone, so a card never moves under the pointer.
 */
export function laneOrder(ids: readonly string[], blocked: ReadonlySet<string>, opts: { first: boolean; hold: boolean; prev: readonly string[] | null }): string[] {
  const live = new Set(ids);
  if (opts.hold && opts.prev) {
    const kept = opts.prev.filter((id) => live.has(id));
    const seen = new Set(kept);
    return [...kept, ...ids.filter((id) => !seen.has(id))];
  }
  if (!opts.first || blocked.size === 0) return [...ids];
  return [...ids.filter((id) => blocked.has(id)), ...ids.filter((id) => !blocked.has(id))];
}

// ── The Captain's brief (4.5) ─────────────────────────────────────────────────────────────────

export type BriefKind = "block" | "approval" | "decision";

export function briefKind(type: NeedType): BriefKind {
  if (type === "failure" || type === "limit" || type === "drift") return "block";
  if (type === "permission" || type === "plan" || type === "destructive") return "approval";
  return "decision";
}

/** How many items show before "Show N more". */
export const BRIEF_SHOWN = 5;

export type BriefCounts = Record<BriefKind, number>;

export function briefCounts(kinds: readonly BriefKind[]): BriefCounts {
  const out: BriefCounts = { block: 0, approval: 0, decision: 0 };
  for (const k of kinds) out[k]++;
  return out;
}

/** "3 blocks · 2 approvals · 2 decisions", as English templates the screen translates. */
export function briefSummary(counts: BriefCounts): Label[] {
  const part = (n: number, one: string, many: string): Label | null => (n ? { text: n === 1 ? one : many, vars: { n } } : null);
  return [part(counts.block, "{n} block", "{n} blocks"), part(counts.approval, "{n} approval", "{n} approvals"), part(counts.decision, "{n} decision", "{n} decisions")].filter((p): p is Label => !!p);
}

/** One piece of an item's sentence: Faro's words (translated), code, or the agent's own text (never translated). */
export type Piece = { t: "say"; label: Label } | { t: "code"; text: string } | { t: "plain"; text: string };

export type BriefFacts = {
  type: NeedType;
  failed?: string | null;
  command?: string | null;
  file?: string | null;
  title?: string | null;
  question?: string | null;
  gist?: string | null;
  drift?: string | null;
};

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const firstLine = (s: string) => s.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";

/** What a thread in the brief says, after its bold title. */
export function briefWhat(f: BriefFacts): Piece[] {
  switch (f.type) {
    case "failure": {
      const why = f.failed ? cut(firstLine(f.failed), 140) : "";
      return why ? [{ t: "say", label: { text: "failed:" } }, { t: "plain", text: why }] : [{ t: "say", label: { text: "failed." } }];
    }
    case "limit":
      return [{ t: "say", label: { text: "stopped: its quota ran out." } }];
    case "drift":
      return f.drift ? [{ t: "plain", text: cut(f.drift, 160) }] : [{ t: "say", label: { text: "went off the plan." } }];
    case "destructive":
      return f.command ? [{ t: "say", label: { text: "wants to run" } }, { t: "code", text: cut(f.command, 120) }, { t: "say", label: { text: "That can't be undone." } }] : [{ t: "say", label: { text: "wants to do something that can't be undone." } }];
    case "permission":
      if (f.command) return [{ t: "say", label: { text: "wants to run" } }, { t: "code", text: cut(f.command, 120) }];
      if (f.file) return [{ t: "say", label: { text: "wants to change" } }, { t: "code", text: cut(f.file, 120) }];
      return [{ t: "say", label: { text: "asks for permission." } }];
    case "plan":
      return [{ t: "say", label: { text: "has a plan for your OK." } }];
    default: {
      const q = f.question ? cut(firstLine(f.question), 160) : f.gist ? cut(f.gist, 160) : "";
      return q ? [{ t: "plain", text: q }] : [{ t: "say", label: { text: "has a question." } }];
    }
  }
}

/** The one button of an item: it opens the same answer card as everywhere else. English; screens translate. */
export function briefButton(type: NeedType, taste: boolean): string {
  if (taste) return "Your call";
  switch (type) {
    case "plan":
      return "Review plan";
    case "question":
      return "Choose";
    case "failure":
    case "limit":
    case "drift":
      return "Look";
    default:
      return "Review";
  }
}

/**
 * What "Unblock" asks the Captain for. Taste calls are never settled in bulk: the Captain is told
 * which threads wait on one, by name, and to leave them to you.
 */
export const UNBLOCK_BASE = "Find agents that are blocked, asking permission or failed. Fix what you can and tell me what you need from me.";

export function unblockText(tasteTitles: readonly string[]): string {
  const names = tasteTitles.map((t) => t.trim()).filter(Boolean).slice(0, 8);
  if (!names.length) return UNBLOCK_BASE;
  return `${UNBLOCK_BASE} Never settle a taste call for me: these wait on my own choice, so leave them alone: ${names.map((n) => `"${n}"`).join(", ")}.`;
}

// ── One-line orders to the Captain (4.8) ──────────────────────────────────────────────────────

export type Lang = "en" | "es";

export type Order =
  | { kind: "merge"; n: number }
  | { kind: "wait"; wake: Wake; label: Label }
  | { kind: "approve" }
  /** Anything else goes to the Captain, and offers to become a CREW.md rule. */
  | { kind: "note"; text: string };

const DAYS: ReadonlyArray<readonly [RegExp, number]> = [
  [/\b(?:sunday|domingo)\b/, 0],
  [/\b(?:monday|lunes)\b/, 1],
  [/\b(?:tuesday|martes)\b/, 2],
  [/\b(?:wednesday|mi[eé]rcoles)\b/, 3],
  [/\b(?:thursday|jueves)\b/, 4],
  [/\b(?:friday|viernes)\b/, 5],
  [/\b(?:saturday|s[aá]bado)\b/, 6],
];

/** The next time this weekday comes round at 9:00, never today. */
export function nextWeekday(now: Date, day: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + (((day - d.getDay() + 7) % 7) || 7));
  d.setHours(9, 0, 0, 0);
  return d;
}

/** "wait till Monday", "hold it for 2 hours", "espera hasta mañana": when to bring it back. */
export function waitWake(text: string, now: Date): Wake | null {
  const s = text.toLowerCase();
  for (const [re, day] of DAYS) if (re.test(s)) return { kind: "time", at: nextWeekday(now, day).toISOString() };
  return parseWake(s, now);
}

const MERGE = /^(?:merge|fusiona|fusionar|mergea)\s*(?:el\s+|la\s+)?(?:pr\s*)?#?(\d+)\b/;
const WAIT = /^(?:wait|hold|espera|esperar|deja|d[eé]jalo|dejalo)\b/;
/** "approve" alone, or "approve it": a bigger sentence is a task for the Captain, not a tap on Allow. */
const APPROVE = /^(?:approve|aprueba|aprobar)(?:\s+(?:it|this|that|esto|eso|lo))?[.!]?$/;
/** An order is a short line: a longer one that happens to start with "merge" or "wait" is for the Captain to read. */
const ORDER_WORDS = 8;

/**
 * Reads one line. Null for an empty one. Never throws. Orders act on your board (a merge, a hold,
 * an approval), so only a short line that is clearly one counts; everything else is a note.
 */
export function parseOrder(raw: string, now: Date = new Date()): Order | null {
  const text = raw.trim();
  if (!text) return null;
  const s = text.toLowerCase();
  const short = s.split(/\s+/).length <= ORDER_WORDS;
  const m = MERGE.exec(s);
  if (m && short) return { kind: "merge", n: Number(m[1]) };
  if (WAIT.test(s) && short) {
    const wake = waitWake(s, now);
    // Only a time holds a thread: "wait for CI" is a sentence for the Captain, not a snooze.
    if (wake && wake.kind === "time") return { kind: "wait", wake, label: wakeLabel(wake, now) };
  }
  if (APPROVE.test(s)) return { kind: "approve" };
  return { kind: "note", text: text.slice(0, 4000) };
}

export type OrderCtx = {
  /** Open PRs on the board: their number, colour and title. */
  prs: ReadonlyArray<{ n: number; tone: PrTone; auto: boolean; title: string }>;
  /** The first thread that waits for an approval, if any. */
  approve: { title: string } | null;
  /** The thread "wait" would hold. */
  focus: { title: string } | null;
};

export type Suggestion = {
  id: string;
  icon: string;
  /** What Tab or Enter puts in the box. */
  command: string;
  /** An English template for the grey text after it, and the thread it is about (the agent's own text). */
  hint: Label;
  about?: string;
};

export const SUGGESTIONS_MAX = 5;

/** The orders it knows, narrowed by what has been typed so far. */
export function suggestions(typed: string, ctx: OrderCtx, lang: Lang): Suggestion[] {
  const en = lang === "en";
  const all: Array<Suggestion & { words: string[] }> = [];
  const prs = [...ctx.prs].filter((p) => p.tone !== "merged").sort((a, b) => Number(b.tone === "ready") - Number(a.tone === "ready") || a.n - b.n);
  for (const p of prs) {
    all.push({
      id: `merge-${p.n}`,
      icon: "GitMerge",
      command: en ? `merge #${p.n}` : `fusiona #${p.n}`,
      hint: p.auto ? { text: "Merges when green" } : p.tone === "ready" ? { text: "Ready to merge" } : { text: "Merges when it turns green" },
      about: p.title,
      words: [`merge #${p.n}`, `fusiona #${p.n}`],
    });
  }
  if (ctx.approve) all.push({ id: "approve", icon: "BadgeCheck", command: en ? "approve" : "aprueba", hint: { text: "Approves" }, about: ctx.approve.title, words: ["approve", "aprueba"] });
  if (ctx.focus) all.push({ id: "wait", icon: "Clock", command: en ? "wait till Monday" : "espera al lunes", hint: { text: "Holds" }, about: ctx.focus.title, words: ["wait till monday", "espera al lunes", "hold"] });
  const q = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = q.length ? all.filter((s) => s.words.some((w) => q.every((p) => w.includes(p)))) : all;
  return hit.slice(0, SUGGESTIONS_MAX).map(({ words: _w, ...s }) => s);
}

/**
 * A line you typed that reads like a standing rule ("never push to main", "always use pnpm") and
 * is short enough to be one: after it goes to the Captain, Mission offers to add it to CREW.md.
 * A task ("review what the agents delivered") is not offered.
 */
export function looksLikeRule(text: string): boolean {
  const s = text.trim();
  if (!s || s.length > 160 || /\r|\n/.test(s)) return false;
  return /\b(?:always|never|don'?t|do not|must|should|from now on|from here on|siempre|nunca|desde ahora|a partir de ahora|no (?:uses|toques|hagas))\b/i.test(s);
}

// ── CREW.md (4.7) ─────────────────────────────────────────────────────────────────────────────

export const CREW_FILE = ".faro/CREW.md";
export const CREW_MAX_RULES = 60;
export const CREW_RULE_MAX = 300;
export const CREW_MAX_BYTES = 16 * 1024;

/** One rule per line: trimmed, one line, at most 300 characters; blank ones and past 60 go. */
export function cleanRules(input: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const rule = raw.replace(/\s+/g, " ").trim().slice(0, CREW_RULE_MAX).trim();
    if (rule) out.push(rule);
    if (out.length >= CREW_MAX_RULES) break;
  }
  return out;
}

/** The rules in a CREW.md: its bullets and numbered lines, in order. Headings, prose and comments are skipped. */
export function parseCrew(md: string): string[] {
  const rules: string[] = [];
  let comment = false;
  for (const line of md.split(/\r?\n/)) {
    const s = line.trim();
    if (comment) {
      if (s.includes("-->")) comment = false;
      continue;
    }
    if (s.startsWith("<!--")) {
      comment = !s.includes("-->");
      continue;
    }
    const m = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(s);
    if (m) rules.push(m[1]!);
  }
  return cleanRules(rules);
}

const CREW_HEAD = "# CREW.md\n\nRules every thread rereads. One line each, plain words. Edit them in Faro or here.\n\n";

/** The file as Faro writes it: a short header and one bullet per rule. */
export function formatCrew(rules: readonly string[]): string {
  const list = cleanRules(rules);
  return `${CREW_HEAD}${list.map((r) => `- ${r}`).join("\n")}${list.length ? "\n" : ""}`;
}

/** The system prompt section. The same rules always give the same text, so the prompt cache stays warm. */
export function crewNote(rules: readonly string[]): string {
  const list = cleanRules(rules);
  return list.length ? ["## Crew rules (.faro/CREW.md)", ...list.map((r) => `- ${r}`)].join("\n") : "";
}

// ── What Faro did without you, and who told whom (4.6, 4.13) ──────────────────────────────────

export const TALK_KINDS = ["start", "report", "say", "decision", "coordinate"] as const;
export type TalkKind = (typeof TALK_KINDS)[number];

/** One line of the event log: `from` told `to` something. `you`, `faro` or an agent's id. */
export type TalkEvent = {
  v: 1;
  at: string;
  kind: TalkKind;
  from: string;
  to: string;
  text: string;
  /** Names as they were then, so an archived thread still has one in the graph. */
  fn?: string;
  tn?: string;
  /** A decision Faro made for you: the rule it followed ("Always npm run *"), or why ("its own files"). */
  rule?: string;
  /** The project it was in (its id, as Always rules keep it) and its folder. */
  proj?: string;
  cwd?: string;
};

export const TALK_TEXT_MAX = 240;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);

/** One event as read from a line, or null when it isn't one. */
export function cleanEvent(raw: unknown): TalkEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const at = typeof r.at === "string" && Number.isFinite(Date.parse(r.at)) ? r.at : null;
  const kind = (TALK_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as TalkKind) : null;
  const from = str(r.from, 80);
  const to = str(r.to, 80);
  if (!at || !kind || !from || !to) return null;
  const fn = str(r.fn, 80);
  const tn = str(r.tn, 80);
  const rule = str(r.rule, 200);
  const cwd = str(r.cwd, 300);
  const proj = str(r.proj, 200);
  return { v: 1, at, kind, from, to, text: str(r.text, TALK_TEXT_MAX) ?? "", ...(fn ? { fn } : {}), ...(tn ? { tn } : {}), ...(rule ? { rule } : {}), ...(proj ? { proj } : {}), ...(cwd ? { cwd } : {}) };
}

/** The events in a jsonl text, oldest first; a damaged line is skipped, never an error. */
export function parseEvents(jsonl: string): TalkEvent[] {
  const out: TalkEvent[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = cleanEvent(JSON.parse(line));
      if (e) out.push(e);
    } catch {
      // A half-written line.
    }
  }
  return out;
}

export const eventToLine = (e: TalkEvent): string => JSON.stringify(e);

/** The same day as `now`, in the machine's own zone. */
export function isToday(at: string, now: Date): boolean {
  const d = new Date(at);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** How Faro answered without asking you: an Always rule of yours, files the thread made, a default, an approval, a merge. */
export type DecisionHow = "rule" | "own" | "default" | "approve" | "merge";
export const DECISION_HOWS: readonly DecisionHow[] = ["rule", "own", "default", "approve", "merge"];

export type Decision = {
  agentId: string;
  title?: string | null;
  cwd?: string | null;
  /** The project's id, which Always rules are kept per. */
  proj?: string | null;
  /** What it answered: the command, or a few words for it. */
  what: string;
  how: DecisionHow;
  /** The Always rule's pattern, when `how` is "rule". */
  pattern?: string | null;
};

/** A decision as a log line. `rule` holds how, and for an Always rule its pattern: "rule:npm run *". */
export function decisionEvent(d: Decision, at: string): TalkEvent {
  const rule = d.how === "rule" && d.pattern ? `rule:${d.pattern}` : d.how;
  const e = cleanEvent({ at, kind: "decision", from: FARO, to: d.agentId, text: d.what, tn: d.title, rule, proj: d.proj, cwd: d.cwd });
  return e ?? { v: 1, at, kind: "decision", from: FARO, to: d.agentId, text: "", rule: d.how };
}

/** How a decision event was made, and the rule's pattern; null for any other event. */
export function decisionOf(e: TalkEvent): { how: DecisionHow; pattern: string | null } | null {
  if (e.kind !== "decision") return null;
  const [word, ...rest] = (e.rule ?? "").split(":");
  const how = (DECISION_HOWS as readonly string[]).includes(word ?? "") ? (word as DecisionHow) : "rule";
  return { how, pattern: how === "rule" && rest.length ? rest.join(":") : null };
}

/** The decisions Faro made for you, newest first. */
export function decisionsOf(events: readonly TalkEvent[]): TalkEvent[] {
  return events.filter((e) => e.kind === "decision").reverse();
}

// ── The graph (4.13) ──────────────────────────────────────────────────────────────────────────

export type GNode = { id: string; name: string; col: number; row: number; /** 0..1 across and down the canvas. */ x: number; y: number };
export type GEdge = { a: string; b: string; /** The messages on it, by number (1-based, in the order of the log). */ ks: number[] };

export const YOU = "you";
export const FARO = "faro";
const GRAPH_COLS_MAX = 4;
const r4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/** What a node is called: its latest name in the log, or "You" and "Faro". */
export function nodeName(id: string, events: readonly TalkEvent[], fallback?: (id: string) => string | null): string {
  if (id === YOU) return "You";
  if (id === FARO) return "Faro";
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.from === id && e.fn) return e.fn;
    if (e.to === id && e.tn) return e.tn;
  }
  return fallback?.(id) ?? id.slice(0, 7);
}

/**
 * The graph the log draws: a node for each side of each message, in columns by who reached whom
 * first (you, then who you spoke to, then who they spoke to), and one edge per direction carrying
 * its message numbers. The same log always gives the same picture.
 */
export function graphOf(events: readonly TalkEvent[], nameOf?: (id: string) => string | null): { nodes: GNode[]; edges: GEdge[]; cols: number } {
  const order: string[] = [];
  const depth = new Map<string, number>();
  const see = (id: string) => {
    if (!depth.has(id)) order.push(id);
  };
  events.forEach((e) => {
    see(e.from);
    if (!depth.has(e.from)) depth.set(e.from, e.from === YOU ? 0 : e.from === FARO ? 1 : 0);
    see(e.to);
    if (!depth.has(e.to)) depth.set(e.to, Math.min(GRAPH_COLS_MAX - 1, (depth.get(e.from) ?? 0) + 1));
  });
  const cols = Math.max(1, ...[...depth.values()].map((d) => d + 1));
  const perCol = new Map<number, string[]>();
  for (const id of order) perCol.set(depth.get(id)!, [...(perCol.get(depth.get(id)!) ?? []), id]);
  const nodes: GNode[] = order.map((id) => {
    const col = depth.get(id)!;
    const list = perCol.get(col)!;
    const row = list.indexOf(id);
    const x = r4(cols === 1 ? 0.5 : 0.08 + col * (0.84 / (cols - 1)));
    const y = r4(list.length === 1 ? 0.5 : 0.1 + row * (0.8 / (list.length - 1)));
    return { id, name: nodeName(id, events, nameOf), col, row, x, y };
  });
  const edges = new Map<string, GEdge>();
  events.forEach((e, k) => {
    const key = `${e.from}>${e.to}`;
    const edge = edges.get(key) ?? { a: e.from, b: e.to, ks: [] };
    edge.ks.push(k + 1);
    edges.set(key, edge);
  });
  return { nodes, edges: [...edges.values()], cols };
}

/** Which nodes have spoken or been spoken to by `step` messages, and which two the current one joins. */
export function liveAt(events: readonly TalkEvent[], step: number): { live: Set<string>; current: [string, string] | null } {
  const live = new Set<string>();
  for (const e of events.slice(0, Math.max(0, step))) {
    live.add(e.from);
    live.add(e.to);
  }
  const cur = step >= 1 && step <= events.length ? events[step - 1]! : null;
  return { live, current: cur ? [cur.from, cur.to] : null };
}

/** The node and the nodes it exchanged a message with: what hovering one keeps lit. */
export function neighbours(edges: readonly GEdge[], id: string): Set<string> {
  const out = new Set<string>([id]);
  for (const e of edges) if (e.a === id || e.b === id) out.add(e.a === id ? e.b : e.a);
  return out;
}

/** The step the keyboard or the slider lands on, kept inside 1..count. */
export const clampStep = (step: number, count: number): number => Math.max(count > 0 ? 1 : 0, Math.min(count, Math.round(step)));

const hhmm = (at: string): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
export const clockOf = hhmm;

/** A sequence diagram for Mermaid: the same log, the same diagram. */
export function mermaidOf(events: readonly TalkEvent[], nameOf: (id: string) => string): string {
  const ids: string[] = [];
  for (const e of events) for (const id of [e.from, e.to]) if (!ids.includes(id)) ids.push(id);
  const tag = new Map(ids.map((id, i) => [id, `p${i}`]));
  const safe = (s: string) => s.replace(/[;\r\n]+/g, " ").replace(/#/g, "no.").replace(/\s+/g, " ").trim();
  const lines = ["sequenceDiagram", ...ids.map((id) => `  participant ${tag.get(id)} as ${safe(nameOf(id).replace(/:/g, " "))}`)];
  for (const e of events) lines.push(`  ${tag.get(e.from)}->>${tag.get(e.to)}: ${hhmm(e.at)} ${safe(e.text)}`);
  return lines.join("\n");
}

// ── Linked cards (4.11) ───────────────────────────────────────────────────────────────────────

/** A task that starts when another thread finishes. Kept by the daemon until it starts or you unlink it. */
export type Link = {
  id: string;
  /** The thread it waits for. */
  after: string;
  prompt: string;
  /** Where it starts: the folder and workspace of the thread it waits for. */
  cwd: string;
  workspaceId: string;
  at: string;
};

export const LINK_MAX = 12;
export const LINK_PROMPT_MAX = 4000;

/** What to do when the thread a link waits for ends a turn. */
export function linkDue(o: { outcome: "completed" | "failed" | "canceled"; asks: boolean; waiting: boolean }): "start" | "wait" | "blocked" {
  if (o.outcome === "failed") return "blocked";
  if (o.outcome === "canceled" || o.asks || o.waiting) return "wait";
  return "start";
}

/** A thread's title from what it was asked: the first line, cut. */
export function titleFrom(prompt: string, max = 60): string {
  const line = prompt.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line || "Linked task";
}

// ── Two threads, the same files (4.12) ────────────────────────────────────────────────────────

export type Pair = { a: string; b: string; files: string[]; at: string; /** You asked them to coordinate. */ co: boolean };

export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Adds what an overlap found to the pairs: the same two threads share one entry, with every file they met on. */
export function notePair(pairs: readonly Pair[], hit: { a: string; b: string; files: readonly string[] }, at: string): Pair[] {
  const key = pairKey(hit.a, hit.b);
  const rest = pairs.filter((p) => pairKey(p.a, p.b) !== key);
  const old = pairs.find((p) => pairKey(p.a, p.b) === key);
  const files = [...new Set([...(old?.files ?? []), ...hit.files])].slice(0, 12);
  return [...rest, { a: hit.a, b: hit.b, files, at, co: old?.co ?? false }];
}

/** The pairs still worth showing: both threads alive and the last overlap inside the window. */
export function livePairs(pairs: readonly Pair[], alive: (id: string) => boolean, now: number, windowMs = 30 * 60_000): Pair[] {
  return pairs.filter((p) => alive(p.a) && alive(p.b) && now - Date.parse(p.at) <= windowMs);
}

// ── The last steps of a working thread (4.3) ──────────────────────────────────────────────────

export type TailKind = "read" | "edit" | "search" | "run" | "fetch" | "agent" | "plan" | "note";
export type TailLine = { at: string | null; kind: TailKind; text: string; state: "running" | "done" | "failed" };
type Item = { type?: string; status?: string; name?: string; text?: string; detail?: { type?: string; command?: string; filePath?: string; query?: string; url?: string; description?: string; label?: string; text?: string } };

const flat = (s: string | undefined, max: number): string => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const tail2 = (p: string | undefined): string => String(p ?? "").replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/");

function stepOf(item: Item): { kind: TailKind; text: string } | null {
  if (item.type !== "tool_call") return null;
  const d = item.detail ?? {};
  switch (d.type) {
    case "shell":
      return { kind: "run", text: flat(d.command, 90) };
    case "read":
      return { kind: "read", text: tail2(d.filePath) };
    case "edit":
    case "write":
      return { kind: "edit", text: tail2(d.filePath) };
    case "search":
      return { kind: "search", text: flat(d.query, 90) };
    case "fetch":
      return { kind: "fetch", text: flat(d.url, 90) };
    case "sub_agent":
      return { kind: "agent", text: flat(d.description, 90) };
    case "plan":
      return { kind: "plan", text: flat(d.text, 90) };
    default:
      return { kind: "note", text: flat(d.label ?? d.text ?? item.name, 90) };
  }
}

/**
 * The last `max` steps of this turn (what you said, then each tool it used, oldest first) with the
 * time of each. Faro's own cards in the timeline are not the agent's work and are left out. The
 * text is cut and secrets are masked by the caller before it leaves the daemon.
 */
export function transcriptOf(entries: ReadonlyArray<{ item: unknown; timestamp?: string }>, max = 8): { ask: string | null; lines: TailLine[] } {
  const own = entries.filter((e) => e.item && typeof e.item === "object" && (e.item as Item).type !== "plugin");
  let from = 0;
  for (let i = own.length - 1; i >= 0; i--) {
    if ((own[i]!.item as Item).type === "user_message") {
      from = i;
      break;
    }
  }
  const turn = own.slice(from);
  const ask = (turn[0]?.item as Item | undefined)?.type === "user_message" ? flat((turn[0]!.item as Item).text, 140) || null : null;
  const lines: TailLine[] = [];
  for (const e of turn) {
    const item = e.item as Item;
    const s = stepOf(item);
    if (!s || !s.text) continue;
    lines.push({ at: e.timestamp ?? null, kind: s.kind, text: s.text, state: item.status === "running" ? "running" : item.status === "failed" ? "failed" : "done" });
  }
  return { ask, lines: lines.slice(-Math.max(1, max)) };
}
