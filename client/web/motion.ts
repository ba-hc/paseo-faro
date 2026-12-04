import { EASE, EASE_OUT, SPRING_CSS, SPRING_MOVE_CSS } from "../tokens";
import { ASLEEP_CSS } from "./chrome-css";
import { ObserverCtor, docRef, isWeb, motionOff, shared, winRef } from "./state";
import { ASLEEP_ATTR, AWAKE_IDLE_MS, BOOT_IN_MS, PIXEL_MS, PIXEL_ORDER, type FaroElement, type WebState } from "./types";

const MOTION_ID = "faro-motion";
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
const MORPH_MAX_MS = 360;
const MORPH_QUIET_MS = 40;

type Awake = { asleep: boolean; inputAt: number; listeners: Set<() => void>; stop: (() => void) | null };
type FlipNode = {
  children: ArrayLike<FlipNode>;
  offsetLeft: number;
  offsetTop: number;
  animate?(keyframes: Array<Record<string, string>>, options: { duration: number; easing: string; composite?: string }): unknown;
};

const awake = () => shared<Awake>("__faroAwake", () => ({ asleep: false, inputAt: Date.now(), listeners: new Set(), stop: null }));
const motionUsers = () => shared("__faroMotionUsers", () => new Set<string>());

export function pageAsleep(): boolean {
  return awake().asleep;
}

function refreshAwake(): void {
  const a = awake();
  const doc = docRef();
  const asleep = doc?.visibilityState === "hidden" || doc?.hasFocus?.() === false || Date.now() - a.inputAt > AWAKE_IDLE_MS;
  if (asleep === a.asleep) return;
  a.asleep = asleep;
  if (isWeb()) {
    if (asleep) doc?.documentElement.setAttribute(ASLEEP_ATTR, "");
    else doc?.documentElement.removeAttribute(ASLEEP_ATTR);
  }
  for (const listener of Array.from(a.listeners)) listener();
}

export function onAwakeChange(listener: () => void): () => void {
  const a = awake();
  a.listeners.add(listener);
  if (!a.stop) {
    const doc = docRef();
    const win = winRef() as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      refreshAwake();
      if (timer) clearTimeout(timer);
      if (!a.asleep) {
        timer = setTimeout(check, Math.max(1000, AWAKE_IDLE_MS - (Date.now() - a.inputAt) + 50));
        (timer as { unref?: () => void }).unref?.();
      }
    };
    const onInput = () => {
      a.inputAt = Date.now();
      if (a.asleep) check();
    };
    win.addEventListener?.("focus", check);
    win.addEventListener?.("blur", check);
    doc?.addEventListener?.("visibilitychange", check);
    for (const type of INPUT_EVENTS) win.addEventListener?.(type, onInput);
    a.stop = () => {
      if (timer) clearTimeout(timer);
      win.removeEventListener?.("focus", check);
      win.removeEventListener?.("blur", check);
      doc?.removeEventListener?.("visibilitychange", check);
      for (const type of INPUT_EVENTS) win.removeEventListener?.(type, onInput);
    };
    check();
  }
  return () => {
    a.listeners.delete(listener);
    if (a.listeners.size) return;
    a.stop?.();
    a.stop = null;
    a.asleep = false;
    if (isWeb()) docRef()?.documentElement.removeAttribute(ASLEEP_ATTR);
  };
}

