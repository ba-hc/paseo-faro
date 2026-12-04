// A small seeded property-test runner with no dependencies: generators, forAll with shrinking toward
// smaller inputs, and a failure message that names the seed to replay (FARO_PROP_SEED=<n>).
import assert from "node:assert/strict";

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A generator draws a value from `r` at a size, and lists smaller candidates of a value. */
const gen = (draw, shrink = () => []) => ({ draw, shrink });

export const g = {
  int: (min = -1000, max = 1000) =>
    gen(
      (r) => min + Math.floor(r() * (max - min + 1)),
      (v) => [...new Set([min <= 0 && 0 <= max ? 0 : min, Math.trunc(v / 2), v - Math.sign(v)])].filter((x) => x !== v && x >= min && x <= max),
    ),
  nat: (max = 1000) => g.int(0, max),
  bool: () => gen((r) => r() < 0.5, (v) => (v ? [false] : [])),
  oneOf: (...values) => gen((r) => values[Math.floor(r() * values.length)], (v) => (values.indexOf(v) > 0 ? [values[0]] : [])),
  constant: (v) => gen(() => v),
  string: (alphabet = "abcxyz019 -_./\\\n\té\u{1F600}", maxLen = 24) =>
    gen(
      (r, size = maxLen) => {
        const chars = [...alphabet];
        const n = Math.floor(r() * (Math.min(size, maxLen) + 1));
        let s = "";
        for (let i = 0; i < n; i++) s += chars[Math.floor(r() * chars.length)];
        return s;
      },
      (v) => (v.length ? [v.slice(0, Math.floor(v.length / 2)), v.slice(1), v.slice(0, -1)] : []),
    ),
  array: (item, maxLen = 12) =>
    gen(
      (r, size = maxLen) => {
        const n = Math.floor(r() * (Math.min(size, maxLen) + 1));
        return Array.from({ length: n }, () => item.draw(r, size));
      },
      (v) => {
        if (!v.length) return [];
        const out = [v.slice(0, Math.floor(v.length / 2)), v.slice(1), v.slice(0, -1)];
        for (let i = 0; i < v.length && out.length < 24; i++) for (const s of item.shrink(v[i])) out.push(v.map((x, j) => (j === i ? s : x)));
        return out;
      },
    ),
  record: (shape) =>
    gen(
      (r, size) => Object.fromEntries(Object.entries(shape).map(([k, gk]) => [k, gk.draw(r, size)])),
      (v) => {
        const out = [];
        for (const [k, gk] of Object.entries(shape)) for (const s of gk.shrink(v[k])) out.push({ ...v, [k]: s });
        return out;
      },
    ),
  tuple: (...items) =>
    gen(
      (r, size) => items.map((it) => it.draw(r, size)),
      (v) => {
        const out = [];
        items.forEach((it, i) => it.shrink(v[i]).forEach((s) => out.push(v.map((x, j) => (j === i ? s : x)))));
        return out;
      },
    ),
  map: (base, f) => gen((r, size) => f(base.draw(r, size)), () => []),
};

/**
 * Runs `prop(value)` on `runs` generated values; `prop` throws or returns false to fail. On failure,
 * shrinks to a smaller counterexample and throws with the seed and the value.
 */
export function forAll(name, generator, prop, { runs = 200, seed } = {}) {
  const base = seed ?? (process.env.FARO_PROP_SEED ? Number(process.env.FARO_PROP_SEED) : (Date.now() ^ 0x5f3759df) >>> 0);
  const holds = (v) => {
    try {
      return prop(v) !== false;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < runs; i++) {
    const r = rng(base + i);
    const size = 1 + Math.floor((i / runs) * 24);
    let value = generator.draw(r, size);
    if (holds(value)) continue;
    for (let steps = 0; steps < 500; steps++) {
      const smaller = generator.shrink(value).find((c) => !holds(c));
      if (smaller === undefined) break;
      value = smaller;
    }
    let why = "";
    try {
      prop(value);
    } catch (error) {
      why = `: ${error?.message ?? error}`;
    }
    assert.fail(`property "${name}" failed (FARO_PROP_SEED=${base + i})${why}\ncounterexample: ${JSON.stringify(value)}`);
  }
}

/** Every value of a small finite domain: a bounded proof instead of a sample. */
export function exhaustive(name, values, prop) {
  for (const v of values) {
    let ok = false;
    let why = "";
    try {
      ok = prop(v) !== false;
    } catch (error) {
      why = `: ${error?.message ?? error}`;
    }
    if (!ok) assert.fail(`exhaustive "${name}" failed${why}\ncounterexample: ${JSON.stringify(v)}`);
  }
  return values.length;
}

/** Cartesian product, for bounded exhaustive checks over several small domains. */
export function product(...domains) {
  return domains.reduce((acc, d) => acc.flatMap((a) => d.map((x) => [...a, x])), [[]]);
}
