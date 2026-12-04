import { startHalftone } from "../halftone";
import { getMotionSetting, subscribeMotionSetting } from "../motion-mode";
import { themeForSurface } from "../themes";
import { EASE_FLUID, isLight, setDarkLook, setStepped } from "../tokens";
import { motionOff, onAwakeChange } from "./motion";
import { docRef, nextFrame, shared } from "./state";
import { BACKDROP_LAYERS, FONTS_ID, HALFTONE_ID, LAYER_FADE_MS, SCENERY_FADE_ID, SCENERY_FADE_MS, type AtmosphereConfig, type FaroElement, type WebState } from "./types";

const FONTS_URL =
  "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&family=Instrument+Serif:ital@0;1&family=Pixelify+Sans:wght@500;600&display=swap";
const LEAVING = "data-faro-leaving";
const GRAIN_SVG =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0.9 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

export { GRAIN_SVG };

export function ensureFonts(): void {
  const doc = docRef();
  if (!doc || doc.getElementById(FONTS_ID)) return;
  const link = doc.createElement("link");
  link.id = FONTS_ID;
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", FONTS_URL);
  doc.head.appendChild(link);
}

export function syncLook(c: { surface0: string }): void {
  setStepped(themeForSurface(c.surface0)?.family === "pixel");
  setDarkLook(!isLight(c.surface0));
}

export function blobUrlFor(state: WebState, source: string): string {
  const URLCtor = (globalThis as { URL?: { createObjectURL?(b: Blob): string; revokeObjectURL?(u: string): void } }).URL;
  const atobFn = (globalThis as { atob?: (s: string) => string }).atob;
  if (!source.startsWith("data:") || !URLCtor?.createObjectURL || typeof atobFn !== "function") return source;
  if (state.sceneryBlob?.source === source) return state.sceneryBlob.url;
  const comma = source.indexOf(",");
  const head = source.slice(5, comma);
  if (comma < 0 || !head.endsWith(";base64")) return source;
  try {
    const bin = atobFn(source.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URLCtor.createObjectURL(new Blob([bytes as unknown as Blob], { type: head.slice(0, -";base64".length), lastModified: 0 }));
    const previous = state.sceneryBlob;
    state.sceneryBlob = { source, url };
    if (previous) setTimeout(() => URLCtor.revokeObjectURL?.(previous.url), SCENERY_FADE_MS + 250);
    return url;
  } catch {
    return source;
  }
}

export function releaseSceneryBlob(state: WebState): void {
  if (!state.sceneryBlob) return;
  const { url } = state.sceneryBlob;
  state.sceneryBlob = null;
  const URLCtor = (globalThis as { URL?: { revokeObjectURL?(u: string): void } }).URL;
  setTimeout(() => URLCtor?.revokeObjectURL?.(url), SCENERY_FADE_MS + 250);
}

export function fadeOutScenery(from: { image: string; canvas: string; shade: string | null } | null): void {
  const doc = docRef();
  if (!doc) return;
  doc.getElementById(SCENERY_FADE_ID)?.remove();
  if (!from) return;
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    if (typeof mm === "function" && mm("(prefers-reduced-motion: reduce)").matches) return;
  } catch {
    return;
  }
  const el = doc.createElement("div");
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
  const firstInBody = doc.body.firstElementChild ?? null;
  if (typeof doc.body.insertBefore === "function") doc.body.insertBefore(el, firstInBody);
  else doc.body.appendChild(el);
  const start = () => {
    el.style.opacity = "0";
  };
  const raf = (globalThis as { requestAnimationFrame?: (f: () => void) => number }).requestAnimationFrame;
  if (raf) raf(() => raf(start));
  else setTimeout(start, 16);
  setTimeout(() => el.remove(), SCENERY_FADE_MS + 80);
}

function nextOf(body: { children: ArrayLike<FaroElement> }, el: FaroElement): FaroElement | null {
  const kids = Array.from(body.children);
  const i = kids.indexOf(el);
  return i >= 0 ? (kids[i + 1] ?? null) : null;
}

