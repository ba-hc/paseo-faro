/**
 * House checks (Faro 1.17 D): your team's own rules, checked on the lines a branch adds, and a way to learn
 * them from the review notes you keep writing by hand. Pure logic; the daemon runs git, keeps the notes and
 * writes the config (server/house.ts). No model reads anything here and nothing leaves the machine.
 *
 *   "checks": [{ "name": "No console.log in src", "pattern": "console\\.log\\(", "paths": ["src/**"],
 *                "exclude": ["**\/*.test.*"], "message": "Use log() from src/log.ts", "flags": "i" }]
 *
 * A pattern is a JavaScript regex of at most 200 characters that can't run away on a long line (a static guard
 * refuses `(a+)+` and its kin), matched against each added line cut to 2,000 characters. A line opts out with
 * `faro-allow: <check name>` on it or on the line above.
 */
import type { FileDiff } from "./hardchecks";
import { redactSecrets } from "./redact";
import { stripAccents as unaccented } from "./util";

export const MAX_CHECKS = 20;
export const MAX_NAME = 60;
export const MAX_PATTERN = 200;
export const MAX_MESSAGE = 200;
export const MAX_GLOBS = 20;
export const MAX_GLOB = 200;
/** A line is cut to this before a pattern sees it. */
export const MAX_LINE = 2000;
/** A finding shows at most this much of the line. */
export const SHOWN_LINE = 160;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}\u2026` : text);

export type HouseCheck = {
  name: string;
  pattern: string;
  /** Only `i`, `m` and `s`. */
  flags: string;
  /** Globs the file must match one of; none means every file. */
  paths: string[];
  /** Globs that take a file out again. */
  exclude: string[];
  /** What to do instead, shown with each finding; may be empty. */
  message: string;
};

// ── Sets of characters, to tell whether two parts of a pattern can match the same text ─────────

type Ranges = Array<[number, number]>;
const TOP = 0x10ffff;
const ALL: Ranges = [[0, TOP]];

function merge(list: Ranges): Ranges {
  const sorted = list.filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0]);
  const out: Ranges = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const union = (...lists: Ranges[]): Ranges => merge(lists.flat() as Ranges);

function complement(list: Ranges): Ranges {
  const out: Ranges = [];
  let next = 0;
  for (const [a, b] of merge(list)) {
    if (a > next) out.push([next, a - 1]);
    next = b + 1;
  }
  if (next <= TOP) out.push([next, TOP]);
  return out;
}

function intersects(a: Ranges, b: Ranges): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i]![1] < b[j]![0]) i++;
    else if (b[j]![1] < a[i]![0]) j++;
    else return true;
  }
  return false;
}

const sameSet = (a: Ranges, b: Ranges): boolean => a.length === b.length && a.every((x, i) => x[0] === b[i]![0] && x[1] === b[i]![1]);

/** Adds the other case of every ASCII letter in the set: what the `i` flag makes equal. */
function fold(list: Ranges): Ranges {
  const extra: Ranges = [];
  for (const [a, b] of list) {
    const upLo = Math.max(a, 65);
    const upHi = Math.min(b, 90);
    if (upLo <= upHi) extra.push([upLo + 32, upHi + 32]);
    const loLo = Math.max(a, 97);
    const loHi = Math.min(b, 122);
    if (loLo <= loHi) extra.push([loLo - 32, loHi - 32]);
  }
  return merge([...list, ...extra]);
}

const DIGIT: Ranges = [[48, 57]];
const WORD: Ranges = [[48, 57], [65, 90], [95, 95], [97, 122]];
const SPACE: Ranges = merge([[9, 13], [32, 32], [160, 160], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]);
const NOT_DOT: Ranges = [[10, 10], [13, 13], [0x2028, 0x2029]];

// ── Reading a pattern (JavaScript syntax without the `u` flag) ─────────────────────────────────

type Atom =
  | { k: "set"; set: Ranges; lit: string | null }
  | { k: "zero" }
  | { k: "look"; alts: Seq[] }
  | { k: "group"; alts: Seq[] }
  | { k: "backref" };
type Item = { atom: Atom; min: number; max: number };
type Seq = Item[];

/** A pattern the guard won't take; `why` is one of the `PatternWhy` codes. */
class Refused extends Error {
  why: PatternWhy;
  constructor(why: PatternWhy) {
    super(why);
    this.why = why;
  }
}

/** A count above this is "as many as there are": the guard treats it as open-ended. */
const OPEN = 100;

function parseRegex(src: string, icase: boolean, dotAll: boolean): Seq[] {
  let i = 0;
  const fail = (why: PatternWhy): never => {
    throw new Refused(why);
  };
  const lit = (code: number): Atom => ({ k: "set", set: icase ? fold([[code, code]]) : [[code, code]], lit: String.fromCharCode(code) });
  const cls = (set: Ranges): Atom => ({ k: "set", set, lit: null });

  function escape(inClass: boolean): Atom {
    const c = src[i++];
    if (c === undefined) return fail("invalid");
    switch (c) {
      case "d":
        return cls(DIGIT);
      case "D":
        return cls(complement(DIGIT));
      case "w":
        return cls(WORD);
      case "W":
        return cls(complement(WORD));
      case "s":
        return cls(SPACE);
      case "S":
        return cls(complement(SPACE));
      case "b":
        return inClass ? lit(8) : { k: "zero" };
      case "B":
        return inClass ? lit(66) : { k: "zero" };
      case "n":
        return lit(10);
      case "r":
        return lit(13);
      case "t":
        return lit(9);
      case "v":
        return lit(11);
      case "f":
        return lit(12);
      case "0":
        return lit(0);
      case "k":
        if (src[i] === "<") return fail("backref");
        return lit(107);
      case "c": {
        const x = src[i];
        if (x && /[A-Za-z]/.test(x)) {
          i++;
          return lit(x.charCodeAt(0) % 32);
        }
        // A lone `\c` is a backslash followed by the letter c.
        i--;
        return lit(92);
      }
      case "x": {
        const h = /^[0-9a-fA-F]{2}/.exec(src.slice(i, i + 2));
        if (!h) return lit(120);
        i += 2;
        return lit(parseInt(h[0], 16));
      }
      case "u": {
        const h = /^[0-9a-fA-F]{4}/.exec(src.slice(i, i + 4));
        if (!h) return lit(117);
        i += 4;
        return lit(parseInt(h[0], 16));
      }
      default:
        if (c >= "1" && c <= "9") return fail("backref");
        return lit(c.charCodeAt(0));
    }
  }

  function charClass(): Atom {
    let negate = false;
    if (src[i] === "^") {
      negate = true;
      i++;
    }
    const parts: Ranges[] = [];
    const one = (): { code: number | null; set: Ranges } => {
      const ch = src[i++]!;
      if (ch !== "\\") return { code: ch.charCodeAt(0), set: [] };
      const a = escape(true);
      return a.k === "set" && a.lit !== null ? { code: a.lit.charCodeAt(0), set: [] } : { code: null, set: a.k === "set" ? a.set : [] };
    };
    while (i < src.length && src[i] !== "]") {
      const a = one();
      if (a.code !== null && src[i] === "-" && src[i + 1] !== undefined && src[i + 1] !== "]") {
        i++;
        const b = one();
        if (b.code !== null) parts.push([[a.code, b.code]]);
        // `[a-\d]` is a, a dash and the class.
        else parts.push([[a.code, a.code]], [[45, 45]], b.set);
        continue;
      }
      parts.push(a.code !== null ? [[a.code, a.code]] : a.set);
    }
    if (src[i] !== "]") fail("invalid");
    i++;
    let set = union(...parts);
    if (icase) set = fold(set);
    return cls(negate ? complement(set) : set);
  }

  function atom(depth: number): Atom {
    const ch = src[i++]!;
    switch (ch) {
      case "^":
      case "$":
        return { k: "zero" };
      case ".":
        return cls(dotAll ? ALL : complement(NOT_DOT));
      case "[":
        return charClass();
      case "\\":
        return escape(false);
      case "(": {
        let look = false;
        if (src[i] === "?") {
          const n = src[i + 1];
          if (n === ":") i += 2;
          else if (n === "=" || n === "!") {
            look = true;
            i += 2;
          } else if (n === "<" && (src[i + 2] === "=" || src[i + 2] === "!")) {
            look = true;
            i += 3;
          } else if (n === "<") {
            const end = src.indexOf(">", i);
            if (end < 0) fail("invalid");
            i = end + 1;
          } else fail("invalid");
        }
        const alts = alternatives(depth + 1);
        if (src[i] !== ")") fail("invalid");
        i++;
        return look ? { k: "look", alts } : { k: "group", alts };
      }
      default:
        return lit(ch.charCodeAt(0));
    }
  }

  function quantifier(): { min: number; max: number } {
    const ch = src[i];
    let min = 1;
    let max = 1;
    if (ch === "*") {
      min = 0;
      max = Infinity;
      i++;
    } else if (ch === "+") {
      max = Infinity;
      i++;
    } else if (ch === "?") {
      min = 0;
      i++;
    } else if (ch === "{") {
      const m = /^\{(\d{1,9})(?:(,)(\d{0,9}))?\}/.exec(src.slice(i, i + 24));
      // A `{` that isn't a count is the character itself.
      if (!m) return { min: 1, max: 1 };
      i += m[0].length;
      min = Number(m[1]);
      max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
    } else return { min: 1, max: 1 };
    // A lazy `?` changes which way it backtracks first, not what it can match.
    if (src[i] === "?") i++;
    if (max !== Infinity && max > OPEN) max = Infinity;
    return { min, max };
  }

  function alternatives(depth: number): Seq[] {
    if (depth > 12) fail("deep");
    const alts: Seq[] = [[]];
    while (i < src.length) {
      const ch = src[i]!;
      if (ch === ")") {
        if (depth === 0) fail("invalid");
        break;
      }
      if (ch === "|") {
        i++;
        alts.push([]);
        continue;
      }
      const a = atom(depth);
      const q = quantifier();
      alts[alts.length - 1]!.push({ atom: a, min: q.min, max: q.max });
    }
    return alts;
  }

  const alts = alternatives(0);
  if (i < src.length) fail("invalid");
  return alts;
}

// ── The guard ──────────────────────────────────────────────────────────────────────────────────

export type PatternWhy =
  | "type"
  | "empty"
  | "long"
  | "control"
  | "flags"
  | "invalid"
  | "deep"
  | "backref"
  | "nested"
  | "alternation"
  | "repeat"
  | "adjacent"
  | "many"
  | "empty-match";

const MAX_OPEN_REPEATS = 6;

/** Why a pattern is refused, in a sentence of Faro's. */
export const PATTERN_WHY: Readonly<Record<PatternWhy, string>> = {
  type: "A pattern is text.",
  empty: "The pattern is empty.",
  long: `A pattern is at most ${MAX_PATTERN} characters.`,
  control: "A pattern has no line breaks or control characters.",
  flags: "Flags can only be i, m or s.",
  invalid: "That isn't a valid regular expression.",
  deep: "The groups nest too deeply.",
  backref: "A pattern can't use a backreference such as \\1.",
  nested: "A repeat inside a repeat can run for a very long time on a long line, as (a+)+ does.",
  alternation: "Alternatives that can match the same text inside a repeat can run for a very long time.",
  repeat: "A repeated group that can match nothing can run for a very long time.",
  adjacent: "Open-ended repeats of the same characters next to each other can run for a very long time.",
  many: `A pattern has at most ${MAX_OPEN_REPEATS} open-ended repeats (* or +).`,
  "empty-match": "The pattern matches an empty line, so it would match every line.",
};

export type PatternVerdict = { ok: true } | { ok: false; why: PatternWhy };

const nullableAtom = (a: Atom): boolean => (a.k === "set" ? false : a.k === "group" ? a.alts.some(nullableSeq) : true);
const nullableItem = (it: Item): boolean => it.min === 0 || nullableAtom(it.atom);
function nullableSeq(seq: Seq): boolean {
  return seq.every((it) => it.max === 0 || nullableItem(it));
}

function allChars(a: Atom): Ranges {
  if (a.k === "set") return a.set;
  if (a.k === "backref") return ALL;
  if (a.k === "zero") return [];
  return union(...a.alts.flatMap((s) => s.map((it) => allChars(it.atom))));
}

/** What can begin a non-empty match of the sequence. */
function firstOf(seq: Seq): Ranges {
  let out: Ranges = [];
  for (const it of seq) {
    if (it.max === 0) continue;
    const a = it.atom;
    out = union(out, a.k === "set" ? a.set : a.k === "backref" ? ALL : a.k === "group" ? union(...a.alts.map(firstOf)) : []);
    if (!nullableItem(it)) break;
  }
  return out;
}

/** The characters of an item whose length can vary (`a+`, `a?`, a group repeated a variable number of times); none for any other. */
function varSet(it: Item): Ranges {
  const a = it.atom;
  if (a.k === "set") return it.max > it.min ? a.set : [];
  if (a.k === "backref") return ALL;
  if (a.k === "group") return union(...a.alts.map(tailVar), it.max > it.min ? allChars(a) : []);
  return [];
}

/** What the end of a match of the sequence can keep consuming by a variable amount: what the next round of a repeat could take over. */
function tailVar(seq: Seq): Ranges {
  let out: Ranges = [];
  for (let k = seq.length - 1; k >= 0; k--) {
    const it = seq[k]!;
    if (it.max === 0) continue;
    out = union(out, varSet(it));
    if (!nullableItem(it)) break;
  }
  return out;
}

/** Whether, inside the sequence, something that can match more or less is followed by something that could match the same characters. */
function ambiguousInside(seq: Seq): boolean {
  for (let k = 0; k < seq.length; k++) {
    const it = seq[k]!;
    if (it.max === 0) continue;
    const a = it.atom;
    if ((a.k === "group" || a.k === "look") && a.alts.some(ambiguousInside)) return true;
    const v = varSet(it);
    if (v.length && intersects(v, firstOf(seq.slice(k + 1)))) return true;
  }
  return false;
}

/** The text of a sequence of plain characters (lower case when the `i` flag makes the cases one), or null when it has anything else. */
function plainText(seq: Seq, icase: boolean): string | null {
  let out = "";
  for (const it of seq) {
    if (it.atom.k !== "set" || it.atom.lit === null || it.min !== 1 || it.max !== 1) return null;
    out += icase ? it.atom.lit.toLowerCase() : it.atom.lit;
  }
  return out;
}

/** Whether a group that repeats can be split into rounds in more than one way. */
function loopWhy(alts: Seq[], icase: boolean): PatternWhy | null {
  if (alts.some(nullableSeq)) return "repeat";
  let first: Ranges = [];
  let tail: Ranges = [];
  for (const s of alts) {
    first = union(first, firstOf(s));
    tail = union(tail, tailVar(s));
  }
  if (intersects(first, tail) || alts.some(ambiguousInside)) return "nested";
  for (let a = 0; a < alts.length; a++) {
    for (let b = a + 1; b < alts.length; b++) {
      const x = plainText(alts[a]!, icase);
      const y = plainText(alts[b]!, icase);
      // Two fixed texts clash only when one starts the other (`a|ab`); `foo|fob` can't be split two ways.
      if (x !== null && y !== null ? x.startsWith(y) || y.startsWith(x) : intersects(firstOf(alts[a]!), firstOf(alts[b]!))) return "alternation";
    }
  }
  return null;
}

type Walk = { open: number; icase: boolean };

function inspectAlts(alts: Seq[], count: Walk): PatternWhy | null {
  for (const seq of alts) {
    const why = inspectSeq(seq, count);
    if (why) return why;
  }
  return null;
}

function inspectSeq(seq: Seq, count: Walk): PatternWhy | null {
  /** The open-ended repeats in a row whose characters overlap: each pair of them splits a line in more ways. */
  let run: Ranges[] = [];
  for (const it of seq) {
    if (it.max === 0) continue;
    const a = it.atom;
    if (it.max === Infinity) count.open++;
    if (a.k === "group" || a.k === "look") {
      const why = inspectAlts(a.alts, count);
      if (why) return why;
      if (a.k === "group" && it.max > 1) {
        const loop = loopWhy(a.alts, count.icase);
        if (loop) return loop;
      }
      if (a.k === "group") run = [];
      continue;
    }
    if (a.k === "set" && it.max === Infinity) {
      const prev = run[run.length - 1];
      run = prev && intersects(prev, a.set) ? [...run, a.set] : [a.set];
      if (run.length >= 3 || (run.length === 2 && sameSet(run[0]!, run[1]!))) return "adjacent";
    } else if (a.k !== "zero") run = [];
  }
  return null;
}

/** Strings a pattern must not match: an empty line, a word, a number, a space. */
const PROBES = ["", "a", "1", " ", "_", "-", "x"];

/**
 * Whether a pattern is one Faro will run on every added line. A conservative static check: it refuses a repeat
 * inside a repeat (`(a+)+`, `(.*)*`, `(\w+\s?)*`), alternatives that can match the same text inside a repeat
 * (`(a|a)*`, `(\w|\d)+`), a group that repeats while able to match nothing, three open-ended repeats of
 * overlapping characters in a row, more than 6 open-ended repeats, backreferences, and patterns that match
 * an empty line. Some safe patterns are refused too; a fixed word, a character class or `\w{1,20}` is never.
 * Flags may be `i`, `m` and `s` only: Faro adds none of its own and never `g` or `y`.
 */
export function checkPattern(pattern: unknown, flags: unknown = ""): PatternVerdict {
  const bad = (why: PatternWhy): PatternVerdict => ({ ok: false, why });
  if (typeof pattern !== "string") return bad("type");
  if (!pattern) return bad("empty");
  if (pattern.length > MAX_PATTERN) return bad("long");
  if (CONTROL.test(pattern)) return bad("control");
  if (typeof flags !== "string" || !/^[ims]*$/.test(flags) || new Set(flags).size !== flags.length) return bad("flags");
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch {
    return bad("invalid");
  }
  const count: Walk = { open: 0, icase: flags.includes("i") };
  try {
    const why = inspectAlts(parseRegex(pattern, flags.includes("i"), flags.includes("s")), count);
    if (why) return bad(why);
  } catch (error) {
    // Anything the reader doesn't understand is refused, not run.
    return bad(error instanceof Refused ? error.why : "invalid");
  }
  if (count.open > MAX_OPEN_REPEATS) return bad("many");
  for (const probe of PROBES) {
    const m = re.exec(probe);
    if (m && m[0] === "") return bad("empty-match");
  }
  return { ok: true };
}

/** The regular expression for a pattern the guard accepts, or null. */
export function compilePattern(pattern: string, flags = ""): RegExp | null {
  if (!checkPattern(pattern, flags).ok) return null;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

// ── Globs: `**`, `*`, `?` and `{a,b}` ──────────────────────────────────────────────────────────

/** At most this many `*` runs (a `**` counts once), as in shared/router.ts: more makes a backtracking matcher quadratic. */
const MAX_GLOB_STARS = 3;
/** Braces nested this way are harmless; expanding more alternatives than this is not. */
const MAX_GLOB_CHOICES = 64;

/** A compiled glob: `test` is non-backtracking, so a hostile path can't make a check hang. */
export type PathGlob = { test(path: string): boolean };

type GlobPart = { k: "lit"; ch: string } | { k: "any" } | { k: "star" };
type GlobSeg = { k: "globstar" } | { k: "part"; parts: GlobPart[] };

/** The choices of a paired `{a,b}`, nested ones included; null when there are too many to try. */
function expandBraces(text: string): string[] | null {
  const out: string[] = [];
  const add = (one: string): boolean => {
    if (out.length >= MAX_GLOB_CHOICES) return false;
    out.push(one);
    return true;
  };
  const walk = (part: string): boolean => {
    const open = part.indexOf("{");
    if (open < 0) return add(part);
    let depth = 0;
    let close = -1;
    for (let i = open; i < part.length; i++) {
      if (part[i] === "{") depth++;
      else if (part[i] === "}" && --depth === 0) {
        close = i;
        break;
      }
    }
    if (close < 0) return add(part);
    const before = part.slice(0, open);
    const after = part.slice(close + 1);
    const options: string[] = [];
    let from = open + 1;
    depth = 0;
    for (let i = open + 1; i < close; i++) {
      if (part[i] === "{") depth++;
      else if (part[i] === "}") depth--;
      else if (part[i] === "," && depth === 0) {
        options.push(part.slice(from, i));
        from = i + 1;
      }
    }
    options.push(part.slice(from, close));
    for (const option of options) if (!walk(`${before}${option}${after}`)) return false;
    return true;
  };
  return walk(text) ? out : null;
}

/** The glob as folder segments; `*`/`?` inside one, `**` as any number of whole folders. */
function globSegments(text: string, anywhere: boolean): GlobSeg[] {
  const parts = (anywhere ? `**/${text}` : text).split("/");
  const out: GlobSeg[] = [];
  for (const part of parts) {
    if (/^\*{2,}$/.test(part)) {
      if (out[out.length - 1]?.k !== "globstar") out.push({ k: "globstar" });
      continue;
    }
    const tokens: GlobPart[] = [];
    for (const ch of part) {
      if (ch === "*") {
        if (tokens[tokens.length - 1]?.k !== "star") tokens.push({ k: "star" });
      } else if (ch === "?") tokens.push({ k: "any" });
      else tokens.push({ k: "lit", ch });
    }
    out.push({ k: "part", parts: tokens });
  }
  return out;
}

/** One folder name against one segment: greedy, iterative, and never exponential. */
function matchSegment(tokens: readonly GlobPart[], text: string): boolean {
  let t = 0;
  let c = 0;
  let star = -1;
  let mark = 0;
  while (c < text.length) {
    const token = tokens[t];
    if (token && (token.k === "any" || (token.k === "lit" && token.ch === text[c]))) {
      t++;
      c++;
    } else if (token?.k === "star") {
      star = t++;
      mark = c;
    } else if (star >= 0) {
      t = star + 1;
      c = ++mark;
    } else return false;
  }
  while (tokens[t]?.k === "star") t++;
  return t === tokens.length;
}

/** All folder names against all segments, as a small NFA over path positions. */
function matchSegments(segments: readonly GlobSeg[], path: readonly string[]): boolean {
  let states = new Uint8Array(path.length + 1);
  states[0] = 1;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const next = new Uint8Array(path.length + 1);
    if (segment.k === "globstar") {
      // A `**` at the top can match nothing; one after a folder needs the slash before it.
      let seen = false;
      for (let j = 0; j <= path.length; j++) {
        if (states[j] && (i === 0 || j < path.length)) seen = true;
        if (seen) next[j] = 1;
      }
    } else {
      for (let j = 0; j < path.length; j++) if (states[j] && matchSegment(segment.parts, path[j]!)) next[j + 1] = 1;
    }
    states = next;
  }
  return states[path.length] === 1;
}

/**
 * A glob over paths written with `/`. `*` is any run of characters inside one folder name, `?` one such
 * character, `**` any number of folders (`src/**` is everything under src, `**` + `/x` is x at any depth),
 * and `{a,b}` is a choice. Like a .gitignore line, a glob with no `/` matches a name at any depth (`*.ts`),
 * and one with a `/` starts at the project's top. Null when it is empty, over 200 characters, has more than
 * 3 `*` runs or nests choices more than 3 deep. Matching is a linear NFA, not a backtracking regular
 * expression: eight stars made the old matcher take minutes on a 1,000-character path.
 */
export function compileGlob(glob: string): PathGlob | null {
  let g = glob.trim().replace(/\\/g, "/");
  if (!g || g.length > MAX_GLOB || CONTROL.test(g)) return null;
  g = g.replace(/^(?:\.\/)+/, "");
  let rooted = false;
  if (g.startsWith("/")) {
    g = g.replace(/^\/+/, "");
    rooted = true;
  }
  if (!g) return null;
  if (g.endsWith("/")) g += "**";
  if ((g.match(/\*+/g) ?? []).length > MAX_GLOB_STARS) return null;
  // Braces count only when they pair up; otherwise they are plain characters.
  let depth = 0;
  let deepest = 0;
  let paired = true;
  for (const ch of g) {
    if (ch === "{") deepest = Math.max(deepest, ++depth);
    else if (ch === "}" && --depth < 0) paired = false;
  }
  if (depth !== 0) paired = false;
  if (paired && deepest > 3) return null;
  const choices = paired ? expandBraces(g) : [g];
  if (!choices) return null;
  const anywhere = !rooted && !g.includes("/");
  const programs = choices.map((choice) => globSegments(choice, anywhere));
  return {
    test(path: string): boolean {
      const clean = cleanPath(path);
      const folders = clean.split("/");
      return programs.some((program) => matchSegments(program, folders));
    },
  };
}

/** A path with `/`, no `.` segments, and `..` folded where it can be: `src\..\lib\a.ts` is `lib/a.ts`. */
const cleanPath = (path: string): string => {
  const slashed = path.replace(/\\/g, "/");
  const absolute = slashed.startsWith("/");
  const parts: string[] = [];
  for (const part of slashed.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else parts.push(part);
  }
  return `${absolute ? "/" : ""}${parts.join("/")}`;
};

/** The compiled globs, or null when any of them won't compile. */
function compileGlobs(list: readonly string[]): PathGlob[] | null {
  const out: PathGlob[] = [];
  for (const g of list) {
    const re = compileGlob(g);
    if (!re) return null;
    out.push(re);
  }
  return out;
}

/** Whether a path is in a check's scope: it matches one of `paths` (every path when there are none) and none of `exclude`. */
export function inScope(path: string, paths: readonly PathGlob[], exclude: readonly PathGlob[]): boolean {
  const p = cleanPath(path);
  if (p.length > 1000) return false;
  return (paths.length === 0 || paths.some((re) => re.test(p))) && !exclude.some((re) => re.test(p));
}

// ── The config key ─────────────────────────────────────────────────────────────────────────────

function globList(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_GLOBS) return null;
  const out: string[] = [];
  for (const g of v) {
    if (typeof g !== "string" || !compileGlob(g)) return null;
    out.push(g.trim());
  }
  return out;
}

