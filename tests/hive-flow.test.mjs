import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const P = await load("/shared/plan.ts");

// A small seeded generator, so a failure names the case that broke and reruns the same.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

const FILES = ["src/a.ts", "src/b.ts", "src/c.ts", "src/ui", "src/ui/form.tsx", "server/api.ts", "README.md", "tests"];

/** A random plan: needs only point back (as a planner writes them), files from a small pool so steps clash. */
function randomPlan(r, n, { unscoped = 0.1 } = {}) {
  const steps = [];
  for (let i = 0; i < n; i++) {
    const needs = [];
    for (let d = 0; d < i; d++) if (r() < 0.18) needs.push(d);
    const files = r() < unscoped ? [] : FILES.filter(() => r() < 0.22);
    steps.push({ needs, files: files.length || r() < unscoped ? files : [FILES[Math.floor(r() * FILES.length)]] });
  }
  return steps;
}

/** Lognormal-ish durations with a long tail, as cheap models take. */
const durations = (r, n) => Array.from({ length: n }, () => Math.round(6 * Math.exp((r() - 0.5) * 2.2) * 100) / 100);

function checkSchedule(steps, cap, sched, label, strict) {
  const order = P.rollOrder(steps, cap, { strict });
  const live = steps.map((_, i) => i).filter((i) => sched.start[i] !== null);
  for (const i of live) {
    // A step never starts before the steps it waits for are merged.
    for (const d of order.needs[i]) assert.ok(sched.end[d] !== null && sched.end[d] <= sched.start[i], `${label}: step ${i} started at ${sched.start[i]} before step ${d} ended at ${sched.end[d]}`);
    for (const j of live) {
      if (j <= i) continue;
      const overlap = sched.start[i] < sched.end[j] && sched.start[j] < sched.end[i];
      // No two running steps share a path.
      if (overlap) assert.ok(!P.stepsClash(steps[i], steps[j], strict), `${label}: steps ${i} and ${j} share a path and ran together`);
    }
  }
  // Never more than the cap at once: count at every start.
  for (const i of live) {
    const t = sched.start[i];
    const at = live.filter((j) => sched.start[j] <= t && t < sched.end[j]).length;
    assert.ok(at <= cap, `${label}: ${at} running at ${t}, cap ${cap}`);
  }
}

// 1. Properties, over many random plans: no shared path at once, waits honoured, the cap holds,
//    and the rolling run never ends later than the batches for the same durations.
let cases = 0;
let faster = 0;
let saved = 0;
for (let seed = 1; seed <= 1500; seed++) {
  const r = rng(seed);
  const n = 2 + Math.floor(r() * 15);
  const cap = [2, 3, 4, 6, 8][Math.floor(r() * 5)];
  const strict = r() < 0.7;
  const steps = randomPlan(r, n);
  const dur = durations(r, n);
  const fails = new Set(steps.map((_, i) => i).filter(() => r() < 0.12));
  const label = `seed ${seed} (n ${n}, cap ${cap}, strict ${strict})`;
  const roll = P.rollingSchedule(steps, cap, dur, { strict, fails });
  const bar = P.barrierSchedule(steps, cap, dur, { strict, fails });
  checkSchedule(steps, cap, roll, label, strict);
  checkSchedule(steps, cap, bar, `${label} barrier`, strict);
  assert.ok(roll.makespan <= bar.makespan + 1e-9, `${label}: rolling ${roll.makespan} > barrier ${bar.makespan}`);
  // The same steps run (or are skipped) either way: only the timing differs.
  assert.deepEqual(roll.start.map((s) => s !== null), bar.start.map((s) => s !== null), `${label}: same steps run`);
  for (const [i, s] of roll.start.entries()) if (s !== null) assert.ok(s <= bar.start[i] + 1e-9, `${label}: step ${i} starts later rolling (${s}) than in batches (${bar.start[i]})`);
  cases++;
  if (roll.makespan < bar.makespan - 1e-9) faster++;
  saved += bar.makespan ? 1 - roll.makespan / bar.makespan : 0;
}
assert.ok(faster > 0, "rolling is faster somewhere");
console.log(`ok: rolling scheduler, ${cases} random plans (many shared files), faster in ${faster}, never slower, ${Math.round((saved / cases) * 100)}% less wall-clock on average`);

