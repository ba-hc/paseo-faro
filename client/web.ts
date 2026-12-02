import { Linking, Platform } from "react-native";
import type { Colors } from "./tokens";
import { EASE, EASE_FLUID, EASE_OUT, MONO, R, SANS, SPRING_CSS, SPRING_MOVE_CSS, alpha, channels, isLight, isStepped, markFor, neutral, setDarkLook, setStepped } from "./tokens";
import { monogram } from "./logic";
import { FARO_THEMES, pairOf, themeByKey, themeForSurface, type FaroTheme, type FaroThemeKey } from "./themes";
import { startHalftone, type Halftone } from "./halftone";
import { getMotionSetting, subscribeMotionSetting } from "./motion-mode";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface FaroStyle {
  [property: string]: unknown;
}
interface FaroElement {
  id: string;
  style: FaroStyle;
  textContent: string | null;
  tagName: string;
  offsetWidth: number;
  offsetHeight: number;
  children: ArrayLike<FaroElement>;
  parentElement: FaroElement | null;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  contains(node: FaroElement): boolean;
  closest(selector: string): FaroElement | null;
  querySelectorAll(selector: string): ArrayLike<FaroElement>;
  getBoundingClientRect(): { left: number; right: number; width: number; top: number; bottom: number };
  remove(): void;
  animate?(keyframes: Array<Record<string, string | number>>, options: { duration: number; easing: string }): { cancel(): void };
}
interface FaroRule {
  cssText: string;
  selectorText?: string;
  cssRules?: ArrayLike<FaroRule>;
}
declare const document: {
  getElementById(id: string): FaroElement | null;
  createElement(tag: string): FaroElement;
  querySelector(selector: string): FaroElement | null;
  querySelectorAll(selector: string): ArrayLike<FaroElement>;
  documentElement: FaroElement;
  styleSheets: ArrayLike<{ cssRules: ArrayLike<FaroRule> }>;
  head: FaroElement & { appendChild(node: FaroElement): void };
  title: string;
  body: FaroElement & { appendChild(node: FaroElement): void; insertBefore(node: FaroElement, before: FaroElement | null): void; firstElementChild: FaroElement | null };
};
declare function getComputedStyle(el: FaroElement): { backgroundColor: string; visibility: string; getPropertyValue(name: string): string };
declare const localStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
declare const location: { reload(): void };
type FaroMutation = { type: string; target: FaroElement };
declare class MutationObserver {
  constructor(callback: (records?: ArrayLike<FaroMutation>) => void);
  observe(target: FaroElement, options: { childList?: boolean; characterData?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[] }): void;
  disconnect(): void;
}
type KeyLike = {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
};

/**
 * The app loads one copy of Faro per connected host, all in this window. Anything they share on
 * the page (the look, the title count) lives on `globalThis`, so one copy stopping or reloading
 * doesn't wipe what another copy drew.
 */
function shared<T>(key: string, make: () => T): T {
  const g = globalThis as unknown as Record<string, T | undefined>;
  return (g[key] ??= make());
}
declare const window: {
  open(url: string, target: string, features: string): unknown;
  addEventListener(type: "keydown", listener: (event: KeyLike) => void, capture: boolean): void;
  removeEventListener(type: "keydown", listener: (event: KeyLike) => void, capture: boolean): void;
};
declare const navigator:
  | { platform?: string; userAgent?: string; hardwareConcurrency?: number; deviceMemory?: number; connection?: { saveData?: boolean } }
  | undefined;

const isWeb = () => Platform.OS === "web" && typeof document !== "undefined";

export async function openExternal(url: string): Promise<void> {
  if (Platform.OS === "web") {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(url);
}

/**
 * Where an element sits in the window, in CSS pixels, on web (a popover anchors to it). Null on
 * native and for anything that isn't an element; callers fall back to measureInWindow there.
 */
export function anchorRect(node: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!isWeb()) return null;
  const el = node as { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } } | null;
  const r = el?.getBoundingClientRect?.();
  return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
}

/** True on a Mac keyboard: shortcuts read ⌘ there and Ctrl elsewhere. */
export const isMacKeys = (): boolean => /Mac|iPhone|iPad/.test(navigator?.platform ?? navigator?.userAgent ?? "");

/**
 * Cmd+J on macOS, Ctrl+J elsewhere, while Mission Control is on screen: the captain's composer.
 * Core Paseo binds nothing on J. Paseo keeps screens mounted while hidden, so the key is only
 * taken while Mission is the screen you see; anywhere else it passes through. Returns the cleanup.
 */
export function installCaptainShortcut(open: () => void): () => void {
  if (!isWeb()) return () => undefined;
  const mac = isMacKeys();
  const listener = (e: KeyLike) => {
    if (e.code !== "KeyJ" || e.shiftKey || e.altKey || e.repeat || e.isComposing) return;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    if (!onScreen(document.body, '[data-testid="faro-mission"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    open();
  };
  window.addEventListener("keydown", listener, true);
  return () => window.removeEventListener("keydown", listener, true);
}

/**
 * Cmd+Shift+. on macOS, Ctrl+Shift+. elsewhere: the next agent waiting on you. Plugins have no
 * keybinding API, so it is a capturing keydown listener; core Paseo binds the combo without Shift.
 */
export function installNextShortcut(open: () => void): () => void {
  if (!isWeb()) return () => undefined;
  const mac = /Mac|iPhone|iPad/.test(navigator?.platform ?? navigator?.userAgent ?? "");
  const listener = (e: KeyLike) => {
    if (e.code !== "Period" || !e.shiftKey || e.altKey || e.repeat || e.isComposing) return;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    // Each host's copy of Faro listens too; one is enough.
    e.stopImmediatePropagation();
    open();
  };
  window.addEventListener("keydown", listener, true);
  return () => window.removeEventListener("keydown", listener, true);
}

/** The host and workspace on screen, from the URL (/h/<host>/workspace/<id>), web only. */
export function routeOnScreen(): { host: string; workspace: string | null } | null {
  const path = (globalThis as { location?: { pathname?: string } }).location?.pathname ?? "";
  const m = /^\/h\/([^/]+)(?:\/workspace\/([^/?#]+))?/.exec(path);
  if (!m) return null;
  try {
    return { host: decodeURIComponent(m[1]!), workspace: m[2] ? decodeURIComponent(m[2]) : null };
  } catch {
    return null;
  }
}

/**
 * Faro's other keys: Ctrl+M Mission Control (Ctrl on a Mac too: ⌘M minimises the window),
 * ⌘/Ctrl+Shift+L the same painting light or dark, ⌘/Ctrl+Shift+O the Overview panel of the
 * workspace on screen. Each host's copy listens; the copy serving the host on screen takes the
 * key, and stops it there. Returns the cleanup.
 */
export function installShortcuts(actions: { mission(): void; toggleLook(): void; overview(workspaceId: string): void }, host: () => string | null): () => void {
  if (!isWeb()) return () => undefined;
  const mac = isMacKeys();
  const listener = (e: KeyLike) => {
    if (e.altKey || e.repeat || e.isComposing) return;
    const route = routeOnScreen();
    const mine = host();
    if (route && mine && route.host !== mine) return;
    const ctrlOnly = e.ctrlKey && !e.metaKey;
    const mod = mac ? e.metaKey && !e.ctrlKey : ctrlOnly;
    let run: (() => void) | null = null;
    if (e.code === "KeyM" && !e.shiftKey && ctrlOnly) run = actions.mission;
    else if (e.code === "KeyL" && e.shiftKey && mod) run = actions.toggleLook;
    else if (e.code === "KeyO" && e.shiftKey && mod && route?.workspace) {
      const id = route.workspace;
      run = () => actions.overview(id);
    }
    if (!run) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    run();
  };
  window.addEventListener("keydown", listener, true);
  return () => window.removeEventListener("keydown", listener, true);
}

// ── Window title ──────────────────────────────────────────────────────────────────────────────

const BADGE = /^\(\d+\) /;
// One count and one observer for the window: two observers with different counts would keep
// rewriting the title after each other.
const titleState = () => shared("__faroTitle", () => ({ badge: 0, watch: null as MutationObserver | null }));

function paintTitle(): void {
  const { badge } = titleState();
  const base = document.title.replace(BADGE, "");
  const next = badge > 0 ? `(${badge}) ${base}` : base;
  if (document.title !== next) document.title = next;
}

/** "(2) Paseo" while agents wait on you, so the taskbar says it without opening the app. */
export function setTitleBadge(count: number): void {
  if (!isWeb()) return;
  const state = titleState();
  state.badge = count;
  paintTitle();
  // Paseo retitles the window on navigation; put the count back each time.
  if (!state.watch && typeof MutationObserver !== "undefined") {
    state.watch = new MutationObserver(paintTitle);
    state.watch.observe(document.head, { childList: true, characterData: true, subtree: true });
  }
}

// ── Who owns the look ─────────────────────────────────────────────────────────────────────────

// ── Motion ────────────────────────────────────────────────────────────────────────────────────

const MOTION_ID = "faro-motion";
/** How long a sidebar row takes to slide in at boot (sidebar.tsx). */
export const BOOT_IN_MS = 550;
export const PIXEL_ORDER = [0, 1, 2, 5, 4, 3];
export const PIXEL_MS = 1100;
/** The Faro copies in this window that drew a looping dot or loader; the last one out removes the rules. */
const motionUsers = () => shared("__faroMotionUsers", () => new Set<string>());

function motionCss(): string {
  const steps = PIXEL_ORDER.map((cell, step) => `[data-faro-px="${cell}"] { animation-delay: ${Math.round((step * PIXEL_MS) / 6 - PIXEL_MS)}ms; }`).join("\n");
  return `
@keyframes faro-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes faro-px { 0% { opacity: 0.25; } 8.3% { opacity: 1; } 26.7% { opacity: 0.25; } 100% { opacity: 0.25; } }
[data-faro-pulse] { animation: faro-pulse 1.5s ease-in-out infinite; will-change: opacity; }
[data-faro-px] { opacity: 0.25; animation: faro-px ${PIXEL_MS}ms linear infinite; }
${steps}
/* The sidebar's rows the first time the list shows: each slides in from 10px left, 26ms after the
   one above it (sidebar.tsx BootIn). The mark comes off when it ends, so a row that moves never replays it. */
@keyframes faro-boot { from { opacity: 0; transform: translateX(-10px); } }
[data-faro-boot] { animation: faro-boot ${BOOT_IN_MS}ms ${EASE} backwards; animation-delay: var(--faro-delay, 0ms); }
/* A status square pops in when it appears (ui.tsx StatusSquare); a waiting row hops twice (Bounce). */
@keyframes faro-pop { 0% { opacity: 0; transform: scale(0.3); } 30% { opacity: 1; } 55% { transform: scale(1.14); } 80% { transform: scale(0.97); } 100% { opacity: 1; transform: scale(1); } }
[data-faro-pop] { animation: faro-pop 520ms ${EASE_OUT} backwards; }
/* Faro's logo while agents work: the beam dims and narrows and comes back, 3.2s a cycle (art.tsx). */
@keyframes faro-logo { 0%, 100% { opacity: 1; transform: scaleX(1); } 50% { opacity: 0.45; transform: scaleX(0.78); } }
[data-faro-logo] { animation: faro-logo 3.2s cubic-bezier(0.32, 0.72, 0, 1) infinite; will-change: opacity, transform; }
/* Mission's tree: light runs along the links of agents at work. */
@keyframes faro-flow-x { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@keyframes faro-flow-y { from { background-position: 0 0; } to { background-position: 0 -200%; } }
[data-faro-flow="x"] { background-size: 200% 100% !important; animation: faro-flow-x 1.6s steps(32) infinite; }
[data-faro-flow="y"] { background-size: 100% 200% !important; animation: faro-flow-y 2s steps(40) infinite; }
/* The sidebar's state glyphs: thinking, compacting, waiting, and the ring a settled thread sheds. */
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
/* What used to run frame by frame in JavaScript: an entrance, the swarm's pings, waves and lanes,
   the skeleton's light. Each element sets its own delay (and length) as custom properties. */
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
/* A horizontal scroller's edges fade only where there is more to see, driven by its own scroll
   (scroll-driven animations: Chromium 115, Safari 26). Elsewhere the right edge fades. */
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
/* Layouts that morph: Faro's own View Transitions (the root carries data-faro-morph while one
   runs). The page itself isn't captured, so only the marked elements move; each glides on the
   spring, and its before and after keep their size instead of stretching. */
/* Section headers that stick while their rows pass under them, frosted once stuck (scroll-state
   queries, Chromium 133). Where those are missing the headers scroll as before. */
@supports (container-type: scroll-state) {
  [data-faro-stick] { position: sticky; top: 0; z-index: 2; container-type: scroll-state; }
  @container scroll-state(stuck: top) {
    [data-faro-stick] > * { background: var(--faro-stick-bg); -webkit-backdrop-filter: var(--faro-stick-blur); backdrop-filter: var(--faro-stick-blur); box-shadow: 0 1px 0 var(--faro-stick-line); }
  }
}
:root[data-faro-morph] { view-transition-name: none; }
:root[data-faro-morph]::view-transition-group(*) { animation-duration: ${SPRING_MOVE_CSS.ms}ms; animation-timing-function: ${SPRING_MOVE_CSS.easing}; }
:root[data-faro-morph]::view-transition-old(*), :root[data-faro-morph]::view-transition-new(*) { animation-duration: 150ms; height: 100%; object-fit: none; object-position: left top; }
/* What leaves goes quickly; what arrives waits for the rest to start moving, so the two never read on top of each other. */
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

/**
 * The keyframes behind the breathing dot and the pixel loader. Each copy writes its own rules the
 * first time it draws one, so an updated Faro replaces an older copy's CSS instead of inheriting
 * it; releaseLook removes them once no copy uses them.
 */
export function ensureMotionCss(): void {
  if (!isWeb()) return;
  watchLoops();
  const users = motionUsers();
  const el = document.getElementById(MOTION_ID);
  if (users.has(OWNER) && el) return;
  users.add(OWNER);
  const style = el ?? document.createElement("style");
  style.id = MOTION_ID;
  style.textContent = motionCss();
  if (!el) document.head.appendChild(style);
}

/**
 * FLIP for a list (First, Last, Invert, Play, as auto-animate does it): the place of each direct
 * child is remembered, and when children are added, removed or moved, the ones that moved start
 * where they were and glide to where they are, a transform on the compositor. New children are
 * left to their own entrance; a resize only refreshes the places. `composite: add` lets a second
 * move take over from one still running without a jump.
 */
/** What FLIP reads and writes on a list and its children (this file typechecks without the DOM library). */
interface FlipNode {
  children: ArrayLike<FlipNode>;
  offsetLeft: number;
  offsetTop: number;
  animate?(keyframes: Array<Record<string, string>>, options: { duration: number; easing: string; composite?: string }): unknown;
}
declare const ResizeObserver: (new (callback: () => void) => { observe(target: unknown): void; disconnect(): void }) | undefined;

export function flipList(node: unknown): () => void {
  const list = node as FlipNode | null;
  if (!isWeb() || !list || typeof list.offsetTop !== "number" || !list.children || typeof MutationObserver === "undefined") return () => {};
  const places = new WeakMap<FlipNode, { x: number; y: number }>();
  const read = () => {
    for (const el of Array.from(list.children)) places.set(el, { x: el.offsetLeft, y: el.offsetTop });
  };
  read();
  const moves = new MutationObserver(() => {
    // A View Transition is moving the rows already: only note where they are now.
    if (document.documentElement.getAttribute("data-faro-morph") !== null) {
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
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
  sizes?.observe(node);
  return () => {
    moves.disconnect();
    sizes?.disconnect();
  };
}

/** This copy's hold on the awake watcher, while it draws loops or the chrome (their CSS pauses asleep). */
let loopsAwake: (() => void) | null = null;
const watchLoops = (): void => {
  loopsAwake ??= onAwakeChange(() => undefined);
};

function releaseMotion(): void {
  const users = motionUsers();
  users.delete(OWNER);
  if (users.size === 0) document.getElementById(MOTION_ID)?.remove();
}

/**
 * `version`: the look this copy draws. Copies from before 1.12 have none. Two hosts can run two
 * Faro releases in one window; the newer look stays on screen when an older copy draws over it.
 */
type LookOwner = { at: number; restore: () => void; version?: number };
const LOOK_VERSION = 2;
/** Opens every stylesheet this copy writes, so an older copy's text over it can be told apart. */
const LOOK_MARK = `/* faro-look ${LOOK_VERSION} */`;
const lookOwners = () => shared("__faroLookOwners", () => new Map<string, LookOwner>());
const OWNER = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The copy that drew last owns the look; on release the look passes to the next-latest copy. */
function claimLook(): void {
  lookOwners().set(OWNER, { at: Date.now(), restore: restoreLook, version: LOOK_VERSION });
}

/** The copy that drew last is an older Faro (another host), and this copy has a look to show. */
function olderDrewLast(): boolean {
  if (!chromeState && !sceneryState && !atmosState) return false;
  let lastId = "";
  let last: LookOwner | null = null;
  for (const [id, owner] of lookOwners()) {
    if (!last || owner.at > last.at) {
      last = owner;
      lastId = id;
    }
  }
  return !!last && lastId !== OWNER && (last.version ?? 0) < LOOK_VERSION;
}

let reclaimTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * <head> changed: when an older copy just drew its look over this one, draw this one again once
 * its batch is done. A copy of the same release that drew last keeps the look.
 */
function onHeadMutations(): void {
  if (reclaimTimer || !olderDrewLast()) return;
  reclaimTimer = setTimeout(() => {
    reclaimTimer = null;
    if (olderDrewLast()) safely(restoreLook);
  }, 60);
}

function restoreLook(): void {
  applyChrome(chromeState?.c ?? null, chromeState?.glassy ?? false, chromeState?.lite ?? false);
  applyScenery(sceneryState);
  applyAtmosphere(atmosState);
}

/**
 * Entry cleanup. Another host's Faro may still be running in this window: hand the look back to
 * it instead of clearing the page under it. Clears only when no copy is left.
 */
export function releaseLook(): void {
  if (!isWeb()) return;
  releaseMotion();
  loopsAwake?.();
  loopsAwake = null;
  const owners = lookOwners();
  owners.delete(OWNER);
  chromeState = null;
  sceneryState = null;
  mainPane = null;
  atmosState = null;
  syncHalftone(null);
  syncLoop();
  for (const [id, owner] of [...owners].sort((a, b) => b[1].at - a[1].at)) {
    try {
      owner.restore();
      return;
    } catch {
      owners.delete(id);
    }
  }
  clearLook();
}

function clearLook(): void {
  for (const id of [CHROME_ID, DYN_ID, SCENERY_ID, SCENERY_FADE_ID, ...BACKDROP_LAYERS, ATMOS_STYLE_ID, FONTS_ID]) document.getElementById(id)?.remove();
  for (const attr of [GLASS, PANE]) for (const el of Array.from(document.querySelectorAll(`[${attr}]`))) el.removeAttribute(attr);
  uninstallGlow();
  syncHalftone(null);
  lastBubble = "";
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

// ── Themes ────────────────────────────────────────────────────────────────────────────────────

const APP_SETTINGS_KEY = "@paseo:app-settings";
const themeId = (key: FaroThemeKey) => `faro/theme/${key}`;

interface AppQueryClient {
  getQueryData(key: readonly unknown[]): unknown;
  setQueryData(key: readonly unknown[], value: unknown): unknown;
}
const APP_SETTINGS_QUERY = ["app-settings"] as const;

export function currentThemeKey(): FaroThemeKey | null {
  if (!isWeb() || typeof localStorage === "undefined") return null;
  const id = String(readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {}).pluginThemeId ?? "");
  return FARO_THEMES.find((t) => themeId(t.key) === id)?.key ?? null;
}

/** Switches the app to a Faro theme, in place when the app's settings query is reachable. */
/** The app's query client, set by the sidebar's Home row, so a shortcut can switch the theme live. */
let appQueryClient: AppQueryClient | null = null;
export function setAppQueryClient(client: AppQueryClient | null): void {
  appQueryClient = client;
}

/**
 * Switches Paseo to a Faro theme, live when the app's query client is at hand (else it reloads).
 * With `origin` (where you clicked, CSS px) the new look grows from there in a circle, and the
 * Dots backdrop ripples out from the same point.
 */
export function switchTheme(key: FaroThemeKey, queryClient: AppQueryClient | null, origin?: { x: number; y: number } | null): void {
  if (!isWeb() || typeof localStorage === "undefined") return;
  const patch = { theme: "plugin", pluginThemeId: themeId(key) };
  const client = queryClient ?? appQueryClient;
  const apply = (): boolean => {
    try {
      const stored = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
      localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...stored, ...patch }));
      const live = client?.getQueryData(APP_SETTINGS_QUERY);
      if (client && live && typeof live === "object") {
        client.setQueryData(APP_SETTINGS_QUERY, { ...(live as Record<string, unknown>), ...patch });
        return true;
      }
      setTimeout(() => location.reload(), 120);
    } catch {
      // Storage unavailable.
    }
    return false;
  };
  if (!origin || !client) {
    apply();
    return;
  }
  rippleBackdrop(origin.x, origin.y);
  revealFrom(origin, apply);
}

type ViewTransitionDoc = {
  startViewTransition?: (update: () => Promise<void>) => { ready: Promise<void>; finished: Promise<void> };
};
type Animatable = { animate?: (frames: Record<string, string[]>, options: { duration: number; easing: string; pseudoElement: string }) => unknown };
const REVEAL_MS = 780;
const REVEAL_STYLE_ID = "faro-reveal";

/**
 * A view transition whose new state grows as a circle from `origin` over 780 ms. Without view
 * transitions, or with reduced motion, the change lands at once.
 */
function revealFrom(origin: { x: number; y: number }, apply: () => boolean): void {
  const doc = document as unknown as ViewTransitionDoc;
  if (typeof doc.startViewTransition !== "function" || motionOff()) {
    apply();
    return;
  }
  const win = globalThis as unknown as { innerWidth?: number; innerHeight?: number };
  const w = win.innerWidth ?? 1440;
  const h = win.innerHeight ?? 900;
  const radius = Math.hypot(Math.max(origin.x, w - origin.x), Math.max(origin.y, h - origin.y));
  const style = document.getElementById(REVEAL_STYLE_ID) ?? document.createElement("style");
  style.id = REVEAL_STYLE_ID;
  style.textContent = "::view-transition-old(root), ::view-transition-new(root) { animation: none; mix-blend-mode: normal; }";
  if (!style.parentElement) document.head.appendChild(style);
  try {
    // The new theme renders through React and Faro's effects: give it two frames and a breath.
    const transition = doc.startViewTransition(
      () =>
        new Promise<void>((resolve) => {
          if (!apply()) return resolve();
          nextFrame(() => setTimeout(resolve, 40));
        }),
    );
    transition.ready
      .then(() => {
        (document.documentElement as unknown as Animatable).animate?.(
          { clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${Math.ceil(radius)}px at ${origin.x}px ${origin.y}px)`] },
          { duration: REVEAL_MS, easing: EASE_FLUID, pseudoElement: "::view-transition-new(root)" },
        );
      })
      .catch(() => undefined);
    transition.finished.then(() => style.remove()).catch(() => style.remove());
  } catch {
    style.remove();
    apply();
  }
}