/**
 * The `checks` key of a config: at most 20 entries, each with a name, a pattern the guard accepts, optional
 * `flags` (i, m, s), `paths`, `exclude` and `message`. An entry with anything wrong in it is refused whole and
 * named in `refused` (`checks[2].pattern`), never mended: a different pattern is not what was trusted.
 */
export function readChecks(raw: unknown, refused: string[]): HouseCheck[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    refused.push("checks");
    return [];
  }
  const out: HouseCheck[] = [];
  const names = new Set<string>();
  raw.forEach((entry, i) => {
    if (i >= MAX_CHECKS) {
      // A twenty-first is ignored, not run.
      if (i === MAX_CHECKS) refused.push(`checks[${i}]`);
      return;
    }
    const bad = (field?: string): void => {
      refused.push(field ? `checks[${i}].${field}` : `checks[${i}]`);
    };
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return bad();
    const o = entry as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim() : "";
    // The name is what `faro-allow:` says, so it is one short line and there is one of each.
    if (!name || name.length > MAX_NAME || CONTROL.test(name) || names.has(name.toLowerCase())) return bad("name");
    const flags = o.flags === undefined || o.flags === null ? "" : o.flags;
    const verdict = checkPattern(o.pattern, flags);
    if (!verdict.ok) return bad(verdict.why === "flags" ? "flags" : "pattern");
    const paths = globList(o.paths);
    if (!paths) return bad("paths");
    const exclude = globList(o.exclude);
    if (!exclude) return bad("exclude");
    let message = "";
    if (o.message !== undefined && o.message !== null) {
      if (typeof o.message !== "string" || o.message.length > MAX_MESSAGE || CONTROL.test(o.message)) return bad("message");
      message = o.message.trim();
    }
    names.add(name.toLowerCase());
    out.push({ name, pattern: o.pattern as string, flags: flags as string, paths, exclude, message });
  });
  return out;
}

