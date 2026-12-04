/**
 * Faro 1.14 A, "Do the tests bite?": small, plausible faults to put into the lines a change added,
 * so the check can be run on each and say which ones no test noticed. Pure text work; the daemon
 * (server/lab-mutate.ts) writes a fault into a throwaway copy, runs the check and puts the file back.
 *
 * What is mutated: a flipped comparison (`<` and `<=`, `>` and `>=`), `===` and `!==` (`==` and `!=`),
 * `&&` and `||` (`and` and `or`), `true` and `false`, a dropped `!` (`not`), an `if` or `while`
 * condition negated, `+` and `-`, and, when a line has nothing else, a number made `n + 1` or `0`.
 * One fault per line, for JS and TS, Python, Go, Rust and the C family (Java, Kotlin, C#, C, C++).
 *
 * What is never mutated: tests, docs, configs, lockfiles, generated or minified files; comments,
 * imports, logging lines, anything inside a string, a template literal, a regex or a char literal.
 * A small lexer reads the whole file first, so a line inside a block comment or a multi-line string
 * is known to be one. Where the lexer isn't sure (an unfinished string, a macro, a `/` that could be
 * a regex), the line is left alone: a fault that stops the code compiling would only prove the
 * compiler works.
 */
import { isTestFile } from "./hardchecks";
import { redactSecrets } from "./redact";

type LangId = "js" | "py" | "go" | "rs" | "c";
export type Lang = { id: LangId; jsx: boolean };

const EXT: Record<string, Lang> = {
  js: { id: "js", jsx: false },
  mjs: { id: "js", jsx: false },
  cjs: { id: "js", jsx: false },
  jsx: { id: "js", jsx: true },
  ts: { id: "js", jsx: false },
  mts: { id: "js", jsx: false },
  cts: { id: "js", jsx: false },
  tsx: { id: "js", jsx: true },
  py: { id: "py", jsx: false },
  go: { id: "go", jsx: false },
  rs: { id: "rs", jsx: false },
  java: { id: "c", jsx: false },
  kt: { id: "c", jsx: false },
  cs: { id: "c", jsx: false },
  c: { id: "c", jsx: false },
  h: { id: "c", jsx: false },
  cc: { id: "c", jsx: false },
  cpp: { id: "c", jsx: false },
  hpp: { id: "c", jsx: false },
};

export function langOf(path: string): Lang | null {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  return m ? (EXT[m[1]!.toLowerCase()] ?? null) : null;
}

const SKIP_DIR = /(?:^|\/)(?:node_modules|vendor|dist|build|out|target|coverage|\.git|\.next|\.venv|venv|__pycache__|__generated__|generated|__mocks__|__snapshots__|fixtures?|testdata|mocks?|stubs?|\.storybook|docs?|examples?|samples?|benchmarks?)\//i;
const SKIP_FILE = /\.min\.|\.d\.[cm]?ts$|\.config\.[cm]?[jt]s$|\.setup\.[cm]?[jt]s$|\.stories\.|\.generated\.|\.gen\.|_gen\.go$|\.pb\.|_pb2|^conftest\.py$|^\.[\w.-]*rc\.[cm]?js$/i;

/** A file the probe may break: source code in a language it knows, not a test, not generated, not config. */
export function isSourcePath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  if (!langOf(p) || isTestFile(p) || SKIP_DIR.test(p)) return false;
  return !SKIP_FILE.test(p.slice(p.lastIndexOf("/") + 1));
}

// ── Reading a file: which characters are code ──────────────────────────────────────────────────

/** Stands for a character of a string, template, regex or char literal in the code view of a line. */
const STR = "\u0002";

type LexLine = { text: string; view: string; bad: boolean };

const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUM = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[A-Za-z_]*/y;
/** After these words a `/` starts a regex rather than dividing. */
const REGEX_AFTER = new Set(["return", "typeof", "case", "in", "of", "instanceof", "new", "delete", "void", "throw", "yield", "await", "else", "do"]);

/**
 * Classifies every character of `text`: `c` code, `s` string-like, `m` comment. Lines that begin
 * inside something that spans lines, or where the reading went doubtful, come back `bad`.
 */
