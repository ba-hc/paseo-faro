/**
 * Faro 1.18 A, "Faster or slower": did this change slow the code down? On your tap Faro runs the repo's
 * benchmarks on the old code and on your files, each in a throwaway copy, in the order old, new, new, old
 * (so a drift in the computer's speed during a round lands on both sides), and compares each benchmark's
 * timings. Pure functions shared by the daemon and the client: nothing here runs git, a shell or a model
 * (server/bench.ts does the running).
 *
 * Why not a rank test: on a computer doing other things a Wilcoxon or Mann-Whitney test calls identical
 * code different far too often (a study of cloud benchmarks found 26 to 81 % false positives, and
 * Mozilla's own sheriffs see it too). So the claim has three gates, and a benchmark that doesn't pass
 * them is "noisy", never "slower":
 *
 *  - the median of each side (one slow run doesn't move it) and the change between them;
 *  - a 95 % interval for the ratio of the medians, by bootstrap with a seeded generator (the same
 *    timings always give the same interval, so a result and a test are reproducible), widened a little
 *    for few runs, the way a small-sample percentile interval needs;
 *  - a minimum effect: "slower" or "faster" only when the whole interval lies beyond +/- `minChange`
 *    (5 % unless the config says otherwise), "same" only when it lies inside it.
 *
 * And a noise gate: with fewer than 3 runs on a side, or runs that differ from each other by more than a
 * third of the median, there is no claim at all.
 */

// ── What a run prints ──────────────────────────────────────────────────────────────────────────

export type BenchFormat = "go" | "criterion" | "libtest" | "pytest" | "vitest" | "whole";

/** One benchmark in one run: the time of one operation in nanoseconds, and what Go says about its memory. */
export type BenchSample = { name: string; unit: "ns"; value: number; bytes?: number; allocs?: number };

/** Where a command that writes JSON is told to put it: relative to the folder it runs in, so no path needs quoting. */
export const BENCH_FILE = "faro-bench.json";

export const MIN_ROUNDS = 3;
export const MAX_ROUNDS = 15;
export const DEFAULT_ROUNDS = 5;
/** `minChange` is a percent: what counts as a change worth a word. */
export const MIN_CHANGE_LOW = 1;
export const MIN_CHANGE_HIGH = 50;
export const DEFAULT_MIN_CHANGE = 5;
/** Fewer runs than this on a side say nothing. */
export const MIN_SAMPLES = 3;
/** Runs that differ from each other by more than this share of their median (MAD / median) are noise, not a measurement. */
export const NOISE_SPREAD = 0.35;
export const RESAMPLES = 2000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

// ── Units ──────────────────────────────────────────────────────────────────────────────────────

const NS_PER = new Map<string, number>([
  ["ps", 0.001],
  ["ns", 1],
  ["us", 1e3],
  ["ms", 1e6],
  ["s", 1e9],
  ["sec", 1e9],
]);

/** `µs` with the micro sign, with the Greek mu, or with the replacement character a console that can't print it leaves, is `us`. */
const unitKey = (unit: string): string => unit.trim().toLowerCase().replace(/[µμ�]/g, "u");

/** A time in nanoseconds, or null for a unit Faro doesn't know or a time that isn't a number. */
export function toNs(value: number, unit: string): number | null {
  const per = NS_PER.get(unitKey(unit));
  return per !== undefined && Number.isFinite(value) && value >= 0 ? value * per : null;
}

const trimZero = (s: string): string => s.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");

/** Three significant figures at most: `1053`, `26.3`, `1.2`. */
function sig(v: number): string {
  return v >= 100 ? String(Math.round(v)) : trimZero(v.toFixed(v >= 10 ? 1 : 2));
}

const UNITS: ReadonlyArray<readonly [string, number]> = [
  ["ns", 1],
  ["µs", 1e3],
  ["ms", 1e6],
  ["s", 1e9],
];

/** A time as a person reads it: `850 ns`, `1.2 µs`, `3.4 ms`, `1.5 s`, `2.5 min`. */
export function timeWords(ns: number): string {
  if (!Number.isFinite(ns) || ns < 0) return "?";
  if (ns >= 120e9) return `${trimZero((ns / 60e9).toFixed(1))} min`;
  let i = 0;
  while (i < UNITS.length - 1 && ns >= UNITS[i + 1]![1]) i++;
  let shown = sig(ns / UNITS[i]![1]);
  // 999.6 ns is 1.00 µs, not 1000 ns.
  if (Number(shown) >= 1000 && i < UNITS.length - 1) {
    i++;
    shown = sig(ns / UNITS[i]![1]);
  }
  if (shown === "0" && ns > 0) return `<0.01 ${UNITS[i]![0]}`;
  return `${shown} ${UNITS[i]![0]}`;
}

