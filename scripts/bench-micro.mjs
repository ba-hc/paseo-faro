#!/usr/bin/env node
/**
 * Faro's offline micro-benchmark: what the plugin adds, saves and costs next to a plain
 * single-agent harness (no plugin, no notes, no routing).
 *
 *   node --import ./tests/register.mjs scripts/bench-micro.mjs
 *   node --import ./tests/register.mjs scripts/bench-micro.mjs --json
 *
 * Every number comes from this repo's own modules, loaded from source the way the tests load
 * them. Nothing here talks to a provider, starts a model, opens a socket or writes a file.
 * Each section is independent: a missing module or export turns that section (or that one
 * measurement) into an `n/a: reason` note instead of failing the run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wantJson = process.argv.includes("--json");

// ── Loading and small numeric helpers ────────────────────────────────────────────────────────

const loadCache = new Map();

function reasonOf(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/\s+/g, " ").trim().slice(0, 400) || "unknown error";
}

/** Loads one repo module once; a missing or broken module is a result, never an exception. */
function load(relativePath) {
  if (!loadCache.has(relativePath)) {
    loadCache.set(
      relativePath,
      import(pathToFileURL(join(root, relativePath)).href).then(
        (module) => ({ ok: true, module, error: null }),
        (error) => ({ ok: false, module: null, error: reasonOf(error) }),
      ),
    );
  }
  return loadCache.get(relativePath);
}

function roundFor(unit, value) {
  if (unit === "ms") return Math.round(value * 1000) / 1000;
  if (unit === "x" || unit === "min") return Math.round(value * 1000) / 1000;
  if (unit === "%") return Math.round(value * 100) / 100;
  return Math.round(value);
}

