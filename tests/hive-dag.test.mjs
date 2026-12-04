import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const D = await load("/client/hive-dag.ts");

function step(partial = {}) {
  return {
    text: "Step",
    files: [],
    needs: [],
    wave: 0,
    state: "wait",
    agentId: null,
    model: null,
    vendor: null,
    rung: "first",
    note: null,
    secs: null,
    ...partial,
  };
}

// 1. Empty plan produces empty layout.
const empty = D.computeHiveDag([]);
assert.equal(empty.nodes.length, 0);
assert.equal(empty.edges.length, 0);
assert.equal(empty.rail.length, 0);
assert.equal(empty.width, 0);
assert.equal(empty.height, 0);
assert.equal(empty.waitingRateCount, 0);
console.log("ok: empty dag");

// 2. Diamond DAG chooses longer-duration branch for critical path & computes 148x44 layout.
const diamond = D.computeHiveDag([
  step({ text: "Init schema", needs: [], secs: 10, state: "ok" }),
  step({ text: "Fast path", needs: [0], secs: 5, state: "ok" }),
  step({ text: "Heavy migration", needs: [0], secs: 80, state: "run" }),
  step({ text: "Integration test", needs: [1, 2], secs: 20, state: "wait" }),
]);
assert.equal(diamond.nodes.length, 4);
assert.equal(diamond.edges.length, 4);
const byIdx = new Map(diamond.nodes.map((n) => [n.index, n]));
assert.equal(byIdx.get(0).level, 0);
assert.equal(byIdx.get(1).level, 1);
assert.equal(byIdx.get(2).level, 1);
assert.equal(byIdx.get(3).level, 2);
assert.equal(byIdx.get(0).w, 148);
assert.equal(byIdx.get(0).h, 44);
assert.ok(byIdx.get(1).y !== byIdx.get(2).y, "parallel steps in same column occupy separate rows");
assert.equal(diamond.criticalIndices.has(0), true);
assert.equal(diamond.criticalIndices.has(2), true);
assert.equal(diamond.criticalIndices.has(3), true);
assert.equal(diamond.criticalIndices.has(1), false);
assert.ok(diamond.edges.find((e) => e.from === 0 && e.to === 2).critical);
assert.ok(diamond.edges.find((e) => e.from === 2 && e.to === 3).critical);
assert.equal(diamond.edges.find((e) => e.from === 0 && e.to === 1).critical, false);
console.log("ok: diamond critical path & desktop grid");

// 3. Deep chain caps mobile rail indent at 48px and counts valid rate cooldowns.
const deep = Array.from({ length: 7 }, (_, i) =>
  step({
    text: `Chain ${i}`,
    needs: i === 0 ? [] : [i - 1],
    wave: i,
    rate: i === 2
      ? { attempt: 1, maxAttempts: 5, until: "2026-12-04T12:00:00Z" }
      : i === 3
        ? { attempt: 1, until: "not-a-date" }
        : null,
  }),
);
const chainLayout = D.computeHiveDag(deep);
assert.equal(chainLayout.rail.length, 7);
assert.equal(chainLayout.rail[6].indentPx, 48, "indent capped at 48px on narrow mobile screens");
assert.equal(chainLayout.waitingRateCount, 1);
console.log("ok: mobile rail cap & rate cooldown count");

// 4. Cyclic malformed dependencies fall back gracefully without looping or dropping nodes.
const cyclic = D.computeHiveDag([
  step({ text: "A", needs: [1], wave: 0 }),
  step({ text: "B", needs: [0], wave: 1 }),
  step({ text: "C", needs: [0], wave: 2 }),
]);
assert.equal(cyclic.nodes.length, 3);
assert.equal(cyclic.rail.length, 3);
console.log("ok: cyclic fallback");