/** `+18`, `-0.4`, `0`: a tenth of a percent below 10, whole above. */
function signed(fraction: number): string {
  const p = fraction * 100;
  const a = Math.abs(p);
  const shown = a < 10 ? trimZero((Math.round(a * 10) / 10).toFixed(1)) : String(Math.round(a));
  return shown === "0" ? "0" : `${p > 0 ? "+" : "-"}${shown}`;
}

/** `+18 %`, `-0.4 %`, `0 %`, from a change as a fraction (0.18). */
export const percentWords = (fraction: number): string => `${signed(fraction)} %`;

/** `+12 to +25 %`: the 95 % interval of a change. */
export const intervalWords = (lo: number, hi: number): string => `${signed(lo)} to ${signed(hi)} %`;

// ── Reading what a run printed ─────────────────────────────────────────────────────────────────

/**
 * Names that two benchmarks share (the same test in two packages or two files) get their group in front,
 * and a name a run prints twice is numbered, so nothing is added to another benchmark's timings.
 */
function named(items: ReadonlyArray<{ group: string; sample: BenchSample }>): BenchSample[] {
  const groups = new Map<string, Set<string>>();
  for (const it of items) groups.set(it.sample.name, (groups.get(it.sample.name) ?? new Set<string>()).add(it.group));
  const seen = new Map<string, number>();
  return items.map(({ group, sample }) => {
    const base = (groups.get(sample.name)?.size ?? 0) > 1 && group ? `${group}/${sample.name}` : sample.name;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...sample, name: (n > 1 ? `${base}#${n}` : base).slice(0, 200) };
  });
}

const lastSegment = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;

/**
 * `go test -bench` lines: `BenchmarkParse-8   1000000   1053 ns/op   128 B/op   3 allocs/op`. The `-8` (the
 * number of CPUs) is taken off the name. B/op and allocs/op come along as facts about the benchmark.
 */
export function parseGo(output: string): BenchSample[] {
  const found: Array<{ group: string; sample: BenchSample }> = [];
  let pkg = "";
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("pkg:")) {
      pkg = lastSegment(line.slice(4).trim());
      continue;
    }
    if (!line.startsWith("Benchmark")) continue;
    const t = line.split(/\s+/);
    if (t.length < 4 || !/^\d+$/.test(t[1]!)) continue;
    let ns: number | null = null;
    let bytes: number | undefined;
    let allocs: number | undefined;
    // After the name and the count, pairs of a number and what it counts.
    for (let i = 2; i + 1 < t.length; i += 2) {
      const n = Number(t[i]);
      if (!Number.isFinite(n)) break;
      const unit = t[i + 1]!;
      if (unit === "ns/op") ns = n;
      else if (unit === "B/op") bytes = n;
      else if (unit === "allocs/op") allocs = n;
    }
    if (ns === null || ns < 0) continue;
    found.push({ group: pkg, sample: { name: t[0]!.replace(/-\d+$/, ""), unit: "ns", value: ns, ...(bytes !== undefined ? { bytes } : {}), ...(allocs !== undefined ? { allocs } : {}) } });
  }
  return named(found);
}

/**
 * criterion's `name   time:   [low mid high]` (the name is on the line above when it is long). The middle
 * value is criterion's own best estimate. Each of the three has its unit: ps, ns, µs, ms or s.
 */
export function parseCriterion(output: string): BenchSample[] {
  const found: Array<{ group: string; sample: BenchSample }> = [];
  let before = "";
  for (const raw of output.split(/\r?\n/)) {
    const m = /^(.*?)\btime:\s*\[([^\]]*)\]/.exec(raw);
    if (m) {
      const t = m[2]!.trim().split(/\s+/);
      const value = t.length >= 4 ? toNs(Number(t[2]), t[3]!) : null;
      const name = m[1]!.trim() || before;
      if (value !== null && name && !/^Benchmarking\b/.test(name)) found.push({ group: "", sample: { name, unit: "ns", value } });
    }
    if (raw.trim()) before = raw.trim();
  }
  return named(found);
}

/** Rust's own harness: `test sort::bench_sort ... bench:       1,234 ns/iter (+/- 56)`. */
export function parseLibtest(output: string): BenchSample[] {
  const found: Array<{ group: string; sample: BenchSample }> = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = /^test\s+(\S.*?)\s+\.\.\.\s+bench:\s+([\d,]+(?:\.\d+)?)\s+ns\/iter/.exec(raw.trim());
    const value = m ? Number(m[2]!.replace(/,/g, "")) : NaN;
    if (m && Number.isFinite(value)) found.push({ group: "", sample: { name: m[1]!, unit: "ns", value } });
  }
  return named(found);
}

/**
 * pytest-benchmark's `--benchmark-json`: `benchmarks[].stats` in seconds. The median is used, the mean
 * when there is none. Null when the JSON isn't theirs.
 */
