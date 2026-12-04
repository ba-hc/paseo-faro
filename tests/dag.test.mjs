import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const D = await load("/shared/dag.ts");
const P = await load("/shared/plan.ts");
const B = await load("/server/contract-build.ts");

const { buildDag, topoOrder, criticalWeights, nextReady, DagCycleError } = D;
const { planBatches, planPath, overlapPaths } = P;

const step = (needs = [], files = [], minutes = null) => ({ needs, files, minutes });
const state = (steps, { done = [], running = [], failed = [], weights } = {}) => ({
  steps,
  done: new Set(done),
  running: new Set(running),
  failed: new Set(failed),
  ...(weights ? { weights } : {}),
});

// ── A diamond: both sides run at once, the join waits for both ────────────────────────────────

test("a diamond opens both sides at once and joins when both are done", () => {
  const steps = [
    step([], ["src/a.ts"], 2),
    step([], ["src/b.ts"], 2),
    step([0], ["src/c.ts"], 1),
    step([1], ["src/d.ts"], 1),
    step([2, 3], ["src/e.ts"], 1),
  ];
  const dag = buildDag(steps);
  assert.equal(dag.nodes.length, 5);
  assert.deepEqual(dag.edges, [[0, 2], [1, 3], [2, 4], [3, 4]]);
  assert.deepEqual(dag.order, [0, 1, 2, 3, 4]);
  assert.equal(dag.cycle, null);

  assert.deepEqual(nextReady(state(steps), 2), [0, 1], "both sources start");
  // The right side is still running while the left side's dependent starts: no batch barrier.
  assert.deepEqual(nextReady(state(steps, { done: [0], running: [1] }), 2), [2]);
  assert.deepEqual(nextReady(state(steps, { done: [0, 1] }), 2), [2, 3], "both branches start once both sources are merged");
  assert.deepEqual(nextReady(state(steps, { done: [0, 1, 2], running: [3] }), 2), [], "the join waits for the second branch");
  assert.deepEqual(nextReady(state(steps, { done: [0, 1, 2, 3] }), 2), [4], "the join starts after both");
});

// ── A chain: exactly one step is ready at a time ──────────────────────────────────────────────

test("a chain unlocks one step at a time", () => {
  const steps = [step(), step([0]), step([1]), step([2])];
  const dag = buildDag(steps);
  assert.deepEqual(dag.order, [0, 1, 2, 3]);
  assert.deepEqual(dag.edges, [[0, 1], [1, 2], [2, 3]]);
  for (let i = 0; i < steps.length; i++) {
    assert.deepEqual(nextReady(state(steps, { done: [...Array(i).keys()] }), 3), [i]);
  }
  assert.deepEqual(nextReady(state(steps, { done: [0, 1, 2, 3] }), 3), []);
});

// ── A wide fan-out: cap limits the tick, not the graph ────────────────────────────────────────

test("a wide fan-out starts cap steps at a time and refills by critical weight", () => {
  const steps = Array.from({ length: 9 }, (_, i) => step([], [`src/f${i}.ts`], 1));
  assert.deepEqual(nextReady(state(steps), 3), [0, 1, 2]);
  assert.deepEqual(nextReady(state(steps, { done: [0, 1, 2] }), 3), [3, 4, 5]);
  assert.deepEqual(nextReady(state(steps, { done: [0, 1, 2, 3, 4, 5, 6, 7] }), 3), [8]);
  assert.deepEqual(nextReady(state(steps, { running: [0, 1] }), 3), [2], "running steps count against the cap");
});

// ── Cycles: detected, reported, never guessed ─────────────────────────────────────────────────

test("a cycle is reported with its steps and topoOrder throws", () => {
  const steps = [step([2]), step([0]), step([1])];
  const dag = buildDag(steps);
  assert.ok(dag.cycle);
  assert.equal(dag.cycle.length, 3);
  assert.deepEqual(new Set(dag.cycle), new Set([0, 1, 2]));
  assert.deepEqual(dag.order, [], "nothing in a circle is ordered");
  assert.throws(() => topoOrder(dag), (error) => {
    assert.ok(error instanceof DagCycleError);
    assert.deepEqual(new Set(error.cycle), new Set([0, 1, 2]));
    assert.match(error.message, /Dependency cycle: 1 → 2 → 3 → 1|Dependency cycle: 1 → 3 → 2 → 1/);
    return true;
  });
  assert.throws(() => topoOrder(steps), /Dependency cycle/);
  assert.deepEqual(nextReady(state(steps), 3), [], "a cycle has no ready step");
});