function motionCss(): string {
  const steps = PIXEL_ORDER.map((cell, step) => `[data-faro-px="${cell}"] { animation-delay: ${Math.round((step * PIXEL_MS) / 6 - PIXEL_MS)}ms; }`).join("\n");
  return `
@keyframes faro-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes faro-px { 0% { opacity: 0.25; } 8.3% { opacity: 1; } 26.7% { opacity: 0.25; } 100% { opacity: 0.25; } }
[data-faro-pulse] { animation: faro-pulse 1.5s ease-in-out infinite; will-change: opacity; }
[data-faro-px] { opacity: 0.25; animation: faro-px ${PIXEL_MS}ms linear infinite; }
${steps}
@keyframes faro-boot { from { opacity: 0; transform: translateX(-10px); } }
[data-faro-boot] { animation: faro-boot ${BOOT_IN_MS}ms ${EASE} backwards; animation-delay: var(--faro-delay, 0ms); }
@keyframes faro-pop { 0% { opacity: 0; transform: scale(0.3); } 30% { opacity: 1; } 55% { transform: scale(1.14); } 80% { transform: scale(0.97); } 100% { opacity: 1; transform: scale(1); } }
[data-faro-pop] { animation: faro-pop 520ms ${EASE_OUT} backwards; }
@keyframes faro-logo { 0%, 100% { opacity: 1; transform: scaleX(1); } 50% { opacity: 0.45; transform: scaleX(0.78); } }
[data-faro-logo] { animation: faro-logo 3.2s cubic-bezier(0.32, 0.72, 0, 1) infinite; will-change: opacity, transform; }
@keyframes faro-flow-x { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@keyframes faro-flow-y { from { background-position: 0 0; } to { background-position: 0 -200%; } }
[data-faro-flow="x"] { background-size: 200% 100% !important; animation: faro-flow-x 1.6s steps(32) infinite; }
[data-faro-flow="y"] { background-size: 100% 200% !important; animation: faro-flow-y 2s steps(40) infinite; }
@keyframes faro-thk { 0%, 70%, 100% { opacity: 0.3; transform: translateY(0); } 35% { opacity: 1; transform: translateY(-2.5px); } }
@keyframes faro-cmp-a { 0%, 100% { transform: translateX(-3px); opacity: 0.5; } 45%, 60% { transform: translateX(1px); opacity: 1; } }
@keyframes faro-cmp-b { 0%, 100% { transform: translateX(3px); opacity: 0.5; } 45%, 60% { transform: translateX(-1px); opacity: 1; } }
@keyframes faro-breath { 0%, 100% { opacity: 0; } 50% { opacity: 1; } }
@keyframes faro-settle { 0% { transform: scale(1); opacity: 1; } 45% { transform: scale(1.7); opacity: 0; } 46% { transform: scale(0.7); opacity: 0; } 100% { transform: scale(1); opacity: 1; } }
[data-faro-glyph="think"] { animation: faro-thk 1.2s cubic-bezier(0.2, 0.8, 0.2, 1) infinite both; }
[data-faro-glyph="cmp-a"] { animation: faro-cmp-a 2.4s cubic-bezier(0.2, 0.8, 0.2, 1) infinite both; }
[data-faro-glyph="cmp-b"] { animation: faro-cmp-b 2.4s cubic-bezier(0.2, 0.8, 0.2, 1) infinite both; }
[data-faro-glyph="wait"] { animation: faro-breath 2.4s cubic-bezier(0.2, 0.8, 0.2, 1) infinite both; }
[data-faro-glyph="settle"] { animation: faro-settle 1.4s cubic-bezier(0.215, 0.61, 0.355, 1) 2; }
@keyframes faro-enter { from { opacity: 0; transform: translateY(6px); } }
[data-faro-enter] { animation: faro-enter ${SPRING_CSS.ms}ms ${SPRING_CSS.easing} backwards; animation-delay: var(--faro-delay, 0ms); }
@keyframes faro-ping { from { opacity: 0.5; transform: scale(1); } to { opacity: 0; transform: scale(1.55); } }
[data-faro-ping] { animation: faro-ping 1.5s cubic-bezier(0.5, 1, 0.89, 1) infinite; will-change: transform, opacity; }
@keyframes faro-wave { 0% { opacity: 0.35; } 14% { opacity: 1; } 30%, 100% { opacity: 0.35; } }
[data-faro-wave] { animation: faro-wave var(--faro-dur, 1.9s) linear infinite; animation-delay: var(--faro-delay, 0ms); }
@keyframes faro-lane { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
[data-faro-lane] { animation: faro-lane 1.6s linear infinite; }
@keyframes faro-sk { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
[data-faro-sk] { animation: faro-sk 1.5s linear infinite; animation-delay: var(--faro-delay, 0ms); }
@property --faro-edge-l { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --faro-edge-r { syntax: "<length>"; inherits: false; initial-value: 28px; }
@keyframes faro-edges { 0% { --faro-edge-l: 0px; --faro-edge-r: 28px; } 12% { --faro-edge-l: 28px; } 88% { --faro-edge-r: 28px; } 100% { --faro-edge-l: 28px; --faro-edge-r: 0px; } }
[data-faro-edges="x"] {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 var(--faro-edge-l), #000 calc(100% - var(--faro-edge-r)), transparent);
  mask-image: linear-gradient(to right, transparent, #000 var(--faro-edge-l), #000 calc(100% - var(--faro-edge-r)), transparent);
}
@supports ((animation-timeline: scroll()) and (animation-range: 0% 100%)) {
  [data-faro-edges="x"] { animation: faro-edges linear both; animation-timeline: scroll(self inline); }
}
@supports (container-type: scroll-state) {
  [data-faro-stick] { position: sticky; top: 0; z-index: 2; container-type: scroll-state; }
  @container scroll-state(stuck: top) {
    [data-faro-stick] > * { background: var(--faro-stick-bg); -webkit-backdrop-filter: var(--faro-stick-blur); backdrop-filter: var(--faro-stick-blur); box-shadow: 0 1px 0 var(--faro-stick-line); }
  }
}
:root[data-faro-morph] { view-transition-name: none; }
:root[data-faro-morph]::view-transition-group(*) { animation-duration: ${SPRING_MOVE_CSS.ms}ms; animation-timing-function: ${SPRING_MOVE_CSS.easing}; }
:root[data-faro-morph]::view-transition-old(*), :root[data-faro-morph]::view-transition-new(*) { animation-duration: 150ms; height: 100%; object-fit: none; object-position: left top; }
:root[data-faro-morph]::view-transition-old(*):only-child { animation-duration: 110ms; }
:root[data-faro-morph]::view-transition-new(*):only-child { animation-duration: 220ms; animation-delay: 90ms; animation-fill-mode: both; }
${ASLEEP_CSS}
@media (prefers-reduced-motion: reduce) {
  [data-faro-pulse], [data-faro-logo], [data-faro-boot], [data-faro-pop] { animation: none; }
  [data-faro-px] { animation: none; opacity: 0.6; }
  [data-faro-flow] { animation: none; }
  [data-faro-glyph] { animation: none; }
  [data-faro-enter], [data-faro-ping], [data-faro-wave], [data-faro-lane], [data-faro-sk] { animation: none; }
}`;
}

