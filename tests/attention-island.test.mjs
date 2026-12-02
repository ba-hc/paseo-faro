// 1.12 B: the status island (6.1 to 6.4), the review load (8.1) and "Since you looked" (8.2a).
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const isle = await load("/client/island-state.ts");
const rv = await load("/client/load-state.ts");

// ── 6.1 The summary ───────────────────────────────────────────────────────────────────────────

const text = (parts) => parts.map((p) => (p.vars ? p.text.replace(/\{(\w+)\}/g, (_, k) => p.vars[k]) : p.text)).join(" · ");

test("the summary says what needs you and what works, or that all is quiet", () => {
  assert.equal(text(isle.summaryParts({ needs: 2, working: 1, reviewLines: 0 })), "2 need you · 1 working");
  assert.equal(text(isle.summaryParts({ needs: 1, working: 0, reviewLines: 0 })), "1 needs you");
  assert.equal(text(isle.summaryParts({ needs: 0, working: 3, reviewLines: 0 })), "3 working");
  assert.equal(text(isle.summaryParts({ needs: 0, working: 0, reviewLines: 0 })), "All quiet");
});

test("the review load rides on the summary, with its numbers grouped", () => {
  const parts = isle.summaryParts({ needs: 2, working: 1, reviewLines: 1240 }, (n) => rv.groupDigits(n));
  assert.equal(text(parts), "2 need you · 1 working · 1,240 lines to review");
  assert.equal(text(isle.summaryParts({ needs: 0, working: 0, reviewLines: 80 })), "All quiet · 80 lines to review");
});

test("the glyph follows what leads: a failure red, a question amber, work, then calm", () => {
  assert.equal(isle.summaryGlyph({ needs: 2, failedFirst: true, working: 1 }), "bad");
  assert.equal(isle.summaryGlyph({ needs: 2, failedFirst: false, working: 1 }), "wait");
  assert.equal(isle.summaryGlyph({ needs: 0, failedFirst: false, working: 4 }), "run");
  assert.equal(isle.summaryGlyph({ needs: 0, failedFirst: false, working: 0 }), "calm");
});

// ── 6.4 Whether it shows ──────────────────────────────────────────────────────────────────────

test("Always shows, When needed shows only while something needs you, Off never", () => {
  const base = { present: true, needs: 0, event: false };
  assert.equal(isle.islandShows({ ...base, mode: "always" }), true);
  assert.equal(isle.islandShows({ ...base, mode: "needed" }), false, "quiet day");
  assert.equal(isle.islandShows({ ...base, mode: "needed", needs: 1 }), true);
  assert.equal(isle.islandShows({ ...base, mode: "off", needs: 5, event: true }), false);
});

test("it is hidden where there is no workspace header, and an event brings it up", () => {
  assert.equal(isle.islandShows({ mode: "always", present: false, needs: 3, event: true }), false, "Mission, Home and the inbox");
  assert.equal(isle.islandShows({ mode: "needed", present: true, needs: 0, event: true }), true, "an event on a quiet day");
});

test("events go to the island only where it would be seen; otherwise the toast speaks", () => {
  assert.equal(isle.takesEvents({ mode: "always", present: true }), true);
  assert.equal(isle.takesEvents({ mode: "needed", present: true }), true);
  assert.equal(isle.takesEvents({ mode: "off", present: true }), false);
  assert.equal(isle.takesEvents({ mode: "always", present: false }), false, "no header, so a toast");
});

// ── 6.3 Events, one at a time ─────────────────────────────────────────────────────────────────

const ev = (id, kind = "ask", extra = {}) => ({ id, kind, title: `t-${id}`, ...extra });

test("the first event goes on show and the rest wait behind it", () => {
  let q = isle.enqueue(isle.EMPTY, ev("1"));
  assert.equal(q.current.id, "1");
  q = isle.enqueue(q, ev("2"));
  q = isle.enqueue(q, ev("3", "ask"));
  assert.equal(q.current.id, "1");
  assert.deepEqual(q.waiting.map((e) => e.id), ["2", "3"]);
  assert.equal(isle.behind(q), 2, "+2");
  q = isle.advance(q);
  assert.equal(q.current.id, "2");
  assert.equal(isle.behind(q), 1);
  q = isle.advance(isle.advance(q));
  assert.equal(q.current, null);
  assert.equal(isle.behind(q), null);
});

test("the same event twice is one", () => {
  let q = isle.enqueue(isle.EMPTY, ev("1"));
  q = isle.enqueue(q, ev("1"));
  q = isle.enqueue(q, ev("2"));
  q = isle.enqueue(q, ev("2"));
  assert.equal(q.waiting.length, 1);
});

