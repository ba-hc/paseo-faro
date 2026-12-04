import { Linking, Platform } from "react-native";
import { ObserverCtor, docRef, isWeb, locRef, navRef, onScreen, shared, winRef } from "./state";
import type { EffectsReason, EffectsSetting, FaroElement, FaroMutationObserver, InboxKey, KeyLike, PickedFile, SideRow } from "./types";

const SAFE_EXTERNAL_SCHEME = /^(?:https?|mailto|vscode|vscode-insiders|cursor|zed|windsurf|vscodium|antigravity|subl|sublime|idea|webstorm):/i;
const BADGE = /^\(\d+\) /;
const IDLE_MS = 2 * 60_000;
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
const HEAT_MS = 6_000;
const CALM_MS = 30_000;
const TEST_ID = /^[a-z0-9][a-z0-9_-]*$/i;
const IMAGE_MAX = 8 * 1024 * 1024;
const TEXT_MAX = 400 * 1024;

type Strain = { busy: boolean; battery: boolean; version: number; started: boolean; heat?: ReturnType<typeof setTimeout>; calm?: ReturnType<typeof setTimeout>; listeners: Set<() => void>; stop?: () => void };
type PickedBlob = { name: string; type: string; size: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> };
type FileInput = { type: string; multiple: boolean; style: { display: string }; files: ArrayLike<PickedBlob> | null; addEventListener(type: string, fn: () => void): void; click(): void; remove(): void };
type Pressable = FaroElement & { click?: () => void; outerHTML?: string };

const titleState = () => shared("__faroTitle", () => ({ badge: 0, watch: null as FaroMutationObserver | null }));
const strain = () => shared<Strain>("__faroStrain", () => ({ busy: false, battery: false, version: 0, started: false, listeners: new Set() }));
const busyState = () => shared("__faroBusy", () => ({ reviewing: 0, lastKey: 0, listeners: new Set<() => void>() }));

export async function openExternal(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!SAFE_EXTERNAL_SCHEME.test(trimmed)) return;
  if (Platform.OS === "web") {
    (winRef().open as ((u: string, t: string, f: string) => unknown) | undefined)?.(trimmed, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(trimmed);
}

export function anchorRect(node: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!isWeb()) return null;
  const r = (node as { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } } | null)?.getBoundingClientRect?.();
  return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
}

export const isMacKeys = (): boolean => /Mac|iPhone|iPad/.test(navRef()?.platform ?? navRef()?.userAgent ?? "");