export function parsePytestBenchmark(data: unknown): BenchSample[] | null {
  const list = isObject(data) ? data.benchmarks : null;
  if (!Array.isArray(list)) return null;
  const found: Array<{ group: string; sample: BenchSample }> = [];
  for (const b of list) {
    if (!isObject(b) || !isObject(b.stats)) continue;
    const seconds = finite(b.stats.median) ?? finite(b.stats.mean);
    const full = text(b.fullname) ?? "";
    const name = text(b.name) ?? full;
    if (seconds === null || seconds < 0 || !name) continue;
    found.push({ group: full.includes("::") ? full.slice(0, full.indexOf("::")) : "", sample: { name, unit: "ns", value: seconds * 1e9 } });
  }
  return named(found);
}

/**
 * `vitest bench --outputJson`: `files[].groups[].benchmarks[]`, each with `name` and times in
 * milliseconds (`median`, `mean`, and `hz` for operations a second). The shape is read loosely, anywhere
 * under `files`: a group's `fullName` goes in front of the name. Null when the JSON isn't Vitest's. Only
 * the shown times depend on the unit: a change is a ratio, and the unit cancels.
 */
export function parseVitestBench(data: unknown): BenchSample[] | null {
  if (!isObject(data) || !Array.isArray(data.files)) return null;
  const found: Array<{ group: string; sample: BenchSample }> = [];
  const walk = (node: unknown, group: string, depth: number): void => {
    if (depth > 8) return;
    if (Array.isArray(node)) {
      for (const child of node.slice(0, 5000)) walk(child, group, depth + 1);
      return;
    }
    if (!isObject(node)) return;
    const here = text(node.fullName) ?? group;
    const ms = finite(node.median) ?? finite(node.mean) ?? finite(node.period);
    const hz = finite(node.hz);
    const name = text(node.name);
    if (name && (ms !== null || (hz !== null && hz > 0))) {
      const value = ms !== null ? ms * 1e6 : 1e9 / (hz as number);
      if (value >= 0) found.push({ group: here, sample: { name, unit: "ns", value } });
      return;
    }
    for (const key of ["files", "groups", "benchmarks", "tasks"]) if (key in node) walk(node[key], here, depth + 1);
  };
  walk(data.files, "", 0);
  // A group's name is part of the benchmark's: `sort.bench.ts > sort > normal`.
  return found.map(({ group, sample }) => ({ ...sample, name: (group ? `${group} > ${sample.name}` : sample.name).slice(0, 200) }));
}

/** The first JSON object in a text (a command that prints its results as JSON), or null. */
function jsonIn(output: string): unknown {
  if (output.length > 8 * 1024 * 1024) return null;
  const body = output.trim();
  const from = body.indexOf("{");
  const to = body.lastIndexOf("}");
  if (from < 0 || to <= from) return null;
  try {
    return JSON.parse(body.slice(from, to + 1));
  } catch {
    return null;
  }
}

/** Samples from what a command printed, in whichever of the known forms it has, or null when none is there. */
export function parseBenchOutput(output: string): { format: BenchFormat; samples: BenchSample[] } | null {
  const go = parseGo(output);
  if (go.length) return { format: "go", samples: go };
  const criterion = parseCriterion(output);
  if (criterion.length) return { format: "criterion", samples: criterion };
  const libtest = parseLibtest(output);
  if (libtest.length) return { format: "libtest", samples: libtest };
  if (/"benchmarks"|"files"/.test(output)) {
    const data = jsonIn(output);
    const py = parsePytestBenchmark(data);
    if (py?.length) return { format: "pytest", samples: py };
    const vt = parseVitestBench(data);
    if (vt?.length) return { format: "vitest", samples: vt };
  }
  return null;
}

/** What a run gave: its output, the JSON file the command was told to write (or null), and how long it took. */
export type BenchRun = { output: string; file: string | null; ms: number };

/** The samples of one run in a format. `whole` is the time of the whole command, which Faro measured. */
export function samplesOf(format: BenchFormat, run: BenchRun, label: string): BenchSample[] {
  switch (format) {
    case "go":
      return parseGo(run.output);
    case "criterion":
      return parseCriterion(run.output);
    case "libtest":
      return parseLibtest(run.output);
    case "pytest":
    case "vitest": {
      const parse = format === "pytest" ? parsePytestBenchmark : parseVitestBench;
      let data: unknown = null;
      try {
        data = run.file ? JSON.parse(run.file) : jsonIn(run.output);
      } catch {
        data = null;
      }
      return parse(data) ?? [];
    }
    default:
      return Number.isFinite(run.ms) && run.ms > 0 ? [{ name: label.slice(0, 200), unit: "ns", value: run.ms * 1e6 }] : [];
  }
}

// ── Statistics ─────────────────────────────────────────────────────────────────────────────────

