/**
 * "Breaks together" (1.14), the part without git or a shell. The radar finds branches that clash in
 * the text; the worst merge is the one git does without a word and that still fails: each branch
 * passes its check, the two merge cleanly, and the merged files fail (one renamed a function the
 * other started calling). The daemon builds that merge in a throwaway copy and runs the project's
 * check there (`server/together.ts`); this file decides what the runs mean, who may be blamed, what
 * the note to the two agents says, and which pairs a tap tries. Pure, so the daemon, the screens and
 * the tests share one answer.
 */
import { failureExcerpt } from "./clean";
import { checkMissing, gate, type Gated, type Probe, type RunRecord } from "./lab";
import { sideName, type TellSide } from "./radar";
import { redactSecrets } from "./redact";

// ── What a check can say about two branches that merge cleanly ─────────────────────────────────

/**
 * breaks: the merge is clean and each side passes alone, but the merged files fail. fails-alone: a
 * side fails by itself, so the merge isn't what breaks it. passes: nothing broke. not-checked: Faro
 * could not say, and `code` says why.
 */
export type TogetherVerdict = "breaks" | "fails-alone" | "passes" | "not-checked";

export type NotChecked = "no-check" | "git-old" | "timed-out" | "busy" | "flaky" | "no-start" | "side-no-start" | "side-timed-out" | "side-flaky" | "copy" | "merge" | "conflict" | "stopped";

/** Why a pair was not checked, in English; the screen translates it. `{name}` is the side it was about. */
export const NOT_CHECKED: Readonly<Record<NotChecked, string>> = {
  "no-check": "There is no check to run here.",
  "git-old": "Needs git 2.38 or newer.",
  "timed-out": "The check ran past its time limit.",
  busy: "The lab is busy right now. Try again when it finishes.",
  flaky: "The check gave different answers on two runs of the same files, so it can't say.",
  "no-start": "The check doesn't start in a copy: a script or tool it needs isn't there.",
  "side-no-start": "The check doesn't start on “{name}” alone, so it can't say who breaks it.",
  "side-timed-out": "The check ran past its time limit on “{name}” alone.",
  "side-flaky": "The check gave different answers on “{name}” alone, so it can't say.",
  copy: "Couldn't make a copy to run the check in.",
  merge: "git couldn't build the merge.",
  conflict: "The two don't merge cleanly any more.",
  stopped: "Faro is restarting.",
};

export type TogetherResult = {
  verdict: TogetherVerdict;
  /** fails-alone: which side fails by itself. A not-checked result about one side (`side-*`): that side. */
  side: "a" | "b" | "both" | null;
  /** The reason for `not-checked`. */
  code: NotChecked | null;
  /** The first line of what went wrong when a copy or the merge couldn't be made, as the daemon saw it. */
  detail: string;
  /** The check that ran. */
  command: string;
  /** The end of the failing run: at most 120 lines, secrets masked. Empty when nothing failed. */
  tail: string;
  /** When it was checked, ISO. */
  at: string;
  /** How many times the check ran for this answer (a side already in the run log is not run again). */
  runs: number;
};

/** One key for the two states a result is about: the same two commits are the same answer. */
export const shaKey = (aSha: string, bSha: string): string => `${aSha}:${bSha}`;

// ── Deciding from the runs ─────────────────────────────────────────────────────────────────────

/**
 * What Faro's own run log already says about these exact files and this command. A run in a
 * throwaway copy outranks a run in your folder (the copy lacks your ignored files, so it is the
 * stricter of the two); runs that disagree say the check flips, which settles nothing.
 */
export function knownRun(runs: readonly RunRecord[], tree: string, command: string): "pass" | "fail" | null {
  const same = runs.filter((r) => r.tree === tree && r.command === command);
  const lab = same.filter((r) => r.lab);
  const use = lab.length ? lab : same;
  if (!use.length) return null;
  const passed = use.filter((r) => r.ok).length;
  return passed === use.length ? "pass" : passed === 0 ? "fail" : null;
}

/** One side's check run alone. `known`: it came from the run log, so nothing ran and there is no output. */
export type Alone = { ok: boolean; timedOut: boolean; flaky: boolean; output: string; code: number | null; known: boolean };

export type Judged = { verdict: TogetherVerdict; side: "a" | "b" | "both" | null; code: NotChecked | null; /** The run whose output explains it. */ output: string };