export function routeOnScreen(): { host: string; workspace: string | null } | null {
  const path = locRef()?.pathname ?? "";
  const m = /^\/h\/([^/]+)(?:\/workspace\/([^/?#]+))?/.exec(path);
  if (!m) return null;
  try {
    return { host: decodeURIComponent(m[1]!), workspace: m[2] ? decodeURIComponent(m[2]) : null };
  } catch {
    return null;
  }
}

export function installCaptainShortcut(open: () => void): () => void {
  const doc = docRef();
  const win = winRef() as { addEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void; removeEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void };
  if (!isWeb() || !doc || typeof win.addEventListener !== "function") return () => undefined;
  const mac = isMacKeys();
  const listener = (e: KeyLike) => {
    if (e.code !== "KeyJ" || e.shiftKey || e.altKey || e.repeat || e.isComposing) return;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    if (!onScreen(doc.body, '[data-testid="faro-mission"]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    open();
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener?.("keydown", listener, true);
}

export function installNextShortcut(open: () => void): () => void {
  const win = winRef() as { addEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void; removeEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void };
  if (!isWeb() || typeof win.addEventListener !== "function") return () => undefined;
  const mac = isMacKeys();
  const listener = (e: KeyLike) => {
    if (e.code !== "Period" || !e.shiftKey || e.altKey || e.repeat || e.isComposing) return;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    open();
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener?.("keydown", listener, true);
}

export function installShortcuts(actions: { mission(): void; toggleLook(): void; overview(workspaceId: string): void }, host: () => string | null): () => void {
  const win = winRef() as { addEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void; removeEventListener?: (t: string, l: (e: KeyLike) => void, c: boolean) => void };
  if (!isWeb() || typeof win.addEventListener !== "function") return () => undefined;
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
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener?.("keydown", listener, true);
}

function paintTitle(): void {
  const doc = docRef();
  if (!doc) return;
  const { badge } = titleState();
  const base = doc.title.replace(BADGE, "");
  const next = badge > 0 ? `(${badge}) ${base}` : base;
  if (doc.title !== next) doc.title = next;
}

export function setTitleBadge(count: number): void {
  const doc = docRef();
  const Obs = ObserverCtor();
  if (!isWeb() || !doc) return;
  const state = titleState();
  state.badge = count;
  paintTitle();
  if (!state.watch && Obs) {
    state.watch = new Obs(paintTitle);
    state.watch.observe(doc.head, { childList: true, characterData: true, subtree: true });
  }
}

/** Stops watching the document head for the title badge (the plugin unloading). */
export function stopTitleBadge(): void {
  const state = titleState();
  state.watch?.disconnect?.();
  state.watch = null;
}

/** Stops the CPU pressure and battery watchers; the next `subscribeStrain` starts them again. */
export function stopStrain(): void {
  const s = strain();
  s.stop?.();
  s.stop = undefined;
  if (s.heat) clearTimeout(s.heat);
  if (s.calm) clearTimeout(s.calm);
  s.heat = undefined;
  s.calm = undefined;
  s.started = false;
}

function watchStrain(): void {
  const s = strain();
  if (s.started || !isWeb()) return;
  s.started = true;
  let stopped = false;
  const stops: Array<() => void> = [];
  s.stop = () => {
    stopped = true;
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // Already gone.
      }
    }
  };
  const emit = () => {
    s.version++;
    for (const l of Array.from(s.listeners)) l();
  };
  try {
    const P = (globalThis as { PressureObserver?: new (cb: (records: Array<{ state: string }>) => void) => { observe(src: string, opts?: { sampleInterval?: number }): Promise<void>; disconnect?(): void } }).PressureObserver;
    if (typeof P === "function") {
      const watch = new P((records) => {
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
            (s.heat as { unref?: () => void }).unref?.();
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
            (s.calm as { unref?: () => void }).unref?.();
          }
        }
      });
      void watch.observe("cpu", { sampleInterval: 2_000 }).catch(() => undefined);
      stops.push(() => watch.disconnect?.());
    }
  } catch {
    // Ignore unsupported PressureObserver.
  }
  void navRef()
    ?.getBattery?.()
    .then((battery) => {
      if (stopped) return;
      const read = () => {
        const low = !battery.charging && battery.level <= 0.2;
        if (low === s.battery) return;
        s.battery = low;
        emit();
      };
      read();
      battery.addEventListener("levelchange", read);
      battery.addEventListener("chargingchange", read);
      const off = battery as { removeEventListener?: (type: string, fn: () => void) => void };
      stops.push(() => {
        off.removeEventListener?.("levelchange", read);
        off.removeEventListener?.("chargingchange", read);
      });
    })
    .catch(() => undefined);
}

export function subscribeStrain(listener: () => void): () => void {
  const s = strain();
  watchStrain();
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
  };
}

export const strainVersion = (): number => strain().version;

export function probeEffects(): { lite: boolean; cores: number; memory: number; why: EffectsReason[] } {
  const nav = navRef();
  const cores = nav?.hardwareConcurrency ?? 8;
  const memory = nav?.deviceMemory ?? 0;
  const why: EffectsReason[] = [];
  if (cores <= 4) why.push("cores");
  if (memory && memory <= 4) why.push("memory");
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    if (typeof mm === "function" && mm("(prefers-reduced-transparency: reduce)").matches) why.push("transparency");
  } catch {
    // No media query support.
  }
  if (nav?.connection?.saveData) why.push("saver");
  const s = strain();
  if (s.busy) why.push("busy");
  if (s.battery) why.push("battery");
  return { lite: why.length > 0, cores, memory, why };
}

export function liteEffects(setting: EffectsSetting): boolean {
  if (setting !== "auto") return setting === "light";
  if (!isWeb()) return false;
  return probeEffects().lite;
}

type PresenceHub = {
  doc: unknown;
  win: unknown;
  now: () => number;
  reports: Set<(focused: boolean) => void>;
  last: boolean | null;
  stop: () => void;
};
/** One set of window listeners and one 30 s timer however many surfaces watch presence. */
const presenceHubs = () => shared("__faroPresence", () => [] as PresenceHub[]);

export function watchPresence(report: (focused: boolean) => void, now: () => number = Date.now): () => void {
  const doc = docRef();
  const win = winRef() as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
  if (!doc || typeof win.addEventListener !== "function") return () => undefined;
  const hubs = presenceHubs();
  let hub = hubs.find((h) => h.doc === doc && h.win === win && h.now === now);
  if (!hub) {
    let lastInput = now();
    const looking = () => doc.visibilityState !== "hidden" && (doc.hasFocus?.() ?? true) && now() - lastInput < IDLE_MS;
    const made: PresenceHub = { doc, win, now, reports: new Set(), last: null, stop: () => undefined };
    const send = (force = false) => {
      const state = looking();
      if (!force && state === made.last) return;
      made.last = state;
      for (const fn of Array.from(made.reports)) fn(state);
    };
    const onChange = () => send();
    const onInput = () => {
      lastInput = now();
      if (made.last === false) send();
    };
    win.addEventListener("focus", onChange);
    win.addEventListener("blur", onChange);
    doc.addEventListener?.("visibilitychange", onChange);
    for (const type of INPUT_EVENTS) win.addEventListener(type, onInput);
    const timer = setInterval(() => send(made.last === true && looking()), 30_000);
    (timer as { unref?: () => void }).unref?.();
    made.last = looking();
    made.stop = () => {
      clearInterval(timer);
      win.removeEventListener?.("focus", onChange);
      win.removeEventListener?.("blur", onChange);
      doc.removeEventListener?.("visibilitychange", onChange);
      for (const type of INPUT_EVENTS) win.removeEventListener?.(type, onInput);
    };
    hubs.push(made);
    hub = made;
  }
  const mine = hub;
  mine.reports.add(report);
  report(mine.last ?? false);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    mine.reports.delete(report);
    if (mine.reports.size === 0) {
      mine.stop();
      const at = hubs.indexOf(mine);
      if (at >= 0) hubs.splice(at, 1);
    }
    if (mine.last) report(false);
  };
}