// ── Running the checks on the lines a branch adds ──────────────────────────────────────────────

export type HouseFinding = {
  /** The check's name. */
  check: string;
  path: string;
  line: number;
  /** The line, secrets masked, cut to 160 characters around where the pattern matched. */
  text: string;
  message: string;
};

/**
 * Whether the text opts out of the check: `faro-allow: <check name>` (a list may be comma separated), in a
 * comment or not. With `known`, a check named `No` doesn't claim a line that says `faro-allow: No console.log
 * in src`: the longest matching name wins.
 */
export function allows(text: string, name: string, known?: readonly string[]): boolean {
  const lower = text.toLowerCase();
  const want = name.toLowerCase();
  const names = known?.map((n) => n.toLowerCase());
  let from = 0;
  for (;;) {
    const at = lower.indexOf("faro-allow:", from);
    if (at < 0) return false;
    from = at + "faro-allow:".length;
    let rest = lower.slice(from).replace(/^\s+/, "");
    const end = rest.search(/\*\/|-->|\?>/);
    if (end >= 0) rest = rest.slice(0, end);
    for (const part of [rest, ...rest.split(/\s*[,;]\s*/)]) {
      const p = part.trim();
      // The name, then the end, a space or a separator: a longer name that starts the same way is another check.
      if (!p.startsWith(want) || (p.length !== want.length && !/[\s,;:)\]}*]/.test(p[want.length]!))) continue;
      const longer = names?.find((n) => n.length > want.length && p.startsWith(n) && (p.length === n.length || /[\s,;:)\]}*]/.test(p[n.length]!)));
      if (!longer) return true;
    }
  }
}

