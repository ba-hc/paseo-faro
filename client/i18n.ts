/**
 * Interface language (Settings → Appearance → Language). Strings are keyed by their English text,
 * so a missing translation shows the English instead of a key. Agents' own text is never touched.
 * The Spanish table lives in `client/i18n/<area>.ts` and is served by the daemon: the client bundle
 * carries English only, fetches the pack once per host, and re-renders when it arrives.
 */
import * as pluginClient from "@getpaseo/plugin/client";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { faroDevice } from "../shared/contracts";
import { i18nPack, type I18nPack } from "../shared/i18n-contract";
import { useThisHost } from "./nav";

export type Lang = "en" | "es";
export type Vars = Readonly<Record<string, string | number>>;
export type Translate = (en: string, vars?: Vars) => string;

// ── The pack cache ────────────────────────────────────────────────────────────────────────────

type PackStore = {
  /** Every pack seen this session, by version: a host on an older daemon can reuse one. */
  byVersion: Map<string, I18nPack>;
  /** The current pack of each host, so the RPC runs once per host and not once per component. */
  byHost: Map<string, I18nPack>;
  pending: Map<string, Promise<void>>;
  listeners: Set<() => void>;
  latest: I18nPack | null;
  /** The version on disk, so the same table is not written again for every host. */
  savedVersion: string | null;
};

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** Persisted per device so a Spanish window opens in Spanish before the daemon answers. */
const STORAGE_KEY = "faro.i18n.es.v1";

const storage = (): StorageLike | null => (globalThis as { localStorage?: StorageLike }).localStorage ?? null;

function isPack(value: unknown): value is I18nPack {
  if (!value || typeof value !== "object") return false;
  const pack = value as Partial<I18nPack>;
  if (pack.lang !== "es" || typeof pack.version !== "string" || !pack.strings || typeof pack.strings !== "object" || Array.isArray(pack.strings)) return false;
  return Object.values(pack.strings).every((text) => typeof text === "string");
}

function savedPack(): I18nPack | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as unknown;
    return isPack(value) ? value : null;
  } catch {
    // Unreadable or blocked storage: wait for the daemon.
    return null;
  }
}

function store(): PackStore {
  const g = globalThis as typeof globalThis & { __faroI18n?: PackStore };
  if (g.__faroI18n) return g.__faroI18n;
  const saved = savedPack();
  const created: PackStore = { byVersion: new Map(), byHost: new Map(), pending: new Map(), listeners: new Set(), latest: saved, savedVersion: saved?.version ?? null };
  if (saved) created.byVersion.set(saved.version, saved);
  return (g.__faroI18n = created);
}

function persist(s: PackStore, pack: I18nPack): void {
  if (s.savedVersion === pack.version) return;
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(pack));
    s.savedVersion = pack.version;
  } catch {
    // Full or blocked storage: the in-memory cache still keeps every surface in Spanish.
  }
}

function remember(host: string, incoming: I18nPack): void {
  if (!isPack(incoming)) return;
  const s = store();
  const pack = s.byVersion.get(incoming.version) ?? incoming;
  s.byVersion.set(pack.version, pack);
  s.byHost.set(host, pack);
  s.latest = pack;
  persist(s, pack);
  for (const fn of s.listeners) fn();
}

const subscribePacks = (fn: () => void): (() => void) => {
  const s = store();
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
  };
};

const packVersion = (): string => store().latest?.version ?? "";

function ensurePack(host: string, load: () => Promise<I18nPack>): Promise<void> {
  const s = store();
  if (s.byHost.has(host)) return Promise.resolve();
  const running = s.pending.get(host);
  if (running) return running;
  const task = load()
    .then((pack) => remember(host, pack))
    .catch(() => undefined)
    .finally(() => {
      s.pending.delete(host);
    });
  s.pending.set(host, task);
  return task;
}

/** Stores a pack the daemon sent (also what the tests use to exercise Spanish without an RPC). */
export function cacheEsPack(pack: I18nPack, host = "default"): void {
  remember(host, pack);
}

/** The version behind the Spanish now on screen, or null before the first pack arrived. */
export function esPackVersion(): string | null {
  return store().latest?.version ?? null;
}

// ── Translating ───────────────────────────────────────────────────────────────────────────────

export function translate(lang: Lang, en: string, vars?: Vars): string {
  const s = lang === "es" ? (store().latest?.strings[en] ?? en) : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

let lastLang: Lang = "en";

/** The language the last render read, for places that can't call hooks (error fallbacks). */
export const currentLang = (): Lang => lastLang;

export function useLang(): Lang {
  const device = pluginClient.useSettings(faroDevice);
  const lang = device.status === "ready" ? device.values.language : "en";
  const host = useThisHost() ?? "default";
  const readPack = pluginClient.useRpc(i18nPack);
  // Re-renders this surface when the pack for this host (or a newer one) lands. Until then
  // `translate` returns the English text, so a slow daemon never blanks a screen.
  useSyncExternalStore(subscribePacks, packVersion, packVersion);
  useEffect(() => {
    if (lang !== "es") return;
    void ensurePack(host, () => readPack({ lang: "es" }));
  }, [lang, host, readPack]);
  lastLang = lang;
  return lang;
}

/** `const t = useT(); t("Needs you")`, `t("Resets in {time}", { time })`. */
export function useT(): Translate {
  const lang = useLang();
  return useCallback((en: string, vars?: Vars) => translate(lang, en, vars), [lang]);
}
