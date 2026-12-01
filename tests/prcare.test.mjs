import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const C = await load("/shared/prcare.ts");
const W = await load("/server/watchpr.ts");
const { faroState } = await load("/server/state.ts");

const HEAD = "a".repeat(40);
const status = (o = {}) => ({
  available: true,
  reason: null,
  pr: { number: 13, url: "https://github.com/acme/app/pull/13", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: HEAD, ...(o.pr ?? {}) },
  checks: { passing: 2, failing: 0, pending: 0, failed: [], ...(o.checks ?? {}) },
  threads: o.threads ?? [],
  watching: null,
  failedChecks: o.failedChecks ?? [],
});

// ── Snapshots and events ──
{
  assert.equal(C.snapOf({ pr: null, checks: { passing: 0, failing: 0, pending: 0, failed: [] }, threads: [] }), null);
  const snap = (o) => C.snapOf(status(o));
  assert.equal(snap({ checks: { pending: 1 } }).checks, "pending");
  assert.equal(snap({ checks: { failing: 1, failed: ["build"] } }).checks, "fail");
  assert.equal(snap({}).checks, "pass");
  assert.equal(snap({ checks: { passing: 0 } }).checks, "none");
  assert.deepEqual(snap({ threads: [{ id: "T1", path: "a.ts", line: 3 }, { path: "b.ts", line: null }] }).threads, ["T1", "b.ts:0"]);

  const opts = { now: 1_000_000, timerMin: 30, timerAt: 1_000_000 };
  // The first look records and says nothing, even on a red PR.
  assert.deepEqual(C.detect(null, snap({ checks: { failing: 1, failed: ["x"] } }), opts), []);
  // Running → red: CI failed, naming the check. Running → green: quiet.
  const running = snap({ checks: { pending: 1 } });
  const red = snap({ checks: { failing: 1, failed: ["build"] } });
  assert.deepEqual(C.detect(running, red, opts), [{ kind: "ci", result: "fail", failed: ["build"] }]);
  assert.deepEqual(C.detect(running, snap({}), opts), [{ kind: "ci", result: "pass", failed: [] }]);
  // Nothing changed: nothing happens.
  assert.deepEqual(C.detect(red, red, opts), []);
  // A new commit that is already green is news (the checks for it finished between looks).
  assert.equal(C.detect(snap({}), snap({ pr: { head: "b".repeat(40) } }), opts)[0].kind, "ci");
  // New unresolved threads are a review event; the same ones are not.
  const t1 = snap({ threads: [{ id: "T1", path: "a.ts", line: 1 }] });
  const t2 = snap({ threads: [{ id: "T1", path: "a.ts", line: 1 }, { id: "T2", path: "b.ts", line: 2 }] });
  assert.deepEqual(C.detect(t1, t2, opts), [{ kind: "review", fresh: ["T2"], decision: null, approved: false }]);
  assert.deepEqual(C.detect(t2, t2, opts), []);
  // Changes requested with no new thread, and an approval.
  assert.deepEqual(C.detect(snap({}), snap({ pr: { review: "CHANGES_REQUESTED" } }), opts), [{ kind: "review", fresh: [], decision: "CHANGES_REQUESTED", approved: false }]);
  assert.deepEqual(C.detect(snap({}), snap({ pr: { review: "APPROVED" } }), opts), [{ kind: "review", fresh: [], decision: "APPROVED", approved: true }]);
  // The timer fires only when due, and says what it saw.
  assert.deepEqual(C.detect(red, red, { ...opts, now: 1_000_000 + 30 * 60_000 }), [{ kind: "timer", what: "failed" }]);
  assert.deepEqual(C.detect(running, running, { ...opts, now: 1_000_000 + 31 * 60_000 }), [{ kind: "timer", what: "running" }]);
  assert.deepEqual(C.detect(snap({}), snap({}), { ...opts, now: 1_000_000 + 31 * 60_000 }), [{ kind: "timer", what: "ready" }]);
  assert.deepEqual(C.detect(snap({ pr: { review: "REVIEW_REQUIRED" } }), snap({ pr: { review: "REVIEW_REQUIRED" } }), { ...opts, now: 1_000_000 + 31 * 60_000 }), [{ kind: "timer", what: "no review" }]);
  assert.deepEqual(C.detect(red, red, { ...opts, timerAt: null, now: 9e12 }), [], "no timer, no event");
  // Merged and closed end it, once.
  assert.deepEqual(C.detect(snap({}), snap({ pr: { state: "MERGED" } }), opts), [{ kind: "merged" }]);
  assert.deepEqual(C.detect(snap({}), snap({ pr: { state: "CLOSED" } }), opts), [{ kind: "closed" }]);
  assert.deepEqual(C.detect(snap({ pr: { state: "MERGED" } }), snap({ pr: { state: "MERGED" } }), opts), []);
  // Good news never wakes; the rest follows its mode.
  assert.equal(C.isQuiet({ kind: "ci", result: "pass", failed: [] }), true);
  assert.equal(C.isQuiet({ kind: "ci", result: "fail", failed: ["x"] }), false);
  assert.equal(C.isQuiet({ kind: "review", fresh: [], decision: "APPROVED", approved: true }), true);
  assert.equal(C.isQuiet({ kind: "timer", what: "ready" }), false);
  assert.equal(C.modeFor({ kind: "ci", result: "fail", failed: [] }, { ci: "context", review: "react", timer: "ignore" }), "context");
  assert.equal(C.modeFor({ kind: "review", fresh: [], decision: null, approved: false }, { ci: "context", review: "react", timer: "ignore" }), "react");
  assert.equal(C.modeFor({ kind: "merged" }, C.DEFAULT_MODES), null);
}