// 1b. The research report's shapes: 12 independent steps, and three layers 6-4-2 with one or two
//     waits each, durations around 6 minutes with a long tail. Rolling saves 15 to 30% there.
{
  const normal = (r) => {
    let u = 0;
    while (!u) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  };
  const shapes = {
    independent: () => Array.from({ length: 12 }, (_, i) => ({ needs: [], files: [`src/f${i}.ts`] })),
    layers: (r) => {
      const pick = (from, span) => [...new Set(Array.from({ length: 1 + Math.floor(r() * 2) }, () => from + Math.floor(r() * span)))];
      return [
        ...Array.from({ length: 6 }, (_, i) => ({ needs: [], files: [`a/${i}.ts`] })),
        ...Array.from({ length: 4 }, (_, i) => ({ needs: pick(0, 6), files: [`b/${i}.ts`] })),
        ...Array.from({ length: 2 }, (_, i) => ({ needs: pick(6, 4), files: [`c/${i}.ts`] })),
      ];
    },
  };
  for (const [shape, make] of Object.entries(shapes)) {
    for (const cap of [4, 6]) {
      let bar = 0;
      let roll = 0;
      for (let seed = 1; seed <= 400; seed++) {
        const r = rng(seed * 31 + cap);
        const steps = make(r);
        const dur = steps.map(() => 6 * Math.exp(0.7 * normal(r)));
        bar += P.barrierSchedule(steps, cap, dur, { strict: true }).makespan;
        roll += P.rollingSchedule(steps, cap, dur, { strict: true }).makespan;
      }
      const cut = 1 - roll / bar;
      assert.ok(cut > 0.15 && cut < 0.35, `${shape}, cap ${cap}: ${Math.round(cut * 100)}% less`);
      console.log(`  ${shape}, ${cap} at once: ${Math.round(cut * 100)}% less wall-clock`);
    }
  }
  console.log("ok: the report's shapes");
}

// 2. The plain greedy one is not enough: it can start a long step that blocks a short one ahead of it.
//    Z holds src/f; W finishes first and frees X (needs W, holds src/f, long); Y (src/f) and V (needs Y) wait behind X.
{
  const steps = [
    { needs: [], files: ["src/f"] }, // 0 Z
    { needs: [], files: ["src/f"] }, // 1 Y, clashes with Z: second batch
    { needs: [], files: ["src/w"] }, // 2 W
    { needs: [2], files: ["src/f"] }, // 3 X, needs W
    { needs: [1], files: ["src/v"] }, // 4 V, needs Y
  ];
  const dur = [2, 1, 1, 10, 10];
  const bar = P.barrierSchedule(steps, 4, dur);
  const roll = P.rollingSchedule(steps, 4, dur);
  assert.deepEqual(P.planBatches(steps, 4), [[0, 2], [1], [3, 4]]);
  assert.equal(bar.makespan, 13);
  assert.ok(roll.makespan <= 13, `rolling ${roll.makespan}`);
  assert.ok(roll.start[1] < roll.start[3], "Y, ahead in the order, goes before X, which shares its path");
  console.log("ok: never jumps a step it clashes with");
}

