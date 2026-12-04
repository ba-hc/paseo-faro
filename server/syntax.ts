/**
 * Syntax colours for diffs, on the daemon (1.19; in the app from 1.12): Shiki, with VS Code's
 * TextMate grammars and GitHub's default themes, on its JavaScript regex engine, so it runs
 * synchronously with no WebAssembly. One highlighter, made the first time a diff asks for colours.
 * The app sends each hunk's old and new side as a piece and gets runs back (shared/syntax-contracts.ts);
 * it shows the plain diff with its changed words until they come. Anything Shiki can't read stays plain.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createHighlighterCoreSync, type HighlighterCore, type LanguageRegistration, type ThemeRegistration } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SYNTAX_MAX_CHARS, syntaxTokens, type SyntaxLang, type SyntaxOut } from "../shared/syntax-contracts";
import { loadRawGrammars } from "./syntax-raw";

type Grammars = { themes: ThemeRegistration[]; langs: LanguageRegistration[][] };

/** scripts/build.mjs replaces this with the base64 of server/shiki-pack.gz; absent when unbundled. */
declare const __FARO_SHIKI_GZ_B64__: string | undefined;

/** Reads the gzipped pack `scripts/compress-shiki.mjs` writes: `{ themes, langs }` as Shiki registrations. */
export function loadGrammarsFromGz(buf: Buffer): Grammars {
  const parsed = JSON.parse(gunzipSync(buf).toString("utf8")) as Partial<Grammars>;
  if (!Array.isArray(parsed.themes) || !Array.isArray(parsed.langs)) throw new Error("Faro: shiki pack is not { themes, langs }");
  return { themes: parsed.themes, langs: parsed.langs };
}

/**
 * The grammars and themes, ~600 KB of JSON parsed when their modules first run. A bundle carries the
 * gzipped pack instead (scripts/compress-shiki.mjs); in tests or a source checkout there is no define,
 * so the pack beside this file is read, and the raw Shiki modules are the last fallback.
 */
function grammars(): Grammars {
  if (typeof __FARO_SHIKI_GZ_B64__ === "string" && __FARO_SHIKI_GZ_B64__.length > 0) {
    return loadGrammarsFromGz(Buffer.from(__FARO_SHIKI_GZ_B64__, "base64"));
  }
  try {
    const beside = join(dirname(fileURLToPath(import.meta.url)), "shiki-pack.gz");
    if (existsSync(beside)) return loadGrammarsFromGz(readFileSync(beside));
  } catch (error) {
    console.warn("Faro: syntax pack:", error);
  }
  return loadRawGrammars();
}

let highlighter: HighlighterCore | null | undefined;
/** When a diff last asked for colours (1.26: the RAM guard drops an idle highlighter). */
let lastUse = 0;

function getHighlighter(): HighlighterCore | null {
  lastUse = Date.now();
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

/** How long the highlighter has to sit unused before a soft trim drops it too. */
export const SYNTAX_IDLE_MS = 5 * 60_000;

/**
 * 1.26 RAM guard: forgets the coloured pieces, and the highlighter with its grammars (several MB
 * once built) when `dropHighlighter` or when no diff asked for colours in SYNTAX_IDLE_MS. The next
 * diff builds it again from the pack. Returns how many pieces were forgotten.
 */
export function trimSyntaxCache(dropHighlighter = false, now = Date.now()): number {
  const n = kept.size;
  kept.clear();
  if (highlighter && (dropHighlighter || now - lastUse >= SYNTAX_IDLE_MS)) {
    try {
      highlighter.dispose();
    } catch {
      // A highlighter that can't dispose is still let go.
    }
    highlighter = undefined;
  }
  return n;
}

/** Whether a highlighter is built now (tests, the RAM guard's proof). */
export function syntaxWarm(): boolean {
  return highlighter !== undefined && highlighter !== null;
}

/** Serves `faro.syntax.tokens`. */
export function registerSyntax(server: PluginServerContext): void {
  server.handle(syntaxTokens, async ({ lang, light, pieces }) => colourPieces(lang, light, pieces));
}
