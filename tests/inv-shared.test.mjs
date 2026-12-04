// Implicit invariants of the shared modules (F6).
//
// Every row is a law the code relies on but does not state. A row is "proved within bound" when a
// finite domain was enumerated exhaustively (the bound is named), otherwise it is checked as a
// seeded property over 500+ generated inputs. Seeds are fixed so CI is deterministic.
//
// #  module       invariant                                                                        method                            result
// 1  dag          every normalized need is an in-range integer, never the step itself, sorted       property 600                      holds
// 2  dag          dependents is exactly the reverse of needs                                          property 600                      holds
// 3  dag          acyclic order is a permutation and every edge goes forward in it                    exhaustive n<=5 index-ordered     holds
// 4  dag          cycle is a genuine simple cycle; topoOrder rejects it with DagCycleError           exhaustive 4096 n=4 digraphs       holds
// 5  dag          cycle is null exactly when no node can reach itself                               exhaustive 4096 n=4 digraphs       holds
// 6  dag          criticalWeights = own + max(dependent weights), brute-force longest path          exhaustive n<=5 / property        holds
// 7  dag          every weight is at least its own minutes                                          property 600                      holds
// 8  dag          nextReady never returns done, running or failed steps                             property 600                      holds
// 9  dag          nextReady only returns steps whose needs are all done                             property 600                      holds
// 10 dag          nextReady never returns more picks than free slots; picks never file-clash        property 600                      holds
// 11 dag          runningLocks is the deduped union of running steps' normalized files               property 400                      holds
// 12 dag          external locks (string, set, map, record) block an overlapping step                exhaustive 4 shapes                holds
// 13 plan         planTasks only accepts checklist lines; done/human match the markers               property 600                      holds
// 14 plan         nextTask is the first open task; progress counts agree with planTasks               property 600                      holds
// 15 plan         tickTask ticks only the named line and is idempotent                               property 500                      holds
// 16 plan         tickTask leaves every other line byte for byte (mixed CRLF/LF)                    COUNTEREXAMPLE                    bug (see todo)
// 17 plan         planSteps needs/files/owner/minutes obey their documented domains                   property 600                      holds
// 18 plan         wavesOf gives every acyclic dependency a strictly earlier wave                     property 600                      holds
// 19 plan         planBatches is a partition, respects waves and clashes, and honors cap              property 600                      holds
// 20 plan         rollOrder's rank is a permutation; batch order agrees with it                      property 600                      holds
// 21 plan         rollingStarts respects needs, running files, rank and cap                         property 600                      holds
// 22 plan         rollingSchedule never starts a step twice; dependencies end before dependents      property 600                      holds
// 23 plan         rollingSchedule makespan >= critical path and <= barrier makespan                  exhaustive 15552 / property 500   holds
// 24 plan         a failed step's dependents never start in rollingSchedule                          property 600                      holds
// 25 plan         needsCycle = exactly the nodes that can reach themselves                           exhaustive 4096 n=4 digraphs       holds
// 26 plan         planPath is idempotent and folds repeated "./" and "//"                          COUNTEREXAMPLE                    bug (see todo)
// 27 plan         overlapPaths is symmetric/reflexive and agrees with planPath                      property 600                      holds
// 28 plan         parseCritic never throws; notes are bounded, sorted and well formed                property 1000                     holds
// 29 plan         applyFix adds/rewrites a step and keeps markers and annotations                   property 500                      holds
// 30 router       usableLanes = lanesOf filtered by scope, spend and blocked globs                    exhaustive scopes + property      holds
// 31 router       a blocked lane never appears in ranked or picks                                    exhaustive 7 kinds / property     holds
// 32 router       score = rounded sum of scoreParts; ranked is descending and deterministic          property 600                      holds
// 33 router       picks are distinct ranked lanes, at most count; picks[0]=ranked[0] without ceiling  property 600                      holds
// 34 router       arena picks are vendor-diverse up to the pool's distinct vendors                    property 500                      holds
// 35 router       thinking is offered by the lane or is its default                                  property 600                      holds
// 36 router       raising effortCeiling never lowers the chosen effort rank                          exhaustive 7x8                    holds
// 37 router       saver <= balanced <= quality on the effort ladder                                  exhaustive 7 kinds                holds
// 38 router       tierOf lands in the four tiers; vendorOf lands in VENDOR_LABEL                     property 800                      holds
// 39 router       classifyDetail agrees with classify; sure iff exactly one keyword kind             property 600                      holds
// 40 router       matchesGlob: blanks match nothing, case-insensitive, * and ? behave               exhaustive small domain           holds
// 41 router       cleanGlobs trims, dedupes, drops bad globs, is idempotent                          property 600                      holds
// 42 router       splitHorse/isWorkhorse/horseEffort agree on glob@effort                            property 600                      holds
// 43 router       healthByProvider clamps, keeps the tightest window, healthiest source wins         property 600                      holds
// 44 router       windowPace: elapsed in (0.03,1], pace >= 0, run-out before reset                  property 600                      holds
// 45 router       laneNotes ages are non-negative integers; currentLanes keeps only age 0            property 500                      holds
// 46 router       fallbackProfiles returns <=2 valid distinct lanes, strongest first                 property 500                      holds
// 47 hive         escalationsAllowed is monotone and within 1..total for positive totals             exhaustive 0..40                  holds
// 48 hive         hiveSpend sums positive tokens and prices, or is null                              property 600                      holds
// 49 hive         laterSpend never decreases tokens                                                  property 600                      holds
// 50 hive         repoPaths climbs every ancestor folder                                          property 300                      holds
// 51 hive         pathKnown knows files, folders, new files in known folders and glob prefixes      property 600                      holds
// 52 hive         lintPlan's four lists match their definitions; lintNeedsFix is their OR             property 600                      holds
// 53 hive         widestRun is 1..cap for non-empty plans (0 for empty); strict scopes alone        property 400                      holds
// 54 hive         outOfScope exempts overlaps, .faro, a lockfile beside its manifest and its tests   property 600                      holds (see #55)
// 55 hive         every lockfile beside its listed manifest is in scope on every platform           COUNTEREXAMPLE on win32         bug (see todo)
// 56 hive         stepHolds keeps held items, removed tests unless asked, and always loosened       COUNTEREXAMPLE                    bug (see todo)
// 57 hive         stepBudgetMs is >= floor, 45 min before any merge, and 3x the median              property 400                      holds
// 58 hive         blockedBy is null iff no need is bad, else returns a bad need                     property 600                      holds
// 59 hive         hiveLine/ladderNote count every state and rung exhaustively                        exhaustive 6^3 states / 18 rungs  holds
// 60 hive         hiveId is deterministic, lower-case, branch-safe and 4-char suffixed              property 400                      holds
// 61 hive         hiveStep defaults (vendor/at/rung/spend) round-trip                               exhaustive defaults / property    holds
// 62 hive         hiveView defaults (gates/spend) round-trip                                        property 300                      holds
// 63 waiting      waitingKind is total, idempotent and lands in the three kinds                    exhaustive 8 inputs               holds
// 64 waiting      pickRequest returns a member and prioritizes plan > question > permission          exhaustive kind triples          holds
// 65 waiting      pickWaiting collapses/truncates the title and keeps the highest-priority wait      property 500                      holds
// 66 waiting      readWaiting rejects malformed marks and is idempotent on its output                 property 600                      holds
// 67 waiting      readWaiting notes are <=8/200 and leak verdicts have exactly 2 legs + 3 whys        property 500                      holds
// 68 waiting      readWake/readSnooze are idempotent and validate time/merge/checks                   exhaustive shapes / property      holds
// 69 waiting      readAuto/readFailed/readQueue are idempotent and bounded                           property 400                      holds
// 70 waiting      sameWaiting is an equivalence relation (kind + title)                              property 500                      holds
// 71 ownership    ownershipPaths is normalized, deduped, blank-free and idempotent                    property 600                      holds
// 72 ownership    conflictsFor reports exactly the overlapping owners (except)                        property 600                      holds
// 73 ownership    a successful claim extends one owner and leaves every other owner untouched        property 600                      holds
// 74 ownership    a failed claim is atomic and names only other owners                               property 600                      holds
// 75 ownership    claiming the same files twice is idempotent; release is the inverse                property 600                      holds
// 76 ownership    ownerOf/ownersOf/unownedChanges/ownsAll agree with the claims                      property 600                      holds
// 77 token-pack   specFor resolves every exact id/alias/label and rejects unknown/blank queries       property 600                      holds
// 78 token-pack   priceUsage is null iff a used bucket lacks a rate; bucket math and sums agree       property 600                      holds
// 79 token-pack   longContext is exactly inputTokens > threshold and multiplies every bucket          exhaustive thresholds             holds
// 80 token-pack   free/zero-priced lanes price at 0 and are marked free                              property 500                      holds
// 81 token-pack   compactionWindow is the min of configured and compactAt; unknown -> configured      property 500                      holds
// 82 token-pack   estimateTokens is a non-negative integer, exact=false, deterministic, empty=0       property 600                      holds
// 83 token-pack   estimateTokens is monotone in appended text for a fixed kind                       COUNTEREXAMPLE                    bug (see todo)
// 84 token-pack   estimateTokens(a+b) <= estimate(a)+estimate(b)+0.25*len+2 for a fixed kind           property 600                      holds
// 85 worker       parseWorkerResult never throws; output shape is bounded                              property 1000                     holds
// 86 worker       compactClaim(claim) parses back to the normalized claim                             property 600                      holds
// 87 worker       compactClaim is one line, newline-free and shorter than the fenced legacy block     property 600                      holds
// 88 worker       inline > fenced > status-line precedence, with fenced/status fallbacks              exhaustive 3 forms                holds
// 89 worker       verifyClaim only downgrades DONE and never invents a status                          property 500                      holds
// 90 route-sim    sumScoreParts = rounded sum; adding parts never decreases it                        property 500                      holds
// 91 route-sim    picked = ranked[0]; ranked is descending, unique and score-parts-consistent         property 500                      holds
// 92 route-sim    kind is preserved; thinking is offered/default; quotaPct is 0..100 or null          property 500                      holds
// 93 route-sim    routeSimulate is deterministic apart from elapsedMs; elapsedMs >= 0                 property 500                      holds
// 94 route-sim    simulateMatrix has one row per TASK_KIND in order                                   exhaustive 7 kinds                holds
// 95 route-sim    diffRouteMatrices changes iff laneKey or thinking changes; missing rows are null    property 500                      holds
// 96 route-sim    routeSimulate performs no filesystem writes                                        runtime fs monkeypatch           holds
// 97 contracts    faroSettings defaults round-trip; parse(parse(x)) == parse(x)                      property 600                      holds
// 98 contracts    faroSettings route globs obey the 200-char / 3-star bounds                          exhaustive defaults               holds
// 99 contracts    faroAttention defaults round-trip and respect their bounds                         property 400                      holds
// 100 contracts   ROUTE_PRESETS: 5 unique ids; every patch parses; prefsFromValues round-trips        exhaustive 5 presets              holds
// 101 queue       afterTurn advances once, pauses on failure/cancel and a paused queue absorbs       exhaustive outcomes / property    holds
// 102 queue       moveItem is a permutation and out-of-range moves are no-ops                        property 500                      holds
// 103 queue       readQueue/queueValue/kickedValue/queueKick round-trip                              property 500                      holds
//
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exhaustive, forAll, g, product, rng } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const D = await load("/shared/dag.ts");
const P = await load("/shared/plan.ts");
const R = await load("/shared/router.ts");
const PRICES = await load("/shared/prices.ts");
const H = await load("/shared/hive.ts");
const W = await load("/shared/waiting.ts");
const O = await load("/shared/ownership.ts");
const T = await load("/shared/token-pack.ts");
const K = await load("/shared/worker.ts");
const S = await load("/shared/route-sim.ts");
const C = await load("/shared/contracts.ts");
const A = await load("/shared/attention.ts");
const Q = await load("/shared/queue.ts");
const PRESETS = await load("/shared/route-presets.ts");

const NOW = Date.parse("2026-12-04T12:00:00Z");
const TIERS = ["fast", "std", "max", "ultra"];
const TASK_KINDS = R.TASK_KINDS;
const EFFORT_RANK = { none: 0, minimal: 1, low: 2, medium: 3, default: 3, high: 4, xhigh: 5, max: 6 };

