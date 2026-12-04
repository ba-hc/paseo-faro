import type { Colors } from "../tokens";
import type { Halftone } from "../halftone";

export interface FaroStyle {
  [property: string]: unknown;
}

export interface FaroElement {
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

export interface FaroRule {
  cssText: string;
  selectorText?: string;
  cssRules?: ArrayLike<FaroRule>;
}

export interface FaroDocument {
  getElementById(id: string): FaroElement | null;
  createElement(tag: string): FaroElement;
  querySelector(selector: string): FaroElement | null;
  querySelectorAll(selector: string): ArrayLike<FaroElement>;
  documentElement: FaroElement;
  styleSheets: ArrayLike<{ cssRules: ArrayLike<FaroRule> }>;
  head: FaroElement & { appendChild(node: FaroElement): void };
  title: string;
  body: FaroElement & { appendChild(node: FaroElement): void; insertBefore(node: FaroElement, before: FaroElement | null): void; firstElementChild: FaroElement | null };
  activeElement?: { tagName?: string; isContentEditable?: boolean; blur?: () => void } | null;
  visibilityState?: string;
  hasFocus?: () => boolean;
  startViewTransition?: (update: () => Promise<void>) => { ready?: Promise<void>; finished: Promise<unknown> };
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
}

export type FaroMutation = {
  type: string;
  target: FaroElement;
  addedNodes?: ArrayLike<FaroElement>;
  removedNodes?: ArrayLike<FaroElement>;
};

export interface FaroMutationObserver {
  observe(target: FaroElement, options: { childList?: boolean; characterData?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[] }): void;
  disconnect(): void;
}

export type KeyLike = {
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

export type GlassLevel = "high" | "medium" | "low";
export type SceneryConfig = { image: string | null; canvas: string; light: boolean; level: GlassLevel; shade?: string | null; lite?: boolean };
export type BackdropKind = "dots" | "painting" | "fields";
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
  image?: string | null;
  accent?: string;
};
export type EffectsSetting = "auto" | "full" | "light";
export type EffectsReason = "cores" | "memory" | "transparency" | "saver" | "busy" | "battery";
export type InboxKey = { key: string; code: string; mod: boolean; shift: boolean; alt: boolean; typing: boolean; repeat: boolean; dialog: boolean };
export type SideRow = { id: string; label: string; svg: string | null };
export type PickedFile = { name: string; mimeType: string; image?: string; text?: string; tooBig?: boolean };

export interface AppQueryClient {
  getQueryData(key: readonly unknown[]): unknown;
  setQueryData(key: readonly unknown[], value: unknown): unknown;
}

export type ChromeState = { c: Colors; glassy: boolean; lite: boolean } | null;
export type ScreenLevel = { box: FaroElement; shown: FaroElement };
export type ScreenPath = { pane: FaroElement; levels: ScreenLevel[]; nodes: Set<FaroElement> };
export type LookKind = "chrome" | "scenery" | "atmosphere";
export type LookOwner = {
  at: number;
  restore: () => void;
  version?: number;
  wants?: Partial<Record<LookKind, boolean>>;
  apply?: Partial<Record<LookKind, () => void>>;
};
export type Panes = { side: FaroElement | null; main: FaroElement; row: FaroElement | null };

export type WebState = {
  owner: string;
  restoreLook: () => void;
  syncLoop: () => void;
  holdBackdrop: () => void;
  loopsAwake: (() => void) | null;
  reclaimTimer: ReturnType<typeof setTimeout> | null;
  appQueryClient: AppQueryClient | null;
  chromeState: ChromeState;
  chromeBubble: string | null;
  lastBubble: string;
  lastRuleCount: number;
  sceneryState: SceneryConfig | null;
  sceneryBlob: { source: string; url: string } | null;
  sceneryShown: { image: string; canvas: string; shade: string | null } | null;
  layersSeen: WeakSet<FaroElement>;
  layersKey: string;
  bubblesSeen: WeakSet<FaroElement>;
  bubblesKey: string;
  mainPane: FaroElement | null;
  screenSeen: ScreenPath | null;
  screenEnter: { cancel(): void } | null;
  screenFrame: boolean;
  observer: FaroMutationObserver | null;
  headObserver: FaroMutationObserver | null;
  syncTimer: ReturnType<typeof setTimeout> | null;
  bubbleTimer: ReturnType<typeof setTimeout> | null;
  lastSync: number;
  lastBubbleScan: number;
  chatTimer: ReturnType<typeof setTimeout> | null;
  lastChat: number;
  bubbleDirty: boolean;
  halftone: Halftone | null;
  halftoneOpts: { image: string; light: boolean; accent: string; still: boolean } | null;
  backdropScreen: string | null;
  backdropHeld: boolean | null;
  backdropUnwatch: (() => void) | null;
  atmosState: AtmosphereConfig | null;
  morphing: boolean;
  crumbTitles: Map<string, string>;
};

export const BOOT_IN_MS = 550;
export const PIXEL_ORDER = [0, 1, 2, 5, 4, 3];
export const PIXEL_MS = 1100;
export const LOOK_VERSION = 2;
export const LOOK_MARK = `/* faro-look ${LOOK_VERSION} */`;
export const SIDE_GLASS: Record<GlassLevel, { dark: string; light: string; blur: number }> = {
  high: { dark: "rgba(22, 21, 28, 0.38)", light: "rgba(251, 248, 245, 0.42)", blur: 28 },
  medium: { dark: "rgba(14, 14, 19, 0.7)", light: "rgba(251, 249, 246, 0.74)", blur: 44 },
  low: { dark: "rgba(24, 23, 30, 0.92)", light: "rgba(251, 248, 245, 0.95)", blur: 70 },
};
export const MAIN_GLASS = { dark: "rgba(13, 13, 17, 0.76)", light: "rgba(255, 255, 255, 0.8)", blur: 90 };
export const LITE_GLASS = {
  side: { dark: "rgba(24, 23, 29, 0.96)", light: "rgba(249, 246, 243, 0.96)" },
  main: { dark: "rgba(21, 21, 24, 0.985)", light: "rgba(255, 255, 255, 0.985)" },
};
export const SIDE_MARK = "faro-side";
export const CHROME_ID = "faro-chrome";
export const DYN_ID = "faro-chrome-dynamic";
export const FONTS_ID = "faro-fonts";
export const SCENERY_ID = "faro-scenery";
export const SCENERY_FADE_ID = "faro-scenery-fade";
export const ATMOS_ID = "faro-atmosphere";
export const HALFTONE_ID = "faro-halftone";
export const VEIL_ID = "faro-veil";
export const DITHER_ID = "faro-dither";
export const SCREEN_ID = "faro-fine-screen";
export const GRAIN_ID = "faro-grain";
export const ATMOS_STYLE_ID = "faro-atmosphere-style";
export const BACKDROP_LAYERS = [ATMOS_ID, HALFTONE_ID, VEIL_ID, DITHER_ID, SCREEN_ID, GRAIN_ID] as const;
export const GLASS = "data-faro-glass";
export const PANE = "data-faro-pane";
export const SCREEN = "data-faro-screen";
export const ASLEEP_ATTR = "data-faro-asleep";
export const LAYER_FADE_MS = 600;
export const SCENERY_FADE_MS = 1000;
export const AWAKE_IDLE_MS = 60_000;
export const TRANSPARENT = "rgba(0, 0, 0, 0)";
