//! Line views for `mutantsIn`, ported from `lex`/`lexLines` in shared/mutate.ts.
//!
//! `mutantsIn` spends most of its time in the character classifier (`lex`) and in building one
//! "code view" string per line, character by character. This port does both in Rust and returns
//! the views as one UTF-16 buffer plus one bad-line flag per line; JavaScript only slices the
//! buffer into strings.
//!
//! It is deliberately conservative: any non-ASCII identifier character sends the whole file back
//! to the JavaScript lexer, because JS matches `\p{L}`/`\p{N}` and Rust's standard library does
//! not expose Unicode general categories. Comments and string contents may hold any character.

/// Character classes in the JavaScript `kind` array: code, string-like, comment.
const CODE: u8 = 0;
const STR: u8 = 1;
const COMMENT: u8 = 2;

/// The same `STR` marker as shared/mutate.ts.
const STR_MARK: u16 = 2;
/// `lastSig === ""` in JavaScript; NUL is a legal code unit so it cannot be the sentinel.
const NO_SIG: u32 = 0xffff_ffff;

/// Language ids: js, py, go, rs, c (the C family).
fn lang_of(id: u32) -> Option<u32> {
  if id <= 4 {
    Some(id)
  } else {
    None
  }
}

struct Frame {
  expr: bool,
  depth: u32,
}

struct Lexer<'a> {
  s: &'a [u16],
  kind: Vec<u8>,
  bad: Vec<usize>,
  cross: Vec<usize>,
  stack: Vec<Frame>,
  last_sig: u32,
  last_word: (usize, usize),
  i: usize,
  unsafe_cpp: bool,
}

impl<'a> Lexer<'a> {
  fn new(s: &'a [u16]) -> Self {
    Lexer {
      s,
      kind: vec![CODE; s.len()],
      bad: Vec::new(),
      cross: Vec::new(),
      stack: Vec::new(),
      last_sig: NO_SIG,
      last_word: (0, 0),
      i: 0,
      unsafe_cpp: false,
    }
  }

  fn n(&self) -> usize {
    self.s.len()
  }

  fn cc(&self, at: usize) -> u32 {
    self.s.get(at).map(|&c| c as u32).unwrap_or(0xffff_ffff)
  }

  fn fill(&mut self, a: usize, b: usize, k: u8) {
    let kk = if self.stack.is_empty() { k } else { STR };
    let end = b.min(self.n());
    for p in a..end {
      self.kind[p] = kk;
      if self.s[p] == 10 {
        self.cross.push(p);
      }
    }
  }

  fn eol(&self, from: usize) -> usize {
    let mut i = from;
    while i < self.n() {
      if self.s[i] == 10 {
        return i;
      }
      i += 1;
    }
    self.n()
  }

  fn starts_with(&self, at: usize, text: &str) -> bool {
    let bytes = text.as_bytes();
    at + bytes.len() <= self.n() && bytes.iter().zip(self.s[at..at + bytes.len()].iter()).all(|(b, &c)| c as u32 == *b as u32)
  }

  fn quoted(&mut self, start: usize, delim: u32, multi: bool) -> usize {
    let n = self.n();
    let mut p = start + 1;
    while p < n {
      let ch = self.cc(p);
      if ch == 92 {
        p += 2;
        continue;
      }
      if ch == delim {
        return p + 1;
      }
      if ch == 10 && !multi {
        self.bad.push(start);
        return p;
      }
      p += 1;
    }
    self.bad.push(start);
    n
  }

  fn until(&mut self, start: usize, from: usize, closer: &[u16]) -> usize {
    match index_of(self.s, from, closer) {
      Some(e) => e + closer.len(),
      None => {
        self.bad.push(start);
        self.n()
      }
    }
  }

  fn triple(&mut self, start: usize, q: u16) -> usize {
    let n = self.n();
    let mut p = start + 3;
    while p < n {
      if self.s[p] == 92 {
        p += 2;
      } else if self.cc(p) == q as u32 && self.cc(p + 1) == q as u32 && self.cc(p + 2) == q as u32 {
        return p + 3;
      } else {
        p += 1;
      }
    }
    self.bad.push(start);
    n
  }

