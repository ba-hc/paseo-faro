// 2.0 thread lifecycle: the phase of a thread from its agents, the last-seen store behind Unread, and
// the five-second hold that gives Archive its Undo. All pure (client/lifecycle.ts), no React.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const L = await import(pathToFileURL(join(root, "client/lifecycle.ts")).href);

/** An agent's facts; `status` is what `agentView(a).status` says. */
const facts = (status, over = {}) => ({
  view: { status, waiting: over.waiting ?? null, recap: over.recap ?? null },
  at: over.at ?? 1_000,
  seenAt: over.seenAt ?? null,
  topLevel: over.topLevel ?? true,
});

// ── The phase of one agent ───────────────────────────────────────────────────────────────────

test("a wait, an error and a running turn are the daemon's word: seen never hides them", () => {
  assert.equal(L.phaseOf(facts("needs", { seenAt: 9_999 })), "needs");
  assert.equal(L.phaseOf(facts("failed", { seenAt: 9_999 })), "failed");
  assert.equal(L.phaseOf(facts("running", { seenAt: 9_999 })), "working");
});

test("finished and flagged is Unread until something you opened has caught up with it", () => {
  assert.equal(L.phaseOf(facts("unread")), "unread", "never opened on this device: the daemon's flag decides");
  assert.equal(L.phaseOf(facts("unread", { at: 2_000, seenAt: 1_000 })), "unread", "it finished after you last looked");
  assert.equal(L.phaseOf(facts("unread", { at: 2_000, seenAt: 2_000 })), "settled", "opened at its latest activity");
  assert.equal(L.phaseOf(facts("unread", { at: 2_000, seenAt: 5_000 })), "settled");
  assert.equal(L.phaseOf(facts("unread", { at: 0, seenAt: 0 })), "settled", "an agent with no timestamp is settled once opened");
});

test("read and idle is Settled; the daemon clearing its flag settles it everywhere", () => {
  assert.equal(L.phaseOf(facts("idle")), "settled");
  assert.equal(L.phaseOf(facts("idle", { at: 2_000, seenAt: 1_000 })), "settled", "activity after your last look is not news once the daemon says it is read");
});

test("a helper under a lead finishing is not news", () => {
  assert.equal(L.phaseOf(facts("unread", { topLevel: false })), "settled");
  assert.equal(L.phaseOf(facts("needs", { topLevel: false })), "needs", "but a helper that waits on you still does");
  assert.equal(L.phaseOf(facts("failed", { topLevel: false })), "failed");
});

test("phases rank needs > failed > working > unread > settled", () => {
  const order = ["needs", "failed", "working", "unread", "settled"];
  for (let i = 0; i < order.length - 1; i++) assert.ok(L.phaseRank(order[i]) > L.phaseRank(order[i + 1]), `${order[i]} over ${order[i + 1]}`);
});

test("comparePhase puts the most pressing agent first, then the most recent", () => {
  const list = [facts("idle", { at: 9 }), facts("running", { at: 1 }), facts("needs", { at: 2 }), facts("unread", { at: 3 }), facts("needs", { at: 8 })];
  list.sort(L.comparePhase);
  assert.deepEqual(
    list.map((f) => [f.view.status, f.at]),
    [["needs", 8], ["needs", 2], ["running", 1], ["unread", 3], ["idle", 9]],
  );
});

// ── What waits on you ────────────────────────────────────────────────────────────────────────

test("askOf: the command, else the request's title, else the question, on one line", () => {
  assert.deepEqual(L.askOf({ waiting: { kind: "permission", title: "Bash", command: "npm  test\n--silent" }, recap: null }), { kind: "permission", text: "npm test --silent" });
  assert.deepEqual(L.askOf({ waiting: { kind: "plan", title: "Ship the fix" }, recap: { question: "Ready?" } }), { kind: "plan", text: "Ship the fix" });
  assert.deepEqual(L.askOf({ waiting: { kind: "question" }, recap: { question: "  Which\ndatabase? " } }), { kind: "question", text: "Which database?" });
  assert.deepEqual(L.askOf({ waiting: { kind: "permission" }, recap: null }), { kind: "permission", text: null });
});

test("askOf: with no mirrored wait, a recap question asks; a bare flag is a permission with no text", () => {
  assert.deepEqual(L.askOf({ waiting: null, recap: { question: "Use Postgres?" } }), { kind: "question", text: "Use Postgres?" });
  assert.deepEqual(L.askOf({ waiting: null, recap: { question: "   " } }), { kind: "permission", text: null });
  assert.deepEqual(L.askOf({ waiting: null, recap: null }), { kind: "permission", text: null });
});

// ── A thread: its agents and the workspace indicator ─────────────────────────────────────────