/** The middle value (the mean of the two middle ones for an even count), NaN for none. */
export function median(xs: readonly number[]): number {
  if (!xs.length) return NaN;
  const s = Float64Array.from(xs).sort();
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The median of how far each value is from the median. */
export function mad(xs: readonly number[]): number {
  const m = median(xs);
  return Number.isNaN(m) ? NaN : median(xs.map((x) => Math.abs(x - m)));
}

/** How much runs differ from each other, as a share of their median (MAD / median); 10 at most. */
export function spreadOf(xs: readonly number[]): number {
  const m = median(xs);
  const d = mad(xs);
  if (!(d >= 0) || Number.isNaN(m)) return 0;
  if (m <= 0) return d === 0 ? 0 : 10;
  return Math.min(10, d / m);
}

/** A small generator that gives the same numbers for the same seed (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A number for a text (FNV-1a), so each benchmark has a seed of its own that doesn't change between runs. */
export function seedOf(label: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export type Interval = { ratio: number; lo: number; hi: number };

/**
 * The ratio of the new median to the old, and its 95 % interval, from `resamples` draws with
 * replacement of each side. A percentile interval from few runs is too narrow, so it is widened about
 * the estimate by sqrt(n / (n - 1)), n being the smaller side. The old values must be above zero.
 */
export function bootstrapRatio(old: readonly number[], now: readonly number[], seed: number, resamples = RESAMPLES): Interval {
  const rand = mulberry32(seed);
  const a = new Float64Array(old.length);
  const b = new Float64Array(now.length);
  const ratios = new Float64Array(resamples);
  const mid = (xs: Float64Array): number => {
    xs.sort();
    const h = xs.length >> 1;
    return xs.length % 2 ? xs[h]! : (xs[h - 1]! + xs[h]!) / 2;
  };
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < a.length; i++) a[i] = old[Math.floor(rand() * old.length)]!;
    for (let i = 0; i < b.length; i++) b[i] = now[Math.floor(rand() * now.length)]!;
    ratios[r] = mid(b) / mid(a);
  }
  ratios.sort();
  const at = (p: number): number => ratios[Math.min(resamples - 1, Math.max(0, Math.floor(p * (resamples - 1))))]!;
  const ratio = median(now) / median(old);
  const n = Math.max(2, Math.min(old.length, now.length));
  const widen = Math.sqrt(n / (n - 1));
  return { ratio, lo: Math.min(ratio, ratio - (ratio - at(0.025)) * widen), hi: Math.max(ratio, ratio + (at(0.975) - ratio) * widen) };
}

// ── One benchmark ──────────────────────────────────────────────────────────────────────────────

export type RowVerdict = "slower" | "faster" | "same" | "noisy";
/** Why a benchmark is noisy: few runs, runs that differ from each other, an interval wider than the limit, a time of zero. */
export type NoisyCause = "few" | "spread" | "wide" | "zero";
type Pair = { old: number; now: number };

export type BenchRow = {
  name: string;
  verdict: RowVerdict;
  /** The median time of one operation on each side, in nanoseconds. */
  old: number;
  now: number;
  /** new / old - 1, and the 95 % interval of it, as fractions (0.18 is 18 % slower). */
  change: number;
  lo: number;
  hi: number;
  /** MAD / median of each side's runs. */
  spread: Pair;
  /** How many runs each side has of it. */
  runs: Pair;
  cause: NoisyCause | null;
  /** Go's B/op and allocs/op, medians, when both sides have them. */
  bytes: Pair | null;
  allocs: Pair | null;
};

/** A number kept to 6 significant figures: a stored result is small and a test compares what it should. */
const keep = (x: number): number => (Number.isFinite(x) ? Number(x.toPrecision(6)) : 0);

/**
 * What the runs of one benchmark say. `minChange` is a percent. Fewer than 3 runs on a side, runs that
 * spread too much, or an interval that is neither beyond the limit nor inside it, say nothing.
 */
export function judge(name: string, old: readonly number[], now: readonly number[], minChange = DEFAULT_MIN_CHANGE): BenchRow {
  const m = minChange / 100;
  const mo = median(old);
  const mn = median(now);
  const spread = { old: keep(spreadOf(old)), now: keep(spreadOf(now)) };
  const runs = { old: old.length, now: now.length };
  const row = (verdict: RowVerdict, change: number, lo: number, hi: number, cause: NoisyCause | null): BenchRow => ({
    name,
    verdict,
    old: keep(Number.isNaN(mo) ? 0 : mo),
    now: keep(Number.isNaN(mn) ? 0 : mn),
    change: keep(change),
    lo: keep(lo),
    hi: keep(hi),
    spread,
    runs,
    cause,
    bytes: null,
    allocs: null,
  });
  if (Math.min(runs.old, runs.now) < MIN_SAMPLES) {
    const change = mo > 0 && mn >= 0 ? mn / mo - 1 : 0;
    return row("noisy", change, change, change, "few");
  }
  if (!(mo > 0) || !(mn >= 0)) return row("noisy", 0, 0, 0, "zero");
  const { ratio, lo: rlo, hi: rhi } = bootstrapRatio(old, now, seedOf(name));
  const change = ratio - 1;
  const lo = rlo - 1;
  const hi = rhi - 1;
  const claim: RowVerdict = lo > m ? "slower" : hi < -m ? "faster" : lo >= -m && hi <= m ? "same" : "noisy";
  if (claim === "noisy") return row("noisy", change, lo, hi, "wide");
  // A median of runs that are all over the place is a poor thing to stand on, whatever the interval says.
  if (claim !== "same" && Math.max(spread.old, spread.now) > NOISE_SPREAD) return row("noisy", change, lo, hi, "spread");
  return row(claim, change, lo, hi, null);
}