const notChecked = (code: NotChecked, side: "a" | "b" | null = null): Judged => ({ verdict: "not-checked", side, code, output: "" });

/** The run of a side that can't be trusted to say it passed or failed. */
const unsure = (r: Alone): boolean => r.timedOut || r.flaky || (!r.ok && !r.known && checkMissing({ output: r.output, code: r.code }));

/**
 * The merged files first. A pass ends it. A failure is run twice (a check that flips says nothing),
 * and only then is each side run alone, so the blame is honest: both sides pass alone and the merge
 * fails (breaks), or a side fails by itself (the merge isn't the cause), or something kept Faro from
 * saying. `merged` and `alone` are the caller's runs; each side is asked only when the merge failed.
 */
export async function judge(io: { merged: () => Promise<Gated>; alone: (side: "a" | "b") => Promise<Alone> }): Promise<Judged> {
  const m = await io.merged();
  if (m.timedOut) return notChecked("timed-out");
  if (m.ok) return { verdict: "passes", side: null, code: null, output: "" };
  if (m.flaky) return notChecked("flaky");
  // A script the merge needs that isn't in the copy fails every run, whoever is to blame.
  if (checkMissing(m.first)) return notChecked("no-start");
  const a = await io.alone("a");
  const b = await io.alone("b");
  const fails = (r: Alone) => !r.ok && !unsure(r);
  const failing = fails(a) && fails(b) ? "both" : fails(a) ? "a" : fails(b) ? "b" : null;
  // One side failing by itself is an answer whatever happened to the other.
  if (failing) {
    const own = failing === "both" || failing === "a" ? a : b;
    return { verdict: "fails-alone", side: failing, code: null, output: own.output || m.first.output };
  }
  for (const [side, r] of [["a", a], ["b", b]] as const) {
    if (r.timedOut) return notChecked("side-timed-out", side);
    if (r.flaky) return notChecked("side-flaky", side);
    if (unsure(r)) return notChecked("side-no-start", side);
  }
  return { verdict: "breaks", side: null, code: null, output: m.first.output };
}

/** A run as the shared gate wants it. */
export const probeOf = (r: { ok: boolean; timedOut: boolean; ms: number; output: string; code: number | null }): Probe => ({ ok: r.ok, timedOut: r.timedOut, ms: r.ms, output: r.output, code: r.code });

/** Runs once; a failure is run again, so a check that flips is told from one that fails. */
export const confirmed = (run: () => Promise<Probe>): Promise<Gated> => gate(run, (first) => !first.ok);

// ── The failing output ─────────────────────────────────────────────────────────────────────────

export const TAIL_LINES = 120;
export const TAIL_CHARS = 4000;
const TAIL_LINE = 300;

/** What failed, for the card and for the note: the lines that matter, at most 120 of them, secrets masked. */
export function failingTail(output: string): string {
  const lines = redactSecrets(failureExcerpt(output, TAIL_CHARS))
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (l.length > TAIL_LINE ? `${l.slice(0, TAIL_LINE)}…` : l.trimEnd()));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const kept = lines.length > TAIL_LINES ? [`… ${lines.length - TAIL_LINES} earlier lines not shown.`, ...lines.slice(-TAIL_LINES)] : lines;
  const text = kept.join("\n");
  return text.length > TAIL_CHARS ? `…\n${text.slice(-(TAIL_CHARS - 2))}` : text;
}

/** The last `n` lines of a tail, for a card that opens to a few lines rather than a hundred. */
export function lastLines(text: string, n = 16): string {
  const lines = text.split("\n");
  return lines.length > n ? [`… ${lines.length - n} earlier lines`, ...lines.slice(-n)].join("\n") : text;
}

// ── Which pairs a tap tries ────────────────────────────────────────────────────────────────────

/** The other workspaces tried for one workspace: the most recently active that merge cleanly with it. */
export const TOGETHER_OTHERS = 3;

type Pickable = { a: { key: string; main: boolean }; b: { key: string; main: boolean }; aAt: number; bAt: number };

/**
 * The pairs that "Check together" tries for the workspace `key`: the default branch if it merges
 * cleanly with it, then up to three other workspaces, the most recently active first. Every pair is
 * a clean merge of two sides that both changed something (that is what the radar hands over).
 */
