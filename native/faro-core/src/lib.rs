//! `faro-core`: Faro's dependency-free WASM accelerator.
//!
//! The daemon has a handful of hot, pure loops that do not need a model or the network: the
//! offline token estimate (shared/token-pack.ts), the k-gram fingerprints used by "written twice"
//! (shared/twice.ts), the streaming tokenizer behind `streamOf`, the fingerprint pass behind
//! `Corpus.addStream`, and the line lexer behind `mutantsIn` (shared/mutate.ts). This crate ports
//! them to Rust over linear memory so a `.wasm` can run them without copying UTF-8 or allocating
//! one JavaScript object per token.
//!
//! The ABI is deliberately plain C and uses `u16` / `u32` pointers and lengths:
//!
//! * `faro_alloc(bytes) -> ptr` and `faro_dealloc(ptr, bytes)` allocate work buffers.
//! * `estimate_tokens_utf16(ptr, len, kind) -> u32` reads the same UTF-16 code units JavaScript
//!   sees (`String#length`, `charCodeAt`) and returns the rounded token estimate. `kind` is
//!   0 = English prose, 1 = code, 2 = JSON, 3 = Spanish prose.
//! * `kgrams_u32(ptr, len, out_ptr) -> count` writes the same rolling hashes as
//!   `shared/twice.ts:kgrams` (`K = 25`, `B = 16777619`, Murmur3 finaliser).
//! * `winnow_u32(ptr, len, w, out_ptr) -> count` writes the same kept k-gram indices as
//!   `shared/twice.ts:winnow` (monotonic queue, rightmost minimum on ties).
//! * `stream_utf16(ptr, len, dialect, out_kind, out_line, out_raw) -> count` runs the same
//!   scanner and import-dropping pass as `shared/twice.ts:streamOf` for one built-in dialect.
//! * `corpus_fingerprints_u32(raw, len, kind, w, out_hash, out_tok) -> count` normalises,
//!   hashes and winnows in one pass, the work `Corpus.addStream` used to do in three arrays.
//! * `mutate_lex_views_utf16(ptr, len, lang, out_views, out_bad) -> lines` returns one code view
//!   per line plus a bad-line flag, the output of `shared/mutate.ts:lexLines`.
//! * `tokenize_syntax_utf8(lang, ptr, len, out_ptr, out_cap) -> u32s` colours UTF-8 code for a diff
//!   (syntax.rs): `(byte_start, byte_end, class)` triplets covering the input, written up to
//!   `out_cap` `u32`s. It replaces Shiki on the daemon (1.27).
//!
//! Every function is total: null or zero-length inputs are handled without panicking, malformed
//! calls return 0 (or, for the explicit-outcome helpers, an out-of-range count the wrapper turns
//! into a JavaScript fallback), and none of them panic on a malformed call. The unit tests pin the
//! JavaScript reference vectors so a native `cargo test` catches drift before the module is
//! cross-compiled.

use std::alloc::{alloc, dealloc, Layout};

mod fingerprint;
mod mutate;
mod stream;
mod syntax;

/// Work buffers are aligned for both `u16` strings and `u32` fingerprints.
const ALLOC_ALIGN: usize = 16;

// ── The token estimator, ported from shared/token-pack.ts ─────────────────────────────────────

/// One pass reads at most this much; longer text is scaled from its head, exactly as JavaScript does.
const MAX_ESTIMATE_CHARS: usize = 1_000_000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum EstimateKind {
  Prose,
  Code,
  Json,
}

fn estimate_kind(kind: u32) -> (EstimateKind, bool) {
  match kind {
    1 => (EstimateKind::Code, false),
    2 => (EstimateKind::Json, false),
    3 => (EstimateKind::Prose, true),
    _ => (EstimateKind::Prose, false),
  }
}

