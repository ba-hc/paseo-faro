import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const F = await load("/shared/flight.ts");
const T = await load("/shared/track.ts");
const R = await load("/shared/router.ts");
const P = await load("/server/worktree-pool.ts");
const B = await load("/server/contract-build.ts");

// ── Flight classes ─────────────────────────────────────────────────────────────────────────────

test("flight: solo, oracle, orchestrator and swarm, with their thinking ceilings", () => {
  assert.deepEqual(
    [F.classifyFlight({ specBytes: 400 }).mode, F.classifyFlight({ specBytes: 400 }).thinkingCeiling],
    ["solo", "medium"],
  );
  assert.equal(F.classifyFlight({ specBytes: 1700, touchedFiles: 1 }).mode, "solo");
  assert.equal(F.classifyFlight({ specBytes: 400, attempt: 2 }).thinkingCeiling, "high");
  // An explicit mode is never solo by size alone.
  assert.equal(F.classifyFlight({ specBytes: 400, explicitMode: "oracle" }).mode, "oracle");

  const oracle = F.classifyFlight({ specBytes: 2500, touchedFiles: 3, kind: "debug" });
  assert.deepEqual([oracle.mode, oracle.thinkingCeiling], ["oracle", "high"]);
  assert.equal(F.classifyFlight({ specBytes: 2500, touchedFiles: 2, kind: "debug", attempt: 2 }).thinkingCeiling, "xhigh");
  assert.equal(F.classifyFlight({ specBytes: 2500, touchedFiles: 2, kind: "review" }).mode, "oracle");

  const orch = F.classifyFlight({ specBytes: 4000, touchedFiles: 5, kind: "build" });
  assert.deepEqual([orch.mode, orch.thinkingCeiling], ["orchestrator", "high"]);
  assert.equal(F.classifyFlight({ specBytes: 4000, touchedFiles: 5, kind: "plan" }).thinkingCeiling, "xhigh");
  assert.equal(F.classifyFlight({ specBytes: 4000, touchedFiles: 5, kind: "build", attempt: 3 }).thinkingCeiling, "xhigh");

  const swarm = F.classifyFlight({ specBytes: 9000, touchedFiles: 12, kind: "build" });
  assert.deepEqual([swarm.mode, swarm.thinkingCeiling], ["swarm", "medium"]);
  assert.equal(F.classifyFlight({ specBytes: 300, explicitMode: "swarm" }).mode, "swarm");
  assert.equal(F.classifyFlight({ specBytes: 300, explicitMode: "hive" }).mode, "swarm");
  assert.equal(F.classifyFlight({ specBytes: 9000, touchedFiles: 12, kind: "plan" }).thinkingCeiling, "xhigh");
  assert.equal(F.classifyFlight({ specBytes: 9000, touchedFiles: 12, attempt: 2 }).thinkingCeiling, "xhigh");
  for (const f of [oracle, orch, swarm]) assert.ok(f.reason.length > 0);
});

test("flight: capThinkingOption picks the highest effort at or below the ceiling", () => {
  assert.equal(F.capThinkingOption(["low", "medium", "high", "xhigh", "max"], "high"), "high");
  assert.equal(F.capThinkingOption(["low", "medium", "high", "xhigh"], "xhigh"), "xhigh");
  assert.equal(F.capThinkingOption(["low", "high"], "medium"), "low");
  assert.equal(F.capThinkingOption(["Medium", "HIGH"], "high"), "HIGH");
  assert.equal(F.capThinkingOption(["high", "max"], "medium"), null);
  assert.equal(F.capThinkingOption([], "xhigh"), null);
  assert.equal(F.capThinkingOption(["fast", "medium"], "low"), null, "unknown ids are never picked");
});

// ── Contextual bandit ──────────────────────────────────────────────────────────────────────────

const NOW = Date.parse("2026-12-04T12:00:00Z");
const at = (daysAgo = 1) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const many = (n, lane, kind, signal, extra = {}) => Array.from({ length: n }, () => ({ at: at(), lane, kind, signal, ...extra }));

