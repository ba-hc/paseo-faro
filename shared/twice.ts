/**
 * "Written twice" (Faro 1.18 B): new code that repeats code the repository already had, or code the branch writes
 * twice. Two places then need the same fix later. GitClear's 2025 study of 211 million changed lines found that
 * blocks of five or more duplicated lines rose eightfold in 2024 with AI assistants, and that copy and paste
 * overtook moved (reused) code for the first time. Faro reads it from git and nothing else: no model, nothing sent.
 *
 * This file is the pure part: a tokenizer for the C family (JS, TS, Java, Go, Rust, C#, C, C++, Kotlin, Swift, PHP,
 * Scala, Dart) and for Python and Ruby, the normal form every clone check works on (names become one placeholder,
 * literals another; keywords and operators stay), k-gram fingerprints picked by winnowing as MOSS does (Schleimer,
 * Wilkerson and Aiken, 2003), the index that holds them, the matching that extends a shared fingerprint to the longest
 * aligned region, what a branch's diff says was added, removed or moved, and the words. `server/twice.ts` feeds it from
 * git. A "type-2 clone" is code that is the same after names and literals are set aside.
 */
import { isTestFile } from "./hardchecks";

// ── What counts ────────────────────────────────────────────────────────────────────────────────

/** A block must hold at least this many tokens and this many meaningful lines to be called repeated, and be this alike. */
export const MIN_TOKENS = 50;
export const MIN_LINES = 6;
export const MIN_SIMILARITY = 0.7;
/** Fingerprints: k-grams of this many tokens, the smallest hash chosen in each window of this many k-grams. */
export const K = 25;
export const W = 4;
/** A fingerprint found in more places than this is boilerplate; it says nothing about one place. */
export const COMMON = 40;
/** Two exact stretches are joined into one region when no more than this many tokens lie between them on either side. */
export const GAP = 12;
/** What the card keeps, and the places one block may be found in. */
export const TOP = 20;
export const MAX_ALTS = 6;

/** The files the index reads: the biggest, how many, and how much source in all. */
export const MAX_FILE_BYTES = 300 * 1024;
export const MAX_FILES = 15_000;
export const MAX_CORPUS_BYTES = 25 * 1024 * 1024;

// ── Which files are read ───────────────────────────────────────────────────────────────────────

export type Dialect = {
  id: string;
  /** Python and Ruby: `#` starts a comment and there are no braces to count. */
  hash: boolean;
  kw: ReadonlySet<string>;
  /** Block comments nest, one inside another (Rust, Swift, Kotlin, Scala, Dart). */
  nested?: boolean;
  /** `/re/` is a literal after an operator (JavaScript, Ruby). */
  regex?: boolean;
  /** A backtick string holds `${ ... }` that can hold more strings (JavaScript). */
  template?: boolean;
  /** `#` starts a comment as well as `//` (PHP). */
  hashComment?: boolean;
  /** `"""` opens a text block (Java, Kotlin, Swift, C#, Scala; Python's own are handled apart). */
  triple?: boolean;
  /** Lifetimes (`'a`) and raw strings (`r#"..."#`). */
  rust?: boolean;
  /** `@"..."` with `""` inside (C#). */
  verbatim?: boolean;
  /** `R"x(...)x"` (C and C++). */
  cpp?: boolean;
  /** A double-quoted string may run over lines (Rust, PHP, Ruby). */
  multiline?: boolean;
  python?: boolean;
  ruby?: boolean;
};

const words = (s: string): Set<string> => new Set(s.split(" "));

/**
 * Reserved words only: a word that is also a common name (`type`, `get`, `from`, `string`) stays a name, so two
 * copies that rename it still match.
 */
const C_KW = words(
  "abstract as async await break case catch class const continue debugger default def defer delete do else enum export extends extern false final finally fn for foreach fun func function goto guard if impl implements import in inout instanceof interface is let lateinit mut namespace new nil null override package private protected protocol pub public readonly return sealed self static struct super switch this throw throws trait true try typealias typeof undefined unsafe use using var virtual void volatile when while yield fallthrough chan fileprivate of",
);
const PY_KW = words("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield");
const RB_KW = words("alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield");

const mk = (id: string, kw: ReadonlySet<string>, more: Partial<Dialect> = {}): Dialect => ({ id, hash: false, kw, ...more });

const DIALECTS: Record<string, Dialect> = {
  js: mk("js", C_KW, { regex: true, template: true }),
  java: mk("java", C_KW, { triple: true }),
  cs: mk("cs", C_KW, { triple: true, verbatim: true }),
  go: mk("go", C_KW),
  rs: mk("rs", C_KW, { nested: true, rust: true, multiline: true }),
  kt: mk("kt", C_KW, { nested: true, triple: true }),
  swift: mk("swift", C_KW, { nested: true, triple: true }),
  scala: mk("scala", C_KW, { nested: true, triple: true }),
  dart: mk("dart", C_KW, { nested: true }),
  php: mk("php", C_KW, { hashComment: true, multiline: true }),
  c: mk("c", C_KW, { cpp: true }),
  py: { id: "py", hash: true, kw: PY_KW, python: true },
  rb: { id: "rb", hash: true, kw: RB_KW, ruby: true, regex: true, multiline: true },
};

const EXT: Record<string, string> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js",
  java: "java", cs: "cs", go: "go", rs: "rs", kt: "kt", kts: "kt", swift: "swift", scala: "scala", dart: "dart", php: "php",
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", hh: "c", hxx: "c",
  py: "py", rb: "rb",
};

/** How to read a file, from its name. Null when it isn't a source file this reads. */
export function dialectOf(path: string): Dialect | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  const id = m ? EXT[m[1]!.toLowerCase()] : undefined;
  return id ? DIALECTS[id]! : null;
}

/** For a snippet that comes without a file name: braces and semicolons say C family; a `def` or a colon at the end of a line says Python. */
export function guessDialect(code: string): Dialect {
  const c = (code.match(/[{};]/g) ?? []).length;
  // Horizontal space only: `\s` also took line breaks, so a run of blank lines was rescanned from every line start.
  const p = (code.match(/^[^\S\r\n\u2028\u2029]*(?:def |elif |else:|try:|except\b|class \w+.*:[^\S\r\n\u2028\u2029]*$)|:[^\S\r\n\u2028\u2029]*$/gm) ?? []).length;
  if (p > 0 && p * 2 >= c) return DIALECTS.py!;
  return DIALECTS.js!;
}

const VENDORED = /(?:^|\/)(?:node_modules|vendor|third_party|dist|build|out|\.next|target|bower_components|__pycache__|\.venv|venv|site-packages|Pods|\.gradle)\//;
const GENERATED_NAME = /\.min\.[a-z]+$|\.pb\.go$|_pb2(?:_grpc)?\.py$|\.generated\.[a-z]+$|\.g\.dart$|\.snap$|(?:^|\/)__snapshots__\//i;

/** Whether a file is left out by its name: a vendored folder, a generated or minified file, a snapshot, a declaration file in a build folder. */
export function skipPath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return VENDORED.test(p) || GENERATED_NAME.test(p);
}

/** The first lines of a generated file say so. */
export function looksGenerated(text: string): boolean {
  return /@generated|DO NOT EDIT|Code generated .* by |auto-?generated|This file was generated/i.test(text.slice(0, 600));
}