fn is_space_code(code: u32) -> bool {
  code == 9
    || code == 10
    || code == 11
    || code == 12
    || code == 13
    || code == 32
    || code == 160
    || code == 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code == 0x2028
    || code == 0x2029
    || code == 0x202f
    || code == 0x205f
    || code == 0x3000
    || code == 0xfeff
}

fn is_newline_code(code: u32) -> bool {
  code == 10 || code == 13 || code == 0x2028 || code == 0x2029
}

fn is_punct_code(code: u32) -> bool {
  if (33..=47).contains(&code)
    || (58..=64).contains(&code)
    || (91..=96).contains(&code)
    || (123..=126).contains(&code)
  {
    return true;
  }
  if code == 161 || code == 171 || code == 187 || code == 191 || code == 215 || code == 247 {
    return true;
  }
  if code >= 0x2000 && code <= 0x206f && !is_space_code(code) {
    return true;
  }
  if code >= 0x2e00 && code <= 0x2e7f {
    return true;
  }
  if code >= 0x3001 && code <= 0x303f {
    return true;
  }
  if (0xd800..=0xdfff).contains(&code) {
    // a surrogate, paired or lone
    return true;
  }
  if (code >= 0xff01 && code <= 0xff0f)
    || (code >= 0xff1a && code <= 0xff20)
    || (code >= 0xff3b && code <= 0xff40)
    || (code >= 0xff5b && code <= 0xff65)
  {
    return true;
  }
  code >= 0x1f000
}

fn is_word_code(code: u32) -> bool {
  if code == 95 {
    return true;
  }
  if code >= 48 && code <= 57 {
    return true;
  }
  if code >= 65 && code <= 90 {
    return true;
  }
  if code >= 97 && code <= 122 {
    return true;
  }
  if code < 128 {
    return false;
  }
  if is_space_code(code) || is_punct_code(code) {
    return false;
  }
  true
}

fn word_cost(
  len: u32,
  camel: u32,
  digits: u32,
  underscores: u32,
  kind: EstimateKind,
  spanish: bool,
) -> f64 {
  let n = len as f64;
  let mut cost = match kind {
    EstimateKind::Code => {
      1.0 + (n - 6.0).max(0.0) * 0.08 + camel as f64 * 0.12 + underscores as f64 * 0.1
    }
    EstimateKind::Json => 1.0 + (n - 6.0).max(0.0) * 0.08,
    EstimateKind::Prose => {
      let mut value = 1.0 + (n - 3.0).max(0.0) * 0.075;
      if spanish && len >= 4 {
        value += 0.18;
      }
      value
    }
  };
  if kind == EstimateKind::Code && digits >= 4 {
    cost += (digits as f64 - 3.0) * 0.25;
  } else if kind == EstimateKind::Json && digits >= 4 {
    cost += (digits as f64 - 3.0) * 0.2;
  }
  // A long unbroken run (base64, a minified blob) tokenizes by pieces, not by word length.
  if len > 20 {
    cost += (n - 20.0) * 0.18;
  }
  cost
}

#[derive(Default)]
struct Scan {
  words: u32,
  word_cost: f64,
  punct_runs: u32,
  space_runs: u32,
  newlines: u32,
  non_ascii: u32,
  in_word: bool,
  word_len: u32,
  camel: u32,
  digits: u32,
  underscores: u32,
  prev_lower: bool,
  in_punct: bool,
  in_space: bool,
}

impl Scan {
  fn end_word(&mut self, kind: EstimateKind, spanish: bool) {
    if !self.in_word {
      return;
    }
    self.words += 1;
    self.word_cost += word_cost(
      self.word_len,
      self.camel,
      self.digits,
      self.underscores,
      kind,
      spanish,
    );
    self.in_word = false;
    self.word_len = 0;
    self.camel = 0;
    self.digits = 0;
    self.underscores = 0;
    self.prev_lower = false;
  }
}

