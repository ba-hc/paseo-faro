import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// Paseo 0.19.1 renders its own modals into #overlay-root with a global focus trap; a react-native
// <Modal> (react-native-web's ModalFocusTrap) next to it ping-pongs focus forever and freezes the
// renderer. client/web/overlay.ts detects a host overlay; every RN Modal in client/ yields to one.

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const O = await import(pathToFileURL(root + "/client/web/overlay.ts").href);

// A tiny DOM: elements with children, getElementById / querySelector over the tree, and a
// MutationObserver whose records the test delivers by hand.
const observers = new Set();
class FakeObserver {
  constructor(cb) {
    this.cb = cb;
    this.targets = [];
  }
  observe(target, opts) {
    this.targets.push({ target, opts });
    observers.add(this);
  }
  disconnect() {
    this.targets = [];
    observers.delete(this);
  }
}
const mutate = (target) => {
  for (const o of [...observers]) if (o.targets.some((t) => t.target === target)) o.cb([]);
};

function el(tag, attrs = {}) {
  return {
    tagName: tag.toUpperCase(),
    id: attrs.id ?? "",
    attrs,
    children: [],
    parentElement: null,
    appendChild(n) {
      n.parentElement = this;
      this.children.push(n);
      mutate(this);
      return n;
    },
  };
}
const walk = function* (n) {
  for (const k of n.children) {
    yield k;
    yield* walk(k);
  }
};
function makeDoc() {
  const body = el("body");
  return {
    body,
    getElementById: (id) => [...walk(body)].find((n) => n.id === id) ?? null,
    querySelector: (sel) => {
      const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      if (!m) return null;
      return [...walk(body)].find((n) => n.attrs["data-testid"] === m[1]) ?? null;
    },
  };
}
const fresh = () => {
  observers.clear();
  globalThis.document = makeDoc();
  globalThis.MutationObserver = FakeObserver;
  return globalThis.document;
};

// hostOverlayOpen
{
  delete globalThis.document;
  assert.equal(O.hostOverlayOpen(), false, "no document: not web");

  const doc = fresh();
  assert.equal(O.hostOverlayOpen(), false, "no #overlay-root");
  const overlay = doc.body.appendChild(el("div", { id: "overlay-root" }));
  assert.equal(O.hostOverlayOpen(), false, "empty #overlay-root");
  overlay.appendChild(el("div"));
  assert.equal(O.hostOverlayOpen(), true, "populated #overlay-root");

  const d2 = fresh();
  d2.body.appendChild(el("div")).appendChild(el("div", { "data-testid": "plugin-execution-approval" }));
  assert.equal(O.hostOverlayOpen(), true, "plugin execution approval anywhere");

  globalThis.document = { getElementById: () => { throw new Error("boom"); }, querySelector: () => null, body: el("body") };
  assert.equal(O.hostOverlayOpen(), false, "a throwing DOM reads as closed");
  console.log("ok: hostOverlayOpen");
}

// watchHostOverlay
{
  // Not web: a no-op.
  delete globalThis.document;
  let n = 0;
  const off = O.watchHostOverlay(() => n++);
  assert.equal(typeof off, "function");
  off();
  assert.equal(n, 0);

  // Already open: called at once, synchronously, and nothing is left observing.
  let doc = fresh();
  doc.body.appendChild(el("div", { id: "overlay-root" })).appendChild(el("div"));
  n = 0;
  O.watchHostOverlay(() => n++);
  assert.equal(n, 1, "already open: immediate call");
  assert.equal(observers.size, 0, "no observer when already open");

  // A child added to an existing #overlay-root.
  doc = fresh();
  const overlay = doc.body.appendChild(el("div", { id: "overlay-root" }));
  n = 0;
  const stop = O.watchHostOverlay(() => n++);
  assert.equal(n, 0);
  assert.equal(observers.size, 1);
  overlay.appendChild(el("div"));
  assert.equal(n, 1, "fires when #overlay-root gets a child");
  assert.equal(observers.size, 0, "disconnects on fire");
  overlay.appendChild(el("div"));
  mutate(doc.body);
  assert.equal(n, 1, "fires only once");
  stop();
  stop();

  // #overlay-root appended to body later, already populated.
  doc = fresh();
  n = 0;
  O.watchHostOverlay(() => n++);
  const late = el("div", { id: "overlay-root" });
  late.children.push(el("div"));
  doc.body.appendChild(late);
  assert.equal(n, 1, "fires when a populated #overlay-root lands in body");

  // #overlay-root appended empty, filled afterwards: the observer picks it up.
  doc = fresh();
  n = 0;
  O.watchHostOverlay(() => n++);
  const empty = doc.body.appendChild(el("div", { id: "overlay-root" }));
  assert.equal(n, 0);
  empty.appendChild(el("div"));
  assert.equal(n, 1, "follows an #overlay-root that arrived empty");

  // The approval appearing directly under body.
  doc = fresh();
  n = 0;
  O.watchHostOverlay(() => n++);
  doc.body.appendChild(el("div", { "data-testid": "plugin-execution-approval" }));
  assert.equal(n, 1, "fires for the plugin execution approval");

  // Unsubscribe stops future triggers.
  doc = fresh();
  const ov = doc.body.appendChild(el("div", { id: "overlay-root" }));
  n = 0;
  const unsub = O.watchHostOverlay(() => n++);
  unsub();
  assert.equal(observers.size, 0, "cleanup disconnects");
  ov.appendChild(el("div"));
  assert.equal(n, 0, "no call after cleanup");
  unsub();
  console.log("ok: watchHostOverlay");
}

// Invariant: every client file with a react-native Modal guards it.
{
  const dir = root + "/client";
  const files = (await readdir(dir)).filter((f) => f.endsWith(".tsx"));
  const guarded = [];
  for (const f of files) {
    const src = await readFile(`${dir}/${f}`, "utf8");
    const rn = [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']react-native["']/g)];
    if (!rn.some((m) => /(^|[\s,])Modal([\s,]|$)/.test(m[1]))) continue;
    guarded.push(f);
    assert.match(src, /\bhostOverlayOpen\(/, `${f}: a react-native Modal must check hostOverlayOpen()`);
    assert.match(src, /\bwatchHostOverlay\(/, `${f}: a react-native Modal must yield via watchHostOverlay()`);
  }
  for (const f of ["intro.tsx", "popover.tsx", "pins.tsx", "visual.tsx"]) assert.ok(guarded.includes(f), `${f} is scanned`);
  console.log("ok: every react-native Modal is guarded", guarded.join(", "));
}

console.log("overlay-guard: ok");
