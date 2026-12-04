/**
 * Syntax colours for diffs, on the daemon (1.19; in the app from 1.12). Since 1.27 there is no Shiki:
 * one single-pass scanner per language, in Rust inside `faro-core.wasm` (native/faro-core/src/syntax.rs,
 * `tokenize_syntax_utf8`) with a line-for-line TypeScript twin here (`tokenizeSyntaxJs`) for when the
 * module is missing or `FARO_WASM=0`. Both write spans of (start, end, class) that cover the code end to
 * end; classes become GitHub Light Default / Dark Default colours. That drops the ~31–50 MB V8 heap
 * spike Shiki's grammars and regex engine cost on first use, and ~350 KB of bundle.
 *
 * The app sends each hunk's old and new side as a piece and gets runs back (shared/syntax-contracts.ts);
 * it shows the plain diff with its changed words until they come.
 */
import { createHash } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SYNTAX_LANGS, SYNTAX_MAX_CHARS, syntaxTokens, type SyntaxLang, type SyntaxOut } from "../shared/syntax-contracts";
import { wasmReleaseSyntaxScratch, wasmTokenizeSyntax } from "./wasm";

// ── Classes and colours ───────────────────────────────────────────────────────────────────────

/** Style bits on a class: the same values the Rust scanner writes. */
const ITALIC = 16;
const BOLD = 32;

/**
 * One colour per class: 0 plain, 1 comment, 2 string, 3 keyword, 4 type, 5 number/constant,
 * 6 function, 7 tag/heading, 8 property/key, 9 operator, 10 emphasis. GitHub's default themes.
 */
const DARK = ["#E6EDF3", "#8B949E", "#A5D6FF", "#FF7B72", "#FFA657", "#79C0FF", "#D2A8FF", "#7EE787", "#79C0FF", "#FF7B72", "#E6EDF3"];
const LIGHT = ["#1F2328", "#59636E", "#0A3069", "#CF222E", "#953800", "#0550AE", "#8250DF", "#116329", "#0550AE", "#CF222E", "#1F2328"];

// ── The scanner's twin (keep in step with native/faro-core/src/syntax.rs) ─────────────────────

const TSX = 0, JSON_ = 1, JSONC = 2, CSS = 3, SCSS = 4, PY = 5, GO = 6, RUST = 7, SH = 8, YAML = 9, TOML = 10, SQL = 11, MD = 12, DOCKER = 13;

/** The word tables: [language, code, words]. Pinned to syntax.rs's `WORDS` by tests/syntax.test.mjs. */
export const SYNTAX_WORDS: ReadonlyArray<readonly [number, string, string]> = [
  [TSX, "k", "as async await break case catch const continue debugger default delete do else export extends finally for from get if import in instanceof keyof let new of readonly return satisfies set static switch throw try typeof var void while with yield implements declare abstract private protected public namespace module infer is asserts override"],
  [TSX, "F", "function"],
  [TSX, "T", "class interface type enum"],
  [TSX, "t", "any boolean bigint never number object string symbol unknown"],
  [TSX, "c", "true false null undefined this super NaN Infinity"],
  [JSON_, "c", "true false null"],
  [JSONC, "c", "true false null"],
  [PY, "k", "and as assert async await break continue del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"],
  [PY, "F", "def"],
  [PY, "T", "class"],
  [PY, "t", "int str float list dict set tuple bool bytes object type frozenset complex"],
  [PY, "c", "True False None self cls"],
  [PY, "f", "print len range open isinstance issubclass super enumerate zip map filter sorted reversed min max sum abs any all repr hash iter next getattr setattr hasattr callable format input"],
  [GO, "k", "break case chan const continue default defer else fallthrough for go goto if import interface map package range return select struct switch var"],
  [GO, "F", "func"],
  [GO, "T", "type"],
  [GO, "t", "bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any"],
  [GO, "c", "true false nil iota"],
  [GO, "f", "append cap close copy delete len make new panic print println recover"],
  [RUST, "k", "as async await break const continue crate dyn else extern for if impl in let loop match mod move mut pub ref return static super unsafe use where while"],
  [RUST, "F", "fn"],
  [RUST, "T", "struct enum trait type"],
  [RUST, "t", "bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Self"],
  [RUST, "c", "true false self None Some Ok Err"],
  [SH, "k", "if then else elif fi case esac for while until do done in select return local export readonly declare time"],
  [SH, "F", "function"],
  [SH, "f", "echo printf cd exit read set unset source eval exec test shift trap alias pwd"],
  [SH, "c", "true false"],
  [YAML, "c", "true false null yes no on off"],
  [TOML, "c", "true false inf nan"],
  [SQL, "k", "select from where and or not insert into values update set delete create alter drop table index view as on join left right inner outer full cross group by order having limit offset union all distinct case when then else end is in exists between like primary key foreign references default constraint unique check if begin commit rollback transaction with returning asc desc database schema grant revoke trigger procedure function return returns declare cascade"],
  [SQL, "t", "int integer bigint smallint serial bigserial text varchar char boolean bool date time timestamp timestamptz float real double numeric decimal json jsonb uuid blob"],
  [SQL, "c", "null true false"],
  [DOCKER, "k", "from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell as"],
];

