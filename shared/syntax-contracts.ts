import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The grammars the daemon colours code with (server/syntax.ts). `tsx` reads .ts, .tsx, .js and .jsx. */
export const SYNTAX_LANGS = ["tsx", "json", "jsonc", "css", "scss", "python", "go", "rust", "shellscript", "yaml", "toml", "sql", "markdown", "docker"] as const;
export type SyntaxLang = (typeof SYNTAX_LANGS)[number];

/** How much code one call may colour, in all: a larger diff stays plain. */
export const SYNTAX_MAX_CHARS = 400_000;

/**
 * One run of a colour: its text, then its colour's place in `palette` times 4, plus 1 for italic and 2
 * for bold. Tuples, not objects: a large diff is thousands of runs, and each one crosses the wire.
 */
const run = z.tuple([z.string(), z.number().int().min(0).max(4096)]);

/**
 * Syntax colours for pieces of code (1.19): Shiki on the daemon, so the app doesn't carry ~730 KB of
 * grammars and a regex engine, and phones get colours too. Each piece comes back as its lines, each
 * line as runs; null where a piece couldn't be read. Colours depend only on the code, the language
 * and light or dark, so an answer is kept for any host.
 */
export const syntaxTokens = defineRpc({
  name: "faro.syntax.tokens",
  input: z.object({
    lang: z.enum(SYNTAX_LANGS),
    light: z.boolean(),
    pieces: z.array(z.string().max(SYNTAX_MAX_CHARS)).max(500),
  }),
  output: z.object({
    palette: z.array(z.string().max(32)).max(1024),
    pieces: z.array(z.array(z.array(run)).nullable()),
  }),
});

export type SyntaxOut = z.output<typeof syntaxTokens.output>;