/** Light ↔ dark: the same painting in the other appearance. From a non-Faro theme, Sunset or Aurora. */
export function toggledTheme(): FaroThemeKey {
  const current = currentThemeKey();
  const pair = current ? pairOf(current) : null;
  if (pair) return pair;
  return (themeByKey(current)?.appearance ?? "dark") === "light" ? "aurora" : "atardecer";
}

// ── App preset ────────────────────────────────────────────────────────────────────────────────

const RELOAD_AT_KEY = "faro:preset-reload-at";
/** Your Paseo layout as it was before "Apply Faro layout", so Restore can put it back. */
const LAYOUT_BACKUP_KEY = "faro:layout-backup";

const NAV_ORDER = ["plugin:faro:home", "plugin:faro:mission", "new-workspace", "search", "history", "schedules"];

/**
 * The Faro layout, applied only from Settings: Faro theme and fonts, collapsed tool turns, a calm
 * 700 px reading column, and Home and Mission Control first in the sidebar. It reorders the
 * sidebar but keeps what you hid hidden, and never touches another plugin's items.
 */
function preset(current: Record<string, unknown>): Record<string, unknown> {
  type Item = { key: string; visible: boolean };
  const items = (value: unknown): Item[] => (Array.isArray(value) ? (value as Item[]) : []);
  const had = items(current.sidebarNavItems);
  const nav = had.filter((item) => !NAV_ORDER.includes(item.key));
  const first = NAV_ORDER.map((key) => ({ key, visible: had.find((item) => item.key === key)?.visible ?? true }));
  const sidePane = (current.openInSidePane as Record<string, boolean> | undefined) ?? {};
  const pluginTheme = String(current.pluginThemeId ?? "");
  return {
    theme: "plugin",
    // v4: land on a theme with a painting. Dark stays dark (Aurora), anything else gets Atardecer.
    pluginThemeId: FARO_THEMES.some((t) => t.scenery && themeId(t.key) === pluginTheme)
      ? pluginTheme
      : pluginTheme === themeId("grafito") || current.theme === "dark"
        ? themeId("aurora")
        : themeId("atardecer"),
    uiFontFamily: SANS,
    monoFontFamily: MONO,
    chatDisplay: "collapseTurns",
    toolCallDetailLevel: "overview",
    autoExpandReasoning: false,
    contentMaxWidth: 700,
    contentFontSize: 15,
    openInSidePane: { ...sidePane, chatFiles: true, diffFiles: true, diffs: true },
    sidebarNavItems: [...first, ...nav],
  };
}

const INTRO_KEY = "faro:intro";

/**
 * Faro's settings arrive a moment after launch, and the intro must decide in the first frame: the
 * last value seen is kept here. Null on a first launch, and off the web.
 */
