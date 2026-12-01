import { Linking, Platform } from "react-native";
import type { Colors } from "./tokens";
import { MONO, R, SANS, alpha, channels, isLight, setDarkLook, setStepped } from "./tokens";
import { FARO_THEMES, pairOf, themeByKey, themeForSurface, type FaroTheme, type FaroThemeKey } from "./themes";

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
  getBoundingClientRect(): { left: number; right: number; width: number };
  remove(): void;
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
declare const navigator: { platform?: string; userAgent?: string } | undefined;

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
@media (prefers-reduced-motion: reduce) {
  [data-faro-pulse] { animation: none; }
  [data-faro-px] { animation: none; opacity: 0.6; }
}`;
}

/**
 * The keyframes behind the breathing dot and the pixel loader. Each copy writes its own rules the
 * first time it draws one, so an updated Faro replaces an older copy's CSS instead of inheriting
 * it; releaseLook removes them once no copy uses them.
 */
export function ensureMotionCss(): void {
  if (!isWeb()) return;
  const users = motionUsers();
  const el = document.getElementById(MOTION_ID);
  if (users.has(OWNER) && el) return;
  users.add(OWNER);
  const style = el ?? document.createElement("style");
  style.id = MOTION_ID;
  style.textContent = motionCss();
  if (!el) document.head.appendChild(style);
}

function releaseMotion(): void {
  const users = motionUsers();
  users.delete(OWNER);
  if (users.size === 0) document.getElementById(MOTION_ID)?.remove();
}

type LookOwner = { at: number; restore: () => void };
const lookOwners = () => shared("__faroLookOwners", () => new Map<string, LookOwner>());
const OWNER = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let lastAtmosphere: Parameters<typeof applyAtmosphere> | null = null;

/** The copy that drew last owns the look; on release the look passes to the next-latest copy. */
function claimLook(): void {
  lookOwners().set(OWNER, { at: Date.now(), restore: restoreLook });
}

function restoreLook(): void {
  applyChrome(chromeState?.c ?? null, chromeState?.glassy ?? false);
  applyScenery(sceneryState);
  applyAtmosphere(...(lastAtmosphere ?? ([null, "off", false] as const)));
}

/**
 * Entry cleanup. Another host's Faro may still be running in this window: hand the look back to
 * it instead of clearing the page under it. Clears only when no copy is left.
 */
export function releaseLook(): void {
  if (!isWeb()) return;
  releaseMotion();
  const owners = lookOwners();
  owners.delete(OWNER);
  chromeState = null;
  sceneryState = null;
  mainPane = null;
  lastAtmosphere = null;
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
  for (const id of [CHROME_ID, DYN_ID, SCENERY_ID, ATMOS_ID, GRAIN_ID, DITHER_ID, ATMOS_STYLE_ID, FONTS_ID]) document.getElementById(id)?.remove();
  for (const el of Array.from(document.querySelectorAll(`[${GLASS}]`))) el.removeAttribute(GLASS);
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
export function switchTheme(key: FaroThemeKey, queryClient: AppQueryClient | null): void {
  if (!isWeb() || typeof localStorage === "undefined") return;
  const patch = { theme: "plugin", pluginThemeId: themeId(key) };
  try {
    const stored = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
    localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...stored, ...patch }));
    const live = queryClient?.getQueryData(APP_SETTINGS_QUERY);
    if (queryClient && live && typeof live === "object") {
      queryClient.setQueryData(APP_SETTINGS_QUERY, { ...(live as Record<string, unknown>), ...patch });
      return;
    }
    setTimeout(() => location.reload(), 120);
  } catch {
    // Storage unavailable.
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
 * 680 px reading column, and Home and Mission Control first in the sidebar. It reorders the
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
    contentMaxWidth: 680,
    contentFontSize: 15,
    openInSidePane: { ...sidePane, chatFiles: true, diffFiles: true, diffs: true },
    sidebarNavItems: [...first, ...nav],
  };
}

const FONT_LEVEL_KEY = "faro:font-level";
const FONT_VERSION = 1;
/** Fonts earlier Faro presets set. A font you picked yourself is left alone. */
const OLD_FONTS: Record<string, string[]> = {
  uiFontFamily: ["'Geist', 'Inter', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif"],
  monoFontFamily: ["'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Consolas, monospace"],
};

/** Moves clients on an older Faro font to the current one, once. */
export function applyFontOnce(): boolean {
  if (!isWeb() || typeof localStorage === "undefined") return false;
  try {
    if (Number(localStorage.getItem(FONT_LEVEL_KEY) ?? 0) >= FONT_VERSION) return false;
    localStorage.setItem(FONT_LEVEL_KEY, String(FONT_VERSION));
    const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
    const next: Record<string, string> = { uiFontFamily: SANS, monoFontFamily: MONO };
    const patch = Object.fromEntries(Object.entries(next).filter(([key]) => OLD_FONTS[key]!.includes(String(current[key] ?? ""))));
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
  "https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..700&family=Geist+Mono:wght@400;500&family=Instrument+Serif:ital@0;1&family=Pixelify+Sans:wght@500;600&display=swap";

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

type ChromeState = { c: Colors; glassy: boolean } | null;
let chromeState: ChromeState = null;

export function applyChrome(c: Colors | null, glassy = false): void {
  if (!isWeb()) return;
  claimLook();
  const existing = document.getElementById(CHROME_ID);
  chromeState = c ? { c, glassy } : null;
  if (!c) {
    existing?.remove();
    document.getElementById(DYN_ID)?.remove();
    lastBubble = "";
    chromeBubble = null;
    syncLoop();
    return;
  }
  const light = isLight(c.surface0);
  const line = light ? "rgba(0, 0, 0, 0.08)" : "rgba(255, 255, 255, 0.09)";
  const lineStrong = light ? "rgba(0, 0, 0, 0.12)" : "rgba(255, 255, 255, 0.13)";
  // The same lit edge as ui.tsx glass: a specular line along the top, a faint bounce at the foot,
  // a rim all around, a half-pixel hairline and a soft drop.
  const edge = light
    ? "inset 0 1px 0 0 rgba(255, 255, 255, 0.92), inset 0 -1px 0 0 rgba(255, 255, 255, 0.3), inset 0 0 0 1px rgba(255, 255, 255, 0.34), 0 0 0 0.5px rgba(20, 24, 36, 0.1), 0 1px 2px rgba(20, 24, 36, 0.05), 0 10px 28px -14px rgba(20, 24, 36, 0.26)"
    : "inset 0 1px 0 0 rgba(255, 255, 255, 0.13), inset 0 -1px 0 0 rgba(255, 255, 255, 0.04), inset 0 0 0 1px rgba(255, 255, 255, 0.07), 0 0 0 0.5px rgba(0, 0, 0, 0.5), 0 14px 36px -16px rgba(0, 0, 0, 0.75)";
  const float = light ? "0 28px 70px -30px rgba(20, 24, 34, 0.35)" : "0 32px 80px -24px rgba(0, 0, 0, 0.85)";
  // The glass takes a little of the accent, like Faro's own cards (ui.tsx glass).
  const composerBg = glassy ? (light ? tint(c.accent, "#FFFFFF", 0.05, 0.84) : tint(c.accent, "#1E1E22", 0.12, 0.66)) : c.surface1;
  const cardBg = glassy ? (light ? tint(c.accent, "#FFFFFF", 0.05, 0.72) : tint(c.accent, "#1E1E22", 0.12, 0.58)) : c.surface1;
  // Radii from the token scale: round, or stepped on Pixel.
  const rFloat = `${R.float}px`;
  const rCard = `${R.card}px`;
  const rControl = `${R.control}px`;
  const rChip = `${R.chip}px`;
  const ring = alpha(c.accent, light ? 0.16 : 0.24);
  // iOS-style tinted bubble: a little of the accent in a near-opaque fill.
  const bubble = light ? tint(c.accent, "#FFFFFF", 0.1, 0.94) : tint(c.accent, "#232328", 0.3, 0.92);
  // Over a painting the bubble is glass, still with the theme's accent in it.
  const bubbleGlass = light ? tint(c.accent, "#FFFFFF", 0.08, 0.88) : tint(c.accent, "#FFFFFF", 0.35, 0.12);
  chromeBubble = bubble;
  // Liquid glass: the highlight where light hits the curve (top-left), over a wash from the top edge.
  const sheen = light
    ? "radial-gradient(120% 90% at 0% 0%, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0) 46%), linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0) 30%)"
    : "radial-gradient(120% 90% at 0% 0%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0) 48%), linear-gradient(180deg, rgba(255, 255, 255, 0.045) 0%, rgba(255, 255, 255, 0) 38%)";
  const vibrancy = light ? "saturate(1.9) brightness(1.03)" : "saturate(1.6)";

  ensureFonts();
  const style = existing ?? document.createElement("style");
  style.id = CHROME_ID;
  style.textContent = `
