// 2.0 client fixes from review: presence goes quiet when nobody touches the window, the keyboard reaches what hover
// reveals, Enter inside an input method is not a send, the Review panel never targets a helper agent. The page is
// faked (a document and a window that record their listeners, node's fake timers), so each case runs the real code in
// client/data.ts and client/kit.tsx. The pure halves live in the files of their own areas (v2-review, v2-queue,
// v2-checkpoints, v2-composer).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import { join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";

register("./cards-loader.mjs", import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

// ── A page that records who listens to what ──────────────────────────────────────────────────

/** "doc:keydown" or "win:focus" to the functions listening. */
const listeners = new Map();
const on = (scope) => (type, fn) => void listeners.set(`${scope}:${type}`, [...(listeners.get(`${scope}:${type}`) ?? []), fn]);
const off = (scope) => (type, fn) => void listeners.set(`${scope}:${type}`, (listeners.get(`${scope}:${type}`) ?? []).filter((x) => x !== fn));
const count = () => [...listeners.values()].reduce((n, l) => n + l.length, 0);
const emit = (scope, type, event = {}) => {
  for (const fn of [...(listeners.get(`${scope}:${type}`) ?? [])]) fn({ type, ...event });
};
const page = { hidden: false, focused: true };

globalThis.document = {
  get hidden() {
    return page.hidden;
  },
  hasFocus: () => page.focused,
  addEventListener: on("doc"),
  removeEventListener: off("doc"),
};
globalThis.addEventListener = on("win");
globalThis.removeEventListener = off("win");

const D = await import("../client/data.ts");
const K = await import("../client/kit.tsx");
const T = await import("../client/thread-ui.tsx");

/** Starts presence under fake time; `at(s)` moves the clock to s seconds after the start, a second at a time. */
function presence(opts = {}) {
  page.hidden = false;
  page.focused = true;
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 0 });
  const sent = [];
  const stop = D.startPresence((focused) => sent.push(focused), opts.beatMs ?? 30_000, opts.idleMs);
  let now = 0;
  const at = (s) => {
    while (now < s) {
      mock.timers.tick(1000);
      now++;
    }
  };
  return { sent, stop, at, done: () => mock.timers.reset() };
}

// ── Presence ─────────────────────────────────────────────────────────────────────────────────

test("an open, focused window nobody touches goes 'away' after two minutes, once, and the beats stop", () => {
  const p = presence();
  try {
    p.at(110);
    assert.deepEqual(p.sent, [true, true, true, true], "beats at 0, 30, 60 and 90 s: someone was there at the start");
    p.at(150);
    assert.deepEqual(p.sent, [true, true, true, true, false], "the beat after 120 s without input says away");
    p.at(600);
    assert.equal(p.sent.length, 5, "away is said once, not on every beat");
    p.stop();
  } finally {
    p.done();
  }
});

test("input keeps it 'here', and the next input after 'away' says 'here' again at once", () => {
  const p = presence();
  try {
    p.at(100);
    emit("doc", "keydown", { key: "a" });
    p.at(200);
    assert.equal(p.sent.at(-1), true, "100 s after the key press it is still here");
    p.at(240);
    assert.equal(p.sent.at(-1), false, "220 s in, 120 s since the key");
    const before = p.sent.length;
    emit("doc", "wheel");
    assert.deepEqual(p.sent.slice(before), [true], "no wait for the next beat");
    p.stop();
  } finally {
    p.done();
  }
});

test("each kind of input counts: pointer press, key, touch and wheel", () => {
  for (const type of ["pointerdown", "keydown", "touchstart", "wheel", "pointermove"]) {
    const p = presence();
    try {
      p.at(110);
      emit("doc", type, { key: "x" });
      p.at(200);
      assert.equal(p.sent.at(-1), true, `${type}: 90 s after it, still here`);
      p.stop();
    } finally {
      p.done();
    }
  }
});

