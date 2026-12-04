//! Syntax colours for diffs (1.27): a single-pass, allocation-free scanner over UTF-8 bytes that
//! replaces Shiki's TextMate grammars on the daemon. It writes `(byte_start, byte_end, class)`
//! triplets that cover the input end to end, so the host can always spell the code back.
//!
//! Languages, in `shared/syntax-contracts.ts` order: 0 tsx, 1 json, 2 jsonc, 3 css, 4 scss,
//! 5 python, 6 go, 7 rust, 8 shellscript, 9 yaml, 10 toml, 11 sql, 12 markdown, 13 docker.
//!
//! Classes (low 4 bits): 0 plain, 1 comment, 2 string, 3 keyword, 4 type/builtin, 5 number or
//! constant, 6 function, 7 tag or heading, 8 property or key, 9 operator, 10 emphasis. Style bits:
//! 16 italic, 32 bold. `server/syntax.ts` carries a line-for-line TypeScript twin of this scanner
//! (`tokenizeSyntaxJs`) for when the module is missing or `FARO_WASM=0`; the word tables below are
//! pinned to it by `tests/syntax.test.mjs`, and the spans by `tests/wasm.test.mjs`.
//!
//! Every span boundary sits on an ASCII byte or at the end: bytes >= 0x80 are always swallowed
//! whole by an identifier, string, comment or word run, so a multibyte character is never split.

pub const ITALIC: u32 = 16;
pub const BOLD: u32 = 32;

const TSX: u32 = 0;
const JSON: u32 = 1;
const JSONC: u32 = 2;
const CSS: u32 = 3;
const SCSS: u32 = 4;
const PY: u32 = 5;
const GO: u32 = 6;
const RUST: u32 = 7;
const SH: u32 = 8;
const YAML: u32 = 9;
const TOML: u32 = 10;
const SQL: u32 = 11;
const MD: u32 = 12;
const DOCKER: u32 = 13;

/// Word tables: (language, code, space-separated words). Codes: k keyword, F keyword whose next
/// word is a function name, T keyword whose next word is a type name, t type, c constant, f builtin.
/// SQL, YAML and Docker compare lower-cased. Keep in sync with `SYNTAX_WORDS` in server/syntax.ts.
pub const WORDS: &[(u32, u8, &str)] = &[
  (TSX, b'k', "as async await break case catch const continue debugger default delete do else export extends finally for from get if import in instanceof keyof let new of readonly return satisfies set static switch throw try typeof var void while with yield implements declare abstract private protected public namespace module infer is asserts override"),
  (TSX, b'F', "function"),
  (TSX, b'T', "class interface type enum"),
  (TSX, b't', "any boolean bigint never number object string symbol unknown"),
  (TSX, b'c', "true false null undefined this super NaN Infinity"),
  (JSON, b'c', "true false null"),
  (JSONC, b'c', "true false null"),
  (PY, b'k', "and as assert async await break continue del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"),
  (PY, b'F', "def"),
  (PY, b'T', "class"),
  (PY, b't', "int str float list dict set tuple bool bytes object type frozenset complex"),
  (PY, b'c', "True False None self cls"),
  (PY, b'f', "print len range open isinstance issubclass super enumerate zip map filter sorted reversed min max sum abs any all repr hash iter next getattr setattr hasattr callable format input"),
  (GO, b'k', "break case chan const continue default defer else fallthrough for go goto if import interface map package range return select struct switch var"),
  (GO, b'F', "func"),
  (GO, b'T', "type"),
  (GO, b't', "bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any"),
  (GO, b'c', "true false nil iota"),
  (GO, b'f', "append cap close copy delete len make new panic print println recover"),
  (RUST, b'k', "as async await break const continue crate dyn else extern for if impl in let loop match mod move mut pub ref return static super unsafe use where while"),
  (RUST, b'F', "fn"),
  (RUST, b'T', "struct enum trait type"),
  (RUST, b't', "bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize Self"),
  (RUST, b'c', "true false self None Some Ok Err"),
  (SH, b'k', "if then else elif fi case esac for while until do done in select return local export readonly declare time"),
  (SH, b'F', "function"),
  (SH, b'f', "echo printf cd exit read set unset source eval exec test shift trap alias pwd"),
  (SH, b'c', "true false"),
  (YAML, b'c', "true false null yes no on off"),
  (TOML, b'c', "true false inf nan"),
  (SQL, b'k', "select from where and or not insert into values update set delete create alter drop table index view as on join left right inner outer full cross group by order having limit offset union all distinct case when then else end is in exists between like primary key foreign references default constraint unique check if begin commit rollback transaction with returning asc desc database schema grant revoke trigger procedure function return returns declare cascade"),
  (SQL, b't', "int integer bigint smallint serial bigserial text varchar char boolean bool date time timestamp timestamptz float real double numeric decimal json jsonb uuid blob"),
  (SQL, b'c', "null true false"),
  (DOCKER, b'k', "from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell as"),
];