:root { --faro-bubble-glass: ${bubbleGlass}; }
html, body {
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  font-optical-sizing: auto;
}
::selection { background: ${alpha(c.accent, 0.22)}; }

/* Radii follow tokens.ts R: 24 floating (composer, command center), 18 cards and bubbles, 12 controls, 6 badges. */
/* ── Composer: a glass pill with a hairline edge ── */
[data-testid="message-input-root"] {
  border-radius: ${rFloat} !important;
  border-color: transparent !important;
  background-color: ${composerBg} !important;
  background-image: ${sheen};
  -webkit-backdrop-filter: blur(28px) ${vibrancy};
  backdrop-filter: blur(28px) ${vibrancy};
  box-shadow: ${edge}, ${float} !important;
  transition: box-shadow 160ms ease-out !important;
}
[data-testid="message-input-root"]:focus-within { box-shadow: ${edge}, 0 0 0 4px ${ring}, ${float} !important; }
[data-testid="message-input-root"] textarea { font-size: 15px !important; line-height: 1.55 !important; letter-spacing: -0.006em; }
[data-testid="message-input-root"] textarea::placeholder { color: ${c.foregroundMuted}; opacity: .8; }

/* ── Messages: a bubble tinted with the accent for you, plain prose for the agent ── */
[data-testid="user-message"] { --colors-surface3: ${bubble}; }
[data-testid="user-message"] [dir="auto"] { letter-spacing: -0.011em; }
[data-testid="user-message-timestamp"], [data-testid="user-message-trailing-row"] { opacity: 0; transition: opacity 140ms ease-out; }
[data-testid="user-message"]:hover [data-testid="user-message-timestamp"],
[data-testid="user-message"]:hover [data-testid="user-message-trailing-row"] { opacity: 1; }
[data-testid="assistant-message"] { letter-spacing: -0.011em; }
[data-testid="assistant-message"] pre { border-radius: ${rControl} !important; box-shadow: 0 0 0 1px ${line}; }
[data-testid="assistant-message"] h1, [data-testid="assistant-message"] h2, [data-testid="assistant-message"] h3 { letter-spacing: -0.022em; font-weight: 600 !important; }