export function rememberedIntro(): boolean | null {
  if (!isWeb() || typeof localStorage === "undefined") return null;
  try {
    const v = localStorage.getItem(INTRO_KEY);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
}

export function rememberIntro(on: boolean): void {
  if (!isWeb() || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(INTRO_KEY, on ? "1" : "0");
  } catch {
    // Private windows can refuse storage; the intro then waits for the settings.
  }
}

const FONT_LEVEL_KEY = "faro:font-level";
const FONT_VERSION = 3;
/** Values earlier Faro presets set. A font or a width you picked yourself is left alone. */
const OLD_LOOK: Record<string, unknown[]> = {
  contentMaxWidth: [680],
  uiFontFamily: [
    "'Geist', 'Inter', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif",
  ],
  monoFontFamily: [
    "'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Consolas, monospace",
    "ui-monospace, 'SF Mono', 'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, monospace",
  ],
};

/** Moves clients on an older Faro font or reading column to the current one, once. */
export function applyFontOnce(): boolean {
  if (!isWeb() || typeof localStorage === "undefined") return false;
  try {
    if (Number(localStorage.getItem(FONT_LEVEL_KEY) ?? 0) >= FONT_VERSION) return false;
    localStorage.setItem(FONT_LEVEL_KEY, String(FONT_VERSION));
    const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
    const next: Record<string, unknown> = { uiFontFamily: SANS, monoFontFamily: MONO, contentMaxWidth: 700 };
    const patch = Object.fromEntries(Object.entries(next).filter(([key]) => (OLD_LOOK[key] ?? []).includes(current[key])));
    if (Object.keys(patch).length === 0) return false;
    localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
    return reloadSoon();
  } catch {
    return false;
  }
}

function reloadSoon(): boolean {
  const now = Date.now();
  if (now - Number(localStorage.getItem(RELOAD_AT_KEY) ?? 0) < 60_000) return false;
  localStorage.setItem(RELOAD_AT_KEY, String(now));
  setTimeout(() => location.reload(), 300);
  return true;
}

/** Paseo's model and effort controls, hidden while Faro's picker sits in the composer. */
const HIDE_PICKER_ID = "faro-hide-picker";
// One window loads a copy of Faro per host, and they share the style element: the count is shared too.
const pickerHolds = () => shared("__faroPickerHolds", () => ({ count: 0 }));

export function holdNativePicker(): () => void {
  if (!isWeb()) return () => undefined;
  pickerHolds().count++;
  if (!document.getElementById(HIDE_PICKER_ID)) {
    const el = document.createElement("style");
    el.id = HIDE_PICKER_ID;
    // Paseo measures plugin controls in an aria-hidden layer and moves them to a sheet when they
    // don't fit: its own picker stays until Faro's is really in the toolbar.
    const shown = `[data-testid="agent-controls-toolbar"]:has([data-testid="faro-chat-model"]:not([aria-hidden="true"] *))`;
    // Faro's controls take the model's place at the start of the row.
    el.textContent = [
      `${shown} [data-testid="combined-model-selector"], ${shown} [data-testid="agent-thinking-selector"] { display: none !important; }`,
      `${shown} > [data-testid="plugin-toolbar-items"] { order: -1; }`,
    ].join("\n");
    document.head.appendChild(el);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const holds = pickerHolds();
    holds.count = Math.max(0, holds.count - 1);
    if (holds.count === 0) document.getElementById(HIDE_PICKER_ID)?.remove();
  };
}

type LayoutBackup = { at: string; values: Record<string, unknown>; absent: string[] };

/** True when "Apply Faro layout" saved your layout and Restore can bring it back. */
export function hasLayoutBackup(): boolean {
  if (!isWeb() || typeof localStorage === "undefined") return false;
  try {
    return !!localStorage.getItem(LAYOUT_BACKUP_KEY);
  } catch {
    return false;
  }
}

/**
 * Applies the Faro layout to Paseo's own settings and reloads. Nothing changes until you ask: the
 * first apply saves the keys it touches, exactly as they were, so Restore puts them back.
 * Returns false when there was nothing to change.
 */
export function applyFaroLayout(): boolean {
  if (!isWeb() || typeof localStorage === "undefined") return false;
  const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
  const patch = preset(current);
  const changed = Object.entries(patch).some(([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value));
  if (!changed) return false;
  // Keep the first backup: applying twice must not overwrite your layout with Faro's.
  if (!localStorage.getItem(LAYOUT_BACKUP_KEY)) {
    const keys = Object.keys(patch);
    const backup: LayoutBackup = {
      at: new Date().toISOString(),
      values: Object.fromEntries(keys.filter((k) => k in current).map((k) => [k, current[k]])),
      absent: keys.filter((k) => !(k in current)),
    };
    localStorage.setItem(LAYOUT_BACKUP_KEY, JSON.stringify(backup));
  }
  localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
  // The layout carries the current fonts, so the font step has nothing left to do.
  localStorage.setItem(FONT_LEVEL_KEY, String(FONT_VERSION));
  setTimeout(() => location.reload(), 300);
  return true;
}

/** Puts back the layout saved by the first "Apply Faro layout", and reloads. */
export function restoreLayout(): boolean {
  if (!isWeb() || typeof localStorage === "undefined") return false;
  const backup = readJson<LayoutBackup | null>(LAYOUT_BACKUP_KEY, null);
  if (!backup || typeof backup !== "object" || !backup.values) return false;
  const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
  const next: Record<string, unknown> = { ...current, ...backup.values };
  for (const key of backup.absent ?? []) delete next[key];
  localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(next));
  localStorage.removeItem(LAYOUT_BACKUP_KEY);
  setTimeout(() => location.reload(), 300);
  return true;
}

// ── Chrome: Clonk-style chat, composer and panels (desktop and web only) ──────────────────────

const CHROME_ID = "faro-chrome";
const DYN_ID = "faro-chrome-dynamic";
const FONTS_ID = "faro-fonts";
const FONTS_URL =
  "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&family=Instrument+Serif:ital@0;1&family=Pixelify+Sans:wght@500;600&display=swap";

/**
 * Faro's fonts as one <link>, added once. An @import inside the chrome stylesheet was parsed again
 * on every theme change, and text flashed in the fallback font meanwhile.
 */
function ensureFonts(): void {
  if (document.getElementById(FONTS_ID)) return;
  const link = document.createElement("link");
  link.id = FONTS_ID;
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", FONTS_URL);
  document.head.appendChild(link);
}

type ChromeState = { c: Colors; glassy: boolean; lite: boolean } | null;
let chromeState: ChromeState = null;

/** Marks the row that holds the sidebar and the main pane, and the two panes, so they float apart. */
const PANE = "data-faro-pane";

/** `a` mixed toward `b` by `t`, as rgb(). */
function mixRgb(a: string, b: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(b) ?? [128, 128, 128];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i]! - v) * t)).join(", ")})`;
}

/**
 * Faro's chat and chrome over Paseo's: a raised composer with a beam that runs round it while you
 * type, a neutral bubble, prose on a reading rhythm, cards as raised sheets, and on wide windows the
 * sidebar and the main pane floating apart. `glassy`: a backdrop shows between the panes. `lite`:
 * light effects, no blur and no looping motion.
 */
export function applyChrome(c: Colors | null, glassy = false, lite = false): void {
  if (!isWeb()) return;
  claimLook();
  const existing = document.getElementById(CHROME_ID);
  chromeState = c ? { c, glassy, lite } : null;
  if (!c) {
    existing?.remove();
    document.getElementById(DYN_ID)?.remove();
    for (const el of Array.from(document.querySelectorAll(`[${PANE}]`))) el.removeAttribute(PANE);
    lastBubble = "";
    chromeBubble = null;
    syncLoop();
    return;
  }
  const light = isLight(c.surface0);
  const k = neutral(light);
  const lineStrong = light ? "rgba(0, 0, 0, 0.12)" : "rgba(255, 255, 255, 0.13)";
  // Radii from the token scale: round, or stepped on Pixel.
  const rComposer = `${R.composer}px`;
  const rCard = `${R.card}px`;
  const rControl = `${R.control}px`;
  const rChip = `${R.chip}px`;
  const rPane = isStepped() ? "6px" : "16px";
  const rPalette = isStepped() ? "10px" : "22px";
  // The prototype's neutral bubble: the theme speaks through its accent, not through grey fills.
  chromeBubble = rgbOf(k.bubble);
  // Between the floating panes: the backdrop when one shows, else a shade under the theme's own surface.
  const gap = glassy ? "transparent" : mixRgb(c.surface0, "#000000", light ? 0.05 : 0.42);
  const beam = light
    ? `conic-gradient(from var(--faro-beam), transparent 0deg 200deg, color-mix(in srgb, ${c.accent} 40%, transparent) 280deg, ${c.accent} 345deg, transparent 360deg)`
    : `conic-gradient(from var(--faro-beam), transparent 0deg 200deg, color-mix(in srgb, ${c.accent} 45%, transparent) 280deg, color-mix(in srgb, ${c.accent} 70%, #fff) 335deg, #fff 350deg, transparent 360deg)`;
  const glowFill = light ? `color-mix(in srgb, ${c.accent} 9%, transparent)` : `color-mix(in srgb, ${c.accent} 12%, rgba(255, 255, 255, 0.05))`;

  ensureFonts();
  installGlow();
  watchLoops();
  const style = existing ?? document.createElement("style");
  style.id = CHROME_ID;
  const css = `${LOOK_MARK}
:root { --faro-bubble-glass: ${k.bubble}; }
html, body {
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  font-optical-sizing: auto;
  font-feature-settings: "ss01", "cv11";
  letter-spacing: -0.006em;
}
::selection { background: color-mix(in srgb, ${c.accent} 26%, transparent); }
[data-faro-glass="clear"] { background-color: transparent !important; }

/* ── Floating panes: on a wide window the sidebar and the main pane float apart on the backdrop ── */
@media (min-width: 900px) {
  [${PANE}="row"] { padding: 8px !important; gap: 8px !important; box-sizing: border-box !important; background-color: ${gap} !important; }
  [${PANE}="side"] { border-radius: ${rPane} !important; box-shadow: ${k.shadowSide} !important; }
  [${PANE}="main"] { border-radius: ${rPane} !important; overflow: hidden !important; box-shadow: ${k.shadowWin} !important; }
  ${glassy ? `[${PANE}="main"][data-faro-screen="home"] { box-shadow: none !important; }` : ""}
}

/* Radii follow tokens.ts R: 20 floating, 18 the composers and bubbles, 14 cards, 12 controls, 6 badges. */
/* ── Composer: a raised sheet with a hairline and a soft drop; a beam runs round it while you type ── */
@property --faro-beam { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
@keyframes faro-beam { to { --faro-beam: 360deg; } }
[data-testid="message-input-root"], [data-faro-beam] { position: relative; }
[data-testid="message-input-root"] {
  border-radius: ${rComposer} !important;
  border-color: transparent !important;
  background-color: ${k.raised} !important;
  background-image: none !important;
  box-shadow: ${k.shadowComp} !important;
  transition: box-shadow 180ms ${EASE_OUT} !important;
}
[data-testid="message-input-root"]:focus-within { box-shadow: ${k.shadowCompFocus} !important; }
[data-testid="message-input-root"]::after, [data-faro-beam]::after {
  content: "";
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  padding: 1.5px;
  pointer-events: none;
  background: ${beam};
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  opacity: 0;
  transition: opacity 600ms ${EASE_FLUID};
}
/* The beam turns only where it shows: in the composer you type in, and round a card that asks for it.
   Stepped, ~25 repaints a second: a conic gradient through a mask is repainted, not composited. */
[data-faro-beam]::after { opacity: .9; animation: faro-beam 6s steps(150) infinite; }
[data-testid="message-input-root"]:focus-within::after, [data-faro-beam]:focus-within::after { opacity: 1; animation: faro-beam 3.6s steps(90) infinite; }
[data-testid="message-input-root"] textarea { font-size: 14px !important; line-height: 20px !important; letter-spacing: -0.006em; }
[data-testid="message-input-root"] textarea::placeholder { color: ${c.foregroundMuted}; opacity: .85; }

/* ── Messages: a neutral bubble for you, plain prose for the agent ── */
[data-testid="user-message"] { --colors-surface3: ${k.bubble}; }
[data-testid="user-message"] [dir="auto"] { font-size: 14.5px !important; line-height: 1.55 !important; letter-spacing: -0.006em; }
[data-testid="user-message-timestamp"], [data-testid="user-message-trailing-row"] { opacity: 0; transition: opacity 180ms ${EASE_OUT}; }
[data-testid="user-message"]:hover [data-testid="user-message-timestamp"],
[data-testid="user-message"]:hover [data-testid="user-message-trailing-row"] { opacity: 1; }
[data-testid="assistant-message"] { letter-spacing: -0.006em; }
[data-testid="assistant-message"] pre { border-radius: ${rControl} !important; background-color: ${k.code} !important; box-shadow: 0 0 0 1px ${k.line2}; }
[data-testid="assistant-message"] h1, [data-testid="assistant-message"] h2, [data-testid="assistant-message"] h3 { letter-spacing: -0.022em; font-weight: 600 !important; }

/* ── Prose: 14.5 on 1.7, semibold instead of bold, code in the text colour on a well ── */
[data-testid="assistant-message"] p, [data-testid="assistant-message"] li { font-size: 14.5px !important; line-height: 1.7 !important; }
[data-testid="assistant-message"] p { margin-bottom: 12px !important; }
[data-testid="assistant-message"] li + li { margin-top: 3px; }
[data-testid="assistant-message"] ul, [data-testid="assistant-message"] ol { padding-left: 18px !important; }
[data-testid="assistant-message"] li::marker { color: ${c.foregroundMuted}; }
[data-testid="assistant-message"] strong, [data-testid="assistant-message"] b { font-weight: 600 !important; }
[data-testid="assistant-message"] a { text-decoration: underline !important; text-decoration-color: ${alpha(c.accent, 0.35)} !important; text-underline-offset: 3px; }
[data-testid="assistant-message"] a:hover { text-decoration-color: ${c.accent} !important; }
[data-testid="assistant-message"] :not(pre) > code {
  color: ${alpha(c.foreground, 0.92)} !important;
  background-color: ${k.well} !important;
  box-shadow: 0 0 0 1px ${k.line2};
  font-family: ${MONO} !important;
  font-size: 12.5px !important;
  padding: 1px 5px !important;
  border-radius: 5px;
}
[data-testid="assistant-message"] a > code { color: inherit !important; }
[data-testid="assistant-message"] blockquote { border-left: 3px solid ${alpha(c.accent, 0.35)} !important; padding-left: 12px !important; color: ${c.foregroundMuted} !important; }
[data-faro-hide] { display: none !important; }

/* ── Work folds into one quiet line, like "› Worked for 8m" ── */
[data-testid="tool-call-group"], [data-testid="tool-call-badge"], [data-testid="turn-summary"] { opacity: .62; transition: opacity 180ms ${EASE_OUT}; }
[data-testid="tool-call-group"]:hover, [data-testid="tool-call-badge"]:hover, [data-testid="turn-summary"]:hover { opacity: 1; }
/* Copy, fork and timing show where a pointer can find them; a phone keeps them faint. */
[data-testid="turn-footer"] { opacity: .45; transition: opacity 180ms ${EASE_OUT}; }
@media (hover: hover) {
  [data-testid="turn-footer"] { opacity: 0; }
  [data-testid="turn-footer"]:hover, [data-testid="turn-footer"]:focus-within { opacity: .9; }
}

@keyframes faro-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
[data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] {
  background: linear-gradient(90deg, ${c.foregroundMuted} 0%, ${c.foregroundMuted} 40%, ${c.foreground} 50%, ${c.foregroundMuted} 60%, ${c.foregroundMuted} 100%);
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent !important;
  animation: faro-shimmer 2.2s steps(44) infinite;
}

/* ── Cards in the stream: a raised sheet with a hairline ── */
/* No backdrop-filter inside the chat scroller: the main pane is already frosted, and a blurred card */
/* there makes the GPU re-sample what is behind it on every scrolled frame. */
[data-testid="timeline-plan-card"], [data-testid="permission-plan-card"], [data-testid="permission-request-question"], [data-testid="turn-changes-card"] {
  border-radius: ${rCard} !important;
  border-color: transparent !important;
  background-color: ${k.raised} !important;
  background-image: none !important;
  box-shadow: ${k.shadowCard} !important;
}

/* ── Light that follows the cursor over Faro's cards ── */
[data-faro-glow] { position: relative; }
[data-faro-glow]::after, [data-faro-glow]::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  transition: opacity 350ms ${EASE_FLUID};
}
[data-faro-glow]::after { background: radial-gradient(240px circle at var(--faro-mx, 50%) var(--faro-my, 50%), ${glowFill}, transparent 62%); }
[data-faro-glow]::before {
  padding: 1px;
  background: radial-gradient(160px circle at var(--faro-mx, 50%) var(--faro-my, 50%), color-mix(in srgb, ${c.accent} 75%, #fff), transparent 70%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}
@media (hover: hover) { [data-faro-glow]:hover::after, [data-faro-glow]:hover::before { opacity: 1; } }

/* ── Chrome ── */
[data-testid="floating-header"] { -webkit-backdrop-filter: saturate(1.4) blur(16px); backdrop-filter: saturate(1.4) blur(16px); }
[data-testid="workspace-tabs-row"] [role="tab"], [data-testid="workspace-tabs-row"] [role="button"] { border-radius: 8px !important; }
[data-testid="sidebar-nav-scroll"] [role="button"], [data-testid="sidebar-pinned-list"] [role="button"],
[data-testid="sidebar-project-list"] [role="button"], [data-testid="sidebar-status-list-scroll"] [role="button"] { border-radius: 10px !important; }
/* The sidebar list fades into the footer instead of stopping at a hard edge. */
[data-testid="sidebar-nav-scroll"] {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
}

/* ── Command palette: a popover sheet, wide and calm ── */
[data-testid="command-center-panel"] {
  border-radius: ${rPalette} !important;
  border-color: transparent !important;
  background-color: ${k.pop} !important;
  background-image: none !important;
  -webkit-backdrop-filter: blur(40px) saturate(1.8);
  backdrop-filter: blur(40px) saturate(1.8);
  box-shadow: ${k.shadowPop}, 0 50px 100px -40px rgba(0, 0, 0, 0.45) !important;
}
/* Paseo's scrim is the panel's only unmarked sibling: lighter, and warm in light themes. */
div:has(> [data-testid="command-center-panel"]) > div:not([data-testid]) {
  background-color: ${light ? "rgba(20, 14, 10, 0.12)" : "rgba(0, 0, 0, 0.38)"} !important;
}
[data-testid="command-center-panel"] { width: 600px !important; max-width: calc(100vw - 32px) !important; }
/* Rows sit inset, with rounded highlights; the text keeps its line with the section titles. */
[data-testid="command-center-results"] button { border-radius: 9px !important; margin: 0 8px !important; padding-left: 8px !important; padding-right: 8px !important; }
[data-testid="command-center-input"] { font-size: 15px !important; letter-spacing: -0.01em; }
[data-testid="scroll-to-bottom-button"] { border-radius: ${rChip} !important; box-shadow: ${k.shadowPop} !important; }
[data-testid="context-window-meter"] { opacity: .8; }
[role="button"] {
  transition: background-color 180ms ${EASE_OUT}, border-color 180ms ${EASE_OUT}, box-shadow 180ms ${EASE_OUT}, opacity 150ms ${EASE_OUT},
    transform 200ms ${EASE_FLUID} !important;
}

/* Keyboard focus is visible: a ring in the accent, never on a mouse click (focus-visible). */
:focus-visible:not(input):not(textarea):not([contenteditable="true"]) {
  outline: 2px solid ${c.accent} !important;
  outline-offset: 2px !important;
}

/* Scrollbars stay out of sight until the pointer is over what scrolls, like macOS overlay bars. */
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: transparent; border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
*:hover::-webkit-scrollbar-thumb { background-color: ${lineStrong}; }
::-webkit-scrollbar-thumb:hover { background-color: ${alpha(c.foregroundMuted, 0.55)} !important; }

@media (prefers-reduced-motion: reduce) {
  [data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] { animation: none; color: ${c.foregroundMuted} !important; background: none; }
  [role="button"], [data-testid="message-input-root"] { transition: none !important; }
  [data-testid="message-input-root"]::after, [data-faro-beam]::after { animation: none; }
  [data-faro-glow]::after, [data-faro-glow]::before { display: none; }
}
${
  lite
    ? `/* Light effects: no blur anywhere and no looping motion. */
*, *::before, *::after { -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
[data-testid="message-input-root"]::after, [data-faro-beam]::after { animation: none !important; }
[data-testid="turn-working-indicator"] div[dir="auto"], [data-faro-shimmer] { animation: none !important; color: ${c.foregroundMuted} !important; background: none !important; }
[data-testid="command-center-panel"] { background-color: ${light ? "#FCFCFC" : "#232328"} !important; }`
    : ""
}
${ASLEEP_CSS}
`;
  // The same look again (equal colours in a new object): no new sheet to parse, no full pass.
  if (existing && existing.textContent === css) return;
  style.textContent = css;
  if (!existing) document.head.appendChild(style);
  lastBubble = "";
  lastRuleCount = -1;
  syncLoop();
}

/** The chrome's bubble fill as the browser reports it, so the bubble can be found under that tint. */
let chromeBubble: string | null = null;

// The user bubble has no test id of its own, so its class is found in the live stylesheet.
let lastBubble = "";
let lastRuleCount = -1;

/** `a` mixed into `base` at share `t`, as rgba with opacity `o`. */
function tint(a: string, base: string, t: number, o: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(base) ?? [128, 128, 128];
  const mix = y.map((v, i) => Math.round(v + (x[i]! - v) * t));
  return `rgba(${mix.join(", ")}, ${o})`;
}

function walkRules(list: ArrayLike<FaroRule>, visit: (rule: FaroRule) => void): void {
  for (const rule of Array.from(list)) {
    visit(rule);
    if (rule.cssRules) walkRules(rule.cssRules, visit);
  }
}

function refreshBubble(): void {
  if (!chromeState) return;
  let count = 0;
  const selectors: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: ArrayLike<FaroRule>;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    walkRules(rules, (rule) => {
      count++;
      const t = rule.cssText;
      const sel = rule.selectorText ?? "";
      if (sel.startsWith(".unistyles_") && t.includes("var(--colors-surface3)") && t.includes("border-top-right-radius")) selectors.push(sel);
    });
  }
  if (count === lastRuleCount) return;
  lastRuleCount = count;
  const key = selectors.join(",");
  if (!key || key === lastBubble) return;
  lastBubble = key;
  const scoped = selectors.map((sel) => `[data-testid="user-message"] ${sel}`).join(", ");
  let el = document.getElementById(DYN_ID);
  if (!el) {
    el = document.createElement("style");
    el.id = DYN_ID;
    document.head.appendChild(el);
  }
  el.textContent = `${scoped} {
  border-top-left-radius: ${R.composer}px !important;
  border-top-right-radius: ${R.composer}px !important;
  border-bottom-right-radius: ${R.badge}px !important;
  border-bottom-left-radius: ${R.composer}px !important;
  padding: 9px 14px !important;
  box-shadow: none !important;
}`;
}

// ── Scenery: the theme's painting behind glass panels ─────────────────────────────────────────

export type GlassLevel = "high" | "medium" | "low";
/**
 * `image`: the painting, or null for colour fields (the canvas alone, the fields layer over it).
 * `shade`: a veil over a painting made for the other appearance (Sunset at night, Aurora by day).
 * `lite`: light effects, near-solid sheets and no blur.
 */
export type SceneryConfig = { image: string | null; canvas: string; light: boolean; level: GlassLevel; shade?: string | null; lite?: boolean };

const SCENERY_ID = "faro-scenery";
const GLASS = "data-faro-glass";
let sceneryState: SceneryConfig | null = null;

/** The sidebar's glass per level, Clear, Frosted and Solid: a neutral fill and a blur. */
export const SIDE_GLASS: Record<GlassLevel, { dark: string; light: string; blur: number }> = {
  high: { dark: "rgba(22, 21, 28, 0.38)", light: "rgba(251, 248, 245, 0.42)", blur: 28 },
  medium: { dark: "rgba(14, 14, 19, 0.7)", light: "rgba(251, 249, 246, 0.74)", blur: 44 },
  low: { dark: "rgba(24, 23, 30, 0.92)", light: "rgba(251, 248, 245, 0.95)", blur: 70 },
};
/** The chat and Mission Control sit on one frosted sheet; Home has none, it is the backdrop itself. */
export const MAIN_GLASS = { dark: "rgba(13, 13, 17, 0.76)", light: "rgba(255, 255, 255, 0.8)", blur: 90 };
/** Light effects: near-solid sheets, no blur. */
const LITE_GLASS = { side: { dark: "rgba(24, 23, 29, 0.96)", light: "rgba(249, 246, 243, 0.96)" }, main: { dark: "rgba(21, 21, 24, 0.985)", light: "rgba(255, 255, 255, 0.985)" } };

/** Which screen the main pane shows, set by the DOM pass: "home", "mission" or "chat". */
const SCREEN = "data-faro-screen";

/** The painting as a blob: URL, so the stylesheet holds a short link, not the whole image in base64. */
let sceneryBlob: { source: string; url: string } | null = null;

/** Exported for tests. A data URL becomes a blob: URL (cached per source); anything else is kept. */
export function blobUrlFor(source: string): string {
  if (!source.startsWith("data:") || typeof URL === "undefined" || typeof URL.createObjectURL !== "function" || typeof atob !== "function") return source;
  if (sceneryBlob?.source === source) return sceneryBlob.url;
  const comma = source.indexOf(",");
  const head = source.slice(5, comma);
  if (comma < 0 || !head.endsWith(";base64")) return source;
  try {
    const bin = atob(source.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes as unknown as Blob], { type: head.slice(0, -";base64".length), lastModified: 0 }));
    const previous = sceneryBlob;
    sceneryBlob = { source, url };
    // The old image is released once nothing shows it: the stylesheet moves on at once, the
    // crossfade layer after its fade.
    if (previous) setTimeout(() => URL.revokeObjectURL(previous.url), SCENERY_FADE_MS + 250);
    return url;
  } catch {
    return source;
  }
}