test("pointer moves count at most once every few seconds: a run of them is not an endless wave of input", () => {
  const p = presence({ beatMs: 1000 });
  try {
    p.at(100);
    emit("doc", "pointermove");
    p.at(103);
    emit("doc", "pointermove");
    p.at(221);
    assert.equal(p.sent.at(-1), false, "the second move, 3 s after the first, did not push the idle deadline out");
    p.stop();
  } finally {
    p.done();
  }
});

test("leaving the window is 'away' at once and coming back is 'here' even after a long idle", () => {
  const p = presence();
  try {
    p.at(10);
    page.focused = false;
    emit("win", "blur");
    assert.equal(p.sent.at(-1), false, "blur says away without waiting for a beat");
    p.at(500);
    page.focused = true;
    emit("win", "focus");
    assert.equal(p.sent.at(-1), true, "focus is someone arriving, not only the next click");
    page.hidden = true;
    emit("doc", "visibilitychange");
    assert.equal(p.sent.at(-1), false);
    p.stop();
  } finally {
    p.done();
  }
});

test("stopping says 'away' once if the last word was 'here', says nothing if it was already away, and lets go of the page", () => {
  const before = count();
  const p = presence();
  try {
    p.at(40);
    assert.ok(count() > before, "it listens while it runs");
    const n = p.sent.length;
    p.stop();
    assert.deepEqual(p.sent.slice(n), [false], "the daemon is not left to wait out its 90 s");
    p.stop();
    assert.equal(p.sent.length, n + 1, "a second stop says nothing more");
    assert.equal(count(), before, "every listener is removed");
  } finally {
    p.done();
  }
  const q = presence();
  try {
    q.at(150);
    const n = q.sent.length;
    assert.equal(q.sent.at(-1), false);
    q.stop();
    assert.equal(q.sent.length, n, "already away: no second away");
  } finally {
    q.done();
  }
});

test("a custom idle limit is honoured", () => {
  const p = presence({ idleMs: 40_000 });
  try {
    p.at(70);
    assert.deepEqual(p.sent, [true, true, false], "away at the 60 s beat: 40 s of no input had passed");
    p.stop();
  } finally {
    p.done();
  }
});

