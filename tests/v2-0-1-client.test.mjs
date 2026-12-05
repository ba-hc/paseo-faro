// 2.0.1 on screen: a swarm stays visible on Home while its workers build (found by its id, not the
// planner's workspace), with Stop, Retry and each step's diff, and its workers don't flood the list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { component, find, findAll, settle, stubs, texts, theme, world } from "./daily-harness.mjs";

globalThis.document = { hidden: false, hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: true });

const { state } = stubs;
const K = await import("../client/kit.tsx");
const { setLang } = await import("../client/i18n.ts");
const L = await import("../client/live.tsx");
const H = await import("../shared/hive.ts");

setLang("en");

const NOW = new Date().toISOString();
const agent = (metadata, status = "idle") => ({
  id: "a1",
  hostId: "host-A",
  title: "⬡ Plan · Port the parser",
  status,
  requiresAttention: false,
  attentionReason: null,
  metadata,
  labels: {},
  model: "claude-sonnet-5-5",
  provider: "claude",
  lastActivityAt: NOW,
  updatedAt: NOW,
  workspaceId: "ws-plan",
  cwd: "/p",
  background: false,
  parentAgentId: null,
});

test("hiveMeta reads a swarm mark, the planner's state included, and nothing else", () => {
  assert.deepEqual(H.hiveMeta({ [H.HIVE_META]: { id: "h1", role: "planner", state: "building" } }), { id: "h1", role: "planner", state: "building" });
  assert.deepEqual(H.hiveMeta({ [H.HIVE_META]: { id: "h1", role: "worker", step: 2, rung: "first" } }), { id: "h1", role: "worker", state: null });
  assert.deepEqual(H.hiveMeta({ [H.HIVE_META]: { id: "h1", role: "planner" } }), { id: "h1", role: "planner", state: null }, "a mark from 2.0.0 has no state");
  assert.equal(H.hiveMeta({}), null);
  assert.equal(H.hiveMeta(null), null);
  assert.equal(H.hiveMeta({ [H.HIVE_META]: { role: "planner" } }), null, "no id, no swarm");
  assert.equal(H.hiveMeta({ [H.HIVE_META]: "h1" }), null);
});

test("Home: a swarm still building stays under Working, its workers are not listed one by one", () => {
  const planner = (s) => agent({ [H.HIVE_META]: { id: "h1", role: "planner", ...(s ? { state: s } : {}) } });
  for (const s of ["planning", "building", "checking"]) {
    assert.equal(L.isRunning(planner(s)), true, `${s}: under Working though the planner is idle`);
    assert.equal(L.isDone(planner(s)), false, `${s}: not under Done`);
  }
  for (const s of ["done", "partial", "failed", "stopped", null]) {
    assert.equal(L.isRunning(planner(s)), false, `${s}: not working`);
    assert.equal(L.isDone(planner(s)), true, `${s}: under Done`);
  }
  const worker = agent({ [H.HIVE_META]: { id: "h1", role: "worker", step: 0, rung: "first" } }, "running");
  assert.equal(L.isRunning(worker), false, "a worker is one of its swarm's steps, not a row of its own");
  assert.equal(L.isDone({ ...worker, status: "idle" }), false);
  assert.equal(L.isRunning(agent({}, "running")), true, "any other thread at work is still listed");
});

const step = (text, s, extra = {}) => ({ text, files: [], needs: [], wave: 0, state: s, agentId: null, model: "deepseek-v4.1-flash", vendor: "deepseek", note: null, secs: null, at: null, rung: "first", spend: null, ...extra });
const view = (s, steps) => ({
  id: "h1",
  task: "Port the parser",
  state: s,
  message: "",
  size: 3,
  workspaceId: "ws-plan",
  cwd: "/p",
  branch: "faro/swarm-h1",
  planner: { agentId: "a1", model: "claude-sonnet-5-5", vendor: "anthropic", state: "ok", secs: 30 },
  steps,
  check: null,
  final: null,
  startedAt: NOW,
  endedAt: null,
  gates: [],
  spend: null,
});

function answering(hive, calls) {
  state.asked = new Set();
  state.answer = (contract, input) => {
    calls.push({ name: contract.name, input });
    if (contract.name === H.hiveRead.name) return Promise.resolve({ hive: typeof hive === "function" ? hive() : hive });
    if (contract.name === H.hiveStop.name) return Promise.resolve({ ok: true, message: "Stopping: archiving the models at work." });
    if (contract.name === H.hiveRetry.name) return Promise.resolve({ ok: true, retried: [1], message: "Retrying 1 failed step." });
    if (contract.name === H.hiveStepDiff.name) {
      return Promise.resolve({ ok: true, message: "", diff: { stepIndex: input.stepIndex, title: "t", files: [{ path: "src/parse.ts", adds: 12, dels: 3 }], patch: "--- a/src/parse.ts\n+++ b/src/parse.ts\n+export const parse = 1;" } });
    }
    return Promise.resolve(undefined);
  };
}

