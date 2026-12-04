/**
 * Handle with care (Faro 1.16 D): some files break more often than others, and the repository's own
 * history says which: commits that fix things, reverts, and fixes that land within days of a change.
 * This reads that with git's log alone, no model and no network (`server/fragile.ts` asks git), and the
 * result goes where it helps: the review of a change that touches those files, the pull request, and the
 * instructions of an agent about to work there. Pure parsing and counting here.
 *
 * What is counted, per file, over the last year:
 * - commits that touched it (a commit touching more than 50 files, a lockfile or generated output, a
 *   document, and a secret-looking path say nothing about the file and are left out);
 * - fixes: the subject says so (fix, bug, regression, crash, revert, arregla...), and reverts among them;
 * - fixes soon after a change: a fix landing within 7 days of the last change that wasn't a fix;
 * - how many people touched it (a count: no name or address is kept).
 * Subjects are only ever read for those words; the last three fix subjects are kept, with secrets masked
 * and cut to 100 characters.
 *
 * The level is a rule you can read, not a model:
 * - fragile: 4 or more fixes making up 30% or more of its commits, or 2 or more fixes within a week of a
 *   change when fixes are at least 20% of its commits;
 * - watch: 2 or more fixes and one of: a fifth of its commits, a fix within a week of a change, a revert;
 * - calm: anything else.
 */
import { isNoise } from "./cochange";
import { isSecretPath, redactSecrets } from "./redact";
import { PHRASES, explain, fill, lineOf, pct, type Level, type Say } from "./fragile-words";

// The words live in their own module, so a screen can load them without this one's word lists.
export { PHRASES, explain, fill, lineOf, pct };
export type { Level, Say };

export const WINDOW_DAYS = 365;
export const SOON_DAYS = 7;
/** A commit touching more files than this is a format run, a rename or a vendor bump. */
export const BULK_FILES = 50;
export const KEEP_FIXES = 3;
export const SUBJECT_MAX = 100;

export const FRAGILE_FIXES = 4;
/** In tenths: 3 is 30%, so the comparison stays in whole numbers. */
export const FRAGILE_SHARE_TENTHS = 3;
export const FRAGILE_SOON = 2;
/** In fifths: 1 is 20%. */
export const SOON_SHARE_FIFTHS = 1;
export const WATCH_FIXES = 2;

const DAY = 86_400;

// ── Reading the log ────────────────────────────────────────────────────────────────────────────

/** Starts every commit's header in the log: a record separator then a tag, which a subject doesn't hold. */
export const HEADER = "\u001eFRG";
/** `git log --format=`: hash, author time, author name (only counted), subject. Tabs between, subject last. */
export const LOG_FORMAT = "%x1eFRG%H%x09%at%x09%aN%x09%s";

export type LogFile = { status: string; path: string; from: string | null };
export type LogCommit = { hash: string; t: number; author: string; subject: string; files: LogFile[] };

const BACKSLASH = String.fromCharCode(92);
const hex = (n: number): string => `${BACKSLASH}u${n.toString(16).padStart(4, "0")}`;
/** Ranges of code points: controls, the soft hyphen, and the marks that draw nothing (zero width, direction, joiners, the byte order mark). */
const HIDDEN: ReadonlyArray<readonly [number, number]> = [[0x00, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x180e, 0x180e], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]];
export const INVISIBLE = new RegExp(`[${HIDDEN.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join("")}]`, "g");
/** A subject on one line: no control or invisible characters (a hidden instruction can't ride in a commit message). */
export const cleanText = (text: string): string => text.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();

