// 2.0 Home's keyboard "Needs you" queue: where the cursor goes, what a key means on the row under it,
// and which key events are never ours. All pure (client/queue-keys.ts), no React and no DOM.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const Q = await import(pathToFileURL(join(root, "client/queue-keys.ts")).href);

const order = ["a", "b", "c", "d"];
const at = (key, index) => ({ key, index });

// ── The cursor ───────────────────────────────────────────────────────────────────────────────

test("no cursor to begin with: the first move of either kind lands on the first row", () => {
  assert.equal(Q.resolveCursor(order, Q.NO_CURSOR), null);
  assert.deepEqual(Q.stepCursor(order, Q.NO_CURSOR, 1), at("a", 0));
  assert.deepEqual(Q.stepCursor(order, Q.NO_CURSOR, -1), at("a", 0));
});

test("down and up stop at the ends: holding a key never loops round", () => {
  let cur = Q.NO_CURSOR;
  const seen = [];
  for (let i = 0; i < 6; i++) seen.push((cur = Q.stepCursor(order, cur, 1)).key);
  assert.deepEqual(seen, ["a", "b", "c", "d", "d", "d"]);
  for (let i = 0; i < 6; i++) seen.push((cur = Q.stepCursor(order, cur, -1)).key);
  assert.deepEqual(seen.slice(6), ["c", "b", "a", "a", "a", "a"]);
});

test("an empty list has no cursor and no move makes one", () => {
  assert.deepEqual(Q.stepCursor([], at("a", 0), 1), Q.NO_CURSOR);
  assert.equal(Q.resolveCursor([], at("a", 0)), null);
});

test("the cursor follows its agent when rows arrive above it or the order changes", () => {
  assert.equal(Q.resolveCursor(["x", "a", "b", "c"], at("b", 1)), "b", "a new row above: still on b");
  assert.equal(Q.resolveCursor(["c", "b", "a"], at("b", 1)), "b");
  assert.deepEqual(Q.stepCursor(["x", "a", "b", "c"], at("b", 1), 1), at("c", 3), "the step starts from where b is now, not from its old index");
});

test("an agent that leaves the list takes the cursor with it: it never slides to a neighbour", () => {
  assert.equal(Q.resolveCursor(["a", "c", "d"], at("b", 1)), null, "b was archived: c took its place, but c was not chosen");
  assert.equal(Q.resolveCursor(["a", "b"], at("d", 3)), null, "past the end: not the last row either");
  assert.equal(Q.resolveCursor(["a", "b"], at(null, 0)), null, "an index with no key is no cursor");
  assert.equal(Q.resolveCursor(["a", "b", "c"], at("b", 1)), "b", "while its agent is there it stays on it");
});

test("with the cursor's agent gone no key answers anything: a, d, digits and Enter find no row, so none is acted on", () => {
  const list = ["a", "c", "d"]; // b, the row under the cursor, was answered elsewhere
  const row = Q.resolveCursor(list, at("b", 1));
  assert.equal(row, null);
  for (const key of ["a", "d", "1", "2", "Enter", "Escape", "ArrowDown", "ArrowUp"]) assert.equal(Q.keyAction(key, row === null ? null : { kind: "permission", choices: 0 }), null, key);
  assert.deepEqual(Q.keyAction("j", null), { type: "move", by: 1 }, "j and k still start a cursor");
});

test("j or k after the cursor's agent left starts again from the first row, never from the neighbour", () => {
  assert.deepEqual(Q.stepCursor(["a", "c", "d"], at("b", 1), 1), at("a", 0));
  assert.deepEqual(Q.stepCursor(["a", "c", "d"], at("b", 1), -1), at("a", 0));
  assert.deepEqual(Q.stepCursor(["a", "c", "d"], at("d", 2), 1), at("d", 2), "a cursor on a row that is there still steps and stops at the end");
});

