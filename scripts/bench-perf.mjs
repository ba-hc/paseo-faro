// Faro 1.26 performance budget: activation latency, GenUI parse cost, the RAM guard, the 180 Hz CSS
// rules and the tool-output condenser. Honest numbers from this machine, this run.
//
//   node --no-warnings --import ./tests/register.mjs scripts/bench-perf.mjs [--json]
//
// tests/perf-budget.test.mjs imports the measuring functions and asserts the budgets.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);

export const BUDGETS = {
  activationP50Ms: 5,
  genuiPlainP95Ms: 0.1,
  genuiComplexP95Ms: 1,
  rssMB: 200,
  compressSavedPct: 75,
};

const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const at = (q) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
  return { runs: s.length, minMs: round(s[0]), p50Ms: round(at(0.5)), p95Ms: round(at(0.95)), maxMs: round(s[s.length - 1]) };
}

/** A host with what contribute() touches: RPC and hook registration, settings and notifications. */
export function mockHost() {
  let handlers = 0;
  let hooks = 0;
  return {
    handle() {
      handlers++;
    },
    addHook() {
      hooks++;
      return () => undefined;
    },
    registerSettings() {
      return { read: async () => ({ status: "ready", revision: "1", values: {} }), subscribe: () => () => undefined };
    },
    notifications: { send: async () => ({}) },
    counts: () => ({ handlers, hooks }),
  };
}

/** Lets a disposed activation's I/O callbacks, timers of 0 ms and immediates run before the next timed call. */
async function settle() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setImmediate(r));
}

/** Warm activations run (and disposed) before the timed ones: JIT tiers and zod's first-use caches. */
const WARMUP_RUNS = 3;

/**
 * Synchronous contribute(host) over `runs` activations. Only the synchronous call is timed: the
 * dispose, and a settle of the event loop after it (so its pending writes and the GC they cause
 * land outside the next timed window), are not.
 */