/** A line for display: secrets masked, trimmed, cut to `SHOWN_LINE` with the match kept in view. */
export function showLine(line: string, matchAt = 0): string {
  const capped = line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line;
  const clean = redactSecrets(capped).trim();
  if (clean.length <= SHOWN_LINE) return clean;
  // The match is found in the line as it was; the text shown starts after its indentation.
  matchAt -= capped.length - capped.trimStart().length;
  const from = matchAt > SHOWN_LINE - 40 ? Math.max(0, Math.min(matchAt - 40, clean.length - (SHOWN_LINE - 2))) : 0;
  const body = clean.slice(from, from + SHOWN_LINE - (from > 0 ? 1 : 0));
  const text = from > 0 ? `\u2026${body}` : body;
  return text.length > SHOWN_LINE ? `${text.slice(0, SHOWN_LINE - 1).trimEnd()}\u2026` : text;
}

export type RunOptions = {
  /** The text of a line that isn't one of the added ones (the line above an added line), for `faro-allow:`; null when unknown. */
  above?: (path: string, line: number) => string | null | undefined;
  /** The most findings kept; the rest are counted by the caller from a second run if it matters. */
  max?: number;
  /** Stops reading new lines after this many milliseconds, so a very large diff can't hold the daemon. */
  budgetMs?: number;
  /** Now in ms; tests pass a clock. */
  clock?: () => number;
};

