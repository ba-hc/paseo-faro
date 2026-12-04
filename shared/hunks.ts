/**
 * Keep or Undo per change inside a diff. A change is a run of added and removed lines; each gets a
 * key from its own text, so a decision follows the change when the agent edits other parts of the
 * file and lapses when the change itself is rewritten. Undo travels as a note with your next
 * review message (nothing is reverted on the host); Keep marks it decided. Pure.
 */

export type HunkLine = { text: string; kind: "add" | "del" | "ctx" | "hunk" | "meta"; oldNo: number | null; newNo: number | null };

export type ChangeHunk = {
  /** 1-based, in the order they appear in the file. */
  n: number;
  /** Indexes of its first and last line in the diff's lines. */
  from: number;
  to: number;
  plus: number;
  minus: number;
  key: string;
  /** The first changed line, trimmed: how the note says which change it means. */
  first: string;
  newNo: number | null;
  oldNo: number | null;
  /** The changed lines with their +/- markers, for the note. */
  excerpt: string;
};

/** A path as one key on every platform: `.\src\a.ts` and `src/a.ts` are the same change. */
const slashPath = (path: string): string => path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");

/** A short, stable hash (djb2, base 36) of a change's text. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The runs of changed lines in a diff, in order. */
export function changeHunks(path: string, lines: readonly HunkLine[]): ChangeHunk[] {
  const out: ChangeHunk[] = [];
  let run: { from: number; to: number; lines: HunkLine[] } | null = null;
  const close = () => {
    if (!run) return;
    const plus = run.lines.filter((l) => l.kind === "add").length;
    const minus = run.lines.length - plus;
    const body = run.lines.map((l) => l.text).join("\n");
    const first = (run.lines[0]!.text.slice(1).trim() || "(blank line)").slice(0, 60);
    const at = run.lines.find((l) => l.kind === "add") ?? run.lines[0]!;
    out.push({
      n: out.length + 1,
      from: run.from,
      to: run.to,
      plus,
      minus,
      key: `${slashPath(path)}|${hash(body)}`,
      first,
      newNo: at.newNo,
      oldNo: at.oldNo,
      excerpt: body.length > 900 ? `${body.slice(0, 900)}\n…` : body,
    });
    run = null;
  };
  lines.forEach((l, i) => {
    if (l.kind === "add" || l.kind === "del") {
      if (!run) run = { from: i, to: i, lines: [] };
      run.to = i;
      run.lines.push(l);
    } else close();
  });
  close();
  return out;
}

/** What the note says: independent of the change's number, so it still matches when others above it come and go. */
export const undoText = (first: string): string => `Undo this change here (${first}) and don't bring it back.`;

export type HunkNote = { path: string; line: number | null; side: "new" | "old"; excerpt: string; note: string };

/** The review note an Undo adds. It rides along with Send review. */
export function undoNote(path: string, h: ChangeHunk): HunkNote {
  return { path: slashPath(path), line: h.newNo ?? h.oldNo, side: h.newNo !== null ? "new" : "old", excerpt: h.excerpt, note: undoText(h.first) };
}

export type HunkDecision = "keep" | "sent";
export type HunkState = "pending" | "keep" | "queued" | "sent";

/**
 * Where a change stands: pending; kept; Undo queued (its note is waiting in the review); Undo sent
 * (the review went). A note you removed from the review puts it back to pending.
 */
export function hunkStateOf(h: ChangeHunk, path: string, notes: ReadonlyArray<{ path: string; note: string }>, decisions: Readonly<Record<string, HunkDecision | undefined>>): HunkState {
  if (decisions[h.key] === "sent") return "sent";
  const here = slashPath(path);
  if (notes.some((n) => slashPath(n.path) === here && n.note === undoText(h.first))) return "queued";
  return decisions[h.key] === "keep" ? "keep" : "pending";
}

/** Every change decided one way or the other: the file counts as viewed. A diff with no changes isn't "decided". */
export const allDecided = (states: readonly HunkState[]): boolean => states.length > 0 && states.every((s) => s !== "pending");

/** After a review is sent: each queued Undo becomes "sent", so it stays decided once its note is gone. */
export function afterSend(decisions: Readonly<Record<string, HunkDecision | undefined>>, queuedKeys: readonly string[], cap = 200): Record<string, HunkDecision> {
  const next: Record<string, HunkDecision> = {};
  for (const [k, v] of Object.entries(decisions)) if (v) next[k] = v;
  for (const k of queuedKeys) next[k] = "sent";
  // A non-finite cap (NaN, ±Infinity) falls back to the default; a cap of 0 or less keeps nothing.
  const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 200;
  const keys = Object.keys(next);
  for (const old of keys.slice(0, keys.length - limit)) delete next[old];
  return next;
}