/** Word → code per language, built on first use; the RAM guard can drop it (see trimSyntaxCache). */
let tables: Array<Map<string, string>> | null = null;
/** When a diff last asked for colours. */
let lastUse = 0;

function wordTables(): Array<Map<string, string>> {
  if (!tables) {
    const built = Array.from({ length: SYNTAX_LANGS.length }, () => new Map<string, string>());
    // First listed wins, as in Rust's linear scan.
    for (const [lang, code, list] of SYNTAX_WORDS) for (const word of list.split(" ")) if (!built[lang]!.has(word)) built[lang]!.set(word, code);
    tables = built;
  }
  return tables;
}

function lookup(l: number, w: string): string {
  if (w.length === 0 || w.length > 24 || /[^\x00-\x7f]/.test(w)) return "";
  const key = l === SQL || l === YAML || l === DOCKER ? w.replace(/[A-Z]/g, (c) => c.toLowerCase()) : w;
  return wordTables()[l]?.get(key) ?? "";
}

const digit = (c: number) => c >= 48 && c <= 57;
const upper = (c: number) => c >= 65 && c <= 90;
const alpha = (c: number) => upper(c) || (c >= 97 && c <= 122);
const alnum = (c: number) => alpha(c) || digit(c);
const ws = (c: number) => c === 32 || c === 9 || c === 13 || c === 10;
const dashIdent = (l: number) => l === CSS || l === SCSS || l === SH || l === DOCKER;
const identStart = (l: number, c: number) => alpha(c) || c === 95 || c >= 0x80 || (c === 36 && l === TSX);
const identChar = (l: number, c: number) => identStart(l, c) || digit(c) || (c === 45 && dashIdent(l));
const OPS = "=+-*/%<>!&|^~?";
const isOp = (l: number, c: number) => (l === SH || l === DOCKER ? c === 124 || c === 38 || c === 60 || c === 62 : c > 0 && OPS.includes(String.fromCharCode(c)));
const has = (set: string, c: number) => c > 0 && c < 0x80 && set.includes(String.fromCharCode(c));

/** Spans as flat triplets, merged when they touch and share a class. */
class Out {
  a: number[] = [];
  push(s: number, e: number, c: number): void {
    if (e <= s) return;
    const a = this.a;
    const n = a.length;
    if (n >= 3 && a[n - 1] === c && a[n - 2] === s) {
      a[n - 2] = e;
      return;
    }
    a.push(s, e, c);
  }
}

function scanString(b: string, i: number, q: number, ql: number, esc: boolean, multi: boolean): number {
  const n = b.length;
  let j = i + ql;
  for (;;) {
    if (j >= n) return n;
    const c = b.charCodeAt(j);
    if (esc && c === 92) {
      j += 2;
      continue;
    }
    if (c === 10 && !multi) return j;
    if (ql === 3) {
      if (c === q && j + 2 < n && b.charCodeAt(j + 1) === q && b.charCodeAt(j + 2) === q) return j + 3;
    } else if (c === q) return j + 1;
    j++;
  }
}

