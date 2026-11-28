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
let observers = 0;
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
globalThis.MutationObserver = class {
  constructor() { observers++; }
  observe() {}
  disconnect() {}
};
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => undefined;

// Two hosts, two copies of Faro in one window.
const web = pathToFileURL(root + "/client/web.ts").href;
const a = await import(`${web}?host=a`);
const b = await import(`${web}?host=b`);
const { FARO_THEMES } = await import(pathToFileURL(root + "/client/themes.ts").href);
const theme = FARO_THEMES[0];
const colors = { surface0: "#f4efe9", foreground: "#1d1d1f", foregroundMuted: "#6b6b70", border: "#e2ddd6", accent: "#c8553d" };
const scenery = (image) => ({ image, canvas: "#f4efe9", side: "#efe7de", light: true, level: "medium" });
const paints = () => ["faro-chrome", "faro-scenery", "faro-atmosphere"].filter((id) => nodes.has(id));

// 1. The copy that isn't drawing stops (the other host reloads): the look stays.
a.applyChrome(colors, true);
a.applyScenery(scenery("data:a"));
a.applyAtmosphere(theme, "vivid", true, true);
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
assert.equal(observers, 1);

console.log("look: ok");