function row(metric, value, unit, method) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${metric}: not a finite number`);
  if (typeof method !== "string" || !method.trim()) throw new Error(`${metric}: no measurement method`);
  return { metric, value: roundFor(unit, value), unit, method: method.trim() };
}

/** Nearest-rank percentile: p90 of 20 samples is the 19th value, not an interpolation. */
function percentile(values, p) {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[at];
}

const median = (values) => percentile(values, 0.5);

/** Deterministic PRNG for every generated graph and storm. */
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

// ── The report shape ────────────────────────────────────────────────────────────────────────

const sections = [];

async function measure(id, title, run) {
  try {
    const out = (await run()) ?? {};
    const rows = (Array.isArray(out.rows) ? out.rows : []).filter(
      (item) => item && typeof item.metric === "string" && typeof item.method === "string" && typeof item.value === "number" && Number.isFinite(item.value),
    );
    const notes = (Array.isArray(out.notes) ? out.notes : []).filter((note) => typeof note === "string" && note.trim());
    if (rows.length) {
      sections.push({ id, title, status: "ok", ok: true, reason: null, rows, notes });
      return;
    }
    const reason = typeof out.reason === "string" && out.reason.trim() ? out.reason.trim() : "no measurements";
    sections.push({ id, title, status: "n/a", ok: false, reason, rows: [], notes });
  } catch (error) {
    sections.push({ id, title, status: "n/a", ok: false, reason: reasonOf(error), rows: [], notes: [] });
  }
}

// ── 1. Prompt overhead ──────────────────────────────────────────────────────────────────────

const WORKHORSES = ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"];

/** A tool's name, title, description and input JSON Schema, as the prompt would carry it. */
function toolSchemaText(tools, schemaOf) {
  return tools
    .map((tool) => {
      let schema = "";
      try {
        schema = JSON.stringify(schemaOf(tool.input));
      } catch {
        schema = JSON.stringify({ unsupportedSchema: true });
      }
      return [tool.name, tool.title ?? "", tool.description, schema].filter(Boolean).join("\n");
    })
    .join("\n\n");
}

await measure("prompt", "Prompt overhead", async () => {
  const tokenPack = await load("shared/token-pack.ts");
  if (!tokenPack.ok || typeof tokenPack.module.estimateTokens !== "function") {
    return { reason: `shared/token-pack.ts unavailable: ${tokenPack.error ?? "estimateTokens is missing"}` };
  }
  const estimate = (text, kind) => tokenPack.module.estimateTokens(text, kind).tokens;
  const notes = [];
  const rows = [];

  const notesModule = await load("server/plugin/notes.ts");
  const roles = await load("server/roles.ts");
  const constants = await load("server/plugin/constants.ts");
  const worker = await load("shared/worker.ts");

  const add = (metric, value, unit, method) => rows.push(row(metric, value, unit, method));

  let mainOff = null;
  let mainOn = null;
  if (notesModule.ok && typeof notesModule.module.mainNote === "function") {
    mainOff = notesModule.module.mainNote(WORKHORSES, [], false);
    mainOn = notesModule.module.mainNote(WORKHORSES, [], true);
    add(
      "mainNote for a code lead (autoChecks off)",
      estimate(mainOff),
      "tokens",
      "estimateTokens(mainNote([claude/claude-sonnet-*, opencode/opencode-go/deepseek-*-flash@max], [], false)) from server/plugin/notes.ts",
    );
    add(
      "mainNote for a code lead (autoChecks on)",
      estimate(mainOn),
      "tokens",
      "estimateTokens(mainNote(..., [], true)) from server/plugin/notes.ts",
    );
  } else {
    notes.push(`mainNote n/a: ${notesModule.error ?? "export missing"}`);
  }

  const discipline = roles.ok && typeof roles.module.DISCIPLINE === "string" ? roles.module.DISCIPLINE : null;
  const lite = roles.ok && typeof roles.module.DISCIPLINE_LITE === "string" ? roles.module.DISCIPLINE_LITE : null;
  const fastlane = roles.ok && typeof roles.module.FASTLANE_NOTE === "string" ? roles.module.FASTLANE_NOTE : null;
  const workerNote = constants.ok && typeof constants.module.WORKER_NOTE === "string" ? constants.module.WORKER_NOTE : null;

  if (discipline) {
    add("Faro discipline note (full)", estimate(discipline), "tokens", "estimateTokens(DISCIPLINE) from server/roles.ts");
  }
  if (lite) {
    add("Faro discipline note (lite)", estimate(lite), "tokens", "estimateTokens(DISCIPLINE_LITE) from server/roles.ts");
  }
  if (workerNote) {
    add(
      "WORKER_NOTE for a delegated code agent",
      estimate(workerNote),
      "tokens",
      "estimateTokens(WORKER_NOTE) from server/plugin/constants.ts",
    );
  }

  let leadNotes = null;
  if (discipline && mainOff !== null) {
    leadNotes = `${discipline}\n${mainOff}`;
    add(
      "open-hook notes for a code lead (discipline + mainNote)",
      estimate(leadNotes),
      "tokens",
      "estimateTokens(DISCIPLINE + mainNote) as server/hooks/open.ts appends both for an interactive code lead",
    );
  }
  if (discipline && workerNote) {
    add(
      "open-hook notes for a delegated worker (discipline + WORKER_NOTE)",
      estimate(`${discipline}\n${workerNote}`),
      "tokens",
      "estimateTokens(DISCIPLINE + WORKER_NOTE), the two static notes the open hook adds to a delegated code agent",
    );
  }

  if (fastlane && leadNotes) {
    const fastTokens = estimate(fastlane);
    const fullTokens = estimate(leadNotes);
    add("fast-lane brief for a small task", fastTokens, "tokens", "estimateTokens(FASTLANE_NOTE) from server/roles.ts; server/fastlane.ts is not present in this tree");
    add("full brief for the same small task", fullTokens, "tokens", "estimateTokens(DISCIPLINE + mainNote), the brief the open hook uses without the fast lane");
    add("tokens saved by the fast-lane brief", fullTokens - fastTokens, "tokens", "full brief tokens - FASTLANE_NOTE tokens, both with the shared/token-pack.ts estimator");
  } else if (!fastlane) {
    notes.push(`fast-lane brief n/a: ${roles.error ?? "FASTLANE_NOTE is missing"}`);
  }

  const fleet = await load("server/fleet.ts");
  const claims = await load("server/claims.ts");
  let schemaOf = null;
  try {
    const zod = await import("zod");
    if (zod.z && typeof zod.z.toJSONSchema === "function") schemaOf = (input) => zod.z.toJSONSchema(input);
  } catch {
    // Without zod the tool definitions still load, but their schemas cannot be rendered.
  }
  let routingTokens = null;
  let claimTokens = null;
  if (schemaOf && fleet.ok && typeof fleet.module.routingTools === "function" && claims.ok && typeof claims.module.claimTools === "function") {
    try {
      const routing = fleet.module.routingTools(async () => null);
      const claim = claims.module.claimTools(new claims.module.Claims());
      routingTokens = estimate(toolSchemaText(routing, schemaOf), "json");
      claimTokens = estimate(toolSchemaText(claim, schemaOf), "json");
      add(
        "routing tool schemas + descriptions (faro_route, faro_delegate, faro_result, faro_council)",
        routingTokens,
        "tokens",
        "estimateTokens(name + title + description + z.toJSONSchema(input), 'json') over routingTools() from server/fleet.ts",
      );
      add(
        "claim tool schemas + descriptions (faro_claim, faro_board)",
        claimTokens,
        "tokens",
        "estimateTokens(name + title + description + z.toJSONSchema(input), 'json') over claimTools(new Claims()) from server/claims.ts",
      );
      add(
        "always-on tool overhead (routing + claims)",
        routingTokens + claimTokens,
        "tokens",
        "sum of the two tool-schema rows above; the tools the open hook adds to a typical project code agent",
      );
    } catch (error) {
      notes.push(`tool schemas n/a: ${reasonOf(error)}`);
    }
  } else if (!schemaOf) {
    notes.push("tool schemas n/a: zod's toJSONSchema is unavailable");
  } else {
    notes.push(`tool schemas n/a: ${fleet.error ?? claims.error ?? "routingTools or claimTools is missing"}`);
  }

  if (leadNotes) {
    const noteTokens = estimate(leadNotes);
    const toolTokens = routingTokens !== null && claimTokens !== null ? routingTokens + claimTokens : null;
    if (toolTokens !== null) {
      add(
        "Faro per-agent overhead vs a plain harness",
        noteTokens + toolTokens,
        "tokens",
        "open-hook lead notes + always-on routing and claim tool schemas; a plain single-agent harness adds 0 notes and 0 Faro tools",
      );
    }
  }
  add("plain single-agent harness overhead", 0, "tokens", "baseline: no plugin, no system notes, no Faro tools");

  if (worker.ok && typeof worker.module.compactClaim === "function") {
    const claim = { status: "DONE", files: ["src/a.ts"], check: "pnpm test", checkPassed: true, blockers: [] };
    const compact = worker.module.compactClaim(claim);
    // The old form is the fenced block parseWorkerResult still accepts for older agents.
    const legacy = "```faro-result\n" + JSON.stringify(claim) + "\n```";
    const compactTokens = estimate(compact);
    const legacyTokens = estimate(legacy);
    add(
      "compact one-line worker reply",
      compactTokens,
      "tokens",
      "estimateTokens(compactClaim(representative claim)) from shared/worker.ts",
    );
    add(
      "legacy fenced worker reply",
      legacyTokens,
      "tokens",
      "estimateTokens of the fenced faro-result block the parser still accepts, built from the same representative claim",
    );
    add(
      "tokens saved per worker reply",
      legacyTokens - compactTokens,
      "tokens",
      "legacy fenced reply tokens - compact one-line reply tokens for the same claim",
    );

    if (typeof worker.module.RESULT_BLOCK_HELP === "string") {
      // The exported instruction is the compact one; the old fenced instruction is reconstructed
      // from the format parseWorkerResult still reads (it changed in the 1.23 worker reply).
      const compactHelp = worker.module.RESULT_BLOCK_HELP;
      const legacyHelp = [
        "End with this block, filled in (JSON):",
        "```faro-result",
        '{"status": "DONE", "files": ["src/a.ts"], "check": "pnpm test", "checkPassed": true, "blockers": []}',
        "```",
        "status is DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED. Faro checks it against git and the check.",
      ].join("\n");
      const compactHelpTokens = estimate(compactHelp);
      const legacyHelpTokens = estimate(legacyHelp);
      add(
        "compact worker reply instruction",
        compactHelpTokens,
        "tokens",
        "estimateTokens(RESULT_BLOCK_HELP) from shared/worker.ts, the one-line instruction workers receive now",
      );
      add(
        "legacy fenced reply instruction",
        legacyHelpTokens,
        "tokens",
        "estimateTokens of the fenced faro-result instruction the parser still accepts; reconstructed because shared/worker.ts exports no legacy constant",
      );
      add(
        "tokens saved per worker reply instruction",
        legacyHelpTokens - compactHelpTokens,
        "tokens",
        "legacy fenced instruction tokens - compact instruction tokens",
      );
    }
  } else {
    notes.push(`compact worker reply n/a: ${worker.error ?? "compactClaim is missing"}`);
  }

  notes.push("Only the fixed notes are measured here; a repository's check command and .faro rules add more text when they exist.");
  return { rows, notes };
});

