// 1.12 B: the peek and pulse feeds (server/peek.ts): the now line and last three steps from a
// timeline, the stream folded into a phase, and the watcher that costs nothing while nobody listens.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const peek = await load("/server/peek.ts");

const at = (n) => new Date(Date.UTC(2026, 11, 1, 12, 0, n)).toISOString();
const user = (text, t = 0) => ({ timestamp: at(t), item: { type: "user_message", text } });
const call = (detail, status, t, id) => ({ timestamp: at(t), item: { type: "tool_call", status, callId: id ?? `c${t}`, name: "tool", detail } });
const shell = (command, status, t, id) => call({ type: "shell", command }, status, t, id);
const read = (filePath, status, t) => call({ type: "read", filePath }, status, t);
const edit = (filePath, status, t) => call({ type: "edit", filePath }, status, t);

test("a running command is the now line, with how long it has run", () => {
  const out = peek.summarize([user("fix it", 0), read("C:\\work\\app\\client\\ui.tsx", "completed", 5), shell("npm test -- auth", "running", 9, "run-1")]);
  assert.equal(out.phase, "run");
  assert.deepEqual(out.now, { kind: "run", text: "npm test -- auth" });
  assert.equal(out.tool, "npm test -- auth");
  assert.equal(out.toolSince, at(9));
  assert.equal(out.lastOutputAt, at(9));
});

test("the last three steps of this turn, oldest first, with their state", () => {
  const out = peek.summarize([
    user("first ask", 0),
    read("/a/old.ts", "completed", 1),
    user("second ask", 10),
    read("/repo/client/one.ts", "completed", 11),
    edit("/repo/client/two.ts", "completed", 12),
    shell("npm test", "failed", 13),
    edit("/repo/client/three.ts", "running", 14),
  ]);
  assert.deepEqual(
    out.steps.map((s) => [s.kind, s.text, s.state]),
    [
      ["edit", "client/two.ts", "done"],
      ["run", "npm test", "failed"],
      ["edit", "client/three.ts", "running"],
    ],
    "a step from the previous ask is not this turn's",
  );
});

test("paths read as their last two parts, on either kind of slash", () => {
  const out = peek.summarize([user("x"), read("C:\\Users\\me\\proj\\src\\forms\\draft.ts", "completed", 1)]);
  assert.equal(out.steps[0].text, "forms/draft.ts");
});

test("secrets in a command are masked before they leave the daemon", () => {
  const out = peek.summarize([user("x"), shell("curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456' https://x.test", "running", 2)]);
  assert.ok(!/abcdefghijklmnopqrstuvwxyz123456/.test(out.tool), out.tool);
  assert.ok(!/abcdefghijklmnopqrstuvwxyz123456/.test(out.steps[0].text));
  const env = peek.summarize([user("x"), shell("API_KEY=sk-live_aaaaaaaaaaaaaaaaaaaaaaaa node run.js", "completed", 2)]);
  assert.ok(!/sk-live_a{10}/.test(env.steps[0].text));
});

test("a long command is cut to one line", () => {
  const out = peek.summarize([user("x"), shell(`echo ${"word ".repeat(80)}\nsecond line`, "running", 2)]);
  assert.ok(out.tool.length <= 90);
  assert.ok(!out.tool.includes("\n"));
  assert.ok(out.tool.endsWith("…"));
});

test("between steps it is thinking; after text it is writing; a compaction is its own look", () => {
  const thinking = peek.summarize([user("x"), read("/a.ts", "completed", 1)]);
  assert.deepEqual([thinking.phase, thinking.now.kind], ["think", "think"]);
  const reasoning = peek.summarize([user("x"), { timestamp: at(2), item: { type: "reasoning", text: "hmm" } }]);
  assert.deepEqual([reasoning.phase, reasoning.now.kind], ["think", "think"]);
  const writing = peek.summarize([user("x"), { timestamp: at(2), item: { type: "assistant_message", text: "Here is" } }]);
  assert.deepEqual([writing.phase, writing.now.kind], ["think", "write"]);
  const compacting = peek.summarize([user("x"), { timestamp: at(2), item: { type: "compaction", status: "loading" } }]);
  assert.deepEqual([compacting.phase, compacting.now.kind], ["compact", "compact"]);
  const done = peek.summarize([user("x"), { timestamp: at(2), item: { type: "compaction", status: "completed" } }]);
  assert.equal(done.phase, "think");
  const fresh = peek.summarize([user("x", 0)]);
  assert.equal(fresh.now.kind, "start");
});

