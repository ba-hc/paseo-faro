import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

// A page just big enough for web.ts: elements by id, a title, no layout.
const nodes = new Map();
const element = (tag) => ({
  id: "",
  tagName: tag,
  style: {},
  textContent: "",
  attrs: {},
  setAttribute(k, v) { this.attrs[k] = v; },
  getAttribute(k) { return this.attrs[k] ?? null; },
  removeAttribute(k) { delete this.attrs[k]; },
  remove() { nodes.delete(this.id); },
});
const attach = (el) => nodes.set(el.id, el);
// Title observers watch <head>; the look's DOM pass watches <body>. Only the first must be one per window.
let observers = 0;
let bodyObservers = 0;
globalThis.document = {
  title: "Paseo",
  getElementById: (id) => nodes.get(id) ?? null,
  createElement: element,
  querySelector: () => null,
  querySelectorAll: () => [],
  documentElement: element("html"),
  styleSheets: [],
  head: { ...element("head"), appendChild: attach },
  body: { ...element("body"), appendChild: attach },
};
globalThis.getComputedStyle = () => ({ backgroundColor: "", getPropertyValue: () => "" });
// Live observers on <head>: the title's, and while a look is drawn, the one that keeps a newer look on screen.
const liveHead = new Set();
globalThis.MutationObserver = class {
  observe(target) {
    if (target === document.head) {
      observers++;
      liveHead.add(this);
    } else if (target === document.body) bodyObservers++;
  }
  disconnect() {
    liveHead.delete(this);
  }
};
let intervals = 0;
globalThis.setInterval = () => (intervals++, 0);
globalThis.clearInterval = () => undefined;

// Two hosts, two copies of Faro in one window.
const web = pathToFileURL(root + "/client/web.ts").href;
const a = await import(`${web}?host=a`);
const b = await import(`${web}?host=b`);
const { FARO_THEMES } = await import(pathToFileURL(root + "/client/themes.ts").href);
const theme = FARO_THEMES[0];
const colors = { surface0: "#f4efe9", foreground: "#1d1d1f", foregroundMuted: "#6b6b70", border: "#e2ddd6", accent: "#c8553d" };
const scenery = (image) => ({ image, canvas: "#f4efe9", light: true, level: "medium" });
const atmosphere = { kind: "fields", light: true, swatch: theme.swatch, dim: 0.08, fineScreen: true, grain: true, lite: false };
const paints = () => ["faro-chrome", "faro-scenery", "faro-atmosphere"].filter((id) => nodes.has(id));

// 1. The copy that isn't drawing stops (the other host reloads): the look stays.
a.applyChrome(colors, true);
a.applyScenery(scenery("data:a"));
a.applyAtmosphere(atmosphere);
assert.deepEqual(paints(), ["faro-chrome", "faro-scenery", "faro-atmosphere"]);
b.releaseLook();
assert.deepEqual(paints(), ["faro-chrome", "faro-scenery", "faro-atmosphere"]);
assert.match(nodes.get("faro-scenery").textContent, /data:a/);

// 2. The copy that drew last stops: the other copy's look comes back.
b.applyScenery(scenery("data:b"));
assert.match(nodes.get("faro-scenery").textContent, /data:b/);
b.releaseLook();
assert.match(nodes.get("faro-scenery").textContent, /data:a/);
assert.deepEqual(paints(), ["faro-chrome", "faro-scenery", "faro-atmosphere"]);

// 3. The last copy stops: the page is clean.
a.releaseLook();
assert.deepEqual(paints(), []);
assert.equal(nodes.has("faro-grain"), false);

// 1.8.1: the look follows the page with an observer on <body>, not a polling clock.
assert.ok(bodyObservers >= 1);
assert.equal(intervals, 0);

// 4. An explicit "no painting" from the copy that draws is respected.
a.applyScenery(scenery("data:a"));
a.applyScenery(null);
assert.equal(nodes.has("faro-scenery"), false);
a.releaseLook();

// 5. One title count for the window, whichever copy sets it, and one observer.
a.setTitleBadge(2);
assert.equal(document.title, "(2) Paseo");
b.setTitleBadge(1);
assert.equal(document.title, "(1) Paseo");
b.setTitleBadge(0);
assert.equal(document.title, "Paseo");
assert.equal(liveHead.size, 1, "one title observer for the window, and no look observer once every look is released");

// Presence: focused and touched counts; a focused window left alone for 2 minutes doesn't.
{
  const listeners = {};
  const on = (type, fn) => (listeners[type] ??= new Set()).add(fn);
  const off = (type, fn) => listeners[type]?.delete(fn);
  const fire = (type) => [...(listeners[type] ?? [])].forEach((fn) => fn());
  let hasFocus = true;
  Object.assign(document, { visibilityState: "visible", hasFocus: () => hasFocus, addEventListener: on, removeEventListener: off });
  Object.assign(globalThis, { addEventListener: on, removeEventListener: off });
  let clock = 0;
  const reports = [];
  const stop = a.watchPresence((v) => reports.push(v), () => clock);
  assert.deepEqual(reports, [true]);
  hasFocus = false;
  fire("blur");
  assert.deepEqual(reports, [true, false]);
  hasFocus = true;
  fire("focus");
  assert.deepEqual(reports, [true, false, true]);
  clock = 3 * 60_000;
  fire("visibilitychange");
  assert.equal(reports.at(-1), false, "untouched for 3 minutes: unattended");
  fire("keydown");
  assert.equal(reports.at(-1), true, "a key brings it back");
  stop();
  assert.equal(reports.at(-1), false, "cleanup reports gone");
  assert.equal(listeners.keydown.size, 0);
}

console.log("look: ok");