test("threadOf: the most pressing agent speaks for the thread, and a needs row carries its question", () => {
  const t = L.threadOf("running", [facts("idle"), facts("needs", { waiting: { kind: "permission", command: "rm -rf build" } })]);
  assert.equal(t.phase, "needs");
  assert.deepEqual(t.ask, { kind: "permission", text: "rm -rf build" });
  assert.equal(L.threadOf("done", [facts("running"), facts("unread")]).phase, "working");
  assert.equal(L.threadOf("done", [facts("unread"), facts("idle")]).phase, "unread");
  assert.equal(L.threadOf("done", [facts("idle")]).phase, "settled");
});

test("threadOf: only a needs thread has an ask", () => {
  for (const status of ["failed", "running", "unread", "idle"]) assert.equal(L.threadOf("done", [facts(status)]).ask, null, status);
});

test("threadOf: a live workspace indicator wins over agents that look quiet", () => {
  assert.deepEqual(L.threadOf("needs_input", [facts("idle")]), { phase: "needs", ask: { kind: "permission", text: null } });
  assert.equal(L.threadOf("failed", [facts("idle")]).phase, "failed");
  assert.equal(L.threadOf("running", [facts("unread")]).phase, "working");
  assert.equal(L.threadOf("needs_input", []).phase, "needs", "no agent in client state yet");
});

test("threadOf: 'attention' alone is Unread only when no agent can say whether you read it", () => {
  assert.equal(L.threadOf("attention", []).phase, "unread");
  assert.equal(L.threadOf("attention", [facts("unread", { at: 2_000, seenAt: 2_000 })]).phase, "settled", "you opened it here: settled, whatever the roll-up says");
  assert.equal(L.threadOf("attention", [facts("idle")]).phase, "settled");
  assert.equal(L.threadOf(null, []).phase, "settled");
  assert.equal(L.threadOf(undefined, []).phase, "settled");
  assert.equal(L.threadOf("done", []).phase, "settled");
});

test("activityOf reads the latest of the agent's two stamps and never NaN", () => {
  assert.equal(L.activityOf({ lastActivityAt: "2026-01-01T00:00:00.000Z", updatedAt: "2025-01-01T00:00:00.000Z" }), Date.parse("2026-01-01T00:00:00.000Z"));
  assert.equal(L.activityOf({ lastActivityAt: "", updatedAt: "2025-01-01T00:00:00.000Z" }), Date.parse("2025-01-01T00:00:00.000Z"));
  assert.equal(L.activityOf({ lastActivityAt: "nope", updatedAt: "" }), 0);
  assert.equal(L.activityOf({}), 0);
});

// ── Last seen ────────────────────────────────────────────────────────────────────────────────