/// Where spans go: merged with the previous span when they touch and share a class.
struct Out<'a> {
  buf: &'a mut [u32],
  n: usize,
}

impl<'a> Out<'a> {
  fn push(&mut self, s: usize, e: usize, c: u32) {
    if e <= s {
      return;
    }
    if self.n >= 3 {
      let last = self.n - 3;
      if self.buf[last + 2] == c && self.buf[last + 1] as usize == s {
        self.buf[last + 1] = e as u32;
        return;
      }
    }
    if self.n + 3 > self.buf.len() {
      return;
    }
    self.buf[self.n] = s as u32;
    self.buf[self.n + 1] = e as u32;
    self.buf[self.n + 2] = c;
    self.n += 3;
  }
}

fn digit(c: u8) -> bool {
  c.is_ascii_digit()
}

fn alpha(c: u8) -> bool {
  c.is_ascii_alphabetic()
}

fn alnum(c: u8) -> bool {
  c.is_ascii_alphanumeric()
}

/// Space, tab, carriage return or newline.
fn ws(c: u8) -> bool {
  c == b' ' || c == b'\t' || c == b'\r' || c == b'\n'
}

fn dash_ident(l: u32) -> bool {
  l == CSS || l == SCSS || l == SH || l == DOCKER
}

fn ident_start(l: u32, c: u8) -> bool {
  alpha(c) || c == b'_' || c >= 0x80 || (c == b'$' && l == TSX)
}

fn ident_char(l: u32, c: u8) -> bool {
  ident_start(l, c) || digit(c) || (c == b'-' && dash_ident(l))
}

fn is_op(l: u32, c: u8) -> bool {
  if l == SH || l == DOCKER {
    return c == b'|' || c == b'&' || c == b'<' || c == b'>';
  }
  matches!(c, b'=' | b'+' | b'-' | b'*' | b'/' | b'%' | b'<' | b'>' | b'!' | b'&' | b'|' | b'^' | b'~' | b'?')
}

/// The table code for a word in this language, or 0.
fn lookup(l: u32, w: &[u8]) -> u8 {
  let fold = l == SQL || l == YAML || l == DOCKER;
  if w.is_empty() || w.len() > 24 {
    return 0;
  }
  let mut low = [0u8; 24];
  for (k, &c) in w.iter().enumerate() {
    low[k] = if fold { c.to_ascii_lowercase() } else { c };
  }
  let key = &low[..w.len()];
  for &(lang, code, list) in WORDS {
    if lang != l {
      continue;
    }
    // A plain byte walk instead of `str::split`: less code in the module.
    let words = list.as_bytes();
    let mut s = 0;
    while s < words.len() {
      let mut e = s;
      while e < words.len() && words[e] != b' ' {
        e += 1;
      }
      if &words[s..e] == key {
        return code;
      }
      s = e + 1;
    }
  }
  0
}

/// The end of a string opened at `i` (quote length `ql`): past the closing quote, at an unescaped
/// newline for a one-line string, or at the end of the input.
fn scan_string(b: &[u8], i: usize, q: u8, ql: usize, esc: bool, multi: bool) -> usize {
  let n = b.len();
  let mut j = i + ql;
  loop {
    if j >= n {
      return n;
    }
    let c = b[j];
    if esc && c == b'\\' {
      j += 2;
      continue;
    }
    if c == b'\n' && !multi {
      return j;
    }
    if ql == 3 {
      if c == q && j + 2 < n && b[j + 1] == q && b[j + 2] == q {
        return j + 3;
      }
    } else if c == q {
      return j + 1;
    }
    j += 1;
  }
}

fn line_end(b: &[u8], i: usize) -> usize {
  let mut j = i;
  while j < b.len() && b[j] != b'\n' {
    j += 1;
  }
  j
}

/// `0x`, digits, a fraction, an exponent and any suffix letters (units in CSS, `u8` in Rust).
fn scan_number(l: u32, b: &[u8], s: usize) -> usize {
  let n = b.len();
  let hex = b[s] == b'0' && s + 1 < n && (b[s + 1] | 0x20) == b'x';
  let mut j = s + 1;
  while j < n {
    let c = b[j];
    if alnum(c) || c == b'_' || (c == b'%' && (l == CSS || l == SCSS)) {
      j += 1;
    } else if c == b'.' && j + 1 < n && digit(b[j + 1]) {
      j += 1;
    } else if (c == b'+' || c == b'-') && !hex && (b[j - 1] | 0x20) == b'e' && j + 1 < n && digit(b[j + 1]) {
      j += 1;
    } else {
      break;
    }
  }
  j
}

fn numberish(t: &[u8]) -> bool {
  !t.is_empty() && (digit(t[0]) || (t.len() > 1 && (t[0] == b'-' || t[0] == b'+' || t[0] == b'.') && digit(t[1])))
}

