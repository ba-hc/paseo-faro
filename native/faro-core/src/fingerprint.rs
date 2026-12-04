//! Fingerprint extraction for `Corpus.addStream`, ported from `normStream`, `kgrams` and
//! `winnow` in shared/twice.ts.
//!
//! `Corpus.addStream` used to allocate a normalised token array, then a k-gram array, then a
//! winnowed index array, and copy every one of them. This port computes the normal form and the
//! rolling k-gram hash on the fly, feeds a monotonic queue and writes only the surviving
//! fingerprints: two arrays instead of four, no allocation per file on the JavaScript heap.

/// Fingerprints are k-grams of this many tokens (`K` in shared/twice.ts).
const K: usize = 25;
/// The rolling polynomial base (`B`).
const B: u32 = 16_777_619;
/// The default winnow window (`W`).
const W: usize = 4;
/// The placeholders `normOf` uses for names and literals.
const ID_HASH: u32 = 0x9e37_79b1;
const LIT_HASH: u32 = 0x85eb_ca6b;

const ID: u8 = 3;
const LIT: u8 = 4;

fn mix(mut h: u32) -> u32 {
  h ^= h >> 16;
  h = h.wrapping_mul(0x85eb_ca6b);
  h ^= h >> 13;
  h = h.wrapping_mul(0xc2b2_ae35);
  h ^= h >> 16;
  h
}

fn norm(raw: u32, kind: u8) -> u32 {
  if kind == ID {
    ID_HASH
  } else if kind == LIT {
    LIT_HASH
  } else {
    raw
  }
}

fn fingerprints_into(
  raw: &[u32],
  kind: &[u8],
  w: usize,
  out_hash: &mut [u32],
  out_tok: &mut [u32],
) -> usize {
  let n = raw.len().min(kind.len());
  if n < K || w == 0 || out_hash.is_empty() || out_tok.is_empty() {
    return 0;
  }
  let m = n - K + 1;
  let mut bk: u32 = 1;
  for _ in 0..(K - 1) {
    bk = bk.wrapping_mul(B);
  }
  let mut h: u32 = 0;
  for i in 0..K {
    h = h.wrapping_mul(B).wrapping_add(norm(raw[i], kind[i]));
  }

  // Fewer k-grams than a window: winnow keeps the rightmost smallest, as the paper does.
  if m < w {
    let mut best = 0usize;
    let mut best_hash = mix(h);
    let mut cur = h;
    for i in 1..m {
      let out = norm(raw[i - 1], kind[i - 1]);
      cur = cur
        .wrapping_sub(out.wrapping_mul(bk))
        .wrapping_mul(B)
        .wrapping_add(norm(raw[i + K - 1], kind[i + K - 1]));
      let hv = mix(cur);
      if hv <= best_hash {
        best = i;
        best_hash = hv;
      }
    }
    out_hash[0] = best_hash;
    out_tok[0] = best as u32;
    return 1;
  }

  // A queue of candidates whose hashes rise from front to back. Values before `head` are the
  // ones the window has already passed. Two parallel vectors keep each candidate's index and
  // hash together, so a kept fingerprint needs no second lookup.
  let mut q_idx: Vec<u32> = Vec::with_capacity(m);
  let mut q_hash: Vec<u32> = Vec::with_capacity(m);
  let mut head = 0usize;
  let mut last = u32::MAX;
  let mut written = 0usize;

  for i in 0..m {
    if i > 0 {
      let out = norm(raw[i - 1], kind[i - 1]);
      h = h
        .wrapping_sub(out.wrapping_mul(bk))
        .wrapping_mul(B)
        .wrapping_add(norm(raw[i + K - 1], kind[i + K - 1]));
    }
    let hv = mix(h);
    while q_idx.len() > head && q_hash[q_idx.len() - 1] >= hv {
      q_idx.pop();
      q_hash.pop();
    }
    q_idx.push(i as u32);
    q_hash.push(hv);
    if (q_idx[head] as i64) <= i as i64 - w as i64 {
      head += 1;
    }
    if i + 1 >= w {
      let pick = q_idx[head];
      if pick != last {
        if written >= out_hash.len() || written >= out_tok.len() {
          break;
        }
        out_hash[written] = q_hash[head];
        out_tok[written] = pick;
        written += 1;
        last = pick;
      }
    }
  }
  written
}

/// Writes the fingerprints of one stream: `out_hash[i]` is the k-gram hash, `out_tok[i]` the
/// token it starts at (relative to the stream). `w` is the winnow window. Returns the count.
#[no_mangle]
pub extern "C" fn corpus_fingerprints_u32(
  raw_ptr: *const u32,
  len: usize,
  kind_ptr: *const u8,
  w: u32,
  out_hash: *mut u32,
  out_tok: *mut u32,
) -> usize {
  if raw_ptr.is_null() || kind_ptr.is_null() || out_hash.is_null() || out_tok.is_null() || len < K {
    return 0;
  }
  let raw = unsafe { std::slice::from_raw_parts(raw_ptr, len) };
  let kind = unsafe { std::slice::from_raw_parts(kind_ptr, len) };
  let out_hash = unsafe { std::slice::from_raw_parts_mut(out_hash, len) };
  let out_tok = unsafe { std::slice::from_raw_parts_mut(out_tok, len) };
  fingerprints_into(raw, kind, w as usize, out_hash, out_tok)
}

/// The default window, exported so the TypeScript wrapper and tests share one number.
#[no_mangle]
pub extern "C" fn corpus_winnow_window() -> u32 {
  W as u32
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn fingerprints_match_the_javascript_reference() {
    let mut state: u32 = 42;
    let mut raw = vec![0u32; 80];
    let mut kind = vec![0u8; 80];
    for i in 0..80 {
      state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
      raw[i] = state;
      kind[i] = [0u8, 1, 2, 3, 4][i % 5];
    }
    let mut hash = vec![0u32; 80];
    let mut tok = vec![0u32; 80];
    let n = fingerprints_into(&raw, &kind, W, &mut hash, &mut tok);
    assert_eq!(
      tok[..n].to_vec(),
      vec![1, 5, 7, 9, 13, 15, 16, 18, 21, 23, 25, 26, 27, 28, 32, 35, 37, 38, 39, 43, 45, 47, 49, 53, 55]
    );
    assert_eq!(
      hash[..n].to_vec(),
      vec![
        356658603, 1485587812, 1063483107, 1038544741, 1413200618, 590335771, 1053272156,
        2886170198, 454673907, 230414436, 52290945, 805777602, 1317461797, 1600130370,
        2100352824, 1237311266, 763906489, 503282874, 73861955, 527306353, 279162813,
        150038856, 675186555, 1790060555, 1182363597
      ]
    );
  }

  #[test]
  fn short_streams_and_unknown_windows_are_total() {
    let raw = vec![7u32; K - 1];
    let kind = vec![0u8; K - 1];
    let mut hash = vec![0u32; 8];
    let mut tok = vec![0u32; 8];
    assert_eq!(fingerprints_into(&raw, &kind, W, &mut hash, &mut tok), 0);
    let raw = vec![7u32; K];
    let kind = vec![0u8; K];
    assert_eq!(fingerprints_into(&raw, &kind, 0, &mut hash, &mut tok), 0);
    // One k-gram is fewer than a window: winnow keeps its rightmost smallest.
    assert_eq!(fingerprints_into(&raw, &kind, W, &mut hash, &mut tok), 1);
    assert_eq!(tok[0], 0);
  }
}