function releaseSceneryBlob(): void {
  if (!sceneryBlob) return;
  const { url } = sceneryBlob;
  sceneryBlob = null;
  setTimeout(() => URL.revokeObjectURL(url), SCENERY_FADE_MS + 250);
}

const SCENERY_FADE_ID = "faro-scenery-fade";
const SCENERY_FADE_MS = 1000;
/** The painting on screen now (its URL and canvas), so a change can fade from it. */
let sceneryShown: { image: string; canvas: string; shade: string | null } | null = null;
/** First in <body>, so the backdrop's veil, screen and grain stay over the painting while it fades. */
const firstInBody = (): FaroElement | null => document.body.firstElementChild ?? null;

declare function matchMedia(query: string): { matches: boolean };
declare function requestAnimationFrame(fn: () => void): number;

/**
 * Switching paintings crossfades: the old one stays on a layer just above the page's background,
 * under everything else, and fades out over the new one. Reduced motion switches at once. The
 * painting sits on <html> alone (the canvas) with <body> clear: a body background would paint
 * over this layer, since body is not a stacking context.
 */
function fadeOutScenery(from: { image: string; canvas: string; shade: string | null } | null): void {
  document.getElementById(SCENERY_FADE_ID)?.remove();
  if (!from) return;
  try {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  } catch {
    return;
  }
  const el = document.createElement("div");
  el.id = SCENERY_FADE_ID;
  el.setAttribute("aria-hidden", "true");
  Object.assign(el.style, {
    position: "fixed",
    inset: "0",
    zIndex: "-1",
    pointerEvents: "none",
    background: `${from.shade ? `linear-gradient(${from.shade}, ${from.shade}), ` : ""}${from.canvas} url("${from.image}") center / cover no-repeat`,
    opacity: "1",
    transition: `opacity ${SCENERY_FADE_MS}ms ${EASE_FLUID}`,
  });
  if (typeof document.body.insertBefore === "function") document.body.insertBefore(el, firstInBody());
  else document.body.appendChild(el);
  const start = () => {
    el.style.opacity = "0";
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(start));
  else setTimeout(start, 16);
  setTimeout(() => el.remove(), SCENERY_FADE_MS + 80);
}

export function applyScenery(config: SceneryConfig | null): void {
  if (!isWeb()) return;
  claimLook();
  sceneryState = config;
  const existing = document.getElementById(SCENERY_ID);
  if (!config) {
    fadeOutScenery(sceneryShown);
    sceneryShown = null;
    existing?.remove();
    releaseSceneryBlob();
    for (const el of Array.from(document.querySelectorAll(`[${GLASS}]`))) el.removeAttribute(GLASS);
    syncLoop();
    return;
  }
  const tone = config.light ? "light" : "dark";
  const lite = !!config.lite;
  const sideFill = lite ? LITE_GLASS.side[tone] : SIDE_GLASS[config.level][tone];
  const mainFill = lite ? LITE_GLASS.main[tone] : MAIN_GLASS[tone];
  const sideBlur = lite ? "none" : `blur(${SIDE_GLASS[config.level].blur}px) saturate(1.2)`;
  const mainBlur = lite ? "none" : `blur(${MAIN_GLASS.blur}px) saturate(1.6)`;
  const k = neutral(config.light);
  const style = existing ?? document.createElement("style");
  style.id = SCENERY_ID;
  const image = config.image ? blobUrlFor(config.image) : null;
  // A new painting, the same one switching light and dark (its veil changes), or none at all, fades over.
  const shade = image ? (config.shade ?? null) : null;
  if (sceneryShown && (sceneryShown.image !== image || sceneryShown.shade !== shade)) fadeOutScenery(sceneryShown);
  sceneryShown = image ? { image, canvas: config.canvas, shade } : null;
  if (!image) releaseSceneryBlob();
  const html = image ? `${shade ? `linear-gradient(${shade}, ${shade}) fixed, ` : ""}${config.canvas} url("${image}") center / cover no-repeat fixed` : config.canvas;
  style.textContent = `${LOOK_MARK}
html { background: ${html} !important; }
body { background: transparent !important; }
:root:root { --colors-surface-sidebar: ${sideFill} !important; }
[${GLASS}="side"] { -webkit-backdrop-filter: ${sideBlur}; backdrop-filter: ${sideBlur}; }
[${GLASS}="main"] {
  background-color: ${mainFill} !important;
  -webkit-backdrop-filter: ${mainBlur};
  backdrop-filter: ${mainBlur};
  transition: background-color 260ms ${EASE_FLUID};
}
[${GLASS}="main"][${SCREEN}="home"] {
  background-color: transparent !important;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
[${GLASS}="clear"] { background-color: transparent !important; }
[${GLASS}="bubble"] {
  background-color: var(--faro-bubble-glass, ${k.bubble}) !important;
  border-top-left-radius: ${R.composer}px !important;
  border-top-right-radius: ${R.composer}px !important;
  border-bottom-right-radius: ${R.badge}px !important;
  border-bottom-left-radius: ${R.composer}px !important;
  box-shadow: none !important;
}
[data-testid="workspace-explorer-sidebar"] {
  background-color: ${sideFill} !important;
  -webkit-backdrop-filter: ${sideBlur};
  backdrop-filter: ${sideBlur};
}
`;
  if (!existing) document.head.appendChild(style);
  syncLoop();
}