function lex(text: string, id: LangId): { kind: string[]; bad: number[]; cross: number[]; unsafe: boolean } {
  const n = text.length;
  const kind: string[] = new Array<string>(n).fill("c");
  const bad: number[] = [];
  const cross: number[] = [];
  let unsafe = false;
  // JS templates: `tpl` is the text of one, `expr` is the code of a `${ }` inside one.
  const stack: Array<{ expr: boolean; depth: number }> = [];
  let lastSig = "";
  let lastWord = "";
  let i = 0;

  const fill = (a: number, b: number, k: string): void => {
    const kk = stack.length ? "s" : k;
    for (let p = a; p < b && p < n; p++) {
      kind[p] = kk;
      if (text[p] === "\n") cross.push(p);
    }
  };
  const eol = (from: number): number => {
    const e = text.indexOf("\n", from);
    return e < 0 ? n : e;
  };
  const quoted = (start: number, delim: string, multi: boolean): number => {
    let p = start + 1;
    while (p < n) {
      const ch = text[p]!;
      if (ch === "\\") {
        p += 2;
        continue;
      }
      if (ch === delim) return p + 1;
      if (ch === "\n" && !multi) {
        bad.push(start);
        return p;
      }
      p++;
    }
    bad.push(start);
    return n;
  };
  const until = (start: number, from: number, closer: string): number => {
    const e = text.indexOf(closer, from);
    if (e < 0) {
      bad.push(start);
      return n;
    }
    return e + closer.length;
  };
  const triple = (start: number, q: string): number => {
    let p = start + 3;
    while (p < n) {
      if (text[p] === "\\") p += 2;
      else if (text.startsWith(q, p)) return p + 3;
      else p++;
    }
    bad.push(start);
    return n;
  };
  const blockEnd = (start: number): number => {
    if (id === "rs") {
      let depth = 0;
      let p = start;
      while (p < n) {
        if (text[p] === "/" && text[p + 1] === "*") {
          depth++;
          p += 2;
        } else if (text[p] === "*" && text[p + 1] === "/") {
          depth--;
          p += 2;
          if (depth === 0) return p;
        } else p++;
      }
      bad.push(start);
      return n;
    }
    return until(start, start + 2, "*/");
  };
  const regexEnd = (start: number): number => {
    let p = start + 1;
    let inClass = false;
    while (p < n) {
      const ch = text[p]!;
      if (ch === "\\") p += 2;
      else if (ch === "\n") {
        bad.push(start);
        return p;
      } else if (ch === "[") {
        inClass = true;
        p++;
      } else if (ch === "]") {
        inClass = false;
        p++;
      } else if (ch === "/" && !inClass) {
        p++;
        while (p < n && /[a-z]/i.test(text[p]!)) p++;
        return p;
      } else p++;
    }
    bad.push(start);
    return n;
  };
  const operand = (): void => {
    lastSig = '"';
    lastWord = "";
  };

  while (i < n) {
    const c = text[i]!;
    const top = stack[stack.length - 1];

    // The text of a JS template literal.
    if (top && !top.expr) {
      if (c === "\\") {
        fill(i, i + 2, "s");
        i += 2;
      } else if (c === "`") {
        kind[i] = "s";
        stack.pop();
        operand();
        i++;
      } else if (c === "$" && text[i + 1] === "{") {
        fill(i, i + 2, "s");
        stack.push({ expr: true, depth: 0 });
        i += 2;
      } else {
        kind[i] = "s";
        if (c === "\n") cross.push(i);
        i++;
      }
      continue;
    }

    if (c === "\n") {
      if (stack.length) cross.push(i);
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }

    // Comments.
    if (id === "py") {
      if (c === "#") {
        const e = eol(i);
        fill(i, e, "m");
        i = e;
        continue;
      }
    } else {
      if (c === "/" && text[i + 1] === "/") {
        const e = eol(i);
        fill(i, e, "m");
        i = e;
        continue;
      }
      if (c === "/" && text[i + 1] === "*") {
        const e = blockEnd(i);
        fill(i, e, "m");
        i = e;
        continue;
      }
      if (id === "js" && c === "#" && i === 0 && text[1] === "!") {
        const e = eol(i);
        fill(i, e, "m");
        i = e;
        continue;
      }
      // A preprocessor line: neither code to break nor safe to read.
      if (id === "c" && c === "#" && /^[ \t]*$/.test(text.slice(text.lastIndexOf("\n", i - 1) + 1, i))) {
        const e = eol(i);
        bad.push(i);
        fill(i, e, "m");
        i = e;
        continue;
      }
    }

    // C# strings with a prefix: verbatim (@"…") can span lines and doubles its quotes, interpolated ($"…")
    // can nest quotes inside its braces. Read as strings, and the line they are on is left alone.
    if (id === "c" && (c === "@" || c === "$")) {
      let p = i;
      while (text[p] === "@" || text[p] === "$") p++;
      if (text[p] === '"' && p - i <= 2) {
        bad.push(i);
        let e: number;
        if (text.slice(i, p).includes("@")) {
          e = p + 1;
          while (e < n && !(text[e] === '"' && text[e + 1] !== '"')) e += text[e] === '"' ? 2 : 1;
          e = Math.min(n, e + 1);
        } else e = quoted(p, '"', false);
        fill(i, e, "s");
        operand();
        i = e;
        continue;
      }
    }

    // Strings and the like.
    if (c === '"' || c === "'" || c === "`") {
      let e = -1;
      if (id === "js") {
        if (c === "`") {
          stack.push({ expr: false, depth: 0 });
          kind[i] = "s";
          i++;
          continue;
        }
        e = quoted(i, c, false);
      } else if (id === "py") {
        e = text.startsWith(c.repeat(3), i) ? triple(i, c.repeat(3)) : c === "`" ? -1 : quoted(i, c, false);
      } else if (id === "go") {
        e = c === "`" ? until(i, i + 1, "`") : quoted(i, c, false);
      } else if (id === "rs") {
        if (c === '"') e = quoted(i, c, true);
        else if (c === "'") {
          // A char literal, or a lifetime ('a), which is ordinary punctuation here.
          if (text[i + 1] === "\\") {
            const close = text.indexOf("'", i + 3);
            if (close > 0 && close - i <= 12) e = close + 1;
          } else {
            const cp = text.codePointAt(i + 1);
            if (cp !== undefined && cp !== 39 && cp !== 10) {
              const len = cp > 0xffff ? 2 : 1;
              if (text[i + 1 + len] === "'") e = i + 2 + len;
            }
          }
        }
      } else {
        // The C family: text blocks (""") span lines; a doubtful ' or backtick leaves the line alone.
        if (c === '"' && text.startsWith('"""', i)) e = until(i, i + 3, '"""');
        else if (c === "`") bad.push(i);
        else e = quoted(i, c, false);
      }
      if (e > i) {
        fill(i, e, "s");
        operand();
        i = e;
        continue;
      }
      if (c === "`") {
        bad.push(i);
        i++;
        continue;
      }
    }

    // A `/` in JS and TS: a regex literal or a division, by what came before it.
    if (id === "js" && c === "/") {
      let regex: boolean;
      if (lastSig === "") regex = true;
      else if (/[\w$]/.test(lastSig)) regex = REGEX_AFTER.has(lastWord);
      else if (lastSig === ")" || lastSig === "]" || lastSig === '"') regex = false;
      else if (lastSig === "}") {
        bad.push(i);
        regex = false;
      } else regex = true;
      if (regex) {
        const e = regexEnd(i);
        fill(i, e, "s");
        operand();
        i = e;
        continue;
      }
    }

    if (c.charCodeAt(0) > 127 || /[A-Za-z_$]/.test(c)) {
      WORD.lastIndex = i;
      const m = WORD.exec(text);
      if (m) {
        const w = m[0];
        const e = i + w.length;
        if (id === "rs" && (w === "r" || w === "br" || w === "cr") && (text[e] === '"' || text[e] === "#")) {
          let p = e;
          while (text[p] === "#") p++;
          if (text[p] === '"') {
            const closer = `"${"#".repeat(p - e)}`;
            const end = until(i, p + 1, closer);
            fill(i, end, "s");
            operand();
            i = end;
            continue;
          }
        }
        if (id === "rs" && w === "b" && text[e] === "'") {
          const end = quoted(e, "'", false);
          fill(i, end, "s");
          operand();
          i = end;
          continue;
        }
        if (id === "c" && /R$/.test(w) && text[e] === '"') {
          // A C++ raw string, R"delim( … )delim": read as one, and its line is left alone; if it can't be read, so is the file.
          const open = text.indexOf("(", e + 1);
          const delim = open > e ? text.slice(e + 1, open) : "";
          if (open < 0 || delim.length > 16 || /[\s()\\"]/.test(delim)) unsafe = true;
          else {
            const end = until(i, open + 1, `)${delim}"`);
            bad.push(i);
            fill(i, end, "s");
            operand();
            i = end;
            continue;
          }
        }
        if (stack.length) fill(i, e, "s");
        lastWord = w;
        lastSig = w[w.length - 1]!;
        i = e;
        continue;
      }
    }
    if (c >= "0" && c <= "9") {
      NUM.lastIndex = i;
      const m = NUM.exec(text);
      const len = m ? m[0].length : 1;
      if (stack.length) fill(i, i + len, "s");
      lastWord = "";
      lastSig = "0";
      i += len;
      continue;
    }

    // Anything else is one character of code (or of a `${ }` inside a template).
    if (stack.length) {
      kind[i] = "s";
      const t = stack[stack.length - 1]!;
      if (c === "{") t.depth++;
      else if (c === "}") {
        if (t.depth === 0) stack.pop();
        else t.depth--;
      }
    }
    lastSig = c;
    lastWord = "";
    i++;
  }
  return { kind, bad, cross, unsafe };
}

/**
 * An optional native accelerator (server/wasm.ts), injected rather than imported so this module
 * stays pure. It returns the code view of every line and one bad flag per line; any failure or
 * missing hook leaves the JavaScript lexer to do the work.
 */
export type MutateAcceleration = {
  lexLines?: (src: string, lang: number) => { views: Uint16Array; bad: Uint8Array } | null;
};

let acceleration: MutateAcceleration | null = null;

/** Registers or clears the native accelerator. Passing `null` restores the pure JavaScript path. */
export function setMutateWasm(accel: MutateAcceleration | null): void {
  acceleration = accel;
}

/** The numeric ids `native/faro-core` uses for the five lexers. */
const LANG_IDS: Record<LangId, number> = { js: 0, py: 1, go: 2, rs: 3, c: 4 };

function charsOf(view: Uint16Array, start: number, len: number): string {
  let out = "";
  const chunk = 4_096;
  for (let i = 0; i < len; i += chunk) {
    out += String.fromCharCode.apply(null, Array.from(view.subarray(start + i, start + Math.min(len, i + chunk))));
  }
  return out;
}

/** The lines of a file, each with its text, its code view (strings as STR, comments as blanks) and whether to leave it alone. Null when the file can't be read safely. */
function lexLines(content: string, id: LangId): LexLine[] | null {
  const fast = acceleration?.lexLines;
  if (fast) {
    try {
      const out = fast(content, LANG_IDS[id]);
      const texts = content.split("\n");
      if (out && out.views instanceof Uint16Array && out.bad instanceof Uint8Array && out.bad.length === texts.length) {
        const viewLen = content.length - (texts.length - 1);
        if (viewLen >= 0 && out.views.length === viewLen) {
          const views: string[] = new Array(texts.length);
          let at = 0;
          for (let k = 0; k < texts.length; k++) {
            const len = texts[k]!.length;
            views[k] = charsOf(out.views, at, len);
            at += len;
          }
          return texts.map((text, k) => ({ text, view: views[k]!, bad: out.bad[k] !== 0 }));
        }
      }
    } catch {
      // A native accelerator that cannot answer must never break the pure path.
    }
  }
  return lexLinesJs(content, id);
}

function lexLinesJs(content: string, id: LangId): LexLine[] | null {
  const { kind, bad, cross, unsafe } = lex(content, id);
  if (unsafe) return null;
  const texts = content.split("\n");
  const starts: number[] = [];
  let at = 0;
  for (const t of texts) {
    starts.push(at);
    at += t.length + 1;
  }
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const flagged = new Set<number>();
  for (const o of bad) flagged.add(lineOf(o));
  // A line that begins inside a comment, a multi-line string or a template.
  for (const o of cross) flagged.add(lineOf(o) + 1);
  const joined = kind.join("");
  const views = texts.map((text, k) => {
    const a = starts[k]!;
    const ks = joined.slice(a, a + text.length);
    let view = "";
    for (let p = 0; p < text.length; p++) view += ks[p] === "c" ? text[p] : ks[p] === "s" ? STR : " ";
    // A backslash that continues a statement onto the next line.
    const bare = text.replace(/\r$/, "");
    if ((id === "py" || id === "c") && bare.endsWith("\\") && ks[bare.length - 1] === "c") flagged.add(k).add(k + 1);
    return view;
  });
  return texts.map((text, k) => ({ text, view: views[k]!, bad: flagged.has(k) }));
}

// ── Reading a line: tokens ─────────────────────────────────────────────────────────────────────

type Tok = { t: "word" | "num" | "str" | "op"; s: string; a: number; b: number };

const OPS = [
  ">>>=", "<<=", ">>=", "&^=", "...", "===", "!==", "**=", "//=", "..=", "&&=", "||=", "??=", ">>>",
  "=>", "->", "==", "!=", "<=", ">=", "&&", "||", "??", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "@=",
  "<<", ">>", "**", "//", "?.", "::", "..", ":=", "<-", "&^", "<>",
];

function tokenize(view: string): Tok[] {
  const out: Tok[] = [];
  const n = view.length;
  let i = 0;
  while (i < n) {
    const c = view[i]!;
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === STR) {
      let j = i;
      while (j < n && view[j] === STR) j++;
      out.push({ t: "str", s: "", a: i, b: j });
      i = j;
      continue;
    }
    if (c >= "0" && c <= "9") {
      NUM.lastIndex = i;
      const m = NUM.exec(view);
      const len = m ? m[0].length : 1;
      out.push({ t: "num", s: view.slice(i, i + len), a: i, b: i + len });
      i += len;
      continue;
    }
    if (c.charCodeAt(0) > 127 || /[A-Za-z_$]/.test(c)) {
      WORD.lastIndex = i;
      const m = WORD.exec(view);
      if (m) {
        out.push({ t: "word", s: m[0], a: i, b: i + m[0].length });
        i += m[0].length;
        continue;
      }
    }
    const op = OPS.find((o) => view.startsWith(o, i)) ?? c;
    out.push({ t: "op", s: op, a: i, b: i + op.length });
    i += op.length;
  }
  return out;
}

/** Words after which a value can't have just ended: `return < x` is not a comparison. */
const NOT_END = new Set([
  "return", "typeof", "case", "in", "of", "instanceof", "new", "delete", "void", "throw", "yield", "await", "else", "do", "if", "while", "for", "and", "or", "not", "is",
  "lambda", "assert", "del", "elif", "import", "from", "as", "with", "move", "mut", "ref", "let", "const", "var", "match", "where", "impl", "fn", "func", "def", "class",
  "struct", "enum", "trait", "type", "interface", "extends", "implements", "static", "public", "private", "protected", "async", "export", "default", "pub", "mod", "use",
]);
/** Words that are operators, so they can't be where a value starts. */
const NOT_START = new Set(["in", "of", "instanceof", "and", "or", "is", "as", "if", "else", "for", "while"]);

const endsValue = (toks: readonly Tok[], k: number): boolean => {
  const p = toks[k - 1];
  if (!p) return false;
  if (p.t === "str" || p.t === "num") return true;
  if (p.t === "word") return !NOT_END.has(p.s);
  return p.s === ")" || p.s === "]";
};
const startsValue = (toks: readonly Tok[], k: number): boolean => {
  const q = toks[k + 1];
  if (!q) return false;
  if (q.t === "str" || q.t === "num") return true;
  if (q.t === "word") return !NOT_START.has(q.s);
  return q.s === "(" || q.s === "[" || q.s === "!" || q.s === "-" || q.s === "+" || q.s === "~";
};
const binary = (toks: readonly Tok[], k: number): boolean => endsValue(toks, k) && startsValue(toks, k);

// ── The faults ─────────────────────────────────────────────────────────────────────────────────

export type MutantOp = "compare" | "equal" | "logic" | "bool" | "not" | "if" | "arith" | "number";

/** What a reader calls each kind of fault. */
export const MUTANT_WORDS: Readonly<Record<MutantOp, string>> = {
  compare: "Comparison",
  equal: "Equality",
  logic: "And / or",
  bool: "True / false",
  not: "Not",
  if: "Condition",
  arith: "Plus / minus",
  number: "Number",
};

export type Mutant = {
  path: string;
  /** 1-based, in the file as it is now. */
  line: number;
  /** The whole line as it is, and with the fault. */
  before: string;
  after: string;
  op: MutantOp;
  /** Where in the line the fault starts, for showing a window of a long line. */
  col: number;
};

type Edit = { a: number; b: number; text: string; op: MutantOp };
type Ctx = { id: LangId; jsx: boolean; text: string; view: string; toks: Tok[]; line: number };

const swap = (toks: readonly Tok[], pairs: Readonly<Record<string, string>>, op: MutantOp, ok: (k: number) => boolean): Edit | null => {
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    if (t.t !== "op" || !Object.prototype.hasOwnProperty.call(pairs, t.s) || !ok(k)) continue;
    return { a: t.a, b: t.b, text: pairs[t.s]!, op };
  }
  return null;
};