/* ── Prose: a reading rhythm, semibold instead of bold, code in the text colour ── */
[data-testid="assistant-message"] p, [data-testid="assistant-message"] li { line-height: 1.6 !important; }
[data-testid="assistant-message"] p { margin-bottom: 12px !important; }
[data-testid="assistant-message"] li + li { margin-top: 3px; }
[data-testid="assistant-message"] ul, [data-testid="assistant-message"] ol { padding-left: 18px !important; }
[data-testid="assistant-message"] li::marker { color: ${c.foregroundMuted}; }
[data-testid="assistant-message"] strong, [data-testid="assistant-message"] b { font-weight: 600 !important; }
[data-testid="assistant-message"] a { text-decoration: underline !important; text-decoration-color: ${alpha(c.accent, 0.35)} !important; text-underline-offset: 3px; }
[data-testid="assistant-message"] a:hover { text-decoration-color: ${c.accent} !important; }
[data-testid="assistant-message"] :not(pre) > code {
  color: ${alpha(c.foreground, 0.9)} !important;
  background-color: ${alpha(c.foreground, light ? 0.055 : 0.1)} !important;
  font-size: 0.86em !important;
  padding: 1px 5px !important;
  border-radius: 6px;
}
[data-testid="assistant-message"] a > code { color: inherit !important; }
[data-testid="assistant-message"] blockquote { border-left: 3px solid ${alpha(c.accent, 0.35)} !important; padding-left: 12px !important; color: ${c.foregroundMuted} !important; }
[data-faro-hide] { display: none !important; }