test("bandit: nudges stay within ±2 whatever the signals say", () => {
  assert.equal(T.MAX_NUDGE, 2);
  const rows = [
    ...many(40, "a/fast", "build", "verified", { durationMs: 1, costUsd: 0.0001, sizeBucket: "small" }),
    ...many(40, "b/slow", "build", "failed", { durationMs: 10_000_000, costUsd: 500, sizeBucket: "small" }),
    ...many(40, "c/mid", "build", "verified", { durationMs: 5000, tokens: 1e9 }),
  ];
  for (const options of [{}, { maxNudge: 50, efficiencyWeight: 50 }, { maxNudge: 50, efficiencyWeight: 50, explore: 50 }]) {
    for (const s of T.trackTable(rows, NOW, options).values()) assert.ok(Math.abs(s.nudge) <= 2, `${JSON.stringify(options)} ${s.lane} ${s.nudge}`);
  }
  const table = T.trackTable(rows, NOW, { maxNudge: 50, efficiencyWeight: 50 });
  assert.equal(table.get("a/fast|build|small").nudge, 2);
  assert.equal(table.get("b/slow|build|small").nudge, -2);
});

test("bandit: a sized key, and the plain lane|kind key when that size has no record", () => {
  assert.equal(T.statKey("x/y", "build"), "x/y|build");
  assert.equal(T.statKey("x/y", "build", "large"), "x/y|build|large");
  assert.equal(T.sizeBucketOf(200, 1), "small");
  assert.equal(T.sizeBucketOf(2000, 1), "medium");
  assert.equal(T.sizeBucketOf(200, 9), "large");

  // Good at small tasks, bad at large ones.
  const rows = [...many(20, "claude/s", "build", "verified", { sizeBucket: "small" }), ...many(20, "claude/s", "build", "failed", { sizeBucket: "large" })];
  const table = T.trackTable(rows, NOW);
  assert.ok(table.get("claude/s|build|small").nudge > 1.5);
  assert.ok(table.get("claude/s|build|large").nudge < -1.5);
  assert.ok(table.has("claude/s|build"), "the plain row is still there");
  assert.equal(T.scoreboard(table).length, 1, "the scoreboard shows the plain row only");

  const nudges = T.nudgesOf(table);
  assert.ok(T.lookupNudge(nudges, "claude/s", "build", "small").nudge > 1.5);
  assert.ok(T.lookupNudge(nudges, "claude/s", "build", "large").nudge < -1.5);
  // No record for medium: the plain row speaks.
  assert.equal(T.lookupNudge(nudges, "claude/s", "build", "medium"), nudges.get("claude/s|build"));
  assert.equal(T.lookupNudge(nudges, "claude/s", "build"), nudges.get("claude/s|build"));

  // The router reads the sized key first, and falls back to the plain one.
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet", thinking: ["medium"], isDefault: true }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT", thinking: ["medium"], isDefault: true }] },
  ];
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [] };
  const lane = "codex/gpt-6.1";
  const track = new Map([
    [T.statKey(lane, "debug"), { nudge: 1, reason: "plain" }],
    [T.statKey(lane, "debug", "large"), { nudge: -2, reason: "sized" }],
  ]);
  const scoreOf = (res) => res.ranked.find((p) => p.lane.provider === "codex").score;
  const base = scoreOf(R.route(providers, [], prefs, { kind: "debug", now: NOW }));
  const r2 = (n) => Math.round(n * 100) / 100;
  assert.equal(scoreOf(R.route(providers, [], prefs, { kind: "debug", now: NOW, track, sizeBucket: "large" })), r2(base - 2));
  assert.equal(scoreOf(R.route(providers, [], prefs, { kind: "debug", now: NOW, track, sizeBucket: "small" })), r2(base + 1));
  assert.equal(scoreOf(R.route(providers, [], prefs, { kind: "debug", now: NOW, track })), r2(base + 1));
});