  fn block_end(&mut self, start: usize, id: u32) -> usize {
    if id == 3 {
      let n = self.n();
      let mut depth = 0i32;
      let mut p = start;
      while p < n {
        if self.cc(p) == 47 && self.cc(p + 1) == 42 {
          depth += 1;
          p += 2;
        } else if self.cc(p) == 42 && self.cc(p + 1) == 47 {
          depth -= 1;
          p += 2;
          if depth == 0 {
            return p;
          }
        } else {
          p += 1;
        }
      }
      self.bad.push(start);
      return n;
    }
    self.until(start, start + 2, &[42, 47])
  }

  fn regex_end(&mut self, start: usize) -> usize {
    let n = self.n();
    let mut p = start + 1;
    let mut in_class = false;
    while p < n {
      let ch = self.cc(p);
      if ch == 92 {
        p += 2;
      } else if ch == 10 {
        self.bad.push(start);
        return p;
      } else if ch == 91 {
        in_class = true;
        p += 1;
      } else if ch == 93 {
        in_class = false;
        p += 1;
      } else if ch == 47 && !in_class {
        p += 1;
        while p < n && is_ascii_alpha(self.cc(p)) {
          p += 1;
        }
        return p;
      } else {
        p += 1;
      }
    }
    self.bad.push(start);
    n
  }

  fn operand(&mut self) {
    self.last_sig = 34;
    self.last_word = (0, 0);
  }

  fn word_end(&self, start: usize) -> Option<usize> {
    // The first code unit is ASCII (the caller checked). A non-ASCII code unit inside the word
    // would need \p{L}/\p{N}; hand the file to JavaScript rather than guess.
    let n = self.n();
    let mut j = start + 1;
    while j < n {
      let c = self.cc(j);
      if c > 127 {
        return None;
      }
      if is_ascii_alnum(c) || c == 95 || c == 36 {
        j += 1;
      } else {
        break;
      }
    }
    Some(j)
  }

  fn num_len(&self, i: usize) -> usize {
    let n = self.n();
    let at = |k: usize| self.cc(k);
    if at(i) == 48 {
      let p = at(i + 1) | 32;
      if p == 120 {
        let mut j = i + 2;
        while j < n && (is_hex(at(j)) || at(j) == 95) {
          j += 1;
        }
        if j > i + 2 {
          return self.num_suffix(j) - i;
        }
      } else if p == 98 {
        let mut j = i + 2;
        while j < n && (matches!(at(j), 48 | 49 | 95)) {
          j += 1;
        }
        if j > i + 2 {
          return self.num_suffix(j) - i;
        }
      } else if p == 111 {
        let mut j = i + 2;
        while j < n && ((48..=55).contains(&at(j)) || at(j) == 95) {
          j += 1;
        }
        if j > i + 2 {
          return self.num_suffix(j) - i;
        }
      }
    }
    let mut j = i + 1;
    while j < n && (is_digit(at(j)) || at(j) == 95) {
      j += 1;
    }
    if at(j) == 46 && is_digit(at(j + 1)) {
      j += 2;
      while j < n && (is_digit(at(j)) || at(j) == 95) {
        j += 1;
      }
    }
    if (at(j) | 32) == 101 {
      let mut k = j + 1;
      if at(k) == 43 || at(k) == 45 {
        k += 1;
      }
      if is_digit(at(k)) {
        k += 1;
        while k < n && is_digit(at(k)) {
          k += 1;
        }
        j = k;
      }
    }
    self.num_suffix(j) - i
  }

  fn num_suffix(&self, from: usize) -> usize {
    let n = self.n();
    let mut j = from;
    while j < n {
      let c = self.cc(j);
      if is_ascii_alpha(c) || c == 95 {
        j += 1;
      } else {
        break;
      }
    }
    j
  }