function typingNow(): boolean {
  const el = docRef()?.activeElement;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || !!el.isContentEditable);
}

export function dialogOnScreen(): boolean {
  const open = (docRef() as unknown as { querySelectorAll?: (s: string) => ArrayLike<{ getClientRects?: () => ArrayLike<unknown> }> } | undefined)?.querySelectorAll?.(
    '[role="dialog"], [aria-modal="true"], [data-testid="command-center-panel"]',
  );
  return !!open && Array.from(open).some((el) => (el.getClientRects?.().length ?? 0) > 0);
}

export function installKeys(handler: (k: InboxKey) => boolean): () => void {
  type Ev = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; isComposing: boolean; preventDefault(): void; stopImmediatePropagation(): void };
  const win = winRef() as { addEventListener?: (t: string, f: (e: Ev) => void, c?: boolean) => void; removeEventListener?: (t: string, f: (e: Ev) => void, c?: boolean) => void };
  if (Platform.OS !== "web" || typeof win.addEventListener !== "function") return () => undefined;
  const mac = isMacKeys();
  const listener = (e: Ev) => {
    if (e.isComposing) return;
    const used = handler({ key: e.key, code: e.code, mod: mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, shift: e.shiftKey, alt: e.altKey, typing: typingNow(), repeat: e.repeat, dialog: dialogOnScreen() });
    if (!used) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener?.("keydown", listener, true);
}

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
  const win = winRef() as { addEventListener?: (t: string, f: () => void, c?: boolean) => void; removeEventListener?: (t: string, f: () => void, c?: boolean) => void };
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
    (timer as { unref?: () => void }).unref?.();
  };
  win.addEventListener("keydown", onKey, true);
  s.listeners.add(check);
  return () => {
    win.removeEventListener?.("keydown", onKey, true);
    s.listeners.delete(check);
    if (timer) clearTimeout(timer);
  };
}

