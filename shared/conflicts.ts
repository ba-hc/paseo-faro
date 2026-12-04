/**
 * "See the conflict" (1.15), the part without git or the daemon. `git merge-tree --write-tree` leaves
 * each conflicted file in its tree with conflict markers; this reads them: every region with a few
 * lines of context around it, each side's lines, the common ancestor when the markers carry one
 * (diff3 style), and which lines differ between the two sides. Pure, so the daemon, the screens and
 * the tests share one answer; `server/radar.ts` fetches the file.
 *
 * It is careful rather than clever. A line is a marker only when it starts with seven or more
 * `<`, `|`, `=` or `>` and nothing else follows but a label (or, for `=`, nothing at all), and a region
 * only counts when it opens, separates and closes in order with markers of one size. Markers inside a
 * region that open and close again are that region's own text (a test fixture, a document about merge
 * conflicts) and are kept as text; a file whose markers don't pair up is left unread ("unclear")
 * rather than guessed at. Text that leaves the machine goes through `redactSecrets`, line by line.
 */
import { redactSecrets } from "./redact";

/** Regions sent per file, lines per side of a region, context lines around it, and the length of a line. */
export const MAX_REGIONS = 6;
export const MAX_SIDE_LINES = 60;
export const CONTEXT_LINES = 3;
export const LINE_CHARS = 240;
/** A file bigger than this is not read: a conflict in a bundle or a lock file is not one to read here. */
export const BLOB_MAX = 1_000_000;

/** One line of the merged file: its number there (from 1), its text (masked, cut), and whether the other side lacks it. */
export type Line = { n: number; text: string; diff: boolean };

/**
 * One conflict. `start` and `end` are the lines of the opening and the closing marker in the merged
 * file. `a` is the side git calls the first of the merge (`<<<<<<<`), `b` the second (`>>>>>>>`);
 * `base` is the common ancestor, only when the markers carry it. `aMore`: lines of a side left out
 * past the cap.
 */
export type Region = {
  start: number;
  end: number;
  before: Line[];
  after: Line[];
  a: Line[];
  aMore: number;
  base: Line[] | null;
  baseMore: number;
  b: Line[];
  bMore: number;
};

export type Parsed = {
  /** False when the markers don't pair up: nothing is shown, rather than a guess. */
  ok: boolean;
  /** The first `MAX_REGIONS` regions. */
  regions: Region[];
  /** Regions in the file, the ones past the cap included. */
  total: number;
  /** Lines in all the regions, both sides, the ones past the caps included. */
  lines: number;
  /** Regions past the cap, not in `regions`. */
  more: number;
  hasBase: boolean;
};

/** What a collision's file shows. `a` and `b` follow the collision's sides. */
export type FileHunks =
  | { status: "regions"; regions: Region[]; total: number; lines: number; more: number; hasBase: boolean }
  | { status: "deleted"; deletedBy: "a" | "b" }
  /** binary: nothing to read. none: no markers (a rename, a folder clash). secret: a file that holds secrets. large: too big. unclear: markers that don't pair up. */
  | { status: "binary" | "none" | "secret" | "large" | "unclear" };

/** How big a collision is, from its regions: what a card says as "2 regions, 14 lines". `other`: files with no lines to show (deleted, binary). */
export type Size = { regions: number; lines: number; other: number };

// ── Markers ─────────────────────────────────────────────────────────────────────────────────────

export type Mark = { /** 0-based line index in the file. */ i: number; ch: "<" | "|" | "=" | ">"; size: number };

/**
 * A line that is one of git's markers: seven or more of one character, then a label after a space (or
 * nothing). `=======` has no label, so a line of `=` with anything else on it is text (a Markdown
 * heading underline is longer or shorter than seven, or sits under a title).
 */
export function markOf(raw: string): { ch: Mark["ch"]; size: number } | null {
  const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  const ch = line[0];
  if (ch !== "<" && ch !== "|" && ch !== "=" && ch !== ">") return null;
  let n = 1;
  while (line[n] === ch) n++;
  if (n < 7) return null;
  if (ch === "=") return n === line.length ? { ch, size: n } : null;
  return n === line.length || line[n] === " " ? { ch, size: n } : null;
}

export type Raw = { open: number; base: number; mid: number; close: number; size: number };

/**
 * The region that opens at `marks[from]`: its separator, its optional base and its close, all of one
 * size. A marker of that size that opens again is nested text, and its own close is skipped; so is
 * everything between. Null when it never closes properly.
 */
