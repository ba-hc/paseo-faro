import { Platform } from "react-native";
import { channels } from "../tokens";
import { LOOK_VERSION, type FaroDocument, type FaroElement, type FaroMutation, type FaroMutationObserver, type LookKind, type LookOwner, type WebState } from "./types";

let seq = 0;
export function createState(): WebState {
  return {
    owner: `${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    restoreLook: () => undefined,
    syncLoop: () => undefined,
    holdBackdrop: () => undefined,
    loopsAwake: null,
    reclaimTimer: null,
    appQueryClient: null,
    chromeState: null,
    chromeBubble: null,
    lastBubble: "",
    lastRuleCount: -1,
    sceneryState: null,
    sceneryBlob: null,
    sceneryShown: null,
    layersSeen: new WeakSet<FaroElement>(),
    layersKey: "",
    bubblesSeen: new WeakSet<FaroElement>(),
    bubblesKey: "",
    mainPane: null,
    screenSeen: null,
    screenEnter: null,
    screenFrame: false,
    observer: null,
    headObserver: null,
    syncTimer: null,
    bubbleTimer: null,
    lastSync: 0,
    lastBubbleScan: 0,
    chatTimer: null,
    lastChat: 0,
    bubbleDirty: true,
    halftone: null,
    halftoneOpts: null,
    backdropScreen: null,
    backdropHeld: null,
    backdropUnwatch: null,
    atmosState: null,
    morphing: false,
    crumbTitles: new Map<string, string>(),
  };
}

export const docRef = () => (globalThis as { document?: FaroDocument }).document;
export const winRef = (): Record<string, unknown> => ((globalThis as { window?: Record<string, unknown> }).window ?? (globalThis as unknown as Record<string, unknown>));
export const storageRef = () => (globalThis as { localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } }).localStorage;
export const navRef = () => (globalThis as { navigator?: { platform?: string; userAgent?: string; hardwareConcurrency?: number; deviceMemory?: number; connection?: { saveData?: boolean }; getBattery?: () => Promise<{ charging: boolean; level: number; addEventListener(t: string, f: () => void): void }> } }).navigator;
export const locRef = () => (globalThis as { location?: { pathname?: string; reload?: () => void } }).location;
export const computedStyleOf = (el: FaroElement): { backgroundColor: string; visibility: string; fontSize?: string; getPropertyValue(n: string): string } => {
  const fn = (globalThis as { getComputedStyle?: (n: FaroElement) => { backgroundColor: string; visibility: string; fontSize?: string; getPropertyValue(k: string): string } }).getComputedStyle;
  return fn ? fn(el) : { backgroundColor: "", visibility: "", getPropertyValue: () => "" };
};
export const ObserverCtor = (): (new (cb: (records?: ArrayLike<FaroMutation>) => void) => FaroMutationObserver) | undefined =>
  (globalThis as { MutationObserver?: new (cb: (records?: ArrayLike<FaroMutation>) => void) => FaroMutationObserver }).MutationObserver;

export const isWeb = (): boolean => Platform.OS === "web" && typeof docRef() !== "undefined";

/** Shared window state across per-host Faro bundles in the same page. */
export function shared<T>(key: string, make: () => T): T {
  const g = globalThis as unknown as Record<string, T | undefined>;
  return (g[key] ??= make());
}

export function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

export const safely = (step: () => void): void => {
  try {
    step();
  } catch {
    // DOM moved mid-pass; next mutation retries.
  }
};

export function motionOff(): boolean {
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    return typeof mm === "function" && mm("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
}

export function nextFrame(fn: () => void): void {
  const raf = (globalThis as { requestAnimationFrame?: (f: () => void) => number }).requestAnimationFrame;
  if (raf) raf(() => raf(fn));
  else setTimeout(fn, 16);
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = storageRef()?.getItem(key) ?? null;
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return fallback;
    return value as T;
  } catch {
    return fallback;
  }
}

export function onScreen(root: FaroElement, selector: string): boolean {
  const width = (globalThis as { innerWidth?: number }).innerWidth ?? Number.POSITIVE_INFINITY;
  for (const el of Array.from(root.querySelectorAll(selector))) {
    if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const box = el.getBoundingClientRect();
    if (box.right <= 0 || box.left >= width) continue;
    if (computedStyleOf(el).visibility === "hidden") continue;
    return true;
  }
  return false;
}

export const showing = (el: FaroElement): boolean => el.offsetWidth > 0 && computedStyleOf(el).visibility !== "hidden";

export function shownIn(box: FaroElement): FaroElement | null {
  const kids: FaroElement[] = Array.from(box.children);
  if (kids.length === 1) return kids[0]!;
  const shown = kids.filter(showing);
  return shown.length === 1 ? shown[0]! : null;
}

export function solid(el: FaroElement): FaroElement {
  let node = el;
  for (let i = 0; i < 6 && node.offsetWidth === 0 && node.children.length === 1; i++) node = node.children[0]!;
  return node;
}

export function rgbOf(hex: string): string | null {
  const m = /^#([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

export function mixRgb(a: string, b: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(b) ?? [128, 128, 128];
  return `rgb(${x.map((v, i) => Math.round(v + (y[i]! - v) * t)).join(", ")})`;
}

export function tint(a: string, base: string, t: number, o: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(base) ?? [128, 128, 128];
  return `rgba(${y.map((v, i) => Math.round(v + (x[i]! - v) * t)).join(", ")}, ${o})`;
}

type StyleHolds = Map<string, Map<string, number>>;
export const styleHolds = () => shared<StyleHolds>("__faroStyleHolds", () => new Map());

export function retainStyle(owner: string, id: string, css: string): void {
  const doc = docRef();
  if (!doc) return;
  const holds = styleHolds();
  let mine = holds.get(id);
  if (!mine) {
    mine = new Map();
    holds.set(id, mine);
  }
  mine.set(owner, (mine.get(owner) ?? 0) + 1);
  const el = doc.getElementById(id) ?? doc.createElement("style");
  el.id = id;
  if (el.textContent !== css) el.textContent = css;
  if (!el.parentElement) doc.head.appendChild(el);
}

export function releaseStyle(owner: string, id: string): void {
  const doc = docRef();
  const holds = styleHolds();
  const mine = holds.get(id);
  if (!mine) return;
  const count = mine.get(owner) ?? 0;
  if (count > 1) {
    mine.set(owner, count - 1);
    return;
  }
  mine.delete(owner);
  if (mine.size) return;
  holds.delete(id);
  doc?.getElementById(id)?.remove();
}

export const lookOwners = () => shared("__faroLookOwners", () => new Map<string, LookOwner>());

export function claimLook(state: WebState): void {
  const owners = lookOwners();
  const prior = owners.get(state.owner);
  owners.set(state.owner, { at: Date.now(), restore: state.restoreLook, version: LOOK_VERSION, wants: prior?.wants, apply: prior?.apply });
}

export function setLookWant(state: WebState, kind: LookKind, on: boolean, apply?: () => void): void {
  const owner = lookOwners().get(state.owner);
  if (!owner) return;
  owner.wants = { ...(owner.wants ?? {}), [kind]: on };
  if (apply) owner.apply = { ...(owner.apply ?? {}), [kind]: apply };
}

export function handOff(ownerId: string, kind: LookKind): boolean {
  let wanted = false;
  for (const [id, owner] of [...lookOwners()].sort((a, b) => b[1].at - a[1].at)) {
    if (id === ownerId || !owner.wants?.[kind]) continue;
    wanted = true;
    try {
      owner.apply?.[kind]?.();
      return true;
    } catch {
      lookOwners().delete(id);
    }
  }
  return wanted;
}

export function olderDrewLast(state: WebState): boolean {
  if (!state.chromeState && !state.sceneryState && !state.atmosState) return false;
  let lastId = "";
  let last: LookOwner | null = null;
  for (const [id, owner] of lookOwners()) {
    if (!last || owner.at > last.at) {
      last = owner;
      lastId = id;
    }
  }
  return !!last && lastId !== state.owner && (last.version ?? 0) < LOOK_VERSION;
}