  fn run(&mut self, id: u32) -> bool {
    let n = self.n();
    while self.i < n {
      let c = self.cc(self.i);
      let in_template_text = self.stack.last().map(|f| !f.expr).unwrap_or(false);

      // The text of a JS template literal.
      if in_template_text {
        if c == 92 {
          self.fill(self.i, self.i + 2, STR);
          self.i += 2;
        } else if c == 96 {
          self.kind[self.i] = STR;
          self.stack.pop();
          self.operand();
          self.i += 1;
        } else if c == 36 && self.cc(self.i + 1) == 123 {
          self.fill(self.i, self.i + 2, STR);
          self.stack.push(Frame { expr: true, depth: 0 });
          self.i += 2;
        } else {
          self.kind[self.i] = STR;
          if c == 10 {
            self.cross.push(self.i);
          }
          self.i += 1;
        }
        continue;
      }

      if c == 10 {
        if !self.stack.is_empty() {
          self.cross.push(self.i);
        }
        self.i += 1;
        continue;
      }
      if c == 32 || c == 9 || c == 13 {
        self.i += 1;
        continue;
      }

      // Comments.
      if id == 1 {
        if c == 35 {
          let e = self.eol(self.i);
          self.fill(self.i, e, COMMENT);
          self.i = e;
          continue;
        }
      } else {
        if c == 47 && self.cc(self.i + 1) == 47 {
          let e = self.eol(self.i);
          self.fill(self.i, e, COMMENT);
          self.i = e;
          continue;
        }
        if c == 47 && self.cc(self.i + 1) == 42 {
          let e = self.block_end(self.i, id);
          self.fill(self.i, e, COMMENT);
          self.i = e;
          continue;
        }
        if id == 0 && c == 35 && self.i == 0 && self.cc(1) == 33 {
          let e = self.eol(self.i);
          self.fill(self.i, e, COMMENT);
          self.i = e;
          continue;
        }
        // A preprocessor line: neither code to break nor safe to read.
        if id == 4 && c == 35 {
          let mut line_start = self.i;
          while line_start > 0 && self.s[line_start - 1] != 10 {
            line_start -= 1;
          }
          let mut only_space = true;
          for p in line_start..self.i {
            if !matches!(self.cc(p), 32 | 9) {
              only_space = false;
              break;
            }
          }
          if only_space {
            let e = self.eol(self.i);
            self.bad.push(self.i);
            self.fill(self.i, e, COMMENT);
            self.i = e;
            continue;
          }
        }
      }

      // C# strings with a prefix: verbatim (@"…") can span lines and doubles its quotes,
      // interpolated ($"…") can nest quotes inside its braces. Read as strings, and the line they
      // are on is left alone.
      if id == 4 && (c == 64 || c == 36) {
        let mut p = self.i;
        while self.cc(p) == 64 || self.cc(p) == 36 {
          p += 1;
        }
        if self.cc(p) == 34 && p - self.i <= 2 {
          self.bad.push(self.i);
          let mut e;
          let mut verbatim = false;
          for q in self.i..p {
            if self.cc(q) == 64 {
              verbatim = true;
            }
          }
          if verbatim {
            e = p + 1;
            while e < n && !(self.cc(e) == 34 && self.cc(e + 1) != 34) {
              e += if self.cc(e) == 34 { 2 } else { 1 };
            }
            e = (e + 1).min(n);
          } else {
            e = self.quoted(p, 34, false);
          }
          self.fill(self.i, e, STR);
          self.operand();
          self.i = e;
          continue;
        }
      }

      // Strings and the like.
      if c == 34 || c == 39 || c == 96 {
        let mut e: i64 = -1;
        if id == 0 {
          if c == 96 {
            self.stack.push(Frame { expr: false, depth: 0 });
            self.kind[self.i] = STR;
            self.i += 1;
            continue;
          }
          e = self.quoted(self.i, c, false) as i64;
        } else if id == 1 {
          if self.cc(self.i + 1) == c && self.cc(self.i + 2) == c {
            e = self.triple(self.i, c as u16) as i64;
          } else if c == 96 {
            e = -1;
          } else {
            e = self.quoted(self.i, c, false) as i64;
          }
        } else if id == 2 {
          if c == 96 {
            e = self.until(self.i, self.i + 1, &[96]) as i64;
          } else {
            e = self.quoted(self.i, c, false) as i64;
          }
        } else if id == 3 {
          if c == 34 {
            e = self.quoted(self.i, c, true) as i64;
          } else if c == 39 {
            // A char literal, or a lifetime ('a), which is ordinary punctuation here.
            if self.cc(self.i + 1) == 92 {
              if let Some(close) = index_of(self.s, self.i + 3, &[39]) {
                if close > 0 && close - self.i <= 12 {
                  e = (close + 1) as i64;
                }
              }
            } else {
              let cp = self.code_point(self.i + 1);
              if cp != 39 && cp != 10 {
                let len = if cp > 0xffff { 2 } else { 1 };
                if self.cc(self.i + 1 + len) == 39 {
                  e = (self.i + 2 + len) as i64;
                }
              }
            }
          }
        } else {
          // The C family: text blocks (""") span lines; a doubtful ' or backtick leaves the
          // line alone.
          if c == 34 && self.starts_with(self.i, "\"\"\"") {
            e = self.until(self.i, self.i + 3, &[34, 34, 34]) as i64;
          } else if c == 96 {
            self.bad.push(self.i);
          } else {
            e = self.quoted(self.i, c, false) as i64;
          }
        }
        if e > self.i as i64 {
          self.fill(self.i, e as usize, STR);
          self.operand();
          self.i = e as usize;
          continue;
        }
        if c == 96 {
          self.bad.push(self.i);
          self.i += 1;
          continue;
        }
      }

      // A `/` in JS and TS: a regex literal or a division, by what came before it.
      if id == 0 && c == 47 {
        let regex;
        if self.last_sig == NO_SIG {
          regex = true;
        } else if is_word_code(self.last_sig) {
          regex = keyword_regex_after(self.s, self.last_word);
        } else if self.last_sig == 41 || self.last_sig == 93 || self.last_sig == 34 {
          regex = false;
        } else if self.last_sig == 125 {
          self.bad.push(self.i);
          regex = false;
        } else {
          regex = true;
        }
        if regex {
          let e = self.regex_end(self.i);
          self.fill(self.i, e, STR);
          self.operand();
          self.i = e;
          continue;
        }
      }

      // Words.
      if c > 127 {
        // `\p{L}`/`\p{N}` lives only in the JavaScript lexer.
        return false;
      }
      if is_ascii_alpha(c) || c == 95 || c == 36 {
        let Some(end) = self.word_end(self.i) else {
          return false;
        };
        let word = &self.s[self.i..end];
        if id == 3
          && (word_equals(word, "r") || word_equals(word, "br") || word_equals(word, "cr"))
          && (self.cc(end) == 34 || self.cc(end) == 35)
        {
          let mut p = end;
          while self.cc(p) == 35 {
            p += 1;
          }
          if self.cc(p) == 34 {
            let mut closer = vec![34u16];
            closer.extend(std::iter::repeat(35u16).take(p - end));
            let end2 = self.until(self.i, p + 1, &closer);
            self.fill(self.i, end2, STR);
            self.operand();
            self.i = end2;
            continue;
          }
        }
        if id == 3 && word_equals(word, "b") && self.cc(end) == 39 {
          let end2 = self.quoted(end, 39, false);
          self.fill(self.i, end2, STR);
          self.operand();
          self.i = end2;
          continue;
        }
        if id == 4 && word.last().map(|&x| x as u32 == 82).unwrap_or(false) && self.cc(end) == 34 {
          let open = index_of(self.s, end + 1, &[40]);
          let mut bad_delim = open.is_none();
          if let Some(at) = open {
            if at <= end {
              bad_delim = true;
            } else if at - end - 1 > 16
              || self.s[end + 1..at]
                .iter()
                .any(|&x| matches!(x as u32, 32 | 40 | 41 | 92 | 34))
            {
              bad_delim = true;
            }
          }
          if bad_delim {
            self.unsafe_cpp = true;
          } else {
            let at = open.unwrap();
            let mut closer = vec![41u16];
            closer.extend_from_slice(&self.s[end + 1..at]);
            closer.push(34);
            let end2 = self.until(self.i, at + 1, &closer);
            self.bad.push(self.i);
            self.fill(self.i, end2, STR);
            self.operand();
            self.i = end2;
            continue;
          }
        }
        if !self.stack.is_empty() {
          self.fill(self.i, end, STR);
        }
        self.last_word = (self.i, end);
        self.last_sig = self.s[end - 1] as u32;
        self.i = end;
        continue;
      }
      if is_digit(c) {
        let len = self.num_len(self.i);
        if !self.stack.is_empty() {
          self.fill(self.i, self.i + len, STR);
        }
        self.last_word = (0, 0);
        self.last_sig = 48;
        self.i += len;
        continue;
      }

      // Anything else is one character of code (or of a `${ }` inside a template).
      if !self.stack.is_empty() {
        self.kind[self.i] = STR;
        let top = self.stack.last_mut().unwrap();
        if c == 123 {
          top.depth += 1;
        } else if c == 125 {
          if top.depth == 0 {
            self.stack.pop();
          } else {
            top.depth -= 1;
          }
        }
      }
      self.last_sig = c;
      self.last_word = (0, 0);
      self.i += 1;
    }
    true
  }