function regionAt(marks: readonly Mark[], from: number): { raw: Raw; next: number } | null {
  const open = marks[from]!;
  let depth = 0;
  let mid = -1;
  let base = -1;
  for (let j = from + 1; j < marks.length; j++) {
    const m = marks[j]!;
    if (m.size !== open.size) continue;
    if (m.ch === "<") depth++;
    else if (m.ch === ">") {
      if (depth > 0) depth--;
      else return mid >= 0 ? { raw: { open: open.i, base, mid, close: m.i, size: open.size }, next: j + 1 } : null;
    } else if (depth === 0) {
      if (m.ch === "|" && base < 0 && mid < 0) base = m.i;
      else if (m.ch === "=" && mid < 0) mid = m.i;
    }
  }
  return null;
}

/**
 * The regions among a file's marker lines, in order. `ok` is false when one opens and never closes
 * properly: the file's markers can't be trusted, so the caller shows nothing for it. A `=======` or
 * `>>>>>>>` outside any region is just text.
 */
export function scanMarks(marks: readonly Mark[]): { raws: Raw[]; ok: boolean } {
  const raws: Raw[] = [];
  let k = 0;
  while (k < marks.length) {
    if (marks[k]!.ch !== "<") {
      k++;
      continue;
    }
    const found = regionAt(marks, k);
    if (!found) {
      // `ok` is false, so every caller discards `raws` (nothing is shown for an unclear file). Stop
      // here instead of rescanning the rest for each opener: 100k unclosed markers were O(n^2).
      return { raws, ok: false };
    }
    raws.push(found.raw);
    k = found.next;
  }
  return { raws, ok: true };
}

/** Lines of a region, both sides (the common ancestor's are not counted: they are what both started from). */
const linesOf = (r: Raw): number => Math.max(0, (r.base >= 0 ? r.base : r.mid) - r.open - 1) + Math.max(0, r.close - r.mid - 1);

/** How big the conflicts of one file are, from its marker lines alone (the whole file is not needed). */
export function sizeOfMarks(marks: readonly Mark[]): { ok: boolean; regions: number; lines: number } {
  const { raws, ok } = scanMarks(marks);
  return ok ? { ok, regions: raws.length, lines: raws.reduce((n, r) => n + linesOf(r), 0) } : { ok, regions: 0, lines: 0 };
}

// ── Reading a merged file ───────────────────────────────────────────────────────────────────────

/** The lines of a file, without their line ends (CRLF or LF) and without the empty piece after the last one. */
export function splitLines(text: string): string[] {
  const parts = text.split("\n");
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** A file git can't merge as text: a NUL byte in it, as git itself decides. */
export const looksBinary = (text: string): boolean => text.includes("\0");

/** Which lines sit inside a private key block: masked whole, so a key never shows even where the pattern would miss a line. */
function keyLines(lines: readonly string[]): ReadonlySet<number> {
  const out = new Set<number>();
  let inside = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (!inside && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(l)) inside = true;
    if (inside) {
      out.add(i);
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(l)) inside = false;
    }
  }
  return out;
}

/** The lines of `a` that `b` doesn't have, and the other way round: a longest common subsequence over the trimmed text. Blank lines are never marked. */
export function markDiff(a: readonly string[], b: readonly string[]): [boolean[], boolean[]] {
  const x = a.map((l) => l.trimEnd());
  const y = b.map((l) => l.trimEnd());
  const table: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i]![j] = x[i] === y[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const da = x.map((l) => l.trim() !== "");
  const db = y.map((l) => l.trim() !== "");
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      da[i] = false;
      db[j] = false;
      i++;
      j++;
    } else {
      const down = table[i + 1]![j]!;
      const right = table[i]![j + 1]!;
      // On a tie, skip the line that sorts first: a rule that depends on the two lines, not on which
      // side came first, so markDiff(b, a) is markDiff(a, b) swapped and git's side order changes nothing.
      if (down > right || (down === right && x[i]! < y[j]!)) i++;
      else j++;
    }
  }
  return [da, db];
}

/**
 * Reads a merged file's conflict regions. `a` is the `<<<<<<<` side and `b` the `>>>>>>>` side, whatever
 * their labels say. At most 6 regions, 60 lines a side, 3 lines of context each way, every line masked
 * and cut at 240 characters; the line numbers are the merged file's.
 */