/** The sentence that says why a benchmark is noisy, with `{n}`, `{p}`, `{lo}`, `{hi}` and `{m}` for `noisyVars`. */
export const noisyWhy: Readonly<Record<NoisyCause, string>> = {
  few: "Only {n} runs of it were timed on one side, too few to say.",
  spread: "Its runs differ from each other by about {p} %, so a change this size could be chance.",
  wide: "The change could be anywhere from {lo} to {hi}, wider than the {m} % that counts.",
  zero: "It runs too fast to time, so the change can't be told.",
};

export function noisyVars(row: Pick<BenchRow, "runs" | "spread" | "lo" | "hi">, minChange: number): Record<string, string | number> {
  const p = Math.max(row.spread.old, row.spread.now) * 100;
  return { n: Math.min(row.runs.old, row.runs.now), p: p < 10 ? trimZero((Math.round(p * 10) / 10).toFixed(1)) : Math.round(p), lo: percentWords(row.lo), hi: percentWords(row.hi), m: minChange };
}

// ── Every benchmark ────────────────────────────────────────────────────────────────────────────

/** One side's timings, by benchmark. */
export type Series = Map<string, { values: number[]; bytes: number[]; allocs: number[] }>;

export const newSeries = (): Series => new Map();

/** Adds the samples of one run: each is one more timing of its benchmark. */
export function addSamples(series: Series, samples: readonly BenchSample[]): void {
  for (const s of samples) {
    const entry = series.get(s.name) ?? { values: [], bytes: [], allocs: [] };
    series.set(s.name, entry);
    entry.values.push(s.value);
    if (s.bytes !== undefined) entry.bytes.push(s.bytes);
    if (s.allocs !== undefined) entry.allocs.push(s.allocs);
  }
}

const ORDER: Record<RowVerdict, number> = { slower: 0, faster: 1, noisy: 2, same: 3 };

