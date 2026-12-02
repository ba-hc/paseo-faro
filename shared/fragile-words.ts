/**
 * The words of "Handle with care" (Faro 1.16 D), apart from the log reading in `shared/fragile.ts` so a screen
 * can say a file's line and why in the reader's language without loading that module's word lists. Plain
 * functions over the counts; `Say` is `t` on a screen and `fill` for the daemon's English.
 */

export type Level = "fragile" | "watch" | "calm";

/** What the words need to know about a file. */
export type Counts = { commits: number; fixes: number; reverts: number; soon: number };

export type Say = (en: string, vars?: Record<string, string | number>) => string;

/** English, with `{name}` filled in: what a screen without a language to pick uses. */
export const fill: Say = (en, vars) => (vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en);

/** Fixes as a whole percentage of the commits. */
export const pct = (s: Pick<Counts, "commits" | "fixes">): number => (s.commits ? Math.round((100 * s.fixes) / s.commits) : 0);

/** The phrases that screens translate. `client/i18n/fragile.ts` has each one. */
export const PHRASES = {
  fixedOnce: "Fixed once this year",
  fixedOnceSoon: "Fixed once this year, within a week of a change",
  fixedN: "Fixed {n} times this year",
  fixedNSoon: "Fixed {n} times this year, {soon} of them within a week of a change",
  facts: "{fixes} of its {commits} commits this year were fixes ({pct}%).",
  soon: "{soon} of those fixes came within a week of a change.",
  reverts: "{reverts} of them undid an earlier change.",
  ruleFragile: "Fragile means 4 or more fixes making up 30% or more of a file's commits, or 2 or more fixes within a week of a change.",
  ruleWatch: "Watch means 2 or more fixes along with a fifth of its commits, a fix within a week of a change, or a revert.",
  ruleCalm: "Calm means no pattern of fixes.",
} as const;

/** "Fixed 9 times this year, 4 of them within a week of a change". */
export function lineOf(s: Pick<Counts, "fixes" | "soon">, say: Say = fill): string {
  if (s.fixes === 1) return say(s.soon ? PHRASES.fixedOnceSoon : PHRASES.fixedOnce);
  return say(s.soon ? PHRASES.fixedNSoon : PHRASES.fixedN, { n: s.fixes, soon: s.soon });
}

/** What the level rests on, in plain sentences: the counts, then the rule that was used. */
export function explain(s: Counts & { level: Level }, say: Say = fill): string {
  const parts = [say(PHRASES.facts, { fixes: s.fixes, commits: s.commits, pct: pct(s) })];
  if (s.soon) parts.push(say(PHRASES.soon, { soon: s.soon }));
  if (s.reverts) parts.push(say(PHRASES.reverts, { reverts: s.reverts }));
  parts.push(say(s.level === "fragile" ? PHRASES.ruleFragile : s.level === "watch" ? PHRASES.ruleWatch : PHRASES.ruleCalm));
  return parts.join(" ");
}