// ── 2. Swarm scheduling ─────────────────────────────────────────────────────────────────────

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
    const picks = nextReady({ steps, done, running }, cap);
    for (const index of picks) {
      if (running.has(index)) continue;
      running.add(index);
      ends.set(index, now + Math.max(1e-9, durations[index] ?? 1));
    }
    if (!running.size) {
      if (done.size === steps.length) return now;
      throw new Error(`DAG scheduler stalled with ${steps.length - done.size} steps left`);
    }
    const next = Math.min(...[...running].map((index) => ends.get(index) ?? now));
    now = next;
    for (const index of [...running]) {
      if ((ends.get(index) ?? Infinity) <= next + 1e-12) {
        running.delete(index);
        done.add(index);
      }
    }
  }
  if (done.size !== steps.length) throw new Error(`DAG scheduler did not finish (${steps.length - done.size} left)`);
  return now;
}

/** Batches from shared/plan.ts, each wave waiting for the slowest step of the wave before. */
function batchMakespan(planBatches, steps, durations, cap) {
  let now = 0;
  for (const batch of planBatches(steps, cap)) {
    now += Math.max(0, ...batch.map((index) => durations[index] ?? 0));
  }
  return now;
}

await measure("scheduling", "Swarm scheduling", async () => {
  const dag = await load("shared/dag.ts");
  const plan = await load("shared/plan.ts");
  if (!dag.ok || typeof dag.module.nextReady !== "function") {
    return { reason: `shared/dag.ts unavailable: ${dag.error ?? "nextReady is missing"}` };
  }
  if (!plan.ok || typeof plan.module.planBatches !== "function") {
    return { reason: `shared/plan.ts unavailable: ${plan.error ?? "planBatches is missing"}` };
  }

  const rows = [];
  const notes = [];
  const add = (metric, value, unit, method) => rows.push(row(metric, value, unit, method));

  for (const n of [8, 16, 32]) {
    const serialMakespans = [];
    const batchMakespans = [];
    const dagMakespans = [];
    const serialSpeedups = [];
    const batchSpeedups = [];

    for (let trial = 0; trial < SCHEDULE_TRIALS; trial++) {
      const seed = seedFor(n, trial);
      const durations = makeDurations(n, seed);
      // Carry the estimate on each step, as a real plan does: criticalWeights then ranks by the
      // work behind a step, not by its depth alone.
      const steps = makeGraph(n, seed).map((step, index) => ({ ...step, minutes: durations[index] }));
      const serial = durations.reduce((total, minutes) => total + minutes, 0);
      const batches = batchMakespan(plan.module.planBatches, steps, durations, SCHEDULE_CAP);
      const dagTime = simulateDag(dag.module.nextReady, steps, durations, SCHEDULE_CAP);
      serialMakespans.push(serial);
      batchMakespans.push(batches);
      dagMakespans.push(dagTime);
      serialSpeedups.push(serial / dagTime);
      batchSpeedups.push(batches / dagTime);
    }

    const graphMethod = `${SCHEDULE_TRIALS} seeded DAGs (seed 0x9e3779b9 mixed with n and trial), n=${n}, cap ${SCHEDULE_CAP}, lognormal minutes clamped to [0.25, 60]`;
    add(`n=${n} serial makespan (median)`, median(serialMakespans), "min", `${graphMethod}; fully serial = sum of every step's minutes, a plain harness runs one task at a time`);
    add(`n=${n} batch makespan (median)`, median(batchMakespans), "min", `${graphMethod}; shared/plan.ts planBatches(steps, ${SCHEDULE_CAP}) waves, each waiting for the slowest of the previous wave`);
    add(`n=${n} DAG makespan (median)`, median(dagMakespans), "min", `${graphMethod}; shared/dag.ts nextReady loop, starting up to ${SCHEDULE_CAP} ready steps per tick, no wave barrier`);
    add(`n=${n} DAG vs serial speedup (median)`, median(serialSpeedups), "x", `${graphMethod}; per-graph serial makespan / DAG makespan, median of ${SCHEDULE_TRIALS}`);
    add(`n=${n} DAG vs serial speedup (p90)`, percentile(serialSpeedups, 0.9), "x", `${graphMethod}; per-graph serial makespan / DAG makespan, nearest-rank p90 of ${SCHEDULE_TRIALS}`);
    add(`n=${n} DAG vs batches speedup (median)`, median(batchSpeedups), "x", `${graphMethod}; per-graph batch makespan / DAG makespan, median of ${SCHEDULE_TRIALS}`);
    add(`n=${n} DAG vs batches speedup (p90)`, percentile(batchSpeedups, 0.9), "x", `${graphMethod}; per-graph batch makespan / DAG makespan, nearest-rank p90 of ${SCHEDULE_TRIALS}`);
  }

  notes.push("Speedups above 1 mean the DAG scheduler finished sooner; a plain serial harness is the 1x baseline for 'DAG vs serial'.");
  return { rows, notes };
});

// ── 3. Rate limits ──────────────────────────────────────────────────────────────────────────

