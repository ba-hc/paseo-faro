/**
 * Diff lines as coloured runs. The words that changed between a removed line and the line that
 * replaced it are found here, at once. The syntax colours come from the daemon (server/syntax.ts,
 * Shiki with GitHub's themes) since 1.19, on every device: the app sends each hunk's old and new
 * side as a piece of code (`diffPieces`), shows the diff with its changed words meanwhile, and lays
 * the colours in when they come (`diffSegments`). Nothing here can break a diff: anything missing
 * stays plain.
 */
import type { SyntaxOut } from "../shared/syntax-contracts";
import { changedRanges, langOf, pairLines, type Lang, type Range } from "./diffwords";
import type { DiffLine } from "./logic";

/** One run of a diff line: its text, its syntax colour, and whether it is a word that changed. */
export type Seg = { text: string; color?: string; italic?: boolean; bold?: boolean; changed?: boolean };

type Tok = { text: string; color?: string; italic?: boolean; bold?: boolean };

/**
 * What a diff is coloured by: each hunk read as two pieces of code, the old side (context and
 * removed lines) and the new side (context and added lines), so a comment or a string that spans
 * lines stays one. `lines[p][n]` is the diff line the piece's n-th line came from.
 */
export type Pieces = { lang: Lang; texts: string[]; sides: Array<"old" | "new">; lines: number[][]; key: string };

const body = (l: DiffLine) => l.text.slice(1);

/** FNV-1a over the pieces: a short key for the query cache, instead of the code itself. */
function hashOf(texts: readonly string[]): string {
  let h = 0x811c9dc5;
  for (const t of texts) {
    for (let i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x1f;
    h = Math.imul(h, 0x01000193);
  }
  return `${texts.length}:${texts.reduce((n, t) => n + t.length, 0)}:${(h >>> 0).toString(36)}`;
}

/** The pieces to colour, or null where the file's language has no grammar. */
export function diffPieces(lines: readonly DiffLine[], path: string): Pieces | null {
  const lang = langOf(path);
  if (!lang) return null;
  const texts: string[] = [];
  const sides: Array<"old" | "new"> = [];
  const at: number[][] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind === "hunk" || lines[i]!.kind === "meta") {
      i++;
      continue;
    }
    const from = i;
    while (i < lines.length && lines[i]!.kind !== "hunk" && lines[i]!.kind !== "meta") i++;
    for (const side of ["old", "new"] as const) {
      const idx: number[] = [];
      for (let k = from; k < i; k++) if (lines[k]!.kind === "ctx" || lines[k]!.kind === (side === "old" ? "del" : "add")) idx.push(k);
      if (!idx.length) continue;
      texts.push(idx.map((k) => body(lines[k]!)).join("\n"));
      sides.push(side);
      at.push(idx);
    }
  }
  return texts.length ? { lang, texts, sides, lines: at, key: `${lang}:${hashOf(texts)}` } : null;
}

/** Cuts runs at the changed ranges, so a changed word can carry its own mark inside its colours. */
function mark(toks: Tok[], ranges: readonly Range[] | undefined): Seg[] {
  if (!ranges?.length) return toks;
  const out: Seg[] = [];
  let at = 0;
  for (const t of toks) {
    const end = at + t.text.length;
    let from = at;
    for (const [rf, rt] of ranges) {
      if (rt <= from || rf >= end) continue;
      if (rf > from) out.push({ ...t, text: t.text.slice(from - at, rf - at) });
      const to = Math.min(rt, end);
      out.push({ ...t, text: t.text.slice(Math.max(rf, from) - at, to - at), changed: true });
      from = to;
    }
    if (from < end) out.push({ ...t, text: t.text.slice(from - at) });
    at = end;
  }
  return out;
}

/** Neighbouring runs that look alike become one: fewer Text nodes for the same picture. */
function merge(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.color === s.color && last.italic === s.italic && last.bold === s.bold && last.changed === s.changed) last.text += s.text;
    else if (s.text) out.push({ ...s });
  }
  return out;
}

/**
 * Each diff line's runs, by index (null for hunk and meta lines): the words that changed, and the
 * syntax colours when `colours` (the daemon's answer for `pieces`) has them. Context lines take the
 * new side's colours.
 */
export function diffSegments(lines: readonly DiffLine[], pieces: Pieces | null, colours: SyntaxOut | null): Array<Seg[] | null> {
  const toks: Array<Tok[] | null> = lines.map(() => null);
  if (pieces && colours && colours.pieces.length === pieces.texts.length) {
    const { palette } = colours;
    colours.pieces.forEach((got, p) => {
      if (!got) return;
      const side = pieces.sides[p];
      pieces.lines[p]!.forEach((k, n) => {
        if (lines[k]!.kind === "ctx" && side !== "new") return;
        const runs = got[n];
        // A piece whose text doesn't line up with its lines (it changed meanwhile) stays plain.
        if (!runs) return;
        toks[k] = runs.map(([text, code]) => ({
          text,
          color: palette[code >> 2] || undefined,
          italic: (code & 1) !== 0 || undefined,
          bold: (code & 2) !== 0 || undefined,
        }));
      });
    });
  }
  const pairs = pairLines(lines);
  return lines.map((l, i): Seg[] | null => {
    if (l.kind === "hunk" || l.kind === "meta") return null;
    let ranges: readonly Range[] | undefined;
    const other = pairs.get(i);
    if (other !== undefined) {
      const r = l.kind === "del" ? changedRanges(body(l), body(lines[other]!)) : changedRanges(body(lines[other]!), body(l));
      ranges = r ? (l.kind === "del" ? r.a : r.b) : undefined;
    }
    const own = toks[i];
    // The runs must spell the line exactly; anything else is shown plain.
    const plain = !own || own.reduce((n, t) => n + t.text.length, 0) !== body(l).length;
    return merge(mark(plain ? [{ text: body(l) }] : own, ranges));
  });
}