  fn code_point(&self, at: usize) -> u32 {
    let first = self.cc(at);
    if (0xd800..=0xdbff).contains(&first) {
      let second = self.cc(at + 1);
      if (0xdc00..=0xdfff).contains(&second) {
        return 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
      }
    }
    first
  }
}

fn keyword_regex_after(s: &[u16], word: (usize, usize)) -> bool {
  const WORDS: &[&str] = &[
    "return", "typeof", "case", "in", "of", "instanceof", "new", "delete", "void", "throw",
    "yield", "await", "else", "do",
  ];
  let text = &s[word.0..word.1];
  WORDS.iter().any(|w| word_equals(text, w))
}

fn is_digit(c: u32) -> bool {
  (48..=57).contains(&c)
}
fn is_hex(c: u32) -> bool {
  is_digit(c) || (65..=70).contains(&c) || (97..=102).contains(&c)
}
fn is_ascii_alpha(c: u32) -> bool {
  (65..=90).contains(&c) || (97..=122).contains(&c)
}
fn is_ascii_alnum(c: u32) -> bool {
  is_ascii_alpha(c) || is_digit(c)
}
fn is_word_code(c: u32) -> bool {
  is_ascii_alnum(c) || c == 95 || c == 36
}
fn word_equals(word: &[u16], text: &str) -> bool {
  word.len() == text.len() && text.bytes().zip(word.iter()).all(|(b, &c)| c as u32 == b as u32)
}

