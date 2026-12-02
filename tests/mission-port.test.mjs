import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

// mission.tsx and graph.tsx import React Native, which Node can't load. Their pure math sits
// between two marker comments; the test lifts that block out, strips the types and imports it.
async function block(file, start, end) {
  const src = readFileSync(`${root}/${file}`, "utf8");
  const from = src.indexOf(start);
  const to = src.indexOf(end);
  assert.ok(from >= 0 && to > from, `${file}: the pure block is marked`);
  const js = stripTypeScriptTypes(src.slice(from, to), { mode: "strip" });
  return import(`data:text/javascript,${encodeURIComponent(js)}`);
}

const { NEED_MIN, NEED_GAP, WIDE_MIN, gridColumns, gridCell, slashFocuses, boxShows } = await block(
  "client/mission.tsx",
  "// ── Layout math (pure",
  "// ── end of layout math ──",
);
const { climb, flowLinks } = await block("client/graph.tsx", "// ── Tree math (pure", "// ── end of tree math ──");

// 1. "Needs you" fills rows like CSS auto-fill minmax(250px, 1fr) with a 10 px gap.
{
  assert.equal(NEED_MIN, 250);
  assert.equal(NEED_GAP, 10);
  assert.equal(gridColumns(0), 1, "not measured yet: one column");
  assert.equal(gridColumns(-5), 1);
  assert.equal(gridColumns(Number.NaN), 1);
  assert.equal(gridColumns(120), 1, "narrower than one card still shows one");
  assert.equal(gridColumns(250), 1);
  assert.equal(gridColumns(509), 1, "two cards need 250 + 10 + 250");
  assert.equal(gridColumns(510), 2);
  assert.equal(gridColumns(770), 3);
  assert.equal(gridColumns(1400), 5);
  assert.equal(gridColumns(600, 100, 0), 6, "min and gap are parameters");
}

// 2. Each cell's width: the row's width shared out, floored so the last card never wraps.
{
  assert.equal(gridCell(510, 2), 250);
  assert.equal(gridCell(1400, 5), 272);
  for (const w of [250, 333, 511, 777, 1001, 1399.5]) {
    const n = gridColumns(w);
    const cell = gridCell(w, n);
    assert.ok(cell >= NEED_MIN || n === 1, `${w}: cells keep their minimum`);
    assert.ok(cell * n + NEED_GAP * (n - 1) <= w, `${w}: the row fits`);
  }
  assert.equal(gridCell(100, 0), 100, "zero columns reads as one");
  assert.equal(gridCell(5, 3), 0, "never negative");
  assert.ok(WIDE_MIN > NEED_MIN * 2, "the lanes go side by side only with room for two cards");
}

// 3. "/" focuses the search, however the keyboard types it, and only when nothing else wants it.
{
  const key = (over = {}) => ({ key: "/", mod: false, alt: false, typing: false, dialog: false, repeat: false, ...over });
  assert.equal(slashFocuses(key()), true);
  assert.equal(slashFocuses(key({ typing: true })), false, "typing a slash in a field types it");
  assert.equal(slashFocuses(key({ dialog: true })), false, "a dialog on top keeps its keys");
  assert.equal(slashFocuses(key({ mod: true })), false, "Ctrl / and ⌘/ belong to the app");
  assert.equal(slashFocuses(key({ alt: true })), false);
  assert.equal(slashFocuses(key({ repeat: true })), false, "a held key fires once");
  assert.equal(slashFocuses(key({ key: "7" })), false, "Shift+7 counts only when it types a slash");
  assert.equal(slashFocuses(key({ key: "?" })), false);
}

// 4. Mission counts as on screen only while its search field is laid out inside the window.
{
  assert.equal(boxShows({ x: 900, y: 20, w: 200, h: 30 }, 1440, 900), true);
  assert.equal(boxShows(null, 1440, 900), false, "not mounted or not on web");
  assert.equal(boxShows({ x: 0, y: 0, w: 0, h: 0 }, 1440, 900), false, "a hidden screen measures zero");
  assert.equal(boxShows({ x: 1500, y: 20, w: 200, h: 30 }, 1440, 900), false, "off to the right");
  assert.equal(boxShows({ x: -300, y: 20, w: 200, h: 30 }, 1440, 900), false, "off to the left");
  assert.equal(boxShows({ x: 900, y: -60, w: 200, h: 30 }, 1440, 900), false, "scrolled above");
  assert.equal(boxShows({ x: 900, y: 950, w: 200, h: 30 }, 1440, 900), false, "below the fold");
  assert.equal(boxShows({ x: 1300, y: 880, w: 200, h: 30 }, 1440, 900), true, "partly in view counts");
}

// 5. The tree keeps each hit and everything above it; an arena climbs to its judges.
{
  const parents = new Map([
    ["a", "root"],
    ["b", "a"],
    ["c", "b"],
    ["d", "a"],
    ["j1", "root"],
    ["j2", "root"],
    ["s1", "swarm:arena"],
  ]);
  const judges = (id) => (id === "arena" ? ["j1", "j2"] : []);
  assert.deepEqual([...climb(["c"], parents, judges)].sort(), ["a", "b", "c"]);
  assert.deepEqual([...climb(["s1"], parents, judges)].sort(), ["j1", "j2", "s1"]);
  assert.deepEqual([...climb(["c", "d"], parents, judges)].sort(), ["a", "b", "c", "d"]);
  assert.deepEqual([...climb([], parents, judges)], []);
  assert.deepEqual([...climb(["x"], parents, judges)], ["x"], "an id with no parent keeps itself");
  // A loop in bad metadata must not hang the screen.
  const loop = new Map([
    ["p", "q"],
    ["q", "p"],
  ]);
  assert.deepEqual([...climb(["p"], loop, judges)].sort(), ["p", "q"]);
}

// 6. The running light runs down the spine to the last live child, and across to each live one.
{
  assert.deepEqual(flowLinks([]), []);
  assert.deepEqual(
    flowLinks([false, true, false]).map((l) => [l.down, l.across]),
    [
      [true, false],
      [true, true],
      [false, false],
    ],
  );
  assert.deepEqual(
    flowLinks([true, false, false]).map((l) => [l.down, l.across]),
    [
      [true, true],
      [false, false],
      [false, false],
    ],
  );
  assert.ok(flowLinks([false, false]).every((l) => !l.down && !l.across), "nothing live, nothing lit");
}

console.log("mission-port: ok");