/** The claims first (slower, then faster, the biggest change first), then what couldn't be told, then what stayed the same. */
export function sortRows(rows: BenchRow[]): BenchRow[] {
  return rows.sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict] || (a.verdict === "faster" ? a.change - b.change : Math.abs(b.change) - Math.abs(a.change)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export type Compared = { rows: BenchRow[]; added: string[]; removed: string[] };

/** Each benchmark both sides have, judged; and the names only one side has. */
export function compareSeries(old: Series, now: Series, minChange = DEFAULT_MIN_CHANGE): Compared {
  const rows: BenchRow[] = [];
  for (const [name, o] of old) {
    const n = now.get(name);
    if (!n) continue;
    const row = judge(name, o.values, n.values, minChange);
    if (o.bytes.length >= MIN_SAMPLES && n.bytes.length >= MIN_SAMPLES) row.bytes = { old: keep(median(o.bytes)), now: keep(median(n.bytes)) };
    if (o.allocs.length >= MIN_SAMPLES && n.allocs.length >= MIN_SAMPLES) row.allocs = { old: keep(median(o.allocs)), now: keep(median(n.allocs)) };
    rows.push(row);
  }
  const added = [...now.keys()].filter((k) => !old.has(k)).sort();
  const removed = [...old.keys()].filter((k) => !now.has(k)).sort();
  return { rows: sortRows(rows), added, removed };
}

export type BenchVerdict = "slower" | "faster" | "same" | "noisy" | "failed" | "no-benchmarks" | "stopped";

export type BenchCounts = { slower: number; faster: number; same: number; noisy: number };

export function countRows(rows: ReadonlyArray<Pick<BenchRow, "verdict">>): BenchCounts {
  const counts = { slower: 0, faster: 0, same: 0, noisy: 0 };
  for (const r of rows) counts[r.verdict]++;
  return counts;
}

/** Any slower is slower; some faster and none slower is faster; all the same is the same; the rest couldn't be told. */
export function rowsVerdict(counts: BenchCounts): "slower" | "faster" | "same" | "noisy" | "no-benchmarks" {
  const total = counts.slower + counts.faster + counts.same + counts.noisy;
  if (!total) return "no-benchmarks";
  if (counts.slower) return "slower";
  if (counts.faster) return "faster";
  return counts.noisy ? "noisy" : "same";
}

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

/** The English of each verdict: a tag, and the title of a result. */
export const benchTitles: Readonly<Record<BenchVerdict, string>> = {
  slower: "Slower",
  faster: "Faster",
  same: "About the same",
  noisy: "Too noisy to say",
  failed: "Couldn't compare",
  "no-benchmarks": "No benchmarks",
  stopped: "Stopped early",
};

/** Every sentence the run says about why, so a translation can be checked against them. */
export const benchWhy = {
  slower: "At least one benchmark is slower: the whole 95 % interval of its change lies beyond the limit.",
  faster: "At least one benchmark is faster, and none is slower.",
  same: "Every benchmark changed by less than the limit, and the timings were steady enough to say so.",
  noisy: "The timings varied too much, or there were too few, to tell a change from chance.",
  noChanges: "Nothing changed since the branch forked, so the benchmarks are the same.",
  oldFailed: "The benchmark command failed on the old code, so there is nothing to compare with.",
  nowFailed: "The benchmark command failed on your files.",
  oldSlow: "The benchmark command ran past 5 minutes on the old code.",
  nowSlow: "The benchmark command ran past 5 minutes on your files.",
  noneBoth: "The command ran, but printed no benchmarks Faro can read.",
  noneOld: "The old code printed no benchmarks Faro can read, so there is nothing to compare with.",
  noneNow: "Your files printed no benchmarks Faro can read, though the old code did.",
  noneShared: "The old code and your files have no benchmark in common, so there is nothing to compare.",
  tooSlow: "One round takes too long for two to fit in 15 minutes, so nothing is claimed.",
  timeUp: "The 15 minutes ran out before enough rounds were done, so nothing is claimed.",
  tooMany: "Too many files changed to copy into a throwaway folder.",
  noMain: "There is no main branch to compare with here.",
  noTurn: "Faro kept no earlier turn of this agent to compare with. Compare with the branch instead.",
  noBench: "Faro found no benchmarks here. Add bench to .faro/config.json.",
  untrusted: "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.",
  badConfig: "The bench setting in .faro/config.json isn't valid, so Faro won't run anything. The command must be one line, rounds 3 to 15, and minChange 1 to 50.",
  noCopy: "Faro couldn't make a copy of the repo.",
} as const;

/** What each format is, in the words under a result. */
export const formatWords: Readonly<Record<BenchFormat, string>> = {
  go: "Go benchmark lines",
  criterion: "criterion timings",
  libtest: "Rust bench lines",
  pytest: "pytest-benchmark results",
  vitest: "Vitest bench results",
  whole: "the time of the whole command",
};

export const FOOTNOTE = "Timed on this computer while other things run.";
export const NOISY_NOTE = "Too noisy to say means the runs varied too much, or there were too few, to tell a change from chance. Run it again when the computer is quiet.";
export const WHOLE_NOTE = "Faro couldn't read benchmark lines from what the command printed, so it timed the whole command.";

type SummaryRow = Pick<BenchRow, "name" | "verdict" | "change">;

export type BenchSummaryInput = {
  verdict: BenchVerdict;
  /** The limit, in percent. */
  minChange: number;
  counts: BenchCounts;
  benchmarks: readonly SummaryRow[];
};

const SUMMARY_NAMES = 3;
const NAME_SHOWN = 60;
const short = (name: string): string => (name.length > NAME_SHOWN ? `${name.slice(0, NAME_SHOWN - 1)}…` : name);

/**
 * One line for "Checked by Faro": what got slower and by how much, how many got faster, how many stayed
 * the same. Null for a result that proves nothing: couldn't compare, no benchmarks, stopped, too noisy.
 * The caller says whether it is about the files as they are now (the record's `tree`).
 */
export function benchSummary(r: BenchSummaryInput): string | null {
  const { slower, faster, same, noisy } = r.counts;
  const total = slower + faster + same + noisy;
  if (!total || (r.verdict !== "slower" && r.verdict !== "faster" && r.verdict !== "same")) return null;
  const listed = (verdict: RowVerdict): string => {
    const rows = r.benchmarks.filter((b) => b.verdict === verdict);
    const shown = rows.slice(0, SUMMARY_NAMES).map((b) => `${short(b.name)} ${percentWords(b.change)}`);
    const more = (verdict === "slower" ? slower : faster) - shown.length;
    return `(${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""})`;
  };
  if (r.verdict === "same") return total === 1 ? `Benchmarks: ${short(r.benchmarks[0]?.name ?? "the benchmark")} is the same within ${r.minChange} %` : `Benchmarks: all ${total} the same within ${r.minChange} %`;
  const parts: string[] = [];
  if (slower) parts.push(`${slower} slower ${listed("slower")}`);
  if (faster) parts.push(slower ? `${faster} faster` : `${faster} faster ${listed("faster")}`);
  if (same) parts.push(`${same} the same`);
  if (noisy) parts.push(`${noisy} too noisy to say`);
  return `Benchmarks: ${parts.join(", ")}`;
}

export type BenchTellInput = Omit<BenchSummaryInput, "benchmarks"> & {
  command: string;
  base: string;
  rounds: { done: number };
  benchmarks: ReadonlyArray<SummaryRow & Pick<BenchRow, "old" | "now" | "lo" | "hi">>;
};

const TELL_ROWS = 20;

/**
 * What "Tell the agent" sends: which benchmarks got slower, by how much and how sure Faro is, and a
 * request to check whether the slowdown is expected. Null unless something got slower.
 */
export function benchTell(r: BenchTellInput): string | null {
  if (r.verdict !== "slower") return null;
  const slow = r.benchmarks.filter((b) => b.verdict === "slower");
  if (!slow.length) return null;
  const lines = slow.slice(0, TELL_ROWS).map((b) => `${b.name}: ${timeWords(b.old)} -> ${timeWords(b.now)} (${percentWords(b.change)}, 95 % interval ${intervalWords(b.lo, b.hi)})`);
  const rest = slow.length - lines.length;
  return [
    `Faro ran your benchmarks with \`${r.command}\` in two throwaway copies: on the old code (${r.base}) and on your files as they are now. It ran ${r.rounds.done} rounds, each alternating old, new, new, old so that a slow moment on this computer lands on both sides, and compared the medians. ${slow.length === 1 ? "One benchmark is" : `${slow.length} benchmarks are`} slower by more than ${r.minChange} %, with the whole 95 % interval beyond that:`,
    "",
    "```text",
    ...lines,
    "```",
    rest > 0 ? `${rest} more ${rest === 1 ? "is" : "are"} slower, not listed.` : "",
    "",
    "Check whether the slowdown is expected for this change. Look at what the changed code does on that path: work added inside a loop, a new allocation, something that was cached and isn't, a heavier dependency. If it is expected, say why in a line. If it isn't, fix it and run the benchmarks again.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

// ── The `bench` config ─────────────────────────────────────────────────────────────────────────

/** `bench` in the trusted `.faro/config.json`: the command, how many rounds, and what counts as a change (percent). */
export type BenchConfig = { command: string; rounds: number; minChange: number };

/**
 * The `bench` config: `command` is the command the caller already checked (project.ts's one-safe-line
 * rule), null when it failed. A `rounds` that isn't a whole number from 3 to 15, or a `minChange` that
 * isn't a number from 1 to 50, is refused whole and named in `refused`, never cut or mended: a
 * different count of rounds or a different limit is a different measurement.
 */
export function readBench(raw: Record<string, unknown>, command: string | null, refused: string[]): BenchConfig | null {
  if (!command) return null;
  let rounds = DEFAULT_ROUNDS;
  if (raw.rounds !== undefined && raw.rounds !== null) {
    if (typeof raw.rounds !== "number" || !Number.isInteger(raw.rounds) || raw.rounds < MIN_ROUNDS || raw.rounds > MAX_ROUNDS) {
      refused.push("bench.rounds");
      return null;
    }
    rounds = raw.rounds;
  }
  let minChange = DEFAULT_MIN_CHANGE;
  if (raw.minChange !== undefined && raw.minChange !== null) {
    if (typeof raw.minChange !== "number" || !Number.isFinite(raw.minChange) || raw.minChange < MIN_CHANGE_LOW || raw.minChange > MIN_CHANGE_HIGH) {
      refused.push("bench.minChange");
      return null;
    }
    minChange = raw.minChange;
  }
  return { command, rounds, minChange };
}

// ── Finding the benchmarks in the repo's own files ─────────────────────────────────────────────

/** What a run would do here: the command, how to read what it gives (`auto`: by what it prints, else the whole command), and where it came from. */
export type BenchSetup = {
  command: string;
  format: BenchFormat | "auto";
  /** The JSON file the command writes, relative to the folder it runs in, or null. */
  file: string | null;
  /** The name of the benchmark when the whole command is timed. */
  label: string;
  source: string;
  rounds: number;
  minChange: number;
};

export type BenchFacts = {
  /** The text of package.json. */
  packageJson?: string | null;
  /** The lockfiles the folder (or the repository's top) has, by name. */
  lockfiles?: readonly string[];
  /** A go.mod is here or above, and a `_test.go` file has a `func Benchmark`. */
  goBenchmarks?: boolean;
  /** The text of Cargo.toml, and whether there is a `benches` folder. */
  cargoToml?: string | null;
  benchesDir?: boolean;
  /** The Python files that name dependencies, by name. */
  python?: ReadonlyArray<{ name: string; text: string }>;
  /** There are `*.bench.*` files. */
  benchFiles?: boolean;
  /** The node tools in `node_modules/.bin`. */
  bins?: readonly string[];
  /** What is on this computer: Go, Cargo, and the word that starts pytest (a path in a virtual environment, `pytest`, or `python -m pytest`). */
  exe?: { go?: boolean; cargo?: boolean; pytest?: string | null };
};

export type BenchSkipped = { label: string; why: "exe" | "node" };

const objectOf = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});

const placeholder = (script: string): boolean => /no (?:test|bench(?:mark)?s?) specified/i.test(script) || /^\s*(?:echo\b[^&|;]*)?\s*$/.test(script) || /^\s*exit\s+\d+\s*$/.test(script);

function managerOf(pkg: Record<string, unknown>, lockfiles: readonly string[]): string {
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0]?.trim() : "";
  if (declared && ["pnpm", "yarn", "bun", "npm"].includes(declared)) return declared;
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun";
  return "npm";
}