export async function benchActivation(runs = 20) {
  const home = await mkdtemp(join(tmpdir(), "faro-perf-"));
  const before = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const gc = typeof globalThis.gc === "function" ? globalThis.gc : null;
  try {
    const { default: contribute } = await mod("server/plugin/contribute.ts");
    // The first activation pays module JIT and the first file reads: reported, not in the stats.
    let t = performance.now();
    const first = contribute(mockHost());
    const coldMs = performance.now() - t;
    await first();
    await settle();
    for (let i = 0; i < WARMUP_RUNS; i++) {
      await contribute(mockHost())();
      await settle();
    }
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const host = mockHost();
      gc?.();
      t = performance.now();
      const dispose = contribute(host);
      samples.push(performance.now() - t);
      await dispose();
      await settle();
    }
    // Disposed straight away: the deferred wasm + RAM guard start must not leave an Immediate behind.
    const immediates = () => process.getActiveResourcesInfo().filter((r) => r === "Immediate").length;
    const base = immediates();
    const dispose = contribute(mockHost());
    const pending = immediates() - base;
    await dispose();
    await new Promise((r) => setImmediate(r));
    const leaked = immediates() - base;
    return { coldMs: round(coldMs), warmupRuns: WARMUP_RUNS, ...stats(samples), deferredInits: pending, leakedImmediates: Math.max(0, leaked) };
  } finally {
    if (before === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = before;
    // State and insights debounce their writes: let them land before the folder goes.
    await new Promise((r) => setTimeout(r, 1200));
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

export const PLAIN_PROSE = "Here is what I changed in the router. It now reads the setting once and caches it, so a burst of turns pays one read.\n\nThe tests cover the cold and warm paths, and the cache is dropped when the setting changes.\n\n".repeat(8);

export const COMPLEX_GENUI = [
  "Release summary for the 1.26 wave.",
  "",
  "| File | Lines | Tokens | Status |",
  "| --- | ---: | ---: | :--- |",
  ...Array.from({ length: 12 }, (_, i) => `| server/module-${i}.ts | ${100 + i * 7} | ${(1200 + i * 31).toLocaleString("en-US")} | \`ok\` |`),
  "",
  "- [x] Build — bundles written",
  "- [x] Typecheck",
  "- [~] Tests",
  "- [ ] Ship",
  "",
  "```faro-ui",
  JSON.stringify([
    { kind: "kpi", title: "Latency", items: [{ label: "P50", value: "1 ms", delta: "-80%", tone: "good" }, { label: "P95", value: 2, tone: "good" }] },
    { kind: "chart", title: "Tokens", unit: "k", items: [{ label: "Raw", value: 12.5 }, { label: "Faro", value: 2.1, tone: "good" }] },
    { kind: "callout", title: "Next", tone: "info", text: "Tag the release.", command: "npm run build" },
  ]),
  "```",
  "",
  "Done.",
].join("\n");

function timeEach(fn, input, iterations) {
  for (let i = 0; i < 50; i++) fn(input); // warm the JIT
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    fn(input);
    samples.push(performance.now() - t);
  }
  return samples;
}

export async function benchGenUi(iterations = 400) {
  const G = await mod("shared/genui.ts");
  const plainCard = G.parseGenUi(PLAIN_PROSE);
  const complexCard = G.parseGenUi(COMPLEX_GENUI);
  const kinds = complexCard ? complexCard.segments.filter((s) => s.kind === "widget").map((s) => s.widget.kind) : [];
  return {
    plain: { ...stats(timeEach(G.parseGenUi, PLAIN_PROSE, iterations)), widgets: plainCard ? -1 : 0 },
    complex: { ...stats(timeEach(G.parseGenUi, COMPLEX_GENUI, iterations)), widgets: kinds.length, kinds },
  };
}

export async function benchRamGuard() {
  const { RamGuard } = await mod("server/ram-guard.ts");
  const MB = 1024 * 1024;
  // Synthetic reader: ok, then over the soft line, then over the hard line.
  const readings = [120, 170, 230];
  let at = 0;
  const calls = { soft: 0, hard: 0, gc: 0 };
  let now = 0;
  const guard = new RamGuard({ read: () => ({ rss: readings[Math.min(at, readings.length - 1)] * MB, heapUsed: 40 * MB, external: 5 * MB }), gc: () => calls.gc++, now: () => now, cooldownMs: 0 });
  guard.registerEvictor("soft-cache", () => calls.soft++);
  guard.registerEvictor("hard-cache", () => calls.hard++, "hard");
  const pressures = [];
  for (at = 0; at < readings.length; at++) {
    now += 1000;
    pressures.push(guard.check().pressure);
  }
  const synthetic = { pressures, softCalls: calls.soft, hardCalls: calls.hard, gcCalls: calls.gc, evictions: guard.status().evictions };
  guard.start(30_000);
  const timerStarted = guard.running;
  guard.dispose();

  // This bench process loads every module from TypeScript source (type stripping, zod, the client
  // CSS): informational only. The budget is the shipped bundle in a plain Node, measured below.
  const self = new RamGuard();
  const benchProcess = self.check();
  self.dispose();
  return { synthetic, timerStarted, disposedStopsTimer: !guard.running, live: liveBundleRss(), benchProcessRssMB: benchProcess.rssMB };
}

/**
 * Steady-state memory of the shipped server bundle: a fresh `node` imports server/faro.bundle.js,
 * activates it with a mock host, waits 2 s (deferred init, first timers) and reads memoryUsage.
 * Null when the bundle isn't built.
 */
export function liveBundleRss(settleMs = 2000) {
  const bundle = join(root, "server", "faro.bundle.js");
  if (!existsSync(bundle)) return null;
  const code = `
    import { mkdtempSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
    const home = mkdtempSync(join(tmpdir(), "faro-rss-")); process.env.PASEO_HOME = home;
    const mb = (n) => Math.round((n / 1048576) * 10) / 10;
    const base = process.memoryUsage().rss;
    const plugin = await import(${JSON.stringify(pathToFileURL(bundle).href)});
    const host = { handle() {}, addHook() { return () => undefined; }, registerSettings() { return { read: async () => ({ status: "ready", revision: "1", values: {} }), subscribe: () => () => undefined }; }, notifications: { send: async () => ({}) } };
    const t = performance.now(); const dispose = plugin.default(host); const activateMs = performance.now() - t;
    await new Promise((r) => setTimeout(r, ${settleMs}));
    const m = process.memoryUsage();
    await dispose();
    console.log(JSON.stringify({ baselineRssMB: mb(base), rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), externalMB: mb(m.external), activateMs: Math.round(activateMs * 1000) / 1000 }));
    setTimeout(() => { try { rmSync(home, { recursive: true, force: true }); } catch {} process.exit(0); }, 1200);
  `;
  const run = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { cwd: root, encoding: "utf8", timeout: 60_000 });
  const line = (run.stdout ?? "").trim().split(/\r?\n/).pop();
  try {
    return JSON.parse(line);
  } catch {
    return { error: (run.stderr || run.stdout || "no output").slice(-400) };
  }
}