// ── Waiting on… ──
{
  const snap = (o) => C.snapOf(status(o));
  assert.equal(C.waitOn(snap({ checks: { pending: 1 } }), { fixQueued: false }), "checks");
  assert.equal(C.waitOn(snap({ checks: { failing: 1, failed: ["b"] } }), { fixQueued: false }), "you");
  assert.equal(C.waitOn(snap({ checks: { failing: 1, failed: ["b"] } }), { fixQueued: true }), "checks", "a queued fix means it waits on the checks, not on you");
  assert.equal(C.waitOn(snap({ threads: [{ path: "a", line: 1 }] }), { fixQueued: false }), "you");
  assert.equal(C.waitOn(snap({ pr: { review: "REVIEW_REQUIRED" } }), { fixQueued: false }), "review");
  assert.equal(C.waitOn(snap({ pr: { review: "APPROVED" } }), { fixQueued: false }), "ready");
  assert.equal(C.waitOn(snap({}), { fixQueued: false }), "ready", "no review required");
  assert.deepEqual(C.wakesOf({ ci: "react", review: "react", timer: "context" }, "15:30"), ["when CI finishes", "when a review arrives", "at 15:30"]);
  assert.deepEqual(C.wakesOf({ ci: "ignore", review: "react", timer: "ignore" }, "15:30"), ["when a review arrives"]);
  assert.deepEqual(C.wakesOf({ ci: "ignore", review: "ignore", timer: "ignore" }, null), []);
  assert.equal(C.readWait({ [C.PRWAIT_META]: { pr: 13, what: "checks", wakes: ["a", 5], at: "T", turnAt: "U", timerAt: null } }).wakes.length, 1);
  assert.equal(C.readWait({ [C.PRWAIT_META]: { pr: 13, what: "bogus", at: "T" } }), null);
  assert.equal(C.readWait(null), null);
  assert.equal(C.WAIT_TEXT.checks.replace("{n}", 13), "Waiting for checks on #13");
}