/**
 * Runs the checks on the lines the diff adds, in the order of the checks and then of the files. A comment is a
 * line like any other: a rule about code in comments is the author's call. A line opts out with
 * `faro-allow: <check name>` on it or on the line above. Each line is cut to 2,000 characters before matching.
 */
export function runChecks(files: readonly FileDiff[], checks: readonly HouseCheck[], opts: RunOptions = {}): HouseFinding[] {
  const out: HouseFinding[] = [];
  const max = opts.max ?? 400;
  const clock = opts.clock ?? Date.now;
  const stop = clock() + (opts.budgetMs ?? 5000);
  const names = checks.map((c) => c.name);
  let tick = 0;
  for (const check of checks) {
    const re = compilePattern(check.pattern, check.flags);
    const paths = compileGlobs(check.paths);
    const exclude = compileGlobs(check.exclude);
    if (!re || !paths || !exclude) continue;
    for (const file of files) {
      if (file.status === "D" || !file.added.length || !inScope(file.path, paths, exclude)) continue;
      const byLine = new Map(file.added.map((l) => [l.line, l.text]));
      for (const l of file.added) {
        // A clock read per line is wasteful; once in a while is enough.
        if (++tick % 64 === 0 && clock() > stop) return out;
        const text = l.text.length > MAX_LINE ? l.text.slice(0, MAX_LINE) : l.text;
        const m = re.exec(text);
        if (!m) continue;
        if (allows(text, check.name, names)) continue;
        const above = byLine.get(l.line - 1) ?? opts.above?.(file.path, l.line - 1);
        if (above && allows(above, check.name, names)) continue;
        if (out.length >= max) return out;
        out.push({ check: check.name, path: file.path, line: l.line, text: showLine(text, m.index), message: check.message });
      }
    }
  }
  return out;
}

export type HouseGroup = { check: string; message: string; total: number; findings: Array<{ path: string; line: number; text: string }> };

/** Findings by check, in the order of the checks, with at most `per` of each listed. */
export function groupFindings(findings: readonly HouseFinding[], checks: ReadonlyArray<Pick<HouseCheck, "name" | "message">>, per = 30): HouseGroup[] {
  const out: HouseGroup[] = [];
  for (const c of checks) {
    const mine = findings.filter((f) => f.check === c.name);
    if (mine.length) out.push({ check: c.name, message: c.message, total: mine.length, findings: mine.slice(0, per).map((f) => ({ path: f.path, line: f.line, text: f.text })) });
  }
  return out;
}

/** A line for Checked by Faro: "House checks: 2 found (No console.log in src: 2)", or null when nothing was found. */
export function houseLine(findings: ReadonlyArray<Pick<HouseFinding, "check">>): string | null {
  if (!findings.length) return null;
  const by = new Map<string, number>();
  for (const f of findings) by.set(f.check, (by.get(f.check) ?? 0) + 1);
  const parts = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, n]) => `${name}: ${n}`);
  const more = parts.length - 4;
  return `House checks: ${findings.length} found (${parts.slice(0, 4).join(", ")}${more > 0 ? `, and ${more} more` : ""})`;
}

/**
 * The one line an agent gets about the checks while it works: which house rules Faro checks its diff for and what to
 * do about one that has to stay. Static for a given config, so it keeps the prompt cache warm. Null when there are none.
 */
export function houseNote(checks: ReadonlyArray<Pick<HouseCheck, "name" | "message">>): string | null {
  if (!checks.length) return null;
  const shown = checks.slice(0, 8).map((c) => (c.message ? `${c.name} (${c.message})` : c.name));
  const more = checks.length - shown.length;
  return `Faro checks your diff for these house rules: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}. A line that has to break one can say \`faro-allow: <check name>\` in a comment on it.`;
}