test("Faro's own cards are not the agent's output", () => {
  const out = peek.summarize([user("x", 0), read("/a.ts", "completed", 5), { timestamp: at(60), item: { type: "plugin", kind: "faro.plan", data: {} } }]);
  assert.equal(out.lastOutputAt, at(5), "a card at 60s doesn't hide a stall");
  assert.equal(out.steps.length, 1);
});

test("nothing in the timeline is idle", () => {
  const out = peek.summarize([]);
  assert.deepEqual(out, { phase: "idle", now: null, tool: null, toolSince: null, lastOutputAt: null, steps: [] });
});

test("a timeline with no ask in view reads from its start", () => {
  const out = peek.summarize([read("/a.ts", "completed", 1), shell("npm run build", "running", 2)]);
  assert.equal(out.steps.length, 2);
  assert.equal(out.now.kind, "run");
});

// ── The pulse ─────────────────────────────────────────────────────────────────────────────────

const run = (events, start = null) => events.reduce((live, [ev, t]) => peek.reduceEvent(live, ev, at(t)), start);
const tc = (status, command, callId = "c1") => ({ type: "timeline", item: { type: "tool_call", status, callId, detail: { type: "shell", command } } });

test("a turn starting is thinking; a tool running is running; a tool ending is thinking again", () => {
  let live = run([[{ type: "turn_started" }, 0]]);
  assert.equal(live.phase, "think");
  assert.equal(live.lastOutputAt, at(0));
  live = peek.reduceEvent(live, tc("running", "npm test"), at(4));
  assert.deepEqual([live.phase, live.tool, live.toolSince], ["run", "npm test", at(4)]);
  // Updates to the same call keep its start.
  live = peek.reduceEvent(live, tc("running", "npm test"), at(40));
  assert.equal(live.toolSince, at(4));
  assert.equal(live.lastOutputAt, at(40));
  live = peek.reduceEvent(live, tc("completed", "npm test"), at(90));
  assert.deepEqual([live.phase, live.tool, live.toolSince], ["think", null, null]);
});

test("a different call restarts the tool clock", () => {
  let live = run([[{ type: "turn_started" }, 0], [tc("running", "a", "c1"), 2]]);
  live = peek.reduceEvent(live, tc("running", "b", "c2"), at(30));
  assert.equal(live.toolSince, at(30));
});

test("compacting, and back", () => {
  let live = run([[{ type: "turn_started" }, 0], [{ type: "timeline", item: { type: "compaction", status: "loading" } }, 3]]);
  assert.equal(live.phase, "compact");
  live = peek.reduceEvent(live, { type: "timeline", item: { type: "compaction", status: "completed" } }, at(9));
  assert.equal(live.phase, "think");
});

test("a turn ending leaves nothing to say, and other events change nothing", () => {
  const live = run([[{ type: "turn_started" }, 0]]);
  for (const type of ["turn_completed", "turn_failed", "turn_canceled"]) assert.equal(peek.reduceEvent(live, { type }, at(5)), null);
  assert.equal(peek.reduceEvent(live, { type: "usage_updated" }, at(5)), live);
  assert.equal(peek.reduceEvent(live, { type: "mode_changed" }, at(5)), live);
});

test("Faro's own cards never reset the stall clock", () => {
  const live = run([[{ type: "turn_started" }, 0]]);
  const same = peek.reduceEvent(live, { type: "timeline", item: { type: "plugin", kind: "x" } }, at(70));
  assert.equal(same, live);
  assert.equal(same.lastOutputAt, at(0));
});