const spaced = (view: string, t: Tok): boolean => /\s/.test(view[t.a - 1] ?? "") && /\s/.test(view[t.b] ?? "");

/** A type declaration is no logic: `type A = B | C`, `struct`, `interface`. */
const DECLARES = /^(?:export\s+)?(?:declare\s+)?(?:type|interface)\b|^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|type|impl|where)\b/;

const gen: Record<Exclude<MutantOp, "number">, (c: Ctx) => Edit | null> = {
  compare(c) {
    const { toks, view } = c;
    const flipped = swap(toks, { "<=": "<", ">=": ">" }, "compare", (k) => binary(toks, k));
    const spacedOnly = swap(toks, { "<": "<=", ">": ">=" }, "compare", (k) => binary(toks, k) && spaced(view, toks[k]!));
    // The first of the two in the line, whichever it is.
    return flipped && spacedOnly ? (flipped.a < spacedOnly.a ? flipped : spacedOnly) : (flipped ?? spacedOnly);
  },
  equal(c) {
    const { toks } = c;
    return swap(toks, { "===": "!==", "!==": "===", "==": "!=", "!=": "==" }, "equal", (k) => binary(toks, k));
  },
  logic(c) {
    const { toks } = c;
    if (c.id === "py") {
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k]!;
        if (t.t === "word" && (t.s === "and" || t.s === "or") && binary(toks, k)) return { a: t.a, b: t.b, text: t.s === "and" ? "or" : "and", op: "logic" };
      }
      return null;
    }
    return swap(toks, { "&&": "||", "||": "&&" }, "logic", (k) => binary(toks, k));
  },
  bool(c) {
    const { toks } = c;
    const words: Record<string, string> = c.id === "py" ? { True: "False", False: "True" } : { true: "false", false: "true" };
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k]!;
      if (t.t !== "word" || !Object.prototype.hasOwnProperty.call(words, t.s)) continue;
      if (toks[k - 1]?.s === "." || (toks[k + 1]?.s === ":" && !c.view.includes("?"))) continue;
      return { a: t.a, b: t.b, text: words[t.s]!, op: "bool" };
    }
    return null;
  },
  not(c) {
    const { toks } = c;
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k]!;
      if (c.id === "py") {
        if (t.t === "word" && t.s === "not" && toks[k + 1] && toks[k - 1]?.s !== "is" && toks[k + 1]!.s !== "in" && startsValue(toks, k)) return { a: t.a, b: toks[k + 1]!.a, text: "", op: "not" };
      } else if (t.t === "op" && t.s === "!" && !endsValue(toks, k) && startsValue(toks, k) && toks[k + 1]!.s !== "!") {
        // `!function () {}()` is how an immediately invoked function is written: without the `!` it doesn't parse.
        if (["function", "class", "async"].includes(toks[k + 1]!.s)) continue;
        return { a: t.a, b: t.b, text: "", op: "not" };
      }
    }
    return null;
  },
  if(c) {
    const { toks } = c;
    if (c.id === "py") {
      const first = toks[0];
      if (!first || first.t !== "word" || !["if", "elif", "while"].includes(first.s)) return null;
      let depth = 0;
      for (let k = 1; k < toks.length; k++) {
        const t = toks[k]!;
        if (t.t === "word" && t.s === "lambda") return null;
        if (t.t !== "op") continue;
        if ("([{".includes(t.s)) depth++;
        else if (")]}".includes(t.s)) depth--;
        else if (t.s === ":" && depth === 0) {
          const cond = c.text.slice(first.b, t.a).trim();
          return cond ? { a: first.b, b: t.a, text: ` not (${cond})`, op: "if" } : null;
        }
      }
      return null;
    }
    if (c.id === "go" || c.id === "rs") {
      const k = toks.findIndex((t, i) => t.t === "word" && (t.s === "if" || t.s === "while") && (i === 0 || toks[i - 1]!.s === "else") && !(c.id === "go" && t.s === "while"));
      const last = toks[toks.length - 1];
      if (k < 0 || !last || last.s !== "{" || last.t !== "op") return null;
      const inner = toks.slice(k + 1, -1);
      if (!inner.length || inner.some((t) => t.s === "let" || t.s === ";" || t.s === ":=" || t.s === "{" || t.s === "}")) return null;
      const cond = c.text.slice(toks[k]!.b, last.a).trim();
      return cond ? { a: toks[k]!.b, b: last.a, text: ` !(${cond}) `, op: "if" } : null;
    }
    // `if (cond)` and `while (cond)`: wrap what is between the parentheses.
    for (let k = 0; k < toks.length - 1; k++) {
      const t = toks[k]!;
      if (t.t !== "word" || (t.s !== "if" && t.s !== "while") || toks[k - 1]?.s === "." || toks[k + 1]!.s !== "(") continue;
      let depth = 0;
      for (let m = k + 1; m < toks.length; m++) {
        const u = toks[m]!;
        if (u.t !== "op") continue;
        if (u.s === "(") depth++;
        else if (u.s === ")" && --depth === 0) {
          const open = toks[k + 1]!.b;
          const inner = c.text.slice(open, u.a);
          if (!inner.trim()) return null;
          return { a: open, b: u.a, text: `!(${inner})`, op: "if" };
        }
      }
      return null;
    }
    return null;
  },
  arith(c) {
    const { toks } = c;
    // Types and bounds (`T: A + B`) aren't arithmetic.
    if (c.id === "rs" && /\b(?:fn|impl|where|dyn|trait)\b/.test(c.view)) return null;
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k]!;
      if (t.t !== "op" || (t.s !== "+" && t.s !== "-") || !binary(toks, k)) continue;
      // Never a string being joined, where it shows; and in JSX a `-` is mostly in an attribute name.
      if (toks[k - 1]!.t === "str" || toks[k + 1]!.t === "str") continue;
      if (c.jsx && !spaced(c.view, t)) continue;
      return { a: t.a, b: t.b, text: t.s === "+" ? "-" : "+", op: "arith" };
    }
    return null;
  },
};