test("main.tsx starts presence with the defaults, and stops it before the client goes", async () => {
  const src = (await readFile(join(root, "client/main.tsx"), "utf8")).replaceAll("\r\n", "\n");
  assert.match(src, /startPresence\(\(focused\) => void client\.rpc\(reportPresence, \{ client: presenceId, focused \}\)/);
  assert.ok(src.indexOf("stopPresence();") < src.indexOf("setClient(null);"), "the final away goes out while the client still exists");
});

// ── The Review panel's target ────────────────────────────────────────────────────────────────

test("the Review panel sends only to a thread's own agent: no helper, swarm worker, council member or closed agent", async () => {
  const agent = (over) => ({ background: false, parentAgentId: null, status: "idle", ...over });
  assert.equal(D.isTopLevel(agent({})), true);
  assert.equal(D.isTopLevel(agent({ parentAgentId: "lead-1" })), false, "a delegate has a parent");
  assert.equal(D.isTopLevel(agent({ background: true })), false);
  assert.equal(D.isTopLevel(agent({ status: "closed" })), false);
  const src = await readFile(join(root, "client/review.tsx"), "utf8");
  assert.match(src, /where: \(a\) => a\.workspaceId === workspaceId && isTopLevel\(a\)/, "the panel's agent filter is isTopLevel");
});

// ── The keyboard reaches rows and what hover reveals ─────────────────────────────────────────

const c = new Proxy({}, { get: () => "#808080" });
const outline = (style) => (Array.isArray(style) ? style.flat(Infinity) : [style]).some((s) => s && s.outlineStyle === "solid");

test("a Row with nothing to press is no stop for Tab, and one with an action is", () => {
  const plain = K.Row({ c, children: null });
  assert.equal(plain.props.focusable, false);
  assert.equal(plain.props.accessibilityRole, undefined, "no button role without an action");
  const pressable = K.Row({ c, onPress: () => undefined, children: null });
  assert.equal(pressable.props.focusable, true);
  assert.equal(pressable.props.accessibilityRole, "button");
});

test("a PressRow shows the same keyboard-only focus ring as kit's Row, and is no stop without an action", () => {
  const row = T.PressRow({ c, onPress: () => undefined, children: null });
  const state = { pressed: false, hovered: false, focused: true };
  emit("doc", "pointerdown");
  assert.equal(outline(row.props.style(state)), false, "a click's focus draws no ring");
  emit("doc", "keydown", { key: "Tab" });
  assert.equal(outline(row.props.style(state)), true, "Tab's focus does");
  assert.equal(outline(row.props.style({ ...state, focused: false })), false, "only while it has focus");
  assert.equal(outline(K.Row({ c, onPress: () => undefined, children: null }).props.style(state)), true, "the same ring as kit's Row");
  assert.equal(T.PressRow({ c, children: null }).props.focusable, false);
  assert.equal(row.props.focusable, true);
});

test("what the sidebar and Home reveal on hover also shows for keyboard focus inside the row", async () => {
  const sidebar = await readFile(join(root, "client/sidebar.tsx"), "utf8");
  assert.equal(sidebar.match(/shown=\{!canHover \|\| hover\.hovered \|\| focus\.within\}/g)?.length, 2, "a project's pin and New thread buttons, on a current and on an idle project");
  assert.match(sidebar, /canHover \? \(hover\.hovered \|\| focus\.within \? archiveBtn : time\)/, "a thread's Archive button");
  // 2.0.4: moving onto a revealed button ends the row's hover first; the buttons report their own hover so they stay.
  assert.equal(sidebar.match(/const hover = useHoverIntent\(\);/g)?.length, 3, "a project's row, an idle project's row and a thread's row share hover with their buttons");
  assert.match(sidebar, /onPress=\{archive\.begin\} onHover=\{hover\.onHover\}/, "the Archive button keeps the row hovered");
  assert.equal(sidebar.match(/onPress=\{onNew\} onHover=\{onHover\}/g)?.length, 1, "New thread in a project keeps the row hovered");
  assert.equal(sidebar.match(/<View \{\.\.\.focus\.props\}>/g)?.length, 3, "a project's row, an idle project's row and a thread's row are wrapped to hear focus inside them");
  const live = await readFile(join(root, "client/live.tsx"), "utf8");
  assert.match(live, /\(hover \|\| focus\.within\) && archiveBtn \? archiveBtn : meta/, "a done row's Archive button");
  assert.match(live, /<View ref=\{node as never\} \{\.\.\.focus\.props\}>/);
  const kit = await readFile(join(root, "client/kit.tsx"), "utf8");
  assert.match(kit, /onFocus: \(\) => set\(keyboardNav\)/, "a click's focus does not hold the button open");
  assert.match(kit, /ev\.currentTarget\?\.contains\?\.\(to\)/, "focus moving to the revealed button is not leaving");
});

test("the sidebar marks the open agent read only while the window is shown, and again when it comes back", async () => {
  const src = await readFile(join(root, "client/sidebar.tsx"), "utf8");
  assert.match(src, /const shown = usePageShown\(\);/);
  assert.match(src, /if \(shown && openAgent && openState && !openState\.live\) seen\.mark\(openAgent\.key, openState\.at\);/);
  assert.match(src, /\[openAgent\?\.key, openState\?\.at, openState\?\.live, shown\]/, "the effect runs again when the window shows");
  // The hook reads visible-and-focused, and listens to what changes it.
  const data = await readFile(join(root, "client/data.ts"), "utf8");
  assert.match(data, /export const usePageShown = \(\): boolean => useSyncExternalStore\(subscribeShown, pageShown/);
  page.hidden = true;
  assert.equal(D.pageShown(), false, "a hidden page");
  page.hidden = false;
  page.focused = false;
  assert.equal(D.pageShown(), false, "a visible page behind another window");
  page.focused = true;
  assert.equal(D.pageShown(), true);
  // subscribeShown is private: the events the hook listens to are checked in the source.
  assert.match(data, /g\.addEventListener\?\.\("focus", listener\);[\s\S]*g\.addEventListener\?\.\("blur", listener\);/);
  assert.match(data, /visDoc\?\.addEventListener\("visibilitychange", listener\)/);
});

// ── Input methods ────────────────────────────────────────────────────────────────────────────

test("Enter while an input method composes is never a send or a pick: the new thread box, the main agent box, the comment box and the picker", async () => {
  const guard = async (file, pattern) => assert.match((await readFile(join(root, file), "utf8")).replaceAll("\r\n", "\n"), pattern, file);
  await guard("client/compose.tsx", /k\.key === "Enter" && !k\.shiftKey && !k\.isComposing/);
  await guard("client/review-changes.tsx", /e\.nativeEvent\.key === "Enter" && !e\.nativeEvent\.shiftKey && !e\.nativeEvent\.isComposing/);
  await guard("client/home.tsx", /e\.nativeEvent\.key === "Enter" && !e\.nativeEvent\.shiftKey && !e\.nativeEvent\.isComposing/);
  await guard("client/picker.tsx", /if \(e\.nativeEvent\.isComposing\) return;/);
});

// ── The sidebar lists what is current ─────────────────────────────────────────────────────────

test("Projects keeps a project only while one of its threads is current; settled ones older than 48 h leave", async () => {
  const now = Date.parse("2026-12-05T08:00:00Z");
  const at = (hoursAgo) => new Date(now - hoursAgo * 3600_000).toISOString();
  const ws = (indicator, hoursAgo, extra = {}) => ({ indicator, lastPromptAt: at(hoursAgo), createdAt: at(hoursAgo + 1), statusEnteredAt: at(hoursAgo), ...extra });
  assert.equal(T.freshThread(ws("done", 9), now), true, "asked something this morning");
  assert.equal(T.freshThread(ws("done", 47.9), now), true);
  assert.equal(T.freshThread(ws("done", 48.1), now), false, "a scheduled run from two days ago leaves");
  for (const live of ["needs_input", "failed", "running", "attention"]) assert.equal(T.freshThread(ws(live, 24 * 9), now), true, `${live} stays, however old`);
  assert.equal(T.freshThread(ws("done", 24 * 9, { lastPromptAt: null }), now), false, "no prompt: the creation time decides");
  assert.equal(T.freshThread({ indicator: "done", lastPromptAt: null, createdAt: null, statusEnteredAt: null }, now), false, "no time at all is not current");
  const src = await readFile(join(root, "client/sidebar.tsx"), "utf8");
  assert.match(src, /where: \(w\) => visible\(w\) && !needsYou\(w\) && \(freshThread\(w, Date\.now\(\)\) \|\| w\.ref\.key === activeKey\)/, "the open thread keeps its project, however old; one that needs you is listed on top instead");
  assert.match(src, /const active = new Set\(\[\.\.\.fresh\.map\(\(g\) => g\.key\), \.\.\.waitingIn\.map\(\(g\) => g\.key\)\]\);/, "a project whose only current thread waits on you stays current");
  assert.match(src, /const groups = \[\.\.\.fresh\.filter\(\(g\) => pinned\.has\(g\.key\)\), \.\.\.fresh\.filter\(\(g\) => !pinned\.has\(g\.key\)\)\];/, "pinned projects sort first");
  assert.match(src, /const idle = useProjects\(\{ where: \(p\) => !active\.has\(p\.ref\.key\) && !pinned\.has\(p\.ref\.key\)/, "a pinned project never drops to More projects");
  assert.match(src, /const pins = deviceSet\("faro\.sidebar\.pinned\.v1"\);/, "pins are kept on this device");
  assert.match(src, /const PER_PROJECT = 3;/, "three threads per project before Show more");
});