test("three finishes waiting merge into one line", () => {
  let q = isle.enqueue(isle.EMPTY, ev("0", "ask"));
  q = isle.enqueue(q, ev("a", "done", { body: "Faro 1.10" }));
  q = isle.enqueue(q, ev("b", "done", { body: "Docs site" }));
  assert.equal(q.waiting.length, 2, "two finishes stay as they are");
  q = isle.enqueue(q, ev("c", "done", { body: "Auth tests" }));
  assert.equal(q.waiting.length, 1);
  const merged = q.waiting[0];
  assert.equal(merged.kind, "done");
  assert.equal(merged.title, "{n} threads finished");
  assert.equal(merged.count, 3);
  assert.equal(merged.body, "Faro 1.10 · Docs site · Auth tests");
});

test("a merge leaves questions where they were", () => {
  const waiting = [ev("q1", "ask"), ev("a", "done"), ev("b", "done"), ev("c", "done")];
  const out = isle.mergeDone(waiting);
  assert.deepEqual(out.map((e) => e.kind), ["ask", "done"]);
  assert.equal(out[0].id, "q1");
  // Merged lines keep counting: a merge of a merge is the whole.
  const again = isle.mergeDone([out[1], ev("d", "done"), ev("e", "done")]);
  assert.equal(again[0].count, 5);
});

test("hovering holds the event on show, and an event stays no longer than nine seconds", () => {
  const q = isle.enqueue(isle.EMPTY, ev("1"));
  const held = isle.hold(q, true);
  assert.equal(held.held, true);
  assert.equal(isle.hold(held, true), held, "no change, same object");
  assert.equal(isle.advance(held).held, false, "the next one starts free");
  assert.equal(isle.dwell(ev("1")), 5_200);
  assert.equal(isle.dwell(ev("1", "ask", { ttl: 2_400 })), 2_400);
  assert.equal(isle.dwell(ev("1", "ask", { ttl: 60_000 })), 9_000);
});

test("an event's title is clipped to sit in a header", () => {
  assert.equal(isle.clip("Faro 1.10 finished"), "Faro 1.10 finished");
  assert.equal(isle.clip("  spaced \n out  "), "spaced out");
  const long = "x".repeat(60);
  assert.equal(isle.clip(long).length, 34);
  assert.ok(isle.clip(long).endsWith("…"));
});

// ── 8.1 Review load ───────────────────────────────────────────────────────────────────────────

test("a thread owes its additions and deletions, none once reviewed at the same stat", () => {
  const stat = { additions: 120, deletions: 30 };
  assert.equal(rv.linesOwed(stat, null), 150);
  assert.equal(rv.linesOwed(null, null), 0);
  assert.equal(rv.linesOwed({ additions: 0, deletions: 0 }, null), 0);
  const reviewed = { key: rv.statKey(stat), at: "2026-12-01T10:00:00Z" };
  assert.equal(rv.linesOwed(stat, reviewed), 0, "Done reviewing");
  assert.equal(rv.linesOwed({ additions: 121, deletions: 30 }, reviewed), 151, "new changes put it back");
});

test("the reviewed mark is read back only in its own shape", () => {
  assert.deepEqual(rv.readReviewed({ "faro.reviewed": { key: "1:2", at: "t" } }), { key: "1:2", at: "t" });
  assert.equal(rv.readReviewed({ "faro.reviewed": { key: 1 } }), null);
  assert.equal(rv.readReviewed({}), null);
  assert.equal(rv.readReviewed(null), null);
});

test("the queue lists what is owed, the oldest first", () => {
  const t = (id, lines, since) => ({ id, workspaceKey: `ws-${id}`, title: id, lines, since });
  const out = rv.loadOf([t("new", 300, "2026-12-01T11:00:00Z"), t("none", 0, "2026-12-01T08:00:00Z"), t("old", 700, "2026-11-30T09:00:00Z"), t("mid", 240, "2026-12-01T09:00:00Z")]);
  assert.deepEqual(out.threads.map((x) => x.id), ["old", "mid", "new"]);
  assert.equal(out.lines, 1240);
  assert.deepEqual(rv.loadOf([]), { lines: 0, threads: [] });
});

test("the time to review is 400 lines an hour: minutes in fives, then hours in halves", () => {
  assert.deepEqual(rv.reviewTime(100), { text: "~{n} min", n: 15 });
  assert.deepEqual(rv.reviewTime(20), { text: "~{n} min", n: 5 }, "never under five");
  assert.deepEqual(rv.reviewTime(290), { text: "~{n} min", n: 45 });
  assert.deepEqual(rv.reviewTime(300), { text: "~{n} h", n: 1 }, "three quarters of an hour and up");
  assert.deepEqual(rv.reviewTime(1240), { text: "~{n} h", n: 3 });
  assert.deepEqual(rv.reviewTime(1000), { text: "~{n} h", n: 2.5 });
});