/** Hex from a CSS variable, as the computed rgb() string. */
function rgbOf(hex: string): string | null {
  const m = /^#([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

const TRANSPARENT = "rgba(0, 0, 0, 0)";

/** Steps through display: contents wrappers (they measure 0) to the first real box. */
function solid(el: FaroElement): FaroElement {
  let node = el;
  for (let i = 0; i < 6 && node.offsetWidth === 0 && node.children.length === 1; i++) node = node.children[0]!;
  return node;
}
const KEEP = /message-input|composer|popover|menu|dialog|sheet|toast|tooltip|command-center/;
const PANES = /^(split-group-child|workspace-pane|workspace-deck-entry)/;

/**
 * Elements already looked at, so a pass only measures what is new. Both reset when the colours
 * they were checked against change (a theme switch) or the window is resized (a width verdict may
 * no longer hold); an element whose class changes (a new background) is looked at again.
 */
let layersSeen = new WeakSet<FaroElement>();
let layersKey = "";
let bubblesSeen = new WeakSet<FaroElement>();
let bubblesKey = "";

type Panes = { side: FaroElement | null; main: FaroElement; row: FaroElement | null };

/**
 * The sidebar panel (the first box under the sidebar's list that paints), the main pane to its
 * right, and the row that holds both. Null when neither is there.
 */
function findPanes(): Panes | null {
  const nav = document.querySelector('[data-testid="sidebar-nav-scroll"]');
  let side: FaroElement | null = null;
  let main: FaroElement | null = null;
  let row: FaroElement | null = null;
  if (nav) {
    const navRight = nav.getBoundingClientRect().right;
    let node: FaroElement | null = nav;
    for (let i = 0; node && node !== document.body && i < 30; i++) {
      if (!side && (node.getAttribute(GLASS) === "side" || node.getAttribute(PANE) === "side" || getComputedStyle(node).backgroundColor !== TRANSPARENT)) side = node;
      const parent: FaroElement | null = node.parentElement;
      if (parent) {
        const current: FaroElement = node;
        // The main column sits to the right of the sidebar, never inside it.
        const sibling = Array.from(parent.children)
          .filter((child) => child !== current && !child.contains(nav))
          .map(solid)
          .find((child) => child.offsetWidth > 280 && child.getBoundingClientRect().left >= navRight - 4);
        if (sibling) {
          row = parent;
          main = sibling;
          break;
        }
      }
      node = parent;
    }
  }
  if (!main) main = document.querySelector('[data-testid="wide-shell"]');
  return main ? { side, main, row } : null;
}

/** Marks the row, the sidebar and the main pane for the chrome's floating frame (wide windows). */
function framePanes(panes: Panes | null): void {
  if (!chromeState) return;
  const want = new Map<FaroElement, string>();
  if (panes?.row && panes.side) {
    want.set(panes.row, "row");
    want.set(panes.side, "side");
    want.set(panes.main, "main");
  }
  for (const el of Array.from(document.querySelectorAll(`[${PANE}]`))) if (!want.has(el)) el.removeAttribute(PANE);
  for (const [el, role] of want) if (el.getAttribute(PANE) !== role) el.setAttribute(PANE, role);
}

/**
 * Paseo stacks several opaque layers of its base colour. Mark them clear so the backdrop shows,
 * then give the sidebar and the main pane one glass sheet each.
 */
function glassify(panes: Panes | null): void {
  if (!sceneryState || !panes) return;
  const root = getComputedStyle(document.documentElement);
  const base = new Set(
    ["--colors-surface0", "--colors-surface-workspace", "--colors-background"]
      .map((v) => rgbOf(root.getPropertyValue(v)))
      .filter((v): v is string => !!v),
  );
  for (const navCard of ["rgb(242, 242, 242)", "rgb(18, 18, 18)", "rgb(1, 1, 1)"]) base.add(navCard);
  const key = [...base].join("|");
  if (key !== layersKey) {
    layersKey = key;
    layersSeen = new WeakSet();
  }
  const bg = (el: FaroElement) => getComputedStyle(el).backgroundColor;
  const mark = (el: FaroElement, role: string) => {
    if (el.getAttribute(GLASS) !== role) el.setAttribute(GLASS, role);
  };
  const { side, main, row } = panes;
  if (side) mark(side, "side");
  mark(main, "main");

  // Everything that holds the sidebar and the main pane together goes clear.
  for (let node = row ?? main.parentElement; node && node !== document.body; node = node.parentElement) {
    if (node.getAttribute(GLASS) !== "clear" && base.has(bg(node))) mark(node, "clear");
  }

  // Full-width layers inside the main pane that repaint the base colour go clear as well. A layer
  // seen before in another colour isn't measured again; its children still are.
  const width = main.offsetWidth;
  const queue: Array<{ el: FaroElement; depth: number }> = Array.from(main.children).map((el) => ({ el, depth: 0 }));
  let visited = 0;
  while (queue.length && visited < 900) {
    const { el, depth } = queue.shift()!;
    visited++;
    const tid = el.getAttribute("data-testid") ?? "";
    if ((KEEP.test(tid) && !tid.includes("dock")) || el.tagName === "INPUT" || el.tagName === "TEXTAREA") continue;
    // Wrappers with display: contents measure 0 but still hold the layers below.
    const wrapper = el.offsetWidth === 0;
    if (!wrapper && el.offsetWidth < width * 0.85 && !PANES.test(tid)) continue;
    if (!wrapper && el.getAttribute(GLASS) !== "clear" && !layersSeen.has(el)) {
      if (base.has(bg(el))) mark(el, "clear");
      else layersSeen.add(el);
    }
    if (depth < 40) for (const child of Array.from(el.children)) queue.push({ el: child, depth: depth + 1 });
  }
  markBubbles(root);
}

/** The main pane the last full pass found: the screen mark follows navigation on it between passes. */
let mainPane: FaroElement | null = null;

/**
 * Which screen the main pane shows. Paseo keeps screens mounted while hidden, so "Home is in the
 * pane" isn't "Home is on screen": the glass follows the screen you see.
 */
function markScreen(main: FaroElement): void {
  const screen = onScreen(main, '[data-testid="faro-home"]')
    ? "home"
    : onScreen(main, '[data-testid="faro-mission"]')
      ? "mission"
      : onScreen(main, '[data-testid="faro-inbox"]')
        ? "inbox"
        : "chat";
  if (main.getAttribute(SCREEN) !== screen) main.setAttribute(SCREEN, screen);
  if (screen !== backdropScreen) {
    backdropScreen = screen;
    holdBackdrop();
  }
}

/** A navigator on the main pane's path: the box that holds its screens, and the one showing. */
type ScreenLevel = { box: FaroElement; shown: FaroElement };
/** The main pane's path down to the screen on show, and every element on it. */
type ScreenPath = { pane: FaroElement; levels: ScreenLevel[]; nodes: Set<FaroElement> };

const showing = (el: FaroElement): boolean => el.offsetWidth > 0 && getComputedStyle(el).visibility !== "hidden";

/** The one child of `box` on show: its only child, or the only one laid out and visible. */
function shownIn(box: FaroElement): FaroElement | null {
  const kids: FaroElement[] = Array.from(box.children);
  if (kids.length === 1) return kids[0]!;
  const shown = kids.filter(showing);
  return shown.length === 1 ? shown[0]! : null;
}

/**
 * Paseo keeps the screens you left mounted and hidden, so each navigator is a box with one child
 * on show. The walk stops where two things show side by side (a header over a list): what is
 * below that is the screen's own content, which changes all the time.
 */
function screenPath(main: FaroElement): ScreenPath {
  const levels: ScreenLevel[] = [];
  const nodes = new Set<FaroElement>();
  let node: FaroElement | undefined = main;
  for (let depth = 0; node && depth < 40; depth++) {
    nodes.add(node);
    const kids: FaroElement[] = Array.from(node.children);
    if (kids.length === 1) {
      node = kids[0];
      continue;
    }
    const shown = kids.filter(showing);
    if (shown.length !== 1) break;
    levels.push({ box: node, shown: shown[0]! });
    node = shown[0];
  }
  return { pane: main, levels, nodes };
}

/**
 * The screen that just came in, if one did: a navigator now shows another child (going back drops
 * the screen on top), or a box that held one screen now holds two and shows the new one (opening
 * a screen over another). Something already on the path before is not new.
 */
function enteredScreen(before: ScreenPath, now: ScreenPath): FaroElement | null {
  for (const level of before.levels) {
    if (!document.body.contains(level.box)) return null;
    const shown = shownIn(level.box);
    if (shown !== level.shown) return shown && !before.nodes.has(shown) ? shown : null;
  }
  const added = now.levels[before.levels.length];
  return added && !before.nodes.has(added.shown) ? added.shown : null;
}

const SCREEN_ENTER_MS = 420;
/** The path last seen. A new pane starts a new path, quietly. */
let screenSeen: ScreenPath | null = null;
let screenEnter: { cancel(): void } | null = null;

/**
 * The screen you just opened comes in from a soft blur, on the frame it first paints: this runs
 * from the mutation pass, which comes before paint. Light effects fade only, reduced motion cuts.
 */
function enterScreen(main: FaroElement): void {
  const now = screenPath(main);
  const before = screenSeen?.pane === main ? screenSeen : null;
  screenSeen = now;
  const entered = before ? enteredScreen(before, now) : null;
  if (!entered?.animate) return;
  try {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  } catch {
    return;
  }
  screenEnter?.cancel();
  const lite = chromeState?.lite ?? false;
  screenEnter = entered.animate(
    lite ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, filter: "blur(5px)" }, { opacity: 1, filter: "blur(0px)" }],
    { duration: SCREEN_ENTER_MS, easing: EASE_FLUID },
  );
}

let screenFrame = false;

/**
 * The screen mark alone, on the next frame after any change. The full pass waits up to 350 ms,
 * and meanwhile a new screen painted under the old one's glass (Home's clear pane over a chat).
 * It is two lookups in the pane, at most once a frame.
 */
function scheduleScreen(): void {
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  if (screenFrame || !raf || (!sceneryState && !chromeState)) return;
  screenFrame = true;
  raf(() => {
    screenFrame = false;
    const main = mainPane;
    // A pane React replaced is the full pass's to find again.
    if (main && document.body.contains(main)) {
      safely(() => markScreen(main));
      safely(() => enterScreen(main));
    }
  });
}

/** An element matching `selector` inside `root` that is laid out, visible and in the window. */
function onScreen(root: FaroElement, selector: string): boolean {
  const width = (globalThis as { innerWidth?: number }).innerWidth ?? Number.POSITIVE_INFINITY;
  for (const el of Array.from(root.querySelectorAll(selector))) {
    if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const box = el.getBoundingClientRect();
    if (box.right <= 0 || box.left >= width) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    return true;
  }
  return false;
}

/**
 * The user bubble carries no test id in every build, so it is found by shape: a filled box in
 * the chat column, pushed to the right, outside any assistant message. Where messages carry
 * `user-message`, only their boxes are measured; each box is measured once.
 */
function markBubbles(root: { getPropertyValue(name: string): string }): void {
  const chat = document.querySelector('[data-testid="agent-chat-scroll"]');
  if (!chat) return;
  const fills = new Set(
    ["--colors-surface2", "--colors-surface3"].map((v) => rgbOf(root.getPropertyValue(v))).filter((v): v is string => !!v),
  );
  // With the chrome on, the bubble is painted in its accent tint instead.
  if (chromeBubble) fills.add(chromeBubble);
  if (!fills.size) return;
  const key = [...fills].join("|");
  if (key !== bubblesKey) {
    bubblesKey = key;
    bubblesSeen = new WeakSet();
  }
  const col = chat.getBoundingClientRect();
  const messages = Array.from(chat.querySelectorAll('[data-testid="user-message"]'));
  const boxes = messages.length ? messages.flatMap((m) => Array.from(m.querySelectorAll("div"))) : Array.from(chat.querySelectorAll("div"));
  for (const el of boxes) {
    if (bubblesSeen.has(el) || el.getAttribute(GLASS) === "bubble") continue;
    const w = el.offsetWidth;
    // Not laid out yet: look again on a later pass.
    if (w === 0) continue;
    // Too narrow or too wide for the column right now: not remembered, a resize may change it.
    if (w < 40 || w > col.width * 0.86) continue;
    bubblesSeen.add(el);
    if (!fills.has(getComputedStyle(el).backgroundColor)) continue;
    const box = el.getBoundingClientRect();
    if (box.left < col.left + col.width * 0.12) continue;
    if (el.closest('[data-testid="assistant-message"], [data-testid="turn-changes-card"], pre')) continue;
    el.setAttribute(GLASS, "bubble");
  }
}

/**
 * Paseo's "Ctrl+L to focus" hint has no test id; it is the composer's only line ending that way.
 * The composer also paints a solid inner layer over its own sheet: that layer goes clear.
 */
function tidyComposer(): void {
  if (!chromeState) return;
  for (const root of Array.from(document.querySelectorAll('[data-testid="message-input-root"]'))) {
    for (const el of Array.from(root.querySelectorAll('div[dir="auto"]'))) {
      if (el.children.length === 0 && el.getAttribute("data-faro-hide") === null && / to focus$/i.test(el.textContent ?? "")) el.setAttribute("data-faro-hide", "");
    }
    const w = root.offsetWidth;
    for (const el of Array.from(root.querySelectorAll("div"))) {
      if (el.offsetWidth < w * 0.95 || el.getAttribute(GLASS) === "clear") continue;
      if (getComputedStyle(el).backgroundColor !== TRANSPARENT) el.setAttribute(GLASS, "clear");
    }
  }
}

/**
 * The DOM pass (glass marks, the composer hint, the bubble's stylesheet rule) runs when the page
 * changes, not on a clock: a MutationObserver on the body schedules it, at most every 350 ms and
 * on an animation frame, so an idle window does no work and a streaming answer doesn't force a
 * layout per token. The stylesheet scan for the bubble runs at most every 2.5 s.
 */
const SYNC_MIN_MS = 350;
const BUBBLE_MIN_MS = 2_500;
let observer: MutationObserver | null = null;
let headObserver: MutationObserver | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
let lastSync = 0;
let lastBubbleScan = 0;
let chatTimer: ReturnType<typeof setTimeout> | null = null;
let lastChat = 0;

/** A DOM read that may fail while React moves the page: null then, and the next change tries again. */
function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

const safely = (step: () => void) => {
  try {
    step();
  } catch {
    // The DOM moved under this step; the next change runs it again.
  }
};

function runSync(): void {
  syncTimer = null;
  if (!chromeState && !sceneryState) return;
  lastSync = Date.now();
  const panes = attempt(findPanes);
  if (panes) {
    mainPane = panes.main;
    safely(() => markScreen(panes.main));
    safely(() => enterScreen(panes.main));
  }
  safely(() => glassify(panes));
  safely(() => framePanes(panes));
  safely(tidyComposer);
  safely(markTabs);
  safely(markCrumb);
  const since = lastSync - lastBubbleScan;
  if (since >= BUBBLE_MIN_MS) {
    lastBubbleScan = lastSync;
    safely(refreshBubble);
  } else if (!bubbleTimer) {
    bubbleTimer = setTimeout(() => {
      bubbleTimer = null;
      lastBubbleScan = Date.now();
      safely(refreshBubble);
    }, BUBBLE_MIN_MS - since);
  }
}

function scheduleSync(): void {
  if (syncTimer) return;
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  syncTimer = setTimeout(
    () => {
      if (raf) raf(runSync);
      else runSync();
    },
    Math.max(0, SYNC_MIN_MS - (Date.now() - lastSync)),
  );
}

/** The window's resize events, where there is a window (tests have only a document). */
const resizeTarget = () => globalThis as unknown as Partial<{ addEventListener(t: "resize", fn: () => void): void; removeEventListener(t: "resize", fn: () => void): void }>;

/** Where an answer streams in. What changes in there is the chat's own: it moves neither the screen nor the panes. */
const CHAT_SCROLL = '[data-testid="agent-chat-scroll"]';
/**
 * While only the chat changes (an answer streaming in, a token at a time), the full pass runs at most
 * this often: it still catches a stylesheet rule the chat brought (the bubble's) or a layer it added.
 */
const CHAT_FULL_MS = 2_000;

/** The chat's own pass: a bubble you just sent gets its glass. At most every 350 ms, on a frame. */
function runChat(): void {
  chatTimer = null;
  if (!chromeState && !sceneryState) return;
  lastChat = Date.now();
  if (sceneryState) safely(() => markBubbles(getComputedStyle(document.documentElement)));
  if (lastChat - lastSync >= CHAT_FULL_MS) scheduleSync();
}

function scheduleChat(): void {
  // A full pass on its way does this too.
  if (chatTimer || syncTimer) return;
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  chatTimer = setTimeout(
    () => {
      if (raf) raf(runChat);
      else runChat();
    },
    Math.max(0, SYNC_MIN_MS - (Date.now() - lastChat)),
  );
}

/**
 * A class change can give an element a new background: forget what was decided about it. A batch
 * that only touched the chat gets the chat's pass; anything else, the screen mark and the full pass.
 */
function onMutations(records?: ArrayLike<FaroMutation>): void {
  let outside = !records;
  if (records) {
    let last: FaroElement | null = null;
    for (const r of Array.from(records)) {
      if (r.type === "attributes") {
        layersSeen.delete(r.target);
        bubblesSeen.delete(r.target);
      }
      if (outside || r.target === last) continue;
      last = r.target;
      if (!r.target.closest?.(CHAT_SCROLL)) outside = true;
    }
  }
  if (outside) {
    scheduleScreen();
    scheduleSync();
  } else scheduleChat();
}

/** After a resize every width verdict is measured again. */
function onResize(): void {
  layersSeen = new WeakSet();
  bubblesSeen = new WeakSet();
  scheduleSync();
}

function syncLoop(): void {
  const active = !!chromeState || !!sceneryState;
  if (active) {
    if (!observer && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(onMutations);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
      headObserver = new MutationObserver(onHeadMutations);
      headObserver.observe(document.head, { childList: true, characterData: true, subtree: true });
      resizeTarget().addEventListener?.("resize", onResize);
    }
    // A new look: measure again soon, with the bubble's stylesheet scan.
    lastBubbleScan = 0;
    scheduleSync();
  } else {
    observer?.disconnect();
    headObserver?.disconnect();
    if (observer) resizeTarget().removeEventListener?.("resize", onResize);
    observer = null;
    headObserver = null;
    for (const t of [syncTimer, bubbleTimer, reclaimTimer, chatTimer]) if (t) clearTimeout(t);
    syncTimer = null;
    bubbleTimer = null;
    reclaimTimer = null;
    chatTimer = null;
  }
}

// ── Backdrop: colour fields, veil, fine screen and grain, under the panes ─────────────────────

const ATMOS_ID = "faro-atmosphere";
const HALFTONE_ID = "faro-halftone";
const VEIL_ID = "faro-veil";
const DITHER_ID = "faro-dither";
const SCREEN_ID = "faro-fine-screen";
const GRAIN_ID = "faro-grain";
const ATMOS_STYLE_ID = "faro-atmosphere-style";
/** Back to front. All sit at z-index -1: under the app, over the page's own background. */
const BACKDROP_LAYERS = [ATMOS_ID, HALFTONE_ID, VEIL_ID, DITHER_ID, SCREEN_ID, GRAIN_ID] as const;
const LAYER_FADE_MS = 600;
const LEAVING = "data-faro-leaving";

export type BackdropKind = "dots" | "painting" | "fields";
/**
 * The layers over the painting (or the canvas): colour fields drawn from the theme's swatches,
 * a veil that dims it (`dim`, a third of it in light themes), Pixel's dither and scanlines over
 * the fields, a fine screen of dots, and film grain. `lite` drops the grain and the fields' blur.
 */