/** What "Tell the agent" sends: each check with the lines that broke it, and what to do about them. Null when there is nothing to send. */
export function tellText(findings: readonly HouseFinding[], max = 4000): string | null {
  if (!findings.length) return null;
  const names = [...new Set(findings.map((f) => f.check))];
  const lines: string[] = ["Faro checked the lines this branch adds against the house rules in .faro/config.json and found these:"];
  for (const name of names) {
    const mine = findings.filter((f) => f.check === name);
    lines.push("", mine[0]!.message ? `${name}: ${mine[0]!.message}` : name);
    for (const f of mine.slice(0, 10)) lines.push(`  ${f.path}:${f.line}  ${f.text}`);
    if (mine.length > 10) lines.push(`  and ${mine.length - 10} more`);
  }
  lines.push("", "Please change them to follow the rule. If a line has to stay as it is, put `faro-allow: <check name>` in a comment on it or on the line above, and say why in your reply.");
  const text = lines.join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

/** What identifies a list of findings, to tell an agent about each list once. */
export const signatureOf = (findings: readonly HouseFinding[]): string => findings.map((f) => `${f.check}\u0000${f.path}\u0000${f.line}`).join("\n");

// ── Review notes: a note and where it was written ──────────────────────────────────────────────

/** A note as the client sends it. */
export type NoteIn = { path: string; line: number | null; note: string; excerpt: string };
/** A kept note: with the thread it was written in (empty when there is none) and the day, as 2026-11-02. */
export type HouseNote = { path: string; line: number | null; note: string; excerpt: string; thread: string; day: string };
export type StoredNote = HouseNote & { repo: string; at: string };

export const MAX_NOTE = 600;
export const MAX_EXCERPT = 200;
export const MAX_NOTES_IN = 30;
export const NOTES_PER_REPO = 200;
export const NOTES_TOTAL = 4000;
export const DONE_PER_REPO = 100;
export const DONE_TOTAL = 500;

/** A day as 2026-11-02, in the computer's own time: the day you'd say you wrote it. */
export function dayOf(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** A note ready to keep: secrets masked, cut to size, the path written with `/`. Null when there is nothing in it. */
export function cleanNote(raw: { path?: unknown; line?: unknown; note?: unknown; excerpt?: unknown }): NoteIn | null {
  const note = typeof raw.note === "string" ? redactSecrets(raw.note.replace(/\s+/g, " ").trim()).slice(0, MAX_NOTE) : "";
  if (!note) return null;
  // Cleaned again after the cut: a cut can end on "/" or ".", which `parseStore` would clean away on
  // reading, so the note read back would name a different path than the one written.
  const path = typeof raw.path === "string" ? cleanPath(cleanPath(raw.path.trim()).slice(0, 300)) : "";
  const excerpt = typeof raw.excerpt === "string" ? redactSecrets(raw.excerpt.replace(/\s+/g, " ").trim()).slice(0, MAX_EXCERPT) : "";
  const line = typeof raw.line === "number" && Number.isInteger(raw.line) && raw.line > 0 ? raw.line : null;
  return { path, line, note, excerpt };
}

/** One line of the notes file. */
export const noteLine = (n: StoredNote): string => JSON.stringify({ t: "note", repo: n.repo, path: n.path, line: n.line, note: n.note, excerpt: n.excerpt, thread: n.thread, day: n.day, at: n.at });
export type StoredDone = { repo: string; key: string; how: "dismissed" | "accepted"; at: string };
export const doneLine = (d: StoredDone): string => JSON.stringify({ t: "done", repo: d.repo, key: d.key, how: d.how, at: d.at });

/** The notes file as it was written. A line that isn't one of ours is skipped, so a hand edit can't break it. */
export function parseStore(content: string): { notes: StoredNote[]; done: StoredDone[] } {
  const notes: StoredNote[] = [];
  const done: StoredDone[] = [];
  for (const raw of content.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let o: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      o = v as Record<string, unknown>;
    } catch {
      continue;
    }
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    if (o.t === "note" && str(o.repo) && str(o.note) && /^\d{4}-\d{2}-\d{2}$/.test(str(o.day))) {
      notes.push({
        repo: str(o.repo),
        path: cleanPath(str(o.path)).slice(0, 300),
        line: typeof o.line === "number" && Number.isInteger(o.line) && o.line > 0 ? o.line : null,
        note: str(o.note).slice(0, MAX_NOTE),
        excerpt: str(o.excerpt).slice(0, MAX_EXCERPT),
        thread: str(o.thread).slice(0, 200),
        day: str(o.day),
        at: str(o.at),
      });
    } else if (o.t === "done" && str(o.repo) && str(o.key) && (o.how === "dismissed" || o.how === "accepted")) {
      done.push({ repo: str(o.repo), key: str(o.key).slice(0, 300), how: o.how, at: str(o.at) });
    }
  }
  return { notes, done };
}

/** The newest `perRepo` of each repository's items and the newest `total` in all, in the order given (oldest first). */
export function capNewest<T extends { repo: string }>(list: readonly T[], perRepo: number, total: number): T[] {
  const seen = new Map<string, number>();
  const keep: boolean[] = new Array(list.length).fill(false);
  let kept = 0;
  for (let i = list.length - 1; i >= 0 && kept < total; i--) {
    const n = (seen.get(list[i]!.repo) ?? 0) + 1;
    seen.set(list[i]!.repo, n);
    if (n <= perRepo) {
      keep[i] = true;
      kept++;
    }
  }
  return list.filter((_, i) => keep[i]);
}

// ── Finding the note you keep writing ──────────────────────────────────────────────────────────

/** Words that carry no meaning of their own, in English and Spanish (written without accents: words are stripped of them first). */
const STOP = new Set(
  (
    "a an the and or but if then than so as at by for from in into of on onto to with without up out over per via is are was were be been being am do does did done " +
    "has have had having it its this that these those there here i me my we our you your he she they them their his her not no nor can cannot could should would " +
    "will shall may might must just also very too more most some any all each every other another such only own same what which who whom whose when where why how " +
    "about again once please pls ok okay yes don doesn didn isn aren wasn weren won wouldn couldn shouldn instead use uses used using " +
    "el la los las lo un una unos unas de del al en y e o u ni que se es son ser fue era eres soy somos esta estan estar estoy este esto estos estas ese esa eso esos esas " +
    "por para con sin sobre entre hacia hasta desde como cuando donde porque pero mas muy ya si nunca siempre tambien solo todo todos toda todas su sus mi mis tu tus " +
    "le les me te nos os mismo misma hay ha han he has haber debe deben deberia favor usa usar uso usando usen usamos en vez lugar"
  ).split(" "),
);

/** A doubled last letter that came from adding -ing or -ed: logg, stopp. */
const undouble = (s: string): string => (/([bdgmnprt])\1$/.test(s) ? s.slice(0, -1) : s);

/**
 * A crude stem: English -ing, -ed, -es, -s and Spanish -es, -s, -ar, -er, -ir come off, and a last `e` goes, so that
 * file and files, log and logging, funcion and funciones meet. It will join some words that differ and miss some
 * that don't; the similarity is forgiving enough for it.
 */
export function stem(word: string): string {
  let s = word;
  if (/^\d+$/.test(s)) return s;
  if (s.length > 5 && s.endsWith("ing")) s = undouble(s.slice(0, -3));
  else if (s.length > 4 && s.endsWith("ed")) s = undouble(s.slice(0, -2));
  else if (s.length > 4 && /(?:[sxz]|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 4 && /[nldrz]es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  else if (s.length > 5 && /(?:ar|er|ir)$/.test(s)) s = s.slice(0, -2);
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1);
  return s;
}

const SPAN = /`([^`\n]{1,120})`/g;

/** The code between backticks, as written, once each. */
export function codeSpans(note: string): string[] {
  const out: string[] = [];
  for (const m of note.matchAll(SPAN)) {
    const s = m[1]!.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

const spanToken = (s: string): string => `\`${s.toLowerCase().replace(/\s+/g, " ")}\``;

export type Tok = { all: Set<string>; spans: Set<string> };

/**
 * A note as tokens: lower case, no accents, no punctuation, no stop words, stemmed; each backticked code span
 * stays one token of its own (in backticks) and is taken out of the words.
 */
export function tokenize(note: string): Tok {
  const spans = new Set(codeSpans(note).map(spanToken));
  const words = note
    .replace(SPAN, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP.has(w))
    .map(stem)
    .filter((w) => w.length >= 2);
  return { all: new Set([...words, ...spans]), spans };
}

export const SIMILAR_AT = 0.45;

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both);
}

/**
 * How alike two notes are, 0 when they aren't similar: 1 for notes that share a code span, else their Jaccard
 * score when it is 0.45 or more. A note with fewer than two tokens never matches on words alone: one word
 * ("typo") is not a rule.
 */
export function closeness(a: Tok, b: Tok): number {
  for (const s of a.spans) if (b.spans.has(s)) return 1;
  if (a.all.size < 2 || b.all.size < 2) return 0;
  const j = jaccard(a.all, b.all);
  return j >= SIMILAR_AT ? j : 0;
}