/// A YAML plain scalar from `v` to the end of the line or a ` #` comment; returns where it ends.
fn yaml_scalar(b: &[u8], v: usize, out: &mut Out) -> usize {
  let n = b.len();
  if v >= n {
    return v;
  }
  if matches!(b[v], b'\n' | b'\r' | b'#' | b'"' | b'\'' | b'[' | b'{' | b'&' | b'*' | b'!' | b'|' | b'>' | b'%' | b'@' | b'`') {
    return v;
  }
  let mut e = v;
  while e < n && b[e] != b'\n' {
    if b[e] == b'#' && e > v && ws(b[e - 1]) {
      break;
    }
    e += 1;
  }
  while e > v && (b[e - 1] == b' ' || b[e - 1] == b'\t' || b[e - 1] == b'\r') {
    e -= 1;
  }
  let t = &b[v..e];
  let cls = if numberish(t) || t == &b"~"[..] || lookup(YAML, t) == b'c' { 5 } else { 2 };
  out.push(v, e, cls);
  e
}

/// A YAML line from its first non-blank: `key:` then a plain value, or a plain value alone.
fn yaml_line(b: &[u8], i: usize, out: &mut Out) -> usize {
  let n = b.len();
  if matches!(b[i], b'#' | b'"' | b'\'' | b'[' | b'{' | b'&' | b'*' | b'!' | b'|' | b'>' | b'%' | b'@' | b'`' | b'-' | b'?') {
    return i;
  }
  let mut j = i;
  let mut key = n;
  while j < n && b[j] != b'\n' {
    if b[j] == b':' && (j + 1 >= n || ws(b[j + 1])) {
      key = j;
      break;
    }
    if b[j] == b'#' && j > i && ws(b[j - 1]) {
      break;
    }
    j += 1;
  }
  let mut v = i;
  if key < n {
    out.push(i, key, 8);
    out.push(key, key + 1, 9);
    v = key + 1;
    let s = v;
    while v < n && (b[v] == b' ' || b[v] == b'\t') {
      v += 1;
    }
    out.push(s, v, 0);
  }
  yaml_scalar(b, v, out)
}

fn find(b: &[u8], from: usize, to: usize, c: u8) -> usize {
  let mut j = from;
  while j < to && b[j] != c {
    j += 1;
  }
  j
}