function lineEnd(b: string, i: number): number {
  const j = b.indexOf("\n", i);
  return j < 0 ? b.length : j;
}

function scanNumber(l: number, b: string, s: number): number {
  const n = b.length;
  const hex = b.charCodeAt(s) === 48 && s + 1 < n && (b.charCodeAt(s + 1) | 0x20) === 120;
  let j = s + 1;
  while (j < n) {
    const c = b.charCodeAt(j);
    if (alnum(c) || c === 95 || (c === 37 && (l === CSS || l === SCSS))) j++;
    else if (c === 46 && j + 1 < n && digit(b.charCodeAt(j + 1))) j++;
    else if ((c === 43 || c === 45) && !hex && (b.charCodeAt(j - 1) | 0x20) === 101 && j + 1 < n && digit(b.charCodeAt(j + 1))) j++;
    else break;
  }
  return j;
}

const numberish = (t: string) => t.length > 0 && (digit(t.charCodeAt(0)) || (t.length > 1 && has("-+.", t.charCodeAt(0)) && digit(t.charCodeAt(1))));
const YAML_SPECIAL = "\n\r#\"'[{&*!|>%@`";

function yamlScalar(b: string, v: number, out: Out): number {
  const n = b.length;
  if (v >= n || has(YAML_SPECIAL, b.charCodeAt(v))) return v;
  let e = v;
  while (e < n && b.charCodeAt(e) !== 10) {
    if (b.charCodeAt(e) === 35 && e > v && ws(b.charCodeAt(e - 1))) break;
    e++;
  }
  while (e > v && has(" \t\r", b.charCodeAt(e - 1))) e--;
  const t = b.slice(v, e);
  out.push(v, e, numberish(t) || t === "~" || lookup(YAML, t) === "c" ? 5 : 2);
  return e;
}

function yamlLine(b: string, i: number, out: Out): number {
  const n = b.length;
  if (has("#\"'[{&*!|>%@`-?", b.charCodeAt(i))) return i;
  let key = n;
  for (let j = i; j < n && b.charCodeAt(j) !== 10; j++) {
    if (b.charCodeAt(j) === 58 && (j + 1 >= n || ws(b.charCodeAt(j + 1)))) {
      key = j;
      break;
    }
    if (b.charCodeAt(j) === 35 && j > i && ws(b.charCodeAt(j - 1))) break;
  }
  let v = i;
  if (key < n) {
    out.push(i, key, 8);
    out.push(key, key + 1, 9);
    v = key + 1;
    const s = v;
    while (v < n && (b.charCodeAt(v) === 32 || b.charCodeAt(v) === 9)) v++;
    out.push(s, v, 0);
  }
  return yamlScalar(b, v, out);
}

function find(b: string, from: number, to: number, c: number): number {
  let j = from;
  while (j < to && b.charCodeAt(j) !== c) j++;
  return j;
}