export function watchLoops(state: WebState): void {
  state.loopsAwake ??= onAwakeChange(() => undefined);
}

export function ensureMotionCss(state: WebState): void {
  const doc = docRef();
  if (!isWeb() || !doc) return;
  watchLoops(state);
  const users = motionUsers();
  const el = doc.getElementById(MOTION_ID);
  if (users.has(state.owner) && el) return;
  users.add(state.owner);
  const style = el ?? doc.createElement("style");
  style.id = MOTION_ID;
  style.textContent = motionCss();
  if (!el) doc.head.appendChild(style);
}

export function releaseMotion(state: WebState): void {
  const users = motionUsers();
  users.delete(state.owner);
  if (users.size === 0) docRef()?.getElementById(MOTION_ID)?.remove();
}

export function flipList(node: unknown): () => void {
  const doc = docRef();
  const Obs = ObserverCtor();
  const list = node as FlipNode | null;
  if (!isWeb() || !doc || !list || typeof list.offsetTop !== "number" || !list.children || !Obs) return () => {};
  const places = new WeakMap<FlipNode, { x: number; y: number }>();
  const read = () => {
    for (const el of Array.from(list.children)) places.set(el, { x: el.offsetLeft, y: el.offsetTop });
  };
  read();
  const moves = new Obs(() => {
    if (doc.documentElement.getAttribute("data-faro-morph") !== null) {
      read();
      return;
    }
    for (const el of Array.from(list.children)) {
      const was = places.get(el);
      const x = el.offsetLeft;
      const y = el.offsetTop;
      places.set(el, { x, y });
      if (!was) continue;
      const dx = was.x - x;
      const dy = was.y - y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      el.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], {
        duration: SPRING_MOVE_CSS.ms,
        easing: SPRING_MOVE_CSS.easing,
        composite: "add",
      });
    }
  });
  moves.observe(node as FaroElement, { childList: true });
  const ResizeObs = (globalThis as { ResizeObserver?: new (cb: () => void) => { observe(t: unknown): void; disconnect(): void } }).ResizeObserver;
  const sizes = ResizeObs ? new ResizeObs(read) : null;
  sizes?.observe(node);
  return () => {
    moves.disconnect();
    sizes?.disconnect();
  };
}