/// Markdown inline marks between `i` and the line end `le`.
fn md_inline(b: &[u8], mut i: usize, le: usize, out: &mut Out) {
  while i < le {
    let c = b[i];
    if c == b'\\' && i + 1 < le && b[i + 1] < 0x80 {
      out.push(i, i + 2, 0);
      i += 2;
      continue;
    }
    if c == b'`' {
      let j = find(b, i + 1, le, b'`');
      if j < le {
        out.push(i, j + 1, 2);
        i = j + 1;
      } else {
        out.push(i, i + 1, 0);
        i += 1;
      }
      continue;
    }
    if c == b'*' {
      if i + 1 < le && b[i + 1] == b'*' {
        let mut j = i + 2;
        while j + 1 < le && !(b[j] == b'*' && b[j + 1] == b'*') {
          j += 1;
        }
        if j + 1 < le && j > i + 2 {
          out.push(i, j + 2, 10 | BOLD);
          i = j + 2;
        } else {
          out.push(i, i + 2, 0);
          i += 2;
        }
        continue;
      }
      if i + 1 < le && b[i + 1] != b' ' {
        let j = find(b, i + 1, le, b'*');
        if j < le && j > i + 1 {
          out.push(i, j + 1, 10 | ITALIC);
          i = j + 1;
          continue;
        }
      }
      out.push(i, i + 1, 0);
      i += 1;
      continue;
    }
    if c == b'[' {
      let j = find(b, i + 1, le, b']');
      if j + 1 < le && b[j + 1] == b'(' {
        let k = find(b, j + 2, le, b')');
        if k < le {
          out.push(i, j + 1, 6);
          out.push(j + 1, k + 1, 2);
          i = k + 1;
          continue;
        }
      }
      out.push(i, i + 1, 0);
      i += 1;
      continue;
    }
    if c == b'<' && i + 3 < le && b[i + 1] == b'!' && b[i + 2] == b'-' && b[i + 3] == b'-' {
      let mut j = i + 4;
      while j + 2 < le && !(b[j] == b'-' && b[j + 1] == b'-' && b[j + 2] == b'>') {
        j += 1;
      }
      let e = if j + 2 < le { j + 3 } else { le };
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    let s = i;
    i += 1;
    while i < le && !matches!(b[i], b'\\' | b'`' | b'*' | b'[' | b'<') {
      i += 1;
    }
    out.push(s, i, 0);
  }
}

/// Markdown, line by line: fences, headings, quotes, list marks, then inline marks.
fn markdown(b: &[u8], out: &mut Out) {
  let n = b.len();
  let mut i = 0;
  let mut fence = false;
  while i < n {
    let le = line_end(b, i);
    let mut s = i;
    while s < le && (b[s] == b' ' || b[s] == b'\t') {
      s += 1;
    }
    out.push(i, s, 0);
    let fence_line = le - s >= 3
      && ((b[s] == b'`' && b[s + 1] == b'`' && b[s + 2] == b'`') || (b[s] == b'~' && b[s + 1] == b'~' && b[s + 2] == b'~'));
    if fence || fence_line {
      out.push(s, le, 2);
      if fence_line {
        fence = !fence;
      }
    } else if s < le && b[s] == b'#' {
      let mut h = s;
      while h < le && b[h] == b'#' {
        h += 1;
      }
      if h - s <= 6 && (h == le || b[h] == b' ' || b[h] == b'\t') {
        out.push(s, le, 7 | BOLD);
      } else {
        md_inline(b, s, le, out);
      }
    } else if s < le && b[s] == b'>' {
      out.push(s, le, 5);
    } else {
      let mut t = s;
      if s < le && (b[s] == b'-' || b[s] == b'*' || b[s] == b'+') && (s + 1 == le || b[s + 1] == b' ' || b[s + 1] == b'\t') {
        out.push(s, s + 1, 9);
        t = s + 1;
      } else {
        let mut d = s;
        while d < le && digit(b[d]) {
          d += 1;
        }
        if d > s && d < le && (b[d] == b'.' || b[d] == b')') && (d + 1 == le || b[d + 1] == b' ') {
          out.push(s, d + 1, 9);
          t = d + 1;
        }
      }
      md_inline(b, t, le, out);
    }
    if le < n {
      out.push(le, le + 1, 0);
      i = le + 1;
    } else {
      i = le;
    }
  }
}

/// Scans `b` as language `l` and writes `(start, end, class)` triplets into `buf`. Returns how many
/// `u32`s were written (three per span). Spans are contiguous from 0; when `buf` is too small the
/// last span ends before `b.len()`, which the host treats as "no answer".
pub fn tokenize_into(l: u32, b: &[u8], buf: &mut [u32]) -> usize {
  let mut out = Out { buf, n: 0 };
  let n = b.len();
  if n == 0 {
    return 0;
  }
  if l == MD {
    markdown(b, &mut out);
    return out.n;
  }
  if l > DOCKER {
    out.push(0, n, 0);
    return out.n;
  }
  let css = l == CSS || l == SCSS;
  let mut i = 0;
  let mut bol = true;
  let mut pend = 0u8;
  // CSS: block depth, a statement starting, it being a declaration, and being past its colon.
  let mut depth = 0u32;
  let mut stmt = true;
  let mut prop = false;
  let mut value = false;
  while i < n {
    let c = b[i];
    if c == b'\n' {
      out.push(i, i + 1, 0);
      i += 1;
      bol = true;
      continue;
    }
    if c == b' ' || c == b'\t' || c == b'\r' {
      let s = i;
      while i < n && (b[i] == b' ' || b[i] == b'\t' || b[i] == b'\r') {
        i += 1;
      }
      out.push(s, i, 0);
      continue;
    }
    let at_bol = bol;
    bol = false;
    let p = pend;
    pend = 0;
    let next = if i + 1 < n { b[i + 1] } else { 0 };

    // Comments.
    if c == b'/' && next == b'/' && (l == TSX || l == JSON || l == JSONC || l == SCSS || l == GO || l == RUST) {
      let e = line_end(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if c == b'/' && next == b'*' && l != PY && l != SH && l != YAML && l != TOML && l != DOCKER {
      let mut j = i + 2;
      while j + 1 < n && !(b[j] == b'*' && b[j + 1] == b'/') {
        j += 1;
      }
      let e = if j + 1 < n { j + 2 } else { n };
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if c == b'#'
      && (l == PY || l == SH || l == YAML || l == TOML || l == DOCKER)
      && (at_bol || ws(b[i - 1]) || l == PY || l == TOML)
    {
      let e = line_end(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }
    if c == b'-' && next == b'-' && l == SQL {
      let e = line_end(b, i);
      out.push(i, e, 1 | ITALIC);
      i = e;
      continue;
    }

    // Line starts: YAML keys and plain values, TOML tables and keys.
    if at_bol && l == YAML {
      if c == b'-' && (i + 1 >= n || ws(next)) {
        out.push(i, i + 1, 9);
        i += 1;
        bol = true;
        continue;
      }
      let e = yaml_line(b, i, &mut out);
      if e > i {
        i = e;
        continue;
      }
    }
    if at_bol && l == TOML {
      if c == b'[' {
        let mut j = i;
        while j < n && b[j] != b'\n' && b[j] != b']' {
          j += 1;
        }
        if j < n && b[j] == b']' {
          j += 1;
          if j < n && b[j] == b']' {
            j += 1;
          }
          out.push(i, j, 7);
          i = j;
          continue;
        }
      } else if alnum(c) || c == b'_' || c == b'-' {
        let mut j = i;
        while j < n && (alnum(b[j]) || matches!(b[j], b'_' | b'-' | b'.' | b' ' | b'\t')) {
          j += 1;
        }
        if j < n && b[j] == b'=' {
          let mut k = j;
          while k > i && (b[k - 1] == b' ' || b[k - 1] == b'\t') {
            k -= 1;
          }
          out.push(i, k, 8);
          i = k;
          continue;
        }
      }
    }

    // Rust attributes.
    if l == RUST && c == b'#' && (next == b'[' || (next == b'!' && i + 2 < n && b[i + 2] == b'[')) {
      let mut j = i + 1;
      let mut d = 0u32;
      while j < n && b[j] != b'\n' {
        if b[j] == b'[' {
          d += 1;
        } else if b[j] == b']' {
          d -= 1;
          if d == 0 {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      out.push(i, j, 6);
      i = j;
      continue;
    }

    // Rust chars and lifetimes.
    if l == RUST && c == b'\'' {
      if next == b'\\' {
        let mut j = i + 3;
        while j < n && b[j] != b'\'' && b[j] != b'\n' {
          j += 1;
        }
        let e = if j < n && b[j] == b'\'' { j + 1 } else { j.min(n) };
        out.push(i, e, 2);
        i = e;
        continue;
      }
      let mut j = i + 1;
      while j < n && ident_char(l, b[j]) {
        j += 1;
      }
      if j > i + 1 {
        if j < n && b[j] == b'\'' {
          out.push(i, j + 1, 2);
          i = j + 1;
        } else {
          out.push(i, j, 3);
          i = j;
        }
        continue;
      }
      if i + 2 < n && b[i + 2] == b'\'' && next != b'\n' {
        out.push(i, i + 3, 2);
        i += 3;
        continue;
      }
      out.push(i, i + 1, 0);
      i += 1;
      continue;
    }

    // Strings.
    let quote = match c {
      b'"' => l != MD,
      b'\'' => l != JSON && l != JSONC,
      b'`' => l == TSX || l == GO || l == SH || l == SQL,
      _ => false,
    };
    if quote {
      let triple = (l == PY || l == TOML) && i + 2 < n && b[i + 1] == c && b[i + 2] == c;
      let esc = !((c == b'`' && l == GO) || (c == b'\'' && (l == SH || l == TOML || l == YAML || l == DOCKER)) || l == SQL);
      let multi = triple || c == b'`' || l == SH || l == SQL;
      let e = scan_string(b, i, c, if triple { 3 } else { 1 }, esc, multi);
      let mut cls = 2;
      if (l == JSON || l == JSONC || l == YAML) && !triple {
        let mut k = e;
        while k < n && (b[k] == b' ' || b[k] == b'\t') {
          k += 1;
        }
        if k < n && b[k] == b':' {
          cls = 8;
        }
      }
      out.push(i, e, cls);
      i = e;
      continue;
    }

    if css {
      if stmt {
        stmt = false;
        value = false;
        let mut j = i;
        while j < n && b[j] != b';' && b[j] != b'{' && b[j] != b'}' {
          j += 1;
        }
        prop = (depth > 0 || l == SCSS) && (j >= n || b[j] != b'{');
      }
      if c == b'{' || c == b'}' || c == b';' {
        if c == b'{' {
          depth += 1;
        } else if c == b'}' && depth > 0 {
          depth -= 1;
        }
        stmt = true;
        out.push(i, i + 1, 0);
        i += 1;
        continue;
      }
      if (c == b'@' || c == b'$' || c == b'#' || c == b'.' || c == b':' || c == b'!') && ident_start(l, next) {
        let mut j = i + 1;
        if c == b':' && next == b':' {
          j += 1;
        }
        while j < n && ident_char(l, b[j]) {
          j += 1;
        }
        let cls = match c {
          b'@' | b'!' => 3,
          b'$' => 8,
          b'#' => {
            if value {
              5
            } else {
              6
            }
          }
          b'.' => 6,
          _ => {
            if prop {
              0
            } else {
              6
            }
          }
        };
        if c == b':' && prop {
          // `color:red` with no space: the colon is plain and the value follows.
          value = true;
          out.push(i, i + 1, 0);
          i += 1;
          continue;
        }
        out.push(i, j, cls);
        i = j;
        continue;
      }
      if c == b':' && prop && !value {
        value = true;
        out.push(i, i + 1, 0);
        i += 1;
        continue;
      }
      if c == b'#' && value {
        let mut j = i + 1;
        while j < n && alnum(b[j]) {
          j += 1;
        }
        out.push(i, j, 5);
        i = j;
        continue;
      }
      if digit(c) || ((c == b'.' || c == b'-' || c == b'+') && digit(next)) {
        let e = scan_number(l, b, i);
        out.push(i, e, 5);
        i = e;
        continue;
      }
      if ident_start(l, c) || (c == b'-' && (next == b'-' || ident_start(l, next))) {
        let mut j = i + 1;
        while j < n && ident_char(l, b[j]) {
          j += 1;
        }
        let call = j < n && b[j] == b'(';
        let cls = if prop && !value {
          8
        } else if call {
          6
        } else if prop {
          5
        } else {
          7
        };
        out.push(i, j, cls);
        i = j;
        continue;
      }
      if c == b'&' {
        out.push(i, i + 1, 3);
        i += 1;
        continue;
      }
    }

    // Decorators.
    if c == b'@' && (l == TSX || l == PY) && ident_start(l, next) {
      let mut j = i + 1;
      while j < n && (ident_char(l, b[j]) || b[j] == b'.') {
        j += 1;
      }
      out.push(i, j, 6);
      i = j;
      continue;
    }

    // Shell and Docker variables.
    if c == b'$' && (l == SH || l == DOCKER) {
      if next == b'{' {
        let mut j = i + 2;
        while j < n && b[j] != b'}' && b[j] != b'\n' {
          j += 1;
        }
        let e = if j < n && b[j] == b'}' { j + 1 } else { j };
        out.push(i, e, 8);
        i = e;
        continue;
      }
      if alpha(next) || next == b'_' || next >= 0x80 {
        let mut j = i + 1;
        while j < n && (alnum(b[j]) || b[j] == b'_' || b[j] >= 0x80) {
          j += 1;
        }
        out.push(i, j, 8);
        i = j;
        continue;
      }
      if digit(next) || matches!(next, b'@' | b'#' | b'?' | b'*' | b'!' | b'$' | b'-') {
        out.push(i, i + 2, 8);
        i += 2;
        continue;
      }
    }

    // YAML anchors, aliases and tags.
    if l == YAML && (c == b'&' || c == b'*' || c == b'!') {
      let mut j = i + 1;
      while j < n && b[j] == b'!' {
        j += 1;
      }
      if j < n && ident_start(l, b[j]) {
        while j < n && (ident_char(l, b[j]) || b[j] == b'-') {
          j += 1;
        }
        out.push(i, j, 4);
        i = j;
        continue;
      }
    }

    // Numbers.
    if digit(c)
      || (c == b'.' && digit(next) && (i == 0 || !ident_char(l, b[i - 1])))
      || ((c == b'-' || c == b'+') && digit(next) && (l == JSON || l == JSONC || l == TOML || l == YAML))
    {
      let e = scan_number(l, b, i);
      out.push(i, e, 5);
      i = e;
      continue;
    }

    // Words.
    if ident_start(l, c) {
      let mut j = i + 1;
      while j < n && ident_char(l, b[j]) {
        j += 1;
      }
      let after = if j < n { b[j] } else { 0 };
      let w = &b[i..j];
      let member = (l == TSX || l == PY || l == GO || l == RUST) && i > 0 && b[i - 1] == b'.' && !(i > 1 && b[i - 2] == b'.');
      let code = if l == DOCKER && !at_bol && lookup(DOCKER, w) != 0 && !w.eq_ignore_ascii_case(b"as") { 0 } else { lookup(l, w) };
      let cls = if p == 1 {
        6
      } else if p == 2 {
        4
      } else if member {
        if after == b'(' {
          6
        } else {
          8
        }
      } else if code != 0 {
        match code {
          b'F' => {
            pend = 1;
            3
          }
          b'T' => {
            pend = 2;
            3
          }
          b'k' => 3,
          b't' => 4,
          b'c' => 5,
          _ => 6,
        }
      } else if after == b'(' && (l == TSX || l == PY || l == GO || l == RUST || l == SQL) {
        6
      } else if l == RUST && after == b'!' && !(j + 1 < n && b[j + 1] == b'=') {
        6
      } else if (l == TSX || l == RUST) && b[i].is_ascii_uppercase() {
        4
      } else if l == PY && j - i <= 2 && (after == b'"' || after == b'\'') && w.iter().all(|&x| matches!(x, b'r' | b'R' | b'b' | b'B' | b'f' | b'F' | b'u' | b'U')) {
        2
      } else {
        0
      };
      out.push(i, j, cls);
      i = j;
      continue;
    }

    // JSX tags.
    if l == TSX && c == b'<' {
      let mut j = i + 1;
      if next == b'/' {
        j += 1;
      }
      if j < n && alpha(b[j]) && (i == 0 || ws(b[i - 1]) || !(ident_char(l, b[i - 1]) || b[i - 1] == b')' || b[i - 1] == b']')) {
        out.push(i, j, 9);
        let mut k = j;
        while k < n && (ident_char(l, b[k]) || b[k] == b'.' || b[k] == b'-') {
          k += 1;
        }
        out.push(j, k, 7);
        i = k;
        continue;
      }
    }

    if is_op(l, c) {
      let s = i;
      while i < n && is_op(l, b[i]) {
        i += 1;
      }
      out.push(s, i, 9);
      continue;
    }

    out.push(i, i + 1, 0);
    i += 1;
  }
  out.n
}

// ── Unit tests ───────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use super::*;

  fn spans(l: u32, src: &str) -> Vec<(usize, usize, u32)> {
    let b = src.as_bytes();
    let mut buf = vec![0u32; 3 * b.len() + 3];
    let n = tokenize_into(l, b, &mut buf);
    assert_eq!(n % 3, 0);
    buf[..n].chunks(3).map(|t| (t[0] as usize, t[1] as usize, t[2])).collect()
  }

  /// Spans cover the input end to end, never split a character, and never repeat a class.
  fn lossless(l: u32, src: &str) -> Vec<(String, u32)> {
    let s = spans(l, src);
    let mut at = 0;
    let mut text = String::new();
    let mut runs = Vec::new();
    for (k, &(a, e, c)) in s.iter().enumerate() {
      assert_eq!(a, at, "contiguous in {src:?}");
      assert!(e > a);
      assert!(src.is_char_boundary(a) && src.is_char_boundary(e), "char boundary in {src:?}");
      if k > 0 {
        assert_ne!(s[k - 1].2, c, "merged in {src:?}");
      }
      text.push_str(&src[a..e]);
      runs.push((src[a..e].to_string(), c));
      at = e;
    }
    assert_eq!(at, src.len());
    assert_eq!(text, src);
    runs
  }

  fn class_of(l: u32, src: &str, part: &str) -> u32 {
    let runs = lossless(l, src);
    let at = src.find(part).expect("part");
    let mut pos = 0;
    for (t, c) in runs {
      if pos <= at && at < pos + t.len() {
        return c & 15;
      }
      pos += t.len();
    }
    panic!("no run for {part}");
  }

  #[test]
  fn empty_and_unknown() {
    assert!(spans(0, "").is_empty());
    for l in 0..=13 {
      assert!(spans(l, "").is_empty());
    }
    assert_eq!(spans(99, "abc"), vec![(0, 3, 0)]);
  }

  #[test]
  fn small_buffer_stops_short() {
    let mut buf = [0u32; 3];
    let n = tokenize_into(0, b"let x = 1;", &mut buf);
    assert_eq!(n, 3);
    assert!((buf[1] as usize) < 10);
  }

  #[test]
  fn every_language_is_lossless_with_multibyte() {
    let samples = [
      "const s = `héllo ${x}`; // ✓ ok\nlet n = 0x1F + 1e-3;",
      "{\"naïve\": [1, -2.5e3, true, null], \"k\": \"🚀\"}",
      "{\n  // note é\n  \"a\": 1, /* b */ \"c\": \"d\"\n}",
      "a.b > p, #id:hover { color: #fff; margin: -1px 2em !important; content: \"é\"; }",
      "$c: #333;\n.x { &:hover { color: darken($c, 10%); } // ñ\n}",
      "@dec\ndef f(x: int) -> str:\n    \"\"\"Doc ü\"\"\"\n    return f\"{x}\"  # 😀",
      "package main\nfunc (r *R) Name() string { return `raw é` + 'x' }",
      "#[derive(Debug)]\nfn f<'a>(s: &'a str) -> char { println!(\"ñ\"); 'é' }",
      "#!/bin/sh\nif [ -n \"$HOME\" ]; then echo ${USER} 'é' # c\nfi",
      "key: value é\nlist:\n  - 1\n  - \"two\": 3\nanchor: &a !!str yes # c",
      "[server]\nname = \"é\"\nport = 8080 # c\n[[x]]\nok = true",
      "SELECT a, 'é''s' FROM t -- c\nWHERE id = 1 /* b */;",
      "# Título\n\nSome **bold** and *em* `code` [link](http://x) é\n```ts\nconst a = 1;\n```\n> quote\n- item",
      "FROM node:20 AS build\n# c\nRUN echo \"$PATH\" é \\\n  && ls\nCOPY . /app",
    ];
    for (l, src) in samples.iter().enumerate() {
      lossless(l as u32, src);
      // Every prefix too: an unterminated string or comment still ends cleanly.
      for (k, _) in src.char_indices() {
        lossless(l as u32, &src[..k]);
      }
    }
  }

  #[test]
  fn tsx_classes() {
    let src = "import x from \"y\";\nconst n: number = 42; // hi\nfunction go() { return <Foo bar /> }\nobj.prop.call(1);";
    assert_eq!(class_of(TSX, src, "import"), 3);
    assert_eq!(class_of(TSX, src, "\"y\""), 2);
    assert_eq!(class_of(TSX, src, "number"), 4);
    assert_eq!(class_of(TSX, src, "42"), 5);
    assert_eq!(class_of(TSX, src, "// hi"), 1);
    assert_eq!(class_of(TSX, src, "go()"), 6);
    assert_eq!(class_of(TSX, src, "Foo"), 7);
    assert_eq!(class_of(TSX, src, "prop"), 8);
    assert_eq!(class_of(TSX, src, "call"), 6);
    assert_eq!(class_of(TSX, src, "= 42"), 9);
    let runs = lossless(TSX, "/* a */ x");
    assert_eq!(runs[0], ("/* a */".to_string(), 1 | ITALIC));
  }

  #[test]
  fn json_keys_and_values() {
    let src = "{\"a\": \"b\", \"n\": 1, \"t\": true}";
    assert_eq!(class_of(JSON, src, "\"a\""), 8);
    assert_eq!(class_of(JSON, src, "\"b\""), 2);
    assert_eq!(class_of(JSON, src, "1"), 5);
    assert_eq!(class_of(JSON, src, "true"), 5);
    assert_eq!(class_of(JSONC, "// c\n{}", "// c"), 1);
  }

  #[test]
  fn css_and_scss() {
    let src = "a.b { color: #fff; width: 10px; }";
    assert_eq!(class_of(CSS, src, "a.b"), 7);
    assert_eq!(class_of(CSS, src, ".b"), 6);
    assert_eq!(class_of(CSS, src, "color"), 8);
    assert_eq!(class_of(CSS, src, "#fff"), 5);
    assert_eq!(class_of(CSS, src, "10px"), 5);
    assert_eq!(class_of(SCSS, "@mixin m { $v: 1; }", "@mixin"), 3);
    assert_eq!(class_of(SCSS, "@mixin m { $v: 1; }", "$v"), 8);
  }

  #[test]
  fn python_go_rust() {
    let py = "class A:\n    def run(self):\n        return 'x'  # c";
    assert_eq!(class_of(PY, py, "class"), 3);
    assert_eq!(class_of(PY, py, "A:"), 4);
    assert_eq!(class_of(PY, py, "run"), 6);
    assert_eq!(class_of(PY, py, "self"), 5);
    assert_eq!(class_of(PY, py, "'x'"), 2);
    assert_eq!(class_of(PY, py, "# c"), 1);
    let go = "func main() { fmt.Println(\"hi\") } // c";
    assert_eq!(class_of(GO, go, "func"), 3);
    assert_eq!(class_of(GO, go, "main"), 6);
    assert_eq!(class_of(GO, go, "Println"), 6);
    let rs = "#[test]\nfn t() -> u32 { let x = 1u32; x }";
    assert_eq!(class_of(RUST, rs, "#[test]"), 6);
    assert_eq!(class_of(RUST, rs, "u32 {"), 4);
    assert_eq!(class_of(RUST, rs, "1u32"), 5);
    assert_eq!(class_of(RUST, "fn f<'a>() {}", "'a"), 3);
  }

  #[test]
  fn shell_yaml_toml_sql_docker_markdown() {
    let sh = "if true; then echo \"$X\"; fi # c";
    assert_eq!(class_of(SH, sh, "if"), 3);
    assert_eq!(class_of(SH, sh, "echo"), 6);
    assert_eq!(class_of(SH, sh, "# c"), 1);
    let y = "name: app\nport: 80\non: true";
    assert_eq!(class_of(YAML, y, "name"), 8);
    assert_eq!(class_of(YAML, y, "app"), 2);
    assert_eq!(class_of(YAML, y, "80"), 5);
    assert_eq!(class_of(YAML, y, "true"), 5);
    let t = "[a]\nb = \"c\"\n";
    assert_eq!(class_of(TOML, t, "[a]"), 7);
    assert_eq!(class_of(TOML, t, "b"), 8);
    assert_eq!(class_of(TOML, t, "\"c\""), 2);
    let q = "select id from t where x = 'a' -- c";
    assert_eq!(class_of(SQL, q, "select"), 3);
    assert_eq!(class_of(SQL, q, "'a'"), 2);
    assert_eq!(class_of(SQL, q, "-- c"), 1);
    let d = "FROM node AS b\nRUN echo $HOME";
    assert_eq!(class_of(DOCKER, d, "FROM"), 3);
    assert_eq!(class_of(DOCKER, d, "AS"), 3);
    assert_eq!(class_of(DOCKER, d, "$HOME"), 8);
    let m = "# Title\nsome **b** `c`";
    let runs = lossless(MD, m);
    assert_eq!(runs[0], ("# Title".to_string(), 7 | BOLD));
    assert_eq!(class_of(MD, m, "**b**"), 10);
    assert_eq!(class_of(MD, m, "`c`"), 2);
  }
}