// 3. A step that names no files runs alone in a swarm; in a contract's plan it never clashes.
{
  const steps = [{ needs: [], files: [] }, { needs: [], files: ["a.ts"] }, { needs: [], files: ["b.ts"] }];
  assert.deepEqual(P.planBatches(steps, 4), [[0, 1, 2]]);
  assert.deepEqual(P.planBatches(steps, 4, { strict: true }), [[0], [1, 2]]);
  const order = P.rollOrder(steps, 4, { strict: true });
  const none = new Set();
  assert.deepEqual(P.rollingStarts(steps, 4, { started: none, running: none, merged: none, dead: none }, order), [0]);
  const after = P.rollingStarts(steps, 4, { started: new Set([0]), running: new Set(), merged: new Set([0]), dead: none }, order);
  assert.deepEqual(after, [1, 2]);
  console.log("ok: a step with no files runs alone");
}

// 4. Next steps start as soon as theirs merge, not when the slowest of the batch ends.
{
  const steps = [
    { needs: [], files: ["a"] },
    { needs: [], files: ["b"] },
    { needs: [0], files: ["c"] },
  ];
  const dur = [1, 9, 1];
  assert.equal(P.barrierSchedule(steps, 4, dur).makespan, 10);
  const roll = P.rollingSchedule(steps, 4, dur);
  assert.equal(roll.start[2], 1);
  assert.equal(roll.makespan, 9);
  console.log("ok: no barrier at the end of a batch");
}

// 5. A circle of waits is dropped, so nothing waits forever; doomed steps are found through the chain.
{
  const steps = [{ needs: [1], files: ["a"] }, { needs: [0], files: ["b"] }, { needs: [], files: ["c"] }, { needs: [1], files: ["d"] }, { needs: [3], files: ["e"] }];
  assert.deepEqual(P.needsCycle(steps), [0, 1]);
  const roll = P.rollingSchedule(steps, 4, [1, 1, 1, 1, 1]);
  assert.ok(roll.start.every((s) => s !== null), "every step runs");
  const order = P.rollOrder(steps, 4);
  const state = { started: new Set([1]), running: new Set(), merged: new Set(), dead: new Set([1]) };
  // The circle is cut where wavesOf cuts it: step 0 still waits for step 1, step 1 for nothing.
  assert.deepEqual(order.needs.slice(0, 2), [[1], []]);
  assert.deepEqual(P.doomedSteps(order, state), [0, 3]);
  const failed = P.rollingSchedule(steps, 4, [1, 1, 1, 1, 1], { fails: new Set([3]) });
  assert.equal(failed.start[4], null, "a step after a failed one is skipped");
  console.log("ok: circles and doomed steps");
}

// ── The gates that cost no model ──────────────────────────────────────────────────────────────
const H = await load("/shared/hive.ts");
const HC = await load("/shared/hardchecks.ts");