test("Escape's no-cursor state resolves to nothing even over a full list", () => {
  assert.equal(Q.resolveCursor(order, Q.NO_CURSOR), null);
  assert.equal(Q.resolveCursor(order, at("b", -1)), null);
});

// ── What a key means ─────────────────────────────────────────────────────────────────────────

const perm = { kind: "permission", choices: 0 };
const ask = (choices) => ({ kind: "question", choices });
const plain = { kind: "plain", choices: 0 };

test("j and k move, with or without a row under the cursor; the arrows move it once it is there", () => {
  for (const row of [null, perm, ask(2), plain]) {
    assert.deepEqual(Q.keyAction("j", row), { type: "move", by: 1 });
    assert.deepEqual(Q.keyAction("k", row), { type: "move", by: -1 });
  }
  for (const row of [perm, ask(2), plain]) {
    assert.deepEqual(Q.keyAction("ArrowDown", row), { type: "move", by: 1 });
    assert.deepEqual(Q.keyAction("ArrowUp", row), { type: "move", by: -1 });
  }
});

test("without a cursor only j and k are ours: the arrows keep scrolling the page, and a, d, digits, Enter and Escape reach it", () => {
  for (const key of ["ArrowDown", "ArrowUp", "a", "d", "1", "9", "Enter", "Escape", "x"]) assert.equal(Q.keyAction(key, null), null, key);
});

test("a permission row answers with a and d, and nothing else", () => {
  assert.deepEqual(Q.keyAction("a", perm), { type: "allow" });
  assert.deepEqual(Q.keyAction("d", perm), { type: "deny" });
  assert.equal(Q.keyAction("1", perm), null, "a permission has no options");
  assert.deepEqual(Q.keyAction("Enter", perm), { type: "open" });
  assert.deepEqual(Q.keyAction("Escape", perm), { type: "clear" });
});

test("a, d and digits never answer on a row that cannot take them", () => {
  for (const row of [plain, ask(3)]) {
    assert.equal(Q.keyAction("a", row), null);
    assert.equal(Q.keyAction("d", row), null);
  }
  assert.equal(Q.keyAction("2", plain), null);
});

test("a question row picks option n with the digit n, only up to the options it shows", () => {
  assert.deepEqual(Q.keyAction("1", ask(3)), { type: "pick", index: 0 });
  assert.deepEqual(Q.keyAction("3", ask(3)), { type: "pick", index: 2 });
  assert.equal(Q.keyAction("4", ask(3)), null, "there is no fourth option");
  assert.equal(Q.keyAction("9", ask(4)), null);
  assert.equal(Q.keyAction("0", ask(4)), null, "0 is no option");
  assert.equal(Q.keyAction("1", ask(0)), null, "a question with no options");
});

test("letters match as typed: Shift or Caps Lock never answers a permission", () => {
  for (const key of ["A", "D", "J", "K", "Tab", " ", "ArrowLeft", "10"]) assert.equal(Q.keyAction(key, perm), null, key);
});

// ── Which key events are not ours ────────────────────────────────────────────────────────────

/** A DOM-ish node: a tag and the selectors it sits inside. */
const node = (tagName, inside = []) => ({
  tagName,
  closest: (selector) => (selector.split(",").some((s) => inside.includes(s.trim())) ? {} : null),
});
const press = (key, over = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, defaultPrevented: false, target: node("DIV"), ...over });

test("a plain key on the page is ours", () => {
  assert.equal(Q.ignoreKey(press("j"), node("BODY")), false);
  assert.equal(Q.ignoreKey(press("a"), null), false, "nothing focused");
});

test("a shortcut, an input method or a key already handled is left alone", () => {
  for (const mod of ["ctrlKey", "metaKey", "altKey"]) assert.equal(Q.ignoreKey(press("j", { [mod]: true }), null), true, mod);
  assert.equal(Q.ignoreKey(press("j", { isComposing: true }), null), true);
  assert.equal(Q.ignoreKey(press("j", { defaultPrevented: true }), null), true);
});