export function stickyHead(state: WebState, node: unknown, bg: string, line: string, blur: boolean): void {
  const el = node as FaroElement | null;
  if (!isWeb() || !el?.setAttribute) return;
  ensureMotionCss(state);
  el.setAttribute("data-faro-stick", "");
  const style = el.style as { setProperty?: (name: string, value: string) => void };
  style.setProperty?.("--faro-stick-bg", bg);
  style.setProperty?.("--faro-stick-line", line);
  style.setProperty?.("--faro-stick-blur", blur ? "blur(20px) saturate(1.4)" : "none");
}

const morphName = (key: string) => `faro-vt-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

function nameMorphs(): void {
  const doc = docRef();
  if (!doc) return;
  const height = (globalThis as { innerHeight?: number }).innerHeight ?? 2000;
  const seen = new Set<string>();
  for (const el of Array.from(doc.querySelectorAll("[data-faro-vt]"))) {
    const box = el.getBoundingClientRect();
    const name = morphName(el.getAttribute("data-faro-vt") ?? "");
    if (box.width <= 0 || box.bottom < -40 || box.top > height + 40 || seen.has(name)) {
      el.style.viewTransitionName = "";
      continue;
    }
    seen.add(name);
    el.style.viewTransitionName = name;
  }
}

function clearMorphs(): void {
  const doc = docRef();
  if (!doc) return;
  for (const el of Array.from(doc.querySelectorAll("[data-faro-vt]"))) el.style.viewTransitionName = "";
  doc.documentElement.removeAttribute("data-faro-morph");
}

function settled(): Promise<void> {
  const doc = docRef();
  const Obs = ObserverCtor();
  if (!doc || !Obs) return Promise.resolve();
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let cap: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      watch.disconnect();
      if (quiet) clearTimeout(quiet);
      if (cap) clearTimeout(cap);
      resolve();
    };
    const watch = new Obs(() => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(done, MORPH_QUIET_MS);
    });
    watch.observe(doc.body, { childList: true, subtree: true, characterData: true });
    cap = setTimeout(done, MORPH_MAX_MS);
  });
}

export function viewMorph(state: WebState, update: () => void, still: boolean): void {
  const doc = docRef();
  if (!isWeb() || !doc || still || state.morphing || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  ensureMotionCss(state);
  state.morphing = true;
  doc.documentElement.setAttribute("data-faro-morph", "");
  nameMorphs();
  let ran = false;
  const end = () => {
    state.morphing = false;
    clearMorphs();
  };
  try {
    const run = doc.startViewTransition.call(doc, async () => {
      ran = true;
      update();
      await settled();
      nameMorphs();
    });
    run.ready?.catch(() => undefined);
    run.finished.then(end, end);
  } catch {
    end();
    if (!ran) update();
  }
}
export { motionOff };
