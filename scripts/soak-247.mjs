#!/usr/bin/env node
/**
 * Faro's accelerated 24/7 soak: N cycles of the work a long-running daemon does, squeezed into
 * seconds, to show nothing grows without bound, slows down or leaks.
 *
 *   node --no-warnings --import ./tests/register.mjs scripts/soak-247.mjs [--cycles 2000] [--json]
 *
 * Each cycle is one simulated slice of a day: quota windows burn and reset, gateways run dry and
 * come back, 50 agents claim and release files, check logs are compressed, and outcomes and daemon
 * state are written. Disk writes go to a fresh temporary folder, removed at the end. Nothing talks
 * to a provider or a model. Every random input is seeded.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (relativePath) => import(pathToFileURL(join(root, relativePath)).href);

const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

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

/** A garbage collector when the runtime lets us have one, so heap growth is retained memory, not churn. */
function gcHandle() {
  if (typeof globalThis.gc === "function") return globalThis.gc;
  try {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc");
    return typeof gc === "function" ? gc : null;
  } catch {
    return null;
  }
}

const think = (...options) => options;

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

const HOUR = 3_600_000;
const START = Date.parse("2026-12-01T00:00:00Z");
/** Each cycle advances the simulated clock this much: 400 cycles is about 3.3 days, 2000 about 2.3 weeks. */
const CYCLE_MS = 12 * 60_000;

/**
 * The quota picture at simulated time `t`: the 5-hour session burns and resets, the weekly window
 * resets every seven days, spikes eat a session at once, and OpenCode Go runs dry now and then.
 */
function usageAt(t, random) {
  const sessionElapsed = ((t - START) % (5 * HOUR)) / (5 * HOUR);
  const weekElapsed = ((t - START) % (7 * 24 * HOUR)) / (7 * 24 * HOUR);
  const spike = random() < 0.1 ? 0.6 : 0;
  const session = Math.max(0, Math.round(100 * (1 - Math.min(1, sessionElapsed * 1.3 + spike))));
  const week = Math.max(0, Math.round(100 * (1 - weekElapsed * 0.9)));
  const sessionReset = new Date(t + (1 - sessionElapsed) * 5 * HOUR).toISOString();
  const weekReset = new Date(t + (1 - weekElapsed) * 7 * 24 * HOUR).toISOString();
  const goDry = random() < 0.15;
  return [
    {
      providerId: "claude",
      displayName: "Claude",
      status: "available",
      windows: [
        { id: "five_hour", label: "Session", remainingPct: session, resetsAt: sessionReset, durationSeconds: 18_000 },
        { id: "seven_day", label: "Weekly", remainingPct: week, resetsAt: weekReset, durationSeconds: 604_800 },
      ],
    },
    {
      providerId: "codex",
      displayName: "Codex",
      status: random() < 0.05 ? "error" : "available",
      error: "429 rate limited",
      windows: [{ id: "five_hour", label: "5-hour", remainingPct: Math.round(100 * random()), resetsAt: sessionReset, durationSeconds: 18_000 }],
    },
    {
      providerId: "opencode",
      displayName: "OpenCode Go",
      status: "available",
      windows: [{ id: "weekly", label: "Weekly $", remainingPct: goDry ? 0 : week, resetsAt: weekReset, durationSeconds: 604_800 }],
    },
  ];
}

/** A failing vitest log of a few hundred lines, varied by the seed. */
function bigLog(random) {
  const lines = [" RUN  v3.2.4 /work/app", ""];
  let passed = 0;
  for (let f = 0; f < 40; f++) {
    const count = 3 + Math.floor(random() * 5);
    lines.push(` ✓ src/m${f}.test.ts (${count} tests) ${Math.floor(random() * 300)}ms`);
    for (let t = 0; t < count; t++, passed++) lines.push(`   ✓ case ${t} ${Math.floor(random() * 20)}ms`);
  }
  lines.push(" FAIL  src/m7.test.ts > case 2", "AssertionError: expected 3 to be 4", " ❯ src/m7.test.ts:41:12");
  for (let s = 0; s < 12; s++) lines.push(`     at node_modules/vitest/dist/chunk-${s}.js:${100 + s}:9`);
  lines.push("", " Test Files  1 failed | 39 passed (40)", `      Tests  1 failed | ${passed} passed (${passed + 1})`, "   Duration  9.10s");
  return lines.join("\n");
}

const AGENTS = 50;
const FILES = Array.from({ length: 120 }, (_, i) => `src/${["api", "ui", "core", "db"][i % 4]}/file-${i}.ts`);
const FOLDERS = ["src/api/", "src/ui/", "src/core/", "src/db/"];
const KINDS = ["plan", "build", "debug", "review", "ui", "explore", "quick"];
const SIGNALS = ["verified", "failed", "stale", "unverified"];
const LANES = ["claude/claude-sonnet-5-5", "codex/gpt-6.2-sol", "opencode/opencode-go/deepseek-v4.1-flash", "opencode/opencode/deepseek-v4.1-flash-free"];

