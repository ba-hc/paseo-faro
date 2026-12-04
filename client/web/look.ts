import type { FaroThemeKey } from "../themes";
import { EASE_FLUID, R, isLight, neutral, type Colors } from "../tokens";
import { GRAIN_SVG, blobUrlFor, ensureFonts, fadeOutScenery, holdBackdrop, installGlow, releaseSceneryBlob, rippleBackdrop, setLayer, syncHalftone, uninstallGlow } from "./backdrop";
import { buildChromeCss, buildHeaderLookCss, buildSideChromeCss } from "./chrome-css";
import { motionOff, pageAsleep, releaseMotion, watchLoops } from "./motion";
import { attempt, claimLook, computedStyleOf, docRef, handOff, isWeb, locRef, lookOwners, mixRgb, navRef, nextFrame, ObserverCtor, olderDrewLast, readJson, releaseStyle, retainStyle, rgbOf, safely, setLookWant, storageRef, styleHolds } from "./state";
import { stopStrain, stopTitleBadge } from "./files";
import { enterScreen, findPanes, framePanes, glassify, hasUserBubble, markBubbles, markCrumb, markScreen, markTabs, refreshBubble, tidyComposer } from "./panes";
import { APP_SETTINGS_KEY, APP_SETTINGS_QUERY, themeId } from "./presets";
import { ATMOS_ID, ATMOS_STYLE_ID, BACKDROP_LAYERS, CHROME_ID, DITHER_ID, DYN_ID, FONTS_ID, GLASS, GRAIN_ID, HALFTONE_ID, LITE_GLASS, LOOK_MARK, MAIN_GLASS, PANE, SCENERY_ID, SCREEN_ID, SIDE_GLASS, VEIL_ID, type AppQueryClient, type AtmosphereConfig, type FaroElement, type FaroMutation, type SceneryConfig, type WebState } from "./types";

const SYNC_MIN_MS = 350;
const BUBBLE_MIN_MS = 2_500;
const CHAT_FULL_MS = 2_000;
const CHAT_SCROLL = '[data-testid="agent-chat-scroll"]';
const USER_MESSAGE = '[data-testid="user-message"]';
const ASSISTANT_MESSAGE = '[data-testid="assistant-message"]';
const REVEAL_MS = 780;
const REVEAL_STYLE_ID = "faro-reveal";
const HEADER_LOOK_ID = "faro-header-look";
const SIDE_CHROME_ID = "faro-side-chrome";
/** Styles and the tooltip that `clearLook` sweeps when the last look owner leaves. */
const LEFTOVER_IDS = [HEADER_LOOK_ID, SIDE_CHROME_ID, "faro-hide-picker", REVEAL_STYLE_ID, "faro-tip"] as const;
const PANEL_STATE_KEY = "panel-state";
const SIDE_WIDTH_DONE = "faro:side-width-268";
const PROTOTYPE_SIDE = 268;
const PASEO_DEFAULT_SIDE = 320;

const resizeTarget = () => globalThis as unknown as Partial<{ addEventListener(t: "resize", fn: () => void): void; removeEventListener(t: "resize", fn: () => void): void }>;

