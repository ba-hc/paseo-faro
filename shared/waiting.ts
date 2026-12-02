import type { AlertType, Risk, RiskNote, Wake } from "./interrupt";
import { LEGS, isLeg, type Verdict } from "./taint";

/**
 * Set on an agent while it waits on you mid-turn: a permission, a plan approval or a question.
 * Paseo shows plugin clients no pending permissions, so the server mirrors them here.
 */
export const WAITING_META = "faro.waiting";

export type WaitingKind = "plan" | "question" | "permission";

/**
 * What the server worked out about the open request, so a card can show what it runs and answer
 * it in place. Absent on marks an older Faro wrote; the card then sends you to the chat.
 */
export type WaitingDetail = {
  /** The request's id, to answer it. */
  id?: string;
  /** "destructive" when the command can't be undone. */
  type?: AlertType;
  /** The shell line, secrets masked, at most 600 characters. */
  command?: string;
  /** The file an edit or write touches. */
  file?: string;
  risk?: Risk;
  notes?: RiskNote[];
  /** The rule "Always…" would add for exactly this, and how many requests it matched this week. */
  exact?: string;
  exactN?: number;
  /** The broader rule ("npm run *"), when one is worth offering. */
  broad?: string;
  broadN?: number;
  /** The tool's own name ("Bash", "Edit"). */
  tool?: string;
  /**
   * Rule of Two: this request would be the third leg (untrusted content, a secret, a way to send data
   * out) after the other two. Faro answers it for nobody, and it is allowed only with the hold.
   * Absent on a mark an older Faro wrote.
   */
  taint?: Verdict;
};

/** `at` is when the wait began; writing metadata moves the agent's own timestamps. `v`: schema version. */
export type Waiting = { kind: WaitingKind; title?: string; at?: string; v?: 1 } & WaitingDetail;

export const WAITING_LABEL: Record<WaitingKind, string> = { plan: "Plan approval", question: "Question", permission: "Permission" };

/** Paseo's request kinds folded into the three that matter to a person. */
export function waitingKind(kind: string | null | undefined): WaitingKind {
  return kind === "plan" ? "plan" : kind === "question" ? "question" : "permission";
}

const RANK: Record<WaitingKind, number> = { plan: 0, question: 1, permission: 2 };
const TITLE_MAX = 120;

/** The request to show when several are open: a plan, then a question, then a tool. */
export function pickRequest<R extends { kind?: string | null }>(requests: readonly R[]): R | null {
  if (!requests.length) return null;
  return [...requests].sort((a, b) => RANK[waitingKind(a.kind)] - RANK[waitingKind(b.kind)])[0]!;
}

/** The wait to show when several are open: a plan, then a question, then a tool. */
export function pickWaiting(requests: ReadonlyArray<{ kind?: string | null; title?: string | null }>): Waiting | null {
  const best = pickRequest(requests);
  if (!best) return null;
  const title = best.title?.trim().replace(/\s+/g, " ");
  const kind = waitingKind(best.kind);
  if (!title) return { kind };
  return { kind, title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title };
}

const TYPES = new Set(["destructive", "permission", "plan", "question", "failure", "limit", "finished"]);
const RISKS = new Set(["read", "write", "destructive"]);
const TONES = new Set(["info", "warn", "bad", "ok"]);
const str = (v: unknown, max = 600): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);

function readNotes(v: unknown): RiskNote[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RiskNote[] = [];
  for (const n of v.slice(0, 8)) {
    if (!n || typeof n !== "object") continue;
    const { text, tone, vars } = n as { text?: unknown; tone?: unknown; vars?: unknown };
    if (typeof text !== "string" || !TONES.has(tone as string)) continue;
    const clean = vars && typeof vars === "object" ? Object.fromEntries(Object.entries(vars as Record<string, unknown>).filter(([, x]) => typeof x === "string")) : undefined;
    out.push({ text: text.slice(0, 200), tone: tone as RiskNote["tone"], ...(clean && Object.keys(clean).length ? { vars: clean as Record<string, string> } : {}) });
  }
  return out.length ? out : undefined;
}