/** Minified or data, not written by hand: a line this long. */
export function hasLongLines(text: string, limit = 3000): boolean {
  let from = 0;
  while (from < text.length) {
    const nl = text.indexOf("\n", from);
    const end = nl < 0 ? text.length : nl;
    if (end - from > limit) return true;
    from = end + 1;
  }
  return false;
}

// ── Tokens ─────────────────────────────────────────────────────────────────────────────────────

/** The kinds a token can be. Structural marks (`{}()[];,`) are kept so shapes line up, but a line with only them says nothing. */
export const PUNCT = 0;
export const OP = 1;
export const KW = 2;
export const ID = 3;
export const LIT = 4;

export type Raw = { kind: number[]; text: string[]; line: number[]; hash: number[] };

/** FNV-1a over a stretch of text. */
function fnv(s: string, a = 0, b = s.length): number {
  let h = 0x811c9dc5;
  for (let i = a; i < b; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const OPS4 = new Set([">>>="]);
const OPS3 = new Set([">>>", "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=", "...", "<=>", "..=", "//="]);
const OPS2 = new Set(["=>", "->", "::", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "..", ":=", "|>", "<-", "=~", "!~", "//", "&."]);
const STRUCT = new Set(["{", "}", "(", ")", "[", "]", ";", ","]);
const REGEX_AFTER_KW = new Set(["return", "typeof", "case", "delete", "void", "throw", "in", "of", "instanceof", "yield", "await", "else", "do", "new"]);

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isIdentStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || (c > 127 && c !== 0xa0 && c !== 0xfeff && c !== 0x2028 && c !== 0x2029 && c !== 0x3000);
const isIdentChar = (c: number): boolean => isIdentStart(c) || isDigit(c);

const countNl = (s: string, a: number, b: number): number => {
  let n = 0;
  for (let i = a; i < b; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
};
const eol = (s: string, i: number): number => {
  const e = s.indexOf("\n", i);
  return e < 0 ? s.length : e;
};

/** A quoted string from the opening quote: the index after the closing quote, or where the line ends when it never closes. */
function skipQuoted(s: string, i: number, quote: number, multiline: boolean): number {
  const n = s.length;
  let j = i + 1;
  while (j < n) {
    const c = s.charCodeAt(j);
    if (c === 92) {
      j += s.charCodeAt(j + 1) === 13 && s.charCodeAt(j + 2) === 10 ? 3 : 2;
      continue;
    }
    if (c === quote) return j + 1;
    if (c === 10 && !multiline) return j;
    j++;
  }
  return n;
}

/** A `/* ... *\/` comment from its opening: the index after the end, nesting when the language does. */
function skipBlock(s: string, i: number, nested: boolean): number {
  const n = s.length;
  let depth = 1;
  let j = i + 2;
  while (j < n) {
    const c = s.charCodeAt(j);
    if (c === 42 && s.charCodeAt(j + 1) === 47) {
      j += 2;
      if (--depth === 0 || !nested) return j;
      continue;
    }
    if (nested && c === 47 && s.charCodeAt(j + 1) === 42) {
      depth++;
      j += 2;
      continue;
    }
    j++;
  }
  return n;
}

/** A JavaScript template literal from its backtick, with the `${ }` inside it (which can hold strings and more templates). */
function skipTemplate(s: string, i: number): number {
  const n = s.length;
  let j = i + 1;
  while (j < n) {
    const c = s.charCodeAt(j);
    if (c === 92) {
      j += 2;
      continue;
    }
    if (c === 96) return j + 1;
    if (c === 36 && s.charCodeAt(j + 1) === 123) {
      j = skipBraces(s, j + 2);
      continue;
    }
    j++;
  }
  return n;
}

function skipBraces(s: string, i: number): number {
  const n = s.length;
  let depth = 1;
  let j = i;
  while (j < n) {
    const c = s.charCodeAt(j);
    if (c === 123) depth++;
    else if (c === 125) {
      if (--depth === 0) return j + 1;
    } else if (c === 34 || c === 39) {
      j = skipQuoted(s, j, c, false);
      continue;
    } else if (c === 96) {
      j = skipTemplate(s, j);
      continue;
    }
    j++;
  }
  return n;
}

/** A Python string from its quote is the whole of its statement: a docstring or a block comment, and not a value. */
function standsAlone(s: string, at: number, end: number): boolean {
  let b = at;
  // A prefix (r, b, u, f) sits against the quote.
  while (b > 0 && at - b < 2 && /[rRbBuUfF]/.test(s[b - 1]!)) b--;
  while (b > 0 && (s[b - 1] === " " || s[b - 1] === "\t")) b--;
  if (b > 0 && s[b - 1] !== "\n") return false;
  const e = eol(s, end);
  return /^[ \t\r]*(?:#.*)?$/.test(s.slice(end, e));
}

/**
 * Reads source text into tokens: comments and whitespace are dropped (doc comments, nested comments, and a Python
 * docstring on its own are comments), a string, a template literal or a number is one literal, and a line ending of
 * either kind is only a line ending. A token's line is the line it starts on. It never throws: an unterminated string
 * ends where its line does, so one wrong guess doesn't swallow the file.
 */
export function scan(src: string, d: Dialect): Raw {
  const kind: number[] = [];
  const text: string[] = [];
  const line: number[] = [];
  const hash: number[] = [];
  const n = src.length;
  let i = 0;
  let ln = 1;
  let lastKind = -1;
  let lastText = "";
  const push = (k: number, t: string, h: number): void => {
    kind.push(k);
    text.push(t);
    hash.push(h);
    line.push(ln);
    lastKind = k;
    lastText = t;
  };
  const lit = (end: number): void => {
    push(LIT, "", fnv(src, i, end));
    ln += countNl(src, i, end);
    i = end;
  };
  if (src.charCodeAt(0) === 0xfeff) i = 1;
  // A script's first line.
  if (src.charCodeAt(i) === 35 && src.charCodeAt(i + 1) === 33) i = eol(src, i);

  while (i < n) {
    const c = src.charCodeAt(i);
    if (c === 10) {
      ln++;
      i++;
      continue;
    }
    if (c <= 32 || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029 || c === 0x3000) {
      i++;
      continue;
    }

    // Comments.
    if (d.hash) {
      if (c === 35) {
        i = eol(src, i);
        continue;
      }
      if (d.ruby && c === 61 && (i === 0 || src.charCodeAt(i - 1) === 10) && src.startsWith("=begin", i)) {
        const e = src.indexOf("\n=end", i);
        const end = e < 0 ? n : eol(src, e + 1);
        ln += countNl(src, i, end);
        i = end;
        continue;
      }
    } else if (c === 47) {
      const c2 = src.charCodeAt(i + 1);
      if (c2 === 47) {
        i = eol(src, i + 2);
        continue;
      }
      if (c2 === 42) {
        const end = skipBlock(src, i, !!d.nested);
        ln += countNl(src, i, end);
        i = end;
        continue;
      }
    } else if (d.hashComment && c === 35 && src.charCodeAt(i + 1) !== 91) {
      i = eol(src, i);
      continue;
    }

    // Strings.
    if (c === 34 || c === 39) {
      if (d.python && src.charCodeAt(i + 1) === c && src.charCodeAt(i + 2) === c) {
        const close = src.indexOf(String.fromCharCode(c).repeat(3), i + 3);
        const end = close < 0 ? n : close + 3;
        if (standsAlone(src, i, end)) {
          ln += countNl(src, i, end);
          i = end;
        } else lit(end);
        continue;
      }
      if (d.triple && c === 34 && src.charCodeAt(i + 1) === 34 && src.charCodeAt(i + 2) === 34) {
        const close = src.indexOf('"""', i + 3);
        lit(close < 0 ? n : close + 3);
        continue;
      }
      if (d.rust && c === 39) {
        // A character, or a lifetime that has no closing quote.
        if (src.charCodeAt(i + 1) === 92) {
          const e = src.indexOf("'", i + 3);
          if (e > 0 && e - i <= 12) {
            lit(e + 1);
            continue;
          }
        } else {
          const cp = src.codePointAt(i + 1) ?? 0;
          const w = cp > 0xffff ? 2 : 1;
          if (src.charCodeAt(i + 1 + w) === 39) {
            lit(i + w + 2);
            continue;
          }
        }
        let j = i + 1;
        while (j < n && isIdentChar(src.charCodeAt(j))) j++;
        push(ID, src.slice(i, j), fnv(src, i, j));
        i = j;
        continue;
      }
      lit(skipQuoted(src, i, c, !!d.multiline && c === 34));
      continue;
    }
    if (c === 96) {
      const e = src.indexOf("`", i + 1);
      lit(d.template ? skipTemplate(src, i) : e < 0 ? n : e + 1);
      continue;
    }
    if (c === 64 && d.verbatim && src.charCodeAt(i + 1) === 34) {
      let j = i + 2;
      while (j < n) {
        if (src.charCodeAt(j) === 34) {
          if (src.charCodeAt(j + 1) === 34) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      lit(j);
      continue;
    }

    // Numbers.
    if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)) && lastKind !== ID && lastKind !== LIT && lastText !== ")" && lastText !== "]")) {
      const hex = c === 48 && (src.charCodeAt(i + 1) | 32) === 120;
      let j = i + 1;
      while (j < n) {
        const cc = src.charCodeAt(j);
        if (isIdentChar(cc)) j++;
        else if (cc === 46 && isDigit(src.charCodeAt(j + 1))) j++;
        else if ((cc === 43 || cc === 45) && !hex && ((src.charCodeAt(j - 1) | 32) === 101 || (src.charCodeAt(j - 1) | 32) === 112)) j++;
        else break;
      }
      lit(j);
      continue;
    }

    // Names, keywords, and the prefixes that sit against a quote.
    if (isIdentStart(c) || (d.ruby && c === 64 && (isIdentStart(src.charCodeAt(i + 1)) || (src.charCodeAt(i + 1) === 64 && isIdentStart(src.charCodeAt(i + 2)))))) {
      let j = i + 1;
      if (d.ruby && c === 64 && src.charCodeAt(j) === 64) j++;
      while (j < n && isIdentChar(src.charCodeAt(j))) j++;
      const word = src.slice(i, j);
      const next = src.charCodeAt(j);
      if (d.python && j - i <= 2 && (next === 34 || next === 39) && /^[rRbBuUfF]{1,2}$/.test(word)) {
        // A string prefix belongs to the string.
        i = j;
        continue;
      }
      if (d.rust && (word === "r" || word === "br") && (next === 34 || next === 35)) {
        let h = j;
        while (src.charCodeAt(h) === 35) h++;
        if (src.charCodeAt(h) === 34) {
          const close = src.indexOf('"' + "#".repeat(h - j), h + 1);
          lit(close < 0 ? n : close + 1 + (h - j));
          continue;
        }
      }
      if (d.cpp && next === 34 && /^(?:R|LR|uR|UR|u8R)$/.test(word)) {
        const open = src.indexOf("(", j + 1);
        if (open > 0 && open - j <= 17) {
          const close = src.indexOf(")" + src.slice(j + 1, open) + '"', open);
          lit(close < 0 ? n : close + (open - j) + 1);
          continue;
        }
      }
      push(d.kw.has(word) ? KW : ID, word, fnv(word));
      i = j;
      continue;
    }

    // A regular expression literal, where one can start.
    if (c === 47 && d.regex && (lastKind === -1 || (lastKind === OP && lastText !== "<") || (lastKind === KW && REGEX_AFTER_KW.has(lastText)) || (lastKind === PUNCT && lastText !== ")" && lastText !== "]" && lastText !== "}"))) {
      let j = i + 1;
      let cls = false;
      let ok = false;
      while (j < n) {
        const cc = src.charCodeAt(j);
        if (cc === 10) break;
        if (cc === 92) {
          j += 2;
          continue;
        }
        if (cc === 91) cls = true;
        else if (cc === 93) cls = false;
        else if (cc === 47 && !cls) {
          ok = true;
          j++;
          break;
        }
        j++;
      }
      if (ok) {
        while (j < n && /[a-z]/i.test(src[j]!)) j++;
        lit(j);
        continue;
      }
    }

    // Operators and marks.
    let op = src[i]!;
    const four = src.slice(i, i + 4);
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (OPS4.has(four)) op = four;
    else if (OPS3.has(three)) op = three;
    else if (OPS2.has(two)) op = two;
    push(STRUCT.has(op) ? PUNCT : OP, op, fnv(op));
    i += op.length;
  }
  return { kind, text, line, hash };
}

// ── What isn't the logic of the code ───────────────────────────────────────────────────────────

const IMPORT_FIRST = new Set(["import", "package", "require", "require_relative"]);
const NAME_AFTER = new Set(["use", "using"]);
const HASH_DIRECTIVE = new Set(["include", "import", "pragma"]);

/** Whether the tokens [a, b) of one line start an import, a re-export or a require. */
function startsImport(r: Raw, a: number, b: number): boolean {
  const t0 = r.text[a]!;
  const t1 = r.text[a + 1] ?? "";
  const k1 = r.kind[a + 1];
  // Go's `import (` opens a block; `import(...)` with something in it is a call.
  if (t0 === "import" && t1 === "(") return a + 2 === b;
  if (IMPORT_FIRST.has(t0)) return t1 !== "(" || t0 === "require";
  if (NAME_AFTER.has(t0)) return k1 === ID || k1 === KW;
  if (t0 === "from") {
    for (let i = a + 1; i < b; i++) if (r.text[i] === "import") return true;
    return false;
  }
  if (t0 === "export") return t1 === "*" || t1 === "{" || (t1 === "type" && r.text[a + 2] === "{");
  if (t0 === "#") return HASH_DIRECTIVE.has(t1);
  if (t0 === "const" || t0 === "let" || t0 === "var" || t0 === "final") {
    for (let i = a + 1; i + 2 < b; i++) if (r.text[i] === "require" && r.text[i + 1] === "(" && r.kind[i + 2] === LIT) return b - a <= 16;
  }
  return false;
}

/**
 * Which tokens belong to an import, a require or a re-export, over as many lines as its brackets run. A block of them is
 * the same everywhere and says nothing about whether code was written twice.
 */
export function boilerplate(r: Raw): Uint8Array {
  const n = r.kind.length;
  const drop = new Uint8Array(n);
  let i = 0;
  while (i < n) {
    const ln = r.line[i]!;
    let j = i;
    while (j < n && r.line[j] === ln) j++;
    if (startsImport(r, i, j)) {
      let depth = 0;
      let end = j;
      for (let a = i, lines = 0; ; lines++) {
        for (let t = a; t < end; t++) {
          const x = r.text[t];
          if (x === "(" || x === "[" || x === "{") depth++;
          else if (x === ")" || x === "]" || x === "}") depth--;
        }
        if (depth <= 0 || end >= n || lines > 200) break;
        a = end;
        const l2 = r.line[end]!;
        while (end < n && r.line[end] === l2) end++;
      }
      drop.fill(1, i, end);
      i = end;
      continue;
    }
    i = j;
  }
  return drop;
}

// ── Streams ────────────────────────────────────────────────────────────────────────────────────

/** Tokens as typed arrays: the hash of each one's text, its kind, and its line. */
export type Stream = { n: number; raw: Uint32Array; kind: Uint8Array; line: Uint32Array };

/** One placeholder for every name and one for every literal; a keyword, an operator and a mark stand for themselves. */
const ID_HASH = 0x9e3779b1;
const LIT_HASH = 0x85ebca6b;
const stand = (h: number): number => (h === ID_HASH || h === LIT_HASH ? h ^ 1 : h);

/** The token a clone check compares: names and literals set aside. */
export const normOf = (kind: number, raw: number): number => (kind === ID ? ID_HASH : kind === LIT ? LIT_HASH : raw);

/** Source text as a stream, imports and re-exports left out. */
export function streamOf(src: string, d: Dialect): Stream {
  const fast = acceleration?.stream;
  if (fast && d === DIALECTS[d.id]) {
    try {
      const out = fast(src, STREAM_IDS[d.id]!);
      if (isStream(out, src)) return out;
    } catch {
      // A native accelerator that cannot answer must never break the pure path.
    }
  }
  return streamOfJs(src, d);
}

/** The numeric ids `native/faro-core` uses for the built-in dialects. */
const STREAM_IDS: Record<string, number> = {
  js: 0, java: 1, cs: 2, go: 3, rs: 4, kt: 5, swift: 6, scala: 7, dart: 8, php: 9, c: 10, py: 11, rb: 12,
};

function isStream(value: unknown, src: string): value is Stream {
  if (!value || typeof value !== "object") return false;
  const s = value as Stream;
  if (!Number.isInteger(s.n) || s.n < 0 || s.n > src.length) return false;
  if (!(s.raw instanceof Uint32Array) || s.raw.length !== s.n) return false;
  if (!(s.kind instanceof Uint8Array) || s.kind.length !== s.n) return false;
  if (!(s.line instanceof Uint32Array) || s.line.length !== s.n) return false;
  let line = 0;
  for (let i = 0; i < s.n; i++) {
    if (s.kind[i]! > LIT) return false;
    // Tokens arrive in source order, on line 1 and up, and no token starts before the one before it.
    if (s.line[i]! < 1 || s.line[i]! < line) return false;
    line = s.line[i]!;
  }
  return true;
}

function streamOfJs(src: string, d: Dialect): Stream {
  const r = scan(src, d);
  const drop = boilerplate(r);
  let n = 0;
  for (let i = 0; i < drop.length; i++) if (!drop[i]) n++;
  const raw = new Uint32Array(n);
  const kind = new Uint8Array(n);
  const line = new Uint32Array(n);
  let o = 0;
  for (let i = 0; i < drop.length; i++) {
    if (drop[i]) continue;
    const k = r.kind[i]!;
    raw[o] = k === ID || k === LIT ? r.hash[i]! : stand(r.hash[i]!);
    kind[o] = k;
    line[o] = r.line[i]!;
    o++;
  }
  return { n, raw, kind, line };
}

/** The tokens that start on lines `from` to `to` (1-based, inclusive), as views of the same arrays. */
export function sliceLines(s: Stream, from: number, to: number): Stream {
  let lo = 0;
  let hi = s.n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (s.line[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  const a = lo;
  hi = s.n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (s.line[mid]! <= to) lo = mid + 1;
    else hi = mid;
  }
  return { n: lo - a, raw: s.raw.subarray(a, lo), kind: s.kind.subarray(a, lo), line: s.line.subarray(a, lo) };
}

/** The normalised tokens of a stream. */
export function normStream(s: Stream): Uint32Array {
  const out = new Uint32Array(s.n);
  for (let i = 0; i < s.n; i++) out[i] = normOf(s.kind[i]!, s.raw[i]!);
  return out;
}

/** How many lines of tokens [a, b) say something: a line with only braces, brackets, commas and semicolons doesn't. */
export function meaningfulLines(s: Stream, a = 0, b = s.n): number {
  let count = 0;
  let last = -1;
  for (let i = a; i < b; i++) {
    if (s.kind[i] === PUNCT) continue;
    const l = s.line[i]!;
    if (l !== last) {
      count++;
      last = l;
    }
  }
  return count;
}

// ── Fingerprints ───────────────────────────────────────────────────────────────────────────────

/**
 * An optional native accelerator (server/wasm.ts). It is injected instead of imported so this
 * file stays pure: no Node builtins, no WebAssembly, nothing that a client bundle cannot load.
 * Every call falls back to the JavaScript loops below when no accelerator is registered or when
 * it throws or returns the wrong shape.
 */
export type TwiceAcceleration = {
  kgrams?: (norm: Uint32Array) => Uint32Array;
  winnow?: (h: Uint32Array, w: number) => number[];
  /** The whole `streamOf` pipeline for a built-in dialect id (see `STREAM_IDS`). */
  stream?: (src: string, dialect: number) => Stream | null;
  /** Normal form + k-grams + winnow in one pass: the fingerprints `Corpus.addStream` adds. */
  fingerprints?: (raw: Uint32Array, kind: Uint8Array, w: number) => { hash: Uint32Array; tok: Uint32Array } | null;
};

let acceleration: TwiceAcceleration | null = null;

/** Registers or clears the native accelerator. Passing `null` restores the pure JavaScript path. */
export function setTwiceWasm(accel: TwiceAcceleration | null): void {
  acceleration = accel;
}

const B = 16777619;
let BK = 1;
for (let i = 0; i < K - 1; i++) BK = Math.imul(BK, B);

function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The hash of each run of K tokens, one for every place a run can start, by a rolling polynomial hash. */
export function kgrams(norm: Uint32Array): Uint32Array {
  const fast = acceleration?.kgrams;
  if (fast) {
    try {
      const out = fast(norm);
      if (out instanceof Uint32Array && out.length === Math.max(0, norm.length - K + 1)) return out;
    } catch {
      // A native accelerator that cannot answer must never break the pure path.
    }
  }
  return kgramsJs(norm);
}

function kgramsJs(norm: Uint32Array): Uint32Array {
  const count = norm.length - K + 1;
  if (count <= 0) return new Uint32Array(0);
  const out = new Uint32Array(count);
  let h = 0;
  for (let i = 0; i < K; i++) h = (Math.imul(h, B) + norm[i]!) | 0;
  out[0] = mix(h >>> 0);
  for (let i = K; i < norm.length; i++) {
    h = (Math.imul((h - Math.imul(norm[i - K]!, BK)) | 0, B) + norm[i]!) | 0;
    out[i - K + 1] = mix(h >>> 0);
  }
  return out;
}

/**
 * Winnowing: in every window of W consecutive k-gram hashes keep the smallest (the rightmost when two are equal), and
 * record it once. Any stretch of K + W - 1 tokens that two texts share has a fingerprint they both keep, and about
 * 2 / (W + 1) of the k-grams are kept. Returns the index of each kept k-gram, which is the token it starts at.
 */
export function winnow(h: Uint32Array, w = W): number[] {
  const fast = acceleration?.winnow;
  if (fast) {
    try {
      const out = fast(h, w);
      if (Array.isArray(out)) return out;
    } catch {
      // A native accelerator that cannot answer must never break the pure path.
    }
  }
  return winnowJs(h, w);
}

function winnowJs(h: Uint32Array, w: number): number[] {
  const n = h.length;
  const out: number[] = [];
  if (n === 0) return out;
  if (n < w) {
    let best = 0;
    for (let i = 1; i < n; i++) if (h[i]! <= h[best]!) best = i;
    return [best];
  }
  // A queue of candidates whose hashes rise from front to back.
  const q = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let last = -1;
  for (let i = 0; i < n; i++) {
    while (tail > head && h[q[tail - 1]!]! >= h[i]!) tail--;
    q[tail++] = i;
    if (q[head]! <= i - w) head++;
    if (i >= w - 1) {
      const pick = q[head]!;
      if (pick !== last) {
        out.push(pick);
        last = pick;
      }
    }
  }
  return out;
}

// ── The index ──────────────────────────────────────────────────────────────────────────────────

class Grow<T extends Uint8Array | Uint32Array> {
  a: T;
  n = 0;
  private make: (len: number) => T;
  constructor(make: (len: number) => T, start = 1 << 14) {
    this.make = make;
    this.a = make(start);
  }
  push(v: number): void {
    if (this.n === this.a.length) {
      const bigger = this.make(this.a.length * 2);
      bigger.set(this.a);
      this.a = bigger;
    }
    this.a[this.n++] = v;
  }
  append(src: ArrayLike<number>): void {
    const need = this.n + src.length;
    if (need > this.a.length) {
      let size = Math.max(1, this.a.length);
      while (size < need) size *= 2;
      const bigger = this.make(size);
      bigger.set(this.a.subarray(0, this.n));
      this.a = bigger;
    }
    this.a.set(src, this.n);
    this.n = need;
  }
  /** Gives back the room that was kept for growing. */
  trim(): void {
    if (this.a.length > this.n) this.a = this.a.slice(0, this.n) as T;
  }
}

export type IndexedFile = { path: string; start: number; end: number; test: boolean };

/**
 * The code that was there before: every file's tokens (one array for the lot) and a table from fingerprint to the
 * places that hold it. Built a file at a time with `add`, sealed once with `seal`, then asked with `matchQuery`.
 */
export class Corpus {
  readonly files: IndexedFile[] = [];
  private raw = new Grow<Uint32Array>((n) => new Uint32Array(n));
  private kind = new Grow<Uint8Array>((n) => new Uint8Array(n));
  private line = new Grow<Uint32Array>((n) => new Uint32Array(n));
  private fpHash = new Grow<Uint32Array>((n) => new Uint32Array(n));
  private fpTok = new Grow<Uint32Array>((n) => new Uint32Array(n));
  /**
   * 1.27: the sealed table is flat CSR, two typed arrays and nothing else: `keys` holds every fingerprint sorted
   * ascending, `toks` the token each one carries, in the same order (ties: the later token first, the order the old
   * hash chains walked). 8 bytes a fingerprint instead of ~24 with the chained buckets, no per-posting object.
   */
  private keys: Uint32Array = new Uint32Array(0);
  private toks: Uint32Array = new Uint32Array(0);
  private count = 0;
  sealed = false;

  get tokens(): number {
    return this.raw.n;
  }
  get fingerprints(): number {
    return this.sealed ? this.count : this.fpHash.n;
  }

  /** Bytes held by the typed arrays (tokens, kinds, lines and the fingerprint table): what the index costs. */
  get bytes(): number {
    const arrays = [this.raw.a, this.kind.a, this.line.a, this.fpHash.a, this.fpTok.a, this.keys, this.toks];
    return arrays.reduce((n, a) => n + a.byteLength, 0);
  }

  /** Adds a file's stream; returns its number, or -1 when it is too short to hold a fingerprint. */
  addStream(path: string, s: Stream): number {
    if (this.sealed || s.n < K) return -1;
    const start = this.raw.n;
    this.raw.append(s.raw);
    this.kind.append(s.kind);
    this.line.append(s.line);
    if (!this.addFingerprints(s, start)) {
      const kg = kgrams(normStream(s));
      for (const idx of winnow(kg)) {
        this.fpHash.push(kg[idx]!);
        this.fpTok.push(start + idx);
      }
    }
    this.files.push({ path, start, end: start + s.n, test: isTestFile(path) });
    return this.files.length - 1;
  }

  /** The native one-pass fingerprints, or false to let the JavaScript loops fill the table. */
  private addFingerprints(s: Stream, start: number): boolean {
    const fast = acceleration?.fingerprints;
    if (!fast) return false;
    try {
      const out = fast(s.raw, s.kind, W);
      if (!out || !(out.hash instanceof Uint32Array) || !(out.tok instanceof Uint32Array)) return false;
      const most = s.n - K + 1;
      if (out.hash.length !== out.tok.length || out.hash.length === 0 || out.hash.length > most) return false;
      let previous = -1;
      for (let i = 0; i < out.hash.length; i++) {
        const at = out.tok[i]!;
        // Winnow keeps indices in source order, once each; anything else is not its answer.
        if (at >= s.n || at <= previous) return false;
        previous = at;
      }
      for (let i = 0; i < out.hash.length; i++) {
        this.fpHash.push(out.hash[i]!);
        this.fpTok.push(start + out.tok[i]!);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Reads source text and adds it. False when the file isn't one this reads, or is too short. */
  add(path: string, src: string, d: Dialect | null = dialectOf(path)): boolean {
    if (!d) return false;
    return this.addStream(path, streamOf(src, d)) >= 0;
  }

  /** Builds the table. Nothing is added after this. */
  seal(): void {
    if (this.sealed) return;
    this.sealed = true;
    for (const g of [this.raw, this.kind, this.line]) g.trim();
    const n = this.fpHash.n;
    const hash = this.fpHash.a;
    const tok = this.fpTok.a;
    // Two stable counting passes over 16 bits each sort the postings by fingerprint; starting from the last one keeps
    // equal fingerprints latest-first. No comparator, no objects: O(n) with two 256 KB count tables.
    let order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = n - 1 - i;
    let spare = new Uint32Array(n);
    const counts = new Uint32Array(65_537);
    for (const shift of [0, 16]) {
      counts.fill(0);
      for (let i = 0; i < n; i++) counts[((hash[order[i]!]! >>> shift) & 0xffff) + 1]!++;
      for (let b = 1; b < counts.length; b++) counts[b]! += counts[b - 1]!;
      for (let i = 0; i < n; i++) {
        const at = order[i]!;
        spare[counts[(hash[at]! >>> shift) & 0xffff]!++] = at;
      }
      [order, spare] = [spare, order];
    }
    const keys = spare; // reused: the pass buffer becomes the sorted fingerprints
    const toks = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const at = order[i]!;
      keys[i] = hash[at]!;
      toks[i] = tok[at]!;
    }
    this.keys = keys;
    this.toks = toks;
    this.count = n;
    // The unsorted postings are gone: the sorted pair is the whole table.
    this.fpHash = new Grow<Uint32Array>((m) => new Uint32Array(m), 0);
    this.fpTok = new Grow<Uint32Array>((m) => new Uint32Array(m), 0);
  }

  /** The index of the file that holds token `g`. */
  fileOf(g: number): number {
    let lo = 0;
    let hi = this.files.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.files[mid]!.start <= g) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** The tokens carrying fingerprint `h`: their global indexes, or false when there are more than `COMMON`. */
  find(h: number, into: number[]): boolean {
    into.length = 0;
    const keys = this.keys;
    const key = h >>> 0;
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[mid]! < key) lo = mid + 1;
      else hi = mid;
    }
    for (let e = lo; e < this.count && keys[e] === key; e++) {
      if (into.length >= COMMON) return false;
      into.push(this.toks[e]!);
    }
    return true;
  }

  normAt(g: number): number {
    return normOf(this.kind.a[g]!, this.raw.a[g]!);
  }
  rawAt(g: number): number {
    return this.raw.a[g]!;
  }
  /** The line of token `rel` of file `f`, as the file had it. */
  lineAt(f: number, rel: number): number {
    return this.line.a[this.files[f]!.start + rel]!;
  }
}

// ── Looking a block up ─────────────────────────────────────────────────────────────────────────

/** Something to look for: a block of new code as a stream, and its normal form. */
export type Query = { stream: Stream; norm: Uint32Array; test: boolean; path: string };

export function queryOf(path: string, stream: Stream): Query {
  return { stream, norm: normStream(stream), test: isTestFile(path), path };
}

/** A stretch of a query and the stretch of a file it repeats. */
export type Region = {
  /** Token ranges, [start, end): in the query's stream, and in the file's. */
  qs: number;
  qe: number;
  file: number;
  cs: number;
  ce: number;
  /** Tokens that agree, tokens in the new stretch, and how alike (0 to 1). */
  matched: number;
  tokens: number;
  similarity: number;
  /** Meaningful lines of the new stretch. */
  lines: number;
  kind: "copy" | "shape";
  /** Other places that repeat the same stretch, best first. */
  alts: Region[];
};

export type MatchOptions = {
  minTokens?: number;
  minLines?: number;
  minSimilarity?: number;
  /** For a block looked up among the blocks of its own branch: its number there. Earlier blocks, and the block's own earlier part, are left to the others. */
  self?: number;
  /** A place to leave out: code the branch moved or deleted, or the very lines being asked about. */
  drop?: (r: Region) => boolean;
  /** How many separate stretches one block can have. */
  max?: number;
};

type Seg = { file: number; qs: number; qe: number; cs: number; ce: number };

const SPAN = 4_194_304;
const HALF = 2_097_152;

/**
 * What a stretch adds to the one before it in a chain, or -1 when it can't follow: it must end later than the one before
 * on both sides and start no more than `GAP` tokens after it. A start that overlaps the one before (a token both ends
 * agree on) is trimmed, so no token counts twice.
 */
function follows(prev: Seg, seg: Seg): number {
  const trim = Math.max(0, prev.qe - seg.qs, prev.ce - seg.cs);
  const qs = seg.qs + trim;
  const cs = seg.cs + trim;
  if (qs >= seg.qe || qs - prev.qe > GAP || cs - prev.ce > GAP) return -1;
  return seg.qe - qs;
}

/** Shared stretches of one file, as the longest chains of exact stretches that lie in order and are near each other. */
function chains(segs: Seg[], minTokens: number): Array<{ list: Seg[]; matched: number }> {
  const out: Array<{ list: Seg[]; matched: number }> = [];
  let left = segs.slice().sort((a, b) => b.qe - b.qs - (a.qe - a.qs)).slice(0, 300);
  for (let round = 0; round < 3 && left.length; round++) {
    const s = left.slice().sort((a, b) => a.qs - b.qs || a.cs - b.cs);
    const best: number[] = [];
    const prev: number[] = [];
    let top = 0;
    for (let i = 0; i < s.length; i++) {
      const si = s[i]!;
      best[i] = si.qe - si.qs;
      prev[i] = -1;
      for (let j = 0; j < i; j++) {
        const gain = follows(s[j]!, si);
        if (gain >= 0 && best[j]! + gain > best[i]!) {
          best[i] = best[j]! + gain;
          prev[i] = j;
        }
      }
      if (best[i]! > best[top]!) top = i;
    }
    if (best[top]! < minTokens) break;
    const list: Seg[] = [];
    for (let i = top; i >= 0; i = prev[i]!) list.unshift(s[i]!);
    out.push({ list, matched: best[top]! });
    const from = list[0]!.qs;
    const to = list[list.length - 1]!.qe;
    left = left.filter((x) => !(x.qs < to && x.qe > from));
  }
  return out;
}

/**
 * A chain cut back to whole lines of the new code: a first or last line that is only partly in it (one token of the next
 * statement that happens to agree) is left out, so the lines it is reported on are lines the repeat really covers.
 * Returns the chain and how many tokens that took off, or null when nothing is left.
 */
function wholeLines(list: Seg[], line: Uint32Array, n: number): { list: Seg[]; cut: number } | null {
  const out = list.map((x) => ({ ...x }));
  const first = out[0]!;
  const last = out[out.length - 1]!;
  let cut = 0;
  if (first.qs > 0 && line[first.qs - 1] === line[first.qs]) {
    const l = line[first.qs]!;
    let k = first.qs;
    while (k < first.qe && line[k] === l) k++;
    cut += k - first.qs;
    first.cs += k - first.qs;
    first.qs = k;
  }
  if (last.qe < n && line[last.qe] === line[last.qe - 1]) {
    const l = line[last.qe - 1]!;
    let k = last.qe;
    while (k > last.qs && line[k - 1] === l) k--;
    cut += last.qe - k;
    last.ce -= last.qe - k;
    last.qe = k;
  }
  return first.qs < first.qe && last.qs < last.qe && first.qs < last.qe ? { list: out, cut } : null;
}

/** Tokens that carry only data: a value, a name that is a key, a separator, a sign. */
const DATA_OK = new Set<number>();
for (const t of [":", "-", ",", "(", ")", "[", "]", "{", "}", "true", "false", "null", "nil", "undefined", "None", "True", "False"]) DATA_OK.add(stand(fnv(t)));

/** A table: a stretch with next to no code in it, only values and separators. */
export function isDataTable(s: Stream, a: number, b: number): boolean {
  let code = 0;
  for (let i = a; i < b; i++) {
    const k = s.kind[i]!;
    if (k === ID || k === LIT) continue;
    if (DATA_OK.has(s.raw[i]!)) continue;
    code++;
  }
  return code <= Math.max(4, Math.floor((b - a) * 0.05));
}

/** The same few lines over and over (a run of one kind of statement) says nothing either. */
export function isRepetitive(s: Stream, a: number, b: number): boolean {
  const shapes = new Set<number>();
  let lines = 0;
  let cur = -1;
  let h = 0;
  let any = false;
  const close = (): void => {
    if (cur >= 0 && any) {
      shapes.add(h);
      lines++;
    }
  };
  for (let i = a; i < b; i++) {
    const l = s.line[i]!;
    if (l !== cur) {
      close();
      cur = l;
      h = 0;
      any = false;
    }
    if (s.kind[i] !== PUNCT) any = true;
    h = (Math.imul(h, 31) + normOf(s.kind[i]!, s.raw[i]!)) | 0;
  }
  close();
  return lines >= MIN_LINES && shapes.size / lines < 0.4;
}

/**
 * The places in `corpus` that repeat part of the block `q`. Fingerprints they share are extended along the line they
 * sit on (the same tokens in the same order, names and literals set aside) into stretches; stretches of one file that
 * lie in order, with at most `GAP` tokens between, are one region. A region counts when it holds `minTokens` agreeing
 * tokens over `minLines` meaningful lines and `minSimilarity` of it agrees (agreeing tokens over the tokens the new
 * stretch spans). It is a "copy" when its tokens are the same ones, names and literals included, and "same shape"
 * otherwise. Regions that overlap are the same stretch found in more places: the best is kept and the others are its `alts`.
 */
export function matchQuery(c: Corpus, q: Query, o: MatchOptions = {}): Region[] {
  const minTokens = o.minTokens ?? MIN_TOKENS;
  const minLines = o.minLines ?? MIN_LINES;
  const minSim = o.minSimilarity ?? MIN_SIMILARITY;
  const n = q.norm.length;
  if (n < K || !c.files.length) return [];
  if (!c.sealed) c.seal();
  const stream = q.stream;

  // Seeds: where a fingerprint of the block is also a fingerprint of a file, on a diagonal (file, offset between them).
  const seeds = new Map<number, number[]>();
  const found: number[] = [];
  const kg = kgrams(q.norm);
  for (const p of winnow(kg)) {
    if (!c.find(kg[p]!, found)) continue;
    for (const g of found) {
      const f = c.fileOf(g);
      if (o.self !== undefined && f < o.self) continue;
      const rel = g - c.files[f]!.start;
      // A block is only ever matched with what lies after it in its own run.
      if (f === o.self && rel <= p) continue;
      const key = f * SPAN + (rel - p + HALF);
      const list = seeds.get(key);
      if (list) list.push(p);
      else seeds.set(key, [p]);
    }
  }
  if (!seeds.size) return [];

  // Stretches: each seed extended both ways while the normal forms agree.
  const byFile = new Map<number, Seg[]>();
  for (const [key, ps] of seeds) {
    const f = Math.floor(key / SPAN);
    const d = key - f * SPAN - HALF;
    const file = c.files[f]!;
    const size = file.end - file.start;
    ps.sort((a, b) => a - b);
    let covered = 0;
    for (const p of ps) {
      if (p < covered) continue;
      let ok = true;
      for (let t = p; t < p + K; t++) if (q.norm[t] !== c.normAt(file.start + t + d)) {
        ok = false;
        break;
      }
      if (!ok) continue;
      let a = p;
      let b = p + K;
      while (b < n && b + d < size && q.norm[b] === c.normAt(file.start + b + d)) b++;
      while (a > covered && a - 1 + d >= 0 && q.norm[a - 1] === c.normAt(file.start + a - 1 + d)) a--;
      covered = b;
      const seg: Seg = { file: f, qs: a, qe: b, cs: a + d, ce: b + d };
      // Inside one block, a stretch that overlaps its own copy is a repeating pattern, not two copies.
      if (f === o.self && seg.cs < seg.qe) continue;
      const list = byFile.get(f);
      if (list) list.push(seg);
      else byFile.set(f, [seg]);
    }
  }

  // Regions: the chains, kept when big and alike enough, and not boilerplate.
  const regions: Region[] = [];
  for (const [f, segs] of byFile) {
    const file = c.files[f]!;
    for (const chain of chains(segs, minTokens)) {
      const whole = wholeLines(chain.list, stream.line, n);
      if (!whole) continue;
      const list = whole.list;
      const matched = chain.matched - whole.cut;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const tokens = last.qe - first.qs;
      const similarity = matched / tokens;
      if (similarity < minSim) continue;
      const lines = meaningfulLines(stream, first.qs, last.qe);
      if (lines < minLines) continue;
      if (isDataTable(stream, first.qs, last.qe) || isRepetitive(stream, first.qs, last.qe)) continue;
      let kind: Region["kind"] = "shape";
      if (list.length === 1 && last.qe - first.qs === last.ce - first.cs) {
        kind = "copy";
        for (let t = 0; t < last.qe - first.qs; t++) {
          if (stream.raw[first.qs + t] !== c.rawAt(file.start + first.cs + t)) {
            kind = "shape";
            break;
          }
        }
      }
      const r: Region = { qs: first.qs, qe: last.qe, file: f, cs: first.cs, ce: last.ce, matched, tokens, similarity, lines, kind, alts: [] };
      if (o.drop?.(r)) continue;
      regions.push(r);
    }
  }

  // The best of each stretch; the places that repeat the same stretch are its alternatives.
  const score = (r: Region): number => r.matched * r.similarity;
  regions.sort((a, b) => score(b) - score(a) || Number(c.files[a.file]!.test) - Number(c.files[b.file]!.test) || (c.files[a.file]!.path < c.files[b.file]!.path ? -1 : 1) || a.cs - b.cs);
  const picked: Region[] = [];
  for (const r of regions) {
    const same = picked.find((p) => overlap(p.qs, p.qe, r.qs, r.qe) * 2 >= Math.min(p.qe - p.qs, r.qe - r.qs));
    if (same) {
      if (same.alts.length < MAX_ALTS) same.alts.push(r);
    } else if (picked.length < (o.max ?? 6)) picked.push(r);
  }
  return picked;
}

const overlap = (a: number, b: number, c: number, d: number): number => Math.max(0, Math.min(b, d) - Math.max(a, c));

// ── What the branch changed ────────────────────────────────────────────────────────────────────

export type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };
export type FileChange = {
  /** The path now; for a file that was deleted, the one it had. */
  path: string;
  /** Where a renamed file came from. */
  from: string | null;
  status: "A" | "M" | "D" | "R";
  hunks: Hunk[];
};

/**
 * `git diff -U0 -M` as what each file did: its status and where lines came and went. With no lines of context every
 * hunk is one change in a row, so the header says all there is to know; the lines themselves are never read.
 */
export function parseBranchDiff(text: string): FileChange[] {
  const out: FileChange[] = [];
  let cur: FileChange | null = null;
  for (const raw of text.split("\n")) {
    const row = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (row.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(row);
      cur = { path: m?.[2] ?? "", from: null, status: "M", hunks: [] };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (row.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (m) cur.hunks.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
      continue;
    }
    // Only the header lines before the first hunk say anything about the file.
    if (cur.hunks.length) continue;
    if (row.startsWith("new file mode")) cur.status = "A";
    else if (row.startsWith("deleted file mode")) cur.status = "D";
    else if (row.startsWith("rename from ")) {
      cur.status = "R";
      cur.from = row.slice("rename from ".length);
    } else if (row.startsWith("rename to ")) cur.path = row.slice("rename to ".length);
    else if (row.startsWith("--- a/") && cur.status === "D") cur.path = row.slice("--- a/".length).replace(/\t$/, "");
    else if (row.startsWith("+++ b/") && cur.status !== "R") cur.path = row.slice("+++ b/".length).replace(/\t$/, "");
  }
  return out.filter((f) => f.path);
}

/** How many of the old file's lines `start` to `end` this change removed (a deleted file removed them all). */
export function removedIn(f: FileChange, start: number, end: number): number {
  if (f.status === "D") return end - start + 1;
  let n = 0;
  for (const h of f.hunks) if (h.oldCount > 0) n += overlap(start, end + 1, h.oldStart, h.oldStart + h.oldCount);
  return n;
}

/** Where a line of the old file is now (a line this change removed has no place; call `removedIn` first). */
export function lineNow(f: FileChange | undefined, line: number): number {
  if (!f) return line;
  let shift = 0;
  for (const h of f.hunks) {
    const last = h.oldCount === 0 ? h.oldStart : h.oldStart + h.oldCount - 1;
    if (last < line) shift += h.newCount - h.oldCount;
  }
  return line + shift;
}

/** A block that is new code: a stretch of lines the branch added in one file, with its tokens. */
export type Block = { path: string; start: number; end: number; query: Query };

/**
 * The runs of added lines in a file, as blocks. Changes with only a blank line, a comment or a brace between them are one
 * run. A run counts when it holds `MIN_LINES` meaningful lines.
 */
export function blocksOf(path: string, stream: Stream, added: ReadonlyArray<readonly [number, number]>, minLines = MIN_LINES): Block[] {
  const sorted = added.slice().sort((a, b) => a[0] - b[0]);
  const runs: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const prev = runs[runs.length - 1];
    if (prev && a - prev[1] <= 4) {
      const gap = sliceLines(stream, prev[1] + 1, a - 1);
      if (meaningfulLines(gap) === 0) {
        prev[1] = Math.max(prev[1], b);
        continue;
      }
    }
    runs.push([a, b]);
  }
  const out: Block[] = [];
  for (const [a, b] of runs) {
    const s = sliceLines(stream, a, b);
    if (s.n < K || meaningfulLines(s) < minLines) continue;
    out.push({ path, start: s.line[0]!, end: s.line[s.n - 1]!, query: queryOf(path, s) });
  }
  return out;
}

// ── The answer ─────────────────────────────────────────────────────────────────────────────────

export type Place = { path: string; start: number; end: number };

export type TwiceMatch = {
  id: string;
  /** In the code that was already here, or in other new code of this branch. */
  where: "repo" | "branch";
  /** The new code, and what it repeats. */
  at: Place;
  like: Place;
  kind: "copy" | "shape";
  /** Percent, 0 to 100. */
  similarity: number;
  tokens: number;
  lines: number;
  /** Other places that repeat the same code. */
  others: number;
  /** Both places are tests. */
  tests: boolean;
  /** The first lines of each, secrets masked. */
  atText: string[];
  likeText: string[];
};

export type TwiceView = {
  matches: TwiceMatch[];
  /** Blocks of five or more repeated lines found, before the best twenty were kept. */
  total: number;
  /** The index of the old code wasn't finished in time, or the new code was more than was read. */
  partial: boolean;
  /** The old code was more than the index takes (15,000 files, 25 MB), so some of it wasn't read. */
  capped: boolean;
  /** False while the index of the old code is still being built. */
  ready: boolean;
  /** Files indexed, and the commit they are from. */
  files: number;
  base: string | null;
  at: string;
};

export const emptyView = (at: string, ready = true): TwiceView => ({ matches: [], total: 0, partial: false, capped: false, ready, files: 0, base: null, at });

/** `src/a.ts:10-31`. */
export const placeText = (p: Place): string => (p.end > p.start ? `${p.path}:${p.start}-${p.end}` : `${p.path}:${p.start}`);

/** The matches worth a person's time: the ones that aren't between tests, best first. */
export const mainMatches = (v: Pick<TwiceView, "matches">): TwiceMatch[] => v.matches.filter((m) => !m.tests);

/** Ranks matches: not tests first, then the bigger and likelier. */
export function rank(list: TwiceMatch[]): TwiceMatch[] {
  return list.slice().sort((a, b) => Number(a.tests) - Number(b.tests) || b.tokens * b.similarity - a.tokens * a.similarity || (a.at.path < b.at.path ? -1 : a.at.path > b.at.path ? 1 : a.at.start - b.at.start));
}

/** The first lines of a stretch, trimmed and set against the left, for showing. */
export function snippetOf(lines: readonly string[], start: number, end: number, max = 6, width = 140): string[] {
  const pick: string[] = [];
  for (let l = start; l <= end && pick.length < max; l++) {
    const t = (lines[l - 1] ?? "").replace(/\s+$/, "");
    if (!t && !pick.length) continue;
    pick.push(t);
  }
  while (pick.length && !pick[pick.length - 1]) pick.pop();
  const indent = Math.min(...pick.filter(Boolean).map((t) => /^[ \t]*/.exec(t)![0].length), Infinity);
  const cut = Number.isFinite(indent) ? indent : 0;
  return pick.map((t) => {
    const x = t.slice(cut).replace(/\t/g, "  ");
    return x.length > width ? `${x.slice(0, width - 1)}…` : x;
  });
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** The note "Tell the agent" queues: one line for each of the best few, in the words a reviewer would use. */
export function tellText(v: Pick<TwiceView, "matches">, max = 5): string | null {
  const list = mainMatches(v).slice(0, max);
  if (!list.length) return null;
  const lines = list.map((m) =>
    m.where === "repo"
      ? `- Reuse \`${placeText(m.like)}\` instead of the copy in \`${placeText(m.at)}\`, or say why both are needed.`
      : `- \`${placeText(m.at)}\` and \`${placeText(m.like)}\` are written twice in this branch: write it once and use it from both, or say why both are needed.`,
  );
  return ["Faro compared the lines this branch adds with the code that was already in the repository. New code repeats it in these places:", ...lines].join("\n");
}

/** The same list as one string, so a list the agent was told isn't sent again. */
export const signatureOf = (v: Pick<TwiceView, "matches">): string =>
  mainMatches(v)
    .slice(0, 5)
    .map((m) => `${m.where}:${placeText(m.at)}:${placeText(m.like)}`)
    .join("|");

/**
 * "New code repeating code already in the repo: 2 blocks (src/a.ts:10-31 like src/util/date.ts:4-25, …)" for Checked by
 * Faro, and a second sentence for code written twice in the branch. Null when there is none: the blocks that are only
 * between tests are left out.
 */
export function twiceShipText(e: Pick<TwiceView, "matches"> | null | undefined): string | null {
  if (!e) return null;
  const list = mainMatches(e);
  const repo = list.filter((m) => m.where === "repo");
  const branch = list.filter((m) => m.where === "branch");
  const part = (items: TwiceMatch[]): string => {
    const shown = items.slice(0, 2).map((m) => `${placeText(m.at)} like ${placeText(m.like)}`);
    return `${items.length} block${items.length === 1 ? "" : "s"} (${shown.join(", ")}${items.length > 2 ? ", …" : ""})`;
  };
  const out: string[] = [];
  if (repo.length) out.push(`New code repeating code already in the repo: ${part(repo)}`);
  if (branch.length) out.push(`${repo.length ? "and written twice in this branch" : "New code written twice in this branch"}: ${part(branch)}`);
  return out.length ? out.join(" ").slice(0, 400) : null;
}

/** The text of the tool's answer: the places in the repository with code like the code that was asked about. */
export type Similar = { path: string; start: number; end: number; similarity: number; kind: "copy" | "shape"; where: "repo" | "branch"; text: string[] };

export function similarText(found: readonly Similar[], note: string | null): string {
  if (!found.length) return `Nothing like this found in the repository.${note ? ` ${note}` : ""}`;
  const out = [`${found.length} place${found.length === 1 ? "" : "s"} in this repository with code like this:`];
  found.forEach((s, i) => {
    out.push(`${i + 1}. ${placeText(s)}: ${s.similarity}% alike, ${s.kind === "copy" ? "the same code" : "the same shape, names or values changed"}${s.where === "branch" ? " (new in this branch)" : ""}`);
    for (const l of s.text) out.push(`   | ${l}`);
  });
  out.push("Reuse it where it fits instead of writing a second one; read the place first to see whether it does what you need.");
  if (note) out.push(note);
  return out.join("\n");
}
