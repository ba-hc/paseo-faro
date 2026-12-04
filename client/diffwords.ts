/**
 * The pure half of the syntax-coloured diff (1.12): which grammar a path takes, which removed line
 * a new line replaced, and which words changed between the two, as code review tools mark them
 * (GitHub, Delta). No React, no Shiki: tests/diffwords.test.mjs runs it in Node.
 */
import type { DiffLine } from "./logic";

/** Shiki's grammar ids Faro bundles. TSX reads .ts, .js and .jsx as well, so one grammar serves four. */
export type Lang = "tsx" | "json" | "jsonc" | "css" | "scss" | "python" | "go" | "rust" | "shellscript" | "yaml" | "toml" | "sql" | "markdown" | "docker";

const BY_EXT: Readonly<Record<string, Lang>> = {
  ts: "tsx", tsx: "tsx", mts: "tsx", cts: "tsx", js: "tsx", jsx: "tsx", mjs: "tsx", cjs: "tsx",
  json: "json", jsonc: "jsonc", json5: "jsonc",
  css: "css", scss: "scss",
  py: "python", pyi: "python",
  go: "go",
  rs: "rust",
  sh: "shellscript", bash: "shellscript", zsh: "shellscript",
  yml: "yaml", yaml: "yaml",
  toml: "toml",
  sql: "sql",
  md: "markdown", mdx: "markdown",
};

/** The grammar for a file, or null for one Faro doesn't colour. tsconfig and VS Code files allow comments. */
export function langOf(path: string): Lang | null {
  // Git writes "/", but a path can reach here from a Windows API or a test as "C:\repo\a.ts".
  const slashed = path.replace(/\\/g, "/").toLowerCase();
  const name = slashed.slice(slashed.lastIndexOf("/") + 1);
  if (name === "dockerfile" || name.endsWith(".dockerfile")) return "docker";
  if (/^(tsconfig|jsconfig)(\..*)?\.json$/.test(name) || slashed.includes(".vscode/")) return "jsonc";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? BY_EXT[name.slice(dot + 1)] ?? null : null;
}

/**
 * Which removed line each new line replaced: in a run of removed lines followed by a run of added
 * ones, the first pairs with the first and so on. Both directions are in the map, by line index.
 */
export function pairLines(lines: readonly DiffLine[]): Map<number, number> {
  const pairs = new Map<number, number>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== "del") {
      i++;
      continue;
    }
    const delFrom = i;
    while (i < lines.length && lines[i]!.kind === "del") i++;
    const addFrom = i;
    while (i < lines.length && lines[i]!.kind === "add") i++;
    const n = Math.min(addFrom - delFrom, i - addFrom);
    for (let k = 0; k < n; k++) {
      pairs.set(delFrom + k, addFrom + k);
      pairs.set(addFrom + k, delFrom + k);
    }
  }
  return pairs;
}

export type Range = readonly [from: number, to: number];

/** Longer lines than this, in words, aren't compared: a minified line would cost too much. */
const MAX_WORDS = 240;

/**
 * A line's words, or null once there are more than MAX_WORDS. The loop is lazy: a minified line of
 * a million marks stops after the cap instead of building a million strings just to reject them.
 * The `u` flag keeps an astral character one word, so a changed emoji is marked whole, not as one
 * half of a surrogate pair.
 */
function wordsOf(text: string): string[] | null {
  const out: string[] = [];
  const word = /\w+|\s+|[^\w\s]/gu;
  let match: RegExpExecArray | null;
  while ((match = word.exec(text))) {
    if (out.length >= MAX_WORDS) return null;
    out.push(match[0]);
  }
  return out;
}

/**
 * The ranges, by character, that differ between an old line and its new one, word by word (a
 * longest common subsequence over words, spaces and marks). Null when they share too little to
 * read as an edit of one another, or when either is too long: then the whole line speaks for itself.
 */
export function changedRanges(a: string, b: string): { a: Range[]; b: Range[] } | null {
  const wa = wordsOf(a);
  const wb = wordsOf(b);
  if (!wa || !wb || !wa.length || !wb.length) return null;
  const n = wa.length;
  const m = wb.length;
  // dp[i][j]: the common length of wa[i..] and wb[j..], in words.
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = wa[i] === wb[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const keepA = new Array<boolean>(n).fill(false);
  const keepB = new Array<boolean>(m).fill(false);
  let shared = 0;
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (wa[i] === wb[j]) {
      keepA[i] = true;
      keepB[j] = true;
      if (/\S/.test(wa[i]!)) shared += wa[i]!.length;
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  const solid = (s: string) => s.replace(/\s+/g, "").length;
  if (shared < 0.35 * Math.max(solid(a), solid(b))) return null;
  const ranges = (text: string, words: string[], keep: boolean[]): Range[] => {
    const out: Array<[number, number]> = [];
    let at = 0;
    words.forEach((w, k) => {
      const to = at + w.length;
      if (!keep[k]) {
        const last = out[out.length - 1];
        // A changed word right after another (or after only spaces) extends the same mark.
        if (last && (last[1] === at || /^\s+$/.test(text.slice(last[1], at)))) last[1] = to;
        else out.push([at, to]);
      }
      at = to;
    });
    // Marks start and end on a word: spaces at their edges, or a mark of spaces only, say nothing.
    return out
      .map(([f, t]): Range => {
        let from = f;
        let to = t;
        while (from < to && /\s/.test(text[from]!)) from++;
        while (to > from && /\s/.test(text[to - 1]!)) to--;
        return [from, to];
      })
      .filter(([f, t]) => t > f);
  };
  return { a: ranges(a, wa, keepA), b: ranges(b, wb, keepB) };
}