test("bandit: between two lanes that pass as often, the faster and cheaper one wins", () => {
  const rows = [
    ...many(20, "a/quick", "build", "verified", { durationMs: 30_000, costUsd: 0.02 }),
    ...many(20, "b/slow", "build", "verified", { durationMs: 240_000, costUsd: 0.2 }),
  ];
  const table = T.trackTable(rows, NOW);
  const quick = table.get("a/quick|build");
  const slow = table.get("b/slow|build");
  assert.equal(quick.rate, slow.rate);
  assert.ok(quick.nudge > slow.nudge, `${quick.nudge} vs ${slow.nudge}`);
  assert.ok(quick.nudge > 0 && slow.nudge < 0);
  assert.ok(quick.efficiency > 0 && slow.efficiency < 0);
  assert.equal(quick.avgMs, 30_000);
  assert.match(quick.reason, /faster or cheaper/);
  // A lane that fails more earns no speed bonus, however fast.
  const dominated = T.trackTable(
    [...many(10, "a/quick", "build", "verified", { durationMs: 1000 }), ...many(10, "a/quick", "build", "failed", { durationMs: 1000 }), ...many(20, "b/slow", "build", "verified", { durationMs: 900_000 })],
    NOW,
  ).get("a/quick|build");
  assert.ok(!(dominated.efficiency > 0));
  // Without speed or cost, nothing changes: the 1.13 numbers.
  const plain = T.trackTable([...many(20, "a/quick", "build", "verified"), ...many(20, "b/slow", "build", "verified")], NOW);
  assert.equal(plain.get("a/quick|build").nudge, plain.get("b/slow|build").nudge);
  assert.equal(plain.get("a/quick|build").efficiency, undefined);
});

test("bandit: a legacy track file reads and scores as before", async () => {
  const legacy = { v: 1, outcomes: many(20, "claude/claude-sonnet-5-5", "build", "verified", { agentId: "a1" }) };
  const read = legacy.outcomes.map(T.readOutcome);
  assert.ok(read.every(Boolean));
  assert.deepEqual(Object.keys(read[0]).sort(), ["agentId", "at", "kind", "lane", "signal"]);
  const s = T.trackTable(read, NOW).get("claude/claude-sonnet-5-5|build");
  assert.ok(s.nudge > 1.5 && s.nudge <= 2);
  assert.equal(s.reason, "verified 20 of 20 build turns for you");
  assert.equal(s.sizeBucket, undefined);
  // New fields survive a round trip; broken ones are dropped, not the record.
  const fresh = T.readOutcome({ at: at(), lane: "a/b", kind: "build", signal: "verified", sizeBucket: "large", durationMs: 1200, costUsd: 0.01, tokens: 900 });
  assert.deepEqual(fresh, { at: at(), lane: "a/b", kind: "build", signal: "verified", sizeBucket: "large", durationMs: 1200, costUsd: 0.01, tokens: 900 });
  const junk = T.readOutcome({ at: at(), lane: "a/b", kind: "build", signal: "verified", sizeBucket: "huge", durationMs: -1, costUsd: "x" });
  assert.deepEqual(junk, { at: at(), lane: "a/b", kind: "build", signal: "verified" });

  // The daemon's store loads an old file and keeps the new signals it is given.
  const S = await load("/server/track.ts");
  const dir = mkdtempSync(join(tmpdir(), "faro-bandit-"));
  const file = join(dir, "faro-track.json");
  writeFileSync(file, JSON.stringify(legacy));
  const store = new S.Track();
  await store.enable(file);
  assert.equal(store.count(), 20);
  const o = store.record("claude/claude-sonnet-5-5", "build", "verified", { sizeBucket: "small", durationMs: 1500.4, costUsd: Number.NaN });
  assert.deepEqual([o.sizeBucket, o.durationMs, "costUsd" in o], ["small", 1500, false]);
  assert.equal(store.count(), 21);
  store.reset();
  rmSync(dir, { recursive: true, force: true });
});

// ── Micro-repair helpers ───────────────────────────────────────────────────────────────────────