test("the swarm line reads its swarm by id, and Stop works while it builds", async () => {
  const calls = [];
  answering(view("building", [step("Lexer", "ok"), step("Parser", "run")]), calls);
  const line = component(L.HiveLine);
  const props = { c: theme.colors, id: "h1", workspaceId: "ws-worker-2" };
  line.render(props);
  line.runEffects();
  await settle();
  const tree = line.render(props);
  assert.deepEqual(calls[0], { name: H.hiveRead.name, input: { id: "h1", workspaceId: "ws-worker-2" } }, "a worker's workspace is not the swarm's: the id finds it");
  assert.match(texts(tree), /building/);
  assert.match(texts(tree), /1\/2 tasks/);
  const stop = find(tree, (e) => e.type === K.Btn && e.props.label === "Stop");
  assert.ok(stop, "Stop while it builds");
  assert.equal(find(tree, (e) => e.type === K.Btn && /^Retry/.test(e.props.label ?? "")), undefined, "no Retry while it runs");
  stop.props.onPress();
  await settle();
  assert.ok(calls.some((c) => c.name === H.hiveStop.name && c.input.id === "h1"));
  line.unmount();
});

test("a swarm that ended with a failed step offers Retry, and each step opens its diff", async () => {
  const calls = [];
  answering(view("partial", [step("Lexer", "ok"), step("Parser", "failed"), step("Docs", "wait")]), calls);
  const line = component(L.HiveLine);
  const props = { c: theme.colors, id: "h1", workspaceId: "ws-plan" };
  line.render(props);
  line.runEffects();
  await settle();
  let tree = line.render(props);
  assert.equal(find(tree, (e) => e.type === K.Btn && e.props.label === "Stop"), undefined, "no Stop once it ended");
  const retry = find(tree, (e) => e.type === K.Btn && e.props.label === "Retry 1");
  assert.ok(retry, `Retry for the one failed step: ${texts(tree)}`);
  retry.props.onPress();
  await settle();
  assert.ok(calls.some((c) => c.name === H.hiveRetry.name && c.input.id === "h1"));
  assert.ok(world.toasts.some((t) => t.kind === "show" && /Retrying 1 failed step/.test(t.message)));

  // The steps, folded until asked for.
  tree = line.render(props);
  assert.equal(findAll(tree, (e) => e.type === L.HiveStepRow).length, 0);
  find(tree, (e) => e.type === K.Btn && e.props.label === "Steps").props.onPress();
  tree = line.render(props);
  const rows = findAll(tree, (e) => e.type === L.HiveStepRow);
  assert.deepEqual(rows.map((r) => r.props.index), [0, 1, 2]);

  // A step that ran has a Diff button; one still waiting has none.
  const row = component(L.HiveStepRow);
  const ran = row.render(rows[1].props);
  assert.match(texts(ran), /2\. Parser/);
  const diffBtn = find(ran, (e) => e.type === K.Btn && e.props.label === "Diff");
  assert.ok(diffBtn);
  assert.equal(find(component(L.HiveStepRow).render(rows[2].props), (e) => e.type === K.Btn && e.props.label === "Diff"), undefined, "a step that never started has no diff");
  diffBtn.props.onPress();
  assert.ok(find(row.render(rows[1].props), (e) => e.type === L.HiveStepDiff && e.props.index === 1 && e.props.id === "h1"));

  // The diff itself: files and the patch's first lines.
  const diff = component(L.HiveStepDiff);
  diff.render({ c: theme.colors, id: "h1", index: 1 });
  diff.runEffects();
  await settle();
  const shown = texts(diff.render({ c: theme.colors, id: "h1", index: 1 }));
  assert.ok(calls.some((c) => c.name === H.hiveStepDiff.name && c.input.id === "h1" && c.input.stepIndex === 1));
  assert.match(shown, /\+12 −3 {2}src\/parse\.ts/);
  assert.match(shown, /export const parse = 1;/);
  line.unmount();
});

test("retryable counts what Hives.retry runs again", () => {
  assert.equal(L.retryable(view("building", [step("a", "failed")])), 0, "never while it runs");
  assert.equal(L.retryable(view("done", [step("a", "ok")])), 0);
  assert.equal(L.retryable(view("partial", [step("a", "failed"), step("b", "skipped"), step("c", "ok")])), 2);
  assert.equal(L.retryable(view("stopped", [step("a", "wait"), step("b", "ok")])), 1, "a stopped swarm resumes its waiting steps");
  assert.equal(L.retryable(view("failed", [step("a", "wait")])), 0, "a waiting step of a failed swarm is not retried");
});