export type AtmosphereConfig = {
  kind: BackdropKind;
  light: boolean;
  swatch: readonly [string, string, string];
  dim: number;
  fineScreen: boolean;
  grain: boolean;
  lite: boolean;
  dither?: string | null;
  scanlines?: boolean;
  /** Dots: the painting as a data: URL, and the theme's accent for the fields it falls back to. */
  image?: string | null;
  accent?: string;
};

let halftone: Halftone | null = null;
let halftoneOpts: { image: string; light: boolean; accent: string; still: boolean } | null = null;

// ── Awake: someone is looking ──
// The window visible, in front, and touched in the last minute. Asleep, Faro's looping animations
// hold their frame (:root[data-faro-asleep] in the CSS) and the Dots beam rests: a loop nobody sees
// still costs a repaint, or a WebGL frame, every frame.

/** Past this long with no touch, the loops rest until the next one. */
const AWAKE_IDLE_MS = 60_000;
const ASLEEP_ATTR = "data-faro-asleep";
/** What the CSS of every looping element holds while asleep. */
const ASLEEP_CSS = `:root[${ASLEEP_ATTR}] :is([data-faro-pulse], [data-faro-logo], [data-faro-px], [data-faro-flow], [data-faro-glyph], [data-faro-ping], [data-faro-wave], [data-faro-lane], [data-faro-sk], [data-faro-shimmer], [data-testid="turn-working-indicator"] div[dir="auto"]),
:root[${ASLEEP_ATTR}] :is([data-testid="message-input-root"], [data-faro-beam])::after { animation-play-state: paused !important; }`;

type Awake = { asleep: boolean; inputAt: number; listeners: Set<() => void>; stop: (() => void) | null };
/** One watcher per window, shared by the Faro copies in it (one per host). */
const awake = () => shared<Awake>("__faroAwake", () => ({ asleep: false, inputAt: Date.now(), listeners: new Set(), stop: null }));
const focusDoc = () => (globalThis as { document?: FocusDoc }).document;
const focusWin = () => globalThis as unknown as Partial<FocusWin>;

/** Nobody is looking: the window hidden or in the background, or untouched for a minute. */
export function pageAsleep(): boolean {
  return awake().asleep;
}

function refreshAwake(): void {
  const a = awake();
  const doc = focusDoc();
  const asleep = doc?.visibilityState === "hidden" || doc?.hasFocus?.() === false || Date.now() - a.inputAt > AWAKE_IDLE_MS;
  if (asleep === a.asleep) return;
  a.asleep = asleep;
  if (isWeb()) {
    if (asleep) document.documentElement.setAttribute(ASLEEP_ATTR, "");
    else document.documentElement.removeAttribute(ASLEEP_ATTR);
  }
  for (const listener of Array.from(a.listeners)) listener();
}

/** Calls `listener` whenever asleep flips, watching the window while anyone listens. Returns the unsubscribe. */
function onAwakeChange(listener: () => void): () => void {
  const a = awake();
  a.listeners.add(listener);
  if (!a.stop) {
    const doc = focusDoc();
    const win = focusWin();
    // Going idle has no event of its own: one timer to the minute's end, set again from the last
    // touch when it fires early (no clock ticking, and nothing per pointer move but a timestamp).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      refreshAwake();
      clearTimeout(timer);
      if (!a.asleep) timer = setTimeout(check, Math.max(1000, AWAKE_IDLE_MS - (Date.now() - a.inputAt) + 50));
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
      clearTimeout(timer);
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
    if (isWeb()) document.documentElement.removeAttribute(ASLEEP_ATTR);
  };
}

// ── When the Dots move ──
// The beam is a full-window WebGL frame ~30 times a second, and every frosted pane over it is blurred
// again each frame. So it only turns where it can be seen: Home on screen (other screens frost it
// over), someone looking (above), Motion on Full. Otherwise it holds still where it is.

/** The screen in the main pane (markScreen); null until known, which holds nothing back. */
let backdropScreen: string | null = null;
/** What the halftone was last told. */
let backdropHeld: boolean | null = null;
let backdropUnwatch: (() => void) | null = null;

function backdropPaused(): boolean {
  if (getMotionSetting() !== "full") return true;
  if (backdropScreen !== null && backdropScreen !== "home") return true;
  return pageAsleep();
}

/** Pauses or wakes the beam, when that changed. */
function holdBackdrop(): void {
  if (!halftone) return;
  const paused = backdropPaused();
  if (paused === backdropHeld) return;
  backdropHeld = paused;
  halftone.update({ paused });
}

/** What pauses and wakes the beam, for as long as a halftone runs. */
function watchBackdrop(): () => void {
  const unAwake = onAwakeChange(holdBackdrop);
  const unMotion = subscribeMotionSetting(holdBackdrop);
  return () => {
    unAwake();
    unMotion();
  };
}

/** The Dots backdrop: started, updated or stopped to match the config. Lite keeps it still. */
function syncHalftone(config: AtmosphereConfig | null): void {
  const image = config?.kind === "dots" ? (config.image ?? null) : null;
  if (!config || !image) {
    halftone?.stop();
    halftone = null;
    halftoneOpts = null;
    backdropUnwatch?.();
    backdropUnwatch = null;
    backdropHeld = null;
    return;
  }
  const next = { image, light: config.light, accent: config.accent ?? "#888888", still: config.lite || motionOff() };
  if (!halftone) {
    backdropUnwatch ??= watchBackdrop();
    backdropHeld = backdropPaused();
    halftone = startHalftone({ image: next.image, light: next.light, accent: next.accent, reducedMotion: next.still, paused: backdropHeld });
    halftoneOpts = next;
    if (document.getElementById(HALFTONE_ID)) layer(HALFTONE_ID);
    return;
  }
  const was = halftoneOpts;
  if (was && was.image === next.image && was.light === next.light && was.accent === next.accent && was.still === next.still) return;
  halftone.update({ image: next.image, light: next.light, accent: next.accent, reducedMotion: next.still });
  halftoneOpts = next;
}

/** The next backdrop change spreads from this point (CSS px), like a drop in water. */
export function rippleBackdrop(x: number, y: number): void {
  halftone?.ripple(x, y);
}

const GRAIN_SVG =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0.9 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

/**
 * A backdrop layer, created once and kept in its place among the others: right after the app's
 * root, back to front. At z-index -1 every one paints under the app and over the page's own
 * background, so the panes' glass blurs them and nothing that floats is tinted.
 */
function layer(id: string): FaroElement {
  const el = document.getElementById(id) ?? document.createElement("div");
  if (!el.id) {
    el.id = id;
    el.setAttribute("aria-hidden", "true");
  }
  if (typeof document.body.insertBefore !== "function" || !document.body.children) {
    if (el.parentElement !== document.body) document.body.appendChild(el);
    return el;
  }
  const root = document.getElementById("root");
  const anchor = root && root.parentElement === document.body ? root : document.body.firstElementChild;
  let after: FaroElement | null = anchor;
  for (const prior of BACKDROP_LAYERS) {
    if (prior === id) break;
    const p = document.getElementById(prior);
    if (p && p.parentElement === document.body) after = p;
  }
  const next = after ? nextOf(after) : document.body.firstElementChild;
  if (el.parentElement !== document.body || (next !== el && after !== el)) document.body.insertBefore(el, next);
  return el;
}

/** The element after `el` among the body's children. */
function nextOf(el: FaroElement): FaroElement | null {
  const kids = Array.from(document.body.children);
  const i = kids.indexOf(el);
  return i >= 0 ? (kids[i + 1] ?? null) : null;
}

function motionOff(): boolean {
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
}

function nextFrame(fn: () => void): void {
  const raf = (globalThis as { requestAnimationFrame?: (f: () => void) => number }).requestAnimationFrame;
  if (raf) raf(() => raf(fn));
  else setTimeout(fn, 16);
}

/**
 * Shows a layer with `style` at `opacity`, fading in when it is new; `null` fades it out and
 * removes it. A layer shown again while it fades out stays.
 */
function setLayer(id: string, style: Record<string, string> | null, opacity = 1): void {
  const existing = document.getElementById(id);
  if (!style) {
    if (!existing || existing.getAttribute(LEAVING)) return;
    if (motionOff()) {
      existing.remove();
      return;
    }
    existing.setAttribute(LEAVING, "1");
    existing.style.opacity = "0";
    setTimeout(() => {
      if (existing.getAttribute(LEAVING)) existing.remove();
    }, LAYER_FADE_MS + 60);
    return;
  }
  const el = layer(id);
  el.removeAttribute(LEAVING);
  Object.assign(el.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "-1", display: "block", animation: "none", transition: `opacity ${LAYER_FADE_MS}ms ${EASE_FLUID}` }, style);
  const target = String(opacity);
  if (!existing && !motionOff()) {
    el.style.opacity = "0";
    nextFrame(() => {
      if (!el.getAttribute(LEAVING)) el.style.opacity = target;
    });
  } else el.style.opacity = target;
}

let atmosState: AtmosphereConfig | null = null;

/**
 * Points the token scale and the avatars at the theme on screen/**
 * Points the token scale and the avatars at the theme on screen: stepped corners on Pixel, deep
 * marks on dark themes. Called while rendering by the surfaces that know the theme, before they
 * draw, so the first frame after a theme switch already has the new shapes.
 */
export function syncLook(c: Colors): void {
  setStepped(themeForSurface(c.surface0)?.family === "pixel");
  setDarkLook(!isLight(c.surface0));
}

/** The Faro theme painted on screen, from the live surface colour or the stored choice. */
export function activeFaroTheme(surface0: string): FaroTheme | null {
  return themeForSurface(surface0) ?? FARO_THEMES.find((t) => t.key === currentThemeKey()) ?? null;
}

/** The backdrop's layers over the painting or the canvas; null removes them all. */
export function applyAtmosphere(config: AtmosphereConfig | null): void {
  if (!isWeb()) return;
  claimLook();
  atmosState = config;
  document.getElementById(ATMOS_STYLE_ID)?.remove();
  syncHalftone(config);
  if (!config) {
    for (const id of BACKDROP_LAYERS) if (id !== HALFTONE_ID) setLayer(id, null);
    return;
  }
  const { light, lite } = config;
  const [s0, s1, s2] = config.swatch;
  const fields = config.kind === "fields";

  setLayer(
    ATMOS_ID,
    fields
      ? {
          background: `radial-gradient(60% 70% at 18% 22%, ${s1} 0, transparent 70%), radial-gradient(55% 60% at 82% 30%, ${s2} 0, transparent 70%), radial-gradient(70% 70% at 60% 90%, ${s0} 0, transparent 70%), ${light ? "#F3EFE9" : "#0D0D12"}`,
          filter: lite ? "none" : "blur(40px) saturate(1.2)",
          transform: "scale(1.1)",
        }
      : null,
  );

  const dim = Math.max(0, Math.min(0.8, config.dim)) * (light ? 0.35 : 1);
  setLayer(
    VEIL_ID,
    dim > 0.001 ? { background: `radial-gradient(130% 100% at 55% 40%, rgba(5, 7, 16, ${(dim * 0.55).toFixed(3)}) 0%, rgba(5, 7, 16, ${(dim * 1.25).toFixed(3)}) 100%)` } : null,
  );

  // Pixel's dither band and scanlines, over its colour fields.
  const images: string[] = [];
  if (fields && config.scanlines) images.push("repeating-linear-gradient(0deg, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px, transparent 1px, transparent 3px)");
  if (fields && config.dither) images.push(`repeating-conic-gradient(${config.dither} 0% 25%, transparent 0% 50%)`);
  const mask = "linear-gradient(to top, black 0%, rgba(0,0,0,0.35) 9%, transparent 22%, transparent 88%, rgba(0,0,0,0.25) 100%)";
  setLayer(
    DITHER_ID,
    images.length
      ? {
          backgroundImage: images.join(", "),
          backgroundSize: config.dither ? (config.scanlines ? "auto, 4px 4px" : "4px 4px") : "auto",
          maskImage: mask,
          webkitMaskImage: mask,
          mixBlendMode: "screen",
        }
      : null,
    0.45,
  );

  // The halftone is its own dots: the fine screen is for the painting and the fields.
  setLayer(
    SCREEN_ID,
    config.fineScreen && config.kind !== "dots"
      ? { backgroundImage: `radial-gradient(${light ? "rgba(60, 40, 30, 0.12)" : "rgba(4, 6, 14, 0.62)"} 0.85px, transparent 1.25px)`, backgroundSize: "5px 5px" }
      : null,
    light ? 0.26 : 0.22,
  );

  setLayer(GRAIN_ID, config.grain && !lite ? { backgroundImage: GRAIN_SVG, backgroundSize: "160px 160px", mixBlendMode: "overlay" } : null, light ? 0.06 : 0.08);
}

// ── Light that follows the cursor (one listener for the window) ──────────────────────────────

type GlowEl = { getBoundingClientRect(): { left: number; top: number }; style: { setProperty?(name: string, value: string): void } };
type GlowEvent = { clientX: number; clientY: number; target: { closest?(selector: string): GlowEl | null } | null };
type GlowWin = {
  addEventListener?(type: "pointermove", fn: (e: GlowEvent) => void, options?: { passive: boolean }): void;
  removeEventListener?(type: "pointermove", fn: (e: GlowEvent) => void): void;
};
const glowState = () => shared("__faroGlow", () => ({ listener: null as ((e: GlowEvent) => void) | null }));

/** Cards marked `data-faro-glow` get the pointer's position as --faro-mx / --faro-my, once a frame. */
function installGlow(): void {
  const g = glowState();
  const win = globalThis as unknown as GlowWin;
  if (g.listener || typeof win.addEventListener !== "function") return;
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  let pending: { el: GlowEl; x: number; y: number } | null = null;
  const flush = () => {
    const p = pending;
    pending = null;
    if (!p) return;
    const r = p.el.getBoundingClientRect();
    p.el.style.setProperty?.("--faro-mx", `${Math.round(p.x - r.left)}px`);
    p.el.style.setProperty?.("--faro-my", `${Math.round(p.y - r.top)}px`);
  };
  g.listener = (e) => {
    const el = e.target?.closest?.("[data-faro-glow]") ?? null;
    if (!el) return;
    const queued = !!pending;
    pending = { el, x: e.clientX, y: e.clientY };
    if (queued) return;
    if (raf) raf(flush);
    else flush();
  };
  win.addEventListener("pointermove", g.listener, { passive: true });
}

function uninstallGlow(): void {
  const g = glowState();
  if (!g.listener) return;
  (globalThis as unknown as GlowWin).removeEventListener?.("pointermove", g.listener);
  g.listener = null;
}

/**
 * A section header that sticks to the top of its scroller while its rows pass under it, and is
 * frosted, with a hairline, once stuck: a scroll-state container query, so the browser knows when
 * it is stuck with no scroll listener. `blur` false is Lite's solid glass. Web only.
 */
export function stickyHead(node: unknown, bg: string, line: string, blur: boolean): void {
  const el = node as FaroElement | null;
  if (!isWeb() || !el?.setAttribute) return;
  ensureMotionCss();
  el.setAttribute("data-faro-stick", "");
  const style = el.style as { setProperty?: (name: string, value: string) => void };
  style.setProperty?.("--faro-stick-bg", bg);
  style.setProperty?.("--faro-stick-line", line);
  style.setProperty?.("--faro-stick-blur", blur ? "blur(20px) saturate(1.4)" : "none");
}

// ── Layouts that morph ────────────────────────────────────────────────────────────────────────

