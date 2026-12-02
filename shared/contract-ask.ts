/**
 * Questions that don't block. An agent that is unsure states the default it assumes and keeps
 * working; the questions wait on your agent's metadata (`faro.ask`) for you to answer, and when
 * the time you chose runs out the defaults stand, except before anything that can't be undone.
 *
 * A set holds up to five questions of four kinds: pick one, pick any, put in order, edit a draft.
 * A taste call ("your call") has no default: it never goes ahead without you.
 */
import { stopsBefore, type AskKind } from "./recap";

export const ASK_META = "faro.ask";
/** A default about to be taken: `{ at, until, letter?, set? }`. Written by the daemon; the clock on the card reads it. */
export const ASK_TIMER_META = "faro.ask.timer";
/** What was decided on a taste call, `{ at, before }`: whether you chose before or after seeing the agent's lean. */
export const ASK_DECIDED_META = "faro.ask.decided";

export const ASK_MAX = 5;
export const ASK_OPTIONS_MAX = 8;

export type SoftOption = { name: string; detail?: string; /** A taste call: what each option costs. */ but?: string };
export type SoftValue = number | number[] | string | null;

export type SoftQuestion = {
  k: AskKind;
  h: string;
  /** Why it asks. */
  why?: string;
  opts?: SoftOption[];
  /** What stands if you don't answer: an option, some options, an order, or the draft's text. Absent on a taste call. */
  def?: number | number[] | string;
  /** Your call: no default, and the agent's lean stays hidden until asked. */
  taste?: boolean;
  /** The option the agent leans to on a taste call, and why. */
  lean?: { index: number; why?: string };
};

export type SoftSet = {
  v: 1;
  /** When it was asked. The card of this set is live while this is the agent's current set. */
  at: string;
  st: "open" | "ans" | "def";
  qs: SoftQuestion[];
  /** Your answers, by question; null means not touched. */
  vals: SoftValue[];
  /** Whether the agent waits for you (true) or went on with the defaults (false). */
  waits: boolean;
  /** When the defaults take over, if they will. */
  until: string | null;
  /** When it closed. */
  closedAt?: string;
};

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const intIn = (v: unknown, count: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < count ? v : null);

function cleanOrder(v: unknown, count: number): number[] | null {
  if (!Array.isArray(v)) return null;
  const seen = new Set<number>();
  for (const x of v) {
    const n = intIn(x, count);
    if (n !== null) seen.add(n);
  }
  // A partial order is completed with what is missing, in listed order.
  const out = [...seen];
  for (let i = 0; i < count; i++) if (!seen.has(i)) out.push(i);
  return out;
}

/** The questions an agent sent, cleaned. Never trusts a field; drops what can't be answered. */
export function readQuestions(raw: unknown): SoftQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: SoftQuestion[] = [];
  for (const item of raw.slice(0, ASK_MAX * 2)) {
    if (out.length >= ASK_MAX) break;
    const o = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const k: AskKind = o.k === "many" || o.k === "rank" || o.k === "draft" ? o.k : "one";
    const h = str(o.h, 140);
    if (!h) continue;
    const opts = (Array.isArray(o.opts) ? o.opts : [])
      .slice(0, ASK_OPTIONS_MAX)
      .map((x): SoftOption | null => {
        const p = (x && typeof x === "object" ? x : typeof x === "string" ? { name: x } : {}) as Record<string, unknown>;
        const name = str(p.name, 90);
        return name ? { name, ...(str(p.detail, 160) ? { detail: str(p.detail, 160) } : {}), ...(str(p.but, 180) ? { but: str(p.but, 180) } : {}) } : null;
      })
      .filter((x): x is SoftOption => !!x);
    if (k !== "draft" && opts.length < 2) continue;
    const taste = o.taste === true && k === "one";
    let def: SoftQuestion["def"];
    if (!taste) {
      if (k === "one") def = intIn(o.def, opts.length) ?? 0;
      else if (k === "many") def = Array.isArray(o.def) ? [...new Set(o.def.map((x) => intIn(x, opts.length)).filter((x): x is number => x !== null))].sort((a, b) => a - b) : [];
      else if (k === "rank") def = cleanOrder(o.def, opts.length) ?? opts.map((_, i) => i);
      else def = str(o.def, 600);
    }
    const leanRaw = o.lean && typeof o.lean === "object" ? (o.lean as Record<string, unknown>) : null;
    const lean = taste && leanRaw && intIn(leanRaw.index, opts.length) !== null ? { index: leanRaw.index as number, ...(str(leanRaw.why, 240) ? { why: str(leanRaw.why, 240) } : {}) } : undefined;
    out.push({ k, h, ...(str(o.why, 240) ? { why: str(o.why, 240) } : {}), ...(k !== "draft" ? { opts } : {}), ...(def !== undefined ? { def } : {}), ...(taste ? { taste: true } : {}), ...(lean ? { lean } : {}) });
  }
  return out;
}

export function newSet(qs: readonly SoftQuestion[], opts: { waits: boolean; afterMin: number; now?: number }): SoftSet {
  const now = opts.now ?? Date.now();
  return {
    v: 1,
    at: new Date(now).toISOString(),
    st: "open",
    qs: [...qs],
    vals: qs.map(() => null),
    waits: opts.waits,
    until: !opts.waits && opts.afterMin > 0 ? new Date(now + opts.afterMin * 60_000).toISOString() : null,
  };
}