function mdInline(b: string, i: number, le: number, out: Out): void {
  while (i < le) {
    const c = b.charCodeAt(i);
    if (c === 92 && i + 1 < le && b.charCodeAt(i + 1) < 0x80) {
      out.push(i, i + 2, 0);
      i += 2;
      continue;
    }
    if (c === 96) {
      const j = find(b, i + 1, le, 96);
      if (j < le) {
        out.push(i, j + 1, 2);
        i = j + 1;
      } else out.push(i, ++i, 0);
      continue;
    }
    if (c === 42) {
      if (i + 1 < le && b.charCodeAt(i + 1) === 42) {
        let j = i + 2;
        while (j + 1 < le && !(b.charCodeAt(j) === 42 && b.charCodeAt(j + 1) === 42)) j++;
        if (j + 1 < le && j > i + 2) {
          out.push(i, j + 2, 10 | BOLD);
          i = j + 2;
        } else {
          out.push(i, i + 2, 0);
          i += 2;
        }
        continue;
      }
      if (i + 1 < le && b.charCodeAt(i + 1) !== 32) {
        const j = find(b, i + 1, le, 42);
        if (j < le && j > i + 1) {
          out.push(i, j + 1, 10 | ITALIC);
          i = j + 1;
          continue;
        }
      }
      out.push(i, ++i, 0);
      continue;
    }
    if (c === 91) {
      const j = find(b, i + 1, le, 93);
      if (j + 1 < le && b.charCodeAt(j + 1) === 40) {
        const k = find(b, j + 2, le, 41);
        if (k < le) {
          out.push(i, j + 1, 6);
          out.push(j + 1, k + 1, 2);
          i = k + 1;
          continue;
        }
      }
      out.push(i, ++i, 0);
      continue;
    }
    if (c === 60 && i + 3 < le && b.startsWith("!--", i + 1)) {
      let j = i + 4;
      while (j + 2 < le && !b.startsWith("-->", j)) j++;
      const e = j + 2 < le ? j + 3 : le;
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    const s = i++;
    while (i < le && !has("\\`*[<", b.charCodeAt(i))) i++;
    out.push(s, i, 0);
  }
}

function markdown(b: string, out: Out): void {
  const n = b.length;
  let i = 0;
  let fence = false;
  while (i < n) {
    const le = lineEnd(b, i);
    let s = i;
    while (s < le && (b.charCodeAt(s) === 32 || b.charCodeAt(s) === 9)) s++;
    out.push(i, s, 0);
    const fenceLine = le - s >= 3 && (b.startsWith("```", s) || b.startsWith("~~~", s));
    const c = s < le ? b.charCodeAt(s) : 0;
    if (fence || fenceLine) {
      out.push(s, le, 2);
      if (fenceLine) fence = !fence;
    } else if (c === 35) {
      let h = s;
      while (h < le && b.charCodeAt(h) === 35) h++;
      if (h - s <= 6 && (h === le || b.charCodeAt(h) === 32 || b.charCodeAt(h) === 9)) out.push(s, le, 7 | BOLD);
      else mdInline(b, s, le, out);
    } else if (c === 62) out.push(s, le, 5);
    else {
      let t = s;
      if (has("-*+", c) && (s + 1 === le || b.charCodeAt(s + 1) === 32 || b.charCodeAt(s + 1) === 9)) {
        out.push(s, s + 1, 9);
        t = s + 1;
      } else {
        let d = s;
        while (d < le && digit(b.charCodeAt(d))) d++;
        if (d > s && d < le && has(".)", b.charCodeAt(d)) && (d + 1 === le || b.charCodeAt(d + 1) === 32)) {
          out.push(s, d + 1, 9);
          t = d + 1;
        }
      }
      mdInline(b, t, le, out);
    }
    if (le < n) {
      out.push(le, le + 1, 0);
      i = le + 1;
    } else i = le;
  }
}

/**
 * The TypeScript twin of `tokenize_into`: spans over UTF-16 offsets as flat (start, end, class)
 * triplets. Same decisions on the same characters, so the runs match the module's exactly.
 */
export function tokenizeSyntaxJs(l: number, b: string): number[] {
  const out = new Out();
  const n = b.length;
  if (n === 0) return out.a;
  if (l === MD) {
    markdown(b, out);
    return out.a;
  }
  if (!(l >= 0 && l <= DOCKER)) {
    out.push(0, n, 0);
    return out.a;
  }
  const css = l === CSS || l === SCSS;
  let i = 0;
  let bol = true;
  let pend = 0;
  let depth = 0;
  let stmt = true;
  let prop = false;
  let value = false;
  const at = (k: number) => (k < n ? b.charCodeAt(k) : 0);
  while (i < n) {
    const c = b.charCodeAt(i);
    if (c === 10) {
      out.push(i, i + 1, 0);
      i++;
      bol = true;
      continue;
    }
    if (c === 32 || c === 9 || c === 13) {
      const s = i;
      while (i < n && has(" \t\r", b.charCodeAt(i))) i++;
      out.push(s, i, 0);
      continue;
    }
    const atBol = bol;
    bol = false;
    const p = pend;
    pend = 0;
    const next = at(i + 1);

    if (c === 47 && next === 47 && (l === TSX || l === JSON_ || l === JSONC || l === SCSS || l === GO || l === RUST)) {
      const e = lineEnd(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if (c === 47 && next === 42 && l !== PY && l !== SH && l !== YAML && l !== TOML && l !== DOCKER) {
      let j = i + 2;
      while (j + 1 < n && !(b.charCodeAt(j) === 42 && b.charCodeAt(j + 1) === 47)) j++;
      const e = j + 1 < n ? j + 2 : n;
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if (c === 35 && (l === PY || l === SH || l === YAML || l === TOML || l === DOCKER) && (atBol || ws(b.charCodeAt(i - 1)) || l === PY || l === TOML)) {
      const e = lineEnd(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if (c === 45 && next === 45 && l === SQL) {
      const e = lineEnd(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }

    if (atBol && l === YAML) {
      if (c === 45 && (i + 1 >= n || ws(next))) {
        out.push(i, i + 1, 9);
        i++;
        bol = true;
        continue;
      }
      const e = yamlLine(b, i, out);
      if (e > i) {
        i = e;
        continue;
      }
    }
    if (atBol && l === TOML) {
      if (c === 91) {
        let j = i;
        while (j < n && b.charCodeAt(j) !== 10 && b.charCodeAt(j) !== 93) j++;
        if (j < n && b.charCodeAt(j) === 93) {
          j++;
          if (j < n && b.charCodeAt(j) === 93) j++;
          out.push(i, j, 7);
          i = j;
          continue;
        }
      } else if (alnum(c) || c === 95 || c === 45) {
        let j = i;
        while (j < n && (alnum(b.charCodeAt(j)) || has("_-. \t", b.charCodeAt(j)))) j++;
        if (j < n && b.charCodeAt(j) === 61) {
          let k = j;
          while (k > i && (b.charCodeAt(k - 1) === 32 || b.charCodeAt(k - 1) === 9)) k--;
          out.push(i, k, 8);
          i = k;
          continue;
        }
      }
    }

    if (l === RUST && c === 35 && (next === 91 || (next === 33 && at(i + 2) === 91))) {
      let j = i + 1;
      let d = 0;
      while (j < n && b.charCodeAt(j) !== 10) {
        const x = b.charCodeAt(j);
        if (x === 91) d++;
        else if (x === 93) {
          d--;
          if (d === 0) {
            j++;
            break;
          }
        }
        j++;
      }
      out.push(i, j, 6);
      i = j;
      continue;
    }

    if (l === RUST && c === 39) {
      if (next === 92) {
        let j = i + 3;
        while (j < n && b.charCodeAt(j) !== 39 && b.charCodeAt(j) !== 10) j++;
        const e = j < n && b.charCodeAt(j) === 39 ? j + 1 : Math.min(j, n);
        out.push(i, e, 2);
        i = e;
        continue;
      }
      let j = i + 1;
      while (j < n && identChar(l, b.charCodeAt(j))) j++;
      if (j > i + 1) {
        if (j < n && b.charCodeAt(j) === 39) {
          out.push(i, j + 1, 2);
          i = j + 1;
        } else {
          out.push(i, j, 3);
          i = j;
        }
        continue;
      }
      if (i + 2 < n && b.charCodeAt(i + 2) === 39 && next !== 10) {
        out.push(i, i + 3, 2);
        i += 3;
        continue;
      }
      out.push(i, ++i, 0);
      continue;
    }

    const quote = c === 34 ? l !== MD : c === 39 ? l !== JSON_ && l !== JSONC : c === 96 ? l === TSX || l === GO || l === SH || l === SQL : false;
    if (quote) {
      const triple = (l === PY || l === TOML) && i + 2 < n && b.charCodeAt(i + 1) === c && b.charCodeAt(i + 2) === c;
      const esc = !((c === 96 && l === GO) || (c === 39 && (l === SH || l === TOML || l === YAML || l === DOCKER)) || l === SQL);
      const multi = triple || c === 96 || l === SH || l === SQL;
      const e = scanString(b, i, c, triple ? 3 : 1, esc, multi);
      let cls = 2;
      if ((l === JSON_ || l === JSONC || l === YAML) && !triple) {
        let k = e;
        while (k < n && (b.charCodeAt(k) === 32 || b.charCodeAt(k) === 9)) k++;
        if (k < n && b.charCodeAt(k) === 58) cls = 8;
      }
      out.push(i, e, cls);
      i = e;
      continue;
    }

    if (css) {
      if (stmt) {
        stmt = false;
        value = false;
        let j = i;
        while (j < n && !has(";{}", b.charCodeAt(j))) j++;
        prop = (depth > 0 || l === SCSS) && (j >= n || b.charCodeAt(j) !== 123);
      }
      if (c === 123 || c === 125 || c === 59) {
        if (c === 123) depth++;
        else if (c === 125 && depth > 0) depth--;
        stmt = true;
        out.push(i, ++i, 0);
        continue;
      }
      if (has("@$#.:!", c) && identStart(l, next)) {
        if (c === 58 && prop) {
          value = true;
          out.push(i, ++i, 0);
          continue;
        }
        let j = i + 1;
        if (c === 58 && next === 58) j++;
        while (j < n && identChar(l, b.charCodeAt(j))) j++;
        const cls = c === 64 || c === 33 ? 3 : c === 36 ? 8 : c === 35 ? (value ? 5 : 6) : c === 46 ? 6 : prop ? 0 : 6;
        out.push(i, j, cls);
        i = j;
        continue;
      }
      if (c === 58 && prop && !value) {
        value = true;
        out.push(i, ++i, 0);
        continue;
      }
      if (c === 35 && value) {
        let j = i + 1;
        while (j < n && alnum(b.charCodeAt(j))) j++;
        out.push(i, j, 5);
        i = j;
        continue;
      }
      if (digit(c) || (has(".-+", c) && digit(next))) {
        const e = scanNumber(l, b, i);
        out.push(i, e, 5);
        i = e;
        continue;
      }
      if (identStart(l, c) || (c === 45 && (next === 45 || identStart(l, next)))) {
        let j = i + 1;
        while (j < n && identChar(l, b.charCodeAt(j))) j++;
        const call = j < n && b.charCodeAt(j) === 40;
        out.push(i, j, prop && !value ? 8 : call ? 6 : prop ? 5 : 7);
        i = j;
        continue;
      }
      if (c === 38) {
        out.push(i, ++i, 3);
        continue;
      }
    }

    if (c === 64 && (l === TSX || l === PY) && identStart(l, next)) {
      let j = i + 1;
      while (j < n && (identChar(l, b.charCodeAt(j)) || b.charCodeAt(j) === 46)) j++;
      out.push(i, j, 6);
      i = j;
      continue;
    }

    if (c === 36 && (l === SH || l === DOCKER)) {
      if (next === 123) {
        let j = i + 2;
        while (j < n && b.charCodeAt(j) !== 125 && b.charCodeAt(j) !== 10) j++;
        const e = j < n && b.charCodeAt(j) === 125 ? j + 1 : j;
        out.push(i, e, 8);
        i = e;
        continue;
      }
      if (alpha(next) || next === 95 || next >= 0x80) {
        let j = i + 1;
        while (j < n && (alnum(b.charCodeAt(j)) || b.charCodeAt(j) === 95 || b.charCodeAt(j) >= 0x80)) j++;
        out.push(i, j, 8);
        i = j;
        continue;
      }
      if (digit(next) || has("@#?*!$-", next)) {
        out.push(i, i + 2, 8);
        i += 2;
        continue;
      }
    }

    if (l === YAML && (c === 38 || c === 42 || c === 33)) {
      let j = i + 1;
      while (j < n && b.charCodeAt(j) === 33) j++;
      if (j < n && identStart(l, b.charCodeAt(j))) {
        while (j < n && (identChar(l, b.charCodeAt(j)) || b.charCodeAt(j) === 45)) j++;
        out.push(i, j, 4);
        i = j;
        continue;
      }
    }

    if (
      digit(c) ||
      (c === 46 && digit(next) && (i === 0 || !identChar(l, b.charCodeAt(i - 1)))) ||
      ((c === 45 || c === 43) && digit(next) && (l === JSON_ || l === JSONC || l === TOML || l === YAML))
    ) {
      const e = scanNumber(l, b, i);
      out.push(i, e, 5);
      i = e;
      continue;
    }

    if (identStart(l, c)) {
      let j = i + 1;
      while (j < n && identChar(l, b.charCodeAt(j))) j++;
      const after = at(j);
      const w = b.slice(i, j);
      const member = (l === TSX || l === PY || l === GO || l === RUST) && i > 0 && b.charCodeAt(i - 1) === 46 && !(i > 1 && b.charCodeAt(i - 2) === 46);
      const code = l === DOCKER && !atBol && lookup(DOCKER, w) !== "" && w.toLowerCase() !== "as" ? "" : lookup(l, w);
      let cls: number;
      if (p === 1) cls = 6;
      else if (p === 2) cls = 4;
      else if (member) cls = after === 40 ? 6 : 8;
      else if (code !== "") {
        if (code === "F") pend = 1;
        else if (code === "T") pend = 2;
        cls = code === "F" || code === "T" || code === "k" ? 3 : code === "t" ? 4 : code === "c" ? 5 : 6;
      } else if (after === 40 && (l === TSX || l === PY || l === GO || l === RUST || l === SQL)) cls = 6;
      else if (l === RUST && after === 33 && at(j + 1) !== 61) cls = 6;
      else if ((l === TSX || l === RUST) && upper(c)) cls = 4;
      else if (l === PY && j - i <= 2 && (after === 34 || after === 39) && /^[rRbBfFuU]+$/.test(w)) cls = 2;
      else cls = 0;
      out.push(i, j, cls);
      i = j;
      continue;
    }

    if (l === TSX && c === 60) {
      let j = i + 1;
      if (next === 47) j++;
      const prev = i > 0 ? b.charCodeAt(i - 1) : 0;
      if (j < n && alpha(b.charCodeAt(j)) && (i === 0 || ws(prev) || !(identChar(l, prev) || prev === 41 || prev === 93))) {
        out.push(i, j, 9);
        let k = j;
        while (k < n && (identChar(l, b.charCodeAt(k)) || b.charCodeAt(k) === 46 || b.charCodeAt(k) === 45)) k++;
        out.push(j, k, 7);
        i = k;
        continue;
      }
    }

    if (isOp(l, c)) {
      const s = i;
      while (i < n && isOp(l, b.charCodeAt(i))) i++;
      out.push(s, i, 9);
      continue;
    }

    out.push(i, ++i, 0);
  }
  return out.a;
}

// ── From spans to the wire ────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

/**
 * Turns the module's UTF-8 byte spans into UTF-16 ones over `code`; null when they don't cover the
 * bytes end to end (an old or truncated answer), so the TypeScript twin answers instead.
 */
function spansFromUtf8(code: string, bytes: Uint8Array, raw: Uint32Array): number[] | null {
  if (raw.length % 3 !== 0) return null;
  const out: number[] = [];
  let byte = 0;
  let unit = 0;
  for (let k = 0; k < raw.length; k += 3) {
    const s = raw[k]!;
    const e = raw[k + 1]!;
    if (s !== byte || e <= s || e > bytes.length) return null;
    const from = unit;
    while (byte < e && unit < code.length) {
      const c = code.charCodeAt(unit);
      if (c < 0x80) byte += 1;
      else if (c < 0x800) byte += 2;
      else if (c >= 0xd800 && c <= 0xdbff && unit + 1 < code.length) {
        byte += 4;
        unit++;
      } else byte += 3;
      unit++;
    }
    if (byte !== e) return null;
    out.push(from, unit, raw[k + 2]!);
  }
  return byte === bytes.length && unit === code.length ? out : null;
}

/** The spans for one piece: the module when loaded, else the TypeScript twin. */
function spansOf(code: string, lang: SyntaxLang): number[] {
  const id = SYNTAX_LANGS.indexOf(lang);
  // A lone surrogate can't round-trip through UTF-8, so such code stays on the twin.
  if (code.length > 0 && (code as { isWellFormed?: () => boolean }).isWellFormed?.() !== false) {
    const bytes = encoder.encode(code);
    const raw = wasmTokenizeSyntax(id, bytes);
    if (raw) {
      const spans = spansFromUtf8(code, bytes, raw);
      if (spans) return spans;
    }
  }
  return tokenizeSyntaxJs(id, code);
}

/** One run as the wire carries it: text, then palette index × 4 + (1 italic, 2 bold). */
type Run = [string, number];

/** Lines of runs for one piece, with colours as palette indexes. */
function tokenize(code: string, lang: SyntaxLang, light: boolean, colour: (hex: string) => number): Run[][] {
  lastUse = Date.now();
  wordTables();
  const hexes = light ? LIGHT : DARK;
  const spans = spansOf(code, lang);
  const lines: Run[][] = [[]];
  const add = (text: string, wire: number) => {
    if (!text) return;
    const line = lines[lines.length - 1]!;
    const last = line[line.length - 1];
    // Neighbouring runs that look alike become one: fewer runs on the wire and fewer Text nodes.
    if (last && last[1] === wire) last[0] += text;
    else line.push([text, wire]);
  };
  for (let k = 0; k < spans.length; k += 3) {
    const cls = spans[k + 2]!;
    const wire = colour(hexes[cls & 15] ?? hexes[0]!) * 4 + ((cls & ITALIC) !== 0 ? 1 : 0) + ((cls & BOLD) !== 0 ? 2 : 0);
    const parts = code.slice(spans[k]!, spans[k + 1]!).split("\n");
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) lines.push([]);
      add(parts[p]!, wire);
    }
  }
  return lines;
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
      let lines: Run[][] | null = null;
      try {
        lines = tokenize(code, lang, light, (hex) => {
          const at = local.indexOf(hex);
          if (at >= 0) return at;
          local.push(hex);
          return local.length - 1;
        });
      } catch {
        lines = null;
      }
      hit = lines ? lines.map((line) => line.map(([text, c]): [string, string, number] => [text, local[c >> 2] ?? "", c & 3])) : null;
      if (kept.size >= KEEP) kept.delete(kept.keys().next().value!);
      kept.set(key, hit);
    } else {
      lastUse = Date.now();
      kept.delete(key);
      kept.set(key, hit);
    }
    return hit ? hit.map((line) => line.map(([text, hex, style]): Run => [text, colour(hex) * 4 + style])) : null;
  });
  return { palette, pieces: out };
}

/** How long the word tables have to sit unused before a soft trim drops them too. */
export const SYNTAX_IDLE_MS = 5 * 60_000;

/**
 * 1.26 RAM guard: forgets the coloured pieces, and the word tables plus the module's scratch
 * buffers when `dropHighlighter` or when no diff asked for colours in SYNTAX_IDLE_MS. The next diff
 * builds them again (microseconds; there is no grammar pack any more). Returns how many pieces were forgotten.
 */
export function trimSyntaxCache(dropHighlighter = false, now = Date.now()): number {
  const n = kept.size;
  kept.clear();
  if (tables && (dropHighlighter || now - lastUse >= SYNTAX_IDLE_MS)) {
    tables = null;
    wasmReleaseSyntaxScratch();
  }
  return n;
}

/** Whether the highlighter's tables are built now (tests, the RAM guard's proof). */
export function syntaxWarm(): boolean {
  return tables !== null;
}

/** Serves `faro.syntax.tokens`. */
export function registerSyntax(server: PluginServerContext): void {
  server.handle(syntaxTokens, async ({ lang, light, pieces }) => colourPieces(lang, light, pieces));
}