type MorphRun = { finished: Promise<unknown>; ready?: Promise<unknown> };
type MorphDoc = { startViewTransition?: (update: () => Promise<void>) => MorphRun };
/** The longest the page holds its old picture while a change lands, and the stillness that ends it sooner. */
const MORPH_MAX_MS = 360;
const MORPH_QUIET_MS = 40;
/** A key as a CSS name: anything but letters, digits, - and _ becomes _. */
const morphName = (key: string) => `faro-vt-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

/** Names the marked elements on screen (a key once: the first wins), so the browser pairs them across the change. */
function nameMorphs(): void {
  const height = (globalThis as { innerHeight?: number }).innerHeight ?? 2000;
  const seen = new Set<string>();
  for (const el of Array.from(document.querySelectorAll("[data-faro-vt]"))) {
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
  for (const el of Array.from(document.querySelectorAll("[data-faro-vt]"))) el.style.viewTransitionName = "";
  document.documentElement.removeAttribute("data-faro-morph");
}

/** Resolves once the page has changed and held still a moment, or after a short cap. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let cap: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      watch.disconnect();
      if (quiet) clearTimeout(quiet);
      if (cap) clearTimeout(cap);
      resolve();
    };
    const watch = new MutationObserver(() => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(done, MORPH_QUIET_MS);
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    cap = setTimeout(done, MORPH_MAX_MS);
  });
}

let morphing = false;

/**
 * Makes a change to a layout as a View Transition (Chromium 111, Safari 18, Firefox 144): every
 * marked element on screen (`data-faro-vt`, its key) is captured before and after, and the browser
 * glides each from where it was to where it is, on the spring, while what left fades out and what
 * arrived fades in. The rest of the page changes at once. Without the API, when `still`, or while
 * one runs, the change is simply made.
 */
export function viewMorph(update: () => void, still: boolean): void {
  const doc = document as unknown as MorphDoc;
  if (!isWeb() || still || morphing || typeof doc.startViewTransition !== "function") {
    update();
    return;
  }
  ensureMotionCss();
  morphing = true;
  document.documentElement.setAttribute("data-faro-morph", "");
  nameMorphs();
  let ran = false;
  const end = () => {
    morphing = false;
    clearMorphs();
  };
  try {
    const run = doc.startViewTransition.call(document, async () => {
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

// ── Effects for this machine ──────────────────────────────────────────────────────────────────

export type EffectsSetting = "auto" | "full" | "light";
export type EffectsReason = "cores" | "memory" | "transparency" | "saver" | "busy" | "battery";

type Pressure = "nominal" | "fair" | "serious" | "critical";
declare const PressureObserver:
  | (new (callback: (records: Array<{ state: Pressure }>) => void) => { observe(source: "cpu", options?: { sampleInterval?: number }): Promise<void>; disconnect(): void })
  | undefined;
type BatteryLike = { charging: boolean; level: number; addEventListener(type: string, fn: () => void): void };
type Strain = { busy: boolean; battery: boolean; version: number; started: boolean; heat?: ReturnType<typeof setTimeout>; calm?: ReturnType<typeof setTimeout>; listeners: Set<() => void> };

/** One window, one watch: every copy of Faro reads the same strain. */
const strain = () => shared<Strain>("__faroStrain", () => ({ busy: false, battery: false, version: 0, started: false, listeners: new Set() }));
/**
 * Lite comes after this long of serious pressure (a build, not a spike while a screen renders) and
 * goes after this long of calm, so a build's pauses don't flicker the look.
 */
const HEAT_MS = 6_000;
const CALM_MS = 30_000;

/**
 * Watches how hard this machine works, for Auto: the Compute Pressure API (Chromium 125) reports
 * the processor's pressure, and the Battery API a laptop on battery. A build, a test run or a few
 * local agents push the pressure to serious; after 6 seconds of it Faro drops its blur, grain and
 * loops until the machine has been calm for 30 seconds. Below 20 % on battery it stays light until charging.
 */
function watchStrain(): void {
  const s = strain();
  if (s.started || !isWeb()) return;
  s.started = true;
  const emit = () => {
    s.version++;
    for (const l of Array.from(s.listeners)) l();
  };
  try {
    if (typeof PressureObserver === "function") {
      const watch = new PressureObserver((records) => {
        const last = records[records.length - 1];
        if (!last) return;
        if (last.state === "serious" || last.state === "critical") {
          if (s.calm) clearTimeout(s.calm);
          s.calm = undefined;
          if (!s.busy && !s.heat) {
            s.heat = setTimeout(() => {
              s.heat = undefined;
              s.busy = true;
              emit();
            }, HEAT_MS);
          }
        } else {
          if (s.heat) clearTimeout(s.heat);
          s.heat = undefined;
          if (s.busy && !s.calm) {
            s.calm = setTimeout(() => {
              s.calm = undefined;
              s.busy = false;
              emit();
            }, CALM_MS);
          }
        }
      });
      void watch.observe("cpu", { sampleInterval: 2_000 }).catch(() => undefined);
    }
  } catch {
    // No pressure readings here: Auto goes by the machine alone.
  }
  const nav = navigator as { getBattery?: () => Promise<BatteryLike> } | undefined;
  void nav
    ?.getBattery?.()
    .then((battery) => {
      const read = () => {
        const low = !battery.charging && battery.level <= 0.2;
        if (low === s.battery) return;
        s.battery = low;
        emit();
      };
      read();
      battery.addEventListener("levelchange", read);
      battery.addEventListener("chargingchange", read);
    })
    .catch(() => undefined);
}

/** For useSyncExternalStore: tells a listener when the strain changes, and starts the watch. */
export function subscribeStrain(listener: () => void): () => void {
  const s = strain();
  watchStrain();
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
  };
}
export const strainVersion = (): number => strain().version;

/**
 * What Auto sees here: 4 cores or fewer, 4 GB or less, Reduce transparency or Data Saver mean light
 * effects, and so do, for as long as they last, a busy processor and a low battery (watchStrain).
 */
export function probeEffects(): { lite: boolean; cores: number; memory: number; why: EffectsReason[] } {
  const cores = navigator?.hardwareConcurrency ?? 8;
  const memory = navigator?.deviceMemory ?? 0;
  const why: EffectsReason[] = [];
  if (cores <= 4) why.push("cores");
  if (memory && memory <= 4) why.push("memory");
  try {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-transparency: reduce)").matches) why.push("transparency");
  } catch {
    // No media queries here: nothing to read.
  }
  if (navigator?.connection?.saveData) why.push("saver");
  const s = strain();
  if (s.busy) why.push("busy");
  if (s.battery) why.push("battery");
  return { lite: why.length > 0, cores, memory, why };
}

/** Light effects on: chosen, or Auto on a modest machine. Native is never light (it draws no blur). */
export function liteEffects(setting: EffectsSetting): boolean {
  if (setting !== "auto") return setting === "light";
  if (!isWeb()) return false;
  return probeEffects().lite;
}

type FocusDoc = {
  hasFocus?: () => boolean;
  visibilityState?: string;
  addEventListener: (type: string, fn: () => void) => void;
  removeEventListener: (type: string, fn: () => void) => void;
};
type FocusWin = { addEventListener: (type: string, fn: () => void) => void; removeEventListener: (type: string, fn: () => void) => void };

/** A focused window nobody has touched for this long counts as unattended: pushes go out again. */
const IDLE_MS = 2 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/**
 * Tells the daemon while you are looking at this window, so finishes don't push to your phone
 * meanwhile. "Looking" means visible, focused and touched (pointer, keys, scroll) in the last
 * 2 minutes: a desktop left in front while you walk away stops counting. Repeats every 30 s while
 * true; the daemon forgets a silent client after 90 s, so a crashed tab never mutes pushes for
 * good. Returns the cleanup.
 */
export function watchPresence(report: (focused: boolean) => void, now: () => number = Date.now): () => void {
  const doc = (globalThis as { document?: FocusDoc }).document;
  const win = globalThis as unknown as Partial<FocusWin>;
  if (!doc || typeof win.addEventListener !== "function") return () => undefined;
  let lastInput = now();
  const looking = () => doc.visibilityState !== "hidden" && (doc.hasFocus?.() ?? true) && now() - lastInput < IDLE_MS;
  let last: boolean | null = null;
  const send = (force = false) => {
    const state = looking();
    if (!force && state === last) return;
    last = state;
    report(state);
  };
  const onChange = () => send();
  // Input only refreshes the clock; a report goes out when that flips the state.
  const onInput = () => {
    lastInput = now();
    if (last === false) send();
  };
  win.addEventListener("focus", onChange);
  win.addEventListener("blur", onChange);
  doc.addEventListener("visibilitychange", onChange);
  for (const type of INPUT_EVENTS) win.addEventListener(type, onInput);
  send(true);
  // While true, re-send so the daemon's 90 s expiry never lapses; also notices going idle.
  const timer = setInterval(() => send(last === true && looking()), 30_000);
  return () => {
    clearInterval(timer);
    win.removeEventListener?.("focus", onChange);
    win.removeEventListener?.("blur", onChange);
    doc.removeEventListener("visibilitychange", onChange);
    for (const type of INPUT_EVENTS) win.removeEventListener?.(type, onInput);
    if (last) report(false);
  };
}

// ── Inbox keys, visibility, typing (Ola 9) ────────────────────────────────────────────────────

type InboxKeyEvent = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
};
type InboxDoc = {
  activeElement?: { tagName?: string; isContentEditable?: boolean } | null;
  visibilityState?: string;
  querySelectorAll?: (selector: string) => ArrayLike<{ getClientRects?: () => ArrayLike<unknown> }>;
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
};
type InboxWin = {
  addEventListener?: (type: string, fn: (e: InboxKeyEvent) => void, capture?: boolean) => void;
  removeEventListener?: (type: string, fn: (e: InboxKeyEvent) => void, capture?: boolean) => void;
};

/** A key the inbox reads. `mod` is ⌘ on a Mac and Ctrl elsewhere; `typing` when focus is in a field. */
export type InboxKey = { key: string; code: string; mod: boolean; shift: boolean; alt: boolean; typing: boolean; repeat: boolean; dialog: boolean };

const inboxDoc = () => (globalThis as { document?: InboxDoc }).document;

function typingNow(): boolean {
  const el = inboxDoc()?.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || !!el.isContentEditable);
}

/** A dialog, sheet or the command palette is on screen. */
export function dialogOnScreen(): boolean {
  const open = inboxDoc()?.querySelectorAll?.('[role="dialog"], [aria-modal="true"], [data-testid="command-center-panel"]');
  return !!open && Array.from(open).some((el) => (el.getClientRects?.().length ?? 0) > 0);
}

/**
 * A capturing keydown listener for the inbox and the undo toast (web only; plugins have no
 * keybinding API). The handler returns true when it used the key. Returns the cleanup.
 */
export function installKeys(handler: (k: InboxKey) => boolean): () => void {
  const win = globalThis as unknown as InboxWin;
  if (Platform.OS !== "web" || typeof win.addEventListener !== "function") return () => undefined;
  const mac = isMacKeys();
  const listener = (e: InboxKeyEvent) => {
    if (e.isComposing) return;
    const used = handler({ key: e.key, code: e.code, mod: mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, shift: e.shiftKey, alt: e.altKey, typing: typingNow(), repeat: e.repeat, dialog: dialogOnScreen() });
    if (!used) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener?.("keydown", listener, true);
}

/**
 * You are busy: you typed into a field in the last 2.6 s, or you are working through the inbox.
 * Calls back when that changes (web only; a phone reports nothing and is never "busy").
 */
const busyState = () => shared("__faroBusy", () => ({ reviewing: 0, lastKey: 0, listeners: new Set<() => void>() }));

export function setReviewing(on: boolean): void {
  const s = busyState();
  s.reviewing = Math.max(0, s.reviewing + (on ? 1 : -1));
  for (const l of s.listeners) l();
}

export function isBusy(now = Date.now()): boolean {
  const s = busyState();
  return s.reviewing > 0 || now - s.lastKey < 2_600;
}

export function watchBusy(report: (busy: boolean) => void): () => void {
  const win = globalThis as unknown as InboxWin;
  if (Platform.OS !== "web" || typeof win.addEventListener !== "function") return () => undefined;
  const s = busyState();
  let last = isBusy();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    const now = isBusy();
    if (now !== last) {
      last = now;
      report(now);
    }
  };
  const onKey = () => {
    if (!typingNow()) return;
    s.lastKey = Date.now();
    check();
    if (timer) clearTimeout(timer);
    timer = setTimeout(check, 2_700);
  };
  win.addEventListener("keydown", onKey, true);
  s.listeners.add(check);
  return () => {
    win.removeEventListener?.("keydown", onKey, true);
    s.listeners.delete(check);
    if (timer) clearTimeout(timer);
  };
}

// ── Faro's sidebar top and foot (web) ─────────────────────────────────────────────────────────

const SIDE_CHROME_ID = "faro-side-chrome";
/** The test id on Faro's sidebar view while it draws its own top and foot. */
export const SIDE_MARK = "faro-side";
/** The sidebar column that holds Faro's view; Paseo's rows above and below the view are its children. */
const SIDE = `div:has(> [data-testid="plugin-sidebar-view"] [data-testid="${SIDE_MARK}"])`;
const TEST_ID = /^[a-z0-9][a-z0-9_-]*$/i;
/** The main pane while it shows one of Faro's own screens. */
const FARO_SCREEN = `:is([data-faro-screen="home"], [data-faro-screen="mission"], [data-faro-screen="inbox"])`;

type Pressable = FaroElement & { click?: () => void; outerHTML?: string };

/**
 * Faro's view draws the prototype's top (the Faro menu, Search, Mission, Hide sidebar) and foot
 * (Settings, the quota pill). Paseo's rows above and below it step out of sight but stay laid out
 * at the sidebar's top and foot, so a menu Paseo or a plugin opens from one (Hosts, Help, a
 * plugin's popover) still opens there when the Faro menu presses it. Better Paseo's history
 * arrows go too: the prototype's top line has no room for them.
 */
// ── The thread header's look (web) ──

const HEADER_LOOK_ID = "faro-header-look";
const HB = (kind: string) => `button:has([data-testid="faro-hb-${kind}"])`;
const HB_WRAP = (kind: string) => `[role="toolbar"] > div:has([data-testid="faro-hb-${kind}"])`;

/**
 * Faro's header buttons as the prototype draws them: Transcript and Side chat are bare 28 px icons
 * that fill on hover, the status pill, the island and the diff are outlined pills, and the
 * popover chevron goes. They lead the toolbar: status, island, then the rest. Other plugins'
 * buttons and Paseo's own keep their look.
 */
export function applyHeaderLook(on: boolean): void {
  if (!isWeb()) return;
  const existing = document.getElementById(HEADER_LOOK_ID);
  if (!on) {
    existing?.remove();
    return;
  }
  // A reloaded Faro rewrites the sheet in place, so a newer look never waits for a restart.
  const style = existing ?? document.createElement("style");
  style.id = HEADER_LOOK_ID;
  const quiet = [HB("tx"), HB("side")].join(", ");
  const pills = [HB("state"), HB("island"), HB("diff")].join(", ");
  style.textContent = `