test("typing in a field is never taken, whether it is the target or only the focused element", () => {
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.equal(Q.ignoreKey(press("a", { target: node(tag) }), null), true, `${tag} as target`);
    assert.equal(Q.ignoreKey(press("a"), node(tag)), true, `${tag} focused`);
  }
  assert.equal(Q.ignoreKey(press("a", { target: { tagName: "DIV", isContentEditable: true } }), null), true, "contentEditable");
  assert.equal(Q.ignoreKey(press("a"), node("DIV", ['[role="textbox"]'])), true, "a rich-text box");
});

test("a dialog, a menu or Paseo's overlay layer owns its keys", () => {
  for (const sel of ['[role="dialog"]', '[role="menu"]', '[role="listbox"]', '[aria-modal="true"]', "#overlay-root"]) {
    assert.equal(Q.ignoreKey(press("j"), node("DIV", [sel])), true, sel);
    assert.equal(Q.ignoreKey(press("j", { target: node("SPAN", [sel]) }), null), true, `target in ${sel}`);
  }
});

test("Enter on a control Enter already presses is left to it: no press and open at once", () => {
  for (const sel of ["button", '[role="button"]', "a[href]", '[role="tab"]']) {
    assert.equal(Q.ignoreKey(press("Enter"), node("DIV", [sel])), true, `focus on ${sel}`);
    assert.equal(Q.ignoreKey(press("Enter", { target: node("DIV", [sel]) }), null), true, `target ${sel}`);
  }
  assert.equal(Q.ignoreKey(press("Enter"), node("BODY")), false, "Enter with the page focused opens the row");
  assert.equal(Q.ignoreKey(press("j"), node("DIV", ["button"])), false, "j on a button is still a move");
});

test("a node whose closest() throws or is missing never breaks the handler", () => {
  assert.equal(Q.ignoreKey(press("j", { target: { tagName: "DIV", closest: () => { throw new Error("detached"); } } }), {}), false);
  assert.equal(Q.ignoreKey(press("j", { target: "not a node" }), undefined), false);
});

// ── The wiring ───────────────────────────────────────────────────────────────────────────────

test("live.tsx listens on the document without capture, and lets go of it on unmount", async () => {
  const src = await readFile(join(root, "client/live.tsx"), "utf8");
  assert.match(src, /doc\.addEventListener\("keydown", onKey\)/, "bubbling phase: a control's own handler runs first");
  assert.match(src, /return \(\) => doc\.removeEventListener\("keydown", onKey\)/);
  assert.match(src, /QUEUE_KEYS = isWeb && canHover/, "web with a mouse only");
  assert.match(src, /e\.repeat && action\.type !== "move"/, "holding a or d answers once");
});

test("live.tsx drops the cursor when its row leaves the list, so it cannot reattach to the agent when it returns", async () => {
  const src = (await readFile(join(root, "client/live.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /useEffect\(\(\) => void \(active === null && at\.current\.index >= 0 && resolveCursor\(order, at\.current\) === null && set\(NO_CURSOR\)\), \[active\]\)/);
  assert.match(src, /const key = resolveCursor\(list, at\.current\);\n\s+const handle = key === null \? null/, "the key handler acts on the resolved row only");
});

test("Home draws the hint only where keys work and only with a row to act on", async () => {
  const live = await readFile(join(root, "client/live.tsx"), "utf8");
  assert.match(live, /hint: QUEUE_KEYS && order\.length > 0/);
  const home = await readFile(join(root, "client/home.tsx"), "utf8");
  assert.match(home, /queue\.hint \?/);
  assert.match(home, /j k move · a allow · d deny · 1–9 answer · ↵ open/);
  assert.match(home, /useQueue\(\[\.\.\.needs, \.\.\.decide, \.\.\.running, \.\.\.shownDone\], open\)/, "the cursor walks the rows in drawn order: needs, the decisions under them, working, done");
});
