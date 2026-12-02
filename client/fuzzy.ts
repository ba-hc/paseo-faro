/**
 * Fuzzy matching for Faro's filters (1.12), with uFuzzy, the way Linear and Raycast filter: words in
 * any order, one slip in a longer word (a letter swapped, missing, extra or wrong), accents ignored,
 * and the letters that matched, so a row can show why it is there. A query of only marks ("/", "#")
 * falls back to plain text search. Pure: tests/fuzzy.test.mjs runs it in Node.
 */
import uFuzzy from "@leeoniya/ufuzzy";

export type Range = readonly [from: number, to: number];

/** One slip per word of five letters or more; shorter words allow a swap (3–4) or match exactly. */
const uf = new uFuzzy({ intraMode: 1, intraIns: 1, intraSub: 1, intraTrn: 1, intraDel: 1 });
/** Words tried in every order, up to this many (3! = 6 passes); more words keep their order. */
const ANY_ORDER = 3;

export type Matcher = {
  /** True when the text matches. */
  test(text: string): boolean;
  /** Where the text matched, by character, or null when it doesn't. */
  ranges(text: string): Range[] | null;
};

/** A matcher for a query, or null for an empty one. It remembers the texts it has seen. */
export function fuzzy(query: string): Matcher | null {
  const q = query.trim();
  if (!q) return null;
  const needle = uFuzzy.latinize(q);
  const terms = uf.split(needle).filter((term) => /[a-z\d]/i.test(term));
  const seen = new Map<string, Range[] | null>();
  const plain = (text: string): Range[] | null => {
    const at = text.toLowerCase().indexOf(q.toLowerCase());
    return at < 0 ? null : [[at, at + q.length]];
  };
  const find = (text: string): Range[] | null => {
    if (!terms.length) return plain(text);
    // latinize maps letter to letter, so the ranges hold for the text as written.
    const hay = [uFuzzy.latinize(text)];
    const [idxs, info, order] = uf.search(hay, needle, Math.min(terms.length, ANY_ORDER) > 1 ? ANY_ORDER : 0, 1e3);
    if (!idxs?.length) return null;
    const flat = info && order?.length ? info.ranges[order[0]!] : null;
    if (!flat) return plain(text) ?? [];
    const out: Array<[number, number]> = [];
    for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i]!, flat[i + 1]!]);
    return out;
  };
  const ranges = (text: string): Range[] | null => {
    if (seen.has(text)) return seen.get(text)!;
    let got: Range[] | null;
    try {
      got = find(text);
    } catch {
      got = plain(text);
    }
    if (seen.size > 2000) seen.clear();
    seen.set(text, got);
    return got;
  };
  return { test: (text) => ranges(text) !== null, ranges };
}

const recent = new Map<string, Matcher | null>();

/** Whether a text matches a query, keeping the last few queries' matchers. An empty query matches all. */
export function fuzzyHas(query: string, text: string): boolean {
  let m = recent.get(query);
  if (m === undefined) {
    m = fuzzy(query);
    if (recent.size > 16) recent.delete(recent.keys().next().value!);
    recent.set(query, m);
  }
  return !m || m.test(text);
}

/** A text cut into runs that matched and runs that didn't, in order. */
export function splitByRanges(text: string, ranges: readonly Range[] | null | undefined): Array<{ text: string; hit: boolean }> {
  if (!ranges?.length) return [{ text, hit: false }];
  const out: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const f = Math.max(from, at);
    const t = Math.min(to, text.length);
    if (t <= f) continue;
    if (f > at) out.push({ text: text.slice(at, f), hit: false });
    out.push({ text: text.slice(f, t), hit: true });
    at = t;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}
