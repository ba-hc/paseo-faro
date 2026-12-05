// 1.26 performance budget: ~1 ms synchronous activation with nothing left behind by an immediate
// unload, GenUI parsing inside a 180 Hz frame, the RAM telemetry (1.27: no limits, idle cleaners only)
// and the shipped bundle under 200 MB, the 180 Hz CSS rules, and compressToolOutput's token savings.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);
const B = await mod("scripts/bench-perf.mjs");

test("contribute(host) activates synchronously in well under 5 ms and a quick unload leaks nothing", async () => {
  const a = await B.benchActivation(20);
  assert.equal(a.runs, 20);
  const seen = `(p50 ${a.p50Ms}, p95 ${a.p95Ms}, min ${a.minMs}, cold ${a.coldMs})`;
  // The best run is the work itself: scheduler preemption only ever adds time, so min stays strict
  // everywhere. A real regression (eager Shiki or wasm, a sync disk scan) costs 80-200+ ms even at min.
  assert.ok(a.minMs < B.BUDGETS.activationP50Ms, `activation min ${a.minMs} ms ${seen}`);
  // 1.26: under CI, `node --test` runs ~80 files on 2 shared vCPUs; a Windows runner showed p50 5.7 ms
  // with min 2.4 ms. The median gets 3x headroom there; uncontended (and bench-perf.mjs) keeps 5 ms.
  const p50Budget = process.env.CI ? 3 * B.BUDGETS.activationP50Ms : B.BUDGETS.activationP50Ms;
  assert.ok(a.p50Ms < p50Budget, `activation p50 ${a.p50Ms} ms over ${p50Budget} ms ${seen}`);
  assert.equal(a.deferredInits, 1, "the wasm start and RAM guard wait for one setImmediate");
  assert.equal(a.leakedImmediates, 0, "disposed before it fired: the deferred start is cancelled");
});