export function layer(id: string): FaroElement | null {
  const doc = docRef();
  if (!doc) return null;
  const el = doc.getElementById(id) ?? doc.createElement("div");
  if (!el.id) {
    el.id = id;
    el.setAttribute("aria-hidden", "true");
  }
  if (typeof doc.body.insertBefore !== "function" || !doc.body.children) {
    if (el.parentElement !== doc.body) doc.body.appendChild(el);
    return el;
  }
  const root = doc.getElementById("root");
  const anchor = root && root.parentElement === doc.body ? root : doc.body.firstElementChild;
  let after: FaroElement | null = anchor;
  for (const prior of BACKDROP_LAYERS) {
    if (prior === id) break;
    const p = doc.getElementById(prior);
    if (p && p.parentElement === doc.body) after = p;
  }
  const next = after ? nextOf(doc.body, after) : doc.body.firstElementChild;
  if (el.parentElement !== doc.body || (next !== el && after !== el)) doc.body.insertBefore(el, next);
  return el;
}

export function setLayer(id: string, style: Record<string, string> | null, opacity = 1): void {
  const doc = docRef();
  if (!doc) return;
  const existing = doc.getElementById(id);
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
  if (!el) return;
  el.removeAttribute(LEAVING);
  Object.assign(
    el.style,
    { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "-1", display: "block", animation: "none", transition: `opacity ${LAYER_FADE_MS}ms ${EASE_FLUID}` },
    style,
  );
  const target = String(opacity);
  if (!existing && !motionOff()) {
    el.style.opacity = "0";
    nextFrame(() => {
      if (!el.getAttribute(LEAVING)) el.style.opacity = target;
    });
  } else el.style.opacity = target;
}

function backdropPaused(state: WebState, asleep: boolean): boolean {
  if (getMotionSetting() !== "full") return true;
  if (state.backdropScreen !== null && state.backdropScreen !== "home") return true;
  return asleep;
}

export function holdBackdrop(state: WebState, isAsleep: () => boolean): void {
  if (!state.halftone) return;
  const paused = backdropPaused(state, isAsleep());
  if (paused === state.backdropHeld) return;
  state.backdropHeld = paused;
  state.halftone.update({ paused });
}

export function syncHalftone(state: WebState, config: AtmosphereConfig | null, isAsleep: () => boolean): void {
  const image = config?.kind === "dots" ? (config.image ?? null) : null;
  if (!config || !image) {
    state.halftone?.stop();
    state.halftone = null;
    state.halftoneOpts = null;
    state.backdropUnwatch?.();
    state.backdropUnwatch = null;
    state.backdropHeld = null;
    return;
  }
  const next = { image, light: config.light, accent: config.accent ?? "#888888", still: config.lite || motionOff() };
  if (!state.halftone) {
    const onFlip = () => holdBackdrop(state, isAsleep);
    if (!state.backdropUnwatch) {
      const unAwake = onAwakeChange(onFlip);
      const unMotion = subscribeMotionSetting(onFlip);
      state.backdropUnwatch = () => {
        unAwake();
        unMotion();
      };
    }
    state.backdropHeld = backdropPaused(state, isAsleep());
    state.halftone = startHalftone({ image: next.image, light: next.light, accent: next.accent, reducedMotion: next.still, paused: state.backdropHeld });
    state.halftoneOpts = next;
    if (docRef()?.getElementById(HALFTONE_ID)) layer(HALFTONE_ID);
    return;
  }
  const was = state.halftoneOpts;
  if (was && was.image === next.image && was.light === next.light && was.accent === next.accent && was.still === next.still) return;
  state.halftone.update({ image: next.image, light: next.light, accent: next.accent, reducedMotion: next.still });
  state.halftoneOpts = next;
}

export function rippleBackdrop(state: WebState, x: number, y: number): void {
  state.halftone?.ripple(x, y);
}

type GlowEl = { getBoundingClientRect(): { left: number; top: number }; style: { setProperty?(name: string, value: string): void } };
type GlowEvent = { clientX: number; clientY: number; target: { closest?(selector: string): GlowEl | null } | null };
type GlowWin = {
  addEventListener?(type: "pointermove", fn: (e: GlowEvent) => void, options?: { passive: boolean }): void;
  removeEventListener?(type: "pointermove", fn: (e: GlowEvent) => void): void;
};
const glowState = () => shared("__faroGlow", () => ({ listener: null as ((e: GlowEvent) => void) | null }));

export function installGlow(): void {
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

export function uninstallGlow(): void {
  const g = glowState();
  if (!g.listener) return;
  (globalThis as unknown as GlowWin).removeEventListener?.("pointermove", g.listener);
  g.listener = null;
}
