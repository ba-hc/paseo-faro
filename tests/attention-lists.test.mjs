// 1.12 B: the sidebar's list behaviour: hold the list while you read (1.16), the stall line and its
// Nudge (3.8), the sidebar as one Tab stop (4.15), and settle / ignore in the inbox (1.10).
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const hold = await load("/client/hold-list.ts");
const stall = await load("/client/stall.ts");
const roving = await load("/client/roving.ts");
const att = await load("/client/attention.ts");

// ── 1.16 Hold the list ────────────────────────────────────────────────────────────────────────

test("the list is held while the pointer rests on it, unless you just pressed something", () => {
  const base = { enabled: true, hovering: true, pressedAt: 0, now: 10_000 };
  assert.equal(hold.holdsNow(base), true);
  assert.equal(hold.holdsNow({ ...base, enabled: false }), false, "the setting is off");
  assert.equal(hold.holdsNow({ ...base, hovering: false }), false, "the pointer is elsewhere");
  assert.equal(hold.holdsNow({ ...base, pressedAt: 9_000 }), false, "a press lets the new order in");
  assert.equal(hold.holdsNow({ ...base, pressedAt: 8_500 }), true, "and 1.5 s later it holds again");
});

test("while held, the view stays as it was and a pill says the order changed", () => {
  const shape = (v) => v.join(",");
  const first = hold.holdView({ holding: true, held: null, live: ["a", "b", "c"], shape });
  assert.deepEqual(first.view, ["a", "b", "c"]);
  assert.equal(first.waits, false, "nothing differs yet");
  const later = hold.holdView({ holding: true, held: first.held, live: ["b", "a", "c"], shape });
  assert.deepEqual(later.view, ["a", "b", "c"], "the order you were reading stays");
  assert.equal(later.waits, true, "New order waits");
  const grown = hold.holdView({ holding: true, held: first.held, live: ["d", "a", "b", "c"], shape });
  assert.equal(grown.waits, true, "a new thread waits too");
  const back = hold.holdView({ holding: true, held: first.held, live: ["a", "b", "c"], shape });
  assert.equal(back.waits, false, "if it settles back there is nothing to show");
});

test("not held, the live view shows and nothing waits", () => {
  const out = hold.holdView({ holding: false, held: ["old"], live: ["new"], shape: (v) => v.join(",") });
  assert.deepEqual(out, { view: ["new"], held: null, waits: false });
});

test("a list's shape changes when a row comes, goes, moves or changes section", () => {
  const s = (a, b) => hold.shapeOf([["needs", a], ["today", b]]);
  assert.equal(s(["x"], ["y", "z"]), s(["x"], ["y", "z"]));
  assert.notEqual(s(["x"], ["y", "z"]), s(["x"], ["z", "y"]));
  assert.notEqual(s(["x"], ["y", "z"]), s(["x", "y"], ["z"]), "moved into Needs you");
  assert.notEqual(s(["x"], ["y", "z"]), s(["x"], ["y"]));
});

// ── 3.8 Stall ─────────────────────────────────────────────────────────────────────────────────

const at = (secsAgo, now) => new Date(now - secsAgo * 1000).toISOString();
const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const quiet = (over = {}) => ({ working: true, known: true, lastOutputAt: at(0, NOW), tool: null, toolSince: null, backgroundWork: 0, now: NOW, ...over });

test("a working thread with no output for a minute reads as stuck", () => {
  assert.equal(stall.stallOf(quiet({ lastOutputAt: at(59, NOW) })), null);
  assert.deepEqual(stall.stallOf(quiet({ lastOutputAt: at(60, NOW) })), { kind: "stuck", secs: 60 });
  assert.deepEqual(stall.stallOf(quiet({ lastOutputAt: at(125, NOW) })), { kind: "stuck", secs: 125 });
});