test("micro-repair: a short excerpt, and affected-only runs only for a check that runs tests", async () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i} ok`).join("\n") + "\nError: expected 2, got 3\n1 failed, 40 passed";
  const prompt = B.microRepairPrompt({ text: "Add two", files: ["src/two.ts"] }, "npm test", long);
  assert.ok(prompt.length < B.MICRO_REPAIR_EXCERPT + 600, `${prompt.length}`);
  assert.match(prompt, /expected 2, got 3/);
  assert.match(prompt, /src\/two\.ts/);
  assert.equal(B.checkRunsTests("npm test"), true);
  assert.equal(B.checkRunsTests("npx vitest run"), true);
  assert.equal(B.checkRunsTests("npm run build && npm run lint"), false);
  assert.equal(B.checkRunsTests(null), false);
  assert.equal(await B.affectedFirst(tmpdir(), null), null);
  assert.equal(await B.affectedFirst(tmpdir(), "not-a-sha"), null);
});

// ── Pre-warmed worktree pool ───────────────────────────────────────────────────────────────────

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("worktree pool: warm → acquire (reused, clean, new branch) → release → dispose leaves nothing", async () => {
  const base = mkdtempSync(join(tmpdir(), "faro-pool-"));
  const repo = join(base, "repo");
  const poolRoot = join(base, "pool");
  mkdirSync(repo, { recursive: true });
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "t@t");
  sh(repo, "config", "user.name", "t");
  sh(repo, "config", "core.autocrlf", "false");
  writeFileSync(join(repo, "a.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "init");

  const pool = new P.WorktreePool({ max: 2, root: poolRoot });
  try {
    await pool.warm(repo);
    assert.equal(pool.size(repo), 2);
    const listed = () => sh(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;
    assert.equal(listed(), 3, "the repository and two standby worktrees");

    // A commit after warming: acquire still starts from the repository's HEAD, not the standby's.
    writeFileSync(join(repo, "b.txt"), "two\n");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "second");
    const head = sh(repo, "rev-parse", "HEAD");

    const t0 = performance.now();
    const got = await pool.acquire(repo, "faro/step-1");
    const ms = performance.now() - t0;
    assert.equal(got.pooled, true);
    assert.equal(got.branch, "faro/step-1");
    assert.equal(pool.size(repo), 1);
    assert.equal(sh(got.dir, "rev-parse", "--abbrev-ref", "HEAD"), "faro/step-1");
    assert.equal(sh(got.dir, "rev-parse", "HEAD"), head);
    assert.ok(existsSync(join(got.dir, "b.txt")));
    assert.equal(sh(got.dir, "status", "--porcelain"), "");
    console.log(`pooled acquire: ${ms.toFixed(1)} ms`);

    // Leave a mess; release cleans it and puts the worktree back.
    writeFileSync(join(got.dir, "junk.tmp"), "x");
    writeFileSync(join(got.dir, "a.txt"), "changed\n");
    await pool.release(repo, got.dir);
    assert.equal(pool.size(repo), 2);
    assert.equal(sh(got.dir, "status", "--porcelain"), "");
    assert.ok(!existsSync(join(got.dir, "junk.tmp")));

    // Reused on a new branch, clean.
    const again = await pool.acquire(repo, "faro/step-2", "main");
    assert.equal(again.pooled, true);
    assert.equal(sh(again.dir, "rev-parse", "--abbrev-ref", "HEAD"), "faro/step-2");
    assert.equal(sh(again.dir, "status", "--porcelain"), "");

    // With the pool drained, a fresh worktree is made; a full pool removes what comes back.
    const a = await pool.acquire(repo, "faro/step-3");
    const b = await pool.acquire(repo, "faro/step-4");
    assert.equal(pool.size(repo), 0);
    assert.equal([a.pooled, b.pooled].filter(Boolean).length, 1);
    await pool.release(repo, again.dir);
    await pool.release(repo, a.dir);
    await pool.release(repo, b.dir);
    assert.equal(pool.size(repo), 2);
    assert.equal(listed(), 3);

    await pool.dispose();
    assert.equal(pool.size(repo), 0);
    assert.equal(listed(), 1, "only the repository's own worktree is left");
    const leftovers = existsSync(poolRoot) ? readdirSync(poolRoot).flatMap((d) => readdirSync(join(poolRoot, d))) : [];
    assert.deepEqual(leftovers, [], "no pool folder is left on disk");
    // A disposed pool adds nothing, and disposing twice is harmless.
    await pool.warm(repo);
    assert.equal(pool.size(repo), 0);
    await pool.dispose();
  } finally {
    await pool.dispose();
    rmSync(base, { recursive: true, force: true });
  }
});

test("worktree pool: a deleted repository is disposed of quietly", async () => {
  const base = mkdtempSync(join(tmpdir(), "faro-pool-gone-"));
  const repo = join(base, "repo");
  mkdirSync(repo, { recursive: true });
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.email", "t@t");
  sh(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "one\n");
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "init");
  const pool = new P.WorktreePool({ max: 1, root: join(base, "pool") });
  await pool.warm(repo);
  assert.equal(pool.size(repo), 1);
  rmSync(repo, { recursive: true, force: true });
  await pool.dispose();
  assert.equal(pool.size(repo), 0);
  rmSync(base, { recursive: true, force: true });
});