// 6. The plan's lint: no files, a circle, a path that isn't there; same-wave clashes only reported.
{
  const repo = H.repoPaths(["src/page.tsx", "src/lib/csv.ts", "server/api.ts", "README.md", ""]);
  assert.ok(repo.dirs.has("src") && repo.dirs.has("src/lib") && repo.dirs.has("server"));
  const known = (p) => H.pathKnown(p, repo);
  assert.equal(known("src/page.tsx"), true, "a tracked file");
  assert.equal(known("src/new.tsx"), true, "a new file in a folder that exists");
  assert.equal(known("src/lib/"), true, "a folder");
  assert.equal(known("./src/lib/csv.ts"), true, "written with ./");
  assert.equal(known("NEWS.md"), true, "a new file at the top");
  assert.equal(known("src/**/*.test.ts"), true, "a glob counts from its fixed part");
  assert.equal(known("lib/csv.ts"), false, "a folder that doesn't exist");
  assert.equal(known("src/nope/deep.ts"), false);
  const steps = P.planSteps(
    [
      "- [ ] Page (files: src/page.tsx)",
      "- [ ] Serializer (files: lib/csv.ts)",
      "- [ ] Endpoint (needs: 4)",
      "- [ ] Wire (files: server/api.ts; needs: 3)",
      "- [ ] Docs (files: README.md, src/page.tsx)",
    ].join("\n"),
  );
  const lint = H.lintPlan(steps, known);
  assert.deepEqual(lint.unscoped, [2]);
  assert.deepEqual(lint.cycle, [2, 3]);
  assert.deepEqual(lint.unknown, [{ step: 1, path: "lib/csv.ts" }]);
  assert.deepEqual(lint.clashes, [[0, 4]]);
  assert.equal(H.lintNeedsFix(lint), true);
  assert.equal(H.lintNeedsFix({ unscoped: [], cycle: [], unknown: [], clashes: [[0, 1]] }), false, "a clash alone needs no fix");
  const ask = H.lintPrompt(lint);
  assert.match(ask, /Step 3 names no `files:`/);
  assert.match(ask, /Steps 3, 4 wait for each other in a circle/);
  assert.match(ask, /Step 2 names `lib\/csv\.ts`, which isn't in the repo/);
  assert.match(ask, /Fix `\.faro\/swarm\.md` in place/);
  assert.match(H.lintPrompt({ unscoped: [0, 2], cycle: [], unknown: [], clashes: [] }), /Steps 1, 3 name no `files:`/);
  assert.deepEqual(H.lintGates(lint, 0), [{ k: "unscoped", n: 1 }, { k: "cycle", n: 2 }, { k: "unknown", n: 1 }]);
  assert.deepEqual(H.lintGates({ unscoped: [], cycle: [], unknown: [], clashes: [] }, 3), [{ k: "lint-fixed", n: 3 }]);
  console.log("ok: plan lint");
}

// 7. Is it worth swarming: a chain, or one step wide, runs one at a time.
{
  const chain = [{ needs: [], files: ["a"] }, { needs: [0], files: ["b"] }, { needs: [1], files: ["c"] }];
  assert.equal(H.widestRun(chain, 4), 1);
  assert.equal(H.widestRun([{ needs: [], files: [] }, { needs: [], files: [] }], 4), 1, "steps with no files run alone");
  assert.equal(H.widestRun([{ needs: [], files: ["a"] }, { needs: [], files: ["b"] }, { needs: [], files: ["c"] }], 2), 2);
  console.log("ok: widest run");
}

// 8. Scope: what a step changed outside its files.
{
  const files = ["src/csv.ts", "src/export/", "package.json"];
  assert.deepEqual(H.outOfScope(["src/csv.ts", "src/export/button.tsx", "src/export/deep/x.ts"], files), []);
  assert.deepEqual(H.outOfScope(["package-lock.json", "web/package-lock.json"], files), ["web/package-lock.json"], "the lockfile beside a listed manifest only");
  assert.deepEqual(H.outOfScope(["src/csv.test.ts", "tests/csv.spec.ts", "src/__tests__/csv.test.ts", "test_csv.py"], files), [], "the tests of a listed file");
  assert.deepEqual(H.outOfScope(["src/page.tsx", "README.md", "tests/other.test.ts", ".faro/notes.md"], files), ["src/page.tsx", "README.md", "tests/other.test.ts"]);
  assert.deepEqual(H.outOfScope(["anything.ts"], []), [], "a step with no files has no scope to check");
  assert.deepEqual(H.outOfScope(["src\\csv.ts", "./src/export/a.ts"], files), [], "slashes and ./ read the same");
  console.log("ok: scope check");
}

// 9. Holds at merge: a weakened test or a secret holds a swarm step; a step asked to remove tests may.
{
  const lines = (list) => list.map((text, i) => ({ line: i + 1, text }));
  const diff = (path, removed, added, status = "M") => ({ path, from: null, status, added: lines(added), removed: lines(removed), blocks: [{ removed: lines(removed), added: lines(added) }] });
  const checks = (files, extra = {}) => ({ skipped: HC.skippedTests(files).map((s) => ({ ...s, kept: null })), tests: HC.testsWeakened(files), ...extra });
  const weakened = [diff("src/csv.test.ts", ["  expect(toCsv(rows)).toBe('a,b');"], [])];
  assert.deepEqual(H.stepHolds(checks(weakened), "Write the CSV serializer"), ["1 assertion removed"]);
  assert.deepEqual(H.stepHolds(checks(weakened), "Remove the old CSV tests"), [], "the step asked for it");
  const deleted = [diff("src/old.test.ts", ["it('x', () => {})"], [], "D")];
  assert.deepEqual(H.stepHolds(checks(deleted), "Tidy"), ["test file deleted: src/old.test.ts"]);
  const loose = [diff("src/a.test.ts", ["  expect(x).toBe(3);"], ["  expect(x).toBeTruthy();"])];
  assert.match(H.stepHolds(checks(loose), "Replace the tests")[0], /^assertion loosened: src\/a\.test\.ts:1/, "loosening always holds");
  const skipped = [diff("src/b.test.ts", ["  it('works', () => {"], ["  it.skip('works', () => {"])];
  assert.deepEqual(H.stepHolds(checks(skipped), "Fix b"), ["held: src/b.test.ts:1"]);
  const secret = checks([], { secrets: [{ key: "k", path: "src/config.ts", line: 4, kind: "aws", kept: null }] });
  assert.deepEqual(H.stepHolds(secret, "Config"), ["held: src/config.ts:4"]);
  assert.deepEqual(H.stepHolds(checks([diff("src/a.ts", ["x"], ["y"])]), "Edit a"), [], "code alone holds nothing");
  console.log("ok: holds at merge");
}

// 10. A turn's budget: three times the median of the merged steps, never under ten minutes, 45 before any.
{
  assert.equal(H.stepBudgetMs([]), 45 * 60_000);
  assert.equal(H.stepBudgetMs([60, 120]), 10 * 60_000, "floor");
  assert.equal(H.stepBudgetMs([300, 600, 900]), 30 * 60_000);
  assert.equal(H.stepBudgetMs([400, 600, 800, 1000]), 3 * 700 * 1000, "even count: mean of the middle two");
  assert.equal(H.stepBudgetMs([0, NaN, 400]), 20 * 60_000, "nonsense ignored");
  console.log("ok: step budget");
}

// 11. The ladder's words follow what Faro saw.
{
  const csv = { index: 1, text: "Write the CSV serializer", files: ["src/csv.ts"] };
  assert.match(H.repairPrompt(csv, "npm test", "README.md", "scope"), /edits outside your step[\s\S]*README\.md[\s\S]*Undo them/);
  assert.match(H.repairPrompt(csv, "npm test", "1 assertion removed", "hold"), /won't merge your step as it is[\s\S]*1 assertion removed[\s\S]*Put back the tests/);
  assert.match(H.repairPrompt(csv, "npm test", "FAIL", "check", true), /^Faro stopped your last turn: it ran past the time/);
  assert.match(H.repairPrompt(csv, null, null, "empty", true), /ran past the time[\s\S]*no change in your worktree/);
  assert.doesNotMatch(H.repairPrompt(csv, "npm test", "FAIL"), /ran past/);
  assert.match(H.escalatePrompt("t", "p", csv, "npm test", "README.md", "haiku", "scope"), /also edited files outside it:\n```\nREADME\.md\n```/);
  assert.match(H.escalatePrompt("t", "p", csv, "npm test", "1 test removed", "haiku", "hold"), /Faro won't merge it as it is/);
  console.log("ok: ladder words");
}

// 12. A swarm record from before the gates reads as none.
{
  const view = H.hiveView.parse({
    id: "hv-1", task: "t", state: "done", message: "m", size: 4, workspaceId: "w", cwd: "/x", branch: "b",
    planner: { agentId: "a", model: "m", state: "ok" }, steps: [], check: null, final: null, startedAt: "2026-12-01T00:00:00Z", endedAt: null,
  });
  assert.deepEqual(view.gates, []);
  assert.deepEqual(H.hiveView.parse({ ...view, gates: [{ k: "serial", n: 3 }] }).gates, [{ k: "serial", n: 3 }]);
  console.log("ok: view gates");
}