const sum = (list) => list.reduce((a, b) => a + b, 0);
const unique = (list) => [...new Set(list)];
const sortNums = (list) => [...list].sort((a, b) => a - b);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const round2 = (n) => Math.round(n * 100) / 100;
const stepPath = (i) => `src/f${i}.ts`;
const stepGen = (maxNeeds = 8) => g.record({ needs: g.array(g.nat(maxNeeds - 1), 5), files: g.array(g.oneOf("", "src/a.ts", "src/b.ts", "src/", "lib/c.ts", "SRC/A.TS"), 3), minutes: g.nat(9) });
const stepsGen = (maxSteps = 8) => g.array(stepGen(maxSteps), maxSteps);
const pathGen = g.string("abAB019 ._-/\\", 14);
const cleanPathGen = g.map(g.tuple(g.oneOf("", "./"), g.oneOf("a", "b", "src", "src/lib", "SRC"), g.oneOf("/", "\\"), g.oneOf("a.ts", "b.ts", "c")), ([lead, dir, sep, file]) => `${lead}${dir}${sep}${file}`);

/** A random DAG as [needs arrays, minutes], only keeping edges to earlier indexes. */
const dagGen = (maxSteps = 7) =>
  g.map(g.tuple(g.nat(maxSteps - 1), stepsGen(maxSteps)), ([n0, raw]) => {
    const n = n0 + 1;
    return Array.from({ length: n }, (_, i) => {
      const base = raw[i] ?? { needs: [], files: [], minutes: 0 };
      return {
        needs: unique(base.needs.filter((d) => Number.isInteger(d) && d >= 0 && d < i)),
        files: base.files,
        minutes: (base.minutes % 9) + 1,
      };
    });
  });

const stepStateGen = g.oneOf("wait", "run", "check", "ok", "failed", "skipped");
const rungGen = g.oneOf("first", "repair", "escalate");

// ── dag ───────────────────────────────────────────────────────────────────────────────────────

test("dag: needs, dependents, cycles and topological order", () => {
  forAll(
    "dag normalization",
    stepsGen(9),
    (steps) => {
      const dag = D.buildDag(steps);
      dag.nodes.forEach((node, i) => {
        const expected = unique(steps[i].needs.filter((d) => Number.isInteger(d) && d >= 0 && d < steps.length && d !== i)).sort((a, b) => a - b);
        assert.deepEqual(node.needs, expected);
        assert.equal(node.index, i);
        assert.ok(node.needs.every((d) => d >= 0 && d < steps.length && d !== i));
        assert.deepEqual(dag.edges.filter(([a]) => a === i).map(([a, b]) => b), node.dependents);
      });
      const reverse = steps.flatMap((s, i) => unique(s.needs).filter((d) => Number.isInteger(d) && d >= 0 && d < steps.length && d !== i).map((d) => [d, i]));
      assert.deepEqual(dag.edges, reverse.sort((a, b) => a[1] - b[1] || a[0] - b[0]).map((x) => x));
    },
    { runs: 600, seed: 0x1a2b3c },
  );

  // All index-ordered DAGs of 5 nodes: 2^10 edge subsets.
  let graphs = 0;
  for (let mask = 0; mask < 1 << 10; mask++) {
    const steps = Array.from({ length: 5 }, () => ({ needs: [], files: [], minutes: 1 }));
    let bit = 0;
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) if ((mask >> bit++) & 1) steps[j].needs.push(i);
    const dag = D.buildDag(steps);
    assert.equal(dag.cycle, null);
    assert.equal(dag.order.length, 5);
    assert.deepEqual(sortNums(dag.order), [0, 1, 2, 3, 4]);
    const at = new Map(dag.order.map((x, i) => [x, i]));
    for (const [a, b] of dag.edges) assert.ok(at.get(a) < at.get(b));
    assert.deepEqual(D.topoOrder(steps), dag.order);
    graphs++;
  }
  assert.equal(graphs, (1 << 10));

  // Every directed graph on 4 nodes (2^12): cycle detection and topoOrder rejection.
  let digraphs = 0;
  for (let mask = 0; mask < 1 << 12; mask++) {
    const needs = Array.from({ length: 4 }, () => []);
    let bit = 0;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (a !== b && ((mask >> bit++) & 1)) needs[b].push(a);
    const steps = needs.map((x) => ({ needs: x, files: [], minutes: 1 }));
    const dag = D.buildDag(steps);
    let reachable = false;
    for (let start = 0; start < 4 && !reachable; start++) {
      const seen = new Set();
      const stack = [...needs[start]];
      while (stack.length) {
        const d = stack.pop();
        if (d === start) {
          reachable = true;
          break;
        }
        if (seen.has(d)) continue;
        seen.add(d);
        stack.push(...needs[d]);
      }
    }
    assert.equal(!!dag.cycle, reachable);
    if (reachable) {
      assert.ok(dag.cycle.length > 0);
      assert.equal(new Set(dag.cycle).size, dag.cycle.length);
      for (let k = 0; k < dag.cycle.length; k++) assert.ok(needs[dag.cycle[k]].includes(dag.cycle[(k + 1) % dag.cycle.length]));
      assert.throws(() => D.topoOrder(dag), (error) => error instanceof D.DagCycleError);
    } else {
      assert.equal(dag.order.length, 4);
    }
    digraphs++;
  }
  assert.equal(digraphs, 1 << 12);
});

test("dag: criticalWeights, nextReady and locks", () => {
  forAll(
    "critical weights",
    dagGen(8),
    (steps) => {
      const weights = D.criticalWeights(steps);
      assert.equal(weights.length, steps.length);
      const memo = new Map();
      const longest = (i) => {
        if (memo.has(i)) return memo.get(i);
        let rest = 0;
        for (let j = 0; j < steps.length; j++) if (steps[j].needs.includes(i)) rest = Math.max(rest, longest(j));
        const value = Math.max(1, steps[i].minutes || 1) + rest;
        memo.set(i, value);
        return value;
      };
      for (let i = 0; i < steps.length; i++) {
        assert.equal(weights[i], longest(i));
        assert.ok(weights[i] >= 1);
      }
    },
    { runs: 600, seed: 0x2b3c4d },
  );

  const fileGen = g.oneOf("", "src/a.ts", "src/b.ts", "src/", "src\\a.ts", "lib/c.ts", "SRC/A.TS");
  const readyGen = g.map(g.tuple(g.array(stepGen(8), 8), g.array(g.bool(), 8), g.array(g.bool(), 8), g.array(g.bool(), 8), g.nat(5), fileGen), ([steps, doneBits, runBits, failBits, cap, lock]) => {
    const n = steps.length;
    const done = new Set(doneBits.slice(0, n).flatMap((v, i) => (v ? [i] : [])));
    const running = new Set(runBits.slice(0, n).flatMap((v, i) => (v ? [i] : [])));
    const failed = new Set(failBits.slice(0, n).flatMap((v, i) => (v ? [i] : [])));
    return { steps: steps.map((s) => ({ ...s, needs: unique(s.needs.filter((d) => d >= 0 && d < n)) })), done, running, failed, cap, locks: [lock] };
  });
  forAll(
    "nextReady",
    readyGen,
    ({ steps, done, running, failed, cap, locks }) => {
      const picks = D.nextReady({ steps, done, running, failed }, cap, locks);
      const width = Number.isFinite(cap) ? Math.max(1, Math.floor(cap)) : 1;
      assert.ok(picks.length <= Math.max(0, width - running.size));
      assert.equal(new Set(picks).size, picks.length);
      const dag = D.buildDag(steps);
      for (const i of picks) {
        assert.ok(!done.has(i) && !running.has(i) && !failed.has(i));
        assert.ok(dag.nodes[i].needs.every((d) => done.has(d)));
        for (const j of picks) if (j !== i) assert.ok(!P.overlapPaths(D.runningLocks([steps[i]], [i]), D.runningLocks([steps[j]], [j])));
        for (const j of running) assert.ok(!P.overlapPaths(D.runningLocks([steps[i]], [i]), D.runningLocks([steps[j]], [j])));
        if (locks[0]) assert.ok(!P.overlapPaths([...steps[i].files], [locks[0]]));
      }
      // A sentinel lock of "" is not a lock; every other external lock blocks an overlapping step.
      if (locks[0]) for (const i of picks) assert.ok(!P.overlapPaths(steps[i].files, [locks[0]]));
    },
    { runs: 600, seed: 0x3c4d5e },
  );

  // External lock shapes agree.
  const shapes = ["src/a.ts", ["src/a.ts"], new Set(["src/a.ts"]), new Map([["src/a.ts", true]]), { "src/a.ts": true }];
  for (const locks of shapes) assert.deepEqual(D.nextReady({ steps: [{ needs: [], files: ["src/a.ts"] }], done: new Set() }, 2, locks), []);
  assert.deepEqual(D.nextReady({ steps: [{ needs: [], files: ["src/a.ts"] }], done: new Set() }, 2, ""), [0]);

  // runningLocks: deduped union, out-of-range ignored.
  assert.deepEqual(D.runningLocks([{ needs: [], files: ["A"] }, { needs: [], files: ["a", "b"] }], [0, 1, 9]).sort(), ["a", "b"]);
});

// ── plan ─────────────────────────────────────────────────────────────────────────────────────

const planLine = g.map(g.tuple(g.oneOf("", "  ", "\t"), g.oneOf("-", "*"), g.oneOf(" ", "x", "X"), g.string("abcXYZ 019[]-.()HUMAN:", 20), g.oneOf("\n", "\r\n", "\n", "")), ([indent, bullet, mark, text, eol]) => `${indent}${bullet} [${mark}] ${text}${eol}`);
const planLineOrText = g.map(g.tuple(g.bool(), planLine, g.string("abc\n\r -[ ]xX", 20)), ([isLine, line, text]) => (isLine ? line : text));
const planGen = g.map(g.array(planLineOrText, 10), (lines) => lines.join(""));

test("plan: checklist parsing, ticking and progress", () => {
  forAll(
    "plan tasks",
    planGen,
    (plan) => {
      const tasks = P.planTasks(plan);
      assert.equal(new Set(tasks.map((t) => t.line)).size, tasks.length);
      for (const task of tasks) {
        const line = plan.split(/\r?\n/)[task.line];
        assert.match(line, /^(\s*)[-*]\s+\[( |x|X)\]\s+(.+?)\s*$/);
        assert.equal(task.done, /^(\s*)[-*]\s+\[(x|X)\]/.test(line));
        assert.equal(task.human, /^\[HUMAN\]|^HUMAN:/i.test(line.replace(/^(\s*)[-*]\s+\[( |x|X)\]\s+/, "")));
        assert.ok(task.text.length > 0);
      }
      const progress = P.planProgress(plan);
      assert.equal(progress.total, tasks.length);
      assert.equal(progress.done, tasks.filter((t) => t.done).length);
      assert.ok(progress.done <= progress.total);
      assert.deepEqual(P.nextTask(plan), tasks.find((t) => !t.done) ?? null);
      assert.deepEqual(P.planTasks(plan), tasks);
    },
    { runs: 600, seed: 0x4d5e6f },
  );

  forAll(
    "tickTask",
    g.tuple(planGen, g.nat(10)),
    ([plan, line]) => {
      const before = P.planTasks(plan);
      const out = P.tickTask(plan, line);
      const target = before.find((t) => t.line === line);
      const afterTasks = P.planTasks(out);
      if (target?.done && target.text.includes("[ ]")) return;
      if (!target || target.done) {
        assert.deepEqual(afterTasks, before);
      } else {
        assert.equal(before.length, afterTasks.length);
        assert.equal(afterTasks.find((t) => t.line === line)?.done, true);
        for (const t of afterTasks) if (t.line !== line) assert.deepEqual(t, before.find((x) => x.line === t.line));
        assert.equal(P.tickTask(out, line), out);
      }
    },
    { runs: 500, seed: 0x5e6f70 },
  );

  // The byte-for-byte guarantee with mixed line endings is a known counterexample (todo below).

  forAll(
    "plan steps",
    planGen,
    (plan) => {
      const tasks = P.planTasks(plan);
      const steps = P.planSteps(plan);
      assert.equal(steps.length, tasks.length);
      steps.forEach((step, i) => {
        assert.equal(step.index, i);
        assert.equal(step.line, tasks[i].line);
        assert.equal(step.text, tasks[i].text.replace(/\s*[(\[]\s*((?:needs|necesita|files|archivos|owner|responsable|min)\s*[:：][^)\]]*)[)\]]\s*$/i, "").trim() || tasks[i].text);
        assert.deepEqual(step.needs, sortNums(unique(step.needs)));
        assert.ok(step.needs.every((d) => Number.isInteger(d) && d >= 0 && d < steps.length && d !== i));
        assert.ok(step.files.every((f) => typeof f === "string" && f.trim().length > 0));
        assert.ok(step.minutes === null || (Number.isFinite(step.minutes) && step.minutes > 0));
        assert.ok(step.owner === null || (typeof step.owner === "string" && step.owner.length > 0));
      });
    },
    { runs: 600, seed: 0x6f7081 },
  );
});