/** The part of localStorage the store uses, over a Map. */
function fakeStorage(entries = {}) {
  const m = new Map(Object.entries(entries));
  return {
    m,
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

test("seen: marks per agent under the faro.seen. prefix and never moves backwards", () => {
  const storage = fakeStorage();
  const s = L.createSeenStore(storage);
  assert.equal(L.SEEN_PREFIX, "faro.seen.");
  assert.equal(s.get("host:a1"), null);
  assert.equal(s.mark("host:a1", 500), true);
  assert.equal(s.get("host:a1"), 500);
  assert.equal(storage.getItem("faro.seen.host:a1"), "500");
  assert.equal(s.mark("host:a1", 400), false, "older activity changes nothing");
  assert.equal(s.mark("host:a1", 500), false, "the same activity changes nothing");
  assert.equal(s.mark("host:a1", 900), true);
  assert.equal(s.get("host:a1"), 900);
  assert.equal(s.get("host:a2"), null, "another agent is untouched");
});

test("seen: rejects a timestamp that is not a finite, non-negative number", () => {
  const s = L.createSeenStore(fakeStorage());
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) assert.equal(s.mark("a", bad), false);
  assert.equal(s.get("a"), null);
  assert.equal(s.mark("a", 0), true, "zero is a real stamp (an agent that never reported one)");
  assert.equal(s.get("a"), 0);
});

test("seen: a new store over the same storage reads what an earlier one wrote", () => {
  const storage = fakeStorage();
  L.createSeenStore(storage).mark("agent", 1234);
  const later = L.createSeenStore(storage);
  assert.equal(later.get("agent"), 1234);
  assert.equal(later.mark("agent", 1000), false, "still never backwards after a reload");
  assert.equal(L.createSeenStore(fakeStorage({ "faro.seen.agent": "not a number" })).get("agent"), null, "a damaged entry reads as never seen");
});

test("seen: version moves and listeners fire on a change, not on a no-op, and unsubscribe", () => {
  const s = L.createSeenStore(fakeStorage());
  let calls = 0;
  const off = s.subscribe(() => calls++);
  const v0 = s.version();
  s.mark("a", 10);
  assert.equal(calls, 1);
  assert.equal(s.version(), v0 + 1);
  s.mark("a", 10);
  s.mark("a", 5);
  assert.equal(calls, 1, "a no-op notifies nobody");
  assert.equal(s.version(), v0 + 1);
  off();
  s.mark("a", 11);
  assert.equal(calls, 1);
  assert.equal(s.version(), v0 + 2);
});

test("seen: with no storage, or storage that throws, it still works in memory", () => {
  const none = L.createSeenStore(null);
  assert.equal(none.mark("a", 7), true);
  assert.equal(none.get("a"), 7);
  const broken = {
    length: 0,
    key: () => null,
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  const s = L.createSeenStore(broken);
  assert.equal(s.get("a"), null);
  assert.equal(s.mark("a", 3), true);
  assert.equal(s.get("a"), 3);
});

test("seen: past SEEN_MAX the oldest entries go, once, and other keys stay", () => {
  const entries = { "faro.lang": "es", "faro.sidebar.folded.v2": "[]" };
  for (let i = 0; i < L.SEEN_MAX + 20; i++) entries[`faro.seen.old${i}`] = String(i + 1);
  const storage = fakeStorage(entries);
  const s = L.createSeenStore(storage);
  s.mark("fresh", 1_000_000);
  const seenKeys = [...storage.m.keys()].filter((k) => k.startsWith("faro.seen."));
  assert.ok(seenKeys.length <= L.SEEN_MAX, `${seenKeys.length} kept`);
  assert.ok(seenKeys.includes("faro.seen.fresh"), "the one just written stays");
  assert.ok(!seenKeys.includes("faro.seen.old0"), "the oldest went");
  assert.ok(seenKeys.includes(`faro.seen.old${L.SEEN_MAX + 19}`), "the newest stayed");
  assert.equal(storage.getItem("faro.lang"), "es", "keys that are not ours are never touched");
  assert.equal(storage.getItem("faro.sidebar.folded.v2"), "[]");
  const before = storage.m.size;
  s.mark("fresher", 2_000_000);
  assert.equal(storage.m.size, before + 1, "one pass per load: the next mark only adds");
});

// ── Archive with an Undo ─────────────────────────────────────────────────────────────────────

/** Timers a test steps by hand. */
function fakeTimers() {
  let next = 1;
  const live = new Map();
  return {
    live,
    set: (fn, ms) => {
      const id = next++;
      live.set(id, { fn, ms });
      return id;
    },
    clear: (id) => void live.delete(id),
    fire: () => {
      for (const [id, t] of [...live]) {
        live.delete(id);
        t.fn();
      }
    },
  };
}

test("holdThenRun: the action runs after the hold, once", () => {
  const timers = fakeTimers();
  let ran = 0;
  const h = L.holdThenRun(() => ran++, 5_000, timers);
  assert.equal(L.UNDO_MS, 5_000);
  assert.equal(h.isPending(), false);
  assert.equal(h.start(), true);
  assert.equal(h.isPending(), true);
  assert.equal([...timers.live.values()][0].ms, 5_000);
  assert.equal(ran, 0, "nothing runs while it holds");
  assert.equal(h.start(), false, "a second press while holding starts nothing");
  assert.equal(timers.live.size, 1);
  timers.fire();
  assert.equal(ran, 1);
  assert.equal(h.isPending(), false);
  assert.equal(timers.live.size, 0);
});

test("holdThenRun: Undo cancels it and clears the timer; it can be started again", () => {
  const timers = fakeTimers();
  let ran = 0;
  const h = L.holdThenRun(() => ran++, 5_000, timers);
  h.start();
  assert.equal(h.cancel(), true);
  assert.equal(timers.live.size, 0, "no timer left behind");
  assert.equal(h.isPending(), false);
  timers.fire();
  assert.equal(ran, 0, "an undone archive never happens");
  assert.equal(h.cancel(), false, "nothing to undo twice");
  assert.equal(h.start(), true, "archiving again starts a fresh hold");
  timers.fire();
  assert.equal(ran, 1);
});

test("holdThenRun: flush (the row went away) runs it now, clears the timer and cannot run twice", () => {
  const timers = fakeTimers();
  let ran = 0;
  const h = L.holdThenRun(() => ran++, 5_000, timers);
  assert.equal(h.flush(), false, "nothing pending: an unmount does nothing");
  assert.equal(ran, 0);
  h.start();
  assert.equal(h.flush(), true);
  assert.equal(ran, 1);
  assert.equal(timers.live.size, 0, "the timer is cleared on unmount");
  timers.fire();
  assert.equal(h.flush(), false);
  assert.equal(ran, 1, "neither a late timer nor a second unmount runs it again");
});

test("holdThenRun: after Undo an unmount archives nothing", () => {
  const timers = fakeTimers();
  let ran = 0;
  const h = L.holdThenRun(() => ran++, 5_000, timers);
  h.start();
  h.cancel();
  h.flush();
  assert.equal(ran, 0);
});

test("holdThenRun: with the real timers it fires after the delay and its handle is released", async () => {
  let ran = 0;
  const h = L.holdThenRun(() => ran++, 15);
  h.start();
  assert.equal(ran, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ran, 1);
  const g = L.holdThenRun(() => ran++, 15);
  g.start();
  g.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ran, 1, "a cancelled real timer never fires");
});