const STRONG: ReadonlyArray<Exclude<MutantOp, "number">> = ["compare", "equal", "logic", "bool", "not", "if", "arith"];

/** A plain whole number or decimal: not hex, not a suffix, not an exponent, not a leading zero. */
const PLAIN = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/;

function numberEdit(c: Ctx): Edit | null {
  const { toks } = c;
  let depth = 0;
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    if (t.t === "op") {
      if (t.s === "[") depth++;
      else if (t.s === "]") depth--;
      continue;
    }
    if (t.t !== "num" || !PLAIN.test(t.s)) continue;
    // A tuple field (`t.0`), and the length of an array type (`[4]byte`, `[u8; 4]`).
    if (toks[k - 1]?.s === "." || (depth > 0 && c.id !== "js" && c.id !== "py")) continue;
    const decimals = t.s.includes(".") ? t.s.length - t.s.indexOf(".") - 1 : 0;
    const value = Number(t.s);
    const up = (value + 1).toFixed(decimals);
    // One or the other, by the line, so a run of lines doesn't all get the same fault.
    const text = value === 0 ? "1" : c.line % 2 === 0 ? up : "0";
    return { a: t.a, b: t.b, text, op: "number" };
  }
  return null;
}

const IMPORT = {
  js: /^(?:import\b|export\s+(?:\*|\{[^}]*\})\s*from\b|(?:const|let|var)\s+[^=]*=\s*require\s*\()/,
  py: /^(?:import\s|from\s+\S+\s+import\b)/,
  go: /^import\b/,
  rs: /^(?:pub(?:\([^)]*\))?\s+)?(?:use\s|mod\s|extern\s+crate\b)/,
  c: /^(?:import\b|package\b|using\b)/,
} as const;