const STORM_TASKS = 1000;
const STORM_P = 0.3;
const STORM_CAP = 20;
const MAX_ATTEMPTS = 2;

await measure("rate-limits", "Rate limits", async () => {
  const backoff = await load("server/swarm/backoff.ts");
  if (!backoff.ok || typeof backoff.module.nextRateLimitAction !== "function") {
    return { reason: `server/swarm/backoff.ts unavailable: ${backoff.error ?? "nextRateLimitAction is missing"}` };
  }
  if (typeof backoff.module.backoffDelay !== "function") {
    return { reason: "server/swarm/backoff.ts has no backoffDelay export" };
  }

  // A representative model attempt: the lead's static notes plus 12 KB of a real repo module.
  const tokenPack = await load("shared/token-pack.ts");
  const notesModule = await load("server/plugin/notes.ts");
  const roles = await load("server/roles.ts");
  let attemptTokens = 8000;
  let tokenMethod = "assumed 8,000-token lead prompt (shared/token-pack.ts unavailable)";
  if (tokenPack.ok && typeof tokenPack.module.estimateTokens === "function") {
    const pieces = [];
    if (roles.ok && typeof roles.module.DISCIPLINE === "string") pieces.push(roles.module.DISCIPLINE);
    if (notesModule.ok && typeof notesModule.module.mainNote === "function") pieces.push(notesModule.module.mainNote(WORKHORSES, [], false));
    try {
      pieces.push(readFileSync(join(root, "shared", "dag.ts"), "utf8").slice(0, 12_000));
    } catch {
      // The notes alone are still a prompt sample.
    }
    const sample = pieces.join("\n");
    if (sample.length) {
      attemptTokens = Math.max(1, tokenPack.module.estimateTokens(sample).tokens);
      tokenMethod = `estimateTokens(discipline + mainNote + 12 KB of shared/dag.ts) = ${attemptTokens} tokens per model attempt`;
    }
  }

  const rows = [];
  const notes = [];
  let faroWasted = 0;
  let naiveWasted = 0;
  let faroWastedTokens = 0;
  let naiveWastedTokens = 0;
  let microRungs = 0;
  let stormTotal = 0;
  const storms = [];
  const waits = [];

  for (let task = 0; task < STORM_TASKS; task++) {
    const random = mulberry32((0x51ed270b ^ Math.imul(task + 1, 0x9e3779b1)) >>> 0);
    const u = Math.max(1e-9, random());
    const storm = Math.min(STORM_CAP, 1 + Math.floor(Math.log(1 - u) / Math.log(1 - STORM_P)));
    stormTotal += storm;
    storms.push(storm);

    // Faro: wait with backoff, then the 0-token micro rung after MAX_ATTEMPTS, never a fresh model.
    let hits = 0;
    let attempts = 0;
    let faroWastedHere = 0;
    let faroWait = 0;
    for (;;) {
      if (hits >= storm) break; // the next model turn would succeed, so it is not a wasted attempt
      const action = backoff.module.nextRateLimitAction({
        attempts,
        maxAttempts: MAX_ATTEMPTS,
        canMicro: true,
        microTried: false,
        canEscalate: false,
      });
      if (action.kind === "wait") {
        hits++;
        attempts++;
        faroWastedHere++;
        faroWait += backoff.module.backoffDelay({
          attempt: action.attempt,
          baseMs: 20_000,
          maxMs: 300_000,
          jitter: 0.2,
          random,
        });
        continue;
      }
      if (action.kind === "micro") {
        const micro = typeof backoff.module.microPlan === "function" ? backoff.module.microPlan(true) : null;
        if (micro && micro.tokens !== 0) throw new Error("microPlan must cost 0 tokens");
        microRungs++;
        break;
      }
      break; // escalate/fail: this simulation assumes no stronger rung is configured
    }
    faroWasted += faroWastedHere;
    faroWastedTokens += faroWastedHere * attemptTokens;
    waits.push(faroWait);

    // Naive: retry at once and pay the prompt again for every 429.
    naiveWasted += storm;
    naiveWastedTokens += storm * attemptTokens;
  }

  const add = (metric, value, unit, method) => rows.push(row(metric, value, unit, method));
  const stormMethod = `${STORM_TASKS} seeded tasks, consecutive 429s drawn from a geometric p=${STORM_P} storm capped at ${STORM_CAP}, mulberry32(0x51ed270b mixed with the task index)`;
  add("429 storm median length", median(storms), "429s", `${stormMethod}; median consecutive 429 responses before a task's first success`);
  add("retry prompt size", attemptTokens, "tokens", `${tokenMethod}; every retry is charged this many prompt tokens`);
  add("Faro wasted attempts (1000 tasks)", faroWasted, "attempts", `${stormMethod}; nextRateLimitAction with maxAttempts=${MAX_ATTEMPTS}, backoffDelay for each wait, then microPlan(true)`);
  add("naive wasted attempts (1000 tasks)", naiveWasted, "attempts", `${stormMethod}; naive harness retries immediately after every 429 until the storm ends`);
  add("wasted attempts saved (1000 tasks)", naiveWasted - faroWasted, "attempts", "naive wasted attempts - Faro wasted attempts over the same seeded storms");
  add("Faro wasted prompt tokens (1000 tasks)", faroWastedTokens, "tokens", `${stormMethod}; Faro failed attempts x retry prompt size; the micro rung itself costs 0 tokens`);
  add("naive wasted prompt tokens (1000 tasks)", naiveWastedTokens, "tokens", `${stormMethod}; naive failed attempts x retry prompt size`);
  add("wasted prompt tokens saved (1000 tasks)", naiveWastedTokens - faroWastedTokens, "tokens", "naive wasted prompt tokens - Faro wasted prompt tokens");
  add("Faro micro rungs used", microRungs, "tasks", `${stormMethod}; tasks whose storm outlived ${MAX_ATTEMPTS} waits and finished on the 0-token micro rung`);
  add("Faro backoff wait (median per task)", median(waits), "ms", `${stormMethod}; sum of backoffDelay(attempt, 20 s base, 5 min cap, 0.2 jitter) per task, median over ${STORM_TASKS}`);
  notes.push(`Storm lengths total ${stormTotal} 429s; Faro's waits are virtual (no timers are started) and the naive harness waits 0 ms before retrying.`);
  notes.push("Every task is assumed to have a worktree with work to check (canMicro=true), so the micro rung can finish it with no model; a 429 may not be billed by a provider, so the token rows conservatively count the prompt every failed retry re-sends.");
  return { rows, notes };
});