fn scan(codes: &[u16], kind: EstimateKind, spanish: bool) -> Scan {
  let mut state = Scan::default();
  let mut i = 0usize;
  while i < codes.len() {
    let mut code = codes[i] as u32;
    // A surrogate pair is one symbol: count it as punctuation rather than as two word letters. A lone
    // surrogate counts the same, so completing it later never lowers the count (invariant O2).
    if (0xd800..=0xdfff).contains(&code) {
      state.end_word(kind, spanish);
      state.in_space = false;
      if !state.in_punct {
        state.punct_runs += 1;
      }
      state.in_punct = true;
      state.non_ascii += 1;
      let paired = code <= 0xdbff
        && i + 1 < codes.len()
        && (0xdc00..=0xdfff).contains(&(codes[i + 1] as u32));
      i += if paired { 2 } else { 1 };
      continue;
    }
    if is_space_code(code) {
      state.end_word(kind, spanish);
      state.in_punct = false;
      if is_newline_code(code) {
        state.newlines += 1;
        if code == 13 && i + 1 < codes.len() && codes[i + 1] as u32 == 10 {
          i += 1;
        }
      } else if !state.in_space {
        state.space_runs += 1;
      }
      state.in_space = true;
      i += 1;
      continue;
    }
    if is_word_code(code) {
      if !state.in_word {
        state.in_word = true;
        state.word_len = 0;
        state.camel = 0;
        state.digits = 0;
        state.underscores = 0;
        state.prev_lower = false;
      }
      state.word_len += 1;
      if code >= 48 && code <= 57 {
        state.digits += 1;
      }
      if code == 95 {
        state.underscores += 1;
      }
      if code >= 65 && code <= 90 && state.prev_lower {
        state.camel += 1;
      }
      state.prev_lower = code >= 97 && code <= 122;
      if code >= 128 {
        state.non_ascii += 1;
      }
      state.in_punct = false;
      state.in_space = false;
      i += 1;
      continue;
    }
    if !is_punct_code(code) {
      // A control character or an unclassified symbol: one token at most, never a thousands-long word.
      code = 1;
    }
    state.end_word(kind, spanish);
    state.in_space = false;
    if !state.in_punct {
      state.punct_runs += 1;
    }
    state.in_punct = true;
    if code >= 128 {
      state.non_ascii += 1;
    }
    i += 1;
  }
  state.end_word(kind, spanish);
  state
}

fn tokens_of(codes: &[u16], kind_code: u32) -> u32 {
  if codes.is_empty() {
    return 0;
  }
  let sample = if codes.len() > MAX_ESTIMATE_CHARS {
    &codes[..MAX_ESTIMATE_CHARS]
  } else {
    codes
  };
  let (kind, spanish) = estimate_kind(kind_code);
  let scan = scan(sample, kind, spanish);
  let mut tokens = match kind {
    EstimateKind::Code => scan.word_cost + scan.punct_runs as f64 + scan.newlines as f64 * 0.2,
    EstimateKind::Json => {
      scan.word_cost
        + scan.punct_runs as f64
        + scan.newlines as f64 * 0.35
        + scan.space_runs as f64 * 0.35
    }
    EstimateKind::Prose => {
      let mut value = scan.word_cost
        + scan.punct_runs as f64 * 0.35
        + scan.newlines as f64 * 0.4
        + scan.space_runs as f64 * 0.05
        + scan.non_ascii as f64 * 0.12;
      // A short Spanish sentence has less common vocabulary, which the tokenizers split more.
      if spanish && sample.len() < 200 {
        value += scan.words as f64 * 0.18;
      }
      value
    }
  };
  if codes.len() > sample.len() {
    tokens *= codes.len() as f64 / sample.len() as f64;
  }
  let rounded = tokens.max(0.0).round();
  // "!!!" has no words but is still a token; whitespace alone is not.
  if rounded == 0.0 && (scan.words > 0 || scan.punct_runs > 0) {
    1
  } else if rounded >= u32::MAX as f64 {
    u32::MAX
  } else {
    rounded as u32
  }
}