/** Adversarial glob inputs: 60 KB keys with near-miss tails against 3-star patterns. */
const BIG_KEY = "a".repeat(60_000);
const ADVERSARIAL = [
  [`${BIG_KEY}b`, "*a*a*c"],
  [BIG_KEY, "*a*a*b"],
  [`${"ab".repeat(30_000)}`, "*ab*ba*abc"],
  [`${BIG_KEY}`, "a*a*a*a*"], // four stars: rejected outright
  [`claude/${BIG_KEY}`, "claude*"],
];

function timers() {
  return process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
}

/** Runs `cycles` simulated slices and returns the soak metrics. */
export async function runSoak(cycles = 400) {
  const router = await load("shared/router.ts");
  const { compressCheckOutput } = await load("shared/compress.ts");
  const { Claims } = await load("server/claims.ts");
  const { Track } = await load("server/track.ts");
  const { faroState } = await load("server/state.ts");

  const gc = gcHandle();
  const random = mulberry32(0x5eed247);
  const dir = await mkdtemp(join(tmpdir(), "faro-soak-"));
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled++;
  };
  process.on("unhandledRejection", onUnhandled);
  const timersBefore = timers();

  const errors = [];
  const routeTimes = [];
  const ladderTimes = [];
  const globTimes = [];
  const compressTimes = [];
  let claimsPeak = 0;
  let claimsLeaked = 0;
  let trackCount = 0;
  let trackOnDisk = -1;
  let stateOnDisk = false;
  let timersLeaked = 0;
  let heapBase = 0;
  let heapEnd = 0;
  const warmup = Math.max(10, Math.floor(cycles * 0.1));
  const cwds = ["/work/repo-a", "/work/repo-b"];
  const held = new Map();
  let clock = START;

  try {
    const claims = new Claims(() => clock);
    const track = new Track();
    await track.enable(join(dir, "faro-track.json"));
    await faroState.enable(join(dir, "faro-state.json"));

    for (let cycle = 0; cycle < cycles; cycle++) {
      clock = START + cycle * CYCLE_MS;
      try {
        // Router churn: rotating burn, resets, exhausted gateways and free-twin fallbacks.
        const quotas = router.quotasFromUsage(usageAt(clock, random));
        const health = router.healthByProvider(quotas, clock);
        if (!(health instanceof Map)) throw new Error("healthByProvider did not return a Map");
        const exhausted = random() < 0.2 ? ["opencode-go"] : random() < 0.1 ? ["claude"] : [];
        const strategy = ["balanced", "saver", "quality"][cycle % 3];
        const prefs = { strategy, reservePct: 10, overrides: {}, workhorses: ["opencode/opencode-go/deepseek-*-flash@max"], opencode: "all", spend: "cheap" };
        for (const kind of KINDS) {
          const req = { kind, now: clock, exhausted, ...(exhausted.length && kind === "build" ? { twinOf: "opencode-go/deepseek-v4.1-flash" } : {}), load: { claude: cycle % 3, codex: cycle % 2 } };
          const started = performance.now();
          const result = router.route(FLEET, quotas, prefs, req);
          routeTimes.push(performance.now() - started);
          if (!Array.isArray(result.picks) || !Array.isArray(result.blocked)) throw new Error("route returned a malformed result");
          if (exhausted.includes("opencode-go") && result.picks[0]?.lane.model?.startsWith("opencode-go/")) {
            throw new Error(`route picked ${result.picks[0].lane.key} on an exhausted gateway`);
          }
        }
        const ladderStarted = performance.now();
        router.cascadeLadder(FLEET, quotas, prefs, KINDS[cycle % KINDS.length], { now: clock, exhausted });
        ladderTimes.push(performance.now() - ladderStarted);

        // Claims churn: 50 agents claim and release files and folders in two repos.
        for (let i = 0; i < 10; i++) {
          const agent = `agent-${Math.floor(random() * AGENTS)}`;
          const cwd = cwds[Math.floor(random() * cwds.length)];
          const key = `${cwd}|${agent}`;
          if (held.has(key) && random() < 0.5) {
            claims.release(agent, cwd);
            held.delete(key);
          } else {
            const paths = random() < 0.1 ? [FOLDERS[Math.floor(random() * FOLDERS.length)]] : [FILES[Math.floor(random() * FILES.length)], FILES[Math.floor(random() * FILES.length)]];
            const { granted } = claims.claim(cwd, agent, `task ${cycle}`, paths);
            if (granted.length) held.set(key, true);
          }
        }
        const live = cwds.reduce((sum, cwd) => sum + claims.board(cwd).length, 0);
        claimsPeak = Math.max(claimsPeak, live);
        if (live > AGENTS * cwds.length * 50) throw new Error(`claims board grew to ${live}`);

        // Adversarial globs, every 20 cycles.
        if (cycle % 20 === 0) {
          for (const [key, glob] of ADVERSARIAL) {
            // Best of three, so a GC pause or a busy machine is not mistaken for backtracking.
            let best = Infinity;
            for (let r = 0; r < 3; r++) {
              const started = performance.now();
              router.matchesGlob(key, glob);
              best = Math.min(best, performance.now() - started);
            }
            globTimes.push(best);
          }
        }

        // Check-output bursts, every 10 cycles.
        if (cycle % 10 === 0) {
          for (let b = 0; b < 3; b++) {
            const log = bigLog(random);
            const started = performance.now();
            const out = compressCheckOutput(log);
            compressTimes.push(performance.now() - started);
            if (out.text.length > 1600 || out.text.length >= log.length) throw new Error("compressCheckOutput did not compress");
          }
        }

        // Outcomes and daemon state, written fast.
        for (let i = 0; i < 12; i++) {
          track.record(LANES[i % LANES.length], KINDS[(cycle + i) % KINDS.length], SIGNALS[Math.floor(random() * SIGNALS.length)], { tokens: 1000 + Math.floor(random() * 50_000), durationMs: Math.floor(random() * 600_000) }, `agent-${i}`, new Date().toISOString());
        }
        faroState.set("soak.cycle", cycle);
        faroState.set("soak.lastDigest", { at: new Date(clock).toISOString(), agents: held.size });
        if (cycle % 50 === 49) await Promise.all([track.flush(), faroState.flush()]);
      } catch (error) {
        errors.push(`cycle ${cycle}: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (cycle === warmup - 1) {
        gc?.();
        heapBase = process.memoryUsage().heapUsed;
      }
    }

    // Wind down: every agent releases, everything pending is written.
    for (const key of held.keys()) {
      const [cwd, agent] = key.split("|");
      claims.release(agent, cwd);
    }
    claimsLeaked = cwds.reduce((sum, cwd) => sum + claims.board(cwd).length, 0);
    trackCount = track.count();
    await track.flush();
    await faroState.dispose();
    const savedTrack = JSON.parse(await readFile(join(dir, "faro-track.json"), "utf8"));
    trackOnDisk = Array.isArray(savedTrack.outcomes) ? savedTrack.outcomes.length : -1;
    const savedState = JSON.parse(await readFile(join(dir, "faro-state.json"), "utf8"));
    stateOnDisk = savedState["soak.cycle"] === cycles - 1;
    gc?.();
    heapEnd = process.memoryUsage().heapUsed;
    // Let any stray microtask settle before counting timers and rejections.
    await new Promise((resolve) => setImmediate(resolve));
    timersLeaked = Math.max(0, timers() - timersBefore);
  } catch (error) {
    errors.push(`setup/teardown: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  const routeP95Ms = round(percentile(routeTimes, 0.95));
  const globAdversarialMaxMs = round(globTimes.length ? Math.max(...globTimes) : 0);
  const heapGrowthMB = round((heapEnd - heapBase) / (1024 * 1024), 2);
  const trackCapped = trackCount > 0 && trackCount <= 4000;
  const trackFlushed = trackOnDisk === trackCount;
  const errorCount = errors.length + unhandled;
  const ok =
    errorCount === 0 &&
    routeP95Ms < 5 &&
    globAdversarialMaxMs < 10 &&
    claimsLeaked === 0 &&
    heapGrowthMB < 64 &&
    trackCapped &&
    trackFlushed &&
    stateOnDisk &&
    timersLeaked === 0;

  return {
    schema: "faro.soak-247/1",
    ok,
    cycles,
    simulatedHours: round((cycles * CYCLE_MS) / HOUR, 1),
    errors: errorCount,
    errorSamples: errors.slice(0, 5),
    unhandledRejections: unhandled,
    heapGrowthMB,
    gcAvailable: !!gc,
    routeCalls: routeTimes.length,
    routeP50Ms: round(percentile(routeTimes, 0.5)),
    routeP95Ms,
    routeMaxMs: round(routeTimes.length ? Math.max(...routeTimes) : 0),
    ladderP95Ms: round(percentile(ladderTimes, 0.95)),
    globAdversarialMaxMs,
    compressP95Ms: round(percentile(compressTimes, 0.95)),
    claimsPeak,
    claimsLeaked,
    trackOutcomes: trackCount,
    trackOnDisk,
    trackCapped,
    stateFlushed: stateOnDisk,
    timersLeaked,
  };
}

function argValue(name, fallback) {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number.parseInt(process.argv[at + 1] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const report = await runSoak(argValue("--cycles", 400));
  if (process.argv.includes("--json")) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    const lines = [
      `# Faro 24/7 soak (${report.cycles} cycles, ~${report.simulatedHours} simulated hours): ${report.ok ? "OK" : "FAILED"}`,
      "",
      "| Metric | Value |",
      "|---|---:|",
      ...Object.entries(report)
        .filter(([key]) => !["schema", "errorSamples"].includes(key))
        .map(([key, value]) => `| ${key} | ${value} |`),
    ];
    if (report.errorSamples.length) lines.push("", "Errors:", ...report.errorSamples.map((e) => `- ${e}`));
    process.stdout.write(lines.join("\n") + "\n");
  }
  process.exitCode = report.ok ? 0 : 1;
}
