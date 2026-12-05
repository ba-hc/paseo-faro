/**
 * Faro 1.24, loop 3: lessons in memory become a House Check. The notes a project's memory holds that read as
 * failures or review findings are read for what they say to avoid; a topic several of them share becomes a
 * candidate check for `.faro/config.json`. Deterministic, no model, nothing written: the memory wire offers the
 * candidate, and accepting it goes through `addRuleToConfig`. (Faro 2.0 dropped the House card and its notes.)
 */
import { createHash } from "node:crypto";
import { MAX_MESSAGE, MAX_NAME, checkPattern, codeSpans, commonPaths, sentenceOf, type ProposedCheck } from "../shared/house";

// ── Faro 1.24, loop 3: lessons in memory become a House Check ──────────────────────────────────

export type LessonNote = { id?: string; text: string; kind?: string; files?: string[] };

export type HouseRuleCandidate = {
  /** Stable for the same pattern: `house-<slug>-<hash>`. */
  id: string;
  name: string;
  pattern: string;
  /** The files the notes named, once each (at most 12). */
  files: string[];
  reason: string;
  /** How many notes share the pattern. */
  count: number;
  /** The ids of those notes, when they had any. */
  notes: string[];
  /** Ready for `.faro/config.json` `checks` (and for `addToConfig`): `paths` are the folders the files share. */
  check: ProposedCheck;
};