test("a self-dependency, a missing dependency and a repeated one are ignored", () => {
  const dag = buildDag([{ needs: [0] }, { needs: [9, 1, 1] }, { needs: [-1] }]);
  assert.equal(dag.cycle, null);
  assert.deepEqual(dag.nodes.map((n) => n.needs), [[], [], []]);
  assert.deepEqual(dag.order, [0, 1, 2]);
  assert.deepEqual(nextReady(state([step([0]), step([9])]), 2), [0, 1]);
});

// ── File locks: one writer per path, folders included ────────────────────────────────────────

test("two steps that touch one file never run at once", () => {
  const steps = [step([], ["src/shared.ts"]), step([], ["src/Shared.ts"]), step([], ["src/other.ts"])];
  assert.deepEqual(nextReady(state(steps), 3), [0, 2], "the second spelling waits for the first");
  assert.deepEqual(nextReady(state(steps, { running: [0] }), 3), [2], "the running step holds the file");
  assert.deepEqual(nextReady(state(steps, { done: [0], running: [2] }), 3), [1], "the lock lifts when it is merged");
  assert.deepEqual(nextReady(state(steps, { running: [0, 2] }), 3), [], "no two writers on one path");
});

test("a folder locks the files under it, and an outside lock is honoured", () => {
  const steps = [step([], ["src/features/"]), step([], ["src/features/a.ts"]), step([], ["src/other/a.ts"])];
  assert.deepEqual(nextReady(state(steps), 3), [0, 2]);
  assert.deepEqual(nextReady(state([step([], ["src/a.ts"])]), 2, "SRC\\A.TS"), [], "a caller lock is normalized too");
  assert.deepEqual(nextReady(state([step([], ["src/a.ts"])]), 2, new Set(["src/"])), []);
  assert.deepEqual(nextReady(state([step([], ["src/a.ts"]), step([], ["src/b.ts"])]), 2, { "SRC/A.TS": true }), [1]);
});

test("case-only spellings are one file for the scheduler, even on a case-sensitive disk", () => {
  const steps = [step([], ["src/Foo.ts"]), step([], ["src\\foo.ts"])];
  assert.deepEqual(nextReady(state(steps), 2), [0]);
  assert.deepEqual(nextReady(state(steps, { done: [0] }), 2), [1]);
  // A Windows-style relative path is normalized before the leading `./` is dropped.
  assert.equal(planPath(".\\src\\Feature.ts/"), planPath("src/Feature.ts"));
  // planPath itself folds case on Windows (the Medium bug); elsewhere the DAG lock is simply
  // stricter than the disk, which is the safe side.
  const win = process.platform === "win32";
  assert.equal(planPath("src/Foo.ts") === planPath("src/foo.ts"), win);
  assert.equal(overlapPaths(["src/Foo.ts"], ["src/foo.ts"]), win);
  if (win) assert.deepEqual(nextReady(state([step([], ["src/Foo.ts"]), step([], ["src/foo.ts"])]), 2), [0]);
});

test("a step that names no files can run beside anything", () => {
  const steps = [step([], []), step([], ["src/a.ts"]), step([], ["src/a.ts"])];
  assert.deepEqual(nextReady(state(steps), 3), [0, 1]);
});

// ── Critical path: start the work that unlocks the most time ─────────────────────────────────

test("criticalWeights is the longest remaining weighted path, minutes defaulting to one", () => {
  const steps = [step([], ["a"], 1), step([], ["b"], 10), step([1], ["c"], 10), step([2], ["d"], 10)];
  assert.deepEqual(criticalWeights(steps), [1, 30, 20, 10]);
  assert.deepEqual(criticalWeights([step([], [], null), step([0], [], 5), step([1], [], null)]), [7, 6, 1]);
  assert.deepEqual(criticalWeights([step([], [], 0), step([0], [], -4)]), [2, 1], "a non-positive estimate is one minute");
});

