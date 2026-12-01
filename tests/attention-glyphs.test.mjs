// 1.12 B: state glyphs (1.14) and the Motion setting (1.15): which glyph a thread wears, where its
// phase falls, the motion level that results, and the keyframes the phones' clock samples.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const g = await load("/client/glyph-state.ts");
const motion = await load("/client/motion-mode.ts");

test("a working thread wears the glyph of what it is doing", () => {
  assert.equal(g.glyphKind("working", "think"), "think");
  assert.equal(g.glyphKind("working", "compact"), "compact");
  assert.equal(g.glyphKind("working", "run"), "run");
  // Nothing known yet (the pulse hasn't arrived) reads as running, as before.
  assert.equal(g.glyphKind("working", null), "run");
  assert.equal(g.glyphKind("working", undefined), "run");
  assert.equal(g.glyphKind("working", "idle"), "run");
});

test("the other states each have their own glyph", () => {
  assert.equal(g.glyphKind("needs", null), "wait");
  assert.equal(g.glyphKind("failed", null), "bad");
  assert.equal(g.glyphKind("snoozed", null), "snoozed");
  assert.equal(g.glyphKind("unread", null), "done");
  assert.equal(g.glyphKind("mark", null), "mark");
  // A phase only matters while it works.
  assert.equal(g.glyphKind("needs", "think"), "wait");
});

test("the phase comes from the id: stable, in [0, 1), and spread out", () => {
  const ids = Array.from({ length: 40 }, (_, i) => `agent-${i}-${i * 7919}`);
  const phases = ids.map((id) => g.phaseOf(id));
  for (const p of phases) assert.ok(p >= 0 && p < 1, String(p));
  assert.deepEqual(phases, ids.map((id) => g.phaseOf(id)), "the same id, the same phase");
  assert.ok(new Set(phases.map((p) => p.toFixed(3))).size > 30, "no two rows pulse in step");
  assert.equal(g.phaseOf(""), (7 % 997) / 997);
});

test("a web loop starts part-way through its period by a negative delay", () => {
  assert.equal(g.phaseDelay(0, 1200), "0.000s");
  assert.equal(g.phaseDelay(0.5, 1200), "-0.600s");
  assert.equal(g.phaseDelay(0.5, 1200, 0.16), "-0.440s", "the second dot trails by .16s");
  assert.equal(g.phaseDelay(1, 2400), "-2.400s");
});

test("Full plays everything, Calm drops the loops, Reduced keeps only fades", () => {
  const off = { reduce: false, lite: false };
  assert.deepEqual(g.effectiveMotion("full", off), { mode: "full", loops: true, moves: true });
  assert.deepEqual(g.effectiveMotion("calm", off), { mode: "calm", loops: false, moves: true });
  assert.deepEqual(g.effectiveMotion("reduced", off), { mode: "reduced", loops: false, moves: false });
});

test("the system's reduce-motion and light effects only ever lower the level", () => {
  assert.equal(g.effectiveMotion("full", { reduce: true, lite: false }).mode, "reduced");
  assert.equal(g.effectiveMotion("calm", { reduce: true, lite: false }).mode, "reduced");
  assert.equal(g.effectiveMotion("full", { reduce: false, lite: true }).mode, "calm", "light effects drop the loops");
  assert.equal(g.effectiveMotion("calm", { reduce: false, lite: true }).mode, "calm");
  assert.equal(g.effectiveMotion("reduced", { reduce: false, lite: true }).mode, "reduced");
});

test("the reduced-motion store holds still for Reduced and the system, not for Calm", () => {
  assert.equal(g.holdsStill("full", false), false);
  assert.equal(g.holdsStill("calm", false), false);
  assert.equal(g.holdsStill("reduced", false), true);
  assert.equal(g.holdsStill("full", true), true);
  assert.equal(g.holdsStill("calm", true), true);
});

test("the keyframes start and end on the same value, so a loop has no seam", () => {
  for (const s of [g.THINK_OPACITY, g.THINK_LIFT, g.COMPACT_SLIDE_A, g.COMPACT_SLIDE_B, g.COMPACT_FADE, g.BREATH]) {
    assert.equal(s[0][0], 0);
    assert.equal(s[s.length - 1][0], 1);
    assert.equal(s[0][1], s[s.length - 1][1]);
  }
});

test("two periods cover 0 to 2 so a phase can slide along the clock", () => {
  const { inputRange, outputRange } = g.twoPeriods(g.THINK_OPACITY);
  assert.equal(inputRange.length, outputRange.length);
  assert.equal(inputRange[0], 0);
  assert.equal(inputRange[inputRange.length - 1], 2);
  assert.deepEqual([...inputRange].sort((a, b) => a - b), inputRange, "input is increasing");
  for (let i = 1; i < inputRange.length; i++) assert.ok(inputRange[i] > inputRange[i - 1], "strictly: the driver rejects equal inputs");
  // The curve repeats: the value one period on is the value now.
  assert.equal(outputRange[0], outputRange[outputRange.length - 1]);
});

test("a sample is read by wrapping time and mixing the points either side", () => {
  assert.equal(g.sampleAt(g.THINK_OPACITY, 0), 0.3);
  assert.ok(Math.abs(g.sampleAt(g.THINK_OPACITY, 0.35) - 1) < 1e-9);
  assert.ok(Math.abs(g.sampleAt(g.THINK_OPACITY, 1.35) - 1) < 1e-9, "wraps");
  assert.ok(Math.abs(g.sampleAt(g.THINK_OPACITY, -0.65) - 1) < 1e-9, "wraps backwards");
  assert.ok(Math.abs(g.sampleAt(g.THINK_OPACITY, 0.175) - 0.65) < 1e-9, "halfway up");
  // Dot two trails dot one by a sixth of its period.
  assert.ok(Math.abs(g.THINK_STAGGER - 0.16 / 1.2) < 1e-12);
});

test("the Motion setting is shared by every copy in the window and tells its listeners", () => {
  assert.equal(motion.getMotionSetting(), "full");
  let calls = 0;
  const off = motion.subscribeMotionSetting(() => calls++);
  motion.setMotionSetting("calm");
  motion.setMotionSetting("calm");
  assert.equal(calls, 1, "no change, no call");
  assert.equal(motion.getMotionSetting(), "calm");
  off();
  motion.setMotionSetting("reduced");
  assert.equal(calls, 1, "after unsubscribing");
  motion.setMotionSetting("full");
});