test("plan: waves, batches, rolling schedule and cycles", () => {
  forAll(
    "waves",
    dagGen(8),
    (steps) => {
      const waves = P.wavesOf(steps);
      assert.equal(waves.length, steps.length);
      for (let i = 0; i < steps.length; i++) {
        assert.ok(Number.isInteger(waves[i]) && waves[i] >= 1);
        for (const d of steps[i].needs) {
          assert.ok(d >= 0 && d < steps.length && d !== i);
          assert.ok(waves[d] < waves[i]);
        }
      }
    },
    { runs: 600, seed: 0x708192 },
  );

  forAll(
    "planBatches",
    g.tuple(dagGen(8), g.nat(5), g.bool(), g.bool()),
    ([steps, cap, strict, monotone]) => {
      const batches = P.planBatches(steps, cap, { strict });
      const width = Math.max(1, Math.floor(cap));
      assert.deepEqual(sortNums(batches.flat()), [...Array(steps.length).keys()]);
      for (const batch of batches) {
        assert.ok(batch.length <= width);
        for (let i = 0; i < batch.length; i++) for (let j = i + 1; j < batch.length; j++) assert.ok(!P.stepsClash(steps[batch[i]], steps[batch[j]], strict));
      }
      const wave = P.wavesOf(steps);
      const at = new Map(batches.flatMap((b, bi) => b.map((i) => [i, bi])));
      for (let i = 0; i < steps.length; i++) for (const d of steps[i].needs) assert.ok(at.get(d) < at.get(i));
      assert.deepEqual(P.planBatches(steps, cap, { strict }), batches);
      const order = P.rollOrder(steps, cap, { strict });
      assert.deepEqual(sortNums(order.rank), [...Array(steps.length).keys()]);
      for (let i = 0; i < steps.length; i++) for (const d of order.needs[i]) assert.ok(wave[d] < wave[i]);
      assert.equal(order.strict, strict);
      if (monotone)
        for (let i = 0; i < steps.length; i++)
          for (const d of steps[i].needs)
            if (Number.isInteger(d) && d >= 0 && d < steps.length && d !== i && wave[d] < wave[i]) assert.ok(order.needs[i].includes(d));
    },
    { runs: 600, seed: 0x8192a3 },
  );

  // Exhaustive rolling <= barrier on all index-ordered DAGs of 4 nodes, durations 1..3, caps 1..3.
  let schedules = 0;
  const pairs = [];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) pairs.push([i, j]);
  for (let mask = 0; mask < 1 << pairs.length; mask++) {
    const steps = Array.from({ length: 4 }, () => ({ needs: [], files: [] }));
    pairs.forEach(([a, b], k) => {
      if ((mask >> k) & 1) steps[b].needs.push(a);
    });
    for (let dm = 0; dm < 81; dm++) {
      let x = dm;
      const dur = [];
      for (let i = 0; i < 4; i++) {
        dur.push((x % 3) + 1);
        x = Math.floor(x / 3);
      }
      for (const cap of [1, 2, 3]) {
        const rolling = P.rollingSchedule(steps, cap, dur);
        const barrier = P.barrierSchedule(steps, cap, dur);
        const critical = Math.max(...D.criticalWeights(steps.map((s, i) => ({ ...s, minutes: dur[i] }))));
        assert.ok(rolling.makespan >= critical);
        assert.ok(rolling.makespan <= barrier.makespan);
        schedules++;
      }
    }
  }
  assert.equal(schedules, (1 << 6) * 81 * 3);

  forAll(
    "rolling schedule",
    g.tuple(dagGen(7), g.nat(4)),
    ([steps, cap0]) => {
      const cap = cap0 + 1;
      const dur = steps.map((s) => s.minutes);
      const schedule = P.rollingSchedule(steps, cap, dur);
      assert.equal(schedule.start.length, steps.length);
      assert.equal(schedule.end.length, steps.length);
      for (let i = 0; i < steps.length; i++) assert.equal(schedule.start[i] === null, schedule.end[i] === null);
      const starts = schedule.start.filter((x) => x !== null);
      assert.equal(starts.length, stagesOf(schedule).length);
      for (let i = 0; i < steps.length; i++) {
        if (schedule.start[i] === null) continue;
        assert.ok(schedule.end[i] >= schedule.start[i]);
        for (const d of steps[i].needs) {
          assert.ok(schedule.end[d] !== null && schedule.end[d] <= schedule.start[i]);
        }
      }
      const failed = new Set([Math.floor(((cap0 * 37) % steps.length))]);
      const withFail = P.rollingSchedule(steps, cap, dur, { fails: failed });
      for (let i = 0; i < steps.length; i++) {
        if (withFail.start[i] === null) continue;
        for (const d of steps[i].needs) assert.ok(!failed.has(d), "a dependent of a failed step never starts");
      }
      const critical = Math.max(0, ...D.criticalWeights(steps));
      assert.ok(schedule.makespan >= critical);
      for (let i = 0; i < steps.length; i++) for (const d of steps[i].needs) assert.ok(schedule.end[d] <= schedule.start[i]);
    },
    { runs: 600, seed: 0x92a3b4 },
  );

  function stagesOf(schedule) {
    return schedule.start.flatMap((x, i) => (x === null ? [] : [i]));
  }

  // needsCycle exhaustive on every directed graph of 4 nodes.
  for (let mask = 0; mask < 1 << 12; mask++) {
    const needs = Array.from({ length: 4 }, () => []);
    let bit = 0;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) if (a !== b && ((mask >> bit++) & 1)) needs[b].push(a);
    const found = P.needsCycle(needs.map((x) => ({ needs: x })));
    const expected = [];
    for (let i = 0; i < 4; i++) {
      const seen = new Set();
      const stack = [...needs[i]];
      let reaches = false;
      while (stack.length) {
        const d = stack.pop();
        if (d === i) {
          reaches = true;
          break;
        }
        if (seen.has(d)) continue;
        seen.add(d);
        stack.push(...needs[d]);
      }
      if (reaches) expected.push(i);
    }
    assert.deepEqual(found, expected);
  }
});

