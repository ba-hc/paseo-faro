// 1.24 client fixes: the sidebar's windowed rows settle instead of looping, presence has one set of
// window listeners however many surfaces watch it, the bubble scan counts rules before reading
// them, and the wiring fixes in panel, home, inbox and sidebar stay in place.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const src = (rel) => readFileSync(`${root}/${rel}`, "utf8");
const mod = (rel) => import(pathToFileURL(`${root}/${rel}`).href);

// ── 1. WindowedRows: more than 50 rows with no cap publish once, not on every render ───────────
{
  const { WINDOW_SIZE, shownSignature, windowSlice } = await mod("client/sidebar/window.ts");
  const keyOf = (r) => r.key;
  const makeItems = (n) => Array.from({ length: n }, (_, i) => ({ key: `ws:${i}` }));
  const base = makeItems(WINDOW_SIZE + 25);

  const all = windowSlice(base, Infinity, keyOf, null);
  assert.equal(all.slice.length, base.length, "limit = Infinity shows every row");
  assert.equal(all.remaining, 0);
  assert.equal(all.truncated, false);

  // What WindowedRows does after each render: publish only when the shown keys changed. The parent
  // (cutRows) hands a fresh array every render, so publishing by identity never settled.
  let published = null;
  let publishes = 0;
  let renders = 0;
  const render = () => {
    renders++;
    const items = base.slice(); // a new array each render, same rows
    const { slice } = windowSlice(items, Infinity, keyOf, null);
    const sig = shownSignature(slice, keyOf);
    if (sig === published) return false;
    published = sig;
    publishes++;
    return true; // the parent's setState would render again
  };
  while (render() && renders < 100);
  assert.ok(renders < 5, `settles in a couple of renders, took ${renders}`);
  assert.equal(publishes, 1, "the same rows publish once");

  assert.equal(shownSignature(base, keyOf), shownSignature(base.slice(), keyOf), "same keys, same signature");
  assert.notEqual(shownSignature(base, keyOf), shownSignature(base.slice(1), keyOf), "a row gone changes it");
  assert.notEqual(shownSignature([{ key: "a" }, { key: "b" }], keyOf), shownSignature([{ key: "b" }, { key: "a" }], keyOf), "order counts");

  const groups = src("client/sidebar/groups.tsx");
  assert.match(groups, /useMemo\(\(\) => windowSlice\(/, "the slice is memoised");
  assert.match(groups, /published\.current === signature/, "onShownChange is guarded by the shown keys");
}

// ── 2. Presence: one set of window listeners and one timer, shared and refcounted ─────────────
{
  const listeners = {};
  const on = (type, fn) => (listeners[type] ??= new Set()).add(fn);
  const off = (type, fn) => listeners[type]?.delete(fn);
  const fire = (type) => [...(listeners[type] ?? [])].forEach((fn) => fn());
  const count = (type) => listeners[type]?.size ?? 0;
  let hasFocus = true;
  globalThis.document = {
    title: "Paseo",
    visibilityState: "visible",
    hasFocus: () => hasFocus,
    addEventListener: on,
    removeEventListener: off,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    head: {},
    body: {},
  };
  Object.assign(globalThis, { addEventListener: on, removeEventListener: off });
  const { watchPresence } = await mod("client/web/files.ts");
  const clock = () => 0;
  const a = [];
  const b = [];
  const stopA = watchPresence((v) => a.push(v), clock);
  const stopB = watchPresence((v) => b.push(v), clock);
  assert.equal(count("focus"), 1, "two watchers, one focus listener");
  assert.equal(count("keydown"), 1, "two watchers, one keydown listener");
  assert.equal(count("visibilitychange"), 1);
  assert.deepEqual([a, b], [[true], [true]], "each hears the state when it starts");
  hasFocus = false;
  fire("blur");
  assert.deepEqual([a, b], [[true, false], [true, false]], "one blur reaches both");
  stopA();
  assert.equal(count("focus"), 1, "still one listener while B watches");
  hasFocus = true;
  fire("focus");
  assert.deepEqual(a, [true, false], "A stopped hearing");
  assert.deepEqual(b, [true, false, true]);
  stopB();
  assert.equal(count("focus"), 0, "the last stop removes the listeners");
  assert.equal(count("keydown"), 0);
  assert.equal(b.at(-1), false, "stopping reports gone");
  stopB(); // twice is harmless
  assert.equal(count("focus"), 0);
}

// ── 3. The bubble scan counts rules before reading any cssText ─────────────────────────────────
{
  let reads = 0;
  const rule = (selectorText, css) => ({
    selectorText,
    get cssText() {
      reads++;
      return css;
    },
  });
  const sheet = { cssRules: [rule(".unistyles_a", "x { background: var(--colors-surface3); border-top-right-radius: 4px }"), rule(".other", "y {}")] };
  const added = [];
  globalThis.document = {
    styleSheets: [sheet],
    getElementById: () => null,
    createElement: () => ({ id: "", textContent: "" }),
    head: { appendChild: (el) => added.push(el) },
    body: {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const { refreshBubble } = await mod("client/web/panes.ts");
  const state = { chromeState: { c: {}, glassy: false, lite: false }, lastRuleCount: -1, lastBubble: "" };
  refreshBubble(state);
  assert.equal(state.lastRuleCount, 2);
  assert.equal(reads, 1, "only the unistyles rule's text is read");
  assert.equal(added.length, 1, "the bubble style goes in");
  reads = 0;
  refreshBubble(state);
  assert.equal(reads, 0, "an unchanged rule count reads no cssText at all");
}

// ── 4. Wiring that must not slip back ─────────────────────────────────────────────────────────
{
  const changes = src("client/panel/changes-tab.tsx");
  assert.match(changes, /onUnkeep: \(h\) => p\.onUnkeepHunk\(h\)/, "Unkeep takes the keep back, not keeps again");
  const actions = src("client/panel/use-panel-actions.ts");
  assert.match(actions, /const send = async \(text: string, done: string\): Promise<boolean>/);
  assert.match(actions, /const unkeepHunk = /);
  const panel = src("client/panel.tsx");
  assert.match(panel, /const ok = await act\.send\(reviewMessage/);
  assert.match(panel, /if \(ok !== true\) return;[\s\S]{0,400}q\.setNotes\(\[\]\)/, "notes clear only after a send that worked");

  const queries = src("client/panel/use-panel-queries.ts");
  assert.match(queries, /if \(stateFor !== workspaceId\) \{[\s\S]*setNotes\(readNotesDraft\(reviewKey\)\)[\s\S]*setDecisions\(readDecisionsDraft\(hunkKey\)\)/, "a new workspace loads its own drafts");
  assert.match(queries, /hydratedFor\.current !== workspaceId\) return;/, "draft writes wait for hydration");
  assert.equal((queries.match(/staleTime:/g) ?? []).length, 5, "all five panel queries have a staleTime");
  assert.match(queries, /tab === "changes" && view === "turn"/, "this turn's changes load only while shown");

  const home = src("client/home.tsx");
  assert.match(home, /if \(submittingRef\.current\) return;/);
  assert.match(home, /finally \{\s*setBusy\(false\);\s*submittingRef\.current = false;/);

  const inbox = src("client/inbox.tsx");
  assert.match(inbox, /<Triage c=\{c\} agentRef=\{ref\} touch=\{touch\} onAnswered=\{answered\} \/>/, "Settle and Ignore move Process along");

  const sidebar = src("client/sidebar.tsx");
  assert.equal((sidebar.match(/listBy !== "time" \|\| !dense/g) ?? []).length, 2, "both bars read 'tuned' the same way");

  const controls = src("client/ui/controls.tsx");
  assert.match(controls, /accessibilityState=\{\{ disabled: !!off, busy: !!busy \}\}/);
  const motion = src("client/motion.tsx");
  assert.match(motion, /onFocus: onHoverIn, onBlur: onHoverOut/, "keyboard focus shows tooltips");

  for (const file of ["client/nav.ts", "client/threadbar.tsx", "client/island.tsx"]) {
    assert.doesNotMatch(src(file), /useSyncExternalStore\(\s*\(fn\)/, `${file}: no inline subscribe`);
  }

  const popover = src("client/popover.tsx");
  assert.doesNotMatch(popover, /setInterval\(sample/, "no 200ms anchor polling");

  for (const card of ["review", "ripple", "fragile", "breaking", "house", "twice", "envs", "stack", "affected", "lab", "coverage", "problems", "boot", "size", "bench"]) {
    assert.match(src(`client/${card}.tsx`), /staleTime: 15_000/, `${card}: staleTime`);
  }
}

// ── 5. Mission: the keyboard's card and the brief's pointer live outside the context value ────
{
  const peek = src("client/mission-peek.tsx");
  assert.doesNotMatch(peek, /^\s*kbId: string \| null;/m, "the context value no longer carries kbId");
  assert.match(peek, /focus: MissionFocusStore;/);
  for (const file of ["client/mission/board.tsx", "client/mission/board-parts.tsx", "client/mission/list.tsx"]) {
    const text = src(file);
    assert.match(text, /useFocusOf\(agentRef\.id\)/, `${file}: reads its own highlight`);
    assert.doesNotMatch(text, /mission\.(kbId|hoverId)/, `${file}: no whole-board highlight read`);
  }
  assert.match(src("client/mission/board-parts.tsx"), /export const NeedCell = memo\(/, "NeedCell is memoised");
  const model = src("client/mission/use-mission-model.ts");
  assert.match(model, /\[state\.peeks\.api, focus, state\.register,/, "missionCtx doesn't change with the keyboard");

  // The store notifies only on a real change, and the keyboard's ring wins over the brief's.
  assert.match(peek, /if \(next\.kbId === now\.kbId && next\.hoverId === now\.hoverId\) return;/);
  assert.match(peek, /return focus\.kbId === id \? "kb" : focus\.hoverId === id \? "hover" : null;/);
}

// ── 6. Unload: the last look's release stops the title and strain watchers ────────────────────
{
  const look = src("client/web/look.ts");
  assert.match(look, /function clearLook\(\)[\s\S]*stopTitleBadge\(\);\s*stopStrain\(\);/);
  for (const file of ["client/web.ts", "client/web/create.ts"]) {
    assert.match(src(file), /stopTitleBadge,\s*stopStrain,/, `${file} exposes the watcher teardown`);
  }
}

console.log("v124-client: ok");