const LOGGING = /(?:^|[^\w$.])(?:console\s*\.\s*\w+|(?:logger|log|logging|LOG|Log)\s*\.\s*\w+|System\s*\.\s*(?:out|err)\s*\.\s*\w+|fmt\s*\.\s*(?:Print|Fprint|Sprint)\w*|print|println|printf|NSLog|(?:e?print(?:ln)?|dbg|debug|info|warn|error|trace|log)\s*!)\s*\(/;

/** The fault for one line, or null. `line` is 1-based; `jsx` marks .jsx and .tsx files. */
function faultFor(id: LangId, jsx: boolean, lx: LexLine, line: number): Edit | null {
  const { text, view } = lx;
  if (lx.bad || text.length > 300) return null;
  const code = view.trim();
  // Nothing but strings and blanks: a comment, a docstring, a line of text.
  if (!code || !code.replace(new RegExp(STR, "g"), "").trim()) return null;
  if (IMPORT[id].test(code) || LOGGING.test(view) || /^[@#]/.test(code) || DECLARES.test(code)) return null;
  // JSX text and attributes are not logic; a line with no code in it is text.
  if (jsx && (/^<|<\/|\/>/.test(code) || !/[=;(){}[\]]/.test(code))) return null;
  const toks = tokenize(view);
  const ctx: Ctx = { id, jsx, text, view, toks, line };
  // Start at a different kind of fault on each line, so a file's faults are of every kind.
  const from = line % STRONG.length;
  for (let n = 0; n < STRONG.length; n++) {
    const edit = gen[STRONG[(from + n) % STRONG.length]!](ctx);
    if (edit) return edit;
  }
  return numberEdit(ctx);
}

// ── Choosing which lines to break ──────────────────────────────────────────────────────────────

const GENERATED = /@generated|Code generated|DO NOT EDIT|auto-?generated|This file (?:was|is) (?:auto-?)?generated/i;
const MAX_BYTES = 400_000;

/** A candidate: the fault for one added line, and whether it is one of the stronger kinds (a number is the weakest). */
export type Candidate = Mutant & { strong: boolean };

/** One fault per added line of a file, in line order. `added` are 1-based line numbers of `content`. */
export function mutantsIn(path: string, content: string, added: readonly number[]): Candidate[] {
  const lang = langOf(path);
  if (!lang || !isSourcePath(path) || content.length > MAX_BYTES || content.includes("�") || GENERATED.test(content.slice(0, 500))) return [];
  const lines = lexLines(content, lang.id);
  // Minified code: long lines, few of them.
  if (!lines || content.length / lines.length > 200) return [];
  const out: Candidate[] = [];
  for (const n of [...new Set(added)].sort((a, b) => a - b)) {
    const lx = lines[n - 1];
    if (!lx) continue;
    const before = lx.text.replace(/\r$/, "");
    const edit = faultFor(lang.id, lang.jsx, { ...lx, text: before }, n);
    if (!edit) continue;
    const after = before.slice(0, edit.a) + edit.text + before.slice(edit.b);
    if (after === before) continue;
    out.push({ path, line: n, before, after, op: edit.op, col: edit.a, strong: edit.op !== "number" });
  }
  return out;
}

/** 0..n-1 in an order whose first few are spread over the range: the middle, then the middles of each half. */
function spread(n: number): number[] {
  const out: number[] = [];
  const queue: Array<[number, number]> = n > 0 ? [[0, n - 1]] : [];
  for (let q = 0; q < queue.length; q++) {
    const [lo, hi] = queue[q]!;
    if (lo > hi) continue;
    const mid = (lo + hi) >> 1;
    out.push(mid);
    queue.push([lo, mid - 1], [mid + 1, hi]);
  }
  return out;
}

export type SourceFile = { path: string; content: string; added: readonly number[] };

/**
 * At most `max` faults for what a change added: the stronger kinds first, taken in turn from each
 * file (by path) and spread over each file's lines, then numbers if there is room. The same files
 * and lines always give the same faults, so a second run is comparable with the first.
 */
export function planMutants(files: readonly SourceFile[], max: number): Mutant[] {
  const per = [...files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => mutantsIn(f.path, f.content, f.added))
    .filter((list) => list.length);
  const chosen: Candidate[] = [];
  for (const strong of [true, false]) {
    const lists = per.map((list) => {
      const pool = list.filter((m) => m.strong === strong);
      return spread(pool.length).map((i) => pool[i]!);
    });
    for (let round = 0; chosen.length < max && lists.some((l) => round < l.length); round++) {
      for (const l of lists) {
        if (chosen.length >= max) break;
        if (round < l.length) chosen.push(l[round]!);
      }
    }
  }
  return chosen
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
    .map(({ strong: _strong, ...m }) => m);
}

/** The file with the fault in it, or null when that line isn't what it was (the file moved on). */
export function applyMutant(content: string, m: Pick<Mutant, "line" | "before" | "after">): string | null {
  const lines = content.split("\n");
  const raw = lines[m.line - 1];
  if (raw === undefined) return null;
  const cr = raw.endsWith("\r");
  if ((cr ? raw.slice(0, -1) : raw) !== m.before) return null;
  lines[m.line - 1] = m.after + (cr ? "\r" : "");
  return lines.join("\n");
}

/** What to show of a fault: the two lines trimmed, a window of them when they are long, secrets out. */
export function shown(m: Pick<Mutant, "before" | "after" | "col">, width = 150): { before: string; after: string } {
  const lead = m.before.length - m.before.trimStart().length;
  const before = m.before.trim();
  const after = m.after.trim();
  const col = Math.max(0, m.col - lead);
  if (before.length <= width && after.length <= width) return { before: redactSecrets(before), after: redactSecrets(after) };
  const from = Math.max(0, col - 50);
  const cut = (s: string): string => `${from > 0 ? "…" : ""}${s.slice(from, from + width)}${from + width < s.length ? "…" : ""}`;
  return { before: redactSecrets(cut(before)), after: redactSecrets(cut(after)) };
}

/**
 * Whether a failed run looks like the code not building rather than a test failing: a syntax or type
 * error that names the file that was changed. Such a fault says nothing about the tests.
 */
export function brokeBuild(output: string, path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const text = output.toLowerCase();
  if (!name || !text.includes(name)) return false;
  return /syntaxerror|syntax error|invalid syntax|unexpected token|unexpected identifier|unexpected end of|parse error|error ts\d+|error\[e\d+\]|cannot find symbol|expected `|indentationerror|undefined: |declared and not used|does not compile/.test(text);
}
