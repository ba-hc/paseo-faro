#!/usr/bin/env node
/**
 * Faro's offline A/B benchmark: Plain Paseo next to Paseo + Faro, on five axes that can be
 * reproduced on any checkout with no network, no model and no provider account.
 *
 *   node --no-warnings --import ./tests/register.mjs scripts/bench-ab.mjs
 *   node --no-warnings --import ./tests/register.mjs scripts/bench-ab.mjs --json
 *
 * Plain Paseo is the baseline harness: one serial agent on a fixed frontier model, raw check logs
 * pasted back into the prompt, an immediate retry after every 429, and no Faro notes or tools
 * (0 tokens of overhead). Paseo + Faro uses this repo's own modules, loaded from source the way
 * the tests load them: the open-hook notes and tool schemas, the router and its cascade ladder,
 * the DAG scheduler, the check-output compressor and the rate-limit ladder.
 *
 * Every random input is seeded, so two runs on the same tree print the same numbers.
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = "faro.bench-ab/1";

// ── Loading and small numeric helpers ────────────────────────────────────────────────────────

const load = (relativePath) => import(pathToFileURL(join(root, relativePath)).href);

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Nearest-rank percentile: p90 of 20 samples is the 19th value, not an interpolation. */
function percentile(values, p) {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

const median = (values) => percentile(values, 0.5);

/** Deterministic PRNG for every generated graph, log and storm. */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random) {
  const u = Math.max(1e-12, random());
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const WORKHORSES = ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"];

// ── 1. Turn-1 token overhead ─────────────────────────────────────────────────────────────────

/** A tool's name, title, description and input JSON Schema, as the prompt would carry it. */
function toolSchemaText(tools, schemaOf) {
  return tools
    .map((tool) => [tool.name, tool.title ?? "", tool.description, JSON.stringify(schemaOf(tool.input))].filter(Boolean).join("\n"))
    .join("\n\n");
}

async function turnOneOverhead() {
  const { estimateTokens } = await load("shared/token-pack.ts");
  const roles = await load("server/roles.ts");
  const { mainNote } = await load("server/plugin/notes.ts");
  const { routingTools } = await load("server/fleet.ts");
  const { claimTools, Claims } = await load("server/claims.ts");
  const { z } = await import("zod");
  const estimate = (text, kind) => estimateTokens(text, kind).tokens;
  const schemaOf = (input) => z.toJSONSchema(input);

  const fastlane = estimate(roles.FASTLANE_NOTE);
  const discipline = estimate(roles.DISCIPLINE);
  const main = estimate(mainNote(WORKHORSES, [], false));
  const routing = estimate(toolSchemaText(routingTools(async () => null), schemaOf), "json");
  const claims = estimate(toolSchemaText(claimTools(new Claims()), schemaOf), "json");
  // The notes are measured as one text, the way the open hook appends them.
  const notes = estimate(`${roles.DISCIPLINE}\n${mainNote(WORKHORSES, [], false)}`);
  const lead = notes + routing + claims;
  return {
    plainTokens: 0,
    fastlaneTokens: fastlane,
    leadTokens: lead,
    parts: { discipline, mainNote: main, notes, routingTools: routing, claimTools: claims },
    method:
      "shared/token-pack.ts estimateTokens over FASTLANE_NOTE (server/roles.ts) and over DISCIPLINE + mainNote(workhorses) + routingTools() + claimTools() JSON schemas; Plain Paseo adds no notes and no tools",
  };
}

// ── 2. Quality / price routing matrix ────────────────────────────────────────────────────────

const think = (...options) => options;

/** A realistic multi-provider host: two subscription CLIs plus OpenCode Go and Zen lanes. */
const FLEET = [
  {
    provider: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5", thinking: think("medium", "high", "xhigh"), defaultThinking: "high" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", isDefault: true, thinking: think("low", "medium", "high"), defaultThinking: "medium" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5", thinking: think("low", "medium") },
    ],
  },
  {
    provider: "codex",
    label: "Codex",
    status: "ready",
    enabled: true,
    models: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", isDefault: true, thinking: think("medium", "high", "xhigh") },
      { id: "gpt-6.2-sol-mini", label: "GPT-6.2 Sol mini", thinking: think("low", "medium", "high") },
    ],
  },
  {
    provider: "opencode",
    label: "OpenCode",
    status: "ready",
    enabled: true,
    models: [
      { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek v4.1 Flash", isDefault: true, thinking: think("low", "medium", "high", "max"), defaultThinking: "high" },
      { id: "opencode-go/hy4-flash", label: "Hy4 Flash", thinking: think("low", "medium", "high") },
      { id: "opencode-go/glm-5.3", label: "GLM-5.3", thinking: think("medium", "high") },
      { id: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek v4.1 Flash (free)", thinking: think("low", "medium", "high") },
      { id: "opencode/claude-opus-5-5", label: "Claude Opus 5.5 (Zen)", thinking: think("medium", "high") },
    ],
  },
];

const BENCH_NOW = Date.parse("2026-12-04T12:00:00Z");

/** Mid-week, mid-session quotas: nothing exhausted, Claude's session the tightest window. */
const USAGE = [
  {
    providerId: "claude",
    displayName: "Claude",
    status: "available",
    windows: [
      { id: "five_hour", label: "Session", remainingPct: 55, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18_000 },
      { id: "seven_day", label: "Weekly", remainingPct: 60, resetsAt: "2026-12-08T00:00:00Z", durationSeconds: 604_800 },
    ],
  },
  {
    providerId: "codex",
    displayName: "Codex",
    status: "available",
    windows: [{ id: "five_hour", label: "5-hour", remainingPct: 80, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18_000 }],
  },
  {
    providerId: "opencode",
    displayName: "OpenCode Go",
    status: "available",
    windows: [{ id: "weekly", label: "Weekly $", remainingPct: 70, resetsAt: "2026-12-08T00:00:00Z", durationSeconds: 604_800 }],
  },
];

/** A day of agent work: mostly building and reading, some debugging and review, a little planning and UI. */
const WORK_MIX = { plan: 0.08, build: 0.35, debug: 0.1, review: 0.1, ui: 0.07, explore: 0.15, quick: 0.15 };

/**
 * Subscription lanes have no per-token price in shared/prices.ts (their cost is a flat plan). To
 * compare them with a priced baseline they are charged their API-equivalent blended price: the
 * OpenCode Zen price of the same model when Zen sells it, otherwise the reference below.
 */
const CODEX_REFERENCE_USD_PER_M = { "gpt-6.2-sol": 8, "gpt-6.2-sol-mini": 1 };

/** The Plain Paseo baseline: every task on OpenCode Zen's Claude Opus 5.5. */
const BASELINE_LANE = { provider: "opencode", model: "opencode/claude-opus-5-5" };

/** Cascade assumptions: share of tasks the fast rung fails, and of those the balanced rung fails too. */
const FAST_FAIL = 0.3;
const BALANCED_FAIL = 0.2;

function equivalentCost(prices, provider, model) {
  const direct = prices.blendedCostPerM(provider, model);
  if (direct != null) return direct;
  const bare = (model ?? "").toLowerCase();
  if (provider.startsWith("claude")) return prices.blendedCostPerM("opencode", `opencode/${bare}`);
  if (provider.startsWith("codex")) return CODEX_REFERENCE_USD_PER_M[bare] ?? null;
  return null;
}

async function routingMatrix() {
  const router = await load("shared/router.ts");
  const prices = await load("shared/prices.ts");
  const quotas = router.quotasFromUsage(USAGE);
  const prefsFor = (strategy) => ({ strategy, reservePct: 10, overrides: {}, workhorses: WORKHORSES.slice(1), opencode: "all", spend: "cheap" });
  const tierQuality = { fast: 1, std: 1.6, max: 2.2, ultra: 2.6 };
  const costOf = (pick) => (pick ? equivalentCost(prices, pick.lane.provider, pick.lane.model) : null);

  const baselineUsd = prices.blendedCostPerM(BASELINE_LANE.provider, BASELINE_LANE.model);
  if (baselineUsd == null) throw new Error("baseline lane has no price");
  const rows = [];
  const totals = { balanced: 0, saver: 0, cascade: 0, qualityBalanced: 0, qualityBaseline: 0 };
  for (const kind of router.TASK_KINDS) {
    const weight = WORK_MIX[kind] ?? 0;
    const balanced = router.route(FLEET, quotas, prefsFor("balanced"), { kind, now: BENCH_NOW }).picks[0] ?? null;
    const saver = router.route(FLEET, quotas, prefsFor("saver"), { kind, now: BENCH_NOW }).picks[0] ?? null;
    const ladder = router.cascadeLadder(FLEET, quotas, prefsFor("balanced"), kind, { now: BENCH_NOW });
    const balancedUsd = costOf(balanced) ?? baselineUsd;
    const saverUsd = costOf(saver) ?? baselineUsd;
    const fastUsd = costOf(ladder.fast) ?? baselineUsd;
    const midUsd = costOf(ladder.balanced) ?? baselineUsd;
    const frontierUsd = costOf(ladder.frontier) ?? baselineUsd;
    const cascadeUsd = fastUsd + FAST_FAIL * midUsd + FAST_FAIL * BALANCED_FAIL * frontierUsd;
    totals.balanced += weight * balancedUsd;
    totals.saver += weight * saverUsd;
    totals.cascade += weight * cascadeUsd;
    totals.qualityBalanced += weight * (balanced ? tierQuality[balanced.lane.tier] : 0);
    totals.qualityBaseline += weight * tierQuality.max;
    rows.push({
      kind,
      weight,
      plain: { lane: `${BASELINE_LANE.provider}/${BASELINE_LANE.model}`, usdPerM: baselineUsd },
      balanced: { lane: balanced?.lane.key ?? null, tier: balanced?.lane.tier ?? null, thinking: balanced?.thinking ?? null, usdPerM: round(balancedUsd, 4) },
      saver: { lane: saver?.lane.key ?? null, tier: saver?.lane.tier ?? null, thinking: saver?.thinking ?? null, usdPerM: round(saverUsd, 4) },
      cascade: {
        fast: ladder.fast?.lane.key ?? null,
        balanced: ladder.balanced?.lane.key ?? null,
        frontier: ladder.frontier?.lane.key ?? null,
        expectedUsdPerM: round(cascadeUsd, 4),
      },
    });
  }
  const savings = (usd) => round(((baselineUsd - usd) / baselineUsd) * 100, 2);
  return {
    plainUsdPerM: baselineUsd,
    balancedUsdPerM: round(totals.balanced, 4),
    saverUsdPerM: round(totals.saver, 4),
    cascadeUsdPerM: round(totals.cascade, 4),
    balancedSavingsPct: savings(totals.balanced),
    saverSavingsPct: savings(totals.saver),
    cascadeSavingsPct: savings(totals.cascade),
    balancedQualityIndex: round(totals.qualityBalanced, 3),
    plainQualityIndex: round(totals.qualityBaseline, 3),
    rows,
    method: `shared/router.ts route() for every TASK_KIND (balanced and saver, spend "cheap", OpenCode scope "all") and cascadeLadder() with ${FAST_FAIL * 100}% fast-rung and ${BALANCED_FAIL * 100}% balanced-rung failure, weighted by a fixed work mix; USD/1M from shared/prices.ts blendedCostPerM, subscription lanes at their API-equivalent price (Zen price of the same Claude model, Codex reference ${JSON.stringify(CODEX_REFERENCE_USD_PER_M)}); Plain Paseo always runs ${BASELINE_LANE.model}`,
  };
}

// ── 3. Execution parallelism ─────────────────────────────────────────────────────────────────

const SCHEDULE_CAP = 4;
const SCHEDULE_TRIALS = 100;

function seedFor(n, trial) {
  return (0x9e3779b9 ^ Math.imul(n, 0x85ebca6b) ^ Math.imul(trial + 1, 0xc2b2ae35)) >>> 0;
}

/** A seeded DAG: mostly one or two earlier steps as needs, plus an occasional chain to its predecessor. */
function makeGraph(n, seed) {
  const random = mulberry32(seed);
  const steps = [];
  for (let i = 0; i < n; i++) {
    const needs = new Set();
    if (i > 0) {
      const roll = random();
      const count = roll < 0.18 ? 0 : roll < 0.7 ? 1 : 2;
      while (needs.size < Math.min(count, i)) needs.add(Math.floor(random() * i));
      if (random() < 0.22) needs.add(i - 1);
    }
    steps.push({ needs: [...needs].sort((a, b) => a - b), files: [] });
  }
  return steps;
}

/** Minutes from a lognormal: median about 1.4, p90 about 4, clamped to [0.25, 60]. */
function makeDurations(n, seed) {
  const random = mulberry32((seed ^ 0x51ed270b) >>> 0);
  return Array.from({ length: n }, () => Math.min(60, Math.max(0.25, Math.exp(0.35 + 0.8 * gaussian(random)))));
}

/** The DAG scheduler as shared/dag.ts plays it: nextReady ticks, no barriers, cap at once. */
function simulateDag(nextReady, steps, durations, cap) {
  const done = new Set();
  const running = new Set();
  const ends = new Map();
  let now = 0;
  for (let guard = 0; guard < steps.length * 3 + 100; guard++) {
    for (const index of nextReady({ steps, done, running }, cap)) {
      if (running.has(index)) continue;
      running.add(index);
      ends.set(index, now + Math.max(1e-9, durations[index] ?? 1));
    }
    if (!running.size) {
      if (done.size === steps.length) return now;
      throw new Error(`DAG scheduler stalled with ${steps.length - done.size} steps left`);
    }
    now = Math.min(...[...running].map((index) => ends.get(index) ?? now));
    for (const index of [...running]) {
      if ((ends.get(index) ?? Infinity) <= now + 1e-12) {
        running.delete(index);
        done.add(index);
      }
    }
  }
  throw new Error("DAG scheduler did not finish");
}

async function parallelism() {
  const { nextReady } = await load("shared/dag.ts");
  const { planBatches } = await load("shared/plan.ts");
  const graphs = [];
  for (const n of [8, 16, 32]) {
    const serial = [];
    const dag = [];
    const batches = [];
    const speedups = [];
    for (let trial = 0; trial < SCHEDULE_TRIALS; trial++) {
      const seed = seedFor(n, trial);
      const durations = makeDurations(n, seed);
      const steps = makeGraph(n, seed).map((step, index) => ({ ...step, minutes: durations[index] }));
      const serialTime = durations.reduce((total, minutes) => total + minutes, 0);
      const dagTime = simulateDag(nextReady, steps, durations, SCHEDULE_CAP);
      let batchTime = 0;
      for (const batch of planBatches(steps, SCHEDULE_CAP)) batchTime += Math.max(0, ...batch.map((index) => durations[index] ?? 0));
      serial.push(serialTime);
      dag.push(dagTime);
      batches.push(batchTime);
      speedups.push(serialTime / dagTime);
    }
    graphs.push({
      n,
      serialMakespanMin: round(median(serial), 3),
      batchMakespanMin: round(median(batches), 3),
      dagMakespanMin: round(median(dag), 3),
      speedup: round(median(speedups), 3),
      speedupP10: round(percentile(speedups, 0.1), 3),
    });
  }
  return {
    cap: SCHEDULE_CAP,
    trials: SCHEDULE_TRIALS,
    graphs,
    minSpeedup: Math.min(...graphs.map((g) => g.speedup)),
    method: `${SCHEDULE_TRIALS} seeded DAGs per size, lognormal step minutes; Plain Paseo runs every step serially, Faro runs shared/dag.ts nextReady with cap ${SCHEDULE_CAP} (shared/plan.ts planBatches shown for reference); median per-graph serial/DAG ratio`,
  };
}

// ── 4. Context compression ───────────────────────────────────────────────────────────────────

/** A realistic failing vitest run: many passing files, a handful of failures with diffs and stacks. */
function vitestLog(random) {
  const lines = [" RUN  v3.2.4 /work/app", ""];
  const files = [];
  for (let f = 0; f < 60; f++) files.push(`src/${["api", "ui", "core", "lib"][f % 4]}/module-${f}.test.ts`);
  let passed = 0;
  let failed = 0;
  for (const file of files) {
    const count = 3 + Math.floor(random() * 6);
    const bad = random() < 0.08;
    lines.push(` ${bad ? "❯" : "✓"} ${file} (${count} tests${bad ? " | 1 failed" : ""}) ${Math.floor(random() * 400)}ms`);
    for (let t = 0; t < count; t++) {
      if (bad && t === 0) {
        lines.push(`   × handles case ${t} ${Math.floor(random() * 30)}ms`);
        failed++;
      } else {
        lines.push(`   ✓ handles case ${t} ${Math.floor(random() * 30)}ms`);
        passed++;
      }
    }
    if (bad) {
      lines.push("", `⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯`, "", ` FAIL  ${file} > handles case 0`);
      lines.push("AssertionError: expected { id: 1, name: 'a', tags: [] } to deeply equal { id: 1, name: 'a', tags: [ 'x' ] }", "");
      lines.push("- Expected", "+ Received", "", "  Object {", '    "id": 1,', '    "name": "a",', '-   "tags": Array [', '-     "x",', "-   ],", '+   "tags": Array [],', "  }", "");
      lines.push(` ❯ ${file}:${10 + Math.floor(random() * 90)}:${5 + Math.floor(random() * 20)}`);
      for (let s = 0; s < 8; s++) lines.push(`     at node_modules/vitest/dist/chunk-runner-${s}.js:${100 + s}:${12 + s}`);
      lines.push("", "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯", "");
    }
  }
  lines.push("", ` Test Files  ${failed ? `${failed} failed | ` : ""}${files.length - failed} passed (${files.length})`);
  lines.push(`      Tests  ${failed ? `${failed} failed | ` : ""}${passed} passed (${passed + failed})`, "   Start at  12:00:00", "   Duration  14.21s");
  return lines.join("\n");
}

/** A passing node --test run in TAP-ish spec form. */
function nodeTestLog(random) {
  const lines = [];
  let total = 0;
  for (let s = 0; s < 40; s++) {
    lines.push(`▶ suite ${s}`);
    const count = 4 + Math.floor(random() * 5);
    for (let t = 0; t < count; t++) {
      lines.push(`  ✔ case ${s}.${t} keeps its contract (${(random() * 20).toFixed(4)}ms)`);
      total++;
    }
    lines.push(`✔ suite ${s} (${(random() * 200).toFixed(4)}ms)`);
  }
  lines.push(`ℹ tests ${total}`, "ℹ suites 40", `ℹ pass ${total}`, "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", `ℹ duration_ms ${(random() * 9000).toFixed(3)}`);
  return lines.join("\n");
}

/** A failing node --test run with stack traces. */
function nodeFailLog(random) {
  const lines = ["TAP version 13"];
  let pass = 0;
  let fail = 0;
  for (let t = 0; t < 180; t++) {
    const bad = random() < 0.05;
    if (bad) {
      fail++;
      lines.push(`not ok ${t + 1} - parses edge case ${t}`, "  ---", `  duration_ms: ${(random() * 40).toFixed(3)}`, "  failureType: 'testCodeFailure'", "  error: 'Expected values to be strictly equal:\\n\\n3 !== 4\\n'", "  code: 'ERR_ASSERTION'", "  expected: 4", "  actual: 3", "  operator: 'strictEqual'", "  stack: |-");
      lines.push(`    TestContext.<anonymous> (file:///work/app/tests/parse.test.mjs:${20 + t}:12)`);
      for (let s = 0; s < 6; s++) lines.push(`    async Test.run (node:internal/test_runner/test:${900 + s}:9)`);
      lines.push("  ...");
    } else {
      pass++;
      lines.push(`ok ${t + 1} - parses edge case ${t}`, "  ---", `  duration_ms: ${(random() * 40).toFixed(3)}`, "  ...");
    }
  }
  lines.push(`1..180`, `# tests 180`, `# pass ${pass}`, `# fail ${fail}`, "# cancelled 0", "# skipped 0", "# todo 0", `# duration_ms ${(random() * 9000).toFixed(3)}`);
  return lines.join("\n");
}

/** A tsc --noEmit run with a few dozen errors across files. */
function tscLog(random) {
  const lines = [];
  const codes = [
    ["TS2322", "Type 'string | undefined' is not assignable to type 'string'.\n  Type 'undefined' is not assignable to type 'string'."],
    ["TS2339", "Property 'foo' does not exist on type 'Options'."],
    ["TS2345", "Argument of type 'number' is not assignable to parameter of type 'string'."],
    ["TS7006", "Parameter 'x' implicitly has an 'any' type."],
  ];
  let errors = 0;
  for (let f = 0; f < 45; f++) {
    const [code, message] = codes[Math.floor(random() * codes.length)];
    const line = 10 + Math.floor(random() * 300);
    const col = 3 + Math.floor(random() * 40);
    lines.push(`src/feature-${f}/index.ts:${line}:${col} - error ${code}: ${message}`, "", `${line}     const value: string = options.${["name", "foo", "path"][f % 3]} ?? computeDefault(${f});`, `${" ".repeat(String(line).length)}           ~~~~~`, "");
    errors++;
  }
  lines.push("", `Found ${errors} errors in ${errors} files.`, "", "Errors  Files");
  for (let f = 0; f < 45; f++) lines.push(`     1  src/feature-${f}/index.ts:${12 + f}`);
  return lines.join("\n");
}

async function compression() {
  const { compressCheckOutput } = await load("shared/compress.ts");
  const { estimateTokens } = await load("shared/token-pack.ts");
  const random = mulberry32(0xc0ffee);
  const logs = [
    { id: "vitest-fail", text: vitestLog(random) },
    { id: "node-test-pass", text: nodeTestLog(random) },
    { id: "node-test-fail", text: nodeFailLog(random) },
    { id: "tsc-fail", text: tscLog(random) },
  ];
  let rawTotal = 0;
  let compressedTotal = 0;
  const rows = logs.map(({ id, text }) => {
    const out = compressCheckOutput(text);
    const rawTokens = estimateTokens(text).tokens;
    const compressedTokens = estimateTokens(out.text).tokens;
    rawTotal += rawTokens;
    compressedTotal += compressedTokens;
    return {
      id,
      lines: text.split("\n").length,
      runner: out.runner,
      failed: out.failed,
      passed: out.passed,
      rawTokens,
      compressedTokens,
      savedPct: round(((rawTokens - compressedTokens) / rawTokens) * 100, 2),
    };
  });
  return {
    rows,
    rawTokens: rawTotal,
    compressedTokens: compressedTotal,
    savedPct: round(((rawTotal - compressedTotal) / rawTotal) * 100, 2),
    minSavedPct: Math.min(...rows.map((r) => r.savedPct)),
    method: "seeded vitest, node --test (pass and fail) and tsc logs of several hundred lines; Plain Paseo pastes the raw log, Faro hands on shared/compress.ts compressCheckOutput(log).text; both counted with shared/token-pack.ts estimateTokens",
  };
}

// ── 5. 429 rate-limit recovery ───────────────────────────────────────────────────────────────

const STORM_TASKS = 1000;
const STORM_P = 0.3;
const STORM_CAP = 20;
const MAX_ATTEMPTS = 2;

async function rateLimits(promptTokens) {
  const backoff = await load("server/swarm/backoff.ts");
  let naiveAttempts = 0;
  let faroAttempts = 0;
  let microRungs = 0;
  const waits = [];
  for (let task = 0; task < STORM_TASKS; task++) {
    const random = mulberry32((0x51ed270b ^ Math.imul(task + 1, 0x9e3779b1)) >>> 0);
    const u = Math.max(1e-9, random());
    const storm = Math.min(STORM_CAP, 1 + Math.floor(Math.log(1 - u) / Math.log(1 - STORM_P)));
    // Plain Paseo: retry at once and pay the prompt again for every 429.
    naiveAttempts += storm;
    // Faro: wait with backoff, then the 0-token micro rung after MAX_ATTEMPTS.
    let hits = 0;
    let attempts = 0;
    let wait = 0;
    while (hits < storm) {
      const action = backoff.nextRateLimitAction({ attempts, maxAttempts: MAX_ATTEMPTS, canMicro: true, microTried: false, canEscalate: false });
      if (action.kind === "wait") {
        hits++;
        attempts++;
        faroAttempts++;
        wait += backoff.backoffDelay({ attempt: action.attempt, baseMs: 20_000, maxMs: 300_000, jitter: 0.2, random });
        continue;
      }
      if (action.kind === "micro") {
        const micro = backoff.microPlan(true);
        if (!micro || micro.tokens !== 0) throw new Error("microPlan(true) must be a 0-token rung");
        microRungs++;
      }
      break;
    }
    waits.push(wait);
  }
  return {
    tasks: STORM_TASKS,
    promptTokens,
    naiveWastedAttempts: naiveAttempts,
    faroWastedAttempts: faroAttempts,
    attemptsSaved: naiveAttempts - faroAttempts,
    naiveWastedTokens: naiveAttempts * promptTokens,
    faroWastedTokens: faroAttempts * promptTokens,
    tokensSaved: (naiveAttempts - faroAttempts) * promptTokens,
    microRungs,
    faroMedianWaitMs: Math.round(median(waits)),
    method: `${STORM_TASKS} seeded geometric(p=${STORM_P}) 429 storms capped at ${STORM_CAP}; Plain Paseo retries immediately, Faro follows server/swarm/backoff.ts nextRateLimitAction (maxAttempts ${MAX_ATTEMPTS}) + backoffDelay + microPlan(true); each failed attempt re-sends a ${promptTokens}-token prompt`,
  };
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────

/** Runs every axis and returns the `faro.bench-ab/1` document. */
export async function runBenchAb() {
  const turnOne = await turnOneOverhead();
  const routing = await routingMatrix();
  const dag = await parallelism();
  const compress = await compression();
  // The re-sent prompt: Faro's lead notes plus 12 KB of a real module, the same for both arms.
  const { estimateTokens } = await load("shared/token-pack.ts");
  const { readFileSync } = await import("node:fs");
  const promptTokens = turnOne.leadTokens + estimateTokens(readFileSync(join(root, "shared", "dag.ts"), "utf8").slice(0, 12_000)).tokens;
  const limits = await rateLimits(promptTokens);
  return {
    schema: SCHEMA,
    generatedAt: new Date().toISOString(),
    runtime: { node: process.version, platform: process.platform, arch: process.arch, offline: true },
    arms: {
      plain: "Plain Paseo: one serial agent, fixed frontier model (OpenCode Zen Claude Opus 5.5), raw logs, immediate 429 retries, 0 Faro overhead",
      faro: "Paseo + Faro: open-hook notes and tools, quota/price router with cascade ladder, DAG scheduler (cap 4), compressed check output, backoff + micro rung",
    },
    axes: {
      turnOneOverhead: turnOne,
      routing,
      parallelism: dag,
      compression: compress,
      rateLimits: limits,
    },
    summary: {
      turnOneLeadTokens: turnOne.leadTokens,
      turnOneFastlaneTokens: turnOne.fastlaneTokens,
      routingSavingsPct: routing.balancedSavingsPct,
      saverSavingsPct: routing.saverSavingsPct,
      cascadeSavingsPct: routing.cascadeSavingsPct,
      dagMinSpeedup: dag.minSpeedup,
      compressionSavedPct: compress.savedPct,
      rateLimitTokensSaved: limits.tokensSaved,
    },
  };
}

function fmt(n) {
  return typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(n);
}

function markdown(report) {
  const a = report.axes;
  const lines = [
    "# Plain Paseo vs Paseo + Faro (offline A/B)",
    "",
    `Measured ${report.generatedAt} on ${report.runtime.platform}/${report.runtime.arch} with Node ${report.runtime.node}. No network, no models; every input is seeded.`,
    "",
    "| Axis | Plain Paseo | Paseo + Faro | Faro delta |",
    "|---|---:|---:|---:|",
    `| 1. Turn-1 token overhead | 0 | fastlane ${fmt(a.turnOneOverhead.fastlaneTokens)} / lead ${fmt(a.turnOneOverhead.leadTokens)} | +${fmt(a.turnOneOverhead.leadTokens)} tokens (lead) |`,
    `| 2. Blended USD / 1M tokens (work mix) | $${fmt(a.routing.plainUsdPerM)} | balanced $${fmt(a.routing.balancedUsdPerM)} · saver $${fmt(a.routing.saverUsdPerM)} · cascade $${fmt(a.routing.cascadeUsdPerM)} | -${fmt(a.routing.balancedSavingsPct)}% / -${fmt(a.routing.saverSavingsPct)}% / -${fmt(a.routing.cascadeSavingsPct)}% |`,
    ...a.parallelism.graphs.map(
      (g) => `| 3. Makespan n=${g.n} (median min) | ${fmt(g.serialMakespanMin)} | ${fmt(g.dagMakespanMin)} | ${fmt(g.speedup)}x faster |`,
    ),
    `| 4. Check-log tokens (4 logs) | ${fmt(a.compression.rawTokens)} | ${fmt(a.compression.compressedTokens)} | -${fmt(a.compression.savedPct)}% |`,
    `| 5. 429 wasted attempts (${fmt(a.rateLimits.tasks)} tasks) | ${fmt(a.rateLimits.naiveWastedAttempts)} | ${fmt(a.rateLimits.faroWastedAttempts)} | -${fmt(a.rateLimits.attemptsSaved)} attempts |`,
    `| 5. 429 wasted prompt tokens | ${fmt(a.rateLimits.naiveWastedTokens)} | ${fmt(a.rateLimits.faroWastedTokens)} | -${fmt(a.rateLimits.tokensSaved)} tokens |`,
    "",
    "## Routing matrix (balanced / saver / cascade)",
    "",
    "| Kind | Weight | Balanced pick | $/1M | Saver pick | $/1M | Cascade fast → balanced → frontier | E[$/1M] |",
    "|---|---:|---|---:|---|---:|---|---:|",
    ...a.routing.rows.map(
      (r) =>
        `| ${r.kind} | ${r.weight} | ${r.balanced.lane} (${r.balanced.tier}) | ${fmt(r.balanced.usdPerM)} | ${r.saver.lane} (${r.saver.tier}) | ${fmt(r.saver.usdPerM)} | ${r.cascade.fast} → ${r.cascade.balanced} → ${r.cascade.frontier} | ${fmt(r.cascade.expectedUsdPerM)} |`,
    ),
    "",
    "## Compression per log",
    "",
    "| Log | Lines | Runner | Raw tokens | Compressed | Saved |",
    "|---|---:|---|---:|---:|---:|",
    ...a.compression.rows.map((r) => `| ${r.id} | ${r.lines} | ${r.runner ?? "-"} | ${fmt(r.rawTokens)} | ${fmt(r.compressedTokens)} | ${fmt(r.savedPct)}% |`),
    "",
    "## How each axis was measured",
    "",
    ...Object.entries(a).map(([key, axis]) => `- **${key}**: ${axis.method}`),
  ];
  return lines.join("\n");
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const report = await runBenchAb();
  process.stdout.write((process.argv.includes("--json") ? JSON.stringify(report, null, 2) : markdown(report)) + "\n");
}
