// 1.24 client fixes: the sidebar's windowed rows settle instead of looping, presence has one set of
// window listeners however many surfaces watch it, the bubble scan counts rules before reading
// them, and the wiring fixes in panel, home, inbox and sidebar stay in place.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const src = (rel) => readFileSync(`${root}/${rel}`, "utf8").replace(/\r\n/g, "\n");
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

// ── 7. 1.25 shared feeds: one live query per feed, however many surfaces read it ──────────────
{
  const { createFeedCore } = await mod("client/ui/shared-feed.ts");
  const core = createFeedCore("empty");
  const a = Symbol("home-row");
  const b = Symbol("inbox-screen");
  const c = Symbol("panel");
  let slotPings = 0;
  const stopSlots = core.subscribeSlots(() => slotPings++);
  core.claim(a);
  core.claim(b);
  core.claim(c);
  core.claim(a); // a re-run effect claims again: still one entry
  assert.equal(core.stats().slots, 3, "three slots wait, none twice");
  assert.ok(core.isLeader(a) && !core.isLeader(b) && !core.isLeader(c), "only the first slot runs the query");
  assert.equal(slotPings, 1, "electing the first slot pings once");
  core.release(b);
  assert.equal(slotPings, 1, "a standby leaving changes nothing for the live one");
  core.release(a);
  assert.ok(core.isLeader(c), "the next in line takes over when the live slot goes");
  assert.equal(slotPings, 2);
  core.release(c);
  assert.equal(core.stats().live, false);
  stopSlots();

  let heard = 0;
  const stop1 = core.subscribe(() => heard++);
  const stop2 = core.subscribe(() => heard++);
  const v = { open: [1] };
  core.publish(v);
  assert.equal(heard, 2, "one publish reaches every reader");
  core.publish(v);
  assert.equal(heard, 2, "the same value notifies nobody");
  assert.equal(core.read(), v);
  assert.equal(core.stats().publishes, 1);
  stop1();
  stop2();
  assert.equal(core.stats().readers, 0);

  // The readers go through the feed; the query hooks live only in the one source each.
  const inbox = src("client/inbox.tsx");
  const load = src("client/load.tsx");
  assert.match(inbox, /export const useInbox: \(\) => InboxFeed = inboxFeed\.use;/, "useInbox reads the shared feed");
  assert.match(inbox, /export const useProjects: \(\) => ReadonlyMap<string, Project> = projectsFeed\.use;/, "useProjects reads the shared feed");
  assert.match(load, /export const useReviewLoad: \(\) => ReviewLoad = reviewLoadFeed\.use;/, "useReviewLoad reads the shared feed");
  assert.match(inbox, /function useInboxSource\(\)/);
  assert.match(inbox, /function useProjectsSource\(\)/);
  assert.match(load, /function useReviewLoadSource\(\)/);
  assert.doesNotMatch(inbox, /export function use(Inbox|Projects)\(/, "no hook that runs its own query is exported");
  assert.doesNotMatch(load, /export function useReviewLoad\(/);
  assert.equal((inbox.match(/groupBy: \(ws\) => JSON\.stringify\(\[ws\.projectId/g) ?? []).length, 1, "one projects query in the source");
  assert.match(inbox, /export function FaroFeeds\(\)[\s\S]{0,200}projectsFeed\.Slot[\s\S]{0,80}inboxFeed\.Slot[\s\S]{0,80}reviewLoadFeed\.Slot/);
  // The always-mounted Home row carries the slots, ahead of the chime and the watchers that read them.
  assert.match(src("client/sidebar/items.tsx"), /<FaroFeeds \/>\s*<ChimeWatcher \/>\s*<AttentionWatcher \/>/);
  for (const file of ["client/inbox.tsx", "client/home.tsx", "client/panel.tsx", "client/mission/screen.tsx"]) {
    assert.match(src(file), /<FaroFeeds \/>/, `${file} mounts a standby slot`);
  }
  // The readers named in the brief all read through the shared hooks.
  assert.match(src("client/chime.ts"), /const \{ open \} = useInbox\(\);/);
  assert.match(src("client/notice.tsx"), /const \{ open \} = useInbox\(\);/);
  assert.match(src("client/island.tsx"), /const load = useReviewLoad\(\);/);
  assert.match(src("client/sidebar/items.tsx"), /const \{ open \} = useInbox\(\);/);
}

// ── 8. Mission: NeedCell's onOpen never changes, so memo(NeedCell) skips ──────────────────────
{
  const model = src("client/mission/use-mission-model.ts");
  assert.match(model, /const openRef = useRef\(actions\.open\);\s*openRef\.current = actions\.open;/);
  assert.match(model, /const openNeed = useCallback\(\(agent: PluginAgentSnapshot\) => openRef\.current\(agent\), \[\]\);/, "one callback for the model's life");
  assert.match(model, /\n\s+openNeed,\n/, "the model hands it out");
  const body = src("client/mission/body.tsx");
  assert.match(body, /<NeedCell [^>]*onOpen=\{m\.openNeed\}/, "cells get the stable callback");
  assert.doesNotMatch(body, /<NeedCell [^>]*onOpen=\{m\.actions\.open\}/);
}

// ── 9. Liquid Glass 2.0: depth tokens, the spring, reduced motion, AA diff pills ──────────────
{
  const D = await mod("client/ui/depth.ts");
  const { contrastRatio } = await mod("client/tokens.ts");
  assert.equal(D.SPRING_EASE, "cubic-bezier(0.22, 1, 0.36, 1)");
  assert.deepEqual([...D.DEPTH_LEVELS], ["surface", "elevated", "floating", "focus"]);
  for (const surface of ["#FFFFFF", "#F7F2EE", "#181B1A", "#101010"]) {
    const d = D.depthTokens(surface, "#C53426");
    for (const level of D.DEPTH_LEVELS) {
      assert.match(d[level].specular, /^inset 0 1px 0 0 rgba\(255, 255, 255, [\d.]+\)$/, `${surface} ${level}: a crisp 1px top highlight`);
      assert.ok(d[level].shadow.startsWith(d[level].specular), `${level}: the shadow starts with the highlight`);
    }
    const blur = (lv) => Math.max(...[...d[lv].shadow.matchAll(/0 (\d+)px (\d+)px/g)].map((m) => Number(m[2])));
    assert.ok(blur("surface") < blur("elevated") && blur("elevated") < blur("floating"), `${surface}: deeper levels cast wider shadows`);
    assert.match(d.focus.shadow, /0 0 0 1px #C53426/, "focus wears an accent halo");
  }
  assert.equal(D.springTransition(["transform"], 220, true), "none", "reduced motion: no transition at all");
  assert.equal(D.springTransition(["transform", "box-shadow"], 220, false), "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms cubic-bezier(0.22, 1, 0.36, 1)");
  const css = D.depthCss("#181B1A", "#20744A");
  assert.match(css, /--faro-spring: cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
  assert.match(css, /--faro-depth-floating: /);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{ --faro-spring: linear; \}\s*\[data-faro-depth\] \{ transition: none !important; \}/, "system reduce-motion stops the spring");
  assert.match(css, new RegExp(`:root\\[${D.STILL_ATTR}\\] \\[data-faro-depth\\] \\{ transition: none !important; \\}`), "Faro's own Motion: Reduced stops it too");
  assert.match(src("client/ui/motion-store.tsx"), /markStill\(still\);/, "the reduced-motion store mirrors itself onto <html>");
  assert.match(src("client/web/chrome-css.ts"), /\$\{depthCss\(c\.surface0, c\.accent\)\}/, "the chrome CSS carries the tokens");
  assert.match(D.focusGlow("#C53426", true), /^0 0 0 1px rgba\(/, "the focus glow is plain rgba for the native shadow parser");

  // +add / −del pills read at WCAG AA on their tint and beside it, light and dark, any status tone.
  const surfaces = [
    ["#FFFFFF", "#1C1C1E"],
    ["#F7F2EE", "#292629"],
    ["#1F2322", "#F4F4F5"],
    ["#101010", "#ECEBEE"],
  ];
  const tones = ["#16A34A", "#22C55E", "#20744A", "#DC2626", "#EF4444", "#F87171", "#FBBF24", "#0EA5E9"];
  for (const [surface, fg] of surfaces) {
    for (const tone of tones) {
      const look = D.diffPill(tone, surface, fg);
      assert.ok(contrastRatio(look.ink, look.fill) >= 4.5, `${tone} on ${surface}: ink ${look.ink} on ${look.fill}`);
      assert.ok(contrastRatio(look.ink, surface) >= 4.5, `${tone} beside ${surface}`);
    }
  }
  assert.match(src("client/sidebar/rows.tsx"), /diffPill\(c\.statusSuccess,[\s\S]*diffPill\(c\.statusDanger,/, "sidebar rows draw the AA pills");
  assert.match(src("client/panel/changes-tab.tsx"), /<DiffStat [^>]*pills \/>/, "the Changes tab uses the pills");

  // Home: the composer is lit glass with a focus glow; the chosen mode is raised.
  const home = src("client/home.tsx");
  assert.match(home, /composerFocused: edge\(`\$\{specularTop\(light\)\}, \$\{focusGlow\(c\.accent, light\)\}/);
  assert.match(home, /onFocus=\{\(\) => setComposerFocus\(true\)\}\s*onBlur=\{\(\) => setComposerFocus\(false\)\}/);
  assert.match(src("client/home/Hero.tsx"), /homeGlass\(light, 1, 20, 1\.6, `\$\{specularTop\(light\)\}, \$\{ACTIVE_PILL_LIFT\}`\)/);

  // Overview: the next ship step docks in a sticky bar on a narrow panel, and the card steps aside.
  const panel = src("client/panel.tsx");
  assert.match(panel, /const dockShip = layout\.compact && !!ship;/);
  assert.match(panel, /<\/ScrollView>\s*\{dockShip && ship \? \(\s*<ShipBar/, "the bar sits outside the scroll");
  assert.match(src("client/panel/overview-tab.tsx"), /\{p\.shipDocked \? null : ship\?\.kind === "commit"/);
}

// ── 10. Mission "Torre de Control" telemetry ribbon ───────────────────────────────────────────
{
  const T = await mod("client/mission/telemetry.ts");
  const cells = T.telemetryCells({ needs: 2, working: 3, done: 5, fleet: 10, reducedMotion: false });
  assert.deepEqual(cells.map((x) => x.key), ["needs", "working", "done", "fleet"], "Needs you · Working · Done · Fleet");
  assert.deepEqual(cells.map((x) => x.n), [2, 3, 5, 10]);
  assert.deepEqual(cells.map((x) => x.pulse), [false, true, false, false], "only Working pulses");
  assert.equal(cells[0].strong, true, "non-zero Needs you stands out");
  assert.equal(cells[0].tone, "warning");
  const still = T.telemetryCells({ needs: 0, working: 3, done: 0, fleet: 3, reducedMotion: true });
  assert.ok(still.every((x) => !x.pulse), "reduced motion: no pulse");
  assert.equal(still[0].tone, "muted");
  assert.equal(T.telemetryCells({ needs: 0, working: 0, done: 0, fleet: 0, reducedMotion: false })[1].pulse, false, "nothing working, nothing pulses");
  assert.equal(T.telemetryCells({ needs: -1, working: NaN, done: 1.7, fleet: 4, reducedMotion: false }).map((x) => x.n).join(), "0,0,1,4", "odd counts clamp");
  assert.equal(T.TELEMETRY_COLLAPSE_W, 560);
  assert.equal(T.telemetryCollapsed(375), true, "a phone folds to 2×2");
  assert.equal(T.telemetryCollapsed(559), true);
  assert.equal(T.telemetryCollapsed(560), false);
  assert.equal(T.telemetryCollapsed(0), false, "unmeasured stays one row");
  assert.equal(T.telemetrySummary(cells), "Needs you 2 · Working 3 · Done 5 · Fleet 10");
  const header = src("client/mission/header.tsx");
  assert.match(header, /<TelemetryRibbon/);
  assert.match(header, /reducedMotion: reduce/, "the ribbon hears the reduced-motion store");
  assert.match(header, /testID="faro-mission-telemetry"/);
}

// ── 11. The look's DOM observer skips streaming answers without walking the tree ──────────────
{
  const look = src("client/web/look.ts");
  assert.match(look, /if \(streaming\.has\(r\.target\)\) continue;/);
  assert.match(look, /if \(r\.target\.closest\?\.\(ASSISTANT_MESSAGE\)\) \{\s*streaming\.add\(r\.target\);\s*continue;/);
  assert.match(look, /streaming = new WeakSet\(\);\s*state\.observer = new Obs\(onMutations\);/, "a new observer starts a fresh cache");
}

console.log("v124-client: ok");