export function bindLook(state: WebState) {
  state.holdBackdrop = () => holdBackdrop(state, pageAsleep);

  function scheduleScreen(): void {
    const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
    const doc = docRef();
    if (state.screenFrame || !raf || !doc || (!state.sceneryState && !state.chromeState)) return;
    state.screenFrame = true;
    raf(() => {
      state.screenFrame = false;
      const main = state.mainPane;
      if (main && doc.body.contains(main)) {
        safely(() => markScreen(state, main));
        safely(() => enterScreen(state, main));
      }
    });
  }

  function runSync(): void {
    state.syncTimer = null;
    if (!state.chromeState && !state.sceneryState) return;
    state.lastSync = Date.now();
    const panes = attempt(findPanes);
    if (panes) {
      state.mainPane = panes.main;
      safely(() => markScreen(state, panes.main));
      safely(() => enterScreen(state, panes.main));
    }
    safely(() => glassify(state, panes));
    safely(() => framePanes(state, panes));
    safely(() => tidyComposer(state));
    safely(markTabs);
    safely(() => markCrumb(state));
    const since = state.lastSync - state.lastBubbleScan;
    if (since >= BUBBLE_MIN_MS) {
      state.lastBubbleScan = state.lastSync;
      safely(() => refreshBubble(state));
    } else if (!state.bubbleTimer) {
      state.bubbleTimer = setTimeout(() => {
        state.bubbleTimer = null;
        state.lastBubbleScan = Date.now();
        safely(() => refreshBubble(state));
      }, BUBBLE_MIN_MS - since);
    }
  }

  function scheduleSync(): void {
    if (state.syncTimer) return;
    const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
    state.syncTimer = setTimeout(() => {
      if (raf) raf(runSync);
      else runSync();
    }, Math.max(0, SYNC_MIN_MS - (Date.now() - state.lastSync)));
  }

  function runChat(): void {
    state.chatTimer = null;
    const doc = docRef();
    if (!doc || (!state.chromeState && !state.sceneryState)) return;
    state.lastChat = Date.now();
    if (state.sceneryState && state.bubbleDirty) safely(() => markBubbles(state, computedStyleOf(doc.documentElement)));
    if (state.lastChat - state.lastSync >= CHAT_FULL_MS) scheduleSync();
  }

  function scheduleChat(): void {
    if (state.chatTimer || state.syncTimer) return;
    const raf = (globalThis as { requestAnimationFrame?: (fn: () => void) => number }).requestAnimationFrame;
    state.chatTimer = setTimeout(() => {
      if (raf) raf(runChat);
      else runChat();
    }, Math.max(0, SYNC_MIN_MS - (Date.now() - state.lastChat)));
  }

  /** Nodes known to sit inside an assistant answer, which never moves out of it while attached. */
  let streaming = new WeakSet<FaroElement>();

  function onMutations(records?: ArrayLike<FaroMutation>): void {
    let outside = !records;
    let structural = false;
    if (records) {
      let last: FaroElement | null = null;
      for (const r of Array.from(records)) {
        if (r.type === "attributes") {
          state.layersSeen.delete(r.target);
          state.bubblesSeen.delete(r.target);
        }
        if (outside || r.target === last) continue;
        last = r.target;
        // Token streaming lands hundreds of records a second on the same few nodes inside an
        // answer: once a node is known to sit in one, skip it without walking up the tree again.
        if (streaming.has(r.target)) continue;
        if (!r.target.closest?.(CHAT_SCROLL)) {
          outside = true;
          continue;
        }
        if (r.target.closest?.(USER_MESSAGE)) {
          state.bubbleDirty = true;
          structural = true;
          continue;
        }
        if (r.target.closest?.(ASSISTANT_MESSAGE)) {
          streaming.add(r.target);
          continue;
        }
        structural = true;
        for (const node of [...Array.from(r.addedNodes ?? []), ...Array.from(r.removedNodes ?? [])]) {
          if (hasUserBubble(node)) {
            state.bubbleDirty = true;
            break;
          }
        }
      }
    }
    if (outside) {
      scheduleScreen();
      scheduleSync();
    } else if (structural) scheduleChat();
  }

  function onHeadMutations(): void {
    if (state.reclaimTimer || !olderDrewLast(state)) return;
    state.reclaimTimer = setTimeout(() => {
      state.reclaimTimer = null;
      if (olderDrewLast(state)) safely(restoreLook);
    }, 60);
  }

  function onResize(): void {
    state.layersSeen = new WeakSet();
    state.bubblesSeen = new WeakSet();
    state.bubbleDirty = true;
    scheduleSync();
  }

  function syncLoop(): void {
    const doc = docRef();
    const Obs = ObserverCtor();
    const active = !!state.chromeState || !!state.sceneryState;
    if (active && doc) {
      if (!state.observer && Obs) {
        streaming = new WeakSet();
        state.observer = new Obs(onMutations);
        state.observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
        state.headObserver = new Obs(onHeadMutations);
        state.headObserver.observe(doc.head, { childList: true, characterData: true, subtree: true });
        resizeTarget().addEventListener?.("resize", onResize);
      }
      state.lastBubbleScan = 0;
      state.bubbleDirty = true;
      scheduleSync();
    } else {
      state.observer?.disconnect();
      state.headObserver?.disconnect();
      if (state.observer) resizeTarget().removeEventListener?.("resize", onResize);
      state.observer = null;
      state.headObserver = null;
      for (const t of [state.syncTimer, state.bubbleTimer, state.reclaimTimer, state.chatTimer]) if (t) clearTimeout(t);
      state.syncTimer = null;
      state.bubbleTimer = null;
      state.reclaimTimer = null;
      state.chatTimer = null;
    }
  }
  state.syncLoop = syncLoop;

  function applyChrome(c: Colors | null, glassy = false, lite = false): void {
    const doc = docRef();
    if (!isWeb() || !doc) return;
    claimLook(state);
    setLookWant(state, "chrome", !!c, c ? () => applyChrome(c, glassy, lite) : undefined);
    const existing = doc.getElementById(CHROME_ID);
    state.chromeState = c ? { c, glassy, lite } : null;
    if (!c) {
      state.lastBubble = "";
      state.chromeBubble = null;
      if (handOff(state.owner, "chrome")) {
        syncLoop();
        return;
      }
      existing?.remove();
      doc.getElementById(DYN_ID)?.remove();
      for (const el of Array.from(doc.querySelectorAll(`[${PANE}]`))) el.removeAttribute(PANE);
      uninstallGlow();
      syncLoop();
      return;
    }
    const light = isLight(c.surface0);
    const k = neutral(light);
    state.chromeBubble = rgbOf(k.bubble);
    const gap = glassy ? "transparent" : mixRgb(c.surface0, "#000000", light ? 0.05 : 0.42);
    ensureFonts();
    installGlow();
    watchLoops(state);
    const style = existing ?? doc.createElement("style");
    style.id = CHROME_ID;
    const css = buildChromeCss(c, glassy, lite, gap);
    if (existing && existing.textContent === css) {
      syncLoop();
      return;
    }
    style.textContent = css;
    if (!existing) doc.head.appendChild(style);
    state.lastBubble = "";
    state.lastRuleCount = -1;
    syncLoop();
  }

  function applyScenery(config: SceneryConfig | null): void {
    const doc = docRef();
    if (!isWeb() || !doc) return;
    claimLook(state);
    setLookWant(state, "scenery", !!config, config ? () => applyScenery(config) : undefined);
    state.sceneryState = config;
    const existing = doc.getElementById(SCENERY_ID);
    if (!config) {
      if (handOff(state.owner, "scenery")) {
        syncLoop();
        return;
      }
      fadeOutScenery(state.sceneryShown);
      state.sceneryShown = null;
      existing?.remove();
      releaseSceneryBlob(state);
      for (const el of Array.from(doc.querySelectorAll(`[${GLASS}]`))) el.removeAttribute(GLASS);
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
    const style = existing ?? doc.createElement("style");
    style.id = SCENERY_ID;
    const image = config.image ? blobUrlFor(state, config.image) : null;
    const shade = image ? (config.shade ?? null) : null;
    if (state.sceneryShown && (state.sceneryShown.image !== image || state.sceneryShown.shade !== shade)) fadeOutScenery(state.sceneryShown);
    state.sceneryShown = image ? { image, canvas: config.canvas, shade } : null;
    if (!image) releaseSceneryBlob(state);
    const html = image ? `${shade ? `linear-gradient(${shade}, ${shade}) fixed, ` : ""}${config.canvas} url("${image}") center / cover no-repeat fixed` : config.canvas;
    const css = `${LOOK_MARK}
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
[${GLASS}="main"][data-faro-screen="home"] {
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
    // Same css, no write: rewriting textContent re-parses the sheet and restyles the whole page.
    if (style.textContent !== css) style.textContent = css;
    if (!existing) doc.head.appendChild(style);
    syncLoop();
  }

  function applyAtmosphere(config: AtmosphereConfig | null): void {
    const doc = docRef();
    if (!isWeb() || !doc) return;
    claimLook(state);
    setLookWant(state, "atmosphere", !!config, config ? () => applyAtmosphere(config) : undefined);
    state.atmosState = config;
    if (!config) {
      if (handOff(state.owner, "atmosphere")) {
        syncLoop();
        return;
      }
      doc.getElementById(ATMOS_STYLE_ID)?.remove();
      syncHalftone(state, null, pageAsleep);
      for (const id of BACKDROP_LAYERS) if (id !== HALFTONE_ID) setLayer(id, null);
      return;
    }
    doc.getElementById(ATMOS_STYLE_ID)?.remove();
    syncHalftone(state, config, pageAsleep);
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
    setLayer(VEIL_ID, dim > 0.001 ? { background: `radial-gradient(130% 100% at 55% 40%, rgba(5, 7, 16, ${(dim * 0.55).toFixed(3)}) 0%, rgba(5, 7, 16, ${(dim * 1.25).toFixed(3)}) 100%)` } : null);
    const images: string[] = [];
    if (fields && config.scanlines) images.push("repeating-linear-gradient(0deg, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px, transparent 1px, transparent 3px)");
    if (fields && config.dither) images.push(`repeating-conic-gradient(${config.dither} 0% 25%, transparent 0% 50%)`);
    const mask = "linear-gradient(to top, black 0%, rgba(0,0,0,0.35) 9%, transparent 22%, transparent 88%, rgba(0,0,0,0.25) 100%)";
    setLayer(
      DITHER_ID,
      images.length
        ? { backgroundImage: images.join(", "), backgroundSize: config.dither ? (config.scanlines ? "auto, 4px 4px" : "4px 4px") : "auto", maskImage: mask, webkitMaskImage: mask, mixBlendMode: "screen" }
        : null,
      0.45,
    );
    setLayer(
      SCREEN_ID,
      config.fineScreen && config.kind !== "dots"
        ? { backgroundImage: `radial-gradient(${light ? "rgba(60, 40, 30, 0.12)" : "rgba(4, 6, 14, 0.62)"} 0.85px, transparent 1.25px)`, backgroundSize: "5px 5px" }
        : null,
      light ? 0.26 : 0.22,
    );
    setLayer(GRAIN_ID, config.grain && !lite ? { backgroundImage: GRAIN_SVG, backgroundSize: "160px 160px", mixBlendMode: "overlay" } : null, light ? 0.06 : 0.08);
  }

  function restoreLook(): void {
    applyChrome(state.chromeState?.c ?? null, state.chromeState?.glassy ?? false, state.chromeState?.lite ?? false);
    applyScenery(state.sceneryState);
    applyAtmosphere(state.atmosState);
  }
  state.restoreLook = restoreLook;

  function clearLook(): void {
    const doc = docRef();
    if (!doc) return;
    for (const id of [CHROME_ID, DYN_ID, SCENERY_ID, ...BACKDROP_LAYERS, ATMOS_STYLE_ID, FONTS_ID]) doc.getElementById(id)?.remove();
    // The last owner is gone: no Faro style or tooltip outlives it, and the head and strain watchers stop.
    const holds = styleHolds();
    for (const id of LEFTOVER_IDS) {
      holds.delete(id);
      doc.getElementById(id)?.remove();
    }
    stopTitleBadge();
    stopStrain();
    for (const attr of [GLASS, PANE]) for (const el of Array.from(doc.querySelectorAll(`[${attr}]`))) el.removeAttribute(attr);
    uninstallGlow();
    syncHalftone(state, null, pageAsleep);
    state.lastBubble = "";
  }

  function releaseLook(): void {
    if (!isWeb()) return;
    releaseMotion(state);
    state.loopsAwake?.();
    state.loopsAwake = null;
    const owners = lookOwners();
    owners.delete(state.owner);
    // This owner's holds on shared styles go with it, however many it took.
    for (const [id, mine] of [...styleHolds()]) {
      while (mine.has(state.owner)) releaseStyle(state.owner, id);
    }
    state.chromeState = null;
    state.sceneryState = null;
    state.mainPane = null;
    state.atmosState = null;
    syncHalftone(state, null, pageAsleep);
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

  function setAppQueryClient(client: AppQueryClient | null): void {
    state.appQueryClient = client;
  }

  function revealFrom(origin: { x: number; y: number }, apply: () => boolean): void {
    const doc = docRef();
    if (!doc || typeof doc.startViewTransition !== "function" || motionOff()) {
      apply();
      return;
    }
    const win = globalThis as unknown as { innerWidth?: number; innerHeight?: number };
    const w = win.innerWidth ?? 1440;
    const h = win.innerHeight ?? 900;
    const radius = Math.hypot(Math.max(origin.x, w - origin.x), Math.max(origin.y, h - origin.y));
    retainStyle(state.owner, REVEAL_STYLE_ID, "::view-transition-old(root), ::view-transition-new(root) { animation: none; mix-blend-mode: normal; }");
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseStyle(state.owner, REVEAL_STYLE_ID);
    };
    try {
      const transition = doc.startViewTransition(
        () =>
          new Promise<void>((resolve) => {
            if (!apply()) return resolve();
            nextFrame(() => setTimeout(resolve, 40));
          }),
      );
      transition.ready
        ?.then(() => {
          (doc.documentElement as unknown as { animate?: (k: Record<string, string[]>, o: { duration: number; easing: string; pseudoElement: string }) => unknown }).animate?.(
            { clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${Math.ceil(radius)}px at ${origin.x}px ${origin.y}px)`] },
            { duration: REVEAL_MS, easing: EASE_FLUID, pseudoElement: "::view-transition-new(root)" },
          );
        })
        .catch(() => undefined);
      transition.finished.then(release, release);
    } catch {
      release();
      apply();
    }
  }

  function switchTheme(key: FaroThemeKey, queryClient: AppQueryClient | null, origin?: { x: number; y: number } | null): void {
    const st = storageRef();
    if (!isWeb() || !st) return;
    const patch = { theme: "plugin", pluginThemeId: themeId(key) };
    const client = queryClient ?? state.appQueryClient;
    const apply = (): boolean => {
      try {
        const stored = readJson<Record<string, unknown>>(APP_SETTINGS_KEY, {});
        st.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...stored, ...patch }));
        const live = client?.getQueryData(APP_SETTINGS_QUERY);
        if (client && live && typeof live === "object") {
          client.setQueryData(APP_SETTINGS_QUERY, { ...(live as Record<string, unknown>), ...patch });
          return true;
        }
        setTimeout(() => locRef()?.reload?.(), 120);
      } catch {
        // Storage unavailable.
      }
      return false;
    };
    if (!origin || !client) {
      apply();
      return;
    }
    rippleBackdrop(state, origin.x, origin.y);
    revealFrom(origin, apply);
  }

  function applyHeaderLook(on: boolean): void {
    if (!isWeb()) return;
    if (!on) {
      releaseStyle(state.owner, HEADER_LOOK_ID);
      return;
    }
    retainStyle(state.owner, HEADER_LOOK_ID, buildHeaderLookCss());
  }

  function narrowSideOnce(): void {
    const st = storageRef();
    if (!isWeb() || !st) return;
    try {
      if (st.getItem(SIDE_WIDTH_DONE)) return;
      st.setItem(SIDE_WIDTH_DONE, "1");
      const up = (globalThis as unknown as { performance?: { now(): number } }).performance?.now() ?? 0;
      if (up > 10_000) return;
      const stored = readJson<{ state?: Record<string, unknown>; version?: number }>(PANEL_STATE_KEY, {});
      const width = stored.state?.sidebarWidth;
      if (!stored.state || (width !== undefined && width !== PASEO_DEFAULT_SIDE)) return;
      st.setItem(PANEL_STATE_KEY, JSON.stringify({ ...stored, state: { ...stored.state, sidebarWidth: PROTOTYPE_SIDE } }));
      locRef()?.reload?.();
    } catch {
      // Storage unavailable.
    }
  }

  function applySideChrome(on: boolean): void {
    if (!isWeb()) return;
    if (!on) {
      releaseStyle(state.owner, SIDE_CHROME_ID);
      return;
    }
    const browser = !/Electron/i.test(navRef()?.userAgent ?? "");
    retainStyle(state.owner, SIDE_CHROME_ID, buildSideChromeCss(browser));
  }

  return { applyChrome, applyScenery, applyAtmosphere, releaseLook, setAppQueryClient, switchTheme, applyHeaderLook, narrowSideOnce, applySideChrome };
}