/** Go's, with the pattern in quotes: `^$` is a caret that cmd.exe eats and a dollar that sh may expand when it isn't. */
export const GO_COMMAND = 'go test -run="^$" -bench=. -benchmem -count=1 ./...';
export const CARGO_COMMAND = "cargo bench";
export const VITEST_COMMAND = `npx --no-install vitest bench --run --outputJson ${BENCH_FILE}`;

/**
 * The benchmarks the repo's own files show, each with Faro's own fixed argv, in the order Go, Rust, Python,
 * Vitest, then a package.json `bench` or `benchmark` script (timed whole unless its output reads as one
 * of those). Only when the repo shows the signs, and the tool is there: the rest is in `skipped`. Nothing
 * else is guessed, and nothing is installed or fetched.
 */
export function detectBench(f: BenchFacts): { setups: BenchSetup[]; skipped: BenchSkipped[] } {
  const setups: BenchSetup[] = [];
  const skipped: BenchSkipped[] = [];
  const make = (o: Pick<BenchSetup, "command" | "format" | "file" | "label" | "source">): BenchSetup => ({ ...o, rounds: DEFAULT_ROUNDS, minChange: DEFAULT_MIN_CHANGE });
  const exe = f.exe ?? {};
  if (f.goBenchmarks) {
    if (exe.go) setups.push(make({ command: GO_COMMAND, format: "go", file: null, label: "go test -bench", source: "Go benchmarks (a _test.go file has func Benchmark)" }));
    else skipped.push({ label: "Go", why: "exe" });
  }
  if (f.benchesDir && f.cargoToml && /\bcriterion\b/.test(f.cargoToml)) {
    if (exe.cargo) setups.push(make({ command: CARGO_COMMAND, format: "criterion", file: null, label: "cargo bench", source: "Cargo.toml: criterion, and a benches folder" }));
    else skipped.push({ label: "Cargo", why: "exe" });
  }
  if ((f.python ?? []).some((p) => /pytest[-_.]benchmark/i.test(p.text))) {
    if (exe.pytest) setups.push(make({ command: `${exe.pytest} --benchmark-only --benchmark-json=${BENCH_FILE}`, format: "pytest", file: BENCH_FILE, label: "pytest --benchmark-only", source: "pytest-benchmark is a dependency" }));
    else skipped.push({ label: "pytest", why: "exe" });
  }
  let pkg: Record<string, unknown> = {};
  try {
    pkg = objectOf(f.packageJson ? JSON.parse(f.packageJson) : null);
  } catch {
    pkg = {};
  }
  const deps = new Set([...Object.keys(objectOf(pkg.dependencies)), ...Object.keys(objectOf(pkg.devDependencies))]);
  let vitest = false;
  if (deps.has("vitest") && f.benchFiles) {
    if ((f.bins ?? []).includes("vitest")) {
      vitest = true;
      setups.push(make({ command: VITEST_COMMAND, format: "vitest", file: BENCH_FILE, label: "vitest bench", source: "vitest is a dependency, and there are *.bench.* files" }));
    } else skipped.push({ label: "Vitest", why: "node" });
  }
  const scripts = objectOf(pkg.scripts);
  for (const name of ["bench", "benchmark"]) {
    const body = scripts[name];
    if (typeof body !== "string" || placeholder(body) || /(?:^|\s)--watch(?:\s|=|$)/.test(body)) continue;
    // `vitest bench` is already there, read from its JSON.
    if (vitest && /\bvitest\s+bench\b/.test(body)) break;
    const manager = managerOf(pkg, f.lockfiles ?? []);
    const command = `${manager} run ${name}`;
    setups.push(make({ command, format: "auto", file: null, label: command, source: `package.json: ${name} script` }));
    break;
  }
  return { setups, skipped };
}

/** The setup a `bench` config makes: its command, read by what it prints, else timed whole. */
export function configSetup(config: BenchConfig): BenchSetup {
  return { command: config.command, format: "auto", file: null, label: config.command.slice(0, 80), source: ".faro/config.json → bench", rounds: config.rounds, minChange: config.minChange };
}