// ── 4. Native speed ─────────────────────────────────────────────────────────────────────────

function walkFiles(directory, extensions, out = []) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.endsWith(".bundle.js")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walkFiles(path, extensions, out);
    else if (extensions.has(extname(entry.name))) out.push(path);
  }
  return out;
}

/** Exactly `target` characters of real repo source, in a stable file order. */
function collectRepoText(target) {
  const files = ["server", "shared", "client", "scripts", "tests"]
    .flatMap((folder) => walkFiles(join(root, folder), new Set([".ts", ".tsx", ".mjs"])))
    .sort();
  let text = "";
  let used = 0;
  for (const path of files) {
    if (text.length >= target) break;
    try {
      const body = readFileSync(path, "utf8");
      text += body + "\n";
      used++;
    } catch {
      // A file that cannot be read simply does not contribute.
    }
  }
  return { text: text.slice(0, target), files: used, chars: Math.min(text.length, target) };
}

/** The largest repo .ts files, normalized the way shared/twice.ts indexes them. */
function kgramCorpus(twice) {
  const files = ["server", "shared", "client"]
    .flatMap((folder) => walkFiles(join(root, folder), new Set([".ts"])))
    .map((path) => ({ path, size: statSync(path).size }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 3);
  const corpus = [];
  for (const file of files) {
    try {
      const text = readFileSync(file.path, "utf8").slice(0, 300 * 1024);
      const dialect = twice.dialectOf(file.path) ?? twice.guessDialect(text);
      const norm = twice.normStream(twice.streamOf(text, dialect));
      if (norm.length) corpus.push({ path: file.path, bytes: text.length, norm });
    } catch {
      // Skip a file that cannot be normalized; the remaining corpus is still real.
    }
  }
  return corpus;
}

function checksum32(values) {
  let hash = 0x811c9dc5;
  for (const value of values) {
    hash ^= value >>> 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

await measure("native", "Native speed", async () => {
  const tokenPack = await load("shared/token-pack.ts");
  const twice = await load("shared/twice.ts");
  const wasm = await load("server/wasm.ts");
  const rows = [];
  const notes = [];
  const add = (metric, value, unit, method) => rows.push(row(metric, value, unit, method));

  let repoText = null;
  try {
    repoText = collectRepoText(1024 * 1024);
  } catch (error) {
    notes.push(`1 MB repo text n/a: ${reasonOf(error)}`);
  }

  let jsEstimateTimes = null;
  let jsEstimateValue = null;
  if (repoText && tokenPack.ok && typeof tokenPack.module.estimateTokens === "function") {
    tokenPack.module.estimateTokens(repoText.text, "code"); // warm-up
    tokenPack.module.estimateTokens(repoText.text, "code");
    jsEstimateTimes = [];
    for (let run = 0; run < 20; run++) {
      const started = performance.now();
      jsEstimateValue = tokenPack.module.estimateTokens(repoText.text, "code").tokens;
      jsEstimateTimes.push(performance.now() - started);
    }
    const method = `shared/token-pack.ts estimateTokens(text, 'code') on ${repoText.chars.toLocaleString("en-US")} chars from ${repoText.files} repo source files; 20 timed runs after 2 warm-ups`;
    add("estimateTokens JS p50", percentile(jsEstimateTimes, 0.5), "ms", method);
    add("estimateTokens JS p95", percentile(jsEstimateTimes, 0.95), "ms", method);
  } else {
    notes.push(`estimateTokens JS n/a: ${!repoText ? "no repo text" : (tokenPack.error ?? "estimateTokens is missing")}`);
  }

  let corpus = null;
  let jsKgramTimes = null;
  let jsKgramChecksum = null;
  if (twice.ok && typeof twice.module.kgrams === "function" && typeof twice.module.winnow === "function") {
    try {
      corpus = kgramCorpus(twice.module);
      if (corpus.length) {
        // The pure path: no accelerator is registered yet.
        if (typeof twice.module.setTwiceWasm === "function") twice.module.setTwiceWasm(null);
        const runPure = () => {
          let sum = 0;
          for (const file of corpus) {
            const h = twice.module.kgrams(file.norm);
            sum += twice.module.winnow(h, twice.module.W).length;
          }
          return sum;
        };
        runPure();
        runPure();
        jsKgramTimes = [];
        for (let run = 0; run < 20; run++) {
          const started = performance.now();
          runPure();
          jsKgramTimes.push(performance.now() - started);
        }
        jsKgramChecksum = checksum32(twice.module.kgrams(corpus[0].norm));
        const method = `shared/twice.ts kgrams(norm) + winnow(hashes, W) over the ${corpus.length} largest repo .ts files (${corpus.reduce((sum, file) => sum + file.bytes, 0).toLocaleString("en-US")} chars); 20 timed runs after 2 warm-ups`;
        add("kgrams+winnow JS p50", percentile(jsKgramTimes, 0.5), "ms", method);
        add("kgrams+winnow JS p95", percentile(jsKgramTimes, 0.95), "ms", method);
      } else {
        notes.push("kgrams+winnow n/a: no .ts files to fingerprint");
      }
    } catch (error) {
      notes.push(`kgrams+winnow JS n/a: ${reasonOf(error)}`);
    }
  } else {
    notes.push(`kgrams+winnow n/a: ${twice.error ?? "kgrams or winnow is missing"}`);
  }

  // Load the optional native module after the pure timings, so the accelerator cannot skew them.
  let wasmReady = false;
  let wasmReason = "server/wasm.ts is missing";
  if (wasm.ok && typeof wasm.module.initWasm === "function") {
    try {
      wasmReady = wasm.module.initWasm() === true;
      const status = typeof wasm.module.wasmStatus === "function" ? wasm.module.wasmStatus() : null;
      wasmReason = wasmReady ? "loaded" : (status?.reason ?? "initWasm returned false");
    } catch (error) {
      wasmReason = reasonOf(error);
    }
  } else if (wasm.ok) {
    wasmReason = "server/wasm.ts has no initWasm export";
  } else {
    wasmReason = wasm.error;
  }

  if (wasmReady && repoText && jsEstimateTimes && typeof wasm.module.wasmEstimateTokens === "function") {
    try {
      wasm.module.wasmEstimateTokens(repoText.text, "code");
      wasm.module.wasmEstimateTokens(repoText.text, "code");
      const wasmTimes = [];
      let wasmValue = null;
      for (let run = 0; run < 20; run++) {
        const started = performance.now();
        wasmValue = wasm.module.wasmEstimateTokens(repoText.text, "code").tokens;
        wasmTimes.push(performance.now() - started);
      }
      const method = `server/wasm.ts wasmEstimateTokens(text, 'code') on the same ${repoText.chars.toLocaleString("en-US")} chars; 20 timed runs after 2 warm-ups`;
      add("estimateTokens WASM p50", percentile(wasmTimes, 0.5), "ms", method);
      add("estimateTokens WASM p95", percentile(wasmTimes, 0.95), "ms", method);
      add("estimateTokens WASM speedup p50", percentile(jsEstimateTimes, 0.5) / percentile(wasmTimes, 0.5), "x", "JS p50 / WASM p50 for the same 1 MB text");
      add("estimateTokens WASM speedup p95", percentile(jsEstimateTimes, 0.95) / percentile(wasmTimes, 0.95), "x", "JS p95 / WASM p95 for the same 1 MB text");
      notes.push(`estimateTokens parity: JS ${jsEstimateValue}, WASM ${wasmValue}${jsEstimateValue === wasmValue ? "" : " (differs)"}.`);
    } catch (error) {
      notes.push(`estimateTokens WASM n/a: ${reasonOf(error)}`);
    }
  } else if (!wasmReady) {
    notes.push(`estimateTokens WASM n/a: ${wasmReason}`);
  } else if (typeof wasm.module.wasmEstimateTokens !== "function") {
    notes.push("estimateTokens WASM n/a: server/wasm.ts has no wasmEstimateTokens export");
  } else {
    notes.push("estimateTokens WASM n/a: the JS baseline or the 1 MB repo text was unavailable");
  }

  if (wasmReady && corpus && jsKgramTimes && typeof wasm.module.wasmKgrams === "function" && typeof wasm.module.wasmWinnow === "function") {
    try {
      const runWasm = () => {
        let sum = 0;
        for (const file of corpus) {
          const h = wasm.module.wasmKgrams(file.norm);
          sum += wasm.module.wasmWinnow(h, twice.module.W).length;
        }
        return sum;
      };
      runWasm();
      runWasm();
      const wasmTimes = [];
      for (let run = 0; run < 20; run++) {
        const started = performance.now();
        runWasm();
        wasmTimes.push(performance.now() - started);
      }
      const method = `server/wasm.ts wasmKgrams + wasmWinnow over the same ${corpus.length} largest repo .ts files; 20 timed runs after 2 warm-ups`;
      add("kgrams+winnow WASM p50", percentile(wasmTimes, 0.5), "ms", method);
      add("kgrams+winnow WASM p95", percentile(wasmTimes, 0.95), "ms", method);
      add("kgrams+winnow WASM speedup p50", percentile(jsKgramTimes, 0.5) / percentile(wasmTimes, 0.5), "x", "JS p50 / WASM p50 on the same fingerprint corpus");
      add("kgrams+winnow WASM speedup p95", percentile(jsKgramTimes, 0.95) / percentile(wasmTimes, 0.95), "x", "JS p95 / WASM p95 on the same fingerprint corpus");
      const wasmChecksum = checksum32(wasm.module.wasmKgrams(corpus[0].norm));
      notes.push(`kgrams parity: JS checksum ${jsKgramChecksum}, WASM checksum ${wasmChecksum}${jsKgramChecksum === wasmChecksum ? "" : " (differs)"}.`);
    } catch (error) {
      notes.push(`kgrams+winnow WASM n/a: ${reasonOf(error)}`);
    }
  } else if (!wasmReady) {
    notes.push(`kgrams+winnow WASM n/a: ${wasmReason}`);
  } else if (typeof wasm.module.wasmKgrams !== "function" || typeof wasm.module.wasmWinnow !== "function") {
    notes.push("kgrams+winnow WASM n/a: server/wasm.ts has no wasmKgrams or wasmWinnow export");
  } else {
    notes.push("kgrams+winnow WASM n/a: the pure baseline or the fingerprint corpus was unavailable");
  }

  const cliTimes = new Map();
  for (const [label, args] of [
    ["git rev-parse HEAD", ["rev-parse", "HEAD"]],
    ["git status --porcelain", ["status", "--porcelain"]],
    ["git rev-list --count HEAD", ["rev-list", "--max-count=1000", "--count", "HEAD"]],
  ]) {
    try {
      for (let warm = 0; warm < 2; warm++) {
        execFileSync("git", args, { cwd: root, stdio: ["ignore", "ignore", "ignore"], windowsHide: true, timeout: 15_000 });
      }
      const times = [];
      for (let run = 0; run < 20; run++) {
        const started = performance.now();
        execFileSync("git", args, { cwd: root, stdio: ["ignore", "ignore", "ignore"], windowsHide: true, timeout: 15_000 });
        times.push(performance.now() - started);
      }
      cliTimes.set(label, times);
      const method = `child_process.execFileSync('git', ${JSON.stringify(args)}, {cwd: repo root}) x20 after 2 warm-ups; process spawn + git reading this checkout`;
      add(`${label} p50`, percentile(times, 0.5), "ms", method);
      add(`${label} p95`, percentile(times, 0.95), "ms", method);
    } catch (error) {
      notes.push(`${label} n/a: ${reasonOf(error)}`);
    }
  }

  // The real sidecar entry point: server/native.ts nativeCall(op, cwd), which pays for one spawn and
  // then answers over a pipe. When this platform has no usable binary the call throws and
  // nativeStatus() (called after, so it names what the attempt found) says why.
  const nativeModulePath = join(root, "server", "native.ts");
  if (!existsSync(nativeModulePath)) {
    notes.push("native n/a: server/native.ts is not present, so the git CLI rows above are the whole comparison.");
  } else {
    const native = await load("server/native.ts");
    if (!native.ok || typeof native.module.nativeCall !== "function" || typeof native.module.nativeStatus !== "function") {
      notes.push(`native n/a: ${native.error ?? "nativeCall or nativeStatus is missing"}`);
    } else {
      const { nativeCall, nativeStatus } = native.module;
      // The first call verifies the manifest, spawns the sidecar and pings it: when this platform has
      // no usable binary it throws here, and nativeStatus() (read after) says why.
      let up = false;
      try {
        await nativeCall("ping", root);
        up = true;
      } catch (error) {
        notes.push(`native n/a: ${nativeStatus()?.reason ?? reasonOf(error)}`);
      }
      if (up) {
        // Each op is measured on its own: an op the sidecar lacks (an older build without `rev_count`)
        // or one disabled after disagreeing with git is one note, never the whole section.
        const ops = [
          { op: "head", args: [], label: "git rev-parse HEAD", metric: "native git rev-parse HEAD" },
          { op: "status", args: [], label: "git status --porcelain", metric: "native git status --porcelain" },
          { op: "rev_count", args: ["--max-count=1000"], label: "git rev-list --count HEAD", metric: "native git rev-list --count HEAD" },
        ];
        for (const { op, args, label, metric } of ops) {
          try {
            // Three warm-ups: the first three answers of head and top are compared with the CLI in the
            // background, so that cost stays out of the timed runs.
            for (let warm = 0; warm < 3; warm++) await nativeCall(op, root, args);
            const times = [];
            for (let run = 0; run < 20; run++) {
              const started = performance.now();
              await nativeCall(op, root, args);
              times.push(performance.now() - started);
            }
            const method = `server/native.ts nativeCall('${op}', repo root${args.length ? `, ${JSON.stringify(args)}` : ""}) x20 after 3 warm-ups; one pipe round-trip to the faro-native sidecar, no git child process`;
            add(`${metric} p50`, percentile(times, 0.5), "ms", method);
            add(`${metric} p95`, percentile(times, 0.95), "ms", method);
            const cli = cliTimes.get(label);
            if (cli) {
              add(`${label} native speedup p50`, percentile(cli, 0.5) / percentile(times, 0.5), "x", `CLI p50 / native p50 for the same request (${label}); above 1 means the sidecar is faster`);
              add(`${label} native speedup p95`, percentile(cli, 0.95) / percentile(times, 0.95), "x", `CLI p95 / native p95 for the same request (${label}); above 1 means the sidecar is faster`);
            }
          } catch (error) {
            notes.push(`native ${op} n/a: ${reasonOf(error)}`);
          }
        }
        notes.push(`native sidecar: ${nativeStatus().version ?? "unknown version"}, enabled on this platform.`);
      }
    }
  }

  return { rows, notes };
});

// ── 5. Bundle ───────────────────────────────────────────────────────────────────────────────

await measure("bundle", "Bundle", async () => {
  const rows = [];
  const notes = [];
  const add = (metric, value, unit, method) => rows.push(row(metric, value, unit, method));

  // 1.27: syntax colours are a single-pass scanner (faro-core.wasm, or its TypeScript twin), not Shiki,
  // so the bundle carries no grammar pack. Timed here so a regression in the scanner shows up.
  const syntax = await load("server/syntax.ts");
  if (!syntax.ok || typeof syntax.module.tokenizeSyntaxJs !== "function") {
    notes.push(`syntax scanner n/a: ${syntax.error ?? "tokenizeSyntaxJs is missing"}`);
  } else {
    try {
      const sample = collectRepoText(200_000).text;
      const times = [];
      for (let run = 0; run < 7; run++) {
        const started = performance.now();
        syntax.module.tokenizeSyntaxJs(0, sample);
        times.push(performance.now() - started);
      }
      const method = `server/syntax.ts tokenizeSyntaxJs(tsx, ${sample.length} chars of repo .ts) x7; the TypeScript twin of faro-core.wasm's tokenize_syntax_utf8`;
      add("syntax scanner (TS) p50", percentile(times, 0.5), "ms", method);
      add("syntax scanner (TS) throughput", sample.length / 1000 / (percentile(times, 0.5) / 1000), "K chars/s", method);
    } catch (error) {
      notes.push(`syntax scanner n/a: ${reasonOf(error)}`);
    }
  }

  try {
    const { reports } = await import("./bundle-report.mjs");
    const all = await reports();
    const method = "scripts/bundle-report.mjs reports(): in-memory esbuild with the same options as scripts/build.mjs, write:false and metafile:true";
    add("client bundle", all.client.bytes, "bytes", `${method}; client/faro.bundle.js`);
    add("server bundle", all.server.bytes, "bytes", `${method}; server/faro.bundle.js`);
    add("client + server bundles", all.client.bytes + all.server.bytes, "bytes", `${method}; both sides together`);
  } catch (error) {
    notes.push(`bundle bytes n/a: ${reasonOf(error)}`);
  }

  return { rows, notes, reason: rows.length ? undefined : "bundle-report.mjs and the syntax scanner are both unavailable" };
});

// ── 6. Router ───────────────────────────────────────────────────────────────────────────────

await measure("router", "Router", async () => {
  const router = await load("shared/router.ts");
  const sim = await load("shared/route-sim.ts");
  const presets = await load("shared/route-presets.ts");
  if (!router.ok || typeof router.module.TASK_KINDS === "undefined" || typeof router.module.quotasFromUsage !== "function") {
    return { reason: `shared/router.ts unavailable: ${router.error ?? "TASK_KINDS or quotasFromUsage is missing"}` };
  }
  if (!sim.ok || typeof sim.module.routeSimulate !== "function") {
    return { reason: `shared/route-sim.ts unavailable: ${sim.error ?? "routeSimulate is missing"}` };
  }
  if (!presets.ok || !Array.isArray(presets.module.ROUTE_PRESETS) || typeof presets.module.prefsFromValues !== "function") {
    return { reason: `shared/route-presets.ts unavailable: ${presets.error ?? "ROUTE_PRESETS or prefsFromValues is missing"}` };
  }

  const think = (...options) => options;
  const providers = [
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
      provider: "opencode",
      label: "OpenCode",
      status: "ready",
      enabled: true,
      models: [
        { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek v4.1 Flash", isDefault: true, thinking: think("low", "medium", "high", "max"), defaultThinking: "high" },
        { id: "opencode-go/deepseek-v4-pro", label: "DeepSeek v4 Pro", thinking: think("medium", "high") },
      ],
    },
    {
      provider: "codex",
      label: "Codex",
      status: "ready",
      enabled: true,
      models: [
        { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinking: think("medium", "high", "xhigh") },
        { id: "gpt-6.1-sol", label: "GPT-6.1 Sol", isDefault: true, thinking: think("medium", "high") },
      ],
    },
  ];
  const now = Date.parse("2026-12-04T12:00:00Z");
  const quotas = router.module.quotasFromUsage([
    { providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 62, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
    { providerId: "codex", displayName: "Codex", status: "available", windows: [{ id: "five_hour", label: "5-hour", remainingPct: 80, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
  ]);

  const rows = [];
  const times = [];
  for (const preset of presets.module.ROUTE_PRESETS) {
    const patch = preset.patch ?? {};
    const prefs = presets.module.prefsFromValues({
      routeStrategy: patch.routeStrategy ?? "balanced",
      routeReserve: patch.routeReserve ?? 10,
      routeOverrides: patch.routeOverrides ?? {},
      routeWorkhorses: patch.routeWorkhorses,
      routeOpencode: patch.routeOpencode ?? "deepseek-go",
      routeBlocked: patch.routeBlocked,
    });
    for (let warm = 0; warm < 10; warm++) {
      sim.module.routeSimulate(providers, quotas, prefs, router.module.TASK_KINDS[warm % router.module.TASK_KINDS.length], { now });
    }
    for (let run = 0; run < 200; run++) {
      const kind = router.module.TASK_KINDS[run % router.module.TASK_KINDS.length];
      const started = performance.now();
      sim.module.routeSimulate(providers, quotas, prefs, kind, { now });
      times.push(performance.now() - started);
    }
  }

  const method = `external performance.now() around 1,000 shared/route-sim.ts routeSimulate calls: 5 ROUTE_PRESETS x 200, cycling the 7 TASK_KINDS, fixture providers/quotas and a fixed clock; 10 warm-ups per preset before timing`;
  const add = (metric, value, unit, how) => rows.push(row(metric, value, unit, how));
  add("route-sim p50", percentile(times, 0.5), "ms", method);
  add("route-sim p95", percentile(times, 0.95), "ms", method);
  add("route-sim p99", percentile(times, 0.99), "ms", method);
  add("route-sim max", Math.max(...times), "ms", `${method}; slowest single call`);
  return { rows, notes: [`${times.length} measured calls across ${presets.module.ROUTE_PRESETS.length} presets; no route was launched and no quota was read from a provider.`] };
});

// ── Report ──────────────────────────────────────────────────────────────────────────────────

const ok = sections.filter((section) => section.status === "ok").length;
const result = {
  schema: "faro.bench-micro/1",
  generatedAt: new Date().toISOString(),
  runtime: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    offline: true,
  },
  summary: {
    sections: sections.length,
    ok,
    na: sections.length - ok,
  },
  sections,
};

function formatValue(value, unit) {
  if (unit === "bytes") return `${Math.round(value).toLocaleString("en-US")} B`;
  if (unit === "tokens" || unit === "attempts" || unit === "tasks" || unit === "429s") {
    return `${Math.round(value).toLocaleString("en-US")} ${unit}`;
  }
  if (unit === "ms") return `${value >= 100 ? value.toFixed(1) : value.toFixed(2)} ms`;
  if (unit === "x") return `${value.toFixed(2)}x`;
  if (unit === "%") return `${value.toFixed(1)}%`;
  return `${value} ${unit}`;
}

function escapeCell(text) {
  return String(text).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function markdown(report) {
  const lines = [];
  lines.push("# Faro micro-benchmark (offline)");
  lines.push("");
  lines.push(
    `Measured ${report.generatedAt} on ${report.runtime.platform}/${report.runtime.arch} with Node ${report.runtime.node}. No network, no models, no Claude.`,
  );
  lines.push("");
  lines.push(
    "The baseline is a plain single-agent harness: no plugin, no system notes, no Faro tools. Every row says how it was measured.",
  );
  lines.push("");
  lines.push("| Section | Metric | Value | How it was measured |");
  lines.push("|---|---:|---:|---|");
  for (const section of report.sections) {
    if (section.status === "n/a") {
      const reason = section.reason.replace(/^n\s*\/\s*a\s*:\s*/i, "");
      lines.push(`| ${escapeCell(section.title)} | n/a | n/a | ${escapeCell(`n/a: ${reason}`)} |`);
      continue;
    }
    for (const item of section.rows) {
      lines.push(`| ${escapeCell(section.title)} | ${escapeCell(item.metric)} | ${escapeCell(formatValue(item.value, item.unit))} | ${escapeCell(item.method)} |`);
    }
  }
  const notes = report.sections.flatMap((section) => (section.notes ?? []).map((note) => `- **${section.title}**: ${note}`));
  if (notes.length) {
    lines.push("");
    lines.push("## Notes");
    lines.push("");
    lines.push(...notes);
  }
  lines.push("");
  lines.push(`_${report.summary.ok} of ${report.summary.sections} sections measured, ${report.summary.na} n/a._`);
  return lines.join("\n");
}

if (wantJson) {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} else {
  process.stdout.write(markdown(result) + "\n");
}