function firstShown(selector: string): Pressable | null {
  const doc = docRef();
  if (!doc) return null;
  const all = Array.from(doc.querySelectorAll(selector)) as Pressable[];
  return all.find((el) => el.offsetWidth > 0) ?? all[0] ?? null;
}

export function pressPaseo(testId: string): boolean {
  if (!isWeb() || !TEST_ID.test(testId)) return false;
  const el = firstShown(`[data-testid="${testId}"]`);
  if (!el?.click) return false;
  el.click();
  return true;
}

export function pickSurfaceHost(label: string): boolean {
  const doc = docRef();
  if (!isWeb() || !doc || !pressPaseo("plugin-host-filter-trigger")) return false;
  setTimeout(() => {
    const lines = Array.from(doc.querySelectorAll('[role="button"]')) as Pressable[];
    const line = lines.find((el) => el.getAttribute("data-testid") !== "plugin-host-filter-trigger" && el.offsetWidth > 0 && (el.textContent ?? "").startsWith(label));
    line?.click?.();
  }, 140);
  return true;
}

export const toggleSidebar = (): boolean => pressPaseo("menu-button");

export function showPaseoShortcuts(): void {
  const doc = docRef() as unknown as { activeElement?: { blur?: () => void } | null; body: { dispatchEvent?(e: unknown): boolean } } | undefined;
  if (!isWeb() || !doc) return;
  const Key = (globalThis as unknown as { KeyboardEvent?: new (type: string, init: Record<string, unknown>) => unknown }).KeyboardEvent;
  if (!Key) return;
  doc.activeElement?.blur?.();
  doc.body.dispatchEvent?.(new Key("keydown", { key: "?", code: "Slash", shiftKey: true, bubbles: true, cancelable: true }));
}

export function pluginSideRows(): SideRow[] {
  const doc = docRef();
  if (!isWeb() || !doc) return [];
  const side = doc.querySelector('[data-testid="plugin-sidebar-view"]')?.parentElement;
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

export const canPickFiles = (): boolean => isWeb();

async function base64Of(f: PickedBlob): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return (globalThis as unknown as { btoa(s: string): string }).btoa(bin);
}

export function pickFiles(): Promise<PickedFile[]> {
  const doc = docRef();
  if (!isWeb() || !doc) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = doc.createElement("input") as unknown as FileInput;
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    const win = winRef() as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
    let done = false;
    let picked = false;
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (files: PickedFile[]) => {
      if (done) return;
      done = true;
      if (focusTimer) clearTimeout(focusTimer);
      win.removeEventListener?.("focus", onFocus);
      input.remove();
      resolve(files);
    };
    const onFocus = () => {
      if (done || picked || focusTimer) return;
      focusTimer = setTimeout(() => {
        focusTimer = undefined;
        if (!picked && !input.files?.length) finish([]);
      }, 500);
    };
    input.addEventListener("cancel", () => finish([]));
    input.addEventListener("change", () => {
      picked = true;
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
    win.addEventListener?.("focus", onFocus);
    doc.body.appendChild(input as unknown as FaroElement);
    try {
      input.click();
    } catch {
      finish([]);
    }
  });
}