/* ── Work folds into one quiet line, like "› Worked for 8m" ── */
[data-testid="tool-call-group"], [data-testid="tool-call-badge"], [data-testid="turn-summary"] { opacity: .62; transition: opacity 140ms ease-out; }
[data-testid="tool-call-group"]:hover, [data-testid="tool-call-badge"]:hover, [data-testid="turn-summary"]:hover { opacity: 1; }
/* Copy, fork and timing show where a pointer can find them; a phone keeps them faint. */
[data-testid="turn-footer"] { opacity: .45; transition: opacity 160ms ease-out; }
@media (hover: hover) {
  [data-testid="turn-footer"] { opacity: 0; }
  [data-testid="turn-footer"]:hover, [data-testid="turn-footer"]:focus-within { opacity: .9; }
}

@keyframes faro-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
[data-testid="turn-working-indicator"] div[dir="auto"] {
  background: linear-gradient(90deg, ${c.foregroundMuted} 0%, ${c.foregroundMuted} 40%, ${c.foreground} 50%, ${c.foregroundMuted} 60%, ${c.foregroundMuted} 100%);
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent !important;
  animation: faro-shimmer 2.4s linear infinite;
}

/* ── Cards in the stream: glass with a hairline edge ── */
/* No backdrop-filter inside the chat scroller: the main pane is already frosted, and a blurred card */
/* there makes the GPU re-sample what is behind it on every scrolled frame. */
[data-testid="timeline-plan-card"], [data-testid="permission-plan-card"], [data-testid="permission-request-question"], [data-testid="turn-changes-card"] {
  border-radius: ${rCard} !important;
  border-color: transparent !important;
  background-color: ${cardBg} !important;
  background-image: ${sheen};
  box-shadow: ${edge} !important;
}

/* ── Chrome ── */
[data-testid="floating-header"] { -webkit-backdrop-filter: saturate(1.4) blur(16px); backdrop-filter: saturate(1.4) blur(16px); }
[data-testid="workspace-tabs-row"] [role="tab"], [data-testid="workspace-tabs-row"] [role="button"] { border-radius: ${rControl} !important; }
[data-testid="sidebar-nav-scroll"] [role="button"], [data-testid="sidebar-pinned-list"] [role="button"],
[data-testid="sidebar-project-list"] [role="button"], [data-testid="sidebar-status-list-scroll"] [role="button"] { border-radius: ${rControl} !important; }

[data-testid="command-center-panel"] {
  border-radius: ${rFloat} !important;
  border-color: transparent !important;
  background-color: ${composerBg} !important;
  background-image: ${sheen};
  -webkit-backdrop-filter: blur(36px) ${vibrancy};
  backdrop-filter: blur(36px) ${vibrancy};
  box-shadow: ${edge}, ${float} !important;
}
[data-testid="command-center-input"] { font-size: 15px !important; letter-spacing: -0.01em; }
[data-testid="scroll-to-bottom-button"] { border-radius: ${rChip} !important; box-shadow: ${edge} !important; }
[data-testid="context-window-meter"] { opacity: .8; }
[role="button"] {
  transition: background-color 120ms ease-out, border-color 140ms ease-out, box-shadow 160ms ease-out, opacity 120ms ease-out,
    transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1) !important;
}

/* Keyboard focus is visible: a ring in the accent, never on a mouse click (focus-visible). */
:focus-visible:not(input):not(textarea):not([contenteditable="true"]) {
  outline: 2px solid ${alpha(c.accent, 0.75)} !important;
  outline-offset: 2px !important;
}

/* Scrollbars stay out of sight until the pointer is over what scrolls, like macOS overlay bars. */
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: transparent; border-radius: 999px; border: 2px solid transparent; background-clip: padding-box; }
*:hover::-webkit-scrollbar-thumb { background-color: ${lineStrong}; }
::-webkit-scrollbar-thumb:hover { background-color: ${alpha(c.foregroundMuted, 0.55)} !important; }

@media (prefers-reduced-motion: reduce) {
  [data-testid="turn-working-indicator"] div[dir="auto"] { animation: none; color: ${c.foregroundMuted} !important; background: none; }
  [role="button"], [data-testid="message-input-root"] { transition: none !important; }
}
`;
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
  border-radius: ${R.card}px !important;
  border-top-right-radius: ${R.card}px !important;
  padding: 9px 15px !important;
  box-shadow: none !important;
}`;
}

// ── Scenery: the theme's painting behind glass panels ─────────────────────────────────────────