// ── Fingerprints, ported from shared/twice.ts ─────────────────────────────────────────────────

/// Fingerprints are k-grams of this many tokens.
const K: usize = 25;
/// The rolling polynomial base.
const B: u32 = 16_777_619;

fn mix(mut h: u32) -> u32 {
  h ^= h >> 16;
  h = h.wrapping_mul(0x85eb_ca6b);
  h ^= h >> 13;
  h = h.wrapping_mul(0xc2b2_ae35);
  h ^= h >> 16;
  h
}

fn kgrams_into(words: &[u32], out: &mut [u32]) -> usize {
  if words.len() < K {
    return 0;
  }
  let count = words.len() - K + 1;
  debug_assert!(out.len() >= count);
  let mut bk: u32 = 1;
  for _ in 0..(K - 1) {
    bk = bk.wrapping_mul(B);
  }
  let mut h: u32 = 0;
  for word in words.iter().take(K) {
    h = h.wrapping_mul(B).wrapping_add(*word);
  }
  out[0] = mix(h);
  for i in K..words.len() {
    h = h
      .wrapping_sub(words[i - K].wrapping_mul(bk))
      .wrapping_mul(B)
      .wrapping_add(words[i]);
    out[i - K + 1] = mix(h);
  }
  count
}

fn winnow_into(hashes: &[u32], w: u32, out: &mut [u32]) -> usize {
  let n = hashes.len();
  if n == 0 || w == 0 || out.is_empty() {
    return 0;
  }
  let width = w as usize;
  if n < width {
    let mut best = 0usize;
    for i in 1..n {
      if hashes[i] <= hashes[best] {
        best = i;
      }
    }
    out[0] = best as u32;
    return 1;
  }
  // A queue of candidates whose hashes rise from front to back.
  let mut queue = vec![0u32; n];
  let mut head = 0usize;
  let mut tail = 0usize;
  let mut last = u32::MAX;
  let mut written = 0usize;
  for i in 0..n {
    while tail > head && hashes[queue[tail - 1] as usize] >= hashes[i] {
      tail -= 1;
    }
    queue[tail] = i as u32;
    tail += 1;
    if (queue[head] as u64) + (width as u64) <= i as u64 {
      head += 1;
    }
    if i + 1 >= width {
      let pick = queue[head];
      if pick != last {
        out[written] = pick;
        written += 1;
        last = pick;
      }
    }
  }
  written
}

// ── Linear-memory ABI ─────────────────────────────────────────────────────────────────────────

/// Allocates `bytes` bytes, aligned for `u16` and `u32` views. Returns null on failure.
/// A zero-byte request returns a non-null dangling pointer; the matching dealloc is a no-op.
#[no_mangle]
pub extern "C" fn faro_alloc(bytes: usize) -> *mut u8 {
  if bytes == 0 {
    return std::ptr::NonNull::<u8>::dangling().as_ptr();
  }
  match Layout::from_size_align(bytes, ALLOC_ALIGN) {
    Ok(layout) => unsafe { alloc(layout) },
    Err(_) => std::ptr::null_mut(),
  }
}

/// Frees a pointer produced by [`faro_alloc`] with the same byte length.
#[no_mangle]
pub extern "C" fn faro_dealloc(ptr: *mut u8, bytes: usize) {
  if ptr.is_null() || bytes == 0 {
    return;
  }
  if let Ok(layout) = Layout::from_size_align(bytes, ALLOC_ALIGN) {
    unsafe { dealloc(ptr, layout) };
  }
}

/// Estimates tokens from UTF-16 code units. `kind`: 0 prose (English), 1 code, 2 JSON, 3 prose (Spanish).
#[no_mangle]
pub extern "C" fn estimate_tokens_utf16(ptr: *const u16, len: usize, kind: u32) -> u32 {
  if ptr.is_null() || len == 0 {
    return 0;
  }
  let codes = unsafe { std::slice::from_raw_parts(ptr, len) };
  tokens_of(codes, kind)
}