/** Kinds that are lessons by what they are; any other note is one only when it reads like one. */
const LESSON_KINDS = new Set(["failure", "fail", "failed", "review", "lesson", "bug", "regression", "mistake", "gotcha", "fix", "note", "rule"]);
const LESSON_WORDS = /\b(?:fail(?:s|ed|ing|ure)?|broke(?:n)?|breaks?|bug|review(?:er)?|avoid|never|don'?t|do not|instead of|regress\w*|crash\w*|nunca|evita\w*|no uses|falla\w*|rompe\w*)\b/i;
/** Just before a span, these say it is what to write, not what to avoid. */
const USE_BEFORE = /\b(?:use|prefer|call|usa|utiliza|prefiere)\s+$/i;
/** ...unless it is "never use", "don't call", "no uses". */
const NOT_BEFORE = /\b(?:never|don'?t|do not|not|no|nunca)\s+(?:use|prefer|call|usa|uses|utiliza|prefiere)\s+$/i;
const saysUse = (before: string): boolean => USE_BEFORE.test(before) && !NOT_BEFORE.test(before);
const REGEX_SPAN = /^\/((?:\\.|[^/\\\n])+)\/([ims]*)$/;
const REGEX_WORD = /\b(?:regex|regexp|pattern|patr[oó]n)\s*:?\s*\/((?:\\.|[^/\\\n])+)\/([ims]*)/gi;
const DOTTED = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(\(\))?/g;
const CALLED = /(?<![\w$.])([A-Za-z_$][\w$]{2,})\(\)/g;
const PATH_LIKE = /^[\w./-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|md|json|ya?ml|toml|lock|txt)$/i;
const CANDIDATE_FILES = 12;

type Topic = { key: string; pattern: string; flags: string; shown: string; rank: number };

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** A symbol as a pattern: escaped, with a word boundary where it starts or ends with a word character. */
function symbolTopic(raw: string, rank: number): Topic | null {
  const shown = raw.trim().replace(/\(\s*\)$/, "()");
  if (shown.length < 3 || shown.length > 50 || PATH_LIKE.test(shown) || !/[A-Za-z0-9_$]/.test(shown) || /[\r\n`]/.test(shown)) return null;
  const body = shown.endsWith("()") ? shown.slice(0, -1) : shown;
  const pattern = `${/^\w/.test(body) ? "\\b" : ""}${escapeRe(body)}${/\w$/.test(body) ? "\\b" : ""}`;
  return { key: `sym:${body.toLowerCase().replace(/\s+/g, " ")}`, pattern, flags: "", shown, rank };
}

/** What a note says to avoid: regexes it gives, code spans, then dotted names and calls in its words. */
function topicsOf(text: string): Topic[] {
  const out = new Map<string, Topic>();
  const add = (t: Topic | null): void => {
    if (t && !out.has(t.key)) out.set(t.key, t);
  };
  const regex = (src: string, flags: string): Topic => ({ key: `re:${src}/${[...new Set(flags)].sort().join("")}`, pattern: src, flags: [...new Set(flags)].sort().join(""), shown: `/${src}/${flags}`, rank: 0 });
  for (const m of text.matchAll(REGEX_WORD)) add(regex(m[1]!, m[2] ?? ""));
  for (const span of codeSpans(text)) {
    const re = REGEX_SPAN.exec(span);
    if (re) {
      add(regex(re[1]!, re[2] ?? ""));
      continue;
    }
    const at = text.indexOf(`\`${span}`);
    if (at >= 0 && saysUse(text.slice(Math.max(0, at - 30), at))) continue;
    add(symbolTopic(span, 1));
  }
  const words = text.replace(/`[^`\n]*`/g, " ");
  for (const m of words.matchAll(DOTTED)) {
    if (saysUse(words.slice(Math.max(0, m.index - 30), m.index))) continue;
    add(symbolTopic(m[1]! + (m[2] ?? ""), 2));
  }
  for (const m of words.matchAll(CALLED)) {
    if (saysUse(words.slice(Math.max(0, m.index - 30), m.index))) continue;
    add(symbolTopic(`${m[1]!}()`, 2));
  }
  return [...out.values()];
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "rule";

const clipTo = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Loop 3: the House Check that repeated lessons ask for. Notes that read as failures or review findings are read
 * for what they say to avoid (a regex they give, a code span, a dotted name or a call); a topic two or more of them
 * share becomes a candidate check, the most shared first. Patterns go through the same guard every House Check
 * does (no ReDoS shapes, valid, never matching an empty line), and one that a rule in `existingRules` has already
 * (same id or same pattern) isn't offered again. Deterministic: the same notes always give the same candidate.
 */
export function suggestHouseRuleFromNotes(notes: readonly LessonNote[], existingRules: readonly { id?: string; pattern?: string }[] = []): HouseRuleCandidate | null {
  const takenIds = new Set(existingRules.map((r) => (typeof r?.id === "string" ? r.id.toLowerCase() : "")).filter(Boolean));
  const takenPatterns = new Set(existingRules.map((r) => (typeof r?.pattern === "string" ? r.pattern : "")).filter(Boolean));
  const groups = new Map<string, { topic: Topic; members: number[] }>();
  const lessons = notes.slice(0, 2000);
  lessons.forEach((n, i) => {
    const text = typeof n?.text === "string" ? n.text.slice(0, 4000) : "";
    if (!text.trim()) return;
    const kind = typeof n.kind === "string" ? n.kind.toLowerCase() : "";
    if (!(kind && LESSON_KINDS.has(kind)) && !LESSON_WORDS.test(text)) return;
    for (const topic of topicsOf(text)) {
      const g = groups.get(topic.key) ?? { topic, members: [] };
      g.topic = g.topic.rank <= topic.rank ? g.topic : topic;
      if (!g.members.includes(i)) g.members.push(i);
      groups.set(topic.key, g);
    }
  });
  const ranked = [...groups.values()]
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length || a.topic.rank - b.topic.rank || (a.topic.key < b.topic.key ? -1 : a.topic.key > b.topic.key ? 1 : 0));
  for (const { topic, members } of ranked) {
    if (!checkPattern(topic.pattern, topic.flags).ok) continue;
    // A proposed check (`addToConfig`) carries no flags: a regex that needs them isn't proposed as one.
    if (topic.flags) continue;
    if (takenPatterns.has(topic.pattern) || takenPatterns.has(escapeRe(topic.shown))) continue;
    const id = `house-${slug(topic.shown)}-${createHash("sha1").update(`${topic.pattern}/${topic.flags}`).digest("hex").slice(0, 6)}`;
    if (takenIds.has(id)) continue;
    const name = clipTo(`Avoid ${topic.shown}`, MAX_NAME);
    const files: string[] = [];
    for (const i of members) {
      for (const f of lessons[i]!.files ?? []) {
        const clean = typeof f === "string" ? f.replace(/\\/g, "/").replace(/^\.\//, "").trim() : "";
        if (clean && !clean.startsWith("/") && !/^[A-Za-z]:/.test(clean) && !clean.split("/").includes("..") && !files.includes(clean)) files.push(clean);
      }
    }
    const first = lessons[members[0]!]!.text;
    const reason = clipTo(`${members.length} notes: ${sentenceOf(first, MAX_MESSAGE)}`, MAX_MESSAGE);
    const ids = members.map((i) => lessons[i]!.id).filter((v): v is string => typeof v === "string" && !!v);
    const shownFiles = files.slice(0, CANDIDATE_FILES);
    return { id, name, pattern: topic.pattern, files: shownFiles, reason, count: members.length, notes: ids, check: { name, pattern: topic.pattern, paths: commonPaths(files), message: reason } };
  }
  return null;
}