test("nextReady orders by critical weight and then by plan index", () => {
  const steps = [step([], ["a"], 1), step([], ["b"], 10), step([1], ["c"], 10), step([2], ["d"], 10)];
  assert.deepEqual(nextReady(state(steps), 2), [1, 0], "the chain head outweighs the earlier lone step");
  assert.deepEqual(nextReady(state(steps, { done: [1] }), 2), [2, 0], "then the next link outweighs it");
  assert.deepEqual(nextReady(state([step(), step(), step()]), 3), [0, 1, 2], "a tie keeps plan order");
});

// ── The build's schedule: batches are topo levels, not barriers ──────────────────────────────

test("buildSchedule derives the UI batches from topo levels and skips done/HUMAN steps", () => {
  const doneStep = (index) => ({ line: index, text: `s${index}`, done: index === 0, human: false, index, needs: [], files: [], owner: null, minutes: null });
  const steps = [
    doneStep(0),
    { ...doneStep(1), needs: [0], files: ["src/b.ts"] },
    { ...doneStep(2), human: true },
    { ...doneStep(3), needs: [1], files: ["src/c.ts"] },
    { ...doneStep(4), needs: [3], files: ["src/d.ts"] },
  ];
  const schedule = B.buildSchedule(steps);
  assert.deepEqual(schedule.indexes, [1, 3, 4]);
  assert.deepEqual(schedule.levels, [0, 1, 2]);
  assert.deepEqual(schedule.batches, [[1], [3], [4]], "one batch per topo level, in plan order");
  const diamond = [
    { ...doneStep(0), done: false, files: ["a"] },
    { ...doneStep(1), done: false, files: ["b"] },
    { ...doneStep(2), done: false, needs: [0], files: ["c"] },
    { ...doneStep(3), done: false, needs: [0, 1], files: ["d"] },
  ];
  assert.deepEqual(B.buildSchedule(diamond).batches, [[0, 1], [2, 3]]);
});

// ── Timing: the DAG never finishes later than the old barrier schedule ───────────────────────

function dagMakespan(steps, cap) {
  const done = new Set();
  const running = new Set();
  const end = new Map();
  const weights = criticalWeights(steps);
  let now = 0;
  for (;;) {
    const picks = nextReady({ steps, done, running, weights }, cap);
    for (const index of picks) {
      running.add(index);
      end.set(index, now + Math.max(1, steps[index].minutes ?? 1));
    }
    if (!running.size) break;
    now = Math.min(...[...running].map((index) => end.get(index)));
    for (const index of [...running]) {
      if (end.get(index) !== now) continue;
      running.delete(index);
      done.add(index);
    }
  }
  return now;
}

function batchMakespan(steps, cap) {
  let now = 0;
  for (const batch of planBatches(steps, cap)) {
    let end = now;
    for (const index of batch) end = Math.max(end, now + Math.max(1, steps[index].minutes ?? 1));
    now = end;
  }
  return now;
}

test("the DAG beats a barrier when a fast step unlocks work before its slow sibling", () => {
  const steps = [step([], ["a"], 10), step([], ["b"], 1), step([1], ["c"], 1)];
  assert.equal(batchMakespan(steps, 2), 11);
  assert.equal(dagMakespan(steps, 2), 10);
});

test("on 250 seeded random graphs the DAG makespan never exceeds the batches'", () => {
  const rng = (seed) => {
    let value = seed >>> 0;
    return () => {
      value = (value + 0x6d2b79f5) >>> 0;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  let better = 0;
  for (let seed = 1; seed <= 250; seed++) {
    const random = rng(seed);
    const count = 4 + Math.floor(random() * 12);
    const steps = [];
    for (let i = 0; i < count; i++) {
      const needs = [];
      for (let j = 0; j < i; j++) if (random() < 0.22) needs.push(j);
      steps.push(step(needs, [`src/f${i}.ts`], 1 + Math.floor(random() * 9)));
    }
    const cap = 1 + Math.floor(random() * 4);
    const dag = dagMakespan(steps, cap);
    const batch = batchMakespan(steps, cap);
    assert.ok(dag <= batch, `seed ${seed}: DAG ${dag} > batches ${batch} (cap ${cap})`);
    if (dag < batch) better++;
  }
  assert.ok(better >= 25, `the scheduler won on ${better} of 250 graphs`);
});

console.log("dag: ok");