// ── The settings are never trusted; merging and archiving need a literal yes ──
{
  const base = { modes: C.DEFAULT_MODES, timerMin: 30, autoMerge: false, archiveOnMerge: false };
  assert.deepEqual(C.cleanCare(null), base);
  assert.deepEqual(C.cleanCare({ modes: { ci: "ignore", review: "bogus" }, timerMin: 7 }).modes, { ci: "ignore", review: "react", timer: "context" });
  assert.equal(C.cleanCare({ timerMin: 7 }).timerMin, 30);
  assert.equal(C.cleanCare({ timerMin: 60 }).timerMin, 60);
  for (const v of ["true", 1, "yes", null, {}]) {
    assert.equal(C.cleanCare({ autoMerge: v }).autoMerge, false, String(v));
    assert.equal(C.cleanCare({ archiveOnMerge: v }).archiveOnMerge, false, String(v));
  }
  assert.equal(C.cleanCare({ autoMerge: true }).autoMerge, true);
  // Leaving a field out keeps what it was; saying false turns it off.
  assert.equal(C.cleanCare({}, { ...base, autoMerge: true }).autoMerge, true);
  assert.equal(C.cleanCare({ autoMerge: false }, { ...base, autoMerge: true }).autoMerge, false);
  // Ready to merge: every condition.
  const ok = C.snapOf(status({ pr: { review: "APPROVED" } }));
  assert.equal(C.readyToMerge(ok), true);
  assert.equal(C.readyToMerge(C.snapOf(status({}))), true, "no review required");
  for (const bad of [
    status({ pr: { review: "APPROVED", draft: true } }),
    status({ pr: { review: "APPROVED", mergeable: "CONFLICTING" } }),
    status({ pr: { review: "REVIEW_REQUIRED" } }),
    status({ pr: { review: "CHANGES_REQUESTED" } }),
    status({ pr: { review: "APPROVED" }, checks: { pending: 1 } }),
    status({ pr: { review: "APPROVED" }, checks: { failing: 1, failed: ["x"] } }),
    status({ pr: { review: "APPROVED" }, checks: { passing: 0 } }),
    status({ pr: { review: "APPROVED" }, threads: [{ path: "a", line: 1 }] }),
    status({ pr: { review: "APPROVED", state: "MERGED" } }),
  ]) assert.equal(C.readyToMerge(C.snapOf(bad)), false);
  assert.equal(C.eventText("ci-failed", { n: 13, what: "build" }), "CI failed on #13: build");
  assert.equal(C.eventText("review-comments", { n: 13, k: 2 }), "2 new review comments on #13");
}

// ── The watch, with fake GitHub and a fake agent ──
function world(over = {}) {
  const w = {
    now: 10_000_000,
    status: status({ checks: { pending: 1 } }),
    agent: { status: "idle", metadata: {} },
    queue: [],
    sent: [],
    cards: [],
    meta: [],
    pushes: [],
    merges: [],
    archived: [],
    mergeError: null,
    mergeResult: { message: "Merged PR #13.", merged: true, anyway: false, held: 0, number: 13 },
    gone: false,
    ...over,
  };
  const deps = {
    status: async () => w.status,
    excerpts: async () => ({ build: "error: x is not exported" }),
    fix: {
      agent: async () => (w.gone ? null : w.agent),
      send: async (_id, text) => void w.sent.push(text),
      queue: {
        read: async () => [...w.queue],
        add: async (_id, text) => void w.queue.push(text),
        remove: async (_id, i) => void w.queue.splice(i, 1),
      },
      setPending: async (_id, v) => void (w.agent.metadata = { ...w.agent.metadata, "faro.prfix": v }),
    },
    append: async (_id, id, kind, data) => void w.cards.push({ id, kind, data }),
    setMeta: async (_id, patch) => {
      w.meta.push(patch);
      w.agent.metadata = { ...w.agent.metadata, ...patch };
    },
    push: async (title, body) => void w.pushes.push([title, body]),
    merge: async (cwd) => {
      w.merges.push(cwd);
      if (w.mergeError) throw new Error(w.mergeError);
      return w.mergeResult;
    },
    archive: async (id) => void w.archived.push(id),
    wakeCap: () => 2,
    now: () => w.now,
    clock: (ms) => `T${ms}`,
  };
  const care = new W.PrCare(() => deps);
  return { w, care };
}
const CWD = "/work/app";
const code = (w) => w.cards.filter((c) => c.kind === "faro-pr-event").map((c) => c.data.code);
const tickIn = async (care, w, ms, opts = {}) => {
  w.now += ms;
  await care.tick({}, { force: true, ...opts });
};