test("contribute defers wasm and the RAM guard, and its cleanup cancels and disposes them", async () => {
  const src = await readFile(join(root, "server/plugin/contribute.ts"), "utf8");
  assert.match(src, /setImmediate\(/);
  assert.match(src, /clearImmediate\(deferred\)/);
  assert.match(src, /guard\?\.dispose\(\)/);
  assert.doesNotMatch(src.slice(0, src.indexOf("const deferred")), /initWasm\(\)/, "no wasm start before the deferral");
});

test("parseGenUi fits the 180 Hz frame: prose < 0.1 ms p95, table + widgets < 1 ms p95", async () => {
  const g = await B.benchGenUi(300);
  const { FRAME_BUDGET_MS } = await import(pathToFileURL(join(root, "client/ui/depth.ts")).href).catch(() => ({ FRAME_BUDGET_MS: 5.55 }));
  assert.equal(g.plain.widgets, 0, "plain prose gives no card");
  assert.ok(g.plain.p95Ms < B.BUDGETS.genuiPlainP95Ms, `plain p95 ${g.plain.p95Ms} ms`);
  assert.ok(g.complex.widgets >= 4, `complex card has ${g.complex.widgets} widgets (${g.complex.kinds})`);
  assert.ok(g.complex.p95Ms < B.BUDGETS.genuiComplexP95Ms, `complex p95 ${g.complex.p95Ms} ms`);
  assert.ok(g.complex.p95Ms < FRAME_BUDGET_MS, `inside the ${FRAME_BUDGET_MS} ms frame`);
});

test("RamGuard telemetry: soft cleaners past the 160 MB mark, hard ones and gc past 200 MB, unref'd timer, clean dispose", async () => {
  const { RamGuard, RAM_SOFT_MB, RAM_HARD_MB } = await mod("server/ram-guard.ts");
  assert.equal(RAM_SOFT_MB, 160);
  assert.equal(RAM_HARD_MB, 200);
  const MB = 1024 * 1024;
  let rss = 100;
  let now = 0;
  const calls = [];
  let gc = 0;
  const guard = new RamGuard({ read: () => ({ rss: rss * MB, heapUsed: 30 * MB, external: 2 * MB }), gc: () => gc++, now: () => now });
  guard.registerEvictor("cache", () => calls.push("cache"));
  guard.registerEvictor("async", async () => {
    calls.push("async");
    throw new Error("an evictor that fails changes nothing");
  });
  guard.registerEvictor("deep", () => calls.push("deep"), "hard");
  assert.deepEqual(guard.evictorNames(), ["cache", "async", "deep"]);

  let s = guard.check();
  assert.equal(s.pressure, "ok");
  assert.deepEqual(calls, []);
  assert.equal(s.budgetMB, 200);
  assert.equal(s.limits, 0, "a mark is a label: nothing is limited");

  rss = 170;
  s = guard.check();
  assert.equal(s.pressure, "soft");
  assert.deepEqual(calls, ["cache", "async"]);
  assert.equal(gc, 0);
  assert.equal(s.lastEvictedAt, 0);

  // Within the cooldown nothing runs again unless forced.
  now = 1_000;
  guard.check();
  assert.equal(calls.length, 2);
  guard.check(true);
  assert.equal(calls.length, 4);

  rss = 230;
  now = 120_000;
  s = guard.check();
  assert.equal(s.pressure, "hard");
  assert.deepEqual(calls.slice(-3), ["cache", "async", "deep"]);
  assert.equal(gc, 1);
  assert.equal(s.evictions, 7);
  assert.equal(s.rssMB, 230);
  assert.equal(s.heapUsedMB, 30);
  assert.equal(s.externalMB, 2);

  guard.start(30_000);
  assert.equal(guard.running, true);
  guard.dispose();
  assert.equal(guard.running, false);
  assert.deepEqual(guard.evictorNames(), []);
  rss = 999;
  guard.check(true);
  assert.equal(calls.length, 7, "a disposed guard evicts nothing");
  await new Promise((r) => setImmediate(r));
});

test("RamGuard.pruneIdle runs only idle cleaners, whatever the reading, and never limits", async () => {
  const { RamGuard } = await mod("server/ram-guard.ts");
  const MB = 1024 * 1024;
  let now = 5;
  const calls = [];
  const guard = new RamGuard({ read: () => ({ rss: 50 * MB, heapUsed: 10 * MB, external: 0 }), gc: () => calls.push("gc"), now: () => now });
  guard.registerEvictor("stale", () => calls.push("stale"), "idle");
  guard.registerEvictor("soft", () => calls.push("soft"));
  guard.registerEvictor("hard", () => calls.push("hard"), "hard");
  assert.deepEqual(guard.evictorNames(), ["stale", "soft", "hard"]);
  assert.equal(guard.pruneIdle(), 1);
  assert.deepEqual(calls, ["stale"], "an idle prune under the marks runs only the idle cleaner, no gc");
  const s = guard.status();
  assert.equal(s.idlePrunes, 1);
  assert.equal(s.lastPrunedAt, 5);
  assert.equal(s.pressure, "ok");
  assert.equal(s.limits, 0);
  // A check under the marks cleans nothing at all.
  guard.check(true);
  assert.deepEqual(calls, ["stale"]);
  guard.dispose();
  assert.equal(guard.pruneIdle(), 0, "a disposed guard prunes nothing");
});

test("contribute registers only idle cleaners: no worktree-pool dispose, no subagent throttle, no hard RAM limit", async () => {
  const src = await readFile(join(root, "server/plugin/contribute.ts"), "utf8");
  const ram = src.slice(src.indexOf("function startRamGuard"));
  assert.ok(ram.length > 0 && ram.includes("new RamGuard()"));
  assert.doesNotMatch(ram, /worktreePool/, "the RAM telemetry never touches the worktree pool");
  assert.doesNotMatch(ram, /"hard"/, "no cleaner waits on a hard limit");
  assert.doesNotMatch(ram, /trimSyntaxCache\(true/, "a highlighter in use is never forced out");
  assert.doesNotMatch(ram, /resetInterrogate|resetBlastRadius|invalidateGitCache\(/, "no live cache is wiped by the telemetry");
  for (const name of ["git-stale", "syntax-idle", "track-flush"]) assert.match(ram, new RegExp(`"${name}"[\\s\\S]*?"idle"`));
  // The pool is disposed only on unload, after the guard is gone.
  const unload = src.slice(src.indexOf("return async () => {"), src.indexOf("function startRamGuard"));
  assert.match(unload, /guard\?\.dispose\(\)[\s\S]*worktreePool\.dispose\(\)/);
  const R = await mod("server/ram-guard.ts");
  assert.doesNotMatch(await readFile(join(root, "server/ram-guard.ts"), "utf8"), /worktreePool|process\.exit|throttle\(/);
  assert.equal(typeof R.pruneIdle, "function");
});

test("the module-level guard: registerEvictor / checkRam / disposeRamGuard", async () => {
  const R = await mod("server/ram-guard.ts");
  const remove = R.registerEvictor("x", () => undefined);
  const s = R.checkRam();
  assert.ok(["ok", "soft", "hard"].includes(s.pressure));
  assert.ok(s.rssMB > 0 && s.heapUsedMB > 0);
  remove();
  assert.deepEqual(R.ramGuard().evictorNames(), []);
  R.disposeRamGuard();
});

test("the RAM guard's evictors trim the Shiki cache: idle or forced, the highlighter goes", async () => {
  const S = await mod("server/syntax.ts");
  const out = S.colourPieces("tsx", false, ["const a: number = 1;"]);
  assert.ok(out.pieces[0], "coloured");
  assert.equal(S.syntaxWarm(), true);
  assert.equal(S.trimSyntaxCache(false), 1, "the coloured piece is forgotten");
  assert.equal(S.syntaxWarm(), true, "a highlighter in use stays on a soft trim");
  S.trimSyntaxCache(false, Date.now() + S.SYNTAX_IDLE_MS + 1);
  assert.equal(S.syntaxWarm(), false, "an idle one goes");
  assert.ok(S.colourPieces("tsx", false, ["let b = 2;"]).pieces[0], "the next diff builds it again");
  S.trimSyntaxCache(true);
  assert.equal(S.syntaxWarm(), false);
});

test("the shipped server bundle stays under 200 MB resident after activation", { skip: !B.liveBundleRss }, () => {
  const live = B.liveBundleRss(1000);
  if (live === null) return; // bundle not built: covered by tests/bundle.test.mjs
  assert.ok(!live.error, live.error);
  assert.ok(live.rssMB < B.BUDGETS.rssMB, `bundle RSS ${live.rssMB} MB (node baseline ${live.baselineRssMB} MB)`);
  // 1.26.1: the same shared 2-vCPU contention as the p50 budget above; uncontended keeps 50 ms.
  const activateBudget = process.env.CI ? 150 : 50;
  assert.ok(live.activateMs < activateBudget, `bundle activation ${live.activateMs} ms over ${activateBudget} ms`);
});

test("180 Hz CSS: no steps(), no box-shadow transitions, content-visibility, still + reduced-motion rules", async () => {
  const css = await B.benchCss();
  assert.equal(css.motionHz, 180);
  assert.equal(css.stepsAnimations, 0);
  assert.equal(css.hotBoxShadowTransitions, 0);
  assert.ok(css.contentVisibilityAuto > 0);
  assert.ok(css.stillRules > 0);
  assert.equal(css.reducedMotionBlock, true);
});

test("compressToolOutput saves >= 75% of the tokens and keeps every error, file:line, count and exit code", async () => {
  const c = await B.benchCompress();
  assert.deepEqual(c.missing, []);
  assert.ok(c.savedPct >= B.BUDGETS.compressSavedPct, `saved ${c.savedPct}% (${c.rawTokens} → ${c.compressedTokens})`);
  assert.ok(c.compressedChars <= 4000);
});

test("compressToolOutput: frames, diffs, progress, repeats and the maxChars bound", async () => {
  const C = await mod("shared/compress.ts");
  const empty = C.compressToolOutput("");
  assert.deepEqual(empty, { text: "", rawTokens: 0, compressedTokens: 0, savedPct: 0 });

  const stack = ["TypeError: x is not a function", ...Array.from({ length: 8 }, (_, i) => `    at f${i} (/app/node_modules/lib/index.js:${i + 1}:1)`), "    at main (/app/src/main.ts:12:3)"].join("\n");
  const s = C.compressToolOutput(stack).text;
  assert.match(s, /TypeError: x is not a function/);
  assert.match(s, /f0 .*\n.*f1 .*\n.*f2 /, "first three frames kept");
  assert.doesNotMatch(s, /f5 /);
  assert.match(s, /at main \(\/app\/src\/main\.ts:12:3\)/, "the project's own frame kept");
  assert.match(s, /… 5 dependency frames/);

  const diff = C.compressToolOutput("diff --git a/x.ts b/x.ts\nindex 1a2b3c4..5d6e7f8 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b").text;
  assert.equal(diff, "diff x.ts\n@@ -1 +1 @@\n-a\n+b");

  const noisy = C.compressToolOutput("\u001b[32mCompiling foo v1.0.0\u001b[0m\nDownloading crates ...\nsame\nsame\nsame\n\n\n\nerror[E0308]: mismatched types\n  --> src/lib.rs:4:5\nexit code 101").text;
  assert.equal(noisy, "same (×3)\n\nerror[E0308]: mismatched types\n  --> src/lib.rs:4:5\nexit code 101");

  const passing = C.compressToolOutput("✔ a (1ms)\n✔ b (1ms)\nok 3 - c\n# pass 3\n# fail 0").text;
  assert.equal(passing, "# pass 3\n# fail 0\n(3 passing lines omitted)");

  const long = Array.from({ length: 400 }, (_, i) => (i === 200 ? "Error: the one that matters at src/a.ts:9:1" : `context line ${i} with some words in it`)).join("\n");
  const fit = C.compressToolOutput(long, 1000);
  assert.ok(fit.text.length <= 1000, `${fit.text.length} chars`);
  assert.match(fit.text, /Error: the one that matters at src\/a\.ts:9:1/);
  assert.match(fit.text, /lines omitted/);
  assert.ok(fit.savedPct > 50);
});