test("a long tool is running, not stuck, and a background shell is waiting, not stuck", () => {
  const tool = stall.stallOf(quiet({ lastOutputAt: at(130, NOW), tool: "npm test", toolSince: at(130, NOW) }));
  assert.deepEqual(tool, { kind: "running", text: "npm test", secs: 130 });
  assert.deepEqual(stall.stallOf(quiet({ lastOutputAt: at(300, NOW), backgroundWork: 2 })), { kind: "background", n: 2 });
  // The tool wins over silence: no Nudge for a command that is simply slow.
  assert.equal(stall.stallOf(quiet({ lastOutputAt: at(999, NOW), tool: "pnpm build", toolSince: null }))?.kind, "running");
});

test("nothing is said about a thread that isn't working or that Faro knows nothing about yet", () => {
  assert.equal(stall.stallOf(quiet({ working: false, lastOutputAt: at(500, NOW) })), null);
  assert.equal(stall.stallOf(quiet({ known: false, lastOutputAt: at(500, NOW) })), null, "a row without a pulse never guesses");
  assert.equal(stall.stallOf(quiet({ lastOutputAt: null })), null);
  assert.equal(stall.stallOf(quiet({ lastOutputAt: "not a time" })), null);
});

test("the clock reads minutes and seconds, past an hour too", () => {
  assert.equal(stall.mmss(0), "0:00");
  assert.equal(stall.mmss(65), "1:05");
  assert.equal(stall.mmss(600), "10:00");
  assert.equal(stall.mmss(3725), "62:05");
  assert.equal(stall.mmss(-4), "0:00");
  assert.equal(stall.mmss(7.9), "0:07");
});

test("Nudge is a steer, and a second one waits a minute", () => {
  assert.match(stall.NUDGE_TEXT, /Status\?/);
  assert.equal(stall.canNudge(0, 59_999), false);
  assert.equal(stall.canNudge(0, 60_000), true);
  assert.equal(stall.canNudge(1_000, 30_000), false);
});

// ── 4.15 Roving focus ─────────────────────────────────────────────────────────────────────────

const KEYS = ["s:needs", "ws1", "ws2", "s:t:today", "ws3"];

test("the arrows move one stop and stop at the ends", () => {
  assert.equal(roving.rovingMove(KEYS, "ws1", "ArrowDown"), "ws2");
  assert.equal(roving.rovingMove(KEYS, "ws1", "ArrowUp"), "s:needs");
  assert.equal(roving.rovingMove(KEYS, "s:needs", "ArrowUp"), "s:needs", "no wrap at the top");
  assert.equal(roving.rovingMove(KEYS, "ws3", "ArrowDown"), "ws3", "none at the bottom");
});

test("Home and End jump to the first and last stop", () => {
  assert.equal(roving.rovingMove(KEYS, "ws2", "Home"), "s:needs");
  assert.equal(roving.rovingMove(KEYS, "ws2", "End"), "ws3");
});

test("with no stop yet, down and Home take the first, up and End the last", () => {
  assert.equal(roving.rovingMove(KEYS, null, "ArrowDown"), "s:needs");
  assert.equal(roving.rovingMove(KEYS, null, "ArrowUp"), "ws3");
  assert.equal(roving.rovingMove(KEYS, "gone", "ArrowDown"), "s:needs", "a stop that left the list");
  assert.equal(roving.rovingMove([], "x", "ArrowDown"), null);
});

test("only four keys rove", () => {
  for (const k of ["ArrowDown", "ArrowUp", "Home", "End"]) assert.equal(roving.isRovingKey(k), true);
  for (const k of ["ArrowLeft", "Enter", "Tab", "a", " "]) assert.equal(roving.isRovingKey(k), false);
});

test("Tab lands on the last stop you used, else the open thread, else the first", () => {
  assert.equal(roving.tabStop(KEYS, "ws2", "ws3"), "ws2");
  assert.equal(roving.tabStop(KEYS, "folded", "ws3"), "ws3", "the last stop is gone");
  assert.equal(roving.tabStop(KEYS, null, null), "s:needs");
  assert.equal(roving.tabStop(KEYS, null, "elsewhere"), "s:needs");
  assert.equal(roving.tabStop([], "a", "b"), null);
});