// First look records, writes the wait mark and says nothing.
{
  faroState.set("prCare", {});
  const { w, care } = world();
  const view = await care.start({}, CWD, "A1");
  assert.equal(view.settings.autoMerge, false);
  assert.equal(view.settings.archiveOnMerge, false);
  assert.deepEqual(w.cards, []);
  assert.equal(w.meta.at(-1)["faro.prwait"].what, "checks");
  assert.deepEqual(w.meta.at(-1)["faro.prwait"].wakes, ["when CI finishes", "when a review arrives", `at T${w.now + 30 * 60_000}`]);
  assert.equal(w.merges.length, 0);

  // CI goes red: react wakes the thread with that check's log, and says so in the chat.
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: "CI", url: null }] });
  await tickIn(care, w, 120_000);
  assert.equal(w.sent.length, 1);
  assert.ok(w.sent[0].includes('CI check "build"') && w.sent[0].includes("error: x is not exported"));
  assert.deepEqual(code(w), ["ci-failed"]);
  assert.equal(w.cards[0].data.how, "woke");
  assert.deepEqual(w.cards[0].data.vars, { n: 13, what: "build" });
  // Nothing changed on the next look: no second wake.
  await tickIn(care, w, 120_000);
  assert.equal(w.sent.length, 1);
}

// While the thread works, the fix queues for the end of its turn; a second one becomes "fix both".
{
  faroState.set("prCare", {});
  const { w, care } = world({ agent: { status: "running", metadata: {} } });
  await care.start({}, CWD, "A1");
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  await tickIn(care, w, 120_000);
  assert.equal(w.sent.length, 0, "nothing is sent mid-turn");
  assert.equal(w.queue.length, 1);
  assert.equal(w.cards[0].data.how, "queued");
  // A review lands while the fix still waits: one message for both.
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }], threads: [{ id: "T1", path: "a.ts", line: 4, author: "rev", body: "wrap it" }] });
  await tickIn(care, w, 120_000);
  assert.equal(w.queue.length, 1);
  assert.ok(w.queue[0].startsWith("Fix these 2 problems"));
  assert.deepEqual(code(w), ["ci-failed", "review-comments"]);
  // The thread says it waits on checks (a fix is queued), not on you.
  assert.equal(w.meta.at(-1)["faro.prwait"].what, "checks");
}

// Ignore does nothing at all; As context keeps it for the next turn and says so.
{
  faroState.set("prCare", {});
  let { w, care } = world();
  await care.start({}, CWD, "A1", { modes: { ci: "ignore", review: "ignore", timer: "ignore" } });
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  await tickIn(care, w, 120_000);
  assert.deepEqual([w.sent, w.cards, w.queue], [[], [], []]);
  faroState.set("prCare", {});
  ({ w, care } = world());
  await care.start({}, CWD, "A1", { modes: { ci: "context", review: "react", timer: "ignore" } });
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  await tickIn(care, w, 120_000);
  assert.equal(w.sent.length, 0);
  assert.equal(w.cards[0].data.how, "context");
  const kept = w.agent.metadata["faro.prContext"].items;
  assert.equal(kept.length, 1);
  assert.equal(kept[0].text, "CI failed on #13: build");
}

// Good news leaves a line unless ignored, and never wakes.
{
  faroState.set("prCare", {});
  const { w, care } = world();
  await care.start({}, CWD, "A1");
  w.status = status({});
  await tickIn(care, w, 120_000);
  assert.deepEqual(code(w), ["ci-passed"]);
  assert.equal(w.sent.length, 0);
  w.status = status({ pr: { review: "APPROVED" } });
  await tickIn(care, w, 120_000);
  assert.deepEqual(code(w), ["ci-passed", "approved"]);
}