export const CSS_LIGHT = { surface0: "#FFFFFF", surface1: "#F7F7F8", surface2: "#EFEFF1", border: "#E4E4E7", foreground: "#18181B", foregroundMuted: "#52525B", accent: "#2563EB", accentForeground: "#FFFFFF", statusSuccess: "#16A34A", statusWarning: "#B45309", statusDanger: "#DC2626" };
export const CSS_DARK = { surface0: "#141416", surface1: "#1B1B1E", surface2: "#232327", border: "#2E2E33", foreground: "#ECECEE", foregroundMuted: "#A1A1AA", accent: "#3B82F6", accentForeground: "#FFFFFF", statusSuccess: "#22C55E", statusWarning: "#F59E0B", statusDanger: "#EF4444" };

/** Every `transition:` / `transition-property:` declaration that animates box-shadow. */
const hotShadow = (css) => (css.match(/transition(?:-property)?\s*:[^;}]*box-shadow/g) ?? []).length;

export async function benchCss() {
  // client/ holds JSX: the test loader compiles it with the repo's TypeScript.
  register("../tests/cards-loader.mjs", import.meta.url);
  const D = await mod("client/ui/depth.ts");
  const C = await mod("client/web/chrome-css.ts");
  const depth = D.depthCss(CSS_DARK.surface0, CSS_DARK.accent);
  const chrome = [CSS_LIGHT, CSS_DARK].map((c) => C.buildChromeCss(c, true, false, "#000"));
  const all = [depth, ...chrome].join("\n");
  const still = `:root[${D.STILL_ATTR}]`;
  return {
    frameBudgetMs: D.FRAME_BUDGET_MS,
    motionHz: D.MOTION_HZ,
    bytes: all.length,
    stepsAnimations: (all.match(/steps\(/g) ?? []).length,
    hotBoxShadowTransitions: hotShadow(all),
    contentVisibilityAuto: (all.match(/content-visibility:\s*auto/g) ?? []).length,
    stillRules: depth.split(still).length - 1,
    reducedMotionBlock: /@media \(prefers-reduced-motion: reduce\)[^]*transition: none !important/.test(depth),
  };
}

/** A tool answer as an agent really sees it: install chatter, a bundler, a failing test run, a diff. */
export const NOISY_OUTPUT = (() => {
  const esc = "\u001b[";
  const out = [];
  out.push(`${esc}1m> paseo-faro@1.26.0 test${esc}22m`, `> node --test "tests/*.test.mjs"`, "");
  for (let i = 0; i < 40; i++) out.push(`npm http fetch GET 200 https://registry.npmjs.org/pkg-${i} ${10 + i}ms (cache revalidated)`);
  out.push("added 412 packages, and audited 413 packages in 6s", "73 packages are looking for funding", "  run `npm fund` for details", "found 0 vulnerabilities");
  for (let p = 0; p <= 100; p += 4) out.push(`\r${esc}2K[${"#".repeat(p / 4).padEnd(25, " ")}] ${p}% building modules ${p * 13}/1300\r`);
  out.push("vite v6.2.0 building for production...", "transforming...", "✓ 1342 modules transformed.", "rendering chunks...", "computing gzip size...");
  for (let i = 0; i < 18; i++) out.push(`dist/assets/chunk-${i.toString(16)}a91f.js   ${(40 + i * 3.1).toFixed(2)} kB │ gzip: ${(12 + i).toFixed(2)} kB`);
  for (let i = 0; i < 160; i++) {
    out.push(`${esc}32m✔${esc}39m router picks lane ${i} for a small edit ${esc}90m(${(0.4 + (i % 7) * 0.13).toFixed(6)}ms)${esc}39m`);
  }
  out.push(
    `${esc}31m✖${esc}39m compressToolOutput keeps the assertion ${esc}90m(3.2ms)${esc}39m`,
    "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
    "",
    "  42 !== 41",
    "",
    "      at TestContext.<anonymous> (file:///C:/repo/tests/compress.test.mjs:88:10)",
    "      at Test.runInAsyncScope (node:async_hooks:211:14)",
    "      at Test.run (node:internal/test_runner/test:979:25)",
    ...Array.from({ length: 22 }, (_, i) => `      at Object.fn${i} (C:\\repo\\node_modules\\some-lib\\dist\\index.cjs:${100 + i}:${i + 3})`),
    "      at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
    "      at async Promise.all (index 0)",
    "      at async run (C:\\repo\\server\\fleet.ts:744:12)",
  );
  for (let i = 0; i < 6; i++) out.push("(node:1234) ExperimentalWarning: Type Stripping is an experimental feature and might change at any time");
  out.push(
    "diff --git a/server/fleet.ts b/server/fleet.ts",
    "index 3f2a9c1..8b7d0e4 100644",
    "--- a/server/fleet.ts",
    "+++ b/server/fleet.ts",
    "@@ -700,7 +700,7 @@ export function handoverAnswer(raw: string, max = HANDOVER_MAX): string {",
    "   const clean = cleanOutput(raw);",
    "-  if (clean.length <= max) return clean;",
    "+  if (clean.length < max) return clean;",
    "   return compressCheckOutput(raw, { maxChars: max, maxLines: 60 }).text;",
  );
  out.push("", "", "", "ℹ tests 161", "ℹ suites 0", "ℹ pass 160", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4210.55", "npm ERR! Test failed.  See above for more details.", "Process exited with code 1");
  return out.join("\n");
})();

/** Lines the condenser must keep verbatim, checked by the bench and the test. */
export const MUST_SURVIVE = [
  "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
  "42 !== 41",
  "at TestContext.<anonymous> (file:///C:/repo/tests/compress.test.mjs:88:10)",
  "at async run (C:\\repo\\server\\fleet.ts:744:12)",
  "compressToolOutput keeps the assertion",
  "ℹ tests 161",
  "ℹ pass 160",
  "ℹ fail 1",
  "Process exited with code 1",
  "npm ERR! Test failed.",
  "+  if (clean.length < max) return clean;",
  "@@ -700,7 +700,7 @@",
];

export async function benchCompress() {
  const C = await mod("shared/compress.ts");
  const t = performance.now();
  const r = C.compressToolOutput(NOISY_OUTPUT);
  const ms = performance.now() - t;
  const missing = MUST_SURVIVE.filter((line) => !r.text.includes(line));
  // The same input through 1.24's check compressor, for comparison (it keeps less: no frames, no diff).
  const check = C.compressCheckOutput(NOISY_OUTPUT, { maxChars: 4000 });
  return {
    rawChars: NOISY_OUTPUT.length,
    compressedChars: r.text.length,
    rawTokens: r.rawTokens,
    compressedTokens: r.compressedTokens,
    savedPct: r.savedPct,
    ms: round(ms),
    missing,
    checkCompressorChars: check.text.length,
  };
}

export async function runBench() {
  const activation = await benchActivation(20);
  const genui = await benchGenUi();
  const compress = await benchCompress();
  const ram = await benchRamGuard();
  const css = await benchCss();
  const checks = {
    activation: activation.p50Ms < BUDGETS.activationP50Ms && activation.leakedImmediates === 0,
    genuiPlain: genui.plain.p95Ms < BUDGETS.genuiPlainP95Ms,
    genuiComplex: genui.complex.p95Ms < BUDGETS.genuiComplexP95Ms && genui.complex.p95Ms < css.frameBudgetMs,
    ram: ram.synthetic.softCalls >= 2 && ram.synthetic.hardCalls >= 1 && ram.synthetic.gcCalls >= 1 && (ram.live === null || (typeof ram.live.rssMB === "number" && ram.live.rssMB < BUDGETS.rssMB)),
    css: css.stepsAnimations === 0 && css.hotBoxShadowTransitions === 0 && css.contentVisibilityAuto > 0 && css.stillRules > 0 && css.reducedMotionBlock,
    compress: compress.savedPct >= BUDGETS.compressSavedPct && compress.missing.length === 0,
  };
  return { node: process.version, platform: `${process.platform}-${process.arch}`, budgets: BUDGETS, activation, genui, ram, css, compress, checks, ok: Object.values(checks).every(Boolean) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runBench();
  if (process.argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    const a = result.activation;
    console.log(`activation   p50 ${a.p50Ms} ms  p95 ${a.p95Ms} ms  min ${a.minMs} ms  (cold ${a.coldMs} ms, leaked immediates ${a.leakedImmediates})`);
    console.log(`genui        plain p95 ${result.genui.plain.p95Ms} ms  complex p95 ${result.genui.complex.p95Ms} ms (${result.genui.complex.widgets} widgets)`);
    const live = result.ram.live;
    console.log(`ram guard    bundle rss ${live?.rssMB ?? "n/a"} MB (node baseline ${live?.baselineRssMB ?? "n/a"} MB, heap ${live?.heapUsedMB ?? "n/a"} MB)  bench process ${result.ram.benchProcessRssMB} MB  synthetic ${result.ram.synthetic.pressures.join(" → ")}`);
    console.log(`css          steps ${result.css.stepsAnimations}  box-shadow transitions ${result.css.hotBoxShadowTransitions}  content-visibility ${result.css.contentVisibilityAuto}`);
    console.log(`compress     ${result.compress.rawTokens} → ${result.compress.compressedTokens} tokens (${result.compress.savedPct}% saved)`);
    for (const [k, v] of Object.entries(result.checks)) console.log(`${v ? "ok  " : "FAIL"} ${k}`);
  }
  // The plugin's unref'd timers and debounced stores must not hold the process.
  process.exitCode = result.ok ? 0 : 1;
}