test("numbers are grouped as a person reads them, in either language", () => {
  assert.equal(rv.groupDigits(1240), "1,240");
  assert.equal(rv.groupDigits(1240, "es"), "1.240");
  assert.equal(rv.groupDigits(999), "999");
  assert.equal(rv.groupDigits(1234567), "1,234,567");
  assert.equal(rv.groupDigits(2.5), "2.5");
  assert.equal(rv.groupDigits(2.5, "es"), "2,5");
  assert.equal(rv.answerMinutes(3), 5, "a minute and a half each");
  assert.equal(rv.answerMinutes(0), 1);
});

// ── 8.1b The soft brake on Home ───────────────────────────────────────────────────────────────

test("Home offers to hold a task once you owe 600 lines and are writing one", () => {
  const s = { lines: 640, threshold: 600, typed: true, queueOn: false };
  assert.equal(rv.braking(s), true);
  assert.equal(rv.braking({ ...s, typed: false }), false, "nothing typed, nothing to ask");
  assert.equal(rv.braking({ ...s, typed: false, queueOn: true }), true, "set to wait, it stays");
  assert.equal(rv.braking({ ...s, lines: 599 }), false);
  assert.equal(rv.braking({ ...s, lines: 600 }), true);
  assert.equal(rv.braking({ ...s, threshold: 0 }), false, "off");
});

test("queued tasks are offered once you are under the threshold", () => {
  assert.equal(rv.caughtUp(599, 600), true);
  assert.equal(rv.caughtUp(600, 600), false);
  assert.equal(rv.caughtUp(0, 0), false, "off: never offered, never held");
  assert.equal(rv.BRAKE_LINES, 600);
});

test("the waiting tasks keep their order, their setup, and a cap", () => {
  let q = [];
  q = rv.enqueueTask(q, { id: "1", text: "first", at: "a", setup: { mode: "swarm" } });
  q = rv.enqueueTask(q, { id: "2", text: "second", at: "b" });
  assert.deepEqual(q.map((x) => x.id), ["1", "2"]);
  assert.deepEqual(q[0].setup, { mode: "swarm" });
  q = rv.enqueueTask(q, { id: "1", text: "first again", at: "c" });
  assert.deepEqual(q.map((x) => x.text), ["second", "first again"], "the same id moves to the end");
  assert.deepEqual(rv.dropTask(q, "2").map((x) => x.id), ["1"]);
  let many = [];
  for (let i = 0; i < 20; i++) many = rv.enqueueTask(many, { id: String(i), text: "x", at: "t" });
  assert.equal(many.length, rv.QUEUE_MAX);
  assert.equal(many[0].id, "8", "the oldest drop");
});

// ── 8.2a Since you looked ─────────────────────────────────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const min = (m) => m * 60_000;
const since = (over = {}) =>
  rv.sinceCue({
    looked: { at: NOW - min(42), stat: { additions: 100, deletions: 10 } },
    now: NOW,
    activityAt: new Date(NOW - min(10)).toISOString(),
    stat: { additions: 460, deletions: 10 },
    waits: "Keep the three icon sets?",
    failed: null,
    next: "Run the e2e suite",
    working: false,
    ...over,
  });

test("coming back after five minutes to a thread that moved gives three lines", () => {
  const cue = since();
  assert.equal(cue.away, min(42));
  assert.deepEqual(cue.changed, { add: 360, del: 0 });
  assert.equal(cue.waits, "Keep the three icon sets?");
  assert.equal(cue.next, "Run the e2e suite");
  assert.equal(cue.working, false);
});

test("not away long, never looked before, or nothing moved: no card", () => {
  assert.equal(since({ looked: { at: NOW - min(4), stat: null } }), null, "under five minutes");
  assert.equal(since({ looked: { at: NOW - min(5), stat: null }, activityAt: new Date(NOW - min(1)).toISOString() }) !== null, true, "five minutes sharp");
  assert.equal(since({ looked: null }), null);
  assert.equal(since({ activityAt: new Date(NOW - min(60)).toISOString() }), null, "it was quiet while you were away");
  assert.equal(since({ activityAt: "garbage" }), null);
});

test("what changed is a delta of lines, and only when both stats are known", () => {
  assert.equal(since({ stat: null }).changed, null);
  assert.equal(since({ looked: { at: NOW - min(42), stat: null } }).changed, null);
  assert.equal(since({ stat: { additions: 100, deletions: 10 } }).changed, null, "same stat, nothing to say");
  assert.deepEqual(since({ stat: { additions: 90, deletions: 25 } }).changed, { add: 0, del: 15 }, "a smaller diff is not a negative");
});

test("the time away is said in the unit a person uses", () => {
  assert.deepEqual(rv.awayText(30_000), { text: "under a minute", n: 0 });
  assert.deepEqual(rv.awayText(min(42)), { text: "{n} min", n: 42 });
  assert.deepEqual(rv.awayText(min(180)), { text: "{n} h", n: 3 });
  assert.equal(rv.AWAY_MS, min(5));
});