/** Greedy clusters of notes, oldest first: each note joins the cluster it is closest to (to any of its notes), or starts one. */
export function clusterNotes(toks: readonly Tok[]): number[][] {
  const clusters: number[][] = [];
  toks.forEach((t, i) => {
    let best = -1;
    let score = 0;
    clusters.forEach((members, ci) => {
      let top = 0;
      for (const j of members) top = Math.max(top, closeness(t, toks[j]!));
      if (top > score) {
        score = top;
        best = ci;
      }
    });
    if (best >= 0) clusters[best]!.push(i);
    else clusters.push([i]);
  });
  return clusters;
}

export type ProposedCheck = { name: string; pattern: string; /** Empty for every file. */ paths: string[]; message: string };

export type Suggestion = {
  /** What remembers it was dismissed or accepted: the words the notes have in common. */
  key: string;
  /** One sentence, from the most representative note. */
  rule: string;
  count: number;
  days: number;
  threads: number;
  /** Where it was written last, newest first. */
  examples: Array<{ path: string; line: number | null }>;
  check: ProposedCheck | null;
};

/** The first sentence of a note, at most `max` characters, with a capital letter and no full stop. Code in backticks is never cut. */
export function sentenceOf(note: string, max = 160): string {
  const flat = redactSecrets(note.replace(/\s+/g, " ").trim());
  let ticks = false;
  let end = flat.length;
  for (let k = 0; k < flat.length; k++) {
    const ch = flat[k]!;
    if (ch === "`") ticks = !ticks;
    else if (!ticks && (ch === "." || ch === "!" || ch === "?") && (k === flat.length - 1 || flat[k + 1] === " ")) {
      end = k + 1;
      break;
    }
  }
  let s = flat.slice(0, end).replace(/[.!\s]+$/, "").trim();
  if (s.length > max) {
    const cut = s.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    s = `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
  }
  return s && /^[a-z]/.test(s) ? s[0]!.toUpperCase() + s.slice(1) : s;
}

const keyTokens = (key: string): string[] => key.match(/`[^`]*`|\S+/g) ?? [];

/** Whether two keys are the same rule: equal, mostly the same words, or the same code span. */
export function sameKey(a: string, b: string): boolean {
  if (a === b) return true;
  const x = keyTokens(a);
  const y = keyTokens(b);
  if (x.some((t) => t.startsWith("`") && y.includes(t))) return true;
  return jaccard(new Set(x), new Set(y)) >= 0.5;
}

/** The key of a cluster: the words most of its notes have, sorted. */
function keyOf(members: readonly number[], toks: readonly Tok[]): string {
  const count = new Map<string, number>();
  for (const i of members) for (const w of toks[i]!.all) count.set(w, (count.get(w) ?? 0) + 1);
  const need = Math.max(2, Math.ceil(members.length / 2));
  let top = [...count].filter(([, n]) => n >= need).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 6).map(([w]) => w);
  if (!top.length) top = [...toks[members[0]!]!.all].slice(0, 6);
  return top.sort().join(" ").slice(0, 300);
}

/** How alike two notes are in words, with one more for sharing a code span: what ranks the notes of a cluster against each other. */
function likeness(a: Tok, b: Tok): number {
  let s = jaccard(a.all, b.all);
  for (const x of a.spans) {
    if (b.spans.has(x)) {
      s += 1;
      break;
    }
  }
  return s;
}

/**
 * The note that says the cluster best: the one closest to all the others, then the one with more to it (more tokens, a
 * longer sentence), then the newer. Its first sentence is the rule.
 */
function representative(members: readonly number[], toks: readonly Tok[], texts: readonly string[]): number {
  let best = members[members.length - 1]!;
  let top = [-1, -1, -1];
  for (const i of members) {
    let sum = 0;
    for (const j of members) if (j !== i) sum += likeness(toks[i]!, toks[j]!);
    const mark = [Math.round(sum * 1e6), toks[i]!.all.size, sentenceOf(texts[i]!).length];
    const better = mark[0]! !== top[0]! ? mark[0]! > top[0]! : mark[1]! !== top[1]! ? mark[1]! > top[1]! : mark[2]! >= top[2]!;
    if (better) {
      top = mark;
      best = i;
    }
  }
  return best;
}

/** Words before a code span that say "this is what not to do". */
const AVOID =
  /(?:instead of|rather than|\bnot|\bnever|\bavoid|\bdon'?t\s+(?:use|call|import|write|add)|\bdo not\s+(?:use|call|import|write|add)|\bstop using|\bremove|\breplace|\bno more|en vez de|en lugar de|\bno\s+(?:uses|llames|importes|escribas|anadas)|\bevit[ae]r?|\bnunca|\bquita|\bsin usar)\s+(?:the\s+|a\s+|an\s+|el\s+|la\s+|los\s+|las\s+|un\s+|una\s+)?$/i;

/** Whether the note says, just before this code, that it is what to avoid. */
function avoidsBefore(note: string, span: string): boolean {
  const at = note.indexOf(`\`${span}\``);
  return at > 0 && AVOID.test(unaccented(note.slice(Math.max(0, at - 40), at)));
}

/** A file path as code is not what to forbid: it is where to go. */
const PATHLIKE = /^[\w./-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|md|json|ya?ml|toml)$/i;

const dirsOf = (path: string): string[] => cleanPath(path).split("/").slice(0, -1);

/** The folders every file is in, as a glob (`src/ui/**`), or none when they share none. `prefix` is the project's own folder inside the repository. */
export function commonPaths(paths: readonly string[], prefix = ""): string[] {
  const rel = paths.map(cleanPath).filter(Boolean);
  if (!rel.length) return [];
  const lead = prefix ? `${prefix.replace(/\/+$/, "")}/` : "";
  const inside = !!lead && rel.every((p) => p.startsWith(lead));
  const dirs = rel.map((p) => dirsOf(inside ? p.slice(lead.length) : p));
  let common = dirs[0]!;
  for (const d of dirs.slice(1)) {
    let k = 0;
    while (k < common.length && k < d.length && common[k] === d[k]) k++;
    common = common.slice(0, k);
  }
  // A folder named like a glob can't be written as one, and a glob has its own limit.
  const glob = `${common.join("/")}/**`;
  return common.length && glob.length <= MAX_GLOB && !common.some((s) => /[*?{}[\]]/.test(s)) ? [glob] : [];
}

/**
 * The check a cluster proposes, when its notes share a code span that is what they say to avoid: the span as an
 * escaped literal pattern, for the folder the noted files share, with the rule as its message. The span is the
 * thing to avoid when the noted line has it (the excerpt) or the note says "instead of", "not", "never"... just
 * before it; a span only the note has (`log()` in "use `log()` instead of `console.log`") is what to use, and
 * isn't proposed. With no excerpt to go by and no such words, a shared span is taken as the thing to avoid.
 */
export function proposeCheck(members: readonly HouseNote[], rule: string, opts: { prefix?: string; taken?: readonly string[] } = {}): ProposedCheck | null {
  const need = Math.max(3, Math.ceil(members.length * 0.6));
  const tally = new Map<string, { notes: number; avoid: number; use: number }>();
  for (const n of members) {
    for (const span of codeSpans(n.note)) {
      if (span.length < 3 || span.length > 50 || PATHLIKE.test(span) || !/[A-Za-z0-9_$]/.test(span)) continue;
      const t = tally.get(span) ?? { notes: 0, avoid: 0, use: 0 };
      t.notes++;
      const said = avoidsBefore(n.note, span);
      if (n.excerpt.includes(span) || said) t.avoid++;
      // The noted line doesn't have it and the note doesn't say to avoid it: it is what to write instead.
      else if (n.excerpt) t.use++;
      tally.set(span, t);
    }
  }
  const picks = [...tally].filter(([, t]) => t.notes >= need && t.avoid >= t.use).sort((a, b) => b[1].avoid - b[1].use - (a[1].avoid - a[1].use) || b[1].notes - a[1].notes);
  for (const [span] of picks) {
    const pattern = span.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
    if (!checkPattern(pattern).ok) continue;
    let name = `Avoid ${span}`;
    for (let k = 2; (opts.taken ?? []).some((t) => t.toLowerCase() === name.toLowerCase()); k++) name = `Avoid ${span} (${k})`;
    if (name.length > MAX_NAME) continue;
    return { name, pattern, paths: commonPaths(members.map((n) => n.path), opts.prefix), message: rule.slice(0, MAX_MESSAGE) };
  }
  return null;
}

/** A cluster becomes a suggestion with this many notes. */
export const SUGGEST_NOTES = 3;

export type SuggestOptions = {
  /** Keys of suggestions already dismissed or accepted: never suggested again. */
  done?: readonly string[];
  /** Rules the config already has: a suggestion like one of them is left out. */
  rules?: readonly string[];
  /** Checks the config already has: a proposed check with the same pattern or name is left out. */
  checks?: ReadonlyArray<{ name: string; pattern: string }>;
  /** The project's own folder inside the repository ("" at the top). */
  prefix?: string;
};

/**
 * The rule the last 200 notes say you keep writing: a cluster of 3 or more notes written on at least 2 different
 * days or in at least 2 threads. The biggest one comes first, then the newest; one already dismissed, accepted
 * or already in the config is skipped. Null when there is none.
 */
export function suggest(notes: readonly HouseNote[], opts: SuggestOptions = {}): Suggestion | null {
  const recent = notes.slice(-NOTES_PER_REPO);
  const toks = recent.map((n) => tokenize(n.note));
  // A rule in the config is compared as words: the code in it may or may not have been in backticks.
  const plain = (text: string): Tok => tokenize(text.replace(/`/g, " "));
  const rules = (opts.rules ?? []).map(plain);
  const found = clusterNotes(toks)
    .filter((members) => {
      if (members.length < SUGGEST_NOTES) return false;
      const days = new Set(members.map((i) => recent[i]!.day));
      const threads = new Set(members.map((i) => recent[i]!.thread).filter(Boolean));
      return days.size >= 2 || threads.size >= 2;
    })
    .sort((a, b) => b.length - a.length || b[b.length - 1]! - a[a.length - 1]!);
  for (const members of found) {
    const key = keyOf(members, toks);
    if ((opts.done ?? []).some((d) => sameKey(d, key))) continue;
    const mine = members.map((i) => recent[i]!);
    const rule = sentenceOf(recent[representative(members, toks, recent.map((n) => n.note))]!.note);
    if (!rule) continue;
    const ruleTok = plain(rule);
    if (rules.some((r) => closeness(ruleTok, r) > 0)) continue;
    let check = proposeCheck(mine, rule, { prefix: opts.prefix, taken: (opts.checks ?? []).map((c) => c.name) });
    if (check && (opts.checks ?? []).some((c) => c.pattern === check!.pattern)) check = null;
    const seen = new Set<string>();
    const examples: Suggestion["examples"] = [];
    for (const n of [...mine].reverse()) {
      const id = `${n.path}:${n.line ?? ""}`;
      if (!n.path || seen.has(id) || examples.length >= 3) continue;
      seen.add(id);
      examples.push({ path: n.path, line: n.line });
    }
    return {
      key,
      rule,
      count: members.length,
      days: new Set(mine.map((n) => n.day)).size,
      threads: new Set(mine.map((n) => n.thread).filter(Boolean)).size,
      examples,
      check,
    };
  }
  return null;
}

// ── Writing an accepted suggestion into the config ─────────────────────────────────────────────

export type ConfigEdit = { ok: true; text: string; rule: boolean; check: boolean } | { ok: false; why: string };

/** The most rules and checks Faro reads from a config: one more would be ignored. */
const RULES_READ = 20;

/**
 * The config text with the rule added to `rules` and, when given, the check to `checks`, the rest as it was: the same
 * keys in the same order, two-space indentation. `text` null starts a new config. Nothing is written over a file that
 * isn't a JSON object, and a rule or check that is already there isn't added twice (`rule` and `check` say what was added).
 */
export function addToConfig(text: string | null, add: { rule: string; check: ProposedCheck | null }): ConfigEdit {
  let data: Record<string, unknown>;
  if (text === null) data = {};
  else {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      return { ok: false, why: "That file isn't valid JSON; Faro won't write over it." };
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, why: "That file isn't a JSON object; Faro won't write over it." };
    data = v as Record<string, unknown>;
  }
  let addedRule = false;
  let addedCheck = false;
  if (data.rules !== undefined && !Array.isArray(data.rules)) return { ok: false, why: "\"rules\" in that file isn't a list; Faro won't change it." };
  const rules = (data.rules as unknown[] | undefined) ?? [];
  const rule = add.rule.trim();
  if (!rule) return { ok: false, why: "There is no rule to add." };
  if (!rules.some((r) => typeof r === "string" && r.trim().toLowerCase() === rule.toLowerCase())) {
    if (rules.filter((r) => typeof r === "string" && r.trim()).length >= RULES_READ) return { ok: false, why: `That file already has ${RULES_READ} rules, the most Faro reads.` };
    rules.push(rule);
    addedRule = true;
  }
  let checks: unknown[] | undefined;
  if (add.check) {
    if (data.checks !== undefined && !Array.isArray(data.checks)) return { ok: false, why: "\"checks\" in that file isn't a list; Faro won't change it." };
    checks = (data.checks as unknown[] | undefined) ?? [];
    const have = checks.filter((c): c is Record<string, unknown> => !!c && typeof c === "object" && !Array.isArray(c));
    const names = new Set(have.map((c) => String(c.name ?? "").toLowerCase()));
    if (!have.some((c) => c.pattern === add.check!.pattern)) {
      if (checks.length >= MAX_CHECKS) return { ok: false, why: `That file already has ${MAX_CHECKS} checks, the most Faro runs.` };
      let name = add.check.name;
      for (let k = 2; names.has(name.toLowerCase()); k++) name = `${add.check.name} (${k})`;
      const entry: Record<string, unknown> = { name, pattern: add.check.pattern };
      if (add.check.paths.length) entry.paths = add.check.paths;
      if (add.check.message) entry.message = add.check.message;
      // What is written must be a check Faro would run.
      const refused: string[] = [];
      if (readChecks([entry], refused).length !== 1) return { ok: false, why: "The check isn't one Faro can run, so it wasn't added." };
      checks.push(entry);
      addedCheck = true;
    }
  }
  if (!addedRule && !addedCheck) return { ok: true, text: text ?? `${JSON.stringify(data, null, 2)}\n`, rule: false, check: false };
  if (addedRule || data.rules === undefined) data.rules = rules;
  if (checks && (addedCheck || data.checks === undefined)) data.checks = checks;
  return { ok: true, text: `${JSON.stringify(data, null, 2)}\n`, rule: addedRule, check: addedCheck };
}
