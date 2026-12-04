//! The streaming tokenizer: a Rust port of `scan`, `boilerplate` and `streamOf` in
//! `shared/twice.ts`.
//!
//! The JavaScript scanner is the dominant cost of "written twice" (about 80% of `streamOf` on
//! this repository), because it walks UTF-16 one code unit at a time, allocates one JavaScript
//! string per token and then copies every token four times (scan, boilerplate, compaction).
//! This port reads the same UTF-16 code units, keeps tokens as offsets into the source and writes
//! the final `Stream` arrays directly: no per-token JavaScript string, no intermediate arrays.
//!
//! The output is bit-for-bit what `streamOf` returns for the built-in dialects. The unit tests
//! pin the reference vectors produced by the JavaScript scanner.

/// Token kinds, the same numbers as `PUNCT`..`LIT` in shared/twice.ts.
const PUNCT_ID: u8 = 0;
const OP_ID: u8 = 1;
const KW_ID: u8 = 2;
const ID_ID: u8 = 3;
const LIT_ID: u8 = 4;
/// The placeholders `normOf` uses for names and literals.
const ID_HASH: u32 = 0x9e37_79b1;
const LIT_HASH: u32 = 0x85eb_ca6b;

/// Out-of-range code unit. JavaScript's `charCodeAt` returns `NaN` there and every comparison is
/// false; a value above the Unicode range behaves the same in the predicates below.
const NONE: u32 = 0xffff_ffff;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Dialect {
  id: u32,
  hash: bool,
  nested: bool,
  regex: bool,
  template: bool,
  hash_comment: bool,
  triple: bool,
  rust: bool,
  verbatim: bool,
  cpp: bool,
  multiline: bool,
  python: bool,
  ruby: bool,
}

const fn d(id: u32) -> Dialect {
  Dialect {
    id,
    hash: false,
    nested: false,
    regex: false,
    template: false,
    hash_comment: false,
    triple: false,
    rust: false,
    verbatim: false,
    cpp: false,
    multiline: false,
    python: false,
    ruby: false,
  }
}

/// The same thirteen built-in dialects as `DIALECTS` in shared/twice.ts, in the same order.
fn dialect_of(id: u32) -> Option<Dialect> {
  let mut x = match id {
    0 => d(0),
    1 => d(1),
    2 => d(2),
    3 => d(3),
    4 => d(4),
    5 => d(5),
    6 => d(6),
    7 => d(7),
    8 => d(8),
    9 => d(9),
    10 => d(10),
    11 => d(11),
    12 => d(12),
    _ => return None,
  };
  match id {
    0 => {
      x.regex = true;
      x.template = true;
    }
    1 => x.triple = true,
    2 => {
      x.triple = true;
      x.verbatim = true;
    }
    3 => {}
    4 => {
      x.nested = true;
      x.rust = true;
      x.multiline = true;
    }
    5 => {
      x.nested = true;
      x.triple = true;
    }
    6 => {
      x.nested = true;
      x.triple = true;
    }
    7 => {
      x.nested = true;
      x.triple = true;
    }
    8 => x.nested = true,
    9 => {
      x.hash_comment = true;
      x.multiline = true;
    }
    10 => x.cpp = true,
    11 => {
      x.hash = true;
      x.python = true;
    }
    12 => {
      x.hash = true;
      x.ruby = true;
      x.regex = true;
      x.multiline = true;
    }
    _ => return None,
  }
  Some(x)
}

fn is_digit(c: u32) -> bool {
  (48..=57).contains(&c)
}

fn is_ident_start(c: u32) -> bool {
  c != NONE
    && ((65..=90).contains(&c)
      || (97..=122).contains(&c)
      || c == 95
      || c == 36
      || (c > 127
        && c != 0xa0
        && c != 0xfeff
        && c != 0x2028
        && c != 0x2029
        && c != 0x3000))
}

fn is_ident_char(c: u32) -> bool {
  is_ident_start(c) || is_digit(c)
}

fn word_equals(word: &[u16], text: &str) -> bool {
  word.len() == text.len() && text.bytes().zip(word.iter()).all(|(b, &c)| c as u32 == b as u32)
}

#[derive(Clone, Copy)]
struct Tok {
  kind: u8,
  hash: u32,
  line: u32,
  start: u32,
  end: u32,
}

struct Scanner<'a> {
  s: &'a [u16],
  toks: Vec<Tok>,
  i: usize,
  ln: u32,
}

impl<'a> Scanner<'a> {
  fn new(s: &'a [u16]) -> Self {
    Scanner {
      s,
      toks: Vec::with_capacity(s.len() / 4 + 4),
      i: 0,
      ln: 1,
    }
  }

