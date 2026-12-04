import { blobUrlFor as blobUrlForRef, rippleBackdrop, syncLook } from "./backdrop";
import { anchorRect, canPickFiles, dialogOnScreen, installCaptainShortcut, installKeys, installNextShortcut, installShortcuts, isBusy, isMacKeys, liteEffects, openExternal, pickFiles, pickSurfaceHost, pluginSideRows, pressPaseo, probeEffects, routeOnScreen, setReviewing, setTitleBadge, showPaseoShortcuts, stopStrain, stopTitleBadge, strainVersion, subscribeStrain, toggleSidebar, watchBusy, watchPresence } from "./files";
import { bindLook } from "./look";
import { ensureMotionCss, flipList, pageAsleep, stickyHead, viewMorph } from "./motion";
import { setCrumbTitles } from "./panes";
import { activeFaroTheme, applyFaroLayout, applyFontOnce, currentThemeKey, hasLayoutBackup, holdNativePicker, rememberIntro, rememberedIntro, restoreLayout, toggledTheme } from "./presets";
import { createState } from "./state";
import { BOOT_IN_MS, MAIN_GLASS, PIXEL_MS, PIXEL_ORDER, SIDE_GLASS, SIDE_MARK, type AtmosphereConfig, type BackdropKind, type EffectsReason, type EffectsSetting, type GlassLevel, type InboxKey, type PickedFile, type SceneryConfig, type SideRow } from "./types";

export { BOOT_IN_MS, MAIN_GLASS, PIXEL_MS, PIXEL_ORDER, SIDE_GLASS, SIDE_MARK };
export type { AtmosphereConfig, BackdropKind, EffectsReason, EffectsSetting, GlassLevel, InboxKey, PickedFile, SceneryConfig, SideRow };

export function createWeb() {
  const state = createState();
  const look = bindLook(state);
  return {
    openExternal,
    anchorRect,
    isMacKeys,
    installCaptainShortcut,
    installNextShortcut,
    routeOnScreen,
    installShortcuts,
    setTitleBadge,
    BOOT_IN_MS,
    PIXEL_ORDER,
    PIXEL_MS,
    ensureMotionCss: () => ensureMotionCss(state),
    flipList,
    /** Plugin unload: the last look owner's release also stops the title and strain watchers. */
    releaseLook: look.releaseLook,
    stopTitleBadge,
    stopStrain,
    currentThemeKey,
    setAppQueryClient: look.setAppQueryClient,
    switchTheme: look.switchTheme,
    toggledTheme,
    rememberedIntro,
    rememberIntro,
    applyFontOnce,
    holdNativePicker,
    hasLayoutBackup,
    applyFaroLayout,
    restoreLayout,
    applyChrome: look.applyChrome,
    SIDE_GLASS,
    MAIN_GLASS,
    blobUrlFor: (source: string) => blobUrlForRef(state, source),
    applyScenery: look.applyScenery,
    pageAsleep,
    rippleBackdrop: (x: number, y: number) => rippleBackdrop(state, x, y),
    syncLook,
    activeFaroTheme,
    applyAtmosphere: look.applyAtmosphere,
    stickyHead: (node: unknown, bg: string, line: string, blur: boolean) => stickyHead(state, node, bg, line, blur),
    viewMorph: (update: () => void, still: boolean) => viewMorph(state, update, still),
    subscribeStrain,
    strainVersion,
    probeEffects,
    liteEffects,
    watchPresence,
    dialogOnScreen,
    installKeys,
    setReviewing,
    isBusy,
    watchBusy,
    SIDE_MARK,
    applyHeaderLook: look.applyHeaderLook,
    narrowSideOnce: look.narrowSideOnce,
    applySideChrome: look.applySideChrome,
    setCrumbTitles: (next: Map<string, string>) => setCrumbTitles(state, next),
    pressPaseo,
    pickSurfaceHost,
    toggleSidebar,
    showPaseoShortcuts,
    pluginSideRows,
    canPickFiles,
    pickFiles,
  };
}

export type WebApi = ReturnType<typeof createWeb>;