test("reasoning and text keep a running tool's look", () => {
  let live = run([[{ type: "turn_started" }, 0], [tc("running", "npm test"), 2]]);
  live = peek.reduceEvent(live, { type: "timeline", item: { type: "reasoning", text: "hm" } }, at(5));
  assert.equal(live.phase, "run");
  assert.equal(live.tool, "npm test");
  assert.equal(live.lastOutputAt, at(5));
});

test("the wire shape carries the tool and times and nothing else", () => {
  const wire = peek.pulseOf({ phase: "run", tool: "x", toolSince: at(1), callId: "c", lastOutputAt: at(2) });
  assert.deepEqual(wire, { phase: "run", tool: "x", toolSince: at(1), lastOutputAt: at(2) });
});

// A paseo that records its timeline subscriptions.
function fakePaseo() {
  const subs = new Map();
  const log = [];
  return {
    subs,
    log,
    agents: {
      ref(id) {
        return {
          timeline: {
            subscribe(handler) {
              log.push(`sub ${id}`);
              subs.set(id, handler);
              const off = () => {
                log.push(`unsub ${id}`);
                subs.delete(id);
              };
              off.ready = Promise.resolve();
              return off;
            },
          },
        };
      },
    },
  };
}

test("with nobody listening there are no subscriptions at all", () => {
  const paseo = fakePaseo();
  const pulses = new peek.Pulses(() => at(0));
  pulses.turnStarted(paseo, { id: "a" });
  assert.deepEqual(paseo.log, []);
  assert.deepEqual(pulses.snapshot(), {});
});

test("the first listener finds the turns under way, hooks add new ones, and the last one out stops them", async () => {
  const paseo = fakePaseo();
  const pulses = new peek.Pulses(() => at(0));
  const stop = pulses.listen(paseo, async () => ["a", "b"]);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([...paseo.subs.keys()].sort(), ["a", "b"]);
  pulses.turnStarted(paseo, { id: "c" });
  pulses.turnStarted(paseo, { id: "bg", background: true });
  pulses.turnStarted(paseo, { id: "kid", parentAgentId: "a" });
  assert.deepEqual([...paseo.subs.keys()].sort(), ["a", "b", "c"], "helpers and sub-agents are not threads");
  assert.deepEqual(Object.keys(pulses.snapshot()).sort(), ["a", "b", "c"]);

  const second = pulses.listen(paseo, async () => ["a"]);
  stop();
  assert.equal(paseo.subs.size, 3, "another app still listens");
  second();
  assert.equal(paseo.subs.size, 0);
  assert.deepEqual(pulses.snapshot(), {});
});

test("stream events move a watched thread and tell the listener; a turn ending drops it", async () => {
  const paseo = fakePaseo();
  let t = 0;
  const pulses = new peek.Pulses(() => at(t));
  let changes = 0;
  pulses.onChange(() => changes++);
  pulses.listen(paseo, async () => []);
  pulses.turnStarted(paseo, { id: "a" });
  assert.equal(pulses.snapshot().a.phase, "think");
  t = 20;
  paseo.subs.get("a")({ event: { type: "timeline", item: { type: "tool_call", status: "running", callId: "c1", detail: { type: "shell", command: "npm test" } } } });
  assert.equal(pulses.snapshot().a.tool, "npm test");
  assert.equal(pulses.snapshot().a.toolSince, at(20));
  const before = changes;
  paseo.subs.get("a")({ event: { type: "usage_updated" } });
  assert.equal(changes, before, "an event that changes nothing says nothing");
  paseo.subs.get("a")({ event: { type: "turn_completed" } });
  assert.deepEqual(pulses.snapshot(), {});
  assert.equal(paseo.subs.has("a"), false, "its subscription is released");
});