/// Writes one rolling hash per k-gram. The caller provides room for `len - K + 1` values.
#[no_mangle]
pub extern "C" fn kgrams_u32(ptr: *const u32, len: usize, out_ptr: *mut u32) -> usize {
  if ptr.is_null() || out_ptr.is_null() || len < K {
    return 0;
  }
  let count = len - K + 1;
  let words = unsafe { std::slice::from_raw_parts(ptr, len) };
  let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, count) };
  kgrams_into(words, out)
}

/// Writes the winnowed k-gram indices. The caller provides room for at most `len` values.
#[no_mangle]
pub extern "C" fn winnow_u32(ptr: *const u32, len: usize, w: u32, out_ptr: *mut u32) -> usize {
  if ptr.is_null() || out_ptr.is_null() || len == 0 || w == 0 {
    return 0;
  }
  let hashes = unsafe { std::slice::from_raw_parts(ptr, len) };
  let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, len) };
  winnow_into(hashes, w, out)
}

/// Syntax colours for UTF-8 code in language `lang_id` (shared/syntax-contracts.ts order).
/// Writes at most `out_cap / 3` spans of `(byte_start, byte_end, class)` and returns how many
/// `u32`s it wrote (a multiple of 3). Room for `3 * len` always suffices; with less, the last span
/// ends before `len`, which the host reads as "no answer". Null or empty input writes nothing.
#[no_mangle]
pub extern "C" fn tokenize_syntax_utf8(lang_id: u32, ptr: *const u8, len: usize, out_ptr: *mut u32, out_cap: usize) -> usize {
  if ptr.is_null() || out_ptr.is_null() || len == 0 || out_cap < 3 {
    return 0;
  }
  let src = unsafe { std::slice::from_raw_parts(ptr, len) };
  let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, out_cap - out_cap % 3) };
  syntax::tokenize_into(lang_id, src, out)
}

// ── Unit tests: the JavaScript reference vectors ─────────────────────────────────────────────

#[cfg(test)]
mod tests {
  use super::*;

  fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
  }

  #[test]
  fn estimates_match_the_javascript_reference() {
    assert_eq!(tokens_of(&utf16(""), 0), 0);
    assert_eq!(tokens_of(&utf16("   \n\t "), 0), 0);
    assert_eq!(tokens_of(&utf16("!!!"), 0), 1);
    assert_eq!(
      tokens_of(&utf16("The quick brown fox jumps over the lazy dog."), 0),
      10
    );
    assert_eq!(
      tokens_of(
        &utf16("El rápido zorro marrón salta sobre el perro perezoso."),
        3
      ),
      14
    );
    assert_eq!(
      tokens_of(
        &utf16("const x = fooBar(1, 2);\nfunction getUserById(id: string): User | null {\n  return users.find((u) => u.id === id) ?? null;\n}\n"),
        1
      ),
      40
    );
    assert_eq!(
      tokens_of(
        &utf16("{\"name\":\"Ada\",\"age\":36,\"tags\":[\"math\",\"code\"]}"),
        2
      ),
      15
    );
    assert_eq!(tokens_of(&utf16("a\r\nb\r\n😀"), 0), 3);
  }

  #[test]
  fn lone_surrogates_count_as_punctuation_and_completion_never_drops() {
    assert!(is_punct_code(0xd83d));
    assert!(is_punct_code(0xde00));
    assert!(!is_word_code(0xd83d));
    assert!(!is_word_code(0xde00));
    for kind in 0..=3u32 {
      let high = tokens_of(&[0xd83d], kind);
      let low = tokens_of(&[0xde00], kind);
      let pair = tokens_of(&[0xd83d, 0xde00], kind);
      assert_eq!(high, 1, "lone high surrogate, kind {kind}");
      assert_eq!(low, 1, "lone low surrogate, kind {kind}");
      assert_eq!(pair, high, "a completed pair is the same one symbol, kind {kind}");
      let open = tokens_of(&[0x5b, 0xd800], kind);
      let done = tokens_of(&[0x5b, 0xd800, 0xdc00], kind);
      assert!(done >= open, "completing a lone high surrogate dropped: {open} -> {done}, kind {kind}");
      let word = tokens_of(&[0x61, 0xd83d], kind);
      let word_done = tokens_of(&[0x61, 0xd83d, 0xde00], kind);
      assert!(word_done >= word, "kind {kind}");
    }
  }

  #[test]
  fn estimate_scales_from_the_head_past_the_cap() {
    let short = "word ".repeat(20);
    let long = "word ".repeat(200_100); // 1,000,500 UTF-16 units, past the 1M cap
    let small = tokens_of(&utf16(&short), 0);
    let scaled = tokens_of(&utf16(&long), 0);
    assert!(small > 0);
    assert!(scaled > 0);
    assert!(scaled < 1_000_000);
    assert!(scaled > small);
  }

  #[test]
  fn kgrams_match_the_reference_vectors() {
    let one: Vec<u32> = (1..=25).collect();
    let mut out = vec![0u32; 1];
    assert_eq!(kgrams_into(&one, &mut out), 1);
    assert_eq!(out, vec![673_097_665]);

    let many: Vec<u32> = (0..29).map(|i| i * 7 + 3).collect();
    let mut out = vec![0u32; 5];
    assert_eq!(kgrams_into(&many, &mut out), 5);
    assert_eq!(
      out,
      vec![1_641_171_735, 3_948_446_954, 2_241_677_408, 3_661_830_362, 1_759_293_534]
    );

    let mut short = vec![0u32; 4];
    assert_eq!(kgrams_into(&one[..24], &mut short), 0);
  }

  #[test]
  fn kgrams_rolling_hash_equals_each_direct_window() {
    let words: Vec<u32> = (0..200u32)
      .map(|i| i.wrapping_mul(2_654_435_761).wrapping_add(17))
      .collect();
    let count = words.len() - K + 1;
    let mut all = vec![0u32; count];
    assert_eq!(kgrams_into(&words, &mut all), count);
    for at in [0usize, 1, 17, 40, count - 1] {
      let mut direct = vec![0u32; 1];
      assert_eq!(kgrams_into(&words[at..at + K], &mut direct), 1);
      assert_eq!(all[at], direct[0], "k-gram at {at}");
    }
  }

  #[test]
  fn winnow_matches_the_paper_and_the_rightmost_tie() {
    let hashes = [
      77u32, 74, 42, 17, 98, 50, 17, 98, 8, 88, 67, 39, 77, 74, 42, 17, 98,
    ];
    let mut out = [0u32; 17];
    let n = winnow_into(&hashes, 4, &mut out);
    assert_eq!(&out[..n], &[3, 6, 8, 11, 15]);

    let small = [5u32, 3, 9];
    let mut out = [0u32; 3];
    assert_eq!(winnow_into(&small, 4, &mut out), 1);
    assert_eq!(out[0], 1, "fewer than a window keeps the rightmost smallest");

    let ties = [4u32, 4, 4, 4, 4, 4];
    let mut out = [0u32; 6];
    let n = winnow_into(&ties, 4, &mut out);
    assert_eq!(&out[..n], &[3, 4, 5], "rightmost among equals, each kept once");

    let mut out = [0u32; 4];
    assert_eq!(winnow_into(&[], 4, &mut out), 0);
    assert_eq!(winnow_into(&ties, 0, &mut out), 0);
  }

  #[test]
  fn winnow_with_a_window_of_one_keeps_every_index() {
    let hashes = [9u32, 3, 7, 3, 1];
    let mut out = [0u32; 5];
    let n = winnow_into(&hashes, 1, &mut out);
    assert_eq!(&out[..n], &[0, 1, 2, 3, 4]);
  }
}
