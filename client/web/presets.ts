import { FARO_THEMES, pairOf, themeByKey, themeForSurface, type FaroTheme, type FaroThemeKey } from "../themes";
import { MONO, SANS } from "../tokens";
import { docRef, isWeb, locRef, readJson, shared, storageRef } from "./state";

export const APP_SETTINGS_KEY = "@paseo:app-settings";
export const APP_SETTINGS_QUERY = ["app-settings"] as const;
export const themeId = (key: FaroThemeKey): string => `faro/theme/${key}`;

const RELOAD_AT_KEY = "faro:preset-reload-at";
const LAYOUT_BACKUP_KEY = "faro:layout-backup";
const INTRO_KEY = "faro:intro";
const FONT_LEVEL_KEY = "faro:font-level";
const FONT_VERSION = 3;
const HIDE_PICKER_ID = "faro-hide-picker";
const NAV_ORDER = ["plugin:faro:home", "plugin:faro:mission", "new-workspace", "search", "history", "schedules"];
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

const pickerHolds = () => shared("__faroPickerHolds", () => ({ count: 0 }));

export function currentThemeKey(): FaroThemeKey | null {
  if (!isWeb() || !storageRef()) return null;
  const id = String(readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {}).pluginThemeId ?? "");
  return FARO_THEMES.find((t) => themeId(t.key) === id)?.key ?? null;
}

export function activeFaroTheme(surface0: string): FaroTheme | null {
  return themeForSurface(surface0) ?? FARO_THEMES.find((t) => t.key === currentThemeKey()) ?? null;
}

export function toggledTheme(): FaroThemeKey {
  const current = currentThemeKey();
  const pair = current ? pairOf(current) : null;
  if (pair) return pair;
  return (themeByKey(current)?.appearance ?? "dark") === "light" ? "aurora" : "atardecer";
}

function preset(current: Record<string, unknown>): Record<string, unknown> {
  type Item = { key: string; visible: boolean };
  const had = Array.isArray(current.sidebarNavItems) ? (current.sidebarNavItems as Item[]) : [];
  const nav = had.filter((item) => !NAV_ORDER.includes(item.key));
  const first = NAV_ORDER.map((key) => ({ key, visible: had.find((item) => item.key === key)?.visible ?? true }));
  const sidePane = (current.openInSidePane as Record<string, boolean> | undefined) ?? {};
  const pluginTheme = String(current.pluginThemeId ?? "");
  return {
    theme: "plugin",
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

export function rememberedIntro(): boolean | null {
  const st = storageRef();
  if (!isWeb() || !st) return null;
  try {
    const v = st.getItem(INTRO_KEY);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
}

export function rememberIntro(on: boolean): void {
  const st = storageRef();
  if (!isWeb() || !st) return;
  try {
    st.setItem(INTRO_KEY, on ? "1" : "0");
  } catch {
    // Storage unavailable.
  }
}

function reloadSoon(): boolean {
  const st = storageRef();
  if (!st) return false;
  const now = Date.now();
  if (now - Number(st.getItem(RELOAD_AT_KEY) ?? 0) < 60_000) return false;
  st.setItem(RELOAD_AT_KEY, String(now));
  setTimeout(() => locRef()?.reload?.(), 300);
  return true;
}

export function applyFontOnce(): boolean {
  const st = storageRef();
  if (!isWeb() || !st) return false;
  try {
    if (Number(st.getItem(FONT_LEVEL_KEY) ?? 0) >= FONT_VERSION) return false;
    st.setItem(FONT_LEVEL_KEY, String(FONT_VERSION));
    const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
    const next: Record<string, unknown> = { uiFontFamily: SANS, monoFontFamily: MONO, contentMaxWidth: 700 };
    const patch = Object.fromEntries(Object.entries(next).filter(([key]) => (OLD_LOOK[key] ?? []).includes(current[key])));
    if (Object.keys(patch).length === 0) return false;
    st.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
    return reloadSoon();
  } catch {
    return false;
  }
}

export function holdNativePicker(): () => void {
  const doc = docRef();
  if (!isWeb() || !doc) return () => undefined;
  pickerHolds().count++;
  if (!doc.getElementById(HIDE_PICKER_ID)) {
    const el = doc.createElement("style");
    el.id = HIDE_PICKER_ID;
    const shown = `[data-testid="agent-controls-toolbar"]:has([data-testid="faro-chat-model"]:not([aria-hidden="true"] *))`;
    el.textContent = [
      `${shown} [data-testid="combined-model-selector"], ${shown} [data-testid="agent-thinking-selector"] { display: none !important; }`,
      `${shown} > [data-testid="plugin-toolbar-items"] { order: -1; }`,
    ].join("\n");
    doc.head.appendChild(el);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const holds = pickerHolds();
    holds.count = Math.max(0, holds.count - 1);
    if (holds.count === 0) docRef()?.getElementById(HIDE_PICKER_ID)?.remove();
  };
}

type LayoutBackup = { at: string; values: Record<string, unknown>; absent: string[] };

export function hasLayoutBackup(): boolean {
  const st = storageRef();
  if (!isWeb() || !st) return false;
  try {
    return !!st.getItem(LAYOUT_BACKUP_KEY);
  } catch {
    return false;
  }
}

export function applyFaroLayout(): boolean {
  const st = storageRef();
  if (!isWeb() || !st) return false;
  const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
  const patch = preset(current);
  const changed = Object.entries(patch).some(([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value));
  if (!changed) return false;
  if (!st.getItem(LAYOUT_BACKUP_KEY)) {
    const keys = Object.keys(patch);
    const backup: LayoutBackup = {
      at: new Date().toISOString(),
      values: Object.fromEntries(keys.filter((k) => k in current).map((k) => [k, current[k]])),
      absent: keys.filter((k) => !(k in current)),
    };
    st.setItem(LAYOUT_BACKUP_KEY, JSON.stringify(backup));
  }
  st.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
  st.setItem(FONT_LEVEL_KEY, String(FONT_VERSION));
  setTimeout(() => locRef()?.reload?.(), 300);
  return true;
}

export function restoreLayout(): boolean {
  const st = storageRef();
  if (!isWeb() || !st) return false;
  const backup = readJson<LayoutBackup | null>(LAYOUT_BACKUP_KEY, null);
  if (!backup || typeof backup !== "object" || !backup.values || typeof backup.values !== "object" || Array.isArray(backup.values)) return false;
  const current = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
  const next: Record<string, unknown> = { ...current, ...backup.values };
  for (const key of Array.isArray(backup.absent) ? backup.absent : []) if (typeof key === "string") delete next[key];
  st.setItem(APP_SETTINGS_KEY, JSON.stringify(next));
  st.removeItem(LAYOUT_BACKUP_KEY);
  setTimeout(() => locRef()?.reload?.(), 300);
  return true;
}
