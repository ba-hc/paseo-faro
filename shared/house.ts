/**
 * House checks (Faro 1.17 D): your team's own rules, as the project config states them. Pure logic: the
 * guard that refuses a pattern that could run away, the globs, and reading the config's `checks`
 * (server/project.ts); proposing and writing a rule is server/house.ts and server/repofiles.ts. No model
 * reads anything here and nothing leaves the machine.
 *
 *   "checks": [{ "name": "No console.log in src", "pattern": "console\\.log\\(", "paths": ["src/**"],
 *                "exclude": ["**\/*.test.*"], "message": "Use log() from src/log.ts", "flags": "i" }]
 *
 * A pattern is a JavaScript regex of at most 200 characters that can't run away on a long line (a static guard
 * refuses `(a+)+` and its kin).
 */
import { redactSecrets } from "./redact";

export const MAX_CHECKS = 20;
export const MAX_NAME = 60;
export const MAX_PATTERN = 200;
export const MAX_MESSAGE = 200;
export const MAX_GLOBS = 20;
export const MAX_GLOB = 200;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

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

// ── Globs: `**`, `*`, `?` and `{a,b}` ───────────────────────────────────────────────────────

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

// ── The config key ──────────────────────────────────────────────────────────────────────────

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

// ── Proposing a check from a note ──────────────────────────────────────────────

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

export type ProposedCheck = { name: string; pattern: string; /** Empty for every file. */ paths: string[]; message: string };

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

// ── Writing an accepted suggestion into the config ──────────────────────────────────────────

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
