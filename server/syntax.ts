/**
 * Syntax colours for diffs, on the daemon (1.19; in the app from 1.12): Shiki, with VS Code's
 * TextMate grammars and GitHub's default themes, on its JavaScript regex engine, so it runs
 * synchronously with no WebAssembly. One highlighter, made the first time a diff asks for colours.
 * The app sends each hunk's old and new side as a piece and gets runs back (shared/syntax-contracts.ts);
 * it shows the plain diff with its changed words until they come. Anything Shiki can't read stays plain.
 */
import { createHash } from "node:crypto";
import { createHighlighterCoreSync, type HighlighterCore, type LanguageRegistration, type ThemeRegistration } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SYNTAX_MAX_CHARS, syntaxTokens, type SyntaxLang, type SyntaxOut } from "../shared/syntax-contracts";

type Loaded<T> = { default: T };

/**
 * The grammars and themes, ~600 KB of JSON parsed when each module runs. As `require`, the bundle
 * (scripts/build.mjs) runs them on the first diff instead of while the daemon loads Faro.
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

let highlighter: HighlighterCore | null | undefined;

function getHighlighter(): HighlighterCore | null {
  if (highlighter !== undefined) return highlighter;
  try {
    const { themes, langs } = grammars();
    // Forgiving: a pattern JavaScript's RegExp can't express is skipped, not fatal.
    highlighter = createHighlighterCoreSync({ themes, langs, engine: createJavaScriptRegexEngine({ forgiving: true }) });
  } catch (error) {
    console.error("Faro: syntax colours:", error);
    highlighter = null;
  }
  return highlighter;
}

/** One run as the wire carries it: text, then palette index × 4 + (1 italic, 2 bold). */
type Run = [string, number];

/** Lines of runs for one piece, with colours as palette indexes; null when Shiki can't read it. */
function tokenize(code: string, lang: SyntaxLang, light: boolean, colour: (hex: string) => number): Run[][] | null {
  const hl = getHighlighter();
  if (!hl) return null;
  try {
    const lines = hl.codeToTokensBase(code, {
      lang,
      theme: light ? "github-light-default" : "github-dark-default",
      // Long minified lines are left plain, and a pathological one gives up.
      tokenizeMaxLineLength: 400,
      tokenizeTimeLimit: 200,
    });
    return lines.map((line) => {
      const out: Run[] = [];
      for (const t of line) {
        const style = (((t.fontStyle ?? 0) & 1) !== 0 ? 1 : 0) + (((t.fontStyle ?? 0) & 2) !== 0 ? 2 : 0);
        const code = colour(t.color ?? "") * 4 + style;
        const last = out[out.length - 1];
        // Neighbouring runs that look alike become one: fewer runs on the wire and fewer Text nodes.
        if (last && last[1] === code) last[0] += t.content;
        else if (t.content) out.push([t.content, code]);
      }
      return out;
    });
  } catch {
    return null;
  }
}

/** Pieces coloured before, by language, light or dark and the code's hash, with their colours as hex. */
type Kept = Array<Array<[string, string, number]>> | null;
const kept = new Map<string, Kept>();
const KEEP = 600;

/** Colours for every piece; one palette for the answer. Past SYNTAX_MAX_CHARS in all, everything stays plain. */
export function colourPieces(lang: SyntaxLang, light: boolean, pieces: readonly string[]): SyntaxOut {
  const palette: string[] = [];
  const index = new Map<string, number>();
  const colour = (hex: string) => {
    let i = index.get(hex);
    if (i === undefined) {
      i = palette.length;
      palette.push(hex);
      index.set(hex, i);
    }
    return i;
  };
  const total = pieces.reduce((n, p) => n + p.length, 0);
  if (total > SYNTAX_MAX_CHARS) return { palette, pieces: pieces.map(() => null) };
  const out = pieces.map((code) => {
    const key = `${lang}\u0000${light ? 1 : 0}\u0000${createHash("sha1").update(code).digest("base64")}`;
    let hit = kept.get(key);
    if (hit === undefined) {
      // Kept with colours as text, so another answer's palette can renumber them.
      const local: string[] = [];
      const lines = tokenize(code, lang, light, (hex) => {
        const at = local.indexOf(hex);
        if (at >= 0) return at;
        local.push(hex);
        return local.length - 1;
      });
      hit = lines ? lines.map((line) => line.map(([text, c]): [string, string, number] => [text, local[c >> 2] ?? "", c & 3])) : null;
      if (kept.size >= KEEP) kept.delete(kept.keys().next().value!);
      kept.set(key, hit);
    } else {
      kept.delete(key);
      kept.set(key, hit);
    }
    return hit ? hit.map((line) => line.map(([text, hex, style]): Run => [text, colour(hex) * 4 + style])) : null;
  });
  return { palette, pieces: out };
}

/** Serves `faro.syntax.tokens`. */
export function registerSyntax(server: PluginServerContext): void {
  server.handle(syntaxTokens, async ({ lang, light, pieces }) => colourPieces(lang, light, pieces));
}