test("a turn that ends through the hook is dropped too", async () => {
  const paseo = fakePaseo();
  const pulses = new peek.Pulses(() => at(0));
  pulses.listen(paseo, async () => []);
  pulses.turnStarted(paseo, { id: "a" });
  pulses.turnEnded("a");
  pulses.turnEnded("a");
  assert.deepEqual(pulses.snapshot(), {});
  assert.deepEqual(paseo.log, ["sub a", "unsub a"], "released once");
});

// ── The peek feed ─────────────────────────────────────────────────────────────────────────────

test("a peek sends its state at once, again when the thread writes, and stops when closed", async () => {
  const entries = [user("go", 0), shell("npm test", "running", 4)];
  let handler = null;
  let unsubs = 0;
  const paseo = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => ({ entries }),
          subscribe(fn) {
            handler = fn;
            return () => unsubs++;
          },
        },
      }),
    },
  };
  const pushed = [];
  const ctl = new AbortController();
  peek.servePeek(paseo, "a", async (s) => void pushed.push(s), ctl.signal, 20);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].now.text, "npm test");
  entries[1].item.status = "completed";
  handler({});
  handler({});
  handler({});
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(pushed.length, 2, "three writes in a row, one more state");
  assert.equal(pushed[1].phase, "think");
  ctl.abort();
  handler({});
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pushed.length, 2, "nothing after it closes");
  assert.equal(unsubs, 1);
});

// ── What the app keeps of it ──────────────────────────────────────────────────────────────────

const store = await load("/client/pulse.ts");
const here = await load("/client/here.ts");
const look = await load("/client/look.ts");

test("a thread's pulse keeps its identity while its values don't change, so a row redraws only for its own thread", () => {
  store.clearPulse();
  const a = { phase: "run", tool: "npm test", toolSince: at(1), lastOutputAt: at(2) };
  const b = { phase: "think", tool: null, toolSince: null, lastOutputAt: at(3) };
  store.setPulse({ a, b });
  const first = store.pulseOf("a");
  assert.deepEqual(first, a);
  let calls = 0;
  // A new snapshot where only b moved.
  store.setPulse({ a: { ...a }, b: { ...b, phase: "compact" } });
  assert.equal(store.pulseOf("a"), first, "a is the same object: its row doesn't redraw");
  assert.equal(store.pulseOf("b").phase, "compact");
  assert.equal(store.pulseOf("missing"), null);
  assert.equal(store.pulseOf(null), null);
  void calls;
  store.clearPulse();
  assert.equal(store.pulseOf("a"), null, "the feed closed: no row guesses");
});

test("where you are is merged, and tells listeners only when it changed", () => {
  here.setHere({ screen: null, workspaceKey: null, agentId: null });
  assert.deepEqual(here.getHere(), { screen: null, workspaceKey: null, agentId: null });
  here.setHere({ workspaceKey: "ws1" });
  here.setHere({ agentId: "a1" });
  assert.deepEqual(here.getHere(), { screen: null, workspaceKey: "ws1", agentId: "a1" });
  const before = here.getHere();
  here.setHere({ workspaceKey: "ws1" });
  assert.equal(here.getHere(), before, "no change, the same object");
  here.setHere({ screen: "inbox" });
  assert.equal(here.getHere().screen, "inbox");
  here.setHere({ screen: null, workspaceKey: null, agentId: null });
});

test("when you last looked at a thread is kept, newest last, and capped", () => {
  assert.equal(look.lookedAt("never"), null);
  look.markLooked("t1", { additions: 5, deletions: 1 }, 1_000);
  assert.deepEqual(look.lookedAt("t1"), { at: 1_000, stat: { additions: 5, deletions: 1 } });
  look.markLooked("t1", null, 2_000);
  assert.deepEqual(look.lookedAt("t1"), { at: 2_000, stat: null });
  for (let i = 0; i < 260; i++) look.markLooked(`bulk-${i}`, null, 3_000 + i);
  assert.equal(look.lookedAt("t1"), null, "the oldest stamps went");
  assert.notEqual(look.lookedAt("bulk-259"), null);
});