export function pickFor<T extends Pickable>(items: readonly T[], key: string): T[] {
  const other = (i: T) => (i.a.key === key ? { main: i.b.main, at: i.bAt, key: i.b.key } : { main: i.a.main, at: i.aAt, key: i.a.key });
  const mine = items.filter((i) => i.a.key === key || i.b.key === key);
  const main = mine.filter((i) => other(i).main);
  const rest = mine
    .filter((i) => !other(i).main)
    .sort((p, q) => other(q).at - other(p).at || other(p).key.localeCompare(other(q).key))
    .slice(0, TOGETHER_OTHERS);
  return [...main, ...rest];
}

/** A pair a tap should check: idle, with no answer for these files (or one that said nothing). */
export function needsCheck(i: { state: "idle" | "queued" | "running"; stale: boolean; result: { verdict: TogetherVerdict } | null }): boolean {
  return i.state === "idle" && (!i.result || i.stale || i.result.verdict === "not-checked");
}

// ── The note two agents get ────────────────────────────────────────────────────────────────────

/**
 * What an agent is told when its branch merges cleanly with another and the check fails on the
 * merged files. `tail` is the failing output, already cut to 120 lines and masked. Plain text: it is
 * the agent's next message, and nothing in it asks for a push or a merge.
 */
export function togetherTell(input: { other: TellSide; command: string; tail: string }): string {
  const { other, command, tail } = input;
  const named = sideName(other);
  const head = other.main
    ? `Faro's collision radar: your branch merges cleanly with main as it is now, but \`${command}\` fails on the merged files.`
    : `Faro's collision radar: your branch merges cleanly with ${named}, but \`${command}\` fails on the merged files. Nothing is wrong yet: this is a heads-up.`;
  const why = `Faro built that merge in a throwaway copy and ran the check there. The check passes on each side alone, so the failure comes from the two changes meeting: something one changed that the other still relies on, such as a rename, a new signature or a moved file.`;
  const ask = other.main
    ? "Adapt your change so it fits main, then run the check on the result. Don't push because of this note."
    : "Keep your change compatible with it, or tell me who should change what. Don't merge, rebase or push because of this note.";
  return [head, "", why, ...(tail.trim() ? ["", `The end of the failing output (cut to ${TAIL_LINES} lines):`, "```text", tail.replace(/```/g, "ʼʼʼ"), "```"] : []), "", ask].join("\n");
}

// ── What is kept across a restart ──────────────────────────────────────────────────────────────

/** Results kept across a restart: the newest few, by the two commits they are about. */
export const KEEP_RESULTS = 20;

export type Kept = { id: string; key: string; result: TogetherResult };

const VERDICTS = new Set<string>(["breaks", "fails-alone", "passes", "not-checked"]);
const SIDES = new Set<string>(["a", "b", "both"]);

/** The kept results, tolerating anything (an older Faro kept none). */
export function readKept(value: unknown): Kept[] {
  const list = value && typeof value === "object" && !Array.isArray(value) ? (value as { list?: unknown }).list : null;
  if (!Array.isArray(list)) return [];
  const out: Kept[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const v = raw as Record<string, unknown>;
    const r = v.result as Record<string, unknown> | undefined;
    if (typeof v.id !== "string" || typeof v.key !== "string" || !r || typeof r.verdict !== "string" || !VERDICTS.has(r.verdict)) continue;
    // `in` would also accept "toString" and every other Object.prototype name.
    const code = typeof r.code === "string" && Object.hasOwn(NOT_CHECKED, r.code) ? (r.code as NotChecked) : null;
    out.push({
      id: v.id.slice(0, 600),
      key: v.key.slice(0, 200),
      result: {
        verdict: r.verdict as TogetherVerdict,
        side: typeof r.side === "string" && SIDES.has(r.side) ? (r.side as "a" | "b" | "both") : null,
        code,
        detail: typeof r.detail === "string" ? r.detail.slice(0, 300) : "",
        command: typeof r.command === "string" ? r.command.slice(0, 300) : "",
        tail: typeof r.tail === "string" ? r.tail.slice(-TAIL_CHARS) : "",
        at: typeof r.at === "string" ? r.at.slice(0, 40) : "",
        runs: typeof r.runs === "number" && r.runs >= 0 ? r.runs : 0,
      },
    });
  }
  return out.slice(-KEEP_RESULTS);
}