fn index_of(s: &[u16], from: usize, needle: &[u16]) -> Option<usize> {
  if needle.is_empty() {
    return Some(from.min(s.len()));
  }
  let mut i = from;
  while i + needle.len() <= s.len() {
    if s[i..i + needle.len()] == *needle {
      return Some(i);
    }
    i += 1;
  }
  None
}

/// The number of lines written, or -1 when the file must go through the JavaScript lexer.
/// `out_views` holds one UTF-16 view per line, concatenated (the total is at most `len`).
/// `out_bad` holds one flag per line (at most `len + 1` lines).
#[no_mangle]
pub extern "C" fn mutate_lex_views_utf16(
  ptr: *const u16,
  len: usize,
  lang: u32,
  out_views: *mut u16,
  out_bad: *mut u8,
) -> i32 {
  let Some(id) = lang_of(lang) else {
    return -1;
  };
  if ptr.is_null() || out_views.is_null() || out_bad.is_null() {
    return -1;
  }
  let src = unsafe { std::slice::from_raw_parts(ptr, len) };
  let mut lexer = Lexer::new(src);
  if !lexer.run(id) || lexer.unsafe_cpp {
    return -1;
  }

  // The line starts, as `content.split("\n")` would find them.
  let mut starts: Vec<usize> = Vec::with_capacity(16);
  starts.push(0);
  for (i, &c) in src.iter().enumerate() {
    if c == 10 {
      starts.push(i + 1);
    }
  }
  let lines = starts.len();
  if lines > len + 1 {
    return -1;
  }

  let line_of = |offset: usize| -> usize {
    let mut lo = 0usize;
    let mut hi = starts.len() - 1;
    while lo < hi {
      let mid = (lo + hi + 1) / 2;
      if starts[mid] <= offset {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    lo
  };

  let mut flagged = vec![0u8; lines];
  for &offset in &lexer.bad {
    let at = line_of(offset);
    if at < lines {
      flagged[at] = 1;
    }
  }
  for &offset in &lexer.cross {
    let at = line_of(offset) + 1;
    if at < lines {
      flagged[at] = 1;
    }
  }

  let views = unsafe { std::slice::from_raw_parts_mut(out_views, len) };
  let bad = unsafe { std::slice::from_raw_parts_mut(out_bad, lines) };
  let mut written = 0usize;
  for k in 0..lines {
    let start = starts[k];
    let end = if k + 1 < lines { starts[k + 1] - 1 } else { len };
    let text = &src[start..end];
    for (p, &c) in text.iter().enumerate() {
      let kind = lexer.kind[start + p];
      let out = if kind == CODE {
        c
      } else if kind == STR {
        STR_MARK
      } else {
        32
      };
      if written < views.len() {
        views[written] = out;
        written += 1;
      }
    }
    // A backslash that continues a statement onto the next line.
    let bare_end = if text.last() == Some(&13) { text.len() - 1 } else { text.len() };
    let bare = &text[..bare_end];
    if (id == 1 || id == 4) && bare.last() == Some(&92) {
      let at = bare.len() - 1;
      if lexer.kind[start + at] == CODE {
        flagged[k] = 1;
        if k + 1 < lines {
          flagged[k + 1] = 1;
        }
      }
    }
  }
  bad.copy_from_slice(&flagged);
  lines as i32
}

#[cfg(test)]
mod tests {
  use super::*;

  fn views(src: &str, id: u32) -> Option<(Vec<u16>, Vec<u8>)> {
    let codes: Vec<u16> = src.encode_utf16().collect();
    let len = codes.len();
    let mut out = vec![0u16; len];
    let mut bad = vec![0u8; len + 1];
    let n = mutate_lex_views_utf16(codes.as_ptr(), len, id, out.as_mut_ptr(), bad.as_mut_ptr());
    if n < 0 {
      return None;
    }
    let lines = n as usize;
    out.truncate(len - (lines - 1));
    bad.truncate(lines);
    Some((out, bad))
  }

  #[test]
  fn strings_and_comments_become_the_code_view() {
    let (view, bad) = views("let a = \"hi\"; // note\nlet b = 1;\n", 0).unwrap();
    assert_eq!(bad, vec![0, 0, 0]);
    assert_eq!(view[8..12], [STR_MARK, STR_MARK, STR_MARK, STR_MARK]);
    assert_eq!(view[12], 59); // ';'
    assert_eq!(view[13], 32);
    assert!(view[14..21].iter().all(|&c| c == 32), "the comment is blank");
    assert_eq!(view[21..31], "let b = 1;".encode_utf16().collect::<Vec<_>>()[..]);
  }

  #[test]
  fn unterminated_strings_and_multiline_templates_are_flagged() {
    let (_, bad) = views("const a = \"oops\nnext\n", 0).unwrap();
    assert_eq!(bad[0], 1, "an unterminated string leaves its line alone");

    let (_, bad) = views("const t = `a\nb${x}c`;\n", 0).unwrap();
    assert_eq!(bad[1], 1, "a line that begins inside a template is left alone");
  }

  #[test]
  fn raw_strings_lifetimes_and_preprocessor_lines_match_the_reference() {
    let (view, bad) = views("fn main() {\n  let s = r#\"x\"#;\n  let c = '\\n';\n}\n", 3).unwrap();
    assert_eq!(bad, vec![0, 0, 0, 0, 0]);
    // The raw string, from `r` through `"#`, is string-like in the view.
    let line = "  let s = r#\"x\"#;".encode_utf16().collect::<Vec<_>>();
    let start = "fn main() {\n".len();
    let got: Vec<u16> = view[start..start + line.len()].to_vec();
    assert_eq!(got[10], STR_MARK);
    assert_eq!(got[14], STR_MARK);
    assert_eq!(got[15], 59);

    let (_, bad) = views("#include <stdio.h>\nint main() { return 0; }\n", 4).unwrap();
    assert_eq!(bad[0], 1, "a C preprocessor line is not mutated");
  }

  #[test]
  fn a_non_ascii_identifier_bails_out_but_a_non_ascii_comment_does_not() {
    assert!(views("let café = 1;\n", 0).is_none(), "Unicode identifiers go to JavaScript");
    let (view, bad) = views("let a = 1; // café\n", 0).unwrap();
    assert_eq!(bad, vec![0, 0]);
    assert!(view.ends_with(&"// café".encode_utf16().map(|_| 32).collect::<Vec<_>>()[..]));
  }
}