/** The Rule of Two verdict on a mark, or nothing for anything that isn't two legs, a third, and a line for each. */
function readLeak(v: unknown): Verdict | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as { legs?: unknown; third?: unknown; why?: unknown };
  if (!Array.isArray(r.legs) || !isLeg(r.third) || !Array.isArray(r.why)) return undefined;
  const legs = r.legs.filter(isLeg);
  if (legs.length !== 2 || legs.includes(r.third) || LEGS.some((l) => l !== r.third && !legs.includes(l))) return undefined;
  const why = r.why.map((w) => (typeof w === "string" ? w.slice(0, 200) : ""));
  return why.length === 3 ? { legs, third: r.third, why } : undefined;
}

export function readWaiting(metadata: Readonly<Record<string, unknown>> | null | undefined): Waiting | null {
  const raw = metadata?.[WAITING_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const { kind, title, at } = r;
  if (kind !== "plan" && kind !== "question" && kind !== "permission") return null;
  const detail: WaitingDetail = {
    id: str(r.id, 200),
    type: TYPES.has(r.type as string) ? (r.type as AlertType) : undefined,
    command: str(r.command),
    file: str(r.file, 400),
    risk: RISKS.has(r.risk as string) ? (r.risk as Risk) : undefined,
    notes: readNotes(r.notes),
    exact: str(r.exact, 400),
    exactN: num(r.exactN),
    broad: str(r.broad, 400),
    broadN: num(r.broadN),
    tool: str(r.tool, 80),
    taint: readLeak(r.taint),
  };
  return {
    kind,
    ...(typeof title === "string" && title ? { title } : {}),
    ...(typeof at === "string" && at ? { at } : {}),
    ...Object.fromEntries(Object.entries(detail).filter(([, v]) => v !== undefined)),
  };
}

// ── Snooze ────────────────────────────────────────────────────────────────────────────────────

/** Set on an agent you snoozed: it leaves the inbox until it wakes. */
export const SNOOZE_META = "faro.snooze";
/** `at`: when you snoozed it. */
export type Snooze = { wake: Wake; at: string; v?: 1 };

export function readWake(v: unknown): Wake | null {
  if (!v || typeof v !== "object") return null;
  const w = v as { kind?: unknown; at?: unknown; pr?: unknown };
  if (w.kind === "time" && typeof w.at === "string" && !Number.isNaN(Date.parse(w.at))) return { kind: "time", at: w.at };
  if (w.kind === "turn" || w.kind === "back") return { kind: w.kind };
  if (w.kind === "merge" && typeof w.pr === "number" && w.pr > 0) return { kind: "merge", pr: Math.floor(w.pr) };
  if (w.kind === "checks") return { kind: "checks", pr: typeof w.pr === "number" && w.pr > 0 ? Math.floor(w.pr) : null };
  return null;
}

export function readSnooze(metadata: Readonly<Record<string, unknown>> | null | undefined): Snooze | null {
  const raw = metadata?.[SNOOZE_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { wake?: unknown; at?: unknown };
  const wake = readWake(r.wake);
  if (!wake || typeof r.at !== "string") return null;
  return { wake, at: r.at };
}

// ── Allowed without asking ────────────────────────────────────────────────────────────────────

/** The last request Faro answered for you, and why: a rule of yours, or files the thread made. */
export const AUTO_META = "faro.auto";
export type AutoAllowed = { what: string; why: "rule" | "own"; rule?: string; at: string; n: number };

export function readAuto(metadata: Readonly<Record<string, unknown>> | null | undefined): AutoAllowed | null {
  const raw = metadata?.[AUTO_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.what !== "string" || (r.why !== "rule" && r.why !== "own") || typeof r.at !== "string") return null;
  return { what: r.what.slice(0, 200), why: r.why, ...(typeof r.rule === "string" ? { rule: r.rule.slice(0, 400) } : {}), at: r.at, n: num(r.n) ?? 1 };
}

/** Same wait, whenever it began. */
export const sameWaiting = (a: Waiting | null, b: Waiting | null) => a?.kind === b?.kind && a?.title === b?.title;

// ── Failed ────────────────────────────────────────────────────────────────────────────────────

/** The error a top-level turn ended on (secrets masked), until the next turn starts. */
export const FAILED_META = "faro.failed";
export type Failed = { message: string; at: string };

export function readFailed(metadata: Readonly<Record<string, unknown>> | null | undefined): Failed | null {
  const raw = metadata?.[FAILED_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { message?: unknown; at?: unknown };
  return typeof r.message === "string" && typeof r.at === "string" ? { message: r.message.slice(0, 600), at: r.at } : null;
}