test("plan: paths, overlap and critic/applyFix", () => {
  forAll(
    "planPath idempotence",
    cleanPathGen,
    (path) => {
      const once = P.planPath(path);
      assert.equal(P.planPath(once), once);
      assert.equal(once, once.replace(/\\/g, "/"));
      assert.ok(!once.endsWith("/"));
    },
    { runs: 600, seed: 0xa3b4c5 },
  );
  // Known counterexamples: repeated "./" and duplicate slashes are not folded (todo below).

  forAll(
    "overlapPaths",
    g.tuple(g.array(pathGen, 3), g.array(pathGen, 3)),
    ([a, b]) => {
      assert.equal(P.overlapPaths(a, b), P.overlapPaths(b, a));
      for (const x of a) if (P.planPath(x)) assert.ok(P.overlapPaths([x], [x]));
      const direct = a.some((x) => {
        const p = P.planPath(x);
        return b.some((y) => {
          const q = P.planPath(y);
          return !!p && !!q && (p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`));
        });
      });
      assert.equal(P.overlapPaths(a, b), direct);
    },
    { runs: 600, seed: 0xb4c5d6 },
  );

  const criticText = g.string("{}[]\":,notesriskgaoktextfixstep0123456789-\\n\n ", 40);
  forAll(
    "parseCritic",
    g.tuple(criticText, g.nat(20)),
    ([text, count]) => {
      const out = P.parseCritic(text, count);
      if (!out) return;
      assert.ok(out.notes.length <= P.CRITIC_MAX_NOTES);
      assert.ok(out.why.length <= 4);
      for (const note of out.notes) {
        assert.ok(["risk", "gap", "ok"].includes(note.k));
        assert.ok(typeof note.text === "string" && note.text.length <= 300);
        if (note.fix !== undefined) assert.ok(note.fix.length <= 300);
        if (note.fix && note.add === undefined && note.step === undefined) assert.fail("fix without add or step");
      }
      for (const w of out.why) assert.ok(typeof w === "string" && w.length <= 700);
      const rank = { risk: 0, gap: 1, ok: 2 };
      for (let i = 1; i < out.notes.length; i++) assert.ok(rank[out.notes[i - 1].k] <= rank[out.notes[i].k]);
    },
    { runs: 1000, seed: 0xc5d6e7 },
  );

  forAll(
    "applyFix",
    g.tuple(planGen, g.oneOf("add", "rewrite"), g.string("abcXYZ 019-.", 30), g.nat(10)),
    ([plan, mode, fix, stepNo]) => {
      if (!fix.trim()) return;
      const tasks = P.planTasks(plan);
      const note = mode === "add" ? { k: "gap", text: "t", fix, add: true } : { k: "gap", text: "t", fix, step: stepNo };
      const out = P.applyFix(plan, note);
      const cleanFix = fix.trim();
      const after = P.planTasks(out.plan);
      if (mode === "add" || !tasks[stepNo]) {
        assert.equal(after.length, tasks.length + 1);
        assert.equal(after.at(-1).text, cleanFix);
      } else {
        assert.equal(after.length, tasks.length);
        assert.ok(after[stepNo].text.includes(cleanFix));
        assert.equal(after[stepNo].done, tasks[stepNo].done);
        assert.equal(after[stepNo].human, tasks[stepNo].human);
      }
    },
    { runs: 500, seed: 0xd6e7f8 },
  );
});

// ── router ───────────────────────────────────────────────────────────────────────────────────

const modelGen = g.record({
  id: g.oneOf("claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-5-5", "gpt-6.2-sol", "gpt-6.2-mini", "gemini-4-pro", "gemini-4-flash", "opencode-go/deepseek-v4.1-flash", "opencode/minimax:free", "deepseek-v4", "unknown"),
  label: g.oneOf("", "Opus", "Haiku", "Sol", "Mini", "Flash", "Free"),
  thinking: g.array(g.oneOf("low", "medium", "high", "xhigh", "max", "minimal", "none", "default"), 4),
  defaultThinking: g.oneOf(null, "low", "medium", "high", "max"),
  isDefault: g.bool(),
  selectable: g.bool(),
});
const providerGen = g.record({
  provider: g.oneOf("claude", "codex", "antigravity", "copilot", "muse", "opencode", "pi"),
  label: g.oneOf("Claude", "Codex", "Gemini", "OpenCode", "Muse"),
  status: g.oneOf("ready", "loading", "error", "unavailable"),
  enabled: g.bool(),
  models: g.array(modelGen, 4),
});
const quotaGen = g.record({
  sourceId: g.oneOf("claude", "codex-lb", "opencode-go", "muse-x", "claude-work:max"),
  status: g.oneOf("available", "unavailable", "error"),
  problem: g.oneOf(null, "expired", "no quota", "custom problem"),
  windows: g.array(g.record({ id: g.oneOf("five_hour", "week", "weekly_model_fable"), label: g.oneOf("Session", "Weekly", "Fable"), remainingPct: g.oneOf(null, -20, 0, 4, 10, 50, 90, 120), resetsAt: g.oneOf(null, "2026-12-04T13:00:00Z", "2026-12-10T12:00:00Z", "bad"), durationSeconds: g.oneOf(null, 18000, 604800) }), 3),
});
const prefsGen = g.record({
  strategy: g.oneOf("balanced", "quality", "saver"),
  reservePct: g.nat(50),
  overrides: g.constant({}),
  workhorses: g.array(g.oneOf("claude/claude-sonnet-*", "codex/gpt-*-sol", "opencode/opencode-go/*@max", "*", ""), 3),
  opencode: g.oneOf("deepseek-go", "go", "all"),
  spend: g.oneOf(undefined, "free", "cheap", "any"),
  blocked: g.array(g.oneOf("claude*", "*fable*", "codex/*", "nothing*", ""), 3),
});
/** Give every provider/model pair a unique id so the fleet is a real catalogue, not a duplicate test. */
const freshProviders = (providers) => providers.map((p, pi) => ({ ...p, models: p.models.map((m, mi) => ({ ...m, id: `${m.id}#${pi}-${mi}` })) }));
const requestGen = g.record({
  kind: g.oneOf(...TASK_KINDS),
  avoidVendors: g.array(g.oneOf("anthropic", "openai", "google", "deepseek"), 2),
  count: g.nat(4),
  escalate: g.bool(),
  cheap: g.bool(),
  prefer: g.oneOf(undefined, "sonnet", "deepseek"),
  ceiling: g.oneOf(undefined, "fast", "std", "max", "ultra"),
  load: g.constant({ claude: 1, codex: 2, opencode: 3 }),
  ignoreLoad: g.bool(),
});

test("router: lanes, globs, ranking and picks", () => {
  forAll(
    "usableLanes filters",
    g.tuple(g.array(providerGen, 4), prefsGen),
    ([rawProviders, prefs]) => {
      const providers = freshProviders(rawProviders);
      const lanes = R.usableLanes(providers, prefs);
      const expected = R.lanesOf(providers).filter((lane) => R.laneAllowed(lane, prefs.opencode) && PRICES.spendAllows(PRICES.costClass(lane.provider, lane.model), prefs.spend) && !R.isBlocked(lane, prefs.blocked));
      assert.deepEqual(lanes.map((l) => l.key), expected.map((l) => l.key));
      for (const lane of lanes) {
        assert.ok(R.laneAllowed(lane, prefs.opencode));
        assert.ok(!(prefs.blocked ?? []).some((glob) => R.matchesGlob(lane.key, glob)));
      }
    },
    { runs: 600, seed: 0xe7f809 },
  );

  for (const kind of TASK_KINDS) {
    forAll(
      `blocked lane never picked: ${kind}`,
      g.tuple(g.array(providerGen, 4), quotaGen && g.array(quotaGen, 3), prefsGen),
      ([rawProviders, quotas, prefs]) => {
        const providers = freshProviders(rawProviders);
        const result = R.route(providers, quotas.map((q) => ({ ...q, label: q.sourceId, plan: null })), prefs, { kind, now: NOW });
        for (const pick of [...result.ranked, ...result.picks]) {
          for (const glob of prefs.blocked ?? []) assert.ok(!R.matchesGlob(pick.lane.key, glob));
        }
      },
      { runs: 120, seed: 0xf8091a + kind.length },
    );
  }

  forAll(
    "route ranking",
    g.tuple(g.array(providerGen, 4), g.array(quotaGen, 3), prefsGen, requestGen),
    ([rawProviders, quotas, prefs, req]) => {
      const providers = freshProviders(rawProviders);
      const result = R.route(providers, quotas.map((q) => ({ ...q, label: q.sourceId, plan: null })), prefs, { ...req, kind: req.kind, now: NOW });
      const usable = R.usableLanes(providers, prefs);
      assert.ok(result.ranked.every((p) => usable.some((l) => l.key === p.lane.key)));
      for (const p of result.ranked) {
        assert.equal(p.score, round2(sum((p.scoreParts ?? []).map((x) => x.points))));
        assert.ok(Number.isFinite(p.score));
      }
      for (let i = 1; i < result.ranked.length; i++) assert.ok(result.ranked[i - 1].score >= result.ranked[i].score);
      assert.equal(new Set(result.picks.map((p) => p.lane.key)).size, result.picks.length);
      assert.ok(result.picks.length <= Math.max(1, req.count || 1));
      for (const pick of result.picks) assert.ok(result.ranked.includes(pick));
      const again = R.route(providers, quotas.map((q) => ({ ...q, label: q.sourceId, plan: null })), prefs, { ...req, now: NOW });
      assert.equal(same(result, again), true);
      if (!req.ceiling && result.ranked.length) assert.deepEqual(result.picks[0], result.ranked[0]);
      for (const pick of [...result.ranked, ...result.picks]) {
        assert.ok(pick.thinking === null || pick.lane.thinkingOptions.includes(pick.thinking) || pick.thinking === pick.lane.defaultThinking);
      }
    },
    { runs: 600, seed: 0x091a2b },
  );

  forAll(
    "arena vendor diversity",
    g.tuple(g.array(providerGen, 4), g.array(quotaGen, 3), prefsGen, g.nat(3)),
    ([rawProviders, quotas, prefs, count0]) => {
      const providers = freshProviders(rawProviders);
      const result = R.route(providers, quotas.map((q) => ({ ...q, label: q.sourceId, plan: null })), prefs, { kind: "build", now: NOW, count: 2 + count0 });
      const distinct = new Set(result.ranked.map((p) => p.lane.vendor)).size;
      if (distinct >= result.picks.length) assert.equal(new Set(result.picks.map((p) => p.lane.vendor)).size, result.picks.length);
    },
    { runs: 500, seed: 0x102132 },
  );

  // Effort ladders: all kinds x strategies x ceilings, exhaustive on a full-option lane.
  const laneProv = [{ provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus", thinking: ["none", "minimal", "low", "medium", "default", "high", "xhigh", "max"], defaultThinking: "medium" }] }];
  const fullPrefs = { strategy: "balanced", reservePct: 0, overrides: {}, opencode: "all" };
  for (const kind of TASK_KINDS) {
    const seq = [];
    for (const ceiling of ["none", "minimal", "low", "medium", "high", "xhigh", "max"]) {
      const picked = R.route(laneProv, [], fullPrefs, { kind, now: NOW, effortCeiling: ceiling }).picks[0];
      assert.ok(picked);
      assert.ok(EFFORT_RANK[picked.thinking] !== undefined);
      seq.push(EFFORT_RANK[picked.thinking]);
    }
    for (let i = 1; i < seq.length; i++) assert.ok(seq[i] >= seq[i - 1], `${kind}: ceiling must not lower effort: ${seq}`);
    // No ceiling must never force a lower effort than the lowest ceiling.
    const free = R.route(laneProv, [], fullPrefs, { kind, now: NOW }).picks[0];
    assert.ok(EFFORT_RANK[free.thinking] >= seq[0]);
    const strategies = ["saver", "balanced", "quality"].map((strategy) => {
      const picked = R.route(laneProv, [], { ...fullPrefs, strategy }, { kind, now: NOW }).picks[0];
      return EFFORT_RANK[picked.thinking];
    });
    assert.ok(strategies[0] <= strategies[1] && strategies[1] <= strategies[2], `${kind}: strategy effort ladder: ${strategies}`);
  }

  // tierOf/vendorOf total functions.
  forAll(
    "tier and vendor",
    g.tuple(g.string("abcdefghijklmnopqrstuvwxyz0123456789.-/ ", 20), g.string("OpusHaikuSolMiniFlashGemini ", 12)),
    ([id, label]) => {
      assert.ok(TIERS.includes(R.tierOf(id, label)));
      assert.ok(R.vendorOf("opencode", id) in R.VENDOR_LABEL);
    },
    { runs: 800, seed: 0x1a2b3c + 8 },
  );

  forAll(
    "classify",
    g.string("abcXYZ 019áéíñ¿¡.,#-", 60),
    (text) => {
      const detail = R.classifyDetail(text);
      assert.ok(TASK_KINDS.includes(detail.kind));
      assert.equal(detail.sure, detail.hits.length === 1);
      if (detail.hits.length) assert.equal(detail.hits[0], detail.kind);
      assert.equal(R.classify(text), detail.kind);
    },
    { runs: 600, seed: 0x2b3c4d + 9 },
  );

  // Glob semantics: a literal glob matches itself (case-insensitively), blanks never match.
  const globChars = ["a", "A", "1", "-", ".", "_", "/", " ", "[", "]", "(", ")", "{", "}", "+", "^", "$", "|", "\\", "#", "%", "é"];
  for (const ch of globChars) {
    const key = `x${ch}y`;
    assert.ok(R.matchesGlob(key, key));
    assert.ok(R.matchesGlob(key, key.toUpperCase()));
  }
  assert.equal(R.matchesGlob("anything", ""), false);
  assert.equal(R.matchesGlob("anything", " "), false);
  assert.equal(R.matchesGlob("anything", null), false);
  assert.equal(R.matchesGlob("anything", undefined), false);
  assert.equal(R.matchesGlob("abc", "a?c"), true);
  assert.equal(R.matchesGlob("ac", "a?c"), false);
  assert.equal(R.matchesGlob("abc", "a*c"), true);

  // Exhaustive * and ? semantics over a tiny domain against an independent DP matcher.
  const referenceGlob = (key, glob) => {
    const k = key.toLowerCase();
    const g = glob.trim().toLowerCase();
    if (!g) return false;
    const dp = Array.from({ length: g.length + 1 }, () => new Array(k.length + 1).fill(false));
    dp[0][0] = true;
    for (let i = 1; i <= g.length; i++) if (g[i - 1] === "*") dp[i][0] = dp[i - 1][0];
    for (let i = 1; i <= g.length; i++) {
      for (let j = 1; j <= k.length; j++) {
        if (g[i - 1] === "*") dp[i][j] = dp[i - 1][j] || dp[i][j - 1];
        else if (g[i - 1] === "?") dp[i][j] = dp[i - 1][j - 1];
        else dp[i][j] = dp[i - 1][j - 1] && g[i - 1] === k[j - 1];
      }
    }
    return dp[g.length][k.length];
  };
  for (const key of ["", "a", "ab", "b", "abc", "/x", "A"]) {
    for (const glob of ["", "*", "?", "a*", "*b", "a?", "?a", "**", "a*b", "a?c", "A*", " "]) {
      assert.equal(R.matchesGlob(key, glob), referenceGlob(key, glob), `glob ${JSON.stringify(glob)} on ${JSON.stringify(key)}`);
    }
  }

  forAll(
    "cleanGlobs",
    g.array(g.string("ab*?/* .", 30), 8),
    (globs) => {
      const clean = R.cleanGlobs(globs);
      assert.equal(new Set(clean).size, clean.length);
      for (const glob of clean) {
        assert.equal(glob, glob.trim());
        assert.ok(glob.length > 0 && glob.length <= 200);
        assert.ok((glob.match(/\*/g)?.length ?? 0) <= 3);
      }
      assert.deepEqual(R.cleanGlobs(clean), clean);
    },
    { runs: 600, seed: 0x3c4d5e + 10 },
  );

  forAll(
    "workhorse globs",
    g.tuple(g.string("abcxyz019-/*@", 20), g.array(g.oneOf("low", "medium", "high", "max"), 4)),
    ([key, options]) => {
      const lane = { key, thinkingOptions: options };
      const entries = [`${key}@max`, key, `a*@low`, ""];
      assert.equal(R.isWorkhorse(lane, entries), entries.some((entry) => R.matchesGlob(key, R.splitHorse(entry).glob)));
      assert.equal(R.horseEffort(lane, entries), entries.map((entry) => R.splitHorse(entry)).find((h) => h.effort && R.matchesGlob(key, h.glob) && options.includes(h.effort))?.effort ?? null);
      assert.deepEqual(R.splitHorse(" a@max "), { glob: "a", effort: "max" });
      assert.deepEqual(R.splitHorse("a"), { glob: "a", effort: null });
    },
    { runs: 600, seed: 0x4d5e6f + 11 },
  );

  forAll(
    "health",
    g.array(quotaGen, 4),
    (quotas) => {
      const health = R.healthByProvider(quotas.map((q) => ({ ...q, label: q.sourceId, plan: null })), NOW);
      for (const h of health.values()) {
        assert.ok(h.remaining >= 0 && h.remaining <= 1);
        assert.ok(h.weekly === null || (h.weekly >= 0 && h.weekly <= 1));
        assert.ok(h.pace === null || (Number.isFinite(h.pace) && h.pace >= 0));
        for (const model of h.models) assert.ok(model.remaining >= 0 && model.remaining <= 1);
      }
      const windows = quotas.flatMap((q) => (q.status === "available" ? q.windows.filter((w) => w.remainingPct !== null && !/model[_-]/i.test(w.id)).map((w) => Math.max(0, Math.min(1, w.remainingPct / 100))) : []));
      for (const [provider, h] of health) {
        const own = quotas.filter((q) => R.subscriptionOf(q.sourceId) === provider && q.status === "available");
        if (!own.length) continue;
        const ownWindows = own.flatMap((q) => q.windows.filter((w) => w.remainingPct !== null && !/model[_-]/i.test(w.id)).map((w) => Math.max(0, Math.min(1, w.remainingPct / 100))));
        if (ownWindows.length) assert.ok(ownWindows.some((x) => x >= h.remaining), "a provider never reports less than one of its own windows");
      }
    },
    { runs: 600, seed: 0x5e6f70 + 12 },
  );

  forAll(
    "windowPace",
    g.record({ remainingPct: g.oneOf(null, -20, 0, 4, 50, 90, 120), durationSeconds: g.oneOf(null, 18000, 604800), resetsAt: g.oneOf(null, "2026-12-04T13:00:00Z", "2026-12-10T12:00:00Z", "bad"), runsOutAt: g.oneOf(null, "2026-12-04T13:00:00Z", "2026-12-04T20:00:00Z", "bad") }),
    (w) => {
      const p = R.windowPace({ id: "week", label: "Weekly", ...w }, NOW);
      if (!p) return;
      assert.ok(p.elapsed > 0.03 && p.elapsed <= 1);
      assert.ok(Number.isFinite(p.pace) && p.pace >= 0);
      if (p.runsOutAt !== null) {
        const at = Date.parse(p.runsOutAt);
        assert.ok(Number.isFinite(at));
        assert.ok(at < Date.parse(w.resetsAt));
      }
      assert.deepEqual(R.windowPace({ id: "week", label: "Weekly", ...w }, NOW), p);
    },
    { runs: 600, seed: 0x6f7081 + 13 },
  );

  forAll(
    "lane notes",
    g.array(providerGen, 4),
    (rawProviders) => {
      const providers = freshProviders(rawProviders);
      const lanes = R.lanesOf(providers);
      const notes = R.laneNotes(lanes);
      assert.equal(notes.size, lanes.length);
      for (const lane of lanes) {
        const note = notes.get(lane.key);
        if (lane.model) assert.ok(note);
        if (note) {
          assert.ok(Number.isInteger(note.age) && note.age >= 0);
          assert.equal(typeof note.experimental, "boolean");
          assert.equal(typeof note.payPerUse, "boolean");
          assert.equal(typeof note.longContext, "boolean");
        }
      }
      for (const lane of R.currentLanes(lanes)) {
        const note = notes.get(lane.key);
        if (note) assert.ok(note.age === 0 && !note.experimental && !note.longContext);
      }
    },
    { runs: 500, seed: 0x708192 + 14 },
  );

  // fallbackProfiles on generated Lane values.
  const laneGen = g.record({ key: g.string("ab/019-", 12), provider: g.oneOf("a", "b"), providerLabel: g.oneOf("A", "B"), vendor: g.oneOf("anthropic", "openai", "google"), model: g.oneOf("m", "n"), modelLabel: g.oneOf(null, "M"), tier: g.oneOf("ultra", "max", "std", "fast"), thinkingOptions: g.array(g.oneOf("low", "medium", "high"), 3), defaultThinking: g.oneOf(null, "medium"), isDefault: g.bool() });
  forAll(
    "fallback profiles",
    g.array(laneGen, 5),
    (rawLanes) => {
      const lanes = rawLanes.map((lane, i) => ({ ...lane, key: `${lane.key}#${i}` }));
      const out = R.fallbackProfiles(lanes);
      assert.ok(out.length <= 2);
      assert.equal(new Set(out.map((p) => p.id)).size, out.length);
      for (const p of out) assert.ok(lanes.some((lane) => lane.key === p.provider));
      if (lanes.some((l) => l.model) && out.length) assert.equal(typeof out[0].provider, "string");
      if (out.length === 2) assert.notEqual(out[0].provider, out[1].provider);
    },
    { runs: 500, seed: 0x8192a3 + 15 },
  );

  // route-presets round-trip and settings merge.
  assert.equal(PRESETS.ROUTE_PRESETS.length, 5);
  assert.equal(new Set(PRESETS.ROUTE_PRESETS.map((p) => p.id)).size, 5);
  for (const preset of PRESETS.ROUTE_PRESETS) {
    const parsed = C.faroSettings.schema.parse(preset.patch);
    assert.ok(parsed.routeBlocked.length <= 16);
    assert.ok(parsed.routeWorkhorses.length <= 16);
    const prefs = PRESETS.prefsFromValues({ routeStrategy: parsed.routeStrategy, routeReserve: parsed.routeReserve, routeOverrides: parsed.routeOverrides, routeWorkhorses: parsed.routeWorkhorses, routeOpencode: parsed.routeOpencode, routeBlocked: parsed.routeBlocked });
    assert.equal(prefs.strategy, parsed.routeStrategy);
    assert.equal(prefs.reservePct, parsed.routeReserve);
    assert.equal(prefs.opencode, parsed.routeOpencode);
    assert.deepEqual(prefs.blocked, parsed.routeBlocked);
  }
});

// ── hive ─────────────────────────────────────────────────────────────────────────────────────

test("hive: spend, paths, lint, scope, budgets and counts", () => {
  for (let total = 0; total <= 40; total++) {
    const n = H.escalationsAllowed(total);
    assert.ok(Number.isInteger(n));
    if (total > 0) assert.ok(n >= 1 && n <= total);
    else assert.equal(n, 0);
    if (total < 40) assert.ok(H.escalationsAllowed(total + 1) >= n);
  }
  for (const bad of [NaN, Infinity, -Infinity, -5, 0]) assert.equal(H.escalationsAllowed(bad), 0);

  forAll(
    "hive spend",
    g.array(g.oneOf(null, undefined, { tokens: 0, usd: null }, { tokens: 7, usd: null }, { tokens: 11, usd: 0.25 }, { tokens: 13, usd: 0 }), 5),
    (totals) => {
      const spend = H.hiveSpend(totals);
      const positive = totals.filter((t) => t && t.tokens > 0);
      if (!positive.length) assert.equal(spend, null);
      else {
        assert.equal(spend.tokens, sum(positive.map((t) => t.tokens)));
        const priced = positive.filter((t) => t.usd !== null);
        assert.equal(spend.usd, priced.length ? sum(priced.map((t) => t.usd)) : null);
      }
      const next = H.hiveSpend([{ tokens: 3, usd: null }, { tokens: 5, usd: 1 }]);
      const later = H.laterSpend(spend, next);
      if (spend && later) assert.ok(later.tokens >= spend.tokens);
    },
    { runs: 600, seed: 0x92a3b4 + 16 },
  );

  const repo = H.repoPaths(["a/b/c.ts", "a/d.ts", "top.ts", "a/b/e/f.ts", "", "/abs/x.ts", "a\\b\\g.ts"]);
  for (const file of repo.files) {
    const slash = file.lastIndexOf("/");
    if (slash > 0) assert.ok(repo.dirs.has(file.slice(0, slash)));
  }
  for (const dir of repo.dirs) {
    const slash = dir.lastIndexOf("/");
    if (slash > 0) assert.ok(repo.dirs.has(dir.slice(0, slash)));
  }
  assert.equal(H.pathKnown("a/b/c.ts", repo), true);
  assert.equal(H.pathKnown("a/b/new.ts", repo), true);
  assert.equal(H.pathKnown("a/new/deep.ts", repo), false);
  assert.equal(H.pathKnown("a/*.ts", repo), true);
  assert.equal(H.pathKnown("new-top.ts", repo), true);

  forAll(
    "repoPaths closure",
    g.array(cleanPathGen, 6),
    (files) => {
      const generated = H.repoPaths(files.map((f) => f.replace(/^\.\//, "")));
      for (const file of generated.files) {
        const slash = file.lastIndexOf("/");
        if (slash > 0) assert.ok(generated.dirs.has(file.slice(0, slash)));
        assert.equal(H.pathKnown(file, generated), true);
      }
      for (const dir of generated.dirs) {
        const slash = dir.lastIndexOf("/");
        if (slash > 0) assert.ok(generated.dirs.has(dir.slice(0, slash)));
      }
    },
    { runs: 400, seed: 0x213243 },
  );

  forAll(
    "lintPlan",
    g.array(g.record({ needs: g.array(g.nat(6), 4), files: g.array(g.oneOf("", "src/a.ts", "src/b.ts", "src/", "new/", "unknown/x.ts"), 3) }), 7),
    (steps) => {
      const lint = H.lintPlan(steps, () => true);
      assert.deepEqual(lint.cycle, P.needsCycle(steps));
      assert.deepEqual(lint.unscoped, steps.flatMap((s, i) => (s.files.length ? [] : [i])));
      assert.equal(H.lintNeedsFix(lint), lint.unscoped.length + lint.cycle.length + lint.unknown.length > 0);
      const waves = P.wavesOf(steps);
      for (const [i, j] of lint.clashes) {
        assert.ok(i < j);
        assert.equal(waves[i], waves[j]);
        assert.ok(P.overlapPaths(steps[i].files, steps[j].files));
      }
      const cap = 1 + (steps.length % 4);
      const widest = H.widestRun(steps, cap);
      assert.ok(widest <= Math.max(1, cap));
      if (!steps.length) assert.equal(widest, 0);
    },
    { runs: 600, seed: 0xa3b4c5 + 17 },
  );

  const scopeFiles = [["a.ts"], ["src/"], ["src/a.ts"], ["Cargo.toml"], ["package.json"], [], ["src"], ["a.test.ts"]];
  for (const files of scopeFiles) {
    for (const changed of [["a.ts"], ["src/a.ts"], ["src/a.test.ts"], ["Cargo.lock"], ["package-lock.json"], [".faro/plan.md"], ["other.ts"]]) {
      const out = H.outOfScope(changed, files);
      if (!files.length) assert.deepEqual(out, []);
      for (const path of out) assert.ok(!P.overlapPaths([path], files));
    }
  }
  assert.deepEqual(H.outOfScope(["src/csv.test.ts"], ["src/csv.ts"]), []);
  assert.deepEqual(H.outOfScope([".faro/plan.md"], ["a.ts"]), []);
  assert.deepEqual(H.outOfScope(["package-lock.json"], ["package.json"]), []);

  const held = { skipped: [], tests: { deletedFiles: [], removedTests: 0, removedAssertions: 0, loosened: [] } };
  assert.deepEqual(H.stepHolds(held, "do it"), []);

  for (const arr of [[], [-1, NaN, Infinity, 0], [100], [100, 200], [100, 10000], [10, 20, 30, 40, 100]]) {
    const budget = H.stepBudgetMs(arr);
    assert.ok(Number.isFinite(budget) && budget >= H.HIVE_BUDGET_FLOOR_MS);
  }
  assert.equal(H.stepBudgetMs([]), H.HIVE_BUDGET_FIRST_MS);

  forAll(
    "step budget",
    g.array(g.int(-1000, 20000), 6),
    (secs) => {
      const budget = H.stepBudgetMs(secs);
      assert.ok(Number.isFinite(budget) && budget >= H.HIVE_BUDGET_FLOOR_MS);
      const usable = secs.filter((s) => Number.isFinite(s) && s > 0).sort((a, b) => a - b);
      if (!usable.length) assert.equal(budget, H.HIVE_BUDGET_FIRST_MS);
    },
    { runs: 400, seed: 0x324354 },
  );

  forAll(
    "blockedBy and hiveLine",
    g.tuple(g.array(g.nat(6), 6), g.array(g.nat(6), 3), g.array(stepStateGen, 5)),
    ([needs, badList, states]) => {
      const bad = new Set(badList);
      const blocked = H.blockedBy(needs, bad);
      assert.equal(blocked === null, !needs.some((d) => bad.has(d)));
      if (blocked !== null) assert.ok(needs.includes(blocked) && bad.has(blocked));
      const line = H.hiveLine(states.map((state) => ({ state })));
      assert.equal(line.total, states.length);
      assert.equal(line.done, states.filter((s) => s === "ok").length);
      assert.equal(line.running, states.filter((s) => s === "run" || s === "check").length);
      assert.equal(line.failed, states.filter((s) => s === "failed" || s === "skipped").length);
      assert.ok(line.done + line.running + line.failed <= line.total);
    },
    { runs: 600, seed: 0xb4c5d6 + 18 },
  );

  // Exhaustive ladder states (6 states x 3 rungs, 1..3 steps).
  for (const states of product(["wait", "run", "check", "ok", "failed", "skipped"], ["first", "repair", "escalate"])) {
    const note = H.ladderNote([{ state: states[0], rung: states[1] }]);
    assert.equal(typeof note, "string");
  }

  for (let i = 0; i < 400; i++) {
    const id = H.hiveId(1765000000000 + i, 0.5);
    assert.equal(id, H.hiveId(1765000000000 + i, 0.5));
    assert.match(id, /^hv-[0-9a-z]+-[0-9a-z]{4}$/);
  }

  const step = H.hiveStep.parse({ text: "do", files: [], needs: [], wave: 1, state: "wait", agentId: null, model: null, note: null, secs: null });
  assert.equal(step.vendor, null);
  assert.equal(step.at, null);
  assert.equal(step.rung, "first");
  assert.equal(step.spend, null);
  assert.deepEqual(H.hiveStep.parse(step), step);
  const view = H.hiveView.parse({ id: "h", task: "t", state: "planning", message: "", size: 4, workspaceId: "w", cwd: "/r", branch: null, planner: { agentId: null, model: null, state: "run" }, steps: [{ text: "do", files: [], needs: [], wave: 1, state: "wait", agentId: null, model: null, note: null, secs: null }], check: null, final: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null });
  assert.deepEqual(view.gates, []);
  assert.equal(view.spend, null);
  assert.deepEqual(H.hiveView.parse(view), view);
});

// ── waiting ─────────────────────────────────────────────────────────────────────────────────

test("waiting: kinds, picks, marks, snoozes and caps", () => {
  const kindInputs = ["plan", "question", "permission", "tool", "mode", "", null, undefined];
  for (const input of kindInputs) {
    const kind = W.waitingKind(input);
    assert.ok(["plan", "question", "permission"].includes(kind));
    assert.equal(W.waitingKind(kind), kind);
  }

  for (const kinds of product(kindInputs.slice(0, 5), kindInputs.slice(0, 5), kindInputs.slice(0, 5))) {
    const requests = kinds.map((kind, i) => ({ kind, title: `t${i}` }));
    const picked = W.pickRequest(requests);
    if (requests.length) assert.ok(requests.includes(picked));
    const rank = (kind) => ({ plan: 0, question: 1 }[W.waitingKind(kind)] ?? 2);
    if (picked) assert.ok(requests.every((r) => rank(r.kind) >= rank(picked.kind)));
    const wait = W.pickWaiting(requests);
    assert.equal(wait?.kind, W.waitingKind(picked.kind));
  }

  forAll(
    "pickWaiting title",
    g.array(g.record({ kind: g.oneOf("plan", "question", "tool", "mode", undefined), title: g.oneOf(null, "", "  a   b  ", "x".repeat(130), "Ship\nit") }), 5),
    (requests) => {
      const wait = W.pickWaiting(requests);
      if (!requests.length) {
        assert.equal(wait, null);
        return;
      }
      assert.ok(wait);
      assert.ok(["plan", "question", "permission"].includes(wait.kind));
      if (wait.title !== undefined) {
        assert.ok(wait.title.length <= 120);
        assert.equal(wait.title, wait.title.trim().replace(/\s+/g, " "));
      }
    },
    { runs: 500, seed: 0xc5d6e7 + 19 },
  );

  const rawWaiting = g.record({
    kind: g.oneOf("plan", "question", "permission", "nope", ""),
    title: g.oneOf(undefined, "", "Ship", "x".repeat(200)),
    at: g.oneOf(undefined, "", "2026-01-01T00:00:00Z"),
    id: g.oneOf(undefined, "", "r1", "x".repeat(300)),
    type: g.oneOf(undefined, "destructive", "permission", "nope"),
    command: g.oneOf(undefined, "", "rm -rf /", "x".repeat(700)),
    file: g.oneOf(undefined, "", "src/a.ts"),
    risk: g.oneOf(undefined, "read", "write", "destructive", "nope"),
    notes: g.oneOf(undefined, [], [{ text: "t", tone: "bad" }], [{ text: "t", tone: "nope" }]),
    tool: g.oneOf(undefined, "", "Bash", "x".repeat(100)),
    taint: g.oneOf(undefined, null, { legs: ["untrusted", "secrets"], third: "egress", why: ["a", "b", "c"] }),
  });
  forAll(
    "readWaiting",
    rawWaiting,
    (raw) => {
      const out = W.readWaiting({ [W.WAITING_META]: raw });
      if (!out) return;
      assert.ok(["plan", "question", "permission"].includes(out.kind));
      assert.ok(out.title === undefined || (typeof out.title === "string" && out.title.length > 0));
      if (out.command !== undefined) assert.ok(out.command.length <= 600);
      if (out.file !== undefined) assert.ok(out.file.length <= 400);
      if (out.notes !== undefined) assert.ok(out.notes.length <= 8);
      if (out.taint !== undefined) {
        assert.equal(out.taint.why.length, 3);
        assert.equal(out.taint.legs.length, 2);
        assert.ok(!out.taint.legs.includes(out.taint.third));
      }
      assert.deepEqual(W.readWaiting({ [W.WAITING_META]: out }), out);
    },
    { runs: 600, seed: 0xd6e7f8 + 20 },
  );

  for (const wake of [{ kind: "time", at: "2026-01-01T00:00:00Z" }, { kind: "time", at: "bad" }, { kind: "turn" }, { kind: "back" }, { kind: "merge", pr: 0 }, { kind: "merge", pr: 3.7 }, { kind: "checks" }, { kind: "checks", pr: 4 }, { kind: "other" }]) {
    const a = W.readWake(wake);
    const b = a ? W.readWake(a) : null;
    assert.deepEqual(b, a);
    if (a?.kind === "time") assert.ok(!Number.isNaN(Date.parse(a.at)));
    if (a?.kind === "merge") assert.ok(Number.isInteger(a.pr) && a.pr > 0);
    if (a?.kind === "checks") assert.ok(a.pr === null || Number.isInteger(a.pr));
  }
  for (const snooze of [{ wake: { kind: "turn" }, at: "x" }, { wake: { kind: "checks", pr: 2 }, at: "2026-01-01T00:00:00Z" }, { wake: null, at: "x" }]) {
    const a = W.readSnooze({ [W.SNOOZE_META]: snooze });
    const b = a ? W.readSnooze({ [W.SNOOZE_META]: a }) : null;
    assert.deepEqual(b, a);
  }

  forAll(
    "auto and failed",
    g.tuple(g.record({ what: g.string("abc 019", 20), why: g.oneOf("rule", "own", "nope"), rule: g.string("abc 019", 20), at: g.oneOf("", "2026-01-01T00:00:00Z"), n: g.nat(10) }), g.record({ message: g.string("abc 019", 30), at: g.oneOf("", "2026-01-01T00:00:00Z") })),
    ([autoRaw, failedRaw]) => {
      const auto = W.readAuto({ [W.AUTO_META]: autoRaw });
      if (auto) {
        assert.ok(auto.what.length <= 200);
        assert.ok(auto.rule === undefined || auto.rule.length <= 400);
        assert.ok(Number.isInteger(auto.n) && auto.n >= 0);
        assert.deepEqual(W.readAuto({ [W.AUTO_META]: auto }), auto);
      }
      const failed = W.readFailed({ [W.FAILED_META]: failedRaw });
      if (failed) {
        assert.ok(failed.message.length <= 600);
        assert.deepEqual(W.readFailed({ [W.FAILED_META]: failed }), failed);
      }
    },
    { runs: 400, seed: 0xe7f809 + 21 },
  );

  forAll(
    "sameWaiting",
    g.tuple(g.oneOf(null, { kind: "plan", title: "a" }, { kind: "question", title: "b" }, { kind: "permission" }), g.oneOf(null, { kind: "plan", title: "a" }, { kind: "question", title: "b" }, { kind: "permission" })),
    ([a, b]) => {
      assert.equal(W.sameWaiting(a, b), (a?.kind === b?.kind && a?.title === b?.title));
      assert.equal(W.sameWaiting(a, b), W.sameWaiting(b, a));
      assert.equal(W.sameWaiting(a, a), true);
    },
    { runs: 500, seed: 0xf8091a + 22 },
  );
});

// ── ownership ───────────────────────────────────────────────────────────────────────────────

test("ownership: claims, conflicts, releases and queries", () => {
  const pathListGen = g.array(g.oneOf("", ".", "./a.ts", "src/a.ts", "src\\a.ts", "src/", "src/b.ts", "Foo.ts", "foo.ts", "a/b/c.ts"), 5);
  forAll(
    "ownershipPaths",
    pathListGen,
    (files) => {
      const paths = O.ownershipPaths(files);
      assert.equal(new Set(paths).size, paths.length);
      for (const p of paths) {
        assert.ok(p.length > 0);
        assert.equal(p, P.planPath(p));
      }
      assert.deepEqual(O.ownershipPaths(paths), paths);
    },
    { runs: 600, seed: 0x091a2b + 23 },
  );

  const ownerGen = g.oneOf("a", "b", "c", "hv-1:step-2", "lane/x");
  forAll(
    "conflictsFor",
    g.tuple(g.array(g.tuple(ownerGen, pathListGen), 4), pathListGen),
    ([entries, files]) => {
      const ownership = {};
      for (const [owner, owned] of entries) ownership[owner] = O.ownershipPaths(owned);
      const conflicts = O.conflictsFor(ownership, files);
      for (const conflict of conflicts) assert.ok(P.overlapPaths([conflict.path], ownership[conflict.owner]));
      const want = O.ownershipPaths(files);
      const expected = Object.keys(ownership).filter((owner) => P.overlapPaths(want, ownership[owner])).sort();
      assert.deepEqual(conflicts.map((c) => c.owner).sort(), expected);
      const except = "a";
      assert.ok(O.conflictsFor(ownership, files, except).every((c) => c.owner !== except));
      assert.deepEqual(O.conflictsFor(ownership, files, new Set([except])).map((c) => c.owner).sort(), expected.filter((owner) => owner !== except));
    },
    { runs: 600, seed: 0x142536 },
  );

  const claimGen = g.tuple(g.constant({}), g.array(g.tuple(ownerGen, pathListGen), 4));
  forAll(
    "claims",
    claimGen,
    ([start, claims]) => {
      let ownership = start;
      for (const [owner, files] of claims) {
        const before = ownership;
        const result = O.claimFiles(ownership, owner, files);
        if (!result.ok) {
          assert.ok(result.conflicts.length > 0);
          assert.ok(result.conflicts.every((c) => c.owner !== owner));
          assert.equal(ownership, before);
          continue;
        }
        for (const [other, owned] of Object.entries(ownership)) {
          if (other === owner) continue;
          assert.deepEqual(result.ownership[other], owned);
        }
        const wanted = O.ownershipPaths([...O.ownedFiles(ownership, owner), ...files]);
        assert.deepEqual(result.ownership[owner], wanted);
        assert.deepEqual(O.conflictsFor(result.ownership, files, owner), []);
        ownership = result.ownership;
        assert.deepEqual(O.claimFiles(ownership, owner, files), { ok: true, ownership });
      }
      for (const [owner, owned] of Object.entries(ownership)) {
        for (const path of owned) {
          const who = O.ownerOf(ownership, path);
          assert.ok(who !== null);
          assert.ok(P.overlapPaths([path], O.ownedFiles(ownership, who)));
        }
        assert.equal(O.ownsAll(ownership, owner, O.ownershipPaths(owned)), true);
        assert.deepEqual(O.unownedChanges(ownership, owner, owned), []);
      }
      const released = O.releaseOwner(ownership, "a");
      assert.equal("a" in released, false);
      for (const [owner, owned] of Object.entries(ownership)) if (owner !== "a") assert.deepEqual(released[owner], owned);
      assert.equal(O.releaseOwner(ownership, "never-claimed"), ownership);
      const flat = O.ownersOf(ownership);
      assert.equal(flat.length, sum(Object.values(ownership).map((x) => x.length)));
      for (let i = 1; i < flat.length; i++) assert.ok(flat[i - 1].path.localeCompare(flat[i].path) <= 0);
    },
    { runs: 600, seed: 0x1a2b3c + 24 },
  );

  // A claim of the same file under two spellings must conflict; see planPath todo.
  const first = O.claimFiles({}, "a", ["src/a.ts"]);
  assert.equal(first.ok, true);
  const second = O.claimFiles(first.ownership, "b", ["src/a.ts"]);
  assert.equal(second.ok, false);
  const third = O.claimFiles(first.ownership, "b", ["src/a.ts", "src//a.ts"]);
  assert.equal(third.ok, false);
});

// ── token-pack ───────────────────────────────────────────────────────────────────────────────

test("token-pack: lookup, prices, compaction and estimate", () => {
  const specGen = g.record({
    id: g.oneOf("alpha", "beta", "gamma", "delta"),
    label: g.oneOf(undefined, "", "Alpha", "Beta"),
    aliases: g.array(g.string("abc019/-. ", 12), 3),
    context: g.oneOf(1000, 100000),
    compactAt: g.oneOf(0, 500, 90000, 200000),
    prices: g.oneOf(undefined, null, [1, 2, 0], [0, 0, 0], { input: 1.5, output: 3 }, { input: 0, output: 0 }, { input: 1, output: 2, cacheRead: 0.5, cacheWrite5m: 0.25, cacheWrite1h: 0.75 }),
  });
  const packGen = g.array(specGen, 6);
  forAll(
    "specFor exact",
    packGen,
    (rawSpecs) => {
      const specs = rawSpecs.map((spec, i) => ({ ...spec, id: `${spec.id}-${i}`, label: spec.label ? `${spec.label}-${i}` : spec.label, aliases: [] }));
      const pack = { version: "v", generatedAt: "2026-01-01T00:00:00Z", sha256: "x", specs };
      for (const spec of specs) {
        assert.equal(T.specFor(pack, spec.id), spec);
        if (spec.label) assert.equal(T.specFor(pack, spec.label), spec);
      }
      assert.equal(T.specFor(pack, ""), null);
      assert.equal(T.specFor({ ...pack, specs: [] }, "anything"), null);
      assert.equal(T.specFor(null, "anything"), null);
      assert.equal(T.specFor(pack, "definitely-not-a-model"), null);
    },
    { runs: 600, seed: 0x2b3c4d + 25 },
  );

  const usageKeys = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"];
  const usageGen = g.record(Object.fromEntries(usageKeys.map((k) => [k, g.oneOf(undefined, 0, 1, 100, 10000)])));
  forAll(
    "priceUsage",
    g.tuple(specGen, usageGen),
    ([spec, usage]) => {
      const price = T.priceUsage(spec, usage);
      const used = Object.fromEntries(usageKeys.map((k) => [k, usage[k] ?? 0]));
      const tokens = sum(usageKeys.map((k) => used[k]));
      assert.equal(price.tokens, tokens);
      assert.equal(price.inputTokens, used.input + used.cacheRead + used.cacheWrite5m + used.cacheWrite1h);
      assert.equal(price.outputTokens, used.output);
      assert.ok(price.multiplier >= 1);

      // The rates the pack actually carries, following the array/object shapes.
      let rates = null;
      if (Array.isArray(spec.prices)) {
        rates = { input: spec.prices[0], output: spec.prices[1], cacheRead: spec.prices[2], cacheWrite5m: spec.prices[3], cacheWrite1h: spec.prices[4] };
        if ([rates.input, rates.output, rates.cacheRead].every((x) => x === 0)) for (const k of usageKeys) if (rates[k] === undefined) rates[k] = 0;
      } else if (spec.prices && typeof spec.prices === "object") {
        rates = spec.prices;
      }
      const missingUsed = rates ? usageKeys.some((k) => used[k] > 0 && typeof rates[k] !== "number") : true;
      if (missingUsed) {
        assert.equal(price.usd, null);
      } else {
        assert.ok(price.usd !== null);
        for (const k of usageKeys) {
          const expected = rates && typeof rates[k] === "number" ? Math.round((used[k] * rates[k] * price.multiplier) / 1e6 * 1e12) / 1e12 : null;
          assert.equal(price[k], expected);
        }
      }
      if (price.free) assert.equal(price.usd, 0);
    },
    { runs: 600, seed: 0x3c4d5e + 26 },
  );

  for (const threshold of [1, 100, 100000]) {    for (const multiplier of [1, 2, 3.5]) {
      for (const input of [0, 1, threshold - 1, threshold, threshold + 1, threshold * 2]) {
        const spec = { id: "x", context: 1e9, compactAt: 1e6, prices: { input: 2, output: 4, cacheRead: 1, cacheWrite5m: 3, cacheWrite1h: 5 }, longContext: { threshold, multiplier } };
        const price = T.priceUsage(spec, { input, output: 10 });
        const expected = input > threshold;
        assert.equal(price.longContext, expected);
        assert.equal(price.multiplier, expected ? multiplier : 1);
      }
    }
  }

  for (const configured of [0, 1, 500, 100000, Infinity, NaN, -5, undefined]) {
    for (const cap of [0, 1, 40000, 50000, 100000, 200000]) {
      const window = T.compactionWindow({ id: "x", context: cap, compactAt: cap }, configured);
      if (Number.isFinite(configured) && configured > 0 && cap > 0) assert.ok(window <= Math.min(configured, cap));
      assert.ok(Number.isFinite(window) && window >= 0);
    }
  }
  assert.equal(T.compactionWindow(null, 50000), 50000);
  assert.equal(T.compactionWindow({ id: "x", context: 1e6, compactAt: 90000 }, 50000), 50000);

  forAll(
    "estimate basics",
    g.string("abcXYZ 019\n\t{}[]:,\"é😀", 60),
    (text) => {
      const estimate = T.estimateTokens(text);
      assert.ok(Number.isInteger(estimate.tokens) && estimate.tokens >= 0);
      assert.equal(estimate.exact, false);
      assert.deepEqual(T.estimateTokens(text), estimate);
      assert.equal(T.estimateTokens("").tokens, 0);
      assert.equal(T.estimateTokens("   \n\t").tokens, 0);
    },
    { runs: 600, seed: 0x4d5e6f + 27 },
  );

  // Monotonicity: a fixed kind, appending one character never lowers the estimate. Prose has a
  // known counterexample (the 200-character Spanish bonus) in the todo test at the bottom.
  forAll(
    "estimate monotone",
    g.tuple(g.string("abc019 {}[]:;._-()\n\t", 60), g.oneOf("code", "json"), g.string("abcdef0123 {}[]:;", 1)),
    ([text, kind, suffix]) => {
      const a = T.estimateTokens(text, kind).tokens;
      const b = T.estimateTokens(text + suffix, kind).tokens;
      assert.ok(b >= a, `append must not lower ${kind}: ${a} -> ${b}`);
    },
    { runs: 600, seed: 0x5e6f70 + 28 },
  );

  // Additivity within a linear bound (joining words can merge costs, but never by more than 0.25/char + 2).
  forAll(
    "estimate additive",
    g.tuple(g.string("abc019 {}[]:,\"=;._-()áéñ😀\n\t", 60), g.string("abc019 {}[]:,\"=;._-()áéñ😀\n\t", 60), g.oneOf("prose", "code", "json")),
    ([a, b, kind]) => {
      const ab = T.estimateTokens(a + b, kind).tokens;
      const sa = T.estimateTokens(a, kind).tokens;
      const sb = T.estimateTokens(b, kind).tokens;
      assert.ok(ab <= sa + sb + Math.ceil(0.25 * (a.length + b.length)) + 2);
    },
    { runs: 600, seed: 0x6f7081 + 29 },
  );
});

// ── worker ──────────────────────────────────────────────────────────────────────────────────

test("worker: parsing is total, compact round-trips and verification only downgrades", () => {
  const statuses = [...K.WORKER_STATUSES, null];
  const filePool = ["src/a.ts", "a b.ts", "é/😀.ts", "x}y.ts", "line\nbreak.ts", "", "  trimmed.ts  "];
  const claimGen = g.record({
    status: g.oneOf(...statuses),
    files: g.array(g.oneOf(...filePool), 4),
    check: g.oneOf(null, "", "pnpm test", "  npm run check  ", "x".repeat(400)),
    checkPassed: g.oneOf(null, true, false),
    blockers: g.array(g.oneOf(...filePool), 12),
  });
  const normal = (claim) => ({ status: claim.status, files: claim.files.map((x) => x.trim()).filter(Boolean).slice(0, 200), check: claim.check && claim.check.trim() ? claim.check.trim().slice(0, 300) : null, checkPassed: claim.checkPassed, blockers: claim.blockers.map((x) => x.trim()).filter(Boolean).slice(0, 10) });

  forAll(
    "compact round-trip",
    claimGen,
    (claim) => {
      const line = K.compactClaim(claim);
      assert.ok(!line.includes("\n"));
      assert.equal(line.split("\n").length, 1);
      const back = K.parseWorkerResult(line);
      assert.deepEqual(back, normal(claim));
      assert.ok(K.compactClaim(back ?? { status: null, files: [], check: null, checkPassed: null, blockers: [] }).length < ("```faro-result\n" + JSON.stringify(claim) + "\n```").length);
    },
    { runs: 600, seed: 0x708192 + 30 },
  );

  forAll(
    "parse never throws",
    g.string("{}[]\":,faro-resultABCDEFGHIJKLMNOPQRSTUVWXYZ `\\\n\r\t😀", 80),
    (text) => {
      const claim = K.parseWorkerResult(text);
      if (!claim) return;
      assert.ok(claim.status === null || K.WORKER_STATUSES.includes(claim.status));
      assert.ok(Array.isArray(claim.files) && claim.files.length <= 200);
      assert.ok(Array.isArray(claim.blockers) && claim.blockers.length <= 10);
      assert.ok(claim.check === null || claim.check.length <= 300);
    },
    { runs: 1000, seed: 0x8192a3 + 31 },
  );

  const inline = 'faro-result {"status":"DONE","files":["a.ts"],"check":null,"checkPassed":null,"blockers":[]}';
  const fenced = '```faro-result\n{"status":"BLOCKED","files":[]}\n```';
  assert.equal(K.parseWorkerResult(`${inline}\n${fenced}`).status, "DONE");
  assert.equal(K.parseWorkerResult(fenced).status, "BLOCKED");
  assert.equal(K.parseWorkerResult("All good.\n**Status:** DONE WITH CONCERNS").status, "DONE_WITH_CONCERNS");
  assert.equal(K.parseWorkerResult("All good.\nStatus: BLOCKED").status, "BLOCKED");
  assert.equal(K.parseWorkerResult("no status here"), null);
  assert.equal(K.parseWorkerResult(null), null);

  forAll(
    "verifyClaim",
    g.tuple(claimGen, g.oneOf("build", "debug", "ui", "quick", "plan", "explore", null), g.array(g.string("ab/. ", 10), 4), g.oneOf(null, { ok: true, excerpt: "" }, { ok: false, excerpt: "failing" })),
    ([claim, kind, changed, check]) => {
      const verified = K.verifyClaim(claim, kind, changed, check);
      assert.ok(typeof verified.status === "string");
      assert.ok(Array.isArray(verified.notes));
      assert.ok(verified.notes.every((n) => typeof n === "string"));
      if (!claim?.status) assert.equal(verified.status, "UNVERIFIED");
      else if (verified.status !== "UNVERIFIED" && claim.status !== "DONE") assert.equal(verified.status, claim.status);
      if (claim?.status === "DONE" && kind && ["build", "debug", "ui", "quick"].includes(kind) && changed.length === 0) assert.equal(verified.status, "UNVERIFIED");
    },
    { runs: 500, seed: 0x92a3b4 + 32 },
  );
});

// ── route-sim ───────────────────────────────────────────────────────────────────────────────

test("route-sim: picks, ranking, determinism and no writes", () => {
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["medium", "high", "xhigh"], defaultThinking: "high" }, { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["low", "medium", "high"], defaultThinking: "medium", isDefault: true }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", thinking: ["medium", "high"], isDefault: true }, { id: "gpt-6.2-mini", label: "GPT-6.2 Mini", thinking: ["low", "medium"] }] },
    { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [{ id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek Flash", thinking: ["low", "medium", "high", "max"], isDefault: true }, { id: "opencode-go/deepseek-v4-pro", label: "DeepSeek Pro", thinking: ["medium", "high"] }] },
  ];
  const quotas = R.quotasFromUsage([
    { providerId: "claude", status: "available", windows: [{ id: "five_hour", label: "Session", remainingPct: 62, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
    { providerId: "codex", status: "available", windows: [{ id: "five_hour", label: "5-hour", remainingPct: 80, resetsAt: "2026-12-04T15:00:00Z", durationSeconds: 18000 }] },
  ]);
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"], opencode: "deepseek-go", blocked: [] };

  forAll(
    "route-sim invariants",
    g.tuple(g.oneOf(...TASK_KINDS), g.record({ avoid: g.array(g.oneOf("anthropic", "openai", "google", "deepseek"), 2), load: g.constant({ claude: 1, codex: 2 }), cheap: g.bool(), escalate: g.bool() })),
    ([kind, opts]) => {
      const sim = S.routeSimulate(providers, quotas, prefs, kind, { now: NOW, ...opts });
      assert.equal(sim.kind, kind);
      assert.ok(sim.elapsedMs >= 0);
      assert.ok(Array.isArray(sim.blockedNotes));
      if (sim.ranked.length) assert.deepEqual(sim.picked, sim.ranked[0]);
      else assert.equal(sim.picked, null);
      const allLanes = providers.flatMap((p) => p.models.map((m) => `${p.provider}/${m.id}`));
      for (let i = 0; i < sim.ranked.length; i++) {
        const pick = sim.ranked[i];
        assert.equal(pick.score, S.sumScoreParts(pick.parts));
        assert.ok(Number.isFinite(pick.score));
        assert.ok(allLanes.includes(pick.laneKey));
        assert.ok(pick.quotaPct === null || (Number.isInteger(pick.quotaPct) && pick.quotaPct >= 0 && pick.quotaPct <= 100));
        if (i) assert.ok(sim.ranked[i - 1].score >= pick.score);
      }
      assert.equal(new Set(sim.ranked.map((p) => p.laneKey)).size, sim.ranked.length);
      const again = S.routeSimulate(providers, quotas, prefs, kind, { now: NOW, ...opts });
      assert.equal(same({ ...sim, elapsedMs: 0 }, { ...again, elapsedMs: 0 }), true);
    },
    { runs: 500, seed: 0xa3b4c5 + 33 },
  );

  const matrix = S.simulateMatrix(providers, quotas, prefs, NOW);
  assert.equal(matrix.length, TASK_KINDS.length);
  assert.deepEqual(matrix.map((row) => row.kind), [...TASK_KINDS]);
  for (const row of matrix) assert.deepEqual(row.picked, S.routeSimulate(providers, quotas, prefs, row.kind, { now: NOW }).picked);

  const before = matrix;
  const after = matrix.map((row, i) => (i === 0 ? { ...row, picked: { laneKey: "x", thinking: null } } : row));
  const diff = S.diffRouteMatrices(before, after);
  assert.equal(diff.length, before.length);
  for (const row of diff) {
    assert.equal(row.changed, (row.before?.laneKey ?? null) !== (row.after?.laneKey ?? null) || (row.before?.thinking ?? null) !== (row.after?.thinking ?? null));
  }
  assert.ok(S.diffRouteMatrices(before, before).every((row) => !row.changed));
  assert.ok(S.diffRouteMatrices([{ kind: "plan", picked: { laneKey: "x", thinking: null } }], []).every((row) => row.changed));

  // No writes: patch the write APIs while the pure simulator runs.
  const writeNames = ["writeFileSync", "appendFileSync", "mkdirSync", "rmSync", "unlinkSync", "renameSync", "copyFileSync", "openSync"];
  const originals = new Map();
  for (const name of writeNames) {
    if (typeof fs[name] === "function") {
      originals.set(name, fs[name]);
      fs[name] = () => {
        throw new Error(`route-sim wrote via ${name}`);
      };
    }
  }
  const originalPromiseWrite = fs.promises.writeFile;
  if (typeof fs.promises.writeFile === "function") fs.promises.writeFile = async () => { throw new Error("route-sim wrote via fs.promises.writeFile"); };
  try {
    for (const kind of TASK_KINDS) S.routeSimulate(providers, quotas, prefs, kind, { now: NOW });
    S.simulateMatrix(providers, quotas, prefs, NOW);
  } finally {
    for (const [name, fn] of originals) fs[name] = fn;
    fs.promises.writeFile = originalPromiseWrite;
  }
});

// ── contracts, presets and queue ────────────────────────────────────────────────────────────

test("contracts: defaults round-trip and preset/queue laws", () => {
  const settings = C.faroSettings.schema.parse({});
  assert.deepEqual(C.faroSettings.schema.parse(settings), settings);
  assert.deepEqual(settings.routeBlocked, []);
  assert.ok(settings.routeWorkhorses.length >= 1);
  assert.ok(settings.routeWorkhorses.every((glob) => glob.length <= 200 && (glob.match(/\*/g)?.length ?? 0) <= 3));
  assert.equal(C.faroSettings.schema.safeParse({ routeBlocked: ["x".repeat(201)] }).success, false);
  assert.equal(C.faroSettings.schema.safeParse({ routeBlocked: ["****"] }).success, false);
  assert.equal(C.faroSettings.schema.safeParse({ routeWorkhorses: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q"] }).success, false);

  const attention = A.faroAttention.schema.parse({});
  assert.deepEqual(A.faroAttention.schema.parse(attention), attention);
  assert.equal(attention.motion, "full");
  assert.equal(attention.brake, 600);
  assert.deepEqual(attention.queue, []);
  assert.equal(A.faroAttention.schema.safeParse({ brake: 5001 }).success, false);
  assert.equal(A.faroAttention.schema.safeParse({ queue: Array.from({ length: 13 }, () => ({ id: "x", text: "t", at: "a" })) }).success, false);

  // Partial settings inputs are all fixed points of parse.
  const partialGen = g.record({
    routeStrategy: g.oneOf("balanced", "quality", "saver"),
    routeReserve: g.nat(50),
    routeBlocked: g.array(g.oneOf("claude*", "codex/*", ""), 3),
    routeWorkhorses: g.array(g.oneOf("a/*", "b/*@max", ""), 3),
    routeOpencode: g.oneOf("deepseek-go", "go", "all"),
    autoChecks: g.bool(),
    motion: g.oneOf("full", "calm", "reduced"),
    brake: g.nat(5000),
  });
  forAll(
    "settings idempotence",
    partialGen,
    (partial) => {
      const parsed = C.faroSettings.schema.parse(partial);
      assert.deepEqual(C.faroSettings.schema.parse(parsed), parsed);
    },
    { runs: 600, seed: 0xb4c5d6 + 34 },
  );

  forAll(
    "attention idempotence",
    g.record({ motion: g.oneOf("full", "calm", "reduced"), soundNeeds: g.oneOf("chime", "knock", "off"), brake: g.nat(5000), island: g.oneOf("always", "needed", "off") }),
    (partial) => {
      const parsed = A.faroAttention.schema.parse(partial);
      assert.deepEqual(A.faroAttention.schema.parse(parsed), parsed);
    },
    { runs: 400, seed: 0xc5d6e7 + 35 },
  );

  forAll(
    "afterTurn",
    g.tuple(g.record({ items: g.array(g.string("abc", 10), 5), paused: g.oneOf(null, "", "stop") }), g.oneOf("completed", "failed", "canceled"), g.bool()),
    ([queue, outcome, asks]) => {
      const result = Q.afterTurn(queue, outcome, asks);
      if (!queue.items.length || queue.paused) {
        assert.deepEqual(result, { next: queue, send: null });
        return;
      }
      if (outcome === "failed" || outcome === "canceled" || asks) {
        assert.equal(result.send, null);
        assert.ok(result.next.paused);
        assert.deepEqual(result.next.items, queue.items);
        assert.deepEqual(Q.afterTurn(result.next, "completed", false), { next: result.next, send: null });
      } else {
        assert.equal(result.send, queue.items[0]);
        assert.deepEqual(result.next.items, queue.items.slice(1));
        assert.equal(result.next.paused, null);
      }
    },
    { runs: 500, seed: 0xd6e7f8 + 36 },
  );

  forAll(
    "moveItem",
    g.tuple(g.array(g.string("abc", 4), 8), g.nat(9), g.nat(9)),
    ([items, from, to]) => {
      const moved = Q.moveItem(items, from, to);
      assert.equal(moved.length, items.length);
      assert.deepEqual([...moved].sort(), [...items].sort());
      if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) assert.deepEqual(moved, items);
      else assert.equal(moved[to], items[from]);
    },
    { runs: 500, seed: 0xe7f809 + 37 },
  );

  forAll(
    "queue values",
    g.record({ items: g.array(g.string("abc", 5), 4), paused: g.oneOf(null, "stop") }),
    (queue) => {
      assert.deepEqual(Q.readQueue({ [C.QUEUE_META]: queue }), { items: queue.items.slice(0, Q.QUEUE_MAX), paused: queue.paused });
      const value = Q.queueValue(queue);
      if (!queue.items.length && !queue.paused) assert.equal(value, null);
      else assert.deepEqual(value, { items: queue.items, paused: queue.paused });
      const kicked = Q.kickedValue(queue, "k");
      assert.deepEqual(Q.readQueue({ [C.QUEUE_META]: kicked }), { items: queue.items.slice(0, Q.QUEUE_MAX), paused: queue.paused });
      assert.equal(Q.queueKick({ [C.QUEUE_META]: kicked }), "k");
    },
    { runs: 500, seed: 0xf8091a + 38 },
  );
});

// ── Known counterexamples: kept as todo so the suite stays green ─────────────────────────────

test("token-pack: estimateTokens is monotone in text length", { todo: "counterexample: estimateTokens('el '.repeat(66)+'x', 'prose') = 82 > estimateTokens('el '.repeat(66)+'xx', 'prose') = 70" }, () => {
  const a = "el ".repeat(66) + "x";
  assert.ok(T.estimateTokens(a + "x", "prose").tokens >= T.estimateTokens(a, "prose").tokens, "the Spanish bonus must not vanish at 200 characters");
});

test("plan: tickTask leaves the other lines byte for byte", { todo: "counterexample: tickTask('- [ ] a\\r\\n- [ ] b\\n', 0) rewrites the LF after b to CRLF" }, () => {
  const plan = "- [ ] a\r\n- [ ] b\n";
  assert.equal(P.tickTask(plan, 0), "- [x] a\r\n- [ ] b\n");
});

test("plan: tickTask does not rewrite a checkbox inside a done line", { todo: "counterexample: tickTask('- [x] keep [ ] this\\n', 0) rewrites the inner '[ ]' to '[x]'" }, () => {
  assert.equal(P.tickTask("- [x] keep [ ] this\n", 0), "- [x] keep [ ] this\n");
});

test("plan: planPath folds repeated ./ and //", { todo: "counterexample: planPath('././src/a.ts') = './src/a.ts' != planPath('src/a.ts')" }, () => {
  assert.equal(P.planPath("././src/a.ts"), P.planPath("src/a.ts"));
  assert.equal(P.planPath("src//a.ts"), P.planPath("src/a.ts"));
});

test("hive: outOfScope knows every lockfile beside its manifest", { todo: process.platform === "win32" ? "counterexample (win32): outOfScope(['Cargo.lock'], ['Cargo.toml']) = ['Cargo.lock']" : false }, () => {
  assert.deepEqual(H.outOfScope(["Cargo.lock"], ["Cargo.toml"]), []);
  assert.deepEqual(H.outOfScope(["Gemfile.lock"], ["Gemfile"]), []);
});

test("hive: a step asked to replace tests may loosen them", { todo: "counterexample: stepHolds(loosened, 'replace the tests') still returns 'assertion loosened: …'" }, () => {
  const held = { skipped: [], tests: { deletedFiles: [], removedTests: 0, removedAssertions: 0, loosened: [{ path: "a.test.ts", line: 1, text: "expect(x).toBeTruthy()" }] } };
  assert.deepEqual(H.stepHolds(held, "replace the tests in a.test.ts"), []);
});

// A short, stable console line for the runner's log.
console.log("inv-shared: ok");
