import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const {
  lastActive,
  rowSince,
  shortAge,
  TIME_SECTIONS,
  timeSection,
  inTimeOrder,
  showsRow,
  rowGlyph,
  rowMeta,
  rowPreview,
  rowLines,
  cutRows,
  nextInList,
  BOOT_ROWS,
  bootDelay,
  quotaPill,
} = await load("/client/logic.ts");

// Local times, so the calendar checks hold in any time zone the tests run in.
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const iso = (ms) => new Date(ms).toISOString();

// 1. Time sections follow the user's calendar, not 24-hour windows.
{
  const now = at(2026, 12, 1, 0, 30); // just past midnight
  assert.equal(timeSection(iso(at(2026, 12, 1, 0, 5)), now), "today");
  assert.equal(timeSection(iso(at(2026, 11, 30, 23, 50)), now), "yesterday", "forty minutes ago, but yesterday");
  assert.equal(timeSection(iso(at(2026, 11, 30, 0, 0)), now), "yesterday");
  assert.equal(timeSection(iso(at(2026, 11, 29, 23, 59)), now), "week");
  assert.equal(timeSection(iso(at(2026, 11, 25, 0, 0)), now), "week", "six days back is still this week");
  assert.equal(timeSection(iso(at(2026, 11, 24, 23, 59)), now), "earlier");
  assert.equal(timeSection(iso(at(2026, 12, 1, 9, 0)), now), "today", "a clock ahead of ours is today");
  assert.equal(timeSection(null, now), "earlier");
  assert.equal(timeSection("not a date", now), "earlier");
  // Over a month boundary.
  assert.equal(timeSection(iso(at(2026, 2, 28, 18)), at(2026, 3, 1, 9)), "yesterday");
  console.log("ok: time sections");
}

// 2. Sections in their own order, whatever order the groups arrived in; titles are t() keys.
{
  assert.deepEqual(TIME_SECTIONS.map((s) => s.title), ["Today", "Yesterday", "This week", "Earlier"]);
  const groups = [{ key: "earlier" }, { key: "today" }, { key: "week" }, { key: "yesterday" }];
  assert.deepEqual(inTimeOrder(groups).map((g) => g.key), ["today", "yesterday", "week", "earlier"]);
  assert.deepEqual(groups.map((g) => g.key), ["earlier", "today", "week", "yesterday"], "the input is left as it was");
  assert.deepEqual(inTimeOrder([{ key: "odd" }, { key: "today" }]).map((g) => g.key), ["today", "odd"]);
  console.log("ok: section order");
}

// 3. A row's time: last prompt first, so reading a thread never moves it; the clock counts the live state.
{
  const ws = { lastPromptAt: "2026-12-01T10:00:00Z", statusEnteredAt: "2026-12-01T11:00:00Z", createdAt: "2026-11-01T00:00:00Z" };
  assert.equal(lastActive(ws), "2026-12-01T10:00:00Z");
  assert.equal(lastActive({ ...ws, lastPromptAt: null }), "2026-12-01T11:00:00Z");
  assert.equal(lastActive({ lastPromptAt: null, statusEnteredAt: null, createdAt: null }), "");
  assert.equal(rowSince({ ...ws, indicator: "running" }), "2026-12-01T11:00:00Z");
  assert.equal(rowSince({ ...ws, indicator: "needs_input" }), "2026-12-01T11:00:00Z");
  assert.equal(rowSince({ ...ws, indicator: "attention" }), "2026-12-01T11:00:00Z");
  assert.equal(rowSince({ ...ws, indicator: "done" }), "2026-12-01T10:00:00Z", "a read thread keeps its prompt time");
  assert.equal(rowSince({ ...ws, indicator: "running", statusEnteredAt: null }), "2026-12-01T10:00:00Z");
  console.log("ok: row times");
}