export function readSet(metadata: Readonly<Record<string, unknown>> | null | undefined): SoftSet | null {
  const raw = metadata?.[ASK_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const qs = readQuestions(r.qs);
  if (!qs.length || typeof r.at !== "string") return null;
  const valsIn = Array.isArray(r.vals) ? r.vals : [];
  const vals = qs.map((q, i): SoftValue => {
    const v = valsIn[i];
    if (q.k === "one") return intIn(v, q.opts?.length ?? 0);
    if (q.k === "many") return Array.isArray(v) ? [...new Set(v.map((x) => intIn(x, q.opts?.length ?? 0)).filter((x): x is number => x !== null))].sort((a, b) => a - b) : null;
    if (q.k === "rank") return cleanOrder(v, q.opts?.length ?? 0) && Array.isArray(v) ? cleanOrder(v, q.opts?.length ?? 0) : null;
    return typeof v === "string" ? v.slice(0, 600) : null;
  });
  return {
    v: 1,
    at: r.at,
    st: r.st === "ans" || r.st === "def" ? r.st : "open",
    qs,
    vals,
    waits: r.waits === true,
    until: typeof r.until === "string" ? r.until : null,
    ...(typeof r.closedAt === "string" ? { closedAt: r.closedAt } : {}),
  };
}

/** What stands for question `i` right now: your answer, else its default; null for a taste call you haven't made. */
export function valueOf(set: SoftSet, i: number): SoftValue {
  const v = set.vals[i];
  if (v !== null && v !== undefined) return v;
  const q = set.qs[i];
  if (!q || q.taste) return null;
  return q.def ?? null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Did you change question `i` from its default? A draft you didn't touch, or put back, is unchanged. */
export function changed(set: SoftSet, i: number): boolean {
  const v = set.vals[i];
  const q = set.qs[i];
  if (v === null || v === undefined || !q) return false;
  if (q.taste) return true;
  return !same(v, q.def);
}

export const changedCount = (set: SoftSet): number => set.qs.reduce((n, _, i) => n + (changed(set, i) ? 1 : 0), 0);

/** Taste calls you haven't made: nothing goes ahead on them. */
export const tasteOpen = (set: SoftSet): number[] => set.qs.flatMap((q, i) => (q.taste && (set.vals[i] === null || set.vals[i] === undefined) ? [i] : []));

/** One question's answer as a line for the agent. */
export function lineFor(q: SoftQuestion, v: SoftValue): string {
  const name = (i: number) => q.opts?.[i]?.name ?? `option ${i + 1}`;
  if (v === null) return q.taste ? "no answer yet: it is the user's call, don't decide it" : "no answer";
  if (q.k === "one" && typeof v === "number") return name(v);
  if (q.k === "many" && Array.isArray(v)) return v.length ? v.map(name).join(", ") : "none of them";
  if (q.k === "rank" && Array.isArray(v)) return v.map(name).join(" > ");
  if (q.k === "draft" && typeof v === "string") return v ? `use this: ${v}` : "keep the draft as it is";
  return "no answer";
}

/**
 * What the agent is told when the questions close. `how` says who closed them: you, or the clock
 * running out. Taste calls still open are named, so the agent works around them instead of choosing.
 */
export function closingMessage(set: SoftSet, how: "ans" | "def", changed = false): string {
  const open = tasteOpen(set);
  const lines = set.qs.map((q, i) => `${i + 1}. ${q.h}: ${lineFor(q, valueOf(set, i))}`);
  return [
    how === "ans" ? (changed ? "The user changed their answers. These are the ones that stand now:" : "The user answered your questions:") : "The user didn't answer in time, so your defaults stand:",
    ...lines,
    ...(open.length ? [`Still the user's call, don't decide: ${open.map((i) => set.qs[i]!.h).join("; ")}. Work on something else until they answer.`] : []),
    "Carry on from where you were.",
  ].join("\n");
}

/** Whether the defaults may be taken on their own: never before something irreversible, never on a taste call. */
export function mayDefault(set: SoftSet): boolean {
  if (set.st !== "open" || tasteOpen(set).length) return false;
  return !stopsBefore(set.qs.map((q) => [q.h, q.why ?? "", ...(q.opts?.map((o) => `${o.name} ${o.detail ?? ""}`) ?? [])].join(" ")).join(" "));
}

/** Seconds until `until`, from `now`, never below zero; null without a deadline. */
export function secondsLeft(until: string | null | undefined, now: number): number | null {
  if (!until) return null;
  const t = Date.parse(until);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now) / 1000)) : null;
}

/** 252 → "4:12". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type AskTimer = { at: string; until: string; letter?: string; set?: boolean };

export function readTimer(metadata: Readonly<Record<string, unknown>> | null | undefined): AskTimer | null {
  const raw = metadata?.[ASK_TIMER_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== "string" || typeof r.until !== "string" || !Number.isFinite(Date.parse(r.until))) return null;
  return { at: r.at, until: r.until, ...(typeof r.letter === "string" ? { letter: r.letter } : {}), ...(r.set === true ? { set: true } : {}) };
}

/** The setting "Use the default after": minutes, 0 for never. Only 2, 5 and 0 are offered; anything else is read as the nearest. */
export function afterMinutes(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value <= 3 ? 2 : 5;
}

/** Sort a "many" answer into listed order; toggle one option. */
export function toggle(values: readonly number[], i: number): number[] {
  return values.includes(i) ? values.filter((x) => x !== i) : [...values, i].sort((a, b) => a - b);
}

/** Move the item at `from` to `to` in an order; out of range leaves it as it was. */
export function reorder(order: readonly number[], from: number, to: number): number[] {
  if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return [...order];
  const next = [...order];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x!);
  return next;
}

/** How many questions this agent has open without waiting on you: the sidebar's tag, and Mission's. */
export function openCount(metadata: Readonly<Record<string, unknown>> | null | undefined): number {
  const set = readSet(metadata);
  return set && set.st === "open" ? set.qs.length : 0;
}