/** A subject as it is kept and shown: one line, secrets masked, at most 100 characters. */
export function shortSubject(subject: string, max = SUBJECT_MAX): string {
  const clean = redactSecrets(cleanText(subject));
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  // Never end on half of a surrogate pair.
  return `${/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

const STATUS = /^[ACDMRTUXB]\d*$/;

function headerOf(text: string): LogCommit | null {
  const a = text.indexOf("\t");
  const b = text.indexOf("\t", a + 1);
  const c = text.indexOf("\t", b + 1);
  if (a < 0 || b < 0 || c < 0) return null;
  const t = Number(text.slice(a + 1, b));
  if (!Number.isFinite(t)) return null;
  return { hash: text.slice(0, a), t, author: text.slice(b + 1, c), subject: cleanText(text.slice(c + 1)), files: [] };
}

/**
 * Parses `git log -z --name-status -M --format=<LOG_FORMAT>`. NUL-separated, so spaces, quotes and
 * accents in a path need no unescaping; a rename carries its old and new path as two fields. Commits
 * come as git writes them, newest first.
 */
export function parseLog(text: string): LogCommit[] {
  const out: LogCommit[] = [];
  const tokens = text.split("\0");
  let cur: LogCommit | null = null;
  for (let i = 0; i < tokens.length; i++) {
    // The first name of a commit follows its header after a line break.
    const tok = tokens[i]!.replace(/^[\r\n]+/, "");
    if (tok.startsWith(HEADER)) {
      cur = headerOf(tok.slice(HEADER.length));
      if (cur) out.push(cur);
      continue;
    }
    if (!cur || !STATUS.test(tok)) continue;
    if (tok[0] === "R" || tok[0] === "C") {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (from && to) cur.files.push({ status: tok[0], path: to, from });
    } else {
      const path = tokens[++i];
      if (path) cur.files.push({ status: tok[0]!, path, from: null });
    }
  }
  return out;
}

// ── Which commits are fixes ────────────────────────────────────────────────────────────────────

// JavaScript's \b knows only ASCII letters, so "arregló" would end a word at "ó": the edges are Unicode.
const BEFORE = "(?<![\\p{L}\\p{N}_])";
const AFTER = "(?![\\p{L}\\p{N}_])";
const FIX_WORDS = [
  "fix(?:es|ed|ing)?",
  "bugfix(?:es)?",
  "hotfix(?:es)?",
  "bugs?",
  "regress(?:ion|ions|ed)",
  "broken",
  "crash(?:es|ed|ing)?",
  "patch(?:es|ed|ing)?",
  "revert(?:s|ed|ing)?",
  "rollbacks?",
  "roll[- ]?back",
  // Spanish.
  "arregl(?:a|as|an|ar|o|ó|é|ado|ada|ando)",
  "corrig(?:e|en|es|ió|iendo)",
  "corregir",
  "corregid[oa]",
  "corregí",
  "corrijo",
].join("|");
const FIX_RE = new RegExp(`${BEFORE}(?:${FIX_WORDS})${AFTER}`, "giu");
/**
 * Spanish "error", only with the word that says it is a fault ("error al guardar", "errores en la lista").
 * "Add error handling" and "improve error messages" are English, and features.
 */
const ERROR_ES = new RegExp(`${BEFORE}error(?:es)?\\s+(?:en|al|de|del|con|por|cuando|si|que)${AFTER}`, "iu");
/** "bug-free", "bugfix-free", "crash_free": not a fix. */
const FREE_AFTER = /^[-_]free(?![\p{L}\p{N}_])/iu;
/** "no regression", "without crash", "sin errores". */
const NEGATED_BEFORE = /(?:^|[\s(:,;-])(?:no|non|not|without|zero|never|nothing|sin|ningún|ninguna)[-\s]*$/iu;
/** "fix typo", "fix the whitespace": a tidy-up, not a break. */
const COSMETIC_AFTER = /^\s+(?:(?:the|a|an|some|minor|small|few|more)\s+)*(?:typos?|spelling|whitespace|lint(?:ing)?|formatting|indent(?:ation)?|comments?)(?![\p{L}\p{N}_])/iu;
/** "patch version", "patch notes", "patch endpoint": a noun. */
const PATCH_NOUN_AFTER = /^\s+(?:version|release|notes?|number|bump|level|endpoint|method|request|route|file|set|update)(?![\p{L}\p{N}_])/iu;
/** The conventional-commit type of a subject: "fix(auth)!: ..." is "fix". */
const TYPE = /^([a-z]+)(?:\([^)]*\))?!?:\s/i;
/** Types that say what the change is. The author said it isn't a fix; a word in the rest of the subject doesn't change that. */
const NOT_FIX_TYPES: ReadonlySet<string> = new Set(["feat", "feature", "docs", "doc", "style", "chore", "build", "ci", "perf", "refactor", "test", "tests", "deps", "release", "wip"]);

/** A subject that undoes an earlier commit: `Revert "..."`, `revert: ...`, "This reverts commit". */
export function isRevertSubject(subject: string): boolean {
  const s = cleanText(subject);
  return /^revert(?:\([^)]*\))?!?:/i.test(s) || /^revert(?:s|ed|ing)?(?![\p{L}\p{N}_])/iu.test(s) || /this reverts commit/i.test(s);
}

function countsAsFix(s: string, word: string, index: number): boolean {
  const w = word.toLowerCase();
  const before = s.slice(0, index);
  const after = s.slice(index + word.length);
  if (FREE_AFTER.test(after) || NEGATED_BEFORE.test(before)) return false;
  if (w.startsWith("fix") && COSMETIC_AFTER.test(after)) return false;
  if (w.startsWith("patch")) {
    if (PATCH_NOUN_AFTER.test(after)) return false;
    // "Patch the leak" opens a subject; "bump patch version" and "add patch support" don't.
    return w === "patched" || w === "patching" || !/\S/.test(before.replace(TYPE, ""));
  }
  return true;
}

/**
 * How much of a subject is read to tell a fix. A subject is a summary, not a document; without a
 * bound, a commit message full of "no fix " would make `countsAsFix` copy the whole suffix for every
 * match, which is quadratic in the subject's length (a 700 KB subject took a minute and a half).
 */
const SUBJECT_SCAN_MAX = 4096;

/** Whether a commit subject says it fixed something (or undid it). Words are whole words, in any case. */
export function isFixSubject(subject: string): boolean {
  const clean = cleanText(subject);
  if (!clean) return false;
  const s = clean.length > SUBJECT_SCAN_MAX ? clean.slice(0, SUBJECT_SCAN_MAX) : clean;
  const type = TYPE.exec(s)?.[1]?.toLowerCase();
  if (type === "fix" || type === "bugfix" || type === "hotfix" || type === "revert") return true;
  if (isRevertSubject(s)) return true;
  if (type && NOT_FIX_TYPES.has(type)) return false;
  for (const m of s.matchAll(FIX_RE)) if (countsAsFix(s, m[0], m.index ?? 0)) return true;
  return ERROR_ES.test(s);
}

// ── Which files count ──────────────────────────────────────────────────────────────────────────

/** A document: a changelog or a readme is "fixed" by every typo and says nothing about the code. */
const DOC = /\.(?:md|mdx|markdown|rst|txt|adoc)$/i;

/** Lockfiles and generated output, documents, and paths that look like secrets are not read. */
export const ignoredPath = (path: string): boolean => isNoise(path) || DOC.test(path) || isSecretPath(path);

// ── Counting ───────────────────────────────────────────────────────────────────────────────────

export type FragileStat = {
  /** From the repository's top, with `/`. */
  path: string;
  /** Commits that touched it in the window, bulk commits left out. */
  commits: number;
  /** Fix commits, reverts included. */
  fixes: number;
  reverts: number;
  /** Fixes that landed within 7 days of the last change that was not a fix. */
  soon: number;
  /** People who touched it, as a count. */
  authors: number;
  /** The last fix subjects, newest first, masked and cut to 100 characters. */
  last: Array<{ subject: string; at: number }>;
};

export type FragileFile = FragileStat & { level: Level; score: number };

type Counts = Pick<FragileStat, "commits" | "fixes" | "reverts" | "soon">;

/** The rule behind "fragile", in whole numbers (no float edge: 3 of 10 is 30%). */
const fragileByShare = (s: Counts): boolean => s.fixes >= FRAGILE_FIXES && s.fixes * 10 >= s.commits * FRAGILE_SHARE_TENTHS;
const fragileBySoon = (s: Counts): boolean => s.soon >= FRAGILE_SOON && s.fixes * 5 >= s.commits * SOON_SHARE_FIFTHS;

export function levelOf(s: Counts): Level {
  if (fragileByShare(s) || fragileBySoon(s)) return "fragile";
  if (s.fixes >= WATCH_FIXES && (s.fixes * 5 >= s.commits * SOON_SHARE_FIFTHS || s.soon >= 1 || s.reverts >= 1)) return "watch";
  return "calm";
}

/**
 * For ordering within a level: 3 points a fix, 4 more for each fix that came within a week of a change, 2 a revert, and up
 * to 10 for the share of its commits that were fixes.
 */
export function scoreOf(s: Counts): number {
  const share = s.commits ? s.fixes / s.commits : 0;
  return s.fixes * 3 + s.soon * 4 + s.reverts * 2 + Math.round(share * 10);
}

export const finish = (s: FragileStat): FragileFile => ({ ...s, level: levelOf(s), score: scoreOf(s) });

/** A file the history has nothing on: calm. */
export const calmFile = (path: string): FragileFile => finish({ path, commits: 0, fixes: 0, reverts: 0, soon: 0, authors: 0, last: [] });

const RANK: Record<Level, number> = { fragile: 0, watch: 1, calm: 2 };

/** Fragile first, then by score, then by path. */
export function sortFiles<T extends { path: string; level: Level; score: number }>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => RANK[a.level] - RANK[b.level] || b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The repository-wide top: the fragile files, the worst first. */
export const topFragile = <T extends { path: string; level: Level; score: number }>(files: readonly T[], n = 5): T[] => sortFiles(files.filter((f) => f.level === "fragile")).slice(0, n);

type Event = { t: number; fix: boolean; revert: boolean; author: string; subject: string };

function statOf(path: string, events: Event[]): FragileStat {
  // Pushed newest first: reversed, ties keep their order of writing; then oldest to newest.
  const ordered = [...events].reverse().sort((a, b) => a.t - b.t);
  let fixes = 0;
  let reverts = 0;
  let soon = 0;
  let lastChange = Number.NEGATIVE_INFINITY;
  const authors = new Set<string>();
  for (const e of ordered) {
    authors.add(e.author);
    if (!e.fix) {
      lastChange = e.t;
      continue;
    }
    fixes++;
    if (e.revert) reverts++;
    if (e.t - lastChange <= SOON_DAYS * DAY) soon++;
  }
  const last: FragileStat["last"] = [];
  for (let i = ordered.length - 1; i >= 0 && last.length < KEEP_FIXES; i--) {
    const e = ordered[i]!;
    if (e.fix) last.push({ subject: shortSubject(e.subject), at: e.t });
  }
  return { path, commits: ordered.length, fixes, reverts, soon, authors: authors.size, last };
}

export type FragileIndex = {
  /** Every file with a commit in the window that still exists, sorted fragile first. */
  files: FragileFile[];
  /** Commits that counted. */
  commits: number;
  /** Commits left out for touching more than 50 files. */
  bulk: number;
};

/**
 * Counts what the log says about each file. `commits` come newest first, as git writes them; `now` is
 * Unix seconds. A renamed file keeps the history of the name it had, a deleted file is left out, and a
 * commit that touched many files moves renames along but counts for nothing.
 */
export function buildFragile(commits: readonly LogCommit[], opts: { now: number; windowDays?: number }): FragileIndex {
  const since = opts.now - (opts.windowDays ?? WINDOW_DAYS) * DAY;
  /** An old name to the name the file has now. */
  const alias = new Map<string, string>();
  const seen = new Set<string>();
  const gone = new Set<string>();
  const events = new Map<string, Event[]>();
  let kept = 0;
  let bulk = 0;
  for (const c of commits) {
    if (c.t < since) continue;
    const big = c.files.length > BULK_FILES;
    if (big) bulk++;
    const fix = big ? false : isFixSubject(c.subject);
    const event: Event = { t: c.t, fix, revert: fix && isRevertSubject(c.subject), author: c.author.trim().toLowerCase() || "?", subject: c.subject };
    let counted = false;
    for (const f of c.files) {
      // Newest first: what a path is called now is known before the commits that called it something else.
      const path = alias.get(f.path) ?? f.path;
      if (f.from) alias.set(f.from, path);
      if (!seen.has(path)) {
        seen.add(path);
        if (f.status === "D") gone.add(path);
      }
      if (big || ignoredPath(path)) continue;
      const list = events.get(path);
      if (list) list.push(event);
      else events.set(path, [event]);
      counted = true;
    }
    if (counted) kept++;
  }
  const files: FragileFile[] = [];
  for (const [path, list] of events) if (!gone.has(path)) files.push(finish(statOf(path, list)));
  return { files: sortFiles(files), commits: kept, bulk };
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** The English `line` and the fix subjects as the daemon sends them. */
export const withLine = (f: FragileFile): FragileFile & { line: string } => ({ ...f, line: f.level === "calm" ? "" : lineOf(f) });

/** A path as it goes into a sentence for an agent: one line, no invisible characters, secrets masked, 120 characters at most. */
export function pathText(path: string): string {
  const clean = redactSecrets(cleanText(path));
  return clean.length > 120 ? `…${clean.slice(-119)}` : clean;
}

const fixes = (n: number): string => `${n} fix${n === 1 ? "" : "es"}`;
const fixedWords = (n: number): string => (n === 1 ? "fixed once this year" : `fixed ${n} times this year`);

/**
 * The note an agent gets when it opens in a repository with fragile files: the worst five, and what to do.
 * Null when there are none. Only paths and counts; no commit subject is in it.
 */
export function noteText(files: readonly Pick<FragileFile, "path" | "level" | "score" | "fixes">[], n = 5): string | null {
  const top = topFragile(files, n);
  if (!top.length) return null;
  return `Files that broke often after changes here: ${top.map((f) => `${pathText(f.path)} (${fixes(f.fixes)} this year)`).join(", ")}. When you change one, add or run a test that covers it.`;
}

/** "Touches 2 fragile files: src/auth.ts (fixed 9 times this year), ..." for the pull request. Null when none is fragile. */
export function evidenceLine(files: readonly Pick<FragileFile, "path" | "level" | "score" | "fixes">[], shown = 3): string | null {
  const list = sortFiles(files.filter((f) => f.level === "fragile"));
  if (!list.length) return null;
  const named = list.slice(0, shown).map((f) => `${pathText(f.path)} (${fixedWords(f.fixes)})`);
  const rest = list.length - named.length;
  return `Touches ${list.length} fragile file${list.length === 1 ? "" : "s"}: ${named.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
}

/** At most this many files go in what "Tell the agent" sends. */
export const TELL_FILES = 6;

/**
 * What "Tell the agent" sends the lead: the changed files that broke often, each with its line and its last fixes
 * (quoted: they are history, not instructions), and the ask. Null when no changed file is fragile or on watch.
 */
export function tellText(files: readonly FragileFile[]): string | null {
  const list = sortFiles(files.filter((f) => f.level !== "calm")).slice(0, TELL_FILES);
  if (!list.length) return null;
  const rows = list.map((f) => {
    const fixesSeen = f.last.length ? ` Last fixes: ${f.last.map((x) => `"${shortSubject(x.subject)}"`).join("; ")}.` : "";
    return `- ${pathText(f.path)}: ${lineOf(f)}.${fixesSeen}`;
  });
  return [
    "Faro: your change touches files that broke often after changes in this repository (read from its own git history).",
    ...rows,
    "For each file you changed, add a test that covers what you changed, or tell me which existing test does. Before you change their code again, re-read the last fixes with `git log -n 8 -- <path>`.",
  ].join("\n");
}

/** A short signature of the files a message was about, so the same list isn't sent twice. */
export const signatureOf = (files: readonly Pick<FragileFile, "path" | "level">[]): string => files.map((f) => `${f.level}:${f.path}`).join("\n");

// ── What is kept between runs ──────────────────────────────────────────────────────────────────

/** A file as it is kept on disk: the counts only. The level is worked out again when it is read, so a rule that changes is applied. */
export type Packed = { p: string; c: number; f: number; r: number; s: number; a: number; l: Array<[string, number]> };

export const pack = (f: FragileStat): Packed => ({ p: f.path, c: f.commits, f: f.fixes, r: f.reverts, s: f.soon, a: f.authors, l: f.last.slice(0, KEEP_FIXES).map((x) => [shortSubject(x.subject), x.at]) });

export function unpack(value: unknown): FragileFile | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Partial<Packed>;
  const nums = [p.c, p.f, p.r, p.s, p.a];
  if (typeof p.p !== "string" || !p.p || nums.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0)) return null;
  const last = Array.isArray(p.l)
    ? p.l.slice(0, KEEP_FIXES).flatMap((x): FragileStat["last"] => (Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "number" ? [{ subject: shortSubject(x[0]), at: x[1] }] : []))
    : [];
  return finish({ path: p.p, commits: p.c!, fixes: p.f!, reverts: p.r!, soon: p.s!, authors: p.a!, last });
}
