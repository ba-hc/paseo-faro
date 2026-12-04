import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const B = await load("/shared/bench.ts");
const K = await load("/shared/bench-contracts.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { configCommands } = await load("/server/check.ts");
const { ES_BENCH } = await load("/client/i18n/bench.ts");

const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${msg ?? ""} ${a} vs ${b}`);
const MU = "µ";

// ── Units ──
{
  near(B.toNs(1, "ns"), 1);
  near(B.toNs(26.251, `${MU}s`), 26251);
  near(B.toNs(26.251, "μs"), 26251, "the Greek mu is a micro sign, too");
  near(B.toNs(3, "us"), 3000);
  near(B.toNs(3, "�s"), 3000, "a console that couldn't print the micro sign leaves the replacement character");
  near(B.toNs(1.5, "ms"), 1_500_000);
  near(B.toNs(2, "s"), 2e9);
  near(B.toNs(812.34, "ps"), 0.81234);
  near(B.toNs(1, " MS "), 1e6, "case and spaces don't matter");
  assert.equal(B.toNs(1, "furlongs"), null);
  assert.equal(B.toNs(1, "constructor"), null, "a name on an object's prototype is not a unit");
  assert.equal(B.toNs(-1, "ns"), null);
  assert.equal(B.toNs(Number.NaN, "ns"), null);

  assert.equal(B.timeWords(0.25), "0.25 ns");
  assert.equal(B.timeWords(850), "850 ns");
  assert.equal(B.timeWords(1053), `1.05 ${MU}s`);
  assert.equal(B.timeWords(26251), `26.3 ${MU}s`);
  assert.equal(B.timeWords(1_240_000), "1.24 ms");
  assert.equal(B.timeWords(2.0733e9), "2.07 s");
  assert.equal(B.timeWords(999.6), `1 ${MU}s`, "999.6 ns is not 1000 ns");
  assert.equal(B.timeWords(150e9), "2.5 min");
  assert.equal(B.timeWords(0.001), "<0.01 ns");
  assert.equal(B.timeWords(Number.NaN), "?");
  assert.equal(B.percentWords(0.18), "+18 %");
  assert.equal(B.percentWords(0.094), "+9.4 %");
  assert.equal(B.percentWords(-0.004), "-0.4 %");
  assert.equal(B.percentWords(0), "0 %");
  assert.equal(B.percentWords(0.0004), "0 %");
  assert.equal(B.percentWords(2.5), "+250 %");
  assert.equal(B.intervalWords(0.121, 0.25), "+12 to +25 %");
  assert.equal(B.intervalWords(-0.03, 0.094), "-3 to +9.4 %");
}

// ── Go ──
{
  const out = [
    "goos: linux",
    "goarch: amd64",
    "pkg: github.com/acme/widgets/parse",
    "cpu: AMD EPYC 7B13",
    "BenchmarkParse-8            \t  912345\t      1318 ns/op\t     512 B/op\t       9 allocs/op",
    "BenchmarkParseLarge/lines=1000-8   \t    1200\t    998234 ns/op\t  412345 B/op\t    3011 allocs/op",
    "BenchmarkCopy-8             \t 5000000\t       241.5 ns/op\t4966.07 MB/s\t       0 B/op\t       0 allocs/op",
    "--- BENCH: BenchmarkNoisy-8",
    "    parse_test.go:44: warming up",
    "BenchmarkBare-8",
    "BenchmarkNoNs-8   \t 1000\t 5 B/op",
    "PASS",
    "ok  \tgithub.com/acme/widgets/parse\t8.114s",
    "pkg: github.com/acme/widgets/render",
    "BenchmarkParse-8            \t  500000\t      2100 ns/op\t     640 B/op\t      12 allocs/op",
    "BenchmarkDraw-8   1000   17.5 ns/op",
    "BenchmarkSolo   1000   1.5e+03 ns/op",
    "",
  ].join("\r\n");
  const got = B.parseGo(out);
  assert.deepEqual(
    got.map((s) => [s.name, s.value, s.bytes, s.allocs]),
    [
      ["parse/BenchmarkParse", 1318, 512, 9],
      ["BenchmarkParseLarge/lines=1000", 998234, 412345, 3011],
      ["BenchmarkCopy", 241.5, 0, 0],
      ["render/BenchmarkParse", 2100, 640, 12],
      ["BenchmarkDraw", 17.5, undefined, undefined],
      ["BenchmarkSolo", 1500, undefined, undefined],
    ],
    "the CPU count is off the name, two packages' same name each get their package, MB/s and a line with no ns/op are ignored",
  );
  assert.ok(got.every((s) => s.unit === "ns"));
  // The same name twice in a run is numbered, not added to one benchmark.
  assert.deepEqual(B.parseGo("BenchmarkA-4 10 5 ns/op\nBenchmarkA-4 10 6 ns/op\n").map((s) => s.name), ["BenchmarkA", "BenchmarkA#2"]);
  assert.deepEqual(B.parseGo("no benchmarks here\nPASS\n"), []);
  assert.deepEqual(B.parseGo(""), []);
}

// ── criterion and Rust's own harness ──
{
  const out = [
    "   Compiling widgets v0.1.0 (/work/widgets)",
    "    Finished `bench` profile [optimized] target(s) in 41.12s",
    "     Running benches/parse.rs (target/release/deps/parse-5c0d0e8b1a4f3a21)",
    "Gnuplot not found, using plotters backend",
    "Benchmarking fib 20",
    "Benchmarking fib 20: Warming up for 3.0000 s",
    "Benchmarking fib 20: Collecting 100 samples in estimated 5.0000 s (192k iterations)",
    "Benchmarking fib 20: Analyzing",
    `fib 20                  time:   [26.029 ${MU}s 26.251 ${MU}s 26.505 ${MU}s]`,
    "                        change: [-0.5236% +0.3081% +1.1357%] (p = 0.52 > 0.05)",
    "                        No change in performance detected.",
    "Found 4 outliers among 100 measurements (4.00%)",
    "  3 (3.00%) high mild",
    "  1 (1.00%) high severe",
    "",
    "Benchmarking group/some_really_long_benchmark_name/parameter_1024",
    "Benchmarking group/some_really_long_benchmark_name/parameter_1024: Analyzing",
    "group/some_really_long_benchmark_name/parameter_1024",
    "                        time:   [1.2345 ms 1.2400 ms 1.2480 ms]",
    "tiny                    time:   [812.34 ps 815.10 ps 818.90 ps]",
    "mid                     time:   [412.01 ns 415.22 ns 419.0 ns]",
    "slow                    time:   [2.0510 s 2.0733 s 2.1002 s]",
    "greek                   time:   [3.0 μs 3.1 μs 3.2 μs]",
    "ascii                   time:   [3.0 us 3.1 us 3.2 us]",
    "odd                     time:   [3.0 furlongs 3.1 furlongs 3.2 furlongs]",
  ].join("\n");
  const got = B.parseCriterion(out);
  assert.deepEqual(got.map((s) => s.name), ["fib 20", "group/some_really_long_benchmark_name/parameter_1024", "tiny", "mid", "slow", "greek", "ascii"]);
  const want = [26251, 1_240_000, 0.8151, 415.22, 2.0733e9, 3100, 3100];
  got.forEach((s, i) => near(s.value, want[i], s.name));
  // A progress line that has no name of its own before the timing is not a name.
  assert.deepEqual(B.parseCriterion(`Benchmarking x\n    time:   [1 ns 2 ns 3 ns]\n`), []);

  const rust = ["running 2 tests", "test sort::bench_sort ... bench:       1,234 ns/iter (+/- 56)", "test sort::bench_big  ... bench: 1,234,567.5 ns/iter (+/- 9,000)", "test result: ok. 0 passed; 0 failed; 0 ignored; 2 measured; 0 filtered out"].join("\n");
  assert.deepEqual(B.parseLibtest(rust).map((s) => [s.name, s.value]), [["sort::bench_sort", 1234], ["sort::bench_big", 1234567.5]]);
}

// ── pytest-benchmark and vitest ──
{
  const stats = (median, mean) => ({ min: median * 0.9, max: median * 1.4, mean, stddev: median * 0.05, rounds: 100, median, iqr: median * 0.04, q1: median * 0.98, q3: median * 1.02, iqr_outliers: 3, stddev_outliers: 5, outliers: "5;3", ld15iqr: median * 0.9, hd15iqr: median * 1.1, ops: 1 / mean, total: mean * 100, iterations: 1 });
  const py = {
    machine_info: { node: "ci-7", processor: "x86_64", machine: "x86_64", python_implementation: "CPython", python_version: "3.12.3", system: "Linux" },
    commit_info: { id: "ab12", time: "2026-12-01T10:00:00+00:00", author_time: "2026-12-01T10:00:00+00:00", dirty: true, project: "widgets", branch: "main" },
    benchmarks: [
      { group: null, name: "test_parse", fullname: "tests/test_parse.py::test_parse", params: null, param: null, extra_info: {}, options: { disable_gc: false }, stats: stats(0.000412, 0.00044) },
      { group: null, name: "test_render", fullname: "tests/test_render.py::test_render", params: null, param: null, extra_info: {}, options: {}, stats: { mean: 0.002 } },
      { group: "io", name: "test_read[big]", fullname: "tests/test_io.py::test_read[big]", stats: stats(0.5, 0.5) },
      { name: "test_parse", fullname: "tests/test_other.py::test_parse", stats: stats(0.001, 0.001) },
      { name: "no_stats", fullname: "tests/x.py::no_stats" },
    ],
    datetime: "2026-12-01T10:01:00.000000+00:00",
    version: "4.0.0",
  };
  const got = B.parsePytestBenchmark(py);
  assert.deepEqual(got.map((s) => s.name), ["tests/test_parse.py/test_parse", "test_render", "test_read[big]", "tests/test_other.py/test_parse"], "the median, the mean when there is none, and the file in front of a name two files share");
  near(got[0].value, 412000);
  near(got[1].value, 2_000_000, "the mean when there is no median");
  near(got[2].value, 5e8);
  assert.equal(B.parsePytestBenchmark({ files: [] }), null);
  assert.equal(B.parsePytestBenchmark("nope"), null);
  assert.deepEqual(B.parsePytestBenchmark({ benchmarks: [] }), []);

  const vt = {
    files: [
      {
        filepath: "/repo/bench/sort.bench.ts",
        groups: [
          {
            fullName: "bench/sort.bench.ts > sort",
            benchmarks: [
              { id: "1", name: "normal", rank: 2, rme: 1.2, samples: [], mean: 0.42, median: 0.4, hz: 2380, min: 0.3, max: 1.1, p75: 0.45, p99: 0.9, sampleCount: 1200, variance: 0.01, sd: 0.1 },
              { id: "2", name: "reverse", rank: 1, mean: 0.31, hz: 3225 },
            ],
          },
          { fullName: "bench/sort.bench.ts > rate", benchmarks: [{ name: "only hz", hz: 1000 }, { name: "broken" }] },
        ],
      },
      { filepath: "/repo/bench/empty.bench.ts", groups: [] },
    ],
  };
  const v = B.parseVitestBench(vt);
  assert.deepEqual(v.map((s) => s.name), ["bench/sort.bench.ts > sort > normal", "bench/sort.bench.ts > sort > reverse", "bench/sort.bench.ts > rate > only hz"]);
  near(v[0].value, 400000, "the median, in milliseconds");
  near(v[1].value, 310000, "the mean when there is no median");
  near(v[2].value, 1e6, "operations a second");
  assert.equal(B.parseVitestBench({ benchmarks: [] }), null);
  assert.equal(B.parseVitestBench(null), null);
  assert.deepEqual(B.parseVitestBench({ files: "nope" }), null);
  assert.deepEqual(B.parseVitestBench({ files: [] }), []);
}

// ── What a command printed, in whichever form ──
{
  assert.equal(B.parseBenchOutput("BenchmarkA-4 10 5 ns/op\n").format, "go");
  assert.equal(B.parseBenchOutput("x   time:   [1 ns 2 ns 3 ns]\n").format, "criterion");
  assert.equal(B.parseBenchOutput("test a ... bench: 5 ns/iter (+/- 1)\n").format, "libtest");
  const py = JSON.stringify({ benchmarks: [{ name: "t", fullname: "a.py::t", stats: { median: 0.5 } }] });
  const sniffed = B.parseBenchOutput(`collecting ...\n${py}\nbye\n`);
  assert.deepEqual([sniffed.format, sniffed.samples.map((s) => s.name)], ["pytest", ["t"]], "JSON in the middle of other text");
  assert.equal(B.parseBenchOutput(JSON.stringify({ files: [{ groups: [{ fullName: "g", benchmarks: [{ name: "n", median: 1 }] }] }] })).format, "vitest");
  assert.equal(B.parseBenchOutput("hello\nworld\n"), null);
  assert.equal(B.parseBenchOutput('{"benchmarks": oops}'), null, "broken JSON is not a result");
  assert.equal(B.parseBenchOutput(""), null);

  // samplesOf: by the format asked for, the whole command timed by Faro, and a JSON file the command wrote.
  const run = { output: "BenchmarkA-4 10 5 ns/op\n", file: null, ms: 120 };
  assert.deepEqual(B.samplesOf("go", run, "x").map((s) => s.value), [5]);
  assert.deepEqual(B.samplesOf("criterion", run, "x"), []);
  assert.deepEqual(B.samplesOf("whole", run, "npm run bench"), [{ name: "npm run bench", unit: "ns", value: 120e6 }]);
  assert.deepEqual(B.samplesOf("whole", { ...run, ms: 0 }, "x"), []);
  assert.equal(B.samplesOf("pytest", { output: "", file: py, ms: 1 }, "x").length, 1);
  assert.deepEqual(B.samplesOf("pytest", { output: "", file: "{not json", ms: 1 }, "x"), []);
  assert.deepEqual(B.samplesOf("vitest", { output: "", file: null, ms: 1 }, "x"), []);
}

// ── Statistics ──
{
  assert.equal(B.median([3, 1, 2]), 2);
  assert.equal(B.median([4, 1, 3, 2]), 2.5);
  assert.ok(Number.isNaN(B.median([])));
  assert.equal(B.mad([1, 2, 3, 4, 100]), 1, "one wild value doesn't move it");
  near(B.spreadOf([100, 100, 100]), 0);
  near(B.spreadOf([90, 100, 110]), 0.1);
  assert.equal(B.spreadOf([]), 0);
  assert.equal(B.spreadOf([0, 0, 5]), 0, "a median of zero with one value above is still zero spread (MAD is zero)");
  assert.equal(B.spreadOf([-1, 0, 1]), 10, "capped");

  // A seeded generator: the same seed, the same numbers; numbers in [0, 1).
  const a = B.mulberry32(7);
  const b = B.mulberry32(7);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs, Array.from({ length: 50 }, ((c) => () => c())(B.mulberry32(8))));
  assert.equal(B.seedOf("parse"), B.seedOf("parse"));
  assert.notEqual(B.seedOf("parse"), B.seedOf("render"));

  // The bootstrap: the same timings and seed give the same interval, always; it holds the estimate.
  const old = [100, 102, 98, 101, 99, 103, 97, 100];
  const now = [110, 112, 108, 111, 109, 113, 107, 110];
  const one = B.bootstrapRatio(old, now, 42);
  const two = B.bootstrapRatio(old, now, 42);
  assert.deepEqual(one, two);
  assert.ok(one.lo <= one.ratio && one.ratio <= one.hi);
  near(one.ratio, 110 / 100);
  assert.ok(one.lo > 1.05 && one.hi < 1.15, `${one.lo} ${one.hi}`);
  const other = B.bootstrapRatio(old, now, 43);
  assert.ok(other.lo !== one.lo || other.hi !== one.hi, "another seed, another draw");
  // Fewer runs, a wider interval.
  const few = B.bootstrapRatio(old.slice(0, 4), now.slice(0, 4), 42);
  assert.ok(few.hi - few.lo >= one.hi - one.lo);
  assert.deepEqual(B.judge("parse", old, now, 5), B.judge("parse", old, now, 5), "judging is reproducible");
}

// ── One benchmark ──
{
  // Noise of a size, with no change at all: never a claim of slower or faster.
  const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const draws = {
    "uniform 5 %": (r) => 1 + (r() - 0.5) * 0.1,
    "gaussian 5 %": (r) => 1 + 0.05 * gauss(r),
    "gaussian 10 %": (r) => 1 + 0.1 * gauss(r),
    "lognormal 8 % and outliers": (r) => Math.exp(0.08 * gauss(r)) * (r() < 0.1 ? 1.5 : 1),
  };
  for (const [label, draw] of Object.entries(draws)) {
    for (const n of [6, 10, 20]) {
      const rand = B.mulberry32(1000 + n);
      const seen = new Set();
      for (let i = 0; i < 150; i++) {
        const old = Array.from({ length: n }, () => 1000 * draw(rand));
        const now = Array.from({ length: n }, () => 1000 * draw(rand));
        seen.add(B.judge(`b${i}`, old, now, 5).verdict);
      }
      assert.ok(!seen.has("slower") && !seen.has("faster"), `${label}, ${n} runs: ${[...seen]}`);
      assert.ok([...seen].every((v) => v === "same" || v === "noisy"));
    }
  }

  // A shift that is plainly there is a claim, whichever way it goes.
  const rand = B.mulberry32(5);
  const around = (m, n = 10, noise = 0.05) => Array.from({ length: n }, () => m * (1 + (rand() - 0.5) * 2 * noise));
  const slower = B.judge("a", around(1000), around(1300), 5);
  assert.equal(slower.verdict, "slower");
  assert.ok(slower.lo > 0.05 && slower.change > 0.2 && slower.change < 0.4, JSON.stringify(slower));
  assert.equal(slower.cause, null);
  const faster = B.judge("a", around(1000), around(700), 5);
  assert.equal(faster.verdict, "faster");
  assert.ok(faster.hi < -0.05 && faster.change < -0.2);
  assert.deepEqual([slower.runs, slower.old > 900 && slower.old < 1100], [{ old: 10, now: 10 }, true]);

  // Steady timings with no change are the same, and the limit decides what counts.
  const still = [1000, 1001, 999, 1000, 1002, 998, 1000, 1001];
  const tenPercent = [1100, 1101, 1099, 1100, 1102, 1098, 1100, 1101];
  assert.equal(B.judge("a", still, still.map((x) => x + 1), 5).verdict, "same");
  assert.equal(B.judge("a", still, tenPercent, 5).verdict, "slower");
  assert.equal(B.judge("a", still, tenPercent, 20).verdict, "same", "a 10 % change is under a limit of 20 %");
  assert.equal(B.judge("a", tenPercent, still, 5).verdict, "faster");
  assert.equal(B.judge("a", still, tenPercent, 10).verdict, "noisy", "a change right at the limit isn't beyond it");

  // Fewer than 3 runs on a side: no claim, however big the change.
  for (const [o, n] of [[[100], [900]], [[100, 100], [900, 900]], [[100, 100, 100], [900, 900]], [[100, 100], [900, 900, 900]]]) {
    const r = B.judge("a", o, n, 5);
    assert.deepEqual([r.verdict, r.cause], ["noisy", "few"], JSON.stringify([o, n]));
  }
  assert.equal(B.judge("a", [100, 100, 100], [900, 900, 900], 5).verdict, "slower", "3 runs a side is enough when they agree");
  assert.equal(B.judge("a", [], [], 5).cause, "few");

  // Runs that are all over the place: no claim either, whatever the interval says.
  const bimodal = [100, 300, 100, 300, 100, 300, 100, 300, 100, 300];
  const wild = B.judge("a", bimodal, bimodal.map((x) => x * 2), 5);
  assert.equal(wild.verdict, "noisy");
  assert.ok(["spread", "wide"].includes(wild.cause), wild.cause);
  // Plenty of runs make the interval narrow, but runs that spread by 40 % of their median are still no ground for a claim.
  const spready = Array.from({ length: 200 }, (_, k) => 20 + (k * 160) / 199);
  const gated = B.judge("a", spready, spready.map((x) => x * 1.6), 5);
  assert.deepEqual([gated.verdict, gated.cause, gated.lo > 0.05, gated.spread.old > B.NOISE_SPREAD], ["noisy", "spread", true, true]);

  // A time of zero can't be a ratio.
  assert.deepEqual(((r) => [r.verdict, r.cause])(B.judge("a", [0, 0, 0], [5, 5, 5], 5)), ["noisy", "zero"]);

  // The sentences say why, with their numbers.
  for (const cause of Object.keys(B.noisyWhy)) assert.ok(B.noisyWhy[cause].length > 20);
  const vars = B.noisyVars({ runs: { old: 2, now: 4 }, spread: { old: 0.123, now: 0.4 }, lo: -0.03, hi: 0.094 }, 5);
  assert.deepEqual(vars, { n: 2, p: 40, lo: "-3 %", hi: "+9.4 %", m: 5 });
}

// ── Every benchmark ──
{
  const old = B.newSeries();
  const now = B.newSeries();
  const steady = (v, n = 6) => Array.from({ length: n }, () => v);
  const feed = (series, name, v, extra = {}) => B.addSamples(series, steady(v).map((value) => ({ name, unit: "ns", value, ...extra })));
  feed(old, "parse", 1000, { bytes: 128, allocs: 3 });
  feed(now, "parse", 1400, { bytes: 160, allocs: 4 });
  feed(old, "render", 5000);
  feed(now, "render", 5000);
  feed(old, "draw", 800);
  feed(now, "draw", 400);
  feed(old, "gone", 10);
  feed(now, "added", 10);
  // A benchmark that only some runs printed has too few timings to say anything.
  B.addSamples(old, [{ name: "flaky", unit: "ns", value: 5 }]);
  B.addSamples(now, [{ name: "flaky", unit: "ns", value: 5 }]);
  const cmp = B.compareSeries(old, now, 5);
  assert.deepEqual(cmp.rows.map((r) => [r.name, r.verdict]), [["parse", "slower"], ["draw", "faster"], ["flaky", "noisy"], ["render", "same"]], "slower first, then faster, then what couldn't be told, then the same");
  assert.deepEqual([cmp.added, cmp.removed], [["added"], ["gone"]]);
  const parse = cmp.rows[0];
  assert.deepEqual([parse.bytes, parse.allocs, parse.runs], [{ old: 128, now: 160 }, { old: 3, now: 4 }, { old: 6, now: 6 }]);
  assert.equal(cmp.rows[3].bytes, null);
  assert.deepEqual(B.countRows(cmp.rows), { slower: 1, faster: 1, same: 1, noisy: 1 });

  // Any slower is slower; some faster and none slower is faster; the same is the same; the rest couldn't be told.
  assert.equal(B.rowsVerdict({ slower: 1, faster: 3, same: 2, noisy: 1 }), "slower");
  assert.equal(B.rowsVerdict({ slower: 0, faster: 1, same: 2, noisy: 1 }), "faster");
  assert.equal(B.rowsVerdict({ slower: 0, faster: 0, same: 2, noisy: 1 }), "noisy");
  assert.equal(B.rowsVerdict({ slower: 0, faster: 0, same: 2, noisy: 0 }), "same");
  assert.equal(B.rowsVerdict({ slower: 0, faster: 0, same: 0, noisy: 0 }), "no-benchmarks");
}

// ── The words ──
{
  const row = (name, verdict, change, more = {}) => ({ name, verdict, change, old: 1000, now: 1000 * (1 + change), lo: change - 0.05, hi: change + 0.05, ...more });
  const rows = [row("parse", "slower", 0.18), row("render", "slower", 0.09), row("draw", "faster", -0.2), ...Array.from({ length: 12 }, (_, i) => row(`same${i}`, "same", 0.001))];
  const input = (over = {}) => ({ verdict: "slower", minChange: 5, counts: { slower: 2, faster: 1, same: 12, noisy: 0 }, benchmarks: rows, ...over });
  assert.equal(B.benchSummary(input()), "Benchmarks: 2 slower (parse +18 %, render +9 %), 1 faster, 12 the same");
  assert.equal(B.benchSummary(input({ verdict: "same", counts: { slower: 0, faster: 0, same: 14, noisy: 0 } })), "Benchmarks: all 14 the same within 5 %");
  assert.equal(B.benchSummary(input({ verdict: "same", minChange: 10, counts: { slower: 0, faster: 0, same: 1, noisy: 0 }, benchmarks: [row("the command", "same", 0)] })), "Benchmarks: the command is the same within 10 %");
  assert.equal(B.benchSummary(input({ verdict: "faster", counts: { slower: 0, faster: 1, same: 3, noisy: 0 }, benchmarks: [row("draw", "faster", -0.2)] })), "Benchmarks: 1 faster (draw -20 %), 3 the same");
  assert.equal(B.benchSummary(input({ counts: { slower: 5, faster: 0, same: 0, noisy: 2 }, benchmarks: [row("a", "slower", 0.5), row("b", "slower", 0.4), row("c", "slower", 0.3), row("d", "slower", 0.2), row("e", "slower", 0.1)] })), "Benchmarks: 5 slower (a +50 %, b +40 %, c +30 %, and 2 more), 2 too noisy to say");
  // What proves nothing has no line.
  for (const verdict of ["noisy", "failed", "no-benchmarks", "stopped"]) assert.equal(B.benchSummary(input({ verdict })), null, verdict);
  assert.equal(B.benchSummary(input({ verdict: "same", counts: { slower: 0, faster: 0, same: 0, noisy: 0 }, benchmarks: [] })), null, "nothing was compared");
  assert.equal(B.benchSummary(input({ benchmarks: [row("x".repeat(100), "slower", 0.5)], counts: { slower: 1, faster: 0, same: 0, noisy: 0 } })).includes("x".repeat(100)), false, "a long name is cut");

  // Tell the agent: only for slower, naming each with its numbers.
  const tellRows = [row("parse", "slower", 0.18, { old: 1_200_000, now: 1_416_000, lo: 0.12, hi: 0.25 }), row("draw", "faster", -0.2)];
  const tell = B.benchTell({ verdict: "slower", minChange: 5, counts: { slower: 1, faster: 1, same: 0, noisy: 0 }, benchmarks: tellRows, command: "go test -bench=.", base: "abc123def456", rounds: { done: 5 } });
  assert.match(tell, /`go test -bench=\.`/);
  assert.match(tell, /abc123def456/);
  assert.match(tell, /ran 5 rounds/);
  assert.match(tell, /^parse: 1\.2 ms -> 1\.42 ms \(\+18 %, 95 % interval \+12 to \+25 %\)$/m);
  assert.doesNotMatch(tell, /draw/);
  assert.match(tell, /Check whether the slowdown is expected/);
  for (const verdict of ["faster", "same", "noisy", "failed", "no-benchmarks", "stopped"]) assert.equal(B.benchTell({ verdict, minChange: 5, counts: { slower: 0, faster: 0, same: 0, noisy: 0 }, benchmarks: tellRows, command: "x", base: "y", rounds: { done: 3 } }), null, verdict);
  assert.equal(B.benchTell({ verdict: "slower", minChange: 5, counts: { slower: 0, faster: 1, same: 0, noisy: 0 }, benchmarks: [tellRows[1]], command: "x", base: "y", rounds: { done: 3 } }), null, "no slower row, nothing to tell");
  const many = Array.from({ length: 25 }, (_, i) => row(`b${i}`, "slower", 0.5));
  const longTell = B.benchTell({ verdict: "slower", minChange: 5, counts: { slower: 25, faster: 0, same: 0, noisy: 0 }, benchmarks: many, command: "x", base: "y", rounds: { done: 3 } });
  assert.equal(longTell.match(/^b\d+:/gm).length, 20);
  assert.match(longTell, /5 more are slower, not listed/);
}

// ── The `bench` config ──
{
  const refused = [];
  assert.deepEqual(B.readBench({ command: "go test -bench=." }, "go test -bench=.", refused), { command: "go test -bench=.", rounds: 5, minChange: 5 });
  assert.deepEqual(B.readBench({ rounds: 3, minChange: 1 }, "x", refused), { command: "x", rounds: 3, minChange: 1 });
  assert.deepEqual(B.readBench({ rounds: 15, minChange: 50 }, "x", refused), { command: "x", rounds: 15, minChange: 50 });
  assert.deepEqual(B.readBench({ rounds: null, minChange: null }, "x", refused), { command: "x", rounds: 5, minChange: 5 });
  assert.deepEqual(B.readBench({ minChange: 2.5 }, "x", refused), { command: "x", rounds: 5, minChange: 2.5 });
  assert.deepEqual(refused, []);
  assert.equal(B.readBench({}, null, refused), null, "a command that failed its check");
  for (const rounds of [2, 16, 4.5, "5", 0, -3, true, [5]]) {
    const r = [];
    assert.equal(B.readBench({ rounds }, "x", r), null, JSON.stringify(rounds));
    assert.deepEqual(r, ["bench.rounds"]);
  }
  for (const minChange of [0.5, 51, "5", 0, -1, true, Number.POSITIVE_INFINITY]) {
    const r = [];
    assert.equal(B.readBench({ minChange }, "x", r), null, String(minChange));
    assert.deepEqual(r, ["bench.minChange"]);
  }

  // Through the whole config: the command is checked by the same rule as every other, and a refused entry is named.
  const ok = parseProjectConfig(JSON.stringify({ bench: { command: "node bench.js", rounds: 7, minChange: 3 } }));
  assert.deepEqual([ok.bench, ok.refused], [{ command: "node bench.js", rounds: 7, minChange: 3 }, []]);
  assert.deepEqual(configCommands(ok), ["bench: node bench.js (7 rounds, 3 % is the smallest change that counts)"]);
  const multi = parseProjectConfig(JSON.stringify({ bench: { command: "node a.js\nrm -rf x" } }));
  assert.deepEqual([multi.bench, multi.refused], [null, ["bench.command"]]);
  const tick = parseProjectConfig(JSON.stringify({ bench: { command: "echo `id`" } }));
  assert.deepEqual([tick.bench, tick.refused], [null, ["bench.command"]]);
  const long = parseProjectConfig(JSON.stringify({ bench: { command: "x".repeat(401) } }));
  assert.deepEqual([long.bench, long.refused], [null, ["bench.command"]]);
  const rounds = parseProjectConfig(JSON.stringify({ bench: { command: "node a.js", rounds: 99 } }));
  assert.deepEqual([rounds.bench, rounds.refused], [null, ["bench.rounds"]]);
  for (const raw of [{ bench: "node a.js" }, { bench: ["node a.js"] }, { bench: null }, { bench: 4 }, {}]) assert.equal(parseProjectConfig(JSON.stringify(raw)).bench, null, JSON.stringify(raw));
  assert.deepEqual(configCommands(parseProjectConfig("{}")), []);
  // The other keys are as they were.
  const both = parseProjectConfig(JSON.stringify({ size: { command: "pnpm build" }, bench: { command: "node b.js" } }));
  assert.deepEqual([both.size.command, both.bench.command], ["pnpm build", "node b.js"]);
}

// ── Finding the benchmarks in the repo's own files ──
{
  const exe = { go: true, cargo: true, pytest: "pytest" };
  const go = B.detectBench({ goBenchmarks: true, exe });
  assert.deepEqual(go.setups.map((s) => [s.command, s.format, s.file]), [['go test -run="^$" -bench=. -benchmem -count=1 ./...', "go", null]]);
  assert.equal(B.GO_COMMAND, 'go test -run="^$" -bench=. -benchmem -count=1 ./...');
  assert.deepEqual(go.setups[0].rounds + "/" + go.setups[0].minChange, "5/5");
  assert.deepEqual(B.detectBench({ goBenchmarks: true, exe: { go: false } }), { setups: [], skipped: [{ label: "Go", why: "exe" }] });
  assert.deepEqual(B.detectBench({ goBenchmarks: false, exe }).setups, []);

  const rust = { cargoToml: '[package]\nname = "w"\n[dev-dependencies]\ncriterion = "0.5"\n[[bench]]\nname = "parse"\nharness = false\n', benchesDir: true, exe };
  assert.deepEqual(B.detectBench(rust).setups.map((s) => [s.command, s.format]), [["cargo bench", "criterion"]]);
  assert.deepEqual(B.detectBench({ ...rust, benchesDir: false }).setups, [], "a benches folder");
  assert.deepEqual(B.detectBench({ ...rust, cargoToml: '[package]\nname = "w"\n' }).setups, [], "criterion in Cargo.toml");
  assert.deepEqual(B.detectBench({ ...rust, exe: {} }).skipped, [{ label: "Cargo", why: "exe" }]);

  const py = (name, text) => ({ python: [{ name, text }], exe });
  for (const [name, text] of [["requirements.txt", "pytest==8.0\npytest-benchmark>=4\n"], ["pyproject.toml", '[tool.poetry.group.dev.dependencies]\npytest_benchmark = "^4"\n'], ["setup.cfg", "tests_require =\n    pytest.benchmark\n"]]) {
    const found = B.detectBench(py(name, text));
    assert.deepEqual(found.setups.map((s) => [s.command, s.format, s.file]), [["pytest --benchmark-only --benchmark-json=faro-bench.json", "pytest", "faro-bench.json"]], name);
  }
  assert.deepEqual(B.detectBench({ python: [{ name: "requirements.txt", text: "pytest\n" }], exe }).setups, []);
  assert.deepEqual(B.detectBench({ ...py("requirements.txt", "pytest-benchmark\n"), exe: { pytest: ".venv/bin/python -m pytest" } }).setups[0].command, ".venv/bin/python -m pytest --benchmark-only --benchmark-json=faro-bench.json");
  assert.deepEqual(B.detectBench({ ...py("requirements.txt", "pytest-benchmark\n"), exe: {} }).skipped, [{ label: "pytest", why: "exe" }]);

  const vitest = { packageJson: JSON.stringify({ devDependencies: { vitest: "^3" }, scripts: { bench: "vitest bench" } }), benchFiles: true, bins: ["vitest"], exe };
  const vt = B.detectBench(vitest);
  assert.deepEqual(vt.setups.map((s) => [s.command, s.format, s.file]), [["npx --no-install vitest bench --run --outputJson faro-bench.json", "vitest", "faro-bench.json"]], "its own JSON, not the script that runs the same thing");
  assert.deepEqual(B.detectBench({ ...vitest, bins: [] }).skipped, [{ label: "Vitest", why: "node" }]);
  assert.equal(B.detectBench({ ...vitest, bins: [] }).setups[0].command, "npm run bench", "the script is still there");
  assert.deepEqual(B.detectBench({ ...vitest, benchFiles: false, packageJson: JSON.stringify({ devDependencies: { vitest: "^3" } }) }).setups, []);

  const script = (scripts, more = {}) => B.detectBench({ packageJson: JSON.stringify({ scripts, ...more }), ...more.facts, exe });
  assert.deepEqual(script({ bench: "node bench.js" }).setups.map((s) => [s.command, s.format, s.label, s.source]), [["npm run bench", "auto", "npm run bench", "package.json: bench script"]]);
  assert.equal(script({ benchmark: "tsx benchmarks/run.ts" }).setups[0].command, "npm run benchmark");
  assert.equal(script({ bench: "a", benchmark: "b" }).setups[0].command, "npm run bench", "the first");
  assert.equal(B.detectBench({ packageJson: JSON.stringify({ scripts: { bench: "node b.js" }, packageManager: "pnpm@9.1.0" }), exe }).setups[0].command, "pnpm run bench");
  assert.equal(B.detectBench({ packageJson: JSON.stringify({ scripts: { bench: "node b.js" } }), lockfiles: ["yarn.lock"], exe }).setups[0].command, "yarn run bench");
  for (const body of ['echo "Error: no benchmark specified" && exit 1', "", "echo hi", "exit 1", "vite --watch", "tsx watch bench.ts --watch"]) assert.deepEqual(script({ bench: body }).setups, [], JSON.stringify(body));
  assert.deepEqual(B.detectBench({ packageJson: "{not json", exe }), { setups: [], skipped: [] });
  assert.deepEqual(B.detectBench({}), { setups: [], skipped: [] });
  assert.deepEqual(B.detectBench({ packageJson: JSON.stringify([1]), exe }).setups, []);

  // Go first, then Rust, Python, Vitest, the script.
  const all = B.detectBench({ goBenchmarks: true, ...rust, ...py("requirements.txt", "pytest-benchmark\n"), packageJson: JSON.stringify({ devDependencies: { vitest: "3" }, scripts: { bench: "node x.js" } }), benchFiles: true, bins: ["vitest"], exe });
  assert.deepEqual(all.setups.map((s) => s.format), ["go", "criterion", "pytest", "vitest", "auto"]);

  const cfg = B.configSetup({ command: "node bench.js", rounds: 7, minChange: 3 });
  assert.deepEqual(cfg, { command: "node bench.js", format: "auto", file: null, label: "node bench.js", source: ".faro/config.json → bench", rounds: 7, minChange: 3 });
}

// ── The contracts ──
{
  assert.deepEqual(["faro.bench.state", "faro.bench.run", "faro.bench.stop", "faro.bench.tell"], [K.benchState.name, K.benchRun.name, K.benchStop.name, K.benchTell.name]);
  assert.equal(K.benchRun.input.safeParse({ cwd: "/r", scope: "turn", agentId: "A" }).success, true);
  assert.equal(K.benchRun.input.safeParse({ cwd: "/r", scope: "turn", agentId: null }).success, true);
  assert.equal(K.benchRun.input.safeParse({ cwd: "/r", scope: "month" }).success, false);
  assert.equal(K.benchRun.input.safeParse({ cwd: "/r", scope: "branch", command: "rm -rf /" }).success, true, "an extra field is dropped, never run");
  assert.deepEqual(Object.keys(K.benchRun.input.parse({ cwd: "/r", scope: "branch", command: "rm -rf /" })).sort(), ["cwd", "scope"], "a client has no way to send a command");
  assert.equal(K.benchStop.input.safeParse({ cwd: "/r" }).success, true);
  assert.equal(K.benchTell.input.safeParse({ cwd: "/r" }).success, false);
  const row = { name: "parse", verdict: "slower", old: 1000, now: 1400, change: 0.4, lo: 0.3, hi: 0.5, spread: { old: 0.02, now: 0.02 }, runs: { old: 6, now: 6 }, cause: null, bytes: { old: 1, now: 2 }, allocs: null };
  const rec = { at: "2026-12-01T10:00:00.000Z", scope: "branch", turn: null, base: "abc123def456", command: "node bench.js", source: "x", format: "go", verdict: "slower", why: B.benchWhy.slower, minChange: 5, rounds: { done: 5, planned: 5 }, endedEarly: false, secs: 40, benchmarks: [row], total: 1, counts: { slower: 1, faster: 0, same: 0, noisy: 0 }, added: [], addedTotal: 0, removed: [], removedTotal: 0, failedOn: null, tail: "", tree: null, canTell: true };
  assert.equal(K.benchRecord.safeParse(rec).success, true);
  assert.equal(K.benchRecord.safeParse({ ...rec, verdict: "huge" }).success, false);
  for (const verdict of ["slower", "faster", "same", "noisy", "failed", "no-benchmarks", "stopped"]) assert.equal(K.benchRecord.safeParse({ ...rec, verdict }).success, true, verdict);
  assert.equal(K.benchRecord.safeParse({ ...rec, format: "tap" }).success, false);
  assert.equal(K.benchRecord.safeParse({ ...rec, benchmarks: Array.from({ length: 201 }, () => row) }).success, false, "at most 200 rows");
  assert.equal(K.benchRecord.safeParse({ ...rec, added: Array.from({ length: 21 }, () => "a") }).success, false, "at most 20 names");
  assert.equal(K.benchRecord.safeParse({ ...rec, failedOn: "both" }).success, false);
  assert.equal(K.benchRecord.safeParse({ ...rec, benchmarks: [{ ...row, change: Number.POSITIVE_INFINITY }] }).success, false);
  assert.equal(K.benchRecord.safeParse({ ...rec, benchmarks: [{ ...row, cause: "luck" }] }).success, false);
  assert.equal(K.benchRecord.safeParse({ ...rec, rounds: { done: 1.5, planned: 5 } }).success, false);
  // What B.judge makes is what the contract keeps.
  const judged = B.judge("x", [1, 1, 1, 1], [2, 2, 2, 2], 5);
  assert.equal(K.benchRow.safeParse(judged).success, true);
}

// ── Spanish for every sentence it says ──
{
  const sentences = new Set([...Object.values(B.benchWhy), ...Object.values(B.benchTitles), ...Object.values(B.formatWords), ...Object.values(B.noisyWhy), B.FOOTNOTE, B.NOISY_NOTE, B.WHOLE_NOTE]);
  const server = await readFile(join(root, "server", "bench.ts"), "utf8");
  for (const m of server.matchAll(/message: "([^"$]+)"/g)) sentences.add(m[1]);
  const { LabGate } = await load("/server/lab.ts");
  const gate = new LabGate(2);
  gate.acquire("/a");
  sentences.add(gate.acquire("/a"));
  gate.acquire("/b");
  sentences.add(gate.acquire("/c"));
  const client = await readFile(join(root, "client", "bench.tsx"), "utf8");
  // The sentences the client picks by a word, not by a call: `skipWords`.
  for (const m of client.matchAll(/^\s+(?:exe|node): "([^"]+)",$/gm)) sentences.add(m[1]);
  const missing = [...sentences].filter((x) => x && !(x in ES_BENCH));
  assert.deepEqual(missing, [], "sentences with no Spanish");
  assert.ok(sentences.size > 50, `${sentences.size} sentences checked`);
  for (const [en, es] of Object.entries(ES_BENCH)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  // The client's own strings are in it, too: every t("…") of client/bench.tsx.
  const own = [...client.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(own.length > 40, `${own.length} strings in the client`);
  assert.deepEqual(own.filter((x) => !(x in ES_BENCH)), [], "client strings with no Spanish");
  assert.ok(sentences.has("Stopping.") && sentences.has("Faro is restarting."));
}

// ── On a real repository ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("bench: git not installed, git sections skipped");
  process.exit(0);
}

const Lab = await load("/server/lab.ts");
const Run = await load("/server/lab-run.ts");
const Bench = await load("/server/bench.ts");
const { baseRef } = await load("/server/hardchecks.ts");
const { trustRepo } = await load("/server/trust.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const lines = async (file) => {
  try {
    return (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const labCopies = async (repo) => {
  const out = [];
  for (const name of await readdir(tmpdir())) {
    if (!/^faro-lab-[0-9a-f]{12}\.json$/.test(name)) continue;
    try {
      if (JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo.toLowerCase().replace(/\\/g, "/") === repo.toLowerCase().replace(/\\/g, "/")) out.push(name);
    } catch {
      // Another run's manifest, gone as we read it.
    }
  }
  return out;
};
/** What a user would notice if the run touched their repo. */
const fingerprint = (repo) => ({ head: git(repo, "rev-parse", "HEAD"), status: git(repo, "status", "--porcelain=v1", "-uall"), staged: git(repo, "ls-files", "-s"), diff: git(repo, "diff"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list"), refs: git(repo, "for-each-ref") });

/**
 * The project's "benchmarks": a node script that logs where it ran and what `src/parse.txt` said, then prints
 * Go-style lines: BenchmarkParse from `src/parse.txt` (ns, with 2 % of jitter unless `src/exact.txt` is there),
 * BenchmarkRender from `src/render.txt` (always exact), and B/op and allocs/op. `src/broken.txt` fails it,
 * `src/hang.txt` makes it wait for ever, `src/extra.txt` adds a benchmark.
 */
const BENCH = `
const fs = require("fs");
const read = (f, d = "") => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return d; } };
if (process.env.BENCH_LOG) fs.appendFileSync(process.env.BENCH_LOG, JSON.stringify({ cwd: process.cwd(), pid: process.pid, parse: read("src/parse.txt") }) + "\\n");
if (fs.existsSync("src/hang.txt")) { setInterval(() => {}, 1000); }
else if (fs.existsSync("src/broken.txt")) { console.error("Error: bench exploded: " + read("src/broken.txt")); process.exit(1); }
else {
  const jitter = () => (fs.existsSync("src/exact.txt") ? 1 : 1 + (Math.random() - 0.5) * 0.04);
  console.log("goos: linux\\ngoarch: amd64\\npkg: example.com/fake");
  console.log("BenchmarkParse-8 \\t 100000\\t " + (Number(read("src/parse.txt", "1000")) * jitter()).toFixed(1) + " ns/op\\t " + read("src/bytes.txt", "128") + " B/op\\t 3 allocs/op");
  console.log("BenchmarkRender-8 \\t 100000\\t " + Number(read("src/render.txt", "5000")).toFixed(1) + " ns/op\\t 0 B/op\\t 0 allocs/op");
  if (fs.existsSync("src/extra.txt")) console.log("BenchmarkExtra-8 \\t 1000\\t 99 ns/op");
  console.log("PASS");
}
`;
/** A command that prints nothing a benchmark reader knows, after waiting `src/wait.txt` milliseconds. */
const PLAIN = `
const fs = require("fs");
const read = (f, d = "") => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return d; } };
if (process.env.BENCH_LOG) fs.appendFileSync(process.env.BENCH_LOG, JSON.stringify({ cwd: process.cwd(), pid: process.pid, wait: read("src/wait.txt") }) + "\\n");
const ms = Number(read("src/wait.txt", "0"));
if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
console.log("hello, nothing to read here");
`;

/** A repo with the benchmarks and `files` committed on `main`, then a `feature` branch with one unrelated commit. */
async function makeRepo(files = {}, { feature = true } = {}) {
  const repo = await tmp("faro-bench-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "bench.js", BENCH);
  await put(repo, "plain.js", PLAIN);
  await put(repo, "src/parse.txt", "1000");
  await put(repo, "src/render.txt", "5000");
  for (const [rel, body] of Object.entries(files)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  if (feature) {
    git(repo, "checkout", "-q", "-b", "feature");
    await put(repo, "NOTES.md", "notes\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "notes");
  }
  return repo;
}
const setupOf = (over = {}) => ({ command: "node bench.js", format: "auto", file: null, label: "node bench.js", source: "a test", rounds: 2, minChange: 5, ...over });
const logOf = async () => join(await tmp("faro-bench-log-"), "runs.jsonl");
async function go(repo, over = {}, ctx = {}) {
  const log = await logOf();
  process.env.BENCH_LOG = log;
  const base = await baseRef(repo);
  assert.ok(base, "a base");
  const core = await Bench.benchWith({ cwd: repo, base, setup: setupOf(over), ...ctx }).catch((e) => ({ threw: e }));
  return { core, log, base };
}
const rowOf = (core, name) => core.benchmarks.find((r) => r.name === name);

// A slower benchmark and one that stays the same, in the order old, new, new, old.
{
  const repo = await makeRepo();
  await put(repo, "src/parse.txt", "1400");
  const before = fingerprint(repo);
  const steps = [];
  const { core, log, base } = await go(repo, { rounds: 3 }, { step: (code, n, of) => steps.push([code, n, of]) });
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  assert.deepEqual([core.verdict, core.why, core.format, core.rounds, core.endedEarly, core.failedOn], ["slower", B.benchWhy.slower, "go", { done: 3, planned: 3 }, false, null]);
  assert.deepEqual(core.benchmarks.map((r) => [r.name, r.verdict]), [["BenchmarkParse", "slower"], ["BenchmarkRender", "same"]]);
  assert.deepEqual(core.counts, { slower: 1, faster: 0, same: 1, noisy: 0 });
  const parse = rowOf(core, "BenchmarkParse");
  assert.ok(parse.change > 0.3 && parse.change < 0.5 && parse.lo > 0.05, JSON.stringify(parse));
  assert.deepEqual([parse.runs, parse.bytes, parse.allocs], [{ old: 6, now: 6 }, { old: 128, now: 128 }, { old: 3, now: 3 }], "6 timings a side from 3 rounds, with Go's memory facts");
  assert.equal(rowOf(core, "BenchmarkRender").change, 0);
  assert.equal(core.base, base.slice(0, 12));
  assert.equal(core.tree, await Lab.treeOf(repo), "the id of the files it ran on");
  assert.deepEqual([core.added, core.removed], [[], []]);
  // The order, from what each run logged: one untimed run on each side, then old, new, new, old three times.
  const ran = await lines(log);
  assert.deepEqual(ran.map((r) => r.parse), ["1000", "1400", ...Array.from({ length: 3 }, () => ["1000", "1400", "1400", "1000"]).flat()]);
  assert.equal(new Set(ran.map((r) => r.cwd)).size, 2, "two copies, both kept until the end");
  assert.ok(ran.every((r) => r.cwd.toLowerCase() !== repo.toLowerCase()), "never in your folder");
  assert.deepEqual(steps.map((s) => s[0]).filter((c, i, all) => c !== all[i - 1]), ["copy-old", "copy-new", "warm-old", "warm-new", "round", "read"]);
  assert.deepEqual(steps.filter((s) => s[0] === "round"), [["round", 1, 3], ["round", 2, 3], ["round", 3, 3]]);
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  assert.match(B.benchSummary({ ...core, minChange: 5 }), /^Benchmarks: 1 slower \(BenchmarkParse \+\d+ %\), 1 the same$/);
}

// Faster, the same, and a benchmark that is only on one side.
{
  const repo = await makeRepo({ "src/exact.txt": "1" });
  await put(repo, "src/parse.txt", "600");
  await put(repo, "src/extra.txt", "1");
  await put(repo, "src/bytes.txt", "256");
  const { core } = await go(repo);
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  assert.deepEqual([core.verdict, core.benchmarks.map((r) => [r.name, r.verdict])], ["faster", [["BenchmarkParse", "faster"], ["BenchmarkRender", "same"]]]);
  assert.deepEqual([core.added, core.removed], [["BenchmarkExtra"], []], "a benchmark the new code added is named, not compared");
  // Bytes and allocations are facts, not verdicts: a change in them rides along.
  assert.deepEqual([rowOf(core, "BenchmarkParse").bytes, rowOf(core, "BenchmarkParse").allocs, rowOf(core, "BenchmarkRender").bytes], [{ old: 128, now: 256 }, { old: 3, now: 3 }, { old: 0, now: 0 }]);
  const same = await go(await makeRepo({ "src/exact.txt": "1" }));
  assert.equal(same.core.verdict, "same");
  assert.equal(B.benchSummary({ ...same.core, minChange: 5 }), "Benchmarks: all 2 the same within 5 %");
  assert.equal((await labCopies(repo)).length, 0);
}

// A command that fails on a side claims nothing, and says which.
{
  const repo = await makeRepo();
  await put(repo, "src/broken.txt", "oops");
  const log = await logOf();
  process.env.BENCH_LOG = log;
  const base = await baseRef(repo);
  const now = await Bench.benchWith({ cwd: repo, base, setup: setupOf() });
  assert.deepEqual([now.verdict, now.why, now.failedOn, now.benchmarks, now.rounds.done], ["failed", B.benchWhy.nowFailed, "now", [], 0]);
  assert.match(now.tail, /bench exploded: oops/);
  assert.ok(!now.tail.includes(repo) && !/faro-lab-/.test(now.tail), "where Faro put the copy isn't shown");
  assert.equal((await lines(log)).length, 2, "the untimed run on each side, and nothing more");
  assert.equal(B.benchSummary({ ...now, minChange: 5 }), null);
  assert.equal((await labCopies(repo)).length, 0);

  // Failing on the old code: nothing to compare with, and the new side isn't run.
  const old = await makeRepo({ "src/broken.txt": "was broken" });
  git(old, "rm", "-q", "-f", "src/broken.txt");
  const log2 = await logOf();
  process.env.BENCH_LOG = log2;
  const base2 = await baseRef(old);
  const failedOld = await Bench.benchWith({ cwd: old, base: base2, setup: setupOf() });
  assert.deepEqual([failedOld.verdict, failedOld.why, failedOld.failedOn], ["failed", B.benchWhy.oldFailed, "old"]);
  assert.match(failedOld.tail, /was broken/);
  assert.equal((await lines(log2)).length, 1);
  assert.equal((await labCopies(old)).length, 0);
}

// No benchmarks to read: with a form named it is "No benchmarks", otherwise the whole command is timed.
{
  const repo = await makeRepo({ "src/wait.txt": "20" });
  await put(repo, "src/wait.txt", "20");
  await put(repo, "src/other.txt", "1");
  const none = await go(repo, { command: "node plain.js", format: "go" });
  assert.deepEqual([none.core.verdict, none.core.why, none.core.format], ["no-benchmarks", B.benchWhy.noneBoth, "go"]);
  assert.equal(none.core.rounds.done, 0);
  assert.equal(B.benchSummary({ ...none.core, minChange: 5 }), null);
  assert.equal((await lines(none.log)).length, 2, "only the untimed runs");

  // Old code that prints benchmarks and new code that doesn't: not "failed" (it exited 0), but no claim.
  const gone = await makeRepo();
  await put(gone, "bench.js", "console.log('nothing');\n");
  const lost = await go(gone, { format: "go" });
  assert.deepEqual([lost.core.verdict, lost.core.why, lost.core.removed], ["no-benchmarks", B.benchWhy.noneNow, ["BenchmarkParse", "BenchmarkRender"]]);

  // Two forms that share no name.
  const renamed = await makeRepo();
  await put(renamed, "bench.js", BENCH.replace(/BenchmarkParse/g, "BenchmarkParsing").replace(/BenchmarkRender/g, "BenchmarkRendering"));
  const apart = await go(renamed, { format: "go" });
  assert.deepEqual([apart.core.verdict, apart.core.why, apart.core.added.length, apart.core.removed.length], ["no-benchmarks", B.benchWhy.noneShared, 2, 2]);

  // The whole command, timed by Faro: one benchmark named for the command.
  const whole = await go(repo, { command: "node plain.js", label: "plain run" });
  assert.equal(whole.core.threw, undefined, String(whole.core.threw?.stack));
  assert.equal(whole.core.format, "whole");
  assert.deepEqual(whole.core.benchmarks.map((r) => r.name), ["plain run"]);
  assert.deepEqual(whole.core.benchmarks[0].runs, { old: 4, now: 4 }, "two timed rounds, two timings of each side in each");
  assert.ok(whole.core.benchmarks[0].old > 5e6 && whole.core.benchmarks[0].old < 2e9, "milliseconds of a real run, in nanoseconds");
  assert.equal((await labCopies(repo)).length, 0);
}

// The whole command, many times slower: slower, or too noisy to say, and never the same or faster.
{
  // Starting node is part of every whole-command timing, and on Windows under load it can cost a few
  // hundred milliseconds. The waits are large enough that the process start can't mask the difference.
  const repo = await makeRepo({ "src/wait.txt": "100" });
  await put(repo, "src/wait.txt", "1500");
  const { core } = await go(repo, { command: "node plain.js", label: "plain run" });
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  // Starting a process on a busy computer is noisy: a claim of slower and a refusal to make one are both honest, and the size of the change is what it is.
  assert.ok(core.benchmarks[0].change > 1, String(core.benchmarks[0].change));
  assert.ok(["slower", "noisy"].includes(core.verdict), core.verdict);
  assert.equal(core.benchmarks[0].verdict, core.verdict);
  if (core.verdict === "slower") assert.match(B.benchSummary({ ...core, minChange: 5 }), /^Benchmarks: 1 slower \(plain run \+\d+ %\)$/);
  else assert.equal(B.benchSummary({ ...core, minChange: 5 }), null);
}

// The time limit: what was done is kept, a round that was cut short isn't, and too little says nothing.
{
  const repo = await makeRepo({ "src/wait.txt": "250" });
  await put(repo, "NOTES.md", "changed\n");
  const { core } = await go(repo, { command: "node plain.js", rounds: 15 }, { totalTimeoutMs: 5000 });
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  assert.equal(core.rounds.planned, 15);
  assert.ok(core.rounds.done < 15);
  if (core.rounds.done >= 2) {
    assert.equal(core.endedEarly, true, "the limit ended it");
    assert.ok(["same", "noisy"].includes(core.verdict), core.verdict);
    assert.deepEqual(core.benchmarks[0].runs, { old: 2 * core.rounds.done, now: 2 * core.rounds.done }, "only whole rounds count");
    assert.ok(core.benchmarks[0].runs.old >= 4);
  } else assert.deepEqual([core.verdict, [B.benchWhy.timeUp, B.benchWhy.tooSlow].includes(core.why)], ["stopped", true], "a slow computer: not even two rounds fit");
  assert.equal((await labCopies(repo)).length, 0);

  // Each run takes so long that two rounds can't fit: said before a round is spent on it, with nothing claimed.
  const slowRepo = await makeRepo({ "src/wait.txt": "600" });
  await put(slowRepo, "NOTES.md", "changed\n");
  const slowLog = await logOf();
  process.env.BENCH_LOG = slowLog;
  const slowBase = await baseRef(slowRepo);
  const tooSlow = await Bench.benchWith({ cwd: slowRepo, base: slowBase, setup: setupOf({ command: "node plain.js" }), totalTimeoutMs: 3000 });
  assert.deepEqual([tooSlow.verdict, tooSlow.why, tooSlow.benchmarks, tooSlow.rounds.done], ["stopped", B.benchWhy.tooSlow, [], 0]);
  assert.equal((await lines(slowLog)).length, 2, "the untimed run on each side, and no round");
  assert.equal(B.benchSummary({ ...tooSlow, minChange: 5 }), null);
  assert.equal((await labCopies(slowRepo)).length, 0);

  const early = await go(repo, { command: "node plain.js" }, { totalTimeoutMs: 1200 });
  assert.deepEqual([early.core.verdict, [B.benchWhy.timeUp, B.benchWhy.tooSlow].includes(early.core.why), early.core.benchmarks, early.core.rounds.done], ["stopped", true, [], 0]);
  assert.equal(B.benchSummary({ ...early.core, minChange: 5 }), null);
  assert.equal((await labCopies(repo)).length, 0);
}

// A Stop kills the command in progress, removes both copies, and ends as Stopped; a command that runs past its time is "failed".
{
  const repo = await makeRepo();
  await put(repo, "src/hang.txt", "1");
  const log = await logOf();
  process.env.BENCH_LOG = log;
  const base = await baseRef(repo);
  const ctl = new AbortController();
  const running = Bench.benchWith({ cwd: repo, base, setup: setupOf(), signal: ctl.signal });
  // The hang is in your files only: the old code answers, then yours waits.
  const second = await waitFor("your files' run to start", async () => (await lines(log))[1]);
  ctl.abort();
  await assert.rejects(() => running, (e) => e instanceof Run.Stopped);
  await waitFor("the command to be gone", () => !alive(second.pid), 10_000);
  assert.equal((await lines(log)).length, 2, "nothing started after the stop");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => Bench.benchWith({ cwd: repo, base, setup: setupOf(), signal: early.signal }), (e) => e instanceof Run.Stopped);
  await assert.rejects(() => Bench.benchWith({ cwd: repo, base, setup: setupOf(), stopped: () => true }), (e) => e instanceof Run.Stopped);
  assert.equal((await lines(log)).length, 2);

  // Past its time on your files only.
  const slowLog = await logOf();
  process.env.BENCH_LOG = slowLog;
  const slow = await Bench.benchWith({ cwd: repo, base, setup: setupOf(), runTimeoutMs: 1500 });
  assert.deepEqual([slow.verdict, slow.why, slow.failedOn], ["failed", B.benchWhy.nowSlow, "now"]);
  const ranSlow = await lines(slowLog);
  assert.equal(ranSlow.length, 2);
  await waitFor("the command to be gone", () => !alive(ranSlow[1].pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);

  // Past the job's own time on the first run: the time was up, not the command slow.
  const capLog = await logOf();
  process.env.BENCH_LOG = capLog;
  const cap = await Bench.benchWith({ cwd: repo, base, setup: setupOf(), totalTimeoutMs: 1500 });
  assert.deepEqual([cap.verdict, cap.why, cap.failedOn], ["stopped", B.benchWhy.timeUp, null]);
  const ranCap = await lines(capLog);
  await waitFor("the command to be gone", () => ranCap.every((r) => !alive(r.pid)), 10_000);
  assert.equal(Bench.TOTAL_TIMEOUT_MS, 15 * 60_000);
  assert.equal(Bench.RUN_LIMIT_MS, 5 * 60_000);
}

// Nothing changed: the benchmarks are the same, and nothing is run.
{
  const repo = await makeRepo({}, { feature: false });
  const log = await logOf();
  process.env.BENCH_LOG = log;
  const base = await baseRef(repo);
  const core = await Bench.benchWith({ cwd: repo, base, setup: setupOf() });
  assert.deepEqual([core.verdict, core.why, core.benchmarks, core.tree === (await Lab.treeOf(repo))], ["same", B.benchWhy.noChanges, [], true]);
  assert.equal((await lines(log)).length, 0);
  assert.equal(B.benchSummary({ ...core, minChange: 5 }), null, "nothing was compared, so there is no line");
}

// What the repo's own files show.
{
  const go = await tmp("faro-bench-go-");
  git(go, "init", "-q", "-b", "main");
  await put(go, "go.mod", "module example.com/x\n\ngo 1.22\n");
  await put(go, "x_test.go", "package x\n\nimport \"testing\"\n\nfunc TestX(t *testing.T) {}\n\nfunc BenchmarkParse(b *testing.B) {\n\tfor i := 0; i < b.N; i++ {\n\t}\n}\n");
  let facts = await Bench.benchFacts(go);
  assert.deepEqual([facts.goBenchmarks, typeof facts.exe.go], [true, "boolean"]);
  const found = await Bench.benchSetup(go);
  if (facts.exe.go) assert.deepEqual([found.setup.command, found.setup.format], [B.GO_COMMAND, "go"]);
  else assert.deepEqual([found.setup, found.skipped, found.why], [null, [{ label: "Go", why: "exe" }], B.benchWhy.noBench]);
  // A test that is named like a benchmark but isn't one, and a folder with a go.mod but no benchmark.
  const lower = await tmp("faro-bench-go2-");
  git(lower, "init", "-q", "-b", "main");
  await put(lower, "go.mod", "module example.com/y\n");
  await put(lower, "y_test.go", "package y\n\nfunc Benchmarkish(b *testing.B) {}\n\nfunc BenchmarkNoArg() {}\n\n// func BenchmarkCommented(b *testing.B) {}\n");
  assert.equal((await Bench.benchFacts(lower)).goBenchmarks, false);
  // No go.mod: not a module Faro can run `go test ./...` in.
  const loose = await tmp("faro-bench-go3-");
  git(loose, "init", "-q", "-b", "main");
  await put(loose, "z_test.go", "package z\n\nfunc BenchmarkZ(b *testing.B) {}\n");
  assert.equal((await Bench.benchFacts(loose)).goBenchmarks, false);

  const node = await tmp("faro-bench-node-");
  git(node, "init", "-q", "-b", "main");
  await put(node, "package.json", JSON.stringify({ scripts: { bench: "node bench.js" }, devDependencies: { vitest: "^3" } }));
  await put(node, "src/sort.bench.ts", "import { bench } from 'vitest';\n");
  facts = await Bench.benchFacts(node);
  assert.deepEqual([facts.benchFiles, facts.bins], [true, []], "the files are there, vitest isn't installed");
  let state = await Bench.benchSetup(node);
  assert.deepEqual([state.setup.command, state.setup.format, state.skipped], ["npm run bench", "auto", [{ label: "Vitest", why: "node" }]]);
  await put(node, "node_modules/.bin/vitest", "");
  await put(node, "node_modules/.bin/vitest.cmd", "");
  git(node, "add", "-A");
  facts = await Bench.benchFacts(node);
  assert.deepEqual(facts.bins, ["vitest"]);
  state = await Bench.benchSetup(node);
  assert.equal(state.setup.command, B.VITEST_COMMAND);
  assert.deepEqual(state.also, [{ command: "npm run bench", source: "package.json: bench script" }]);

  // Python, Rust: the signs in the files; a bare folder shows nothing.
  const mixed = await tmp("faro-bench-mixed-");
  git(mixed, "init", "-q", "-b", "main");
  await put(mixed, "requirements-dev.txt", "pytest\npytest-benchmark==4.0.0\n");
  await put(mixed, "Cargo.toml", '[dev-dependencies]\ncriterion = "0.5"\n');
  await put(mixed, "benches/parse.rs", "fn main() {}\n");
  facts = await Bench.benchFacts(mixed);
  assert.deepEqual([facts.benchesDir, /criterion/.test(facts.cargoToml), facts.python.map((p) => p.name)], [true, true, ["requirements-dev.txt"]]);
  const bare = await tmp("faro-bench-bare-");
  git(bare, "init", "-q", "-b", "main");
  await put(bare, "a.js", "1;\n");
  assert.deepEqual(await Bench.benchSetup(bare), { setup: null, also: [], skipped: [], why: B.benchWhy.noBench });
  assert.deepEqual((await Bench.benchSetup("relative/dir")).setup, null);
}

// The daemon side: the command, trust, the job, the stored result, Tell the agent, Stop.
{
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
  const gate = new Lab.LabGate(2);
  const wire = Bench.registerBench(server, { gate });
  for (const name of ["faro.bench.state", "faro.bench.run", "faro.bench.stop", "faro.bench.tell"]) assert.ok(handlers.has(name), name);

  const CONFIG = (command, more = {}) => JSON.stringify({ bench: { command, rounds: 3, minChange: 5, ...more } });
  const repo = await makeRepo({ ".faro/config.json": CONFIG("node bench.js") });
  const head = git(repo, "rev-parse", "HEAD");
  const meta = { "faro.rewind": [{ id: "t1", n: 1, at: new Date().toISOString(), p: "make it faster", head, stash: null, branch: "feature", cwd: repo, files: 1 }] };
  const sent = [];
  let status = "idle";
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "A", status, cwd: repo, metadata: meta } }),
        current: () => ({ id: "A", status, cwd: repo, metadata: meta }),
        setMetadata: async (patch) => {
          for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(patch)))) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
        },
        timeline: { append: async () => undefined },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const idle = (dir) => waitFor("the job to end", async () => !(await call("faro.bench.state", { cwd: dir }, paseo)).job);

  // Untrusted .faro files mean no command at all: a detected one would run something other than what the trust card shows.
  let state = await call("faro.bench.state", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([state.setup, state.why, state.job, state.result, state.turns], [null, B.benchWhy.untrusted, null, null, 1]);
  assert.deepEqual(await call("faro.bench.run", { cwd: repo, agentId: "A", scope: "branch" }, paseo), { ok: false, message: B.benchWhy.untrusted });
  await trustRepo(repo);
  state = await call("faro.bench.state", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual(state.setup, { command: "node bench.js", format: "auto", source: ".faro/config.json → bench", rounds: 3, minChange: 5 });
  assert.deepEqual([state.why, state.also, state.skipped], [null, [], []]);
  assert.deepEqual(await call("faro.bench.state", { cwd: "relative/dir" }, paseo).then((s) => [s.setup, s.job]), [null, null]);
  assert.deepEqual(await call("faro.bench.run", { cwd: "relative/dir", scope: "branch" }, paseo), { ok: false, message: "The folder must be an absolute path." });

  // A bench setting Faro refused means nothing runs, not a detected benchmark instead.
  const refused = await tmp("faro-bench-refused-");
  await put(refused, ".faro/config.json", CONFIG("node bench.js", { rounds: 99 }));
  await put(refused, "package.json", JSON.stringify({ scripts: { bench: "node bench.js" } }));
  await trustRepo(refused);
  state = await call("faro.bench.state", { cwd: refused }, paseo);
  assert.deepEqual([state.setup, state.why], [null, B.benchWhy.badConfig]);
  // A trusted config with no `bench` leaves detection to the repo's own files.
  const other = await tmp("faro-bench-other-");
  git(other, "init", "-q", "-b", "main");
  await put(other, ".faro/config.json", JSON.stringify({ rules: ["x"] }));
  await put(other, "package.json", JSON.stringify({ scripts: { benchmark: "node run.js" } }));
  await trustRepo(other);
  assert.equal((await call("faro.bench.state", { cwd: other }, paseo)).setup.command, "npm run benchmark");
  // No main branch to compare with.
  const lonely = await tmp("faro-bench-lonely-");
  git(lonely, "init", "-q", "-b", "trunk");
  await put(lonely, ".faro/config.json", CONFIG("node bench.js"));
  await put(lonely, "bench.js", BENCH);
  git(lonely, "add", "-A");
  git(lonely, "commit", "-q", "-m", "base");
  await trustRepo(lonely);
  assert.deepEqual(await call("faro.bench.run", { cwd: lonely, scope: "branch" }, paseo), { ok: false, message: B.benchWhy.noMain });
  // "Last turn" needs a turn Faro kept.
  assert.deepEqual(await call("faro.bench.run", { cwd: repo, agentId: null, scope: "turn" }, paseo), { ok: false, message: B.benchWhy.noTurn });

  // Nothing to tell before there is a result.
  assert.deepEqual(await call("faro.bench.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "There is no result to send.", queued: false });

  // A run against the turn that was kept: one per folder, the step, the result, your folder as it was, the gate free again.
  await put(repo, "src/parse.txt", "1500");
  const before = fingerprint(repo);
  const log = await logOf();
  process.env.BENCH_LOG = log;
  const started = await call("faro.bench.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual(started, { ok: true, message: "Timing your benchmarks on the old code and on your files, in throwaway copies. Your files aren't touched." });
  const again = await call("faro.bench.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([again.ok, /already/.test(again.message)], [false, true], "one run per folder");
  state = await call("faro.bench.state", { cwd: repo, agentId: "A" }, paseo);
  assert.ok(state.job?.startedAt);
  assert.equal(state.job.scope, "turn");
  assert.ok(["copy-old", "copy-new", "warm-old", "warm-new", "round", "read"].includes(state.job.step.code), state.job.step.code);
  await idle(repo);
  state = await call("faro.bench.state", { cwd: repo, agentId: "A" }, paseo);
  const r = state.result;
  assert.deepEqual([r.verdict, r.scope, r.turn, r.command, r.source, r.format, r.failedOn, r.canTell, r.counts], ["slower", "turn", 1, "node bench.js", ".faro/config.json → bench", "go", null, true, { slower: 1, faster: 0, same: 1, noisy: 0 }]);
  assert.deepEqual([r.rounds, r.minChange, r.total, r.endedEarly], [{ done: 3, planned: 3 }, 5, 2, false]);
  assert.equal(r.base, head.slice(0, 12), "the old code is the checkpoint before the turn");
  assert.deepEqual(r.benchmarks.map((b) => [b.name, b.verdict]), [["BenchmarkParse", "slower"], ["BenchmarkRender", "same"]]);
  assert.equal(r.tree, await Lab.treeOf(repo), "the id of the files it ran on, for a later look");
  assert.deepEqual(Bench.latestBench(repo), r, "the last result for the folder");
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, "plain JSON");
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(gate.size, 0, "the lab's gate is free again");
  assert.equal(Bench.latestBench(lonely), null);
  // What Checked by Faro reads: the line, and the id of the files it is about.
  assert.match(B.benchSummary(r), /^Benchmarks: 1 slower \(BenchmarkParse \+\d+ %\), 1 the same$/);

  // Tell the agent: sent now when it is idle, queued behind a running turn, once.
  const told = await call("faro.bench.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([told.ok, told.queued, told.message], [true, false, "Sent to the agent."]);
  assert.match(sent[0], /`node bench\.js`/);
  assert.match(sent[0], /^BenchmarkParse: \d+(\.\d+)? (?:ns|µs) -> \d+(\.\d+)? (?:ns|µs) \(\+\d+(\.\d)? %, 95 % interval \+\d+(\.\d)? to \+\d+(\.\d)? %\)$/m);
  assert.doesNotMatch(sent[0], /BenchmarkRender/);
  assert.match(sent[0], /Check whether the slowdown is expected/);
  status = "running";
  const queued = await call("faro.bench.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([queued.ok, queued.queued], [true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  assert.equal(sent.length, 1, "nothing was sent into a running turn");
  const twice = await call("faro.bench.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([twice.ok, twice.queued, /already queued/.test(twice.message)], [true, true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  status = "idle";
  assert.deepEqual(await call("faro.bench.tell", { cwd: repo, agentId: "A" }, { agents: { ref: () => ({ refresh: async () => undefined, current: () => null, setMetadata: async () => undefined, timeline: { append: async () => undefined }, send: async () => undefined }) } }), { ok: false, message: "That agent is gone.", queued: false });

  // A result that got faster has nothing to tell.
  await put(repo, "src/parse.txt", "700");
  assert.equal((await call("faro.bench.run", { cwd: repo, agentId: null, scope: "branch" }, paseo)).ok, true);
  await idle(repo);
  const faster = (await call("faro.bench.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([faster.verdict, faster.scope, faster.turn, faster.canTell], ["faster", "branch", null, false]);
  assert.deepEqual(await call("faro.bench.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "This result has nothing to tell the agent.", queued: false });

  // A command that fails is an answer, in words, with what it printed.
  await put(repo, "src/broken.txt", "oops");
  assert.equal((await call("faro.bench.run", { cwd: repo, scope: "branch" }, paseo)).ok, true);
  await idle(repo);
  const failed = (await call("faro.bench.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([failed.verdict, failed.why, failed.failedOn, failed.canTell, failed.benchmarks], ["failed", B.benchWhy.nowFailed, "now", false, []]);
  assert.match(failed.tail, /bench exploded/);
  await rm(join(repo, "src", "broken.txt"));

  // Stop: the command in progress is killed, the copies removed, and the last result stands.
  assert.deepEqual(await call("faro.bench.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });
  await put(repo, "src/hang.txt", "1");
  const hangLog = await logOf();
  process.env.BENCH_LOG = hangLog;
  assert.equal((await call("faro.bench.run", { cwd: repo, scope: "branch" }, paseo)).ok, true);
  const pid = (await waitFor("your files' run to start", async () => (await lines(hangLog))[1])).pid;
  await waitFor("the step to be an untimed run", async () => /^warm-/.test((await call("faro.bench.state", { cwd: repo }, paseo)).job?.step.code ?? ""));
  assert.deepEqual(await call("faro.bench.stop", { cwd: repo }, paseo), { ok: true, message: "Stopping." });
  assert.equal((await call("faro.bench.state", { cwd: repo }, paseo)).job?.stopping ?? true, true);
  await idle(repo);
  await waitFor("the command to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal((await call("faro.bench.state", { cwd: repo }, paseo)).result.why, B.benchWhy.nowFailed, "a stopped run leaves the last result alone");
  assert.equal(gate.size, 0);

  // The lab's gate is shared: a job in the same repository makes this one wait for its turn.
  const hold = gate.acquire(repo);
  assert.equal(typeof hold, "function");
  const refusedRun = await call("faro.bench.run", { cwd: repo, scope: "branch" }, paseo);
  assert.deepEqual([refusedRun.ok, /already running/.test(refusedRun.message)], [false, true]);
  hold();

  // Dispose stops what is running.
  const hangLog2 = await logOf();
  process.env.BENCH_LOG = hangLog2;
  assert.equal((await call("faro.bench.run", { cwd: repo, scope: "branch" }, paseo)).ok, true);
  const pid2 = (await waitFor("the command to start again", async () => (await lines(hangLog2))[1])).pid;
  wire.dispose();
  await waitFor("the command to be gone", () => !alive(pid2), 10_000);
  await waitFor("the gate to be free", () => gate.size === 0, 15_000);
  assert.deepEqual(await call("faro.bench.run", { cwd: repo, scope: "branch" }, paseo), { ok: false, message: "Faro is restarting." });
  assert.equal((await labCopies(repo)).length, 0);
}

// Only the last result of each of 20 folders is kept, and a stored result that doesn't fit the contract is ignored.
{
  const { faroState } = await load("/server/state.ts");
  const rec = (n) => ({ at: `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`, scope: "branch", turn: null, base: "abc", command: "node bench.js", source: "x", format: "go", verdict: "same", why: B.benchWhy.same, minChange: 5, rounds: { done: 3, planned: 3 }, endedEarly: false, secs: 3, benchmarks: [], total: 0, counts: { slower: 0, faster: 0, same: 0, noisy: 0 }, added: [], addedTotal: 0, removed: [], removedTotal: 0, failedOn: null, tail: "", tree: null, canTell: false });
  for (let i = 0; i < 25; i++) Bench.noteBench(`/folder/${i}`, rec(i));
  assert.equal(Object.keys(faroState.get("benchResults")).length, 20);
  assert.equal(Bench.latestBench("/folder/0"), null, "the oldest went");
  assert.equal(Bench.latestBench("/folder/24").at, rec(24).at);
  Bench.noteBench("/folder/24", { ...rec(24), verdict: "slower" });
  assert.equal(Bench.latestBench("/folder/24").verdict, "slower", "one result per folder");
  assert.equal(Object.keys(faroState.get("benchResults")).length, 20);
  faroState.set("benchResults", { ...faroState.get("benchResults"), "/folder/23": { nonsense: true } });
  assert.equal(Bench.latestBench("/folder/23"), null, "an old or damaged result is not shown");
}

for (const dir of made) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
console.log("bench: all sections passed");