export function parseConflicts(text: string): Parsed {
  const lines = splitLines(text);
  const marks: Mark[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = markOf(lines[i]!);
    if (m) marks.push({ i, ...m });
  }
  const { raws, ok } = scanMarks(marks);
  if (!ok) return { ok: false, regions: [], total: 0, lines: 0, more: 0, hasBase: false };

  const keys = text.includes("PRIVATE KEY") ? keyLines(lines) : new Set<number>();
  const show = (i: number): string => {
    if (keys.has(i)) return "[private key]";
    const masked = redactSecrets(lines[i]!);
    return masked.length > LINE_CHARS ? `${masked.slice(0, LINE_CHARS)}…` : masked;
  };
  const line = (i: number, diff = false): Line => ({ n: i + 1, text: show(i), diff });
  const span = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
  const side = (idx: number[], diff: boolean[] | null): { lines: Line[]; more: number } => {
    const kept = idx.slice(0, MAX_SIDE_LINES);
    return { lines: kept.map((i, k) => line(i, diff?.[k] ?? false)), more: idx.length - kept.length };
  };

  const regions: Region[] = raws.slice(0, MAX_REGIONS).map((r, k) => {
    const prevEnd = k > 0 ? raws[k - 1]!.close : -1;
    const nextStart = k + 1 < raws.length ? raws[k + 1]!.open : lines.length;
    const aIdx = span(r.open + 1, r.base >= 0 ? r.base : r.mid);
    const baseIdx = r.base >= 0 ? span(r.base + 1, r.mid) : null;
    const bIdx = span(r.mid + 1, r.close);
    const [da, db] = markDiff(aIdx.slice(0, MAX_SIDE_LINES).map((i) => lines[i]!), bIdx.slice(0, MAX_SIDE_LINES).map((i) => lines[i]!));
    const a = side(aIdx, da);
    const b = side(bIdx, db);
    const base = baseIdx ? side(baseIdx, null) : null;
    return {
      start: r.open + 1,
      end: r.close + 1,
      before: span(Math.max(prevEnd + 1, r.open - CONTEXT_LINES), r.open).map((i) => line(i)),
      after: span(r.close + 1, Math.min(nextStart, r.close + 1 + CONTEXT_LINES)).map((i) => line(i)),
      a: a.lines,
      aMore: a.more,
      base: base ? base.lines : null,
      baseMore: base ? base.more : 0,
      b: b.lines,
      bMore: b.more,
    };
  });
  return {
    ok: true,
    regions,
    total: raws.length,
    lines: raws.reduce((n, r) => n + linesOf(r), 0),
    more: Math.max(0, raws.length - regions.length),
    hasBase: raws.some((r) => r.base >= 0),
  };
}

// ── Which side is which ─────────────────────────────────────────────────────────────────────────

/**
 * The same region with the two sides exchanged: git's first side is the collision's second when its
 * commits sort the other way round. The lines are numbered again as the file would read with the new
 * first side on top, so the answer is the same whichever way git was asked (the region's own start
 * and end, and the context around it, are the same either way).
 */
export function swapRegion(r: Region): Region {
  const number = (lines: Line[], from: number): Line[] => lines.map((l, k) => ({ ...l, n: from + k }));
  const aTotal = r.b.length + r.bMore;
  const baseTotal = r.base ? r.base.length + r.baseMore : 0;
  const baseFrom = r.start + 2 + aTotal;
  const bFrom = r.base ? baseFrom + baseTotal + 1 : r.start + 2 + aTotal;
  return {
    ...r,
    a: number(r.b, r.start + 1),
    aMore: r.bMore,
    base: r.base ? number(r.base, baseFrom) : null,
    b: number(r.a, bFrom),
    bMore: r.aMore,
  };
}

/** A file's answer with the sides exchanged. */
export function swapHunks<T extends FileHunks>(h: T): FileHunks {
  if (h.status === "regions") return { ...h, regions: h.regions.map(swapRegion) };
  if (h.status === "deleted") return { ...h, deletedBy: h.deletedBy === "a" ? "b" : "a" };
  return h;
}

/** The lines `regions` take when written out as conflict markers: what a note says about them. */
export function regionText(r: Region, name: { a: string; b: string }): string[] {
  const cut = (n: number) => (n > 0 ? [`… ${n} more ${n === 1 ? "line" : "lines"} not shown.`] : []);
  return [
    `<<<<<<< ${name.a}`,
    ...r.a.map((l) => l.text),
    ...cut(r.aMore),
    ...(r.base ? ["||||||| the common ancestor", ...r.base.map((l) => l.text), ...cut(r.baseMore)] : []),
    "=======",
    ...r.b.map((l) => l.text),
    ...cut(r.bMore),
    `>>>>>>> ${name.b}`,
  ];
}
