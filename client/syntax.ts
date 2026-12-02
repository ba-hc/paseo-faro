/**
 * Syntax colours for diffs (1.12): Shiki, with VS Code's TextMate grammars and GitHub's default
 * themes, on its JavaScript regex engine, so it runs synchronously with no WebAssembly. One
 * highlighter, made the first time a diff asks for it, with a curated set of grammars (TSX reads
 * .ts, .tsx, .js and .jsx). Web only: native keeps plain text with the changed words marked.
 * Anything Shiki can't read stays plain; nothing here can break a diff.
 */
import { createHighlighterCoreSync, type HighlighterCore, type LanguageRegistration, type ThemeRegistration } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import { Platform } from "react-native";
import { changedRanges, langOf, pairLines, type Lang, type Range } from "./diffwords";
import type { DiffLine } from "./logic";

/** One run of a diff line: its text, its syntax colour, and whether it is a word that changed. */
export type Seg = { text: string; color?: string; italic?: boolean; bold?: boolean; changed?: boolean };

let highlighter: HighlighterCore | null | undefined;

type Loaded<T> = { default: T };

/**
 * The grammars and themes, loaded the first time a diff is coloured. Each is ~600 KB of JSON in all,
 * parsed when its module runs: as `require`, the bundle (scripts/build.mjs) runs it on this first
 * call instead of while the app starts.
 */
function grammars(): { themes: ThemeRegistration[]; langs: LanguageRegistration[][] } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const themes = [require("@shikijs/themes/github-dark-default") as Loaded<ThemeRegistration>, require("@shikijs/themes/github-light-default") as Loaded<ThemeRegistration>];
  const langs = [
    require("@shikijs/langs/tsx"),
    require("@shikijs/langs/json"),
    require("@shikijs/langs/jsonc"),
    require("@shikijs/langs/css"),
    require("@shikijs/langs/scss"),
    require("@shikijs/langs/python"),
    require("@shikijs/langs/go"),
    require("@shikijs/langs/rust"),
    require("@shikijs/langs/shellscript"),
    require("@shikijs/langs/yaml"),
    require("@shikijs/langs/toml"),
    require("@shikijs/langs/sql"),
    require("@shikijs/langs/markdown"),
    require("@shikijs/langs/docker"),
  ] as Array<Loaded<LanguageRegistration[]>>;
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { themes: themes.map((m) => m.default), langs: langs.map((m) => m.default) };
}

/** The one highlighter, or null where it can't be made (native, or an engine that refuses). */
function getHighlighter(): HighlighterCore | null {
  if (highlighter !== undefined) return highlighter;
  if (Platform.OS !== "web") return (highlighter = null);
  try {
    const { themes, langs } = grammars();
    highlighter = createHighlighterCoreSync({
      themes,
      langs,
      // Forgiving: a pattern the browser's RegExp can't express is skipped, not fatal.
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  } catch {
    highlighter = null;
  }
  return highlighter;
}

type Tok = { text: string; color?: string; italic?: boolean; bold?: boolean };

/** Lines of code to coloured runs, or null. Long minified lines are left plain past 400 characters. */
function tokenize(code: string, lang: Lang, light: boolean): Tok[][] | null {
  const hl = getHighlighter();
  if (!hl) return null;
  try {
    const lines = hl.codeToTokensBase(code, {
      lang,
      theme: light ? "github-light-default" : "github-dark-default",
      tokenizeMaxLineLength: 400,
      tokenizeTimeLimit: 200,
    });
    return lines.map((line) =>
      line.map((t) => ({
        text: t.content,
        color: t.color,
        italic: ((t.fontStyle ?? 0) & 1) !== 0 || undefined,
        bold: ((t.fontStyle ?? 0) & 2) !== 0 || undefined,
      })),
    );
  } catch {
    return null;
  }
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

const cache = new Map<string, Array<Seg[] | null>>();

/**
 * Each diff line's runs, by index (null for hunk and meta lines): syntax colours when `syntax` and
 * the file's grammar allow, and the words that changed between a removed line and the line that
 * replaced it. Each hunk is read as two pieces of code, the old side (context and removed lines)
 * and the new side (context and added lines), so a comment or a string that spans lines stays one.
 */
export function diffSegments(lines: readonly DiffLine[], path: string, light: boolean, syntax: boolean): Array<Seg[] | null> {
  const lang = syntax ? langOf(path) : null;
  const key = `${light ? 1 : 0}${lang ?? "-"}\u0000${path}\u0000${lines.length}\u0000${lines.map((l) => l.text).join("\n")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const body = (l: DiffLine) => l.text.slice(1);
  const toks: Array<Tok[] | null> = lines.map(() => null);
  if (lang) {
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
        const got = tokenize(idx.map((k) => body(lines[k]!)).join("\n"), lang, light);
        if (!got) continue;
        idx.forEach((k, n) => {
          // Context lines take the new side's colours.
          if (lines[k]!.kind !== "ctx" || side === "new") toks[k] = got[n] ?? null;
        });
      }
    }
  }
  const pairs = pairLines(lines);
  const out = lines.map((l, i): Seg[] | null => {
    if (l.kind === "hunk" || l.kind === "meta") return null;
    let ranges: readonly Range[] | undefined;
    const other = pairs.get(i);
    if (other !== undefined) {
      const r = l.kind === "del" ? changedRanges(body(l), body(lines[other]!)) : changedRanges(body(lines[other]!), body(l));
      ranges = r ? (l.kind === "del" ? r.a : r.b) : undefined;
    }
    return merge(mark(toks[i] ?? [{ text: body(l) }], ranges));
  });
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

/** True when the line's colours are ready without work (a diff seen before). */
export function hasSegments(lines: readonly DiffLine[], path: string, light: boolean): boolean {
  const lang = langOf(path);
  return cache.has(`${light ? 1 : 0}${lang ?? "-"}\u0000${path}\u0000${lines.length}\u0000${lines.map((l) => l.text).join("\n")}`);
}