${quiet}, ${pills} { height: 28px !important; border-radius: 8px !important; transition: background-color 160ms ease, border-color 160ms ease, transform 120ms ease !important; }
${quiet} { width: 28px !important; padding: 0 !important; justify-content: center !important; border-color: transparent !important; background-color: transparent !important; }
${quiet.split(", ").map((s) => `${s}:hover`).join(", ")} { background-color: rgba(127, 127, 127, 0.14) !important; }
${pills} { padding: 0 10px !important; }
${pills.split(", ").map((s) => `${s}:hover`).join(", ")} { background-color: rgba(127, 127, 127, 0.10) !important; }
${HB("island")} { border-radius: 999px !important; padding: 0 12px !important; }
/* Paseo sizes a button's icon box to the icon; the pills draw their text inside it. */
${[HB("state"), HB("diff")].map((s) => `${s} > div:has(> [data-testid^="faro-hb-"])`).join(", ")} { width: auto !important; height: auto !important; overflow: visible !important; }
${[HB("state"), HB("diff"), HB("island")].join(", ")} { max-width: 420px !important; }
${HB("tx")} [data-testid="plugin-button-chevron"] { display: none !important; }
${[HB("tx"), HB("side"), HB("state"), HB("island"), HB("diff")].map((s) => `${s}:active`).join(", ")} { transform: scale(0.96); }
${HB_WRAP("state")} { order: -2; }
/* The breadcrumb as the prototype's: the project's mark and name, a slash, then the thread in bold. */
div:has(> [data-testid="workspace-header-subtitle"]) { order: -1; margin-right: 4px; }
[data-testid="workspace-header-title"][data-faro-title] { font-size: 0 !important; }
[data-testid="workspace-header-title"][data-faro-title]::before { content: attr(data-faro-title); display: block; max-width: 420px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--faro-crumb-size, 14px); }
[data-testid="workspace-header-subtitle"] { display: inline-flex !important; align-items: center; gap: 8px; }
[data-testid="workspace-header-subtitle"][data-faro-mono]::before { content: attr(data-faro-mono); display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 5px; background: var(--faro-mono-bg, rgba(127,127,127,.25)); color: var(--faro-mono-fg, inherit); font: 700 11px/18px ${SANS}; }
[data-testid="workspace-header-subtitle"]::after { content: "/"; margin: 0 2px 0 2px; opacity: 0.45; }
[data-testid="workspace-header-title"] { font-weight: 600 !important; letter-spacing: -0.1px; }
body:has([data-testid="${SIDE_MARK}"]) [data-testid="composer-dock-header"] [data-testid="menu-button"][aria-label="Close menu"] { display: none !important; }
${HB_WRAP("island")} { order: -1; margin-right: 6px; }
/* The header's diff pill is the thread's diff: the composer's copy of it goes. */
[data-testid^="workspace-deck-entry-"]:has([data-testid="faro-hb-diff"]) [data-testid="composer-diff-stat-pill"] { display: none !important; }
`;
  if (!existing) document.head.appendChild(style);
}

const PANEL_STATE_KEY = "panel-state";
const SIDE_WIDTH_DONE = "faro:side-width-268";
/** The prototype's sidebar is 268 px; Paseo starts at 320. */
const PROTOTYPE_SIDE = 268;
const PASEO_DEFAULT_SIDE = 320;

/**
 * Once, at launch: a sidebar still at Paseo's default width moves to the prototype's 268 px. Paseo
 * keeps the width in its own store, read at startup, so the new width is saved and the window
 * reloads in its first seconds. A width you dragged yourself stays; later launches do nothing.
 */
export function narrowSideOnce(): void {
  if (!isWeb() || typeof localStorage === "undefined") return;
  try {
    if (localStorage.getItem(SIDE_WIDTH_DONE)) return;
    localStorage.setItem(SIDE_WIDTH_DONE, "1");
    const up = (globalThis as unknown as { performance?: { now(): number } }).performance?.now() ?? 0;
    if (up > 10_000) return;
    const stored = readJson<{ state?: Record<string, unknown>; version?: number }>(PANEL_STATE_KEY, {});
    const width = stored.state?.sidebarWidth;
    if (!stored.state || (width !== undefined && width !== PASEO_DEFAULT_SIDE)) return;
    localStorage.setItem(PANEL_STATE_KEY, JSON.stringify({ ...stored, state: { ...stored.state, sidebarWidth: PROTOTYPE_SIDE } }));
    location.reload();
  } catch {
    // Storage unavailable: Paseo's width stays.
  }
}

export function applySideChrome(on: boolean): void {
  if (!isWeb()) return;
  const existing = document.getElementById(SIDE_CHROME_ID);
  if (!on) {
    existing?.remove();
    return;
  }
  // A reloaded Faro rewrites the sheet in place.
  const style = existing ?? document.createElement("style");
  style.id = SIDE_CHROME_ID;
  // In a browser the bar holds no window controls: with the sidebar open, Faro's screens start at
  // the top as the prototype's do. The desktop app keeps it for its controls and drag area.
  const browser = !/Electron/i.test((navigator as { userAgent?: string } | undefined)?.userAgent ?? "");
  style.textContent = `
${SIDE} { position: relative; }
${SIDE} > [data-testid="sidebar-nav-scroll"], ${SIDE} > [data-testid="sidebar-footer"] {
  position: absolute !important; left: 0 !important; right: 0 !important; z-index: -1 !important;
  visibility: hidden !important; pointer-events: none !important;
}
${SIDE} > [data-testid="sidebar-nav-scroll"] { top: 52px !important; max-height: calc(100% - 110px) !important; -webkit-mask-image: none !important; mask-image: none !important; }
${SIDE} > [data-testid="sidebar-footer"] { bottom: 0 !important; }
${SIDE} > [data-testid="sidebar-nav-separator"], ${SIDE} > .pws-history-spacer { display: none !important; }
body:has([data-testid="${SIDE_MARK}"]) .pws-history { display: none !important; }
[data-testid="faro-side-list"] {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent);
}
/* Faro's screens have no title bar: the bar keeps its height (the window's own controls and drag
   area live there) but its title, host chip, close button and hairline go. The Faro menu picks the
   host; the sidebar button shows only while the sidebar is hidden. */
${FARO_SCREEN} [data-testid="composer-dock-header"] :is([data-testid="plugin-surface-title"], [data-testid="plugin-host-filter-trigger"], [data-testid="plugin-surface-close"]) {
  visibility: hidden !important;
}
${FARO_SCREEN} [data-testid="composer-dock-header"] > div > div { border-bottom-color: transparent !important; }
body:has([data-testid="${SIDE_MARK}"]) ${FARO_SCREEN} [data-testid="composer-dock-header"] [data-testid="menu-button"][aria-label="Close menu"] { visibility: hidden !important; }
${browser ? `body:has([data-testid="${SIDE_MARK}"]):not(:has([data-testid="desktop-window-controls"])) ${FARO_SCREEN} [data-testid="composer-dock-header"]:has([data-testid="menu-button"][aria-label="Close menu"]) { height: 0 !important; min-height: 0 !important; overflow: hidden !important; }` : ""}
[data-testid="workspace-tabs-row"][${SOLO}] {
  height: 0 !important; min-height: 0 !important; overflow: hidden !important; opacity: 0 !important;
  border-width: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important;
}
`;
  if (!existing) document.head.appendChild(style);
}

const SOLO = "data-faro-solo";

/**
 * A pane whose tab row holds a single tab: the row folds away (the prototype's thread has none).
 * It stays in the page, 0 high, so New tab (Ctrl T) and its menu still work from it.
 */
/** Each workspace's thread title, as the sidebar names it (set by the thread bar). */
let crumbTitles = new Map<string, string>();
export function setCrumbTitles(next: Map<string, string>): void {
  crumbTitles = next;
  if (isWeb()) safely(markCrumb);
}

type CrumbEl = FaroElement & {
  getAttribute(n: string): string | null;
  setAttribute(n: string, v: string): void;
  removeAttribute(n: string): void;
  closest(sel: string): (FaroElement & { getAttribute(n: string): string | null }) | null;
  style: FaroStyle & { setProperty(k: string, v: string): void };
};

/**
 * The breadcrumb as the prototype's: the project's mark (its initial and colour, as the sidebar's
 * project headers draw it), then the thread's title where Paseo shows a branch or folder name.
 */
function markCrumb(): void {
  const titles = document.querySelectorAll('[data-testid="workspace-header-title"]') as unknown as ArrayLike<CrumbEl>;
  for (let i = 0; i < titles.length; i++) {
    const el = titles[i]!;
    const deck = el.closest('[data-testid^="workspace-deck-entry-"]');
    const key = deck?.getAttribute("data-testid") ?? "";
    const wsId = key.slice(key.lastIndexOf(":") + 1);
    // Another host's Faro names its own threads.
    if (!crumbTitles.has(wsId)) continue;
    const want = crumbTitles.get(wsId) ?? null;
    const shown = el.getAttribute("data-faro-title");
    if (want && want !== (el.textContent ?? "").trim()) {
      if (shown === want) continue;
      if (!shown) {
        const size = (globalThis as unknown as { getComputedStyle?: (e: unknown) => { fontSize: string } }).getComputedStyle?.(el)?.fontSize;
        if (size && size !== "0px") el.style.setProperty("--faro-crumb-size", size);
      }
      el.setAttribute("data-faro-title", want);
    } else if (shown) el.removeAttribute("data-faro-title");
  }
  const els = document.querySelectorAll('[data-testid="workspace-header-subtitle"]') as unknown as ArrayLike<FaroElement & { getAttribute(n: string): string | null; setAttribute(n: string, v: string): void; style: FaroStyle & { setProperty(k: string, v: string): void } }>;
  for (let i = 0; i < els.length; i++) {
    const el = els[i]!;
    const name = (el.textContent ?? "").trim();
    if (!name) continue;
    const initial = monogram(name).charAt(0);
    if (el.getAttribute("data-faro-mono") === initial && el.getAttribute("data-faro-mono-of") === name) continue;
    const m = markFor(`project:${name.toLowerCase()}`);
    el.setAttribute("data-faro-mono", initial);
    el.setAttribute("data-faro-mono-of", name);
    el.style.setProperty("--faro-mono-bg", m.bg);
    el.style.setProperty("--faro-mono-fg", m.fg);
  }
}

function markTabs(): void {
  for (const row of Array.from(document.querySelectorAll('[data-testid="workspace-tabs-row"]'))) {
    const solo = row.querySelectorAll('[data-testid^="workspace-tab-"]').length <= 1;
    if (solo && row.getAttribute(SOLO) !== "1") row.setAttribute(SOLO, "1");
    else if (!solo && row.getAttribute(SOLO)) row.removeAttribute(SOLO);
  }
}

/** The first of these on screen (a control Paseo draws twice, one per pane, shows once). */
function firstShown(selector: string): Pressable | null {
  const all = Array.from(document.querySelectorAll(selector)) as Pressable[];
  return all.find((el) => el.offsetWidth > 0) ?? all[0] ?? null;
}

/**
 * Presses one of the controls Faro's top and foot stand in for: Paseo's Settings, Hosts, History,
 * Search, a plugin's row. False when it isn't there (another Paseo, a phone).
 */
export function pressPaseo(testId: string): boolean {
  if (!isWeb() || !TEST_ID.test(testId)) return false;
  const el = firstShown(`[data-testid="${testId}"]`);
  if (!el?.click) return false;
  el.click();
  return true;
}

/**
 * Shows one of Faro's screens from another host: Paseo's host chip on the screen's bar (hidden)
 * opens its menu, and the line for that host is pressed. False when no Faro screen is open.
 */
export function pickSurfaceHost(label: string): boolean {
  if (!isWeb() || !pressPaseo("plugin-host-filter-trigger")) return false;
  setTimeout(() => {
    const lines = Array.from(document.querySelectorAll('[role="button"]')) as Pressable[];
    const line = lines.find((el) => el.getAttribute("data-testid") !== "plugin-host-filter-trigger" && el.offsetWidth > 0 && (el.textContent ?? "").startsWith(label));
    line?.click?.();
  }, 140);
  return true;
}

/** Ctrl B: Paseo's own sidebar toggle, the button at the start of the main pane's header. */
export function toggleSidebar(): boolean {
  return pressPaseo("menu-button");
}

/** Paseo's keyboard shortcuts sheet, as "?" opens it: with focus out of any text field. */
export function showPaseoShortcuts(): void {
  if (!isWeb()) return;
  const doc = document as unknown as { activeElement?: { blur?: () => void } | null; body: { dispatchEvent(e: unknown): boolean } };
  const Key = (globalThis as unknown as { KeyboardEvent?: new (type: string, init: Record<string, unknown>) => unknown }).KeyboardEvent;
  if (!Key) return;
  doc.activeElement?.blur?.();
  doc.body.dispatchEvent(new Key("keydown", { key: "?", code: "Slash", shiftKey: true, bubbles: true, cancelable: true }));
}

/** A row another plugin put in Paseo's sidebar top or foot, which Faro's top hides; the Faro menu lists it. */
export type SideRow = { id: string; label: string; svg: string | null };

export function pluginSideRows(): SideRow[] {
  if (!isWeb()) return [];
  const side = document.querySelector('[data-testid="plugin-sidebar-view"]')?.parentElement;
  if (!side) return [];
  const rows: SideRow[] = [];
  const seen = new Set<string>();
  const found = side.querySelectorAll(
    ':scope > [data-testid="sidebar-nav-scroll"] [role="button"][data-testid^="plugin-sidebar-"], :scope > [data-testid="sidebar-footer"] [role="button"][data-testid^="plugin-sidebar-"]',
  );
  for (const el of Array.from(found) as Pressable[]) {
    const id = el.getAttribute("data-testid") ?? "";
    if (!TEST_ID.test(id) || seen.has(id) || /^plugin-sidebar-(footer-)?faro-/.test(id)) continue;
    const label = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!label) continue;
    seen.add(id);
    const icon = el.querySelectorAll("svg")[0] as Pressable | undefined;
    rows.push({ id, label, svg: icon?.outerHTML ?? null });
  }
  return rows;
}

// ── Files for the Home composer's paperclip (web) ──

/** A file picked for a task: an image as base64, or a text file's contents. Too big: neither. */
export type PickedFile = { name: string; mimeType: string; image?: string; text?: string; tooBig?: boolean };

const IMAGE_MAX = 8 * 1024 * 1024;
const TEXT_MAX = 400 * 1024;

/** True where a file picker can open (the web app and desktop); phones attach from Paseo's own composer. */
export function canPickFiles(): boolean {
  return isWeb();
}

/** The few file-input and blob members the picker uses (this file carries no DOM library). */
type PickedBlob = { name: string; type: string; size: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> };
type FileInput = {
  type: string;
  multiple: boolean;
  style: { display: string };
  files: ArrayLike<PickedBlob> | null;
  addEventListener(type: string, fn: () => void): void;
  click(): void;
  remove(): void;
};

/** Base64 of a file's bytes, in chunks so a large image doesn't overflow the call stack. */
async function base64Of(f: PickedBlob): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return (globalThis as unknown as { btoa(s: string): string }).btoa(bin);
}

/** Opens the system file picker; resolves with what was picked (empty when cancelled). */
export function pickFiles(): Promise<PickedFile[]> {
  if (!isWeb()) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement("input") as unknown as FileInput;
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    let done = false;
    const finish = (files: PickedFile[]) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("cancel", () => finish([]));
    input.addEventListener("change", () => {
      const list = Array.from(input.files ?? []).slice(0, 10);
      void Promise.all(
        list.map(async (f): Promise<PickedFile> => {
          const mimeType = f.type || "text/plain";
          if (mimeType.startsWith("image/")) {
            if (f.size > IMAGE_MAX) return { name: f.name, mimeType, tooBig: true };
            return { name: f.name, mimeType, image: await base64Of(f) };
          }
          if (f.size > TEXT_MAX) return { name: f.name, mimeType, tooBig: true };
          return { name: f.name, mimeType, text: await f.text() };
        }),
      )
        .then(finish)
        .catch(() => finish([]));
    });
    document.body.appendChild(input as unknown as FaroElement);
    input.click();
  });
}
