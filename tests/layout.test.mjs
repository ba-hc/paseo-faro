import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");

// Just enough of a browser: storage, a document, and a reload that is counted, not run.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({ style: {}, setAttribute() {}, remove() {} }),
  querySelector: () => null,
  querySelectorAll: () => [],
  head: { appendChild() {} },
  body: { appendChild() {} },
};
let reloads = 0;
globalThis.location = { reload: () => reloads++ };
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn) => (fn(), 0);

const { applyFaroLayout, restoreLayout, hasLayoutBackup, applyFontOnce } = await import(pathToFileURL(root + "/client/web.ts").href);
const KEY = "@paseo:app-settings";
const settings = () => JSON.parse(store.get(KEY) ?? "{}");

try {
  // 1. Loading Faro changes nothing: the layout is a button now, not a one-time preset.
  const mine = {
    theme: "light",
    contentMaxWidth: 900,
    sidebarNavItems: [
      { key: "history", visible: false },
      { key: "plugin:paseo-desk:inbox", visible: true },
      { key: "plugin:faro:home", visible: true },
    ],
    sidebarFooterItems: [{ key: "plugin:paseo-desk:status", visible: true }],
  };
  store.set(KEY, JSON.stringify(mine));
  assert.equal(applyFontOnce(), false, "no old Faro font, nothing to move");
  assert.deepEqual(settings(), mine, "loading Faro leaves your settings alone");
  assert.equal(hasLayoutBackup(), false);

  // 2. Apply: Faro's layout, with your hidden items still hidden and other plugins' items kept.
  assert.equal(applyFaroLayout(), true);
  assert.equal(reloads, 1);
  const applied = settings();
  assert.equal(applied.theme, "plugin");
  assert.equal(applied.contentMaxWidth, 680);
  assert.deepEqual(applied.sidebarFooterItems, mine.sidebarFooterItems, "the footer is not Faro's to touch");
  const nav = Object.fromEntries(applied.sidebarNavItems.map((i) => [i.key, i.visible]));
  assert.equal(nav.history, false, "hidden stays hidden");
  assert.equal(nav["plugin:paseo-desk:inbox"], true, "another plugin's item stays visible");
  assert.equal(applied.sidebarNavItems[0].key, "plugin:faro:home");
  assert.equal(hasLayoutBackup(), true);

  // 3. Applying again changes nothing and keeps the first backup (your layout, not Faro's).
  assert.equal(applyFaroLayout(), false);
  assert.equal(reloads, 1);

  // 4. Restore puts back exactly what was there, removes keys that weren't, and drops the backup.
  assert.equal(restoreLayout(), true);
  assert.equal(reloads, 2);
  assert.deepEqual(settings(), mine);
  assert.equal(hasLayoutBackup(), false);
  assert.equal(restoreLayout(), false, "nothing left to restore");
} finally {
  globalThis.setTimeout = realTimeout;
}
console.log("layout: all passed");