export type GlassLevel = "high" | "medium" | "low";
/** `shade`: a veil over a painting made for the other appearance (Sunset at night, Aurora by day). */
export type SceneryConfig = { image: string; canvas: string; side: string; light: boolean; level: GlassLevel; shade?: string | null };

const SCENERY_ID = "faro-scenery";
const GLASS = "data-faro-glass";
let sceneryState: SceneryConfig | null = null;

/**
 * How much of the theme's canvas covers the painting, per pane. `paper` is the chat (and every
 * screen that isn't Faro's): code and prose read on a near-solid sheet of the theme's paper or
 * ink. Mission Control is frosted (`main`), Home is the painting itself (`home`), the sidebar is
 * glass (`side`).
 */
const ALPHA: Record<GlassLevel, { paper: number; main: number; side: number; home: number }> = {
  high: { paper: 0.86, main: 0.5, side: 0.24, home: 0.08 },
  medium: { paper: 0.93, main: 0.66, side: 0.36, home: 0.16 },
  low: { paper: 0.97, main: 0.86, side: 0.6, home: 0.36 },
};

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
const SCENERY_FADE_MS = 420;
/** The painting on screen now (its URL and canvas), so a change can fade from it. */
let sceneryShown: { image: string; canvas: string; shade: string | null } | null = null;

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
    transition: `opacity ${SCENERY_FADE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`,
  });
  document.body.appendChild(el);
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
  const a = ALPHA[config.level];
  const bump = config.light ? 0 : 0.06;
  const style = existing ?? document.createElement("style");
  style.id = SCENERY_ID;
  const image = blobUrlFor(config.image);
  // A new painting, or the same one switching light and dark (its veil changes), fades over.
  const shade = config.shade ?? null;
  if (sceneryShown && (sceneryShown.image !== image || sceneryShown.shade !== shade)) fadeOutScenery(sceneryShown);
  sceneryShown = { image, canvas: config.canvas, shade };
  style.textContent = `
html { background: ${config.shade ? `linear-gradient(${config.shade}, ${config.shade}) fixed, ` : ""}${config.canvas} url("${image}") center / cover no-repeat fixed !important; }
body { background: transparent !important; }
:root:root { --colors-surface-sidebar: ${alpha(config.side, a.side + bump)} !important; }
[${GLASS}="side"] { -webkit-backdrop-filter: blur(26px) saturate(1.5); backdrop-filter: blur(26px) saturate(1.5); }
[${GLASS}="main"] {
  background-color: ${alpha(config.canvas, Math.min(0.985, a.paper + bump / 2))} !important;
  -webkit-backdrop-filter: blur(24px) saturate(1.2);
  backdrop-filter: blur(24px) saturate(1.2);
  transition: background-color 260ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
[${GLASS}="main"][${SCREEN}="mission"] {
  background-color: ${alpha(config.canvas, a.main + bump)} !important;
  -webkit-backdrop-filter: blur(28px) saturate(1.3);
  backdrop-filter: blur(28px) saturate(1.3);
}
[${GLASS}="main"][${SCREEN}="home"] {
  background-color: ${alpha(config.canvas, a.home + bump)} !important;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
[${GLASS}="clear"] { background-color: transparent !important; }
[${GLASS}="bubble"] {
  /* The chrome's accent-tinted glass when it is on, so the theme's colour survives the painting. */
  background-color: var(--faro-bubble-glass, ${config.light ? "rgba(255, 255, 255, 0.9)" : "rgba(255, 255, 255, 0.075)"}) !important;
  border-radius: ${R.card}px !important;
  box-shadow: ${config.light ? "inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 0 0 1px rgba(22, 26, 34, 0.07), 0 6px 18px -10px rgba(0, 0, 0, 0.28)" : "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 0 1px rgba(255, 255, 255, 0.09)"} !important;
}
[data-testid="workspace-explorer-sidebar"] {
  background-color: ${alpha(config.canvas, Math.min(0.95, a.main + 0.08 + bump))} !important;
  -webkit-backdrop-filter: blur(26px) saturate(1.4);
  backdrop-filter: blur(26px) saturate(1.4);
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

/**
 * Paseo stacks several opaque layers of its base colour. Mark them clear so the painting shows,
 * then give the sidebar and the main pane one glass tint each.
 */
function glassify(): void {
  if (!sceneryState) return;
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

  const side = document.querySelector('[data-testid="sidebar-nav-scroll"]');
  let main: FaroElement | null = null;
  let row: FaroElement | null = null;
  if (side) {
    const sideRight = side.getBoundingClientRect().right;
    let node: FaroElement | null = side;
    let panelMarked = false;
    for (let i = 0; node && node !== document.body && i < 30; i++) {
      if (!panelMarked && (node.getAttribute(GLASS) === "side" || bg(node) !== TRANSPARENT)) {
        mark(node, "side");
        panelMarked = true;
      }
      const parent: FaroElement | null = node.parentElement;
      if (parent) {
        const current: FaroElement = node;
        // The main column sits to the right of the sidebar, never inside it.
        const sibling = Array.from(parent.children)
          .filter((child) => child !== current && !child.contains(side))
          .map(solid)
          .find((child) => child.offsetWidth > 280 && child.getBoundingClientRect().left >= sideRight - 4);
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
  if (!main) return;
  mark(main, "main");
  mainPane = main;
  markScreen(main);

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

  // The composer paints a solid inner layer over its own glass.
  for (const composer of Array.from(document.querySelectorAll('[data-testid="message-input-root"]'))) {
    const w = composer.offsetWidth;
    for (const el of Array.from(composer.querySelectorAll("div"))) {
      if (el.offsetWidth < w * 0.95 || el.getAttribute(GLASS) === "clear") continue;
      if (getComputedStyle(el).backgroundColor !== TRANSPARENT) mark(el, "clear");
    }
  }
}

/** The main pane the last full pass found: the screen mark follows navigation on it between passes. */
let mainPane: FaroElement | null = null;

/**
 * Which screen the main pane shows. Paseo keeps screens mounted while hidden, so "Home is in the
 * pane" isn't "Home is on screen": the glass follows the screen you see.
 */
function markScreen(main: FaroElement): void {
  const screen = onScreen(main, '[data-testid="faro-home"]') ? "home" : onScreen(main, '[data-testid="faro-mission"]') ? "mission" : "chat";
  if (main.getAttribute(SCREEN) !== screen) main.setAttribute(SCREEN, screen);
}

let screenFrame = false;

/**
 * The screen mark alone, on the next frame after any change. The full pass waits up to 350 ms,
 * and meanwhile a new screen painted under the old one's glass (Home's clear pane over a chat).
 * It is two lookups in the pane, at most once a frame.
 */
function scheduleScreen(): void {
  const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
  if (screenFrame || !raf || !sceneryState) return;
  screenFrame = true;
  raf(() => {
    screenFrame = false;
    const main = mainPane;
    // A pane React replaced is the full pass's to find again.
    if (main && document.body.contains(main)) safely(() => markScreen(main));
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

/** Paseo's "Ctrl+L to focus" hint has no test id; it is the composer's only line ending that way. */
function tidyComposer(): void {
  if (!chromeState) return;
  for (const root of Array.from(document.querySelectorAll('[data-testid="message-input-root"]'))) {
    for (const el of Array.from(root.querySelectorAll('div[dir="auto"]'))) {
      if (el.children.length === 0 && el.getAttribute("data-faro-hide") === null && / to focus$/i.test(el.textContent ?? "")) el.setAttribute("data-faro-hide", "");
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
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
let lastSync = 0;
let lastBubbleScan = 0;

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
  safely(glassify);
  safely(tidyComposer);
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

/** A class change can give an element a new background: forget what was decided about it. */
function onMutations(records?: ArrayLike<FaroMutation>): void {
  if (records) {
    for (const r of Array.from(records)) {
      if (r.type !== "attributes") continue;
      layersSeen.delete(r.target);
      bubblesSeen.delete(r.target);
    }
  }
  scheduleScreen();
  scheduleSync();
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
      resizeTarget().addEventListener?.("resize", onResize);
    }
    // A new look: measure again soon, with the bubble's stylesheet scan.
    lastBubbleScan = 0;
    scheduleSync();
  } else {
    observer?.disconnect();
    if (observer) resizeTarget().removeEventListener?.("resize", onResize);
    observer = null;
    for (const t of [syncTimer, bubbleTimer]) if (t) clearTimeout(t);
    syncTimer = null;
    bubbleTimer = null;
  }
}

// ── Atmosphere: colour fields, grain, dither and scanlines over the whole window ─────────────

const ATMOS_ID = "faro-atmosphere";
const GRAIN_ID = "faro-grain";
const DITHER_ID = "faro-dither";
const ATMOS_STYLE_ID = "faro-atmosphere-style";

export type AtmosphereLevel = "off" | "soft" | "vivid";

const GRAIN_SVG =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='220' height='220'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1.4 -0.2'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

/**
 * The atmosphere sits over the app but under everything that floats over it: it goes right after
 * the app's root at z-index 0, so modals, menus, tooltips and lightboxes (portals added later, or
 * anything with a z-index of its own) paint over it instead of being tinted and grained.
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
  // Keep the three layers in order behind the root: fields, grain, dither.
  for (const prior of [ATMOS_ID, GRAIN_ID, DITHER_ID]) {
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

/**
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

/**
 * Colour fields (when `fields` is on), film grain, and Pixel's dither and scanlines.
 * Over a painting only the grain stays.
 */
export function applyAtmosphere(theme: FaroTheme | null, level: AtmosphereLevel, grain: boolean, fields = true): void {
  if (!isWeb()) return;
  claimLook();
  lastAtmosphere = [theme, level, grain, fields];
  const art = theme?.atmosphere ?? null;
  if (!theme || level === "off" || (!(fields && art) && !grain)) {
    for (const id of [ATMOS_ID, GRAIN_ID, DITHER_ID, ATMOS_STYLE_ID]) document.getElementById(id)?.remove();
    return;
  }
  const light = theme.appearance === "light";
  const strength = level === "vivid" ? 1 : 0.6;

  if (!document.getElementById(ATMOS_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = ATMOS_STYLE_ID;
    style.textContent = `