// A fix that can't work doesn't loop: after the cap it asks you.
{
  faroState.set("prCare", {});
  const { w, care } = world();
  await care.start({}, CWD, "A1");
  const red = (head) => status({ pr: { head }, checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  let n = 0;
  for (; n < 4; n++) {
    w.status = status({ pr: { head: String(n).repeat(40) }, checks: { pending: 1 } });
    await tickIn(care, w, 120_000);
    w.status = red(String(n).repeat(40));
    await tickIn(care, w, 120_000);
  }
  assert.equal(w.sent.length, 2, "two fixes allowed by the cap, then it stops");
  assert.ok(code(w).includes("capped"));
  assert.ok(w.pushes.some(([title]) => /still red/.test(title)));
}

// The timer: a note, and it wakes the thread only for something open on an idle thread.
{
  faroState.set("prCare", {});
  const { w, care } = world({ status: status({ checks: { pending: 1 } }) });
  await care.start({}, CWD, "A1", { modes: { ci: "ignore", review: "ignore", timer: "react" } });
  await tickIn(care, w, 31 * 60_000);
  assert.deepEqual(code(w), ["timer"]);
  assert.equal(w.cards[0].data.how, null);
  assert.equal(w.sent.length, 0);
  w.status = status({ checks: { failing: 1, failed: ["build"] }, failedChecks: [{ name: "build", workflow: null, url: null }] });
  await tickIn(care, w, 31 * 60_000);
  assert.equal(w.sent.length, 1, "something is red and the thread is idle");
}

// Merge when ready: off by default, never called; on, it merges only when everything holds.
{
  faroState.set("prCare", {});
  let { w, care } = world({ status: status({ pr: { review: "APPROVED" } }) });
  await care.start({}, CWD, "A1");
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 0, "the switch is off");
  // Turned on while it is ready: merges at the next look, and leaves the line and a push.
  await care.set({}, CWD, { autoMerge: true });
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 1);
  assert.ok(code(w).includes("merged"));
  assert.ok(w.pushes.some(([title]) => title === "Merged #13"));
  assert.equal(care.view(CWD), null, "nothing left to look after (archive was off)");
  assert.deepEqual(w.archived, []);

  // Not ready (a review is required): never merged.
  faroState.set("prCare", {});
  ({ w, care } = world({ status: status({ pr: { review: "REVIEW_REQUIRED" } }) }));
  await care.start({}, CWD, "A1", { autoMerge: true });
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 0);
  // A thread that is mid-turn is left alone even when ready.
  faroState.set("prCare", {});
  ({ w, care } = world({ status: status({ pr: { review: "APPROVED" } }), agent: { status: "running", metadata: {} } }));
  await care.start({}, CWD, "A1", { autoMerge: true });
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 0);
  // A hold (a skipped test) is said once and tried again later, never forced.
  faroState.set("prCare", {});
  ({ w, care } = world({ status: status({ pr: { review: "APPROVED" } }), mergeError: "Held: 1 skipped test: tests/a.test.ts:2. Unskip and fix it, or keep it skipped with a reason." }));
  await care.start({}, CWD, "A1", { autoMerge: true });
  await tickIn(care, w, 120_000);
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 3, "it tries at the first look and again at each look");
  assert.equal(w.pushes.filter(([t]) => t === "#13 is held").length, 1, "but says it once");
  assert.ok(care.view(CWD).held.startsWith("Held:"));
  assert.equal(care.view(CWD).merged, false);
  // Turning the switch off clears the hold.
  await care.set({}, CWD, { autoMerge: false });
  assert.equal(care.view(CWD).held, null);
}