// 4. Ages in one short unit.
{
  const now = Date.parse("2026-12-01T12:00:00Z");
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.deepEqual(shortAge(ago(20_000), now), { n: 0, unit: "now" });
  assert.deepEqual(shortAge(ago(4 * 60_000), now), { n: 4, unit: "m" });
  assert.deepEqual(shortAge(ago(59 * 60_000 + 59_000), now), { n: 59, unit: "m" });
  assert.deepEqual(shortAge(ago(3 * 3600_000 + 59 * 60_000), now), { n: 3, unit: "h" }, "floored, like Mail");
  assert.deepEqual(shortAge(ago(26 * 3600_000), now), { n: 1, unit: "d" });
  assert.deepEqual(shortAge(ago(6 * 86_400_000), now), { n: 6, unit: "d" });
  assert.deepEqual(shortAge(ago(15 * 86_400_000), now), { n: 2, unit: "w" });
  assert.deepEqual(shortAge(new Date(now + 60_000).toISOString(), now), { n: 0, unit: "now" }, "a time ahead reads as now");
  assert.equal(shortAge(null, now), null);
  assert.equal(shortAge("", now), null);
  console.log("ok: short ages");
}

// 5. The list's own filter.
{
  assert.equal(showsRow("all", { indicator: "done" }), true);
  assert.equal(showsRow("unread", { indicator: "attention" }), true);
  assert.equal(showsRow("unread", { indicator: "done" }), false);
  assert.equal(showsRow("unread", { indicator: "needs_input" }), false);
  assert.equal(showsRow("working", { indicator: "running" }), true);
  assert.equal(showsRow("working", { indicator: "attention" }), false);
  console.log("ok: show filter");
}

// 6. One meaning per mark: working first, then snoozed, then failed over waiting.
{
  const g = (o) => rowGlyph({ bucket: "rest", failed: false, unread: false, snoozed: false, ...o });
  assert.equal(g({}), "mark");
  assert.equal(g({ unread: true }), "unread");
  assert.equal(g({ bucket: "needs" }), "needs");
  assert.equal(g({ bucket: "needs", failed: true }), "failed");
  assert.equal(g({ failed: true }), "failed", "an agent in error reads as failed even when the workspace doesn't say so");
  assert.equal(g({ bucket: "running", failed: true }), "working", "running again after a failure");
  assert.equal(g({ bucket: "needs", snoozed: true }), "snoozed");
  assert.equal(g({ bucket: "needs", failed: true, snoozed: true }), "snoozed");
  assert.equal(g({ bucket: "running", snoozed: true }), "working", "a snoozed thread that picked up again");
  assert.equal(g({ bucket: "running", unread: true }), "working");
  console.log("ok: row glyphs");
}

// 7. The meta line: the short reason in amber (red when failed), then the project; none inside its project.
{
  const m = (o) => rowMeta({ glyph: "mark", reason: null, asks: false, project: "serafin-backend", inProject: false, ...o });
  assert.deepEqual(m({ glyph: "needs", reason: "permission" }), { label: "Permission", tone: "wait", project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "needs", reason: "plan" }), { label: "Plan approval", tone: "wait", project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "needs", reason: "question" }), { label: "Question", tone: "wait", project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "needs", asks: true }), { label: "Question", tone: "wait", project: "serafin-backend" }, "ended its turn on a question");
  assert.deepEqual(m({ glyph: "needs", reason: "finished" }), { label: "Needs you", tone: "wait", project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "failed", reason: "error" }), { label: "Failed", tone: "bad", project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "snoozed" }), { label: "Snoozed", tone: "quiet", project: "serafin-backend" });
  assert.deepEqual(m({}), { label: null, tone: null, project: "serafin-backend" });
  assert.deepEqual(m({ glyph: "working" }), { label: null, tone: null, project: "serafin-backend" });
  assert.equal(m({ inProject: true }), null, "a plain row in its project's group is one line");
  assert.deepEqual(m({ glyph: "needs", reason: "plan", inProject: true }), { label: "Plan approval", tone: "wait", project: null });
  assert.equal(m({ project: "  " }), null);
  console.log("ok: row meta");
}

// 8. Previews from what Faro keeps on the agent, one line, cut.
{
  assert.equal(rowPreview({}), null);
  assert.equal(rowPreview({ gist: "   " }), null);
  assert.equal(rowPreview({ gist: "Done.\n\nTests pass." }), "Done. Tests pass.");
  assert.equal(rowPreview({ gist: "Gist", question: "Which one?" }), "Which one?", "the question it ended on comes first");
  assert.equal(rowPreview({ gist: "Gist", failed: "ERR_CONNECTION_REFUSED" }), "ERR_CONNECTION_REFUSED");
  assert.equal(rowPreview({ waiting: "Run npm run migrate" }), "Run npm run migrate");
  assert.equal(rowPreview({ gist: "Gist", waiting: "Run it" }), "Gist");
  const long = rowPreview({ gist: "word ".repeat(100) });
  assert.ok(long.length <= 240 && long.endsWith("…"));
  console.log("ok: previews");
}

