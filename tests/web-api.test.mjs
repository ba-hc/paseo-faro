import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

// Minimal web DOM/BOM environment for testing createWeb(), multi-host isolation, openExternal & editorUrl.
const nodes = new Map();
const el = (tag) => ({
  id: "",
  tagName: tag,
  style: {},
  textContent: "",
  attrs: {},
  children: [],
  parentElement: null,
  setAttribute(k, v) { this.attrs[k] = v; },
  getAttribute(k) { return this.attrs[k] ?? null; },
  removeAttribute(k) { delete this.attrs[k]; },
  contains() { return false; },
  closest() { return null; },
  querySelectorAll() { return []; },
  getBoundingClientRect() { return { left: 0, right: 0, width: 0, top: 0, bottom: 0 }; },
  remove() { nodes.delete(this.id); },
});
globalThis.document = {
  title: "Paseo",
  getElementById: (id) => nodes.get(id) ?? null,
  createElement: el,
  querySelector: () => null,
  querySelectorAll: () => [],
  documentElement: el("html"),
  styleSheets: [],
  head: { ...el("head"), appendChild: (n) => nodes.set(n.id, n) },
  body: { ...el("body"), appendChild: (n) => nodes.set(n.id, n), insertBefore: (n) => nodes.set(n.id, n), firstElementChild: null },
};
globalThis.getComputedStyle = () => ({ backgroundColor: "", visibility: "", getPropertyValue: () => "" });
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const opened = [];
globalThis.window = {
  open(url) { opened.push(url); },
  addEventListener() {},
  removeEventListener() {},
};

const webMod = await import(pathToFileURL(root + "/client/web.ts").href);
const { editorUrl } = await import(pathToFileURL(root + "/client/logic.ts").href);

// 1. Export surface check: all expected 68+ public bindings exist on client/web.ts and createWeb().
const instanceA = webMod.createWeb();
const instanceB = webMod.createWeb();
assert.notEqual(instanceA, instanceB, "createWeb() returns distinct instances");
const expectedKeys = [
  "openExternal", "anchorRect", "isMacKeys", "installCaptainShortcut", "installNextShortcut",
  "routeOnScreen", "installShortcuts", "setTitleBadge", "BOOT_IN_MS", "PIXEL_ORDER", "PIXEL_MS",
  "ensureMotionCss", "flipList", "releaseLook", "currentThemeKey", "setAppQueryClient", "switchTheme",
  "toggledTheme", "rememberedIntro", "rememberIntro", "applyFontOnce", "holdNativePicker",
  "hasLayoutBackup", "applyFaroLayout", "restoreLayout", "applyChrome", "SIDE_GLASS", "MAIN_GLASS",
  "blobUrlFor", "applyScenery", "pageAsleep", "rippleBackdrop", "syncLook", "activeFaroTheme",
  "applyAtmosphere", "stickyHead", "viewMorph", "subscribeStrain", "strainVersion", "probeEffects",
  "liteEffects", "watchPresence", "dialogOnScreen", "installKeys", "setReviewing", "isBusy",
  "watchBusy", "SIDE_MARK", "applyHeaderLook", "narrowSideOnce", "applySideChrome", "setCrumbTitles",
  "pressPaseo", "pickSurfaceHost", "toggleSidebar", "showPaseoShortcuts", "pluginSideRows",
  "canPickFiles", "pickFiles",
];
for (const k of expectedKeys) {
  assert.ok(k in webMod, `client/web.ts missing export ${k}`);
  assert.ok(k in instanceA, `createWeb() missing property ${k}`);
}

// 2. Multi-host state isolation between createWeb() instances.
const colorsA = { surface0: "#f4efe9", foreground: "#1d1d1f", foregroundMuted: "#6b6b70", border: "#e2ddd6", accent: "#c8553d" };
const colorsB = { surface0: "#141418", foreground: "#ffffff", foregroundMuted: "#a0a0a8", border: "#2c2c34", accent: "#4e9af1" };
instanceA.applyChrome(colorsA, true);
assert.match(nodes.get("faro-chrome").textContent, /#c8553d/);
instanceB.applyChrome(colorsB, false);
assert.match(nodes.get("faro-chrome").textContent, /#4e9af1/);
instanceB.releaseLook();
assert.match(nodes.get("faro-chrome").textContent, /#c8553d/, "releasing instance B restores instance A chrome");
instanceA.releaseLook();
assert.equal(nodes.has("faro-chrome"), false);

// 3. openExternal strict allowlist check (allows https/vscode/cursor/zed/mailto; blocks javascript/data/vbscript/file).
opened.length = 0;
await instanceA.openExternal("javascript:alert(1)");
await instanceA.openExternal("  DATA:text/html,<script>alert(1)</script>");
await instanceA.openExternal("vbscript:msgbox(1)");
await instanceA.openExternal("file:///etc/passwd");
assert.equal(opened.length, 0, "unsafe schemes must never open");
await instanceA.openExternal("https://example.com/a?x=1");
await instanceA.openExternal("vscode://file/C:/repo/a.ts:10");
await instanceA.openExternal("mailto:user@example.com");
assert.equal(opened.length, 3, "safe web, mail, and editor schemes open");

// 4. editorUrl segment encoding preserves drive letters and escapes '#' and '?'.
assert.equal(editorUrl("vscode", "/work/app/page#2?.ts", 5), "vscode://file/work/app/page%232%3F.ts:5");
assert.equal(editorUrl("vscode", "C:\\work\\a b#1.ts", 3), "vscode://file/C:/work/a%20b%231.ts:3");

console.log("web-api: ok");