@keyframes faro-drift {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  50% { transform: translate3d(-2.5%, 1.5%, 0) scale(1.06); }
  100% { transform: translate3d(0, 0, 0) scale(1); }
}
#${ATMOS_ID} { animation: faro-drift 46s ease-in-out infinite; will-change: transform; }
@media (prefers-reduced-motion: reduce) { #${ATMOS_ID} { animation: none; } }`;
    document.head.appendChild(style);
  }

  const fieldsEl = layer(ATMOS_ID);
  if (fields && art) {
    Object.assign(fieldsEl.style, {
      position: "fixed",
      inset: "-6%",
      pointerEvents: "none",
      zIndex: "0",
      backgroundImage: art.fields
        .map(([color, x, y, size]) => `radial-gradient(${size}vmax ${size * 0.8}vmax at ${x}% ${y}%, ${color} 0%, transparent 70%)`)
        .join(", "),
      mixBlendMode: light ? "multiply" : "screen",
      opacity: String((light ? 0.85 : 0.75) * strength),
      display: "block",
    });
  } else fieldsEl.style.display = "none";

  const grainEl = layer(GRAIN_ID);
  if (grain) {
    Object.assign(grainEl.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "0",
      backgroundImage: GRAIN_SVG,
      backgroundSize: "220px 220px",
      mixBlendMode: light ? "multiply" : "overlay",
      opacity: String(fields ? (light ? 0.07 : 0.1) : light ? 0.04 : 0.06),
      display: "block",
    });
  } else grainEl.style.display = "none";

  const ditherEl = layer(DITHER_ID);
  if (fields && art && (art.dither || art.scanlines)) {
    const images: string[] = [];
    if (art.scanlines) images.push("repeating-linear-gradient(0deg, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px, transparent 1px, transparent 3px)");
    if (art.dither) images.push(`repeating-conic-gradient(${art.dither} 0% 25%, transparent 0% 50%)`);
    const mask = "linear-gradient(to top, black 0%, rgba(0,0,0,0.35) 9%, transparent 22%, transparent 88%, rgba(0,0,0,0.25) 100%)";
    Object.assign(ditherEl.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "0",
      backgroundImage: images.join(", "),
      backgroundSize: art.dither ? (art.scanlines ? "auto, 4px 4px" : "4px 4px") : "auto",
      maskImage: mask,
      webkitMaskImage: mask,
      mixBlendMode: "screen",
      opacity: String(0.45 * strength),
      display: "block",
    });
  } else ditherEl.style.display = "none";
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