// ── 1.10 Settle and ignore ────────────────────────────────────────────────────────────────────

const agent = (over = {}) => ({
  id: "a1",
  status: "idle",
  attentionReason: "permission",
  lastActivityAt: "2026-12-01T10:00:00.000Z",
  title: "Fix the picker",
  metadata: {},
  ...over,
});
const ask = (id) => ({ "faro.waiting": { kind: "permission", title: "Run npm test", id, at: "2026-12-01T10:00:00.000Z" } });

test("a settled thread stays off the list while what it waits on is the same", () => {
  const a = agent({ metadata: ask("req-1") });
  const mark = att.settledValue("ignore", a, new Date("2026-12-01T10:05:00Z"));
  assert.equal(mark.kind, "ignore");
  assert.equal(mark.at, "2026-12-01T10:05:00.000Z");
  const marked = { ...a, metadata: { ...a.metadata, "faro.settled": mark } };
  assert.equal(att.isSettled(marked), true);
  // Our own metadata write moves the agent's timestamps; that must not bring it back.
  assert.equal(att.isSettled({ ...marked, lastActivityAt: "2026-12-01T10:05:01.000Z" }), true);
});

test("it comes back when it asks again, fails, or starts a new turn", () => {
  const a = agent({ metadata: ask("req-1") });
  const mark = att.settledValue("settle", a);
  const withMark = (over) => agent({ ...over, metadata: { ...(over.metadata ?? ask("req-1")), "faro.settled": mark } });
  assert.equal(att.isSettled(withMark({})), true);
  assert.equal(att.isSettled(withMark({ metadata: ask("req-2") })), false, "another permission");
  assert.equal(att.isSettled(withMark({ status: "running", attentionReason: null })), false, "a new turn");
  assert.equal(att.isSettled(withMark({ status: "error", attentionReason: "error" })), false, "it failed");
  assert.equal(att.isSettled(withMark({ attentionReason: "finished", metadata: {} })), false, "it finished instead");
  assert.equal(att.isSettled(withMark({ metadata: { "faro.failed": { message: "boom", at: "2026-12-01T11:00:00Z" } } })), false, "a failure arrived");
});

test("a question that ends a turn is a new ask when its turn changes", () => {
  const recap = (at) => ({ "faro.recap": { question: "Which one?", at, agentId: "a1", v: 1 } });
  const a = agent({ attentionReason: "finished", metadata: recap("2026-12-01T09:00:00Z") });
  const key = att.stateKey(a);
  assert.equal(att.stateKey(agent({ attentionReason: "finished", metadata: recap("2026-12-01T09:00:00Z") })), key);
  assert.notEqual(att.stateKey(agent({ attentionReason: "finished", metadata: recap("2026-12-01T09:30:00Z") })), key);
});

test("no mark, a mark of another shape, or a stale one never settles", () => {
  assert.equal(att.isSettled(agent()), false);
  assert.equal(att.readSettled({ "faro.settled": "yes" }), null);
  assert.equal(att.readSettled({ "faro.settled": { kind: "other", key: "k", at: "t" } }), null);
  assert.equal(att.readSettled({ "faro.settled": { kind: "ignore", key: 3, at: "t" } }), null);
  assert.deepEqual(att.readSettled({ "faro.settled": { kind: "settle", key: "k", at: "t" } }), { kind: "settle", key: "k", at: "t" });
});

test("a settled item leaves the inbox's list and the snoozed list", () => {
  const open = agent({ metadata: ask("req-1") });
  const settled = agent({ id: "a2", metadata: { ...ask("req-9"), "faro.settled": att.settledValue("ignore", agent({ metadata: ask("req-9") })) } });
  const packed = [open, settled].map((a) => att.unpack(att.pack(a, "ws1")));
  assert.equal(packed[0].x, undefined);
  assert.equal(packed[1].x, true);
  const { open: list } = att.toItems(packed, new Map(), [], {});
  assert.deepEqual(list.map((i) => i.id), ["a1"]);
});