  fn cc(&self, at: usize) -> u32 {
    self.s.get(at).map(|&c| c as u32).unwrap_or(NONE)
  }

  fn is(&self, at: usize, text: &str) -> bool {
    let bytes = text.as_bytes();
    at + bytes.len() <= self.s.len()
      && bytes
        .iter()
        .zip(self.s[at..at + bytes.len()].iter())
        .all(|(b, &c)| c as u32 == *b as u32)
  }

  fn fnv(&self, a: usize, b: usize) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for &c in &self.s[a..b.min(self.s.len())] {
      h = (h ^ c as u32).wrapping_mul(0x01000193);
    }
    h
  }

  fn count_nl(&self, a: usize, b: usize) -> u32 {
    let mut n = 0;
    for &c in &self.s[a..b.min(self.s.len())] {
      if c == 10 {
        n += 1;
      }
    }
    n
  }

  fn eol(&self, from: usize) -> usize {
    let mut i = from;
    while i < self.s.len() {
      if self.s[i] == 10 {
        return i;
      }
      i += 1;
    }
    self.s.len()
  }

  fn index_of(&self, from: usize, needle: &[u16]) -> Option<usize> {
    if needle.is_empty() {
      return Some(from.min(self.s.len()));
    }
    let mut i = from;
    while i + needle.len() <= self.s.len() {
      if self.s[i..i + needle.len()] == *needle {
        return Some(i);
      }
      i += 1;
    }
    None
  }

  fn push(&mut self, kind: u8, start: usize, end: usize, hash: u32) {
    self.toks.push(Tok {
      kind,
      hash,
      line: self.ln,
      start: start as u32,
      end: end as u32,
    });
  }

  /// A literal owns no compared text: JavaScript pushes `""` for every string and number.
  /// The token's line is the line it starts on, so the line counter moves after the push.
  fn lit(&mut self, end: usize) {
    let start = self.i;
    let h = self.fnv(start, end);
    self.push(LIT_ID, start, start, h);
    self.ln += self.count_nl(start, end);
    self.i = end;
  }

  fn skip_quoted(&self, i: usize, quote: u32, multiline: bool) -> usize {
    let n = self.s.len();
    let mut j = i + 1;
    while j < n {
      let c = self.cc(j);
      if c == 92 {
        j += if self.cc(j + 1) == 13 && self.cc(j + 2) == 10 {
          3
        } else {
          2
        };
        continue;
      }
      if c == quote {
        return j + 1;
      }
      if c == 10 && !multiline {
        return j;
      }
      j += 1;
    }
    n
  }

  fn skip_block(&self, i: usize, nested: bool) -> usize {
    let n = self.s.len();
    let mut depth = 1i32;
    let mut j = i + 2;
    while j < n {
      let c = self.cc(j);
      if c == 42 && self.cc(j + 1) == 47 {
        j += 2;
        depth -= 1;
        if depth == 0 || !nested {
          return j;
        }
        continue;
      }
      if nested && c == 47 && self.cc(j + 1) == 42 {
        depth += 1;
        j += 2;
        continue;
      }
      j += 1;
    }
    n
  }

  fn skip_template(&self, i: usize) -> usize {
    let n = self.s.len();
    let mut j = i + 1;
    while j < n {
      let c = self.cc(j);
      if c == 92 {
        j += 2;
        continue;
      }
      if c == 96 {
        return j + 1;
      }
      if c == 36 && self.cc(j + 1) == 123 {
        j = self.skip_braces(j + 2);
        continue;
      }
      j += 1;
    }
    n
  }

  fn skip_braces(&self, i: usize) -> usize {
    let n = self.s.len();
    let mut depth = 1i32;
    let mut j = i;
    while j < n {
      let c = self.cc(j);
      if c == 123 {
        depth += 1;
      } else if c == 125 {
        depth -= 1;
        if depth == 0 {
          return j + 1;
        }
      } else if c == 34 || c == 39 {
        j = self.skip_quoted(j, c, false);
        continue;
      } else if c == 96 {
        j = self.skip_template(j);
        continue;
      }
      j += 1;
    }
    n
  }

  fn stands_alone(&self, at: usize, end: usize) -> bool {
    let mut b = at;
    while b > 0 && at - b < 2 {
      let c = self.cc(b - 1);
      if c == 114 || c == 82 || c == 98 || c == 66 || c == 117 || c == 85 || c == 102 || c == 70 {
        b -= 1;
      } else {
        break;
      }
    }
    while b > 0 && (self.cc(b - 1) == 32 || self.cc(b - 1) == 9) {
      b -= 1;
    }
    if b > 0 && self.cc(b - 1) != 10 {
      return false;
    }
    let e = self.eol(end);
    let mut p = end;
    while p < e && matches!(self.cc(p), 32 | 9 | 13) {
      p += 1;
    }
    if p < e {
      return self.cc(p) == 35;
    }
    true
  }

  fn last_kind(&self) -> i32 {
    self.toks.last().map(|t| t.kind as i32).unwrap_or(-1)
  }

  fn last_text_is(&self, text: &str) -> bool {
    match self.toks.last() {
      Some(t) => {
        let len = (t.end - t.start) as usize;
        len == text.len() && self.is(t.start as usize, text)
      }
      None => false,
    }
  }

  fn last_token_text(&self, text: &str) -> bool {
    self.last_text_is(text)
  }

  fn run_with(&mut self, d: Dialect) {
    let n = self.s.len();
    if self.cc(0) == 0xfeff {
      self.i = 1;
    }
    if self.cc(self.i) == 35 && self.cc(self.i + 1) == 33 {
      self.i = self.eol(self.i);
    }
    while self.i < n {
      let c = self.cc(self.i);
      if c == 10 {
        self.ln += 1;
        self.i += 1;
        continue;
      }
      if c <= 32 || c == 0xa0 || c == 0xfeff || c == 0x2028 || c == 0x2029 || c == 0x3000 {
        self.i += 1;
        continue;
      }

      // Comments.
      if d.hash {
        if c == 35 {
          self.i = self.eol(self.i);
          continue;
        }
        if d.ruby && c == 61 && (self.i == 0 || self.cc(self.i - 1) == 10) && self.is(self.i, "=begin") {
          let e = self.index_of(self.i, &[10, 61, 101, 110, 100]);
          let end = match e {
            Some(at) => self.eol(at + 1),
            None => n,
          };
          self.ln += self.count_nl(self.i, end);
          self.i = end;
          continue;
        }
      } else if c == 47 {
        let c2 = self.cc(self.i + 1);
        if c2 == 47 {
          self.i = self.eol(self.i + 2);
          continue;
        }
        if c2 == 42 {
          let end = self.skip_block(self.i, d.nested);
          self.ln += self.count_nl(self.i, end);
          self.i = end;
          continue;
        }
      } else if d.hash_comment && c == 35 && self.cc(self.i + 1) != 91 {
        self.i = self.eol(self.i);
        continue;
      }

      // Strings.
      if c == 34 || c == 39 {
        if d.python && self.cc(self.i + 1) == c && self.cc(self.i + 2) == c {
          let needle = [c as u16, c as u16, c as u16];
          let close = self.index_of(self.i + 3, &needle);
          let end = close.map(|at| at + 3).unwrap_or(n);
          if self.stands_alone(self.i, end) {
            self.ln += self.count_nl(self.i, end);
            self.i = end;
          } else {
            self.lit(end);
          }
          continue;
        }
        if d.triple && c == 34 && self.cc(self.i + 1) == 34 && self.cc(self.i + 2) == 34 {
          let close = self.index_of(self.i + 3, &[34, 34, 34]);
          self.lit(close.map(|at| at + 3).unwrap_or(n));
          continue;
        }
        if d.rust && c == 39 {
          if self.cc(self.i + 1) == 92 {
            let e = self.index_of(self.i + 3, &[39]);
            if let Some(at) = e {
              if at > 0 && at - self.i <= 12 {
                self.lit(at + 1);
                continue;
              }
            }
          } else {
            // A run of three quotes is a character literal whose character is a quote, exactly as
            // JavaScript reads it (it does not special-case the quote here).
            let cp = self.code_point(self.i + 1).unwrap_or(0);
            let w = if cp > 0xffff { 2 } else { 1 };
            if self.cc(self.i + 1 + w) == 39 {
              self.lit(self.i + w + 2);
              continue;
            }
          }
          let mut j = self.i + 1;
          while j < n && is_ident_char(self.cc(j)) {
            j += 1;
          }
          let h = self.fnv(self.i, j);
          self.push(ID_ID, self.i, j, h);
          self.i = j;
          continue;
        }
        self.lit(self.skip_quoted(self.i, c, d.multiline && c == 34));
        continue;
      }
      if c == 96 {
        let e = self.index_of(self.i + 1, &[96]);
        let end = if d.template {
          self.skip_template(self.i)
        } else {
          e.map(|at| at + 1).unwrap_or(n)
        };
        self.lit(end);
        continue;
      }
      if c == 64 && d.verbatim && self.cc(self.i + 1) == 34 {
        let mut j = self.i + 2;
        while j < n {
          if self.cc(j) == 34 {
            if self.cc(j + 1) == 34 {
              j += 2;
              continue;
            }
            j += 1;
            break;
          }
          j += 1;
        }
        self.lit(j);
        continue;
      }

      // Numbers.
      if is_digit(c)
        || (c == 46
          && is_digit(self.cc(self.i + 1))
          && self.last_kind() != ID_ID as i32
          && self.last_kind() != LIT_ID as i32
          && !self.last_token_text(")")
          && !self.last_token_text("]"))
      {
        let hex = c == 48 && (self.cc(self.i + 1) | 32) == 120;
        let mut j = self.i + 1;
        while j < n {
          let cc = self.cc(j);
          if is_ident_char(cc) {
            j += 1;
          } else if cc == 46 && is_digit(self.cc(j + 1)) {
            j += 1;
          } else if (cc == 43 || cc == 45)
            && !hex
            && ((self.cc(j - 1) | 32) == 101 || (self.cc(j - 1) | 32) == 112)
          {
            j += 1;
          } else {
            break;
          }
        }
        self.lit(j);
        continue;
      }

      // Names, keywords, and the prefixes that sit against a quote.
      if is_ident_start(c)
        || (d.ruby
          && c == 64
          && (is_ident_start(self.cc(self.i + 1))
            || (self.cc(self.i + 1) == 64 && is_ident_start(self.cc(self.i + 2)))))
      {
        let mut j = self.i + 1;
        if d.ruby && c == 64 && self.cc(j) == 64 {
          j += 1;
        }
        while j < n && is_ident_char(self.cc(j)) {
          j += 1;
        }
        let word = &self.s[self.i..j];
        let next = self.cc(j);
        if d.python && j - self.i <= 2 && (next == 34 || next == 39) && py_string_prefix(word) {
          self.i = j;
          continue;
        }
        if d.rust && (word_equals(word, "r") || word_equals(word, "br")) && (next == 34 || next == 35) {
          let mut h = j;
          while self.cc(h) == 35 {
            h += 1;
          }
          if self.cc(h) == 34 {
            let mut needle = vec![34u16];
            needle.extend(std::iter::repeat(35u16).take(h - j));
            let close = self.index_of(h + 1, &needle);
            self.lit(close.map(|at| at + 1 + (h - j)).unwrap_or(n));
            continue;
          }
        }
        if d.cpp && next == 34 && cpp_raw_prefix(word) {
          let open = self.index_of(j + 1, &[40]);
          if let Some(open) = open {
            if open > 0 && open - j <= 17 {
              let mut needle = vec![41u16];
              needle.extend_from_slice(&self.s[j + 1..open]);
              needle.push(34);
              let close = self.index_of(open, &needle);
              self.lit(close.map(|at| at + (open - j) + 1).unwrap_or(n));
              continue;
            }
          }
        }
        let h = self.fnv(self.i, j);
        let kind = if self.is_keyword(d, word, h) { KW_ID } else { ID_ID };
        self.push(kind, self.i, j, h);
        self.i = j;
        continue;
      }

      // A regular expression literal, where one can start.
      if c == 47
        && d.regex
        && (self.last_kind() == -1
          || (self.last_kind() == OP_ID as i32 && !self.last_token_text("<"))
          || (self.last_kind() == KW_ID as i32 && self.last_token_regex_after())
          || (self.last_kind() == PUNCT_ID as i32
            && !self.last_token_text(")")
            && !self.last_token_text("]")
            && !self.last_token_text("}")))
      {
        let mut j = self.i + 1;
        let mut cls = false;
        let mut ok = false;
        while j < n {
          let cc = self.cc(j);
          if cc == 10 {
            break;
          }
          if cc == 92 {
            j += 2;
            continue;
          }
          if cc == 91 {
            cls = true;
          } else if cc == 93 {
            cls = false;
          } else if cc == 47 && !cls {
            ok = true;
            j += 1;
            break;
          }
          j += 1;
        }
        if ok {
          while j < n && {
            let x = self.cc(j);
            (65..=90).contains(&x) || (97..=122).contains(&x)
          } {
            j += 1;
          }
          self.lit(j);
          continue;
        }
      }

      // Operators and marks.
      let (len, op) = self.operator_at(self.i);
      let start = self.i;
      let h = self.fnv(start, start + len);
      let kind = if op { OP_ID } else { PUNCT_ID };
      self.push(kind, start, start + len, h);
      self.i += len;
    }
  }

  fn code_point(&self, at: usize) -> Option<u32> {
    let first = *self.s.get(at)? as u32;
    if (0xd800..=0xdbff).contains(&first) {
      if let Some(&second) = self.s.get(at + 1) {
        let second = second as u32;
        if (0xdc00..=0xdfff).contains(&second) {
          return Some(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
        }
      }
    }
    Some(first)
  }

  fn last_token_regex_after(&self) -> bool {
    const WORDS: &[&str] = &[
      "return", "typeof", "case", "delete", "void", "throw", "in", "of", "instanceof", "yield",
      "await", "else", "do", "new",
    ];
    match self.toks.last() {
      Some(_) => WORDS.iter().any(|w| self.last_text_is(w)),
      None => false,
    }
  }

  fn is_keyword(&self, d: Dialect, word: &[u16], hash: u32) -> bool {
    let table: &[(&str, u32)] = if d.python {
      PY_KW
    } else if d.ruby {
      RB_KW
    } else {
      C_KW
    };
    let mut lo = 0usize;
    let mut hi = table.len();
    while lo < hi {
      let mid = (lo + hi) / 2;
      if table[mid].1 < hash {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    let mut i = lo;
    while i < table.len() && table[i].1 == hash {
      if word_equals(word, table[i].0) {
        return true;
      }
      i += 1;
    }
    false
  }

  fn operator_at(&self, i: usize) -> (usize, bool) {
    // The same sets as OPS4, OPS3, OPS2, in the same order of preference.
    const OPS3: &[&str] = &[
      ">>>", "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??=", "...", "<=>", "..=", "//=",
    ];
    const OPS2: &[&str] = &[
      "=>", "->", "::", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=",
      "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "..", ":=", "|>", "<-", "=~", "!~",
      "//", "&.",
    ];
    if self.is(i, ">>>=") {
      return (4, true);
    }
    for op in OPS3 {
      if self.is(i, op) {
        return (op.len(), true);
      }
    }
    for op in OPS2 {
      if self.is(i, op) {
        return (op.len(), true);
      }
    }
    let c = self.cc(i);
    let struct_mark = matches!(c, 123 | 125 | 40 | 41 | 91 | 93 | 59 | 44);
    (1, !struct_mark)
  }
}

fn py_string_prefix(word: &[u16]) -> bool {
  if word.is_empty() || word.len() > 2 {
    return false;
  }
  word.iter().all(|&c| {
    matches!(
      c as u32,
      114 | 82 | 98 | 66 | 117 | 85 | 102 | 70
    )
  })
}

fn cpp_raw_prefix(word: &[u16]) -> bool {
  for candidate in ["R", "LR", "uR", "UR", "u8R"] {
    if word_equals(word, candidate) {
      return true;
    }
  }
  false
}

fn stand(hash: u32) -> u32 {
  if hash == ID_HASH || hash == LIT_HASH {
    hash ^ 1
  } else {
    hash
  }
}

fn token_is_import(toks: &[Tok], s: &[u16], a: usize, b: usize) -> bool {
  let text_at = |i: usize| -> &[u16] {
    let t = &toks[i];
    &s[t.start as usize..t.end as usize]
  };
  let equal = |i: usize, lit: &str| -> bool { word_equals(text_at(i), lit) };
  let t0 = text_at(a);
  let t1 = if a + 1 < toks.len() { text_at(a + 1) } else { &[] };
  let k1 = if a + 1 < toks.len() { toks[a + 1].kind } else { 255 };
  if word_equals(t0, "import") && word_equals(t1, "(") {
    return a + 2 == b;
  }
  if ["import", "package", "require", "require_relative"]
    .iter()
    .any(|w| word_equals(t0, w))
  {
    return !word_equals(t1, "(") || word_equals(t0, "require");
  }
  if ["use", "using"].iter().any(|w| word_equals(t0, w)) {
    return k1 == ID_ID || k1 == KW_ID;
  }
  if word_equals(t0, "from") {
    for i in a + 1..b {
      if equal(i, "import") {
        return true;
      }
    }
    return false;
  }
  if word_equals(t0, "export") {
    return word_equals(t1, "*")
      || word_equals(t1, "{")
      || (word_equals(t1, "type") && a + 2 < toks.len() && equal(a + 2, "{"));
  }
  if word_equals(t0, "#") {
    return ["include", "import", "pragma"]
      .iter()
      .any(|w| word_equals(t1, w));
  }
  if ["const", "let", "var", "final"]
    .iter()
    .any(|w| word_equals(t0, w))
  {
    for i in a + 1..b.saturating_sub(2) {
      if equal(i, "require") && equal(i + 1, "(") && toks[i + 2].kind == LIT_ID {
        return b - a <= 16;
      }
    }
  }
  false
}

/// The number of stream tokens written, or `usize::MAX` when the dialect is unknown.
fn stream_from_tokens(toks: &[Tok], s: &[u16], out_kind: &mut [u8], out_line: &mut [u32], out_raw: &mut [u32]) -> usize {
  let n = toks.len();
  let mut drop = vec![0u8; n];
  let mut i = 0usize;
  while i < n {
    let ln = toks[i].line;
    let mut j = i;
    while j < n && toks[j].line == ln {
      j += 1;
    }
    if token_is_import(toks, s, i, j) {
      let mut depth: i32 = 0;
      let mut end = j;
      let mut a = i;
      let mut lines = 0usize;
      loop {
        for t in a..end {
          let text = &s[toks[t].start as usize..toks[t].end as usize];
          let is_open = word_equals(text, "(") || word_equals(text, "[") || word_equals(text, "{");
          let is_close = word_equals(text, ")") || word_equals(text, "]") || word_equals(text, "}");
          if is_open {
            depth += 1;
          } else if is_close {
            depth -= 1;
          }
        }
        if depth <= 0 || end >= n || lines > 200 {
          break;
        }
        a = end;
        let l2 = toks[end].line;
        while end < n && toks[end].line == l2 {
          end += 1;
        }
        lines += 1;
      }
      for slot in drop.iter_mut().take(end).skip(i) {
        *slot = 1;
      }
      i = end;
      continue;
    }
    i = j;
  }
  let mut written = 0usize;
  for (idx, t) in toks.iter().enumerate() {
    if drop[idx] != 0 {
      continue;
    }
    if written >= out_kind.len() || written >= out_line.len() || written >= out_raw.len() {
      break;
    }
    out_kind[written] = t.kind;
    out_line[written] = t.line;
    out_raw[written] = if t.kind == ID_ID || t.kind == LIT_ID {
      t.hash
    } else {
      stand(t.hash)
    };
    written += 1;
  }
  written
}

/// Reads UTF-16 source and writes the `streamOf` arrays. `dialect` is the index in the built-in
/// `DIALECTS` table. Returns the number of tokens written (never more than `len`).
#[no_mangle]
pub extern "C" fn stream_utf16(
  ptr: *const u16,
  len: usize,
  dialect: u32,
  out_kind: *mut u8,
  out_line: *mut u32,
  out_raw: *mut u32,
) -> usize {
  let Some(d) = dialect_of(dialect) else {
    return usize::MAX;
  };
  if ptr.is_null() || len == 0 {
    return 0;
  }
  if out_kind.is_null() || out_line.is_null() || out_raw.is_null() {
    return 0;
  }
  let src = unsafe { std::slice::from_raw_parts(ptr, len) };
  let mut scanner = Scanner::new(src);
  scanner.run_with(d);
  let toks = scanner.toks;
  let kind = unsafe { std::slice::from_raw_parts_mut(out_kind, len) };
  let line = unsafe { std::slice::from_raw_parts_mut(out_line, len) };
  let raw = unsafe { std::slice::from_raw_parts_mut(out_raw, len) };
  stream_from_tokens(&toks, src, kind, line, raw)
}

// ── Keyword tables, sorted by FNV-1a hash (the same hash `scan` stores) ────────────────────────

const C_KW: &[(&str, u32)] = &[
  ("false", 184981848u32),
  ("nil", 228849900u32),
  ("while", 231090382u32),
  ("func", 243156999u32),
  ("import", 288002260u32),
  ("final", 362463927u32),
  ("defer", 436337467u32),
  ("instanceof", 439074547u32),
  ("protected", 508850813u32),
  ("throws", 664949460u32),
  ("new", 681154065u32),
  ("guard", 735142254u32),
  ("inout", 826935266u32),
  ("if", 959999494u32),
  ("in", 1094220446u32),
  ("lateinit", 1096062175u32),
  ("catch", 1116268876u32),
  ("void", 1219850847u32),
  ("true", 1303515621u32),
  ("is", 1312329493u32),
  ("let", 1349190650u32),
  ("use", 1469170932u32),
  ("pub", 1534231524u32),
  ("virtual", 1570143932u32),
  ("as", 1579491469u32),
  ("debugger", 1612397662u32),
  ("do", 1646057492u32),
  ("private", 1657474316u32),
  ("fn", 1663232469u32),
  ("self", 1683726967u32),
  ("const", 1716507092u32),
  ("delete", 1740784714u32),
  ("of", 1765031016u32),
  ("using", 1775113223u32),
  ("yield", 1821831854u32),
  ("trait", 1851088043u32),
  ("null", 1996966820u32),
  ("throw", 2054714927u32),
  ("when", 2138539289u32),
  ("fallthrough", 2150923017u32),
  ("enum", 2171383808u32),
  ("interface", 2229948720u32),
  ("return", 2246981567u32),
  ("var", 2317739966u32),
  ("abstract", 2325638003u32),
  ("extern", 2424823223u32),
  ("package", 2436574203u32),
  ("struct", 2462236192u32),
  ("default", 2470140894u32),
  ("switch", 2480955249u32),
  ("volatile", 2497774445u32),
  ("typeof", 2593171616u32),
  ("case", 2602907825u32),
  ("undefined", 2606869827u32),
  ("finally", 2618047400u32),
  ("implements", 2635014687u32),
  ("extends", 2642794062u32),
  ("function", 2664841801u32),
  ("async", 2717370895u32),
  ("impl", 2718217911u32),
  ("unsafe", 2819722039u32),
  ("fun", 2832955486u32),
  ("class", 2872970239u32),
  ("try", 2887626766u32),
  ("chan", 2890664297u32),
  ("for", 2901640080u32),
  ("continue", 2977070660u32),
  ("typealias", 3054093999u32),
  ("foreach", 3076491097u32),
  ("else", 3183434736u32),
  ("override", 3300482109u32),
  ("def", 3310976652u32),
  ("break", 3378807160u32),
  ("sealed", 3386378657u32),
  ("namespace", 3402529440u32),
  ("public", 3432027008u32),
  ("readonly", 3456888823u32),
  ("static", 3532702267u32),
  ("mut", 3548694457u32),
  ("this", 3660305025u32),
  ("await", 3691757453u32),
  ("fileprivate", 3700893806u32),
  ("goto", 4121104358u32),
  ("super", 4152230356u32),
  ("export", 4211608755u32),
  ("protocol", 4213704117u32),
];
const PY_KW: &[(&str, u32)] = &[
  ("with", 206241385u32),
  ("while", 231090382u32),
  ("and", 254395046u32),
  ("import", 288002260u32),
  ("global", 503252654u32),
  ("not", 699505802u32),
  ("None", 810547195u32),
  ("except", 950914032u32),
  ("if", 959999494u32),
  ("in", 1094220446u32),
  ("is", 1312329493u32),
  ("or", 1563699588u32),
  ("as", 1579491469u32),
  ("raise", 1593437475u32),
  ("yield", 1821831854u32),
  ("pass", 2071622424u32),
  ("lambda", 2131063274u32),
  ("return", 2246981567u32),
  ("from", 2513272949u32),
  ("False", 2541049336u32),
  ("finally", 2618047400u32),
  ("async", 2717370895u32),
  ("assert", 2774883451u32),
  ("class", 2872970239u32),
  ("try", 2887626766u32),
  ("for", 2901640080u32),
  ("continue", 2977070660u32),
  ("else", 3183434736u32),
  ("elif", 3232090307u32),
  ("def", 3310976652u32),
  ("break", 3378807160u32),
  ("True", 3453902341u32),
  ("del", 3478752842u32),
  ("nonlocal", 3657957831u32),
  ("await", 3691757453u32),
];
const RB_KW: &[(&str, u32)] = &[
  ("defined?", 173390855u32),
  ("false", 184981848u32),
  ("nil", 228849900u32),
  ("while", 231090382u32),
  ("and", 254395046u32),
  ("not", 699505802u32),
  ("if", 959999494u32),
  ("in", 1094220446u32),
  ("elsif", 1247494710u32),
  ("true", 1303515621u32),
  ("ensure", 1517993847u32),
  ("next", 1555467752u32),
  ("or", 1563699588u32),
  ("do", 1646057492u32),
  ("self", 1683726967u32),
  ("begin", 1748273790u32),
  ("end", 1787721130u32),
  ("yield", 1821831854u32),
  ("undef", 1964579665u32),
  ("alias", 2099675479u32),
  ("when", 2138539289u32),
  ("return", 2246981567u32),
  ("case", 2602907825u32),
  ("unless", 2827997891u32),
  ("class", 2872970239u32),
  ("for", 2901640080u32),
  ("until", 3132432719u32),
  ("else", 3183434736u32),
  ("def", 3310976652u32),
  ("break", 3378807160u32),
  ("module", 3617558685u32),
  ("retry", 3665406649u32),
  ("rescue", 3756763532u32),
  ("then", 3844270454u32),
  ("redo", 4091976137u32),
  ("super", 4152230356u32),
];

#[cfg(test)]
mod tests {
  use super::*;

  fn run(src: &str, id: u32) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
    let codes: Vec<u16> = src.encode_utf16().collect();
    let len = codes.len();
    let mut kind = vec![0u8; len];
    let mut line = vec![0u32; len];
    let mut raw = vec![0u32; len];
    let n = stream_utf16(codes.as_ptr(), len, id, kind.as_mut_ptr(), line.as_mut_ptr(), raw.as_mut_ptr());
    assert_ne!(n, usize::MAX, "known dialect");
    kind.truncate(n);
    line.truncate(n);
    raw.truncate(n);
    (kind, raw, line)
  }

  #[test]
  fn js_stream_matches_the_reference_vectors() {
    let src = "import { a } from \"./a\";\nconst x = 1; // hi\nconst r = /ab+/g;\nconst t = `x${y}`;\n";
    let (kind, raw, line) = run(src, 0);
    assert_eq!(kind, vec![2, 3, 1, 4, 0, 2, 3, 1, 4, 0, 2, 3, 1, 4, 0]);
    assert_eq!(
      raw,
      vec![
        1716507092, 4245442695, 940354920, 873244444, 1041020634, 1716507092, 4144776981,
        940354920, 4017466448, 1041020634, 1716507092, 4044111267, 940354920, 3381749982,
        1041020634
      ]
    );
    assert_eq!(line, vec![2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4]);
  }

  #[test]
  fn python_stream_matches_the_reference_vectors() {
    let src = "import os\n\ndef f(a):\n    \"\"\"doc\"\"\"\n    return a + 1\n";
    let (kind, raw, line) = run(src, 11);
    assert_eq!(kind, vec![2, 3, 0, 3, 0, 1, 2, 3, 1, 4]);
    assert_eq!(
      raw,
      vec![
        3310976652, 3809224601, 755801111, 3826002220, 739023492, 1057798253, 2246981567,
        3826002220, 772578730, 873244444
      ]
    );
    assert_eq!(line, vec![3, 3, 3, 3, 3, 3, 5, 5, 5, 5]);
  }

  #[test]
  fn go_rust_cpp_and_c_sharp_streams_match_the_reference_vectors() {
    let go = "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tx := `raw\nstring`\n}\n";
    let (kind, raw, line) = run(go, 3);
    assert_eq!(kind, vec![2, 3, 0, 0, 0, 3, 1, 4, 0]);
    assert_eq!(
      raw,
      vec![243156999, 3935363592, 755801111, 739023492, 4262220314, 4245442695, 2433099248, 966207838, 4161554600]
    );
    assert_eq!(line, vec![5, 5, 5, 5, 5, 6, 6, 6, 8]);

    let rs = "use std::fmt;\n\nfn main() {\n    let r = r#\"raw\"#;\n    let c = 'a';\n    let s = \"multi\nline\";\n}\n";
    let (kind, raw, line) = run(rs, 4);
    assert_eq!(kind, vec![2, 3, 0, 0, 0, 2, 3, 1, 4, 0, 2, 3, 1, 4, 0, 2, 3, 1, 4, 0, 0]);
    assert_eq!(raw[0], 1663232469);
    assert_eq!(raw[raw.len() - 1], 4161554600);
    assert_eq!(line, vec![3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 8]);

    let cpp = "#include <string>\nint main() {\n  const char* s = R\"x(raw)x\";\n  return 0;\n}\n";
    let (kind, _raw, line) = run(cpp, 10);
    assert_eq!(kind, vec![3, 3, 0, 0, 0, 2, 3, 1, 3, 1, 4, 0, 2, 4, 0, 0]);
    assert_eq!(line, vec![2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 5]);

    let cs = "using System;\nclass A {\n  string s = @\"a\"\"b\";\n}\n";
    let (kind, _raw, line) = run(cs, 2);
    assert_eq!(kind, vec![2, 3, 0, 3, 3, 1, 4, 0, 0]);
    assert_eq!(line, vec![2, 2, 2, 3, 3, 3, 3, 3, 4]);
  }

  #[test]
  fn empty_and_unknown_dialects_are_total() {
    let empty = run("", 0);
    assert_eq!(empty.0.len(), 0);
    let codes: Vec<u16> = "let x = 1;".encode_utf16().collect();
    let mut kind = vec![0u8; codes.len()];
    let mut line = vec![0u32; codes.len()];
    let mut raw = vec![0u32; codes.len()];
    assert_eq!(
      stream_utf16(codes.as_ptr(), codes.len(), 99, kind.as_mut_ptr(), line.as_mut_ptr(), raw.as_mut_ptr()),
      usize::MAX
    );
  }
}