// 9. Dense rules: dense hides the preview and pulls the meta line up; no preview text, no preview room.
{
  assert.deepEqual(rowLines(true, "A preview"), { preview: false, metaGap: 1 });
  assert.deepEqual(rowLines(false, "A preview"), { preview: true, metaGap: 5 });
  assert.deepEqual(rowLines(false, null), { preview: false, metaGap: 1 });
  assert.deepEqual(rowLines(false, ""), { preview: false, metaGap: 1 });
  console.log("ok: dense rules");
}

// 10. Long sections: the first few, the open one wherever it is, everything when expanded.
{
  const items = ["a", "b", "c", "d", "e", "f"].map((key) => ({ key }));
  const keyOf = (i) => i.key;
  assert.deepEqual(cutRows(items, 3, { all: false, keyOf, active: null }).shown.map(keyOf), ["a", "b", "c"]);
  assert.equal(cutRows(items, 3, { all: false, keyOf, active: null }).hidden, 3);
  assert.deepEqual(cutRows(items, 3, { all: false, keyOf, active: "f" }).shown.map(keyOf), ["a", "b", "c", "f"]);
  assert.equal(cutRows(items, 3, { all: false, keyOf, active: "f" }).hidden, 2);
  assert.deepEqual(cutRows(items, 3, { all: true, keyOf, active: null }), { shown: items, hidden: 0 });
  assert.deepEqual(cutRows(items, 8, { all: false, keyOf, active: null }).hidden, 0);
  console.log("ok: long sections");
}

// 11. Next waiting: after the open one, wrapping; nothing when it is the only one.
{
  assert.equal(nextInList(["a", "b", "c"], null), "a");
  assert.equal(nextInList(["a", "b", "c"], "a"), "b");
  assert.equal(nextInList(["a", "b", "c"], "c"), "a");
  assert.equal(nextInList(["a", "b", "c"], "zz"), "a", "from a thread that isn't waiting, the first one");
  assert.equal(nextInList(["a"], "a"), null);
  assert.equal(nextInList(["a"], "b"), "a");
  assert.equal(nextInList([], "a"), null);
  console.log("ok: next waiting");
}

// 12. Boot stagger: 60ms in, 26ms apart, nothing past the fold.
{
  assert.equal(bootDelay(0), 60);
  assert.equal(bootDelay(1), 86);
  assert.equal(bootDelay(10), 320);
  assert.equal(bootDelay(BOOT_ROWS - 1), 60 + (BOOT_ROWS - 1) * 26);
  assert.equal(bootDelay(BOOT_ROWS), null);
  assert.equal(bootDelay(-1), null);
  assert.equal(bootDelay(1.5), null);
  console.log("ok: boot stagger");
}

// 13. The quota foot: one pill for one healthy subscription, its tightest window.
{
  const claude = {
    label: "Claude",
    problem: null,
    windows: [
      { remainingPct: 81.4, resetsAt: "2026-12-07T00:00:00Z" },
      { remainingPct: 61.6, resetsAt: "2026-12-01T15:00:00Z" },
    ],
  };
  assert.deepEqual(quotaPill([claude]), { label: "Claude", pct: 62, resetsAt: "2026-12-01T15:00:00Z" });
  assert.deepEqual(quotaPill([{ ...claude, windows: [] }]), { label: "Claude", pct: null, resetsAt: null });
  assert.deepEqual(quotaPill([{ ...claude, windows: [{ remainingPct: null, resetsAt: "x" }] }]), { label: "Claude", pct: null, resetsAt: null });
  assert.equal(quotaPill([{ ...claude, problem: "CLI not found" }]), null);
  assert.deepEqual(quotaPill([claude, { ...claude, label: "Codex (me@example.com)", windows: [{ remainingPct: 12.4, resetsAt: "y" }] }]), { label: "Codex", pct: 12, resetsAt: "y" });
  assert.deepEqual(quotaPill([{ ...claude, problem: "x" }, { ...claude, label: "Gemini", windows: [] }]), { label: "Gemini", pct: null, resetsAt: null });
  assert.equal(quotaPill([]), null);
  console.log("ok: quota pill");
}