// Archive on merge: a grace period, an Undo, then archive. Off by default.
{
  faroState.set("prCare", {});
  let { w, care } = world({ status: status({ pr: { review: "APPROVED" } }) });
  await care.start({}, CWD, "A1", { archiveOnMerge: true });
  await care.set({}, CWD, { autoMerge: true });
  await tickIn(care, w, 120_000);
  assert.equal(w.merges.length, 1);
  assert.equal(w.archived.length, 0, "not at once");
  assert.ok(code(w).includes("archive-soon"));
  const v = care.view(CWD);
  assert.equal(v.merged, true);
  assert.ok(v.archiveAt);
  // Before the grace period ends: still there.
  await tickIn(care, w, 30_000);
  assert.deepEqual(w.archived, []);
  // After it: archived, once, and forgotten.
  await tickIn(care, w, 40_000);
  assert.deepEqual(w.archived, ["A1"]);
  assert.equal(care.view(CWD), null);

  // Undo during the grace period: the thread stays.
  faroState.set("prCare", {});
  ({ w, care } = world({ status: status({ pr: { review: "APPROVED" } }) }));
  await care.start({}, CWD, "A1", { archiveOnMerge: true });
  await care.set({}, CWD, { autoMerge: true });
  await tickIn(care, w, 120_000);
  assert.equal(care.cancelArchive(CWD), true);
  await tickIn(care, w, 5 * 60_000);
  assert.deepEqual(w.archived, []);
  assert.equal(care.cancelArchive(CWD), false);
  // Merged by hand while looked after: the merge is seen, and archive only if that switch was on.
  faroState.set("prCare", {});
  ({ w, care } = world({ status: status({ checks: { pending: 1 } }) }));
  await care.start({}, CWD, "A1");
  w.status = status({ pr: { state: "MERGED" } });
  await tickIn(care, w, 120_000);
  assert.ok(code(w).includes("merged"));
  assert.equal(care.view(CWD), null);
  assert.deepEqual(w.archived, []);
}

// Closed PR, a vanished thread, stopping, and the banner after a turn.
{
  faroState.set("prCare", {});
  let { w, care } = world();
  await care.start({}, CWD, "A1");
  w.status = status({ pr: { state: "CLOSED" } });
  await tickIn(care, w, 120_000);
  assert.ok(code(w).includes("closed"));
  assert.equal(care.view(CWD), null);
  assert.equal(w.meta.at(-1)["faro.prwait"], null);

  faroState.set("prCare", {});
  ({ w, care } = world());
  await care.start({}, CWD, "A1");
  w.gone = true;
  await tickIn(care, w, 120_000);
  assert.equal(care.view(CWD), null);
  assert.ok(w.pushes.some(([t]) => /Stopped looking/.test(t)));

  faroState.set("prCare", {});
  ({ w, care } = world());
  await care.start({}, CWD, "A1");
  assert.equal(await care.stop({}, CWD), true);
  assert.equal(w.meta.at(-1)["faro.prwait"], null);
  assert.equal(await care.stop({}, CWD), false);

  // A turn ends on a looked-after thread: the banner goes in the chat, once per turn, with the wait mark.
  faroState.set("prCare", {});
  ({ w, care } = world());
  await care.start({}, CWD, "A1");
  w.cards.length = 0;
  await care.afterTurn({}, { id: "A1", cwd: CWD });
  assert.equal(w.cards.length, 1);
  assert.equal(w.cards[0].kind, "faro-prwait");
  assert.equal(w.cards[0].data.pr, 13);
  assert.equal(w.meta.at(-1)["faro.prwait"].turnAt, w.cards[0].data.turnAt);
  // Another agent in the folder, or a folder nobody looks after: nothing.
  w.cards.length = 0;
  await care.afterTurn({}, { id: "other", cwd: CWD });
  await care.afterTurn({}, { id: "A1", cwd: "/elsewhere" });
  assert.equal(w.cards.length, 0);
  // Two looks inside the gap read GitHub once.
  let reads = 0;
  const probe = world();
  probe.w.status = status({ checks: { pending: 1 } });
  faroState.set("prCare", {});
  await probe.care.start({}, CWD, "A1");
  const original = probe.w.status;
  Object.defineProperty(probe.w, "status", { get: () => (reads++, original) });
  await probe.care.tick({}, {});
  await probe.care.tick({}, {});
  assert.equal(reads, 0, "a look inside the gap reads nothing");
}
faroState.set("prCare", {});
console.log("prcare: all passed");
