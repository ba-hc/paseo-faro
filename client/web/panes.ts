import { monogram } from "../logic";
import { EASE_FLUID, R, markFor } from "../tokens";
import { SOLO } from "./chrome-css";
import { computedStyleOf, docRef, isWeb, onScreen, rgbOf, safely, shownIn, solid } from "./state";
import { DYN_ID, GLASS, PANE, SCREEN, TRANSPARENT, type FaroElement, type FaroRule, type Panes, type ScreenLevel, type ScreenPath, type WebState } from "./types";

const KEEP = /message-input|composer|popover|menu|dialog|sheet|toast|tooltip|command-center/;
const PANES = /^(split-group-child|workspace-pane|workspace-deck-entry)/;
const SCREEN_ENTER_MS = 420;

export function findPanes(): Panes | null {
  const doc = docRef();
  if (!doc) return null;
  const nav = doc.querySelector('[data-testid="sidebar-nav-scroll"]');
  let side: FaroElement | null = null;
  let main: FaroElement | null = null;
  let row: FaroElement | null = null;
  if (nav) {
    const navRight = nav.getBoundingClientRect().right;
    let node: FaroElement | null = nav;
    for (let i = 0; node && node !== doc.body && i < 30; i++) {
      if (!side && (node.getAttribute(GLASS) === "side" || node.getAttribute(PANE) === "side" || computedStyleOf(node).backgroundColor !== TRANSPARENT)) side = node;
      const parent: FaroElement | null = node.parentElement;
      if (parent) {
        const current: FaroElement = node;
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
  if (!main) main = doc.querySelector('[data-testid="wide-shell"]');
  return main ? { side, main, row } : null;
}

export function framePanes(state: WebState, panes: Panes | null): void {
  const doc = docRef();
  if (!state.chromeState || !doc) return;
  const want = new Map<FaroElement, string>();
  if (panes?.row && panes.side) {
    want.set(panes.row, "row");
    want.set(panes.side, "side");
    want.set(panes.main, "main");
  }
  for (const el of Array.from(doc.querySelectorAll(`[${PANE}]`))) if (!want.has(el)) el.removeAttribute(PANE);
  for (const [el, role] of want) if (el.getAttribute(PANE) !== role) el.setAttribute(PANE, role);
}

export function markBubbles(state: WebState, root: { getPropertyValue(name: string): string }): void {
  const doc = docRef();
  if (!doc) return;
  const chat = doc.querySelector('[data-testid="agent-chat-scroll"]');
  if (!chat) return;
  const fills = new Set(["--colors-surface2", "--colors-surface3"].map((v) => rgbOf(root.getPropertyValue(v))).filter((v): v is string => !!v));
  if (state.chromeBubble) fills.add(state.chromeBubble);
  if (!fills.size) return;
  state.bubbleDirty = false;
  const key = [...fills].join("|");
  if (key !== state.bubblesKey) {
    state.bubblesKey = key;
    state.bubblesSeen = new WeakSet();
  }
  const col = chat.getBoundingClientRect();
  const messages = Array.from(chat.querySelectorAll('[data-testid="user-message"]'));
  const boxes = messages.length ? messages.flatMap((m) => Array.from(m.querySelectorAll("div"))) : Array.from(chat.querySelectorAll("div"));
  // Read every box first, then write: a setAttribute between two layout reads forces a reflow each time.
  const bubbles: FaroElement[] = [];
  for (const el of boxes) {
    if (state.bubblesSeen.has(el) || el.getAttribute(GLASS) === "bubble") continue;
    const w = el.offsetWidth;
    if (w === 0) continue;
    if (w < 40 || w > col.width * 0.86) continue;
    state.bubblesSeen.add(el);
    if (!fills.has(computedStyleOf(el).backgroundColor)) continue;
    const box = el.getBoundingClientRect();
    if (box.left < col.left + col.width * 0.12) continue;
    if (el.closest('[data-testid="assistant-message"], [data-testid="turn-changes-card"], pre')) continue;
    bubbles.push(el);
  }
  for (const el of bubbles) el.setAttribute(GLASS, "bubble");
}

export function glassify(state: WebState, panes: Panes | null): void {
  const doc = docRef();
  if (!state.sceneryState || !panes || !doc) return;
  const root = computedStyleOf(doc.documentElement);
  const base = new Set(["--colors-surface0", "--colors-surface-workspace", "--colors-background"].map((v) => rgbOf(root.getPropertyValue(v))).filter((v): v is string => !!v));
  for (const navCard of ["rgb(242, 242, 242)", "rgb(18, 18, 18)", "rgb(1, 1, 1)"]) base.add(navCard);
  const key = [...base].join("|");
  if (key !== state.layersKey) {
    state.layersKey = key;
    state.layersSeen = new WeakSet();
  }
  const bg = (el: FaroElement) => computedStyleOf(el).backgroundColor;
  // Read phase: collect what to mark, then write it all at once (no style read after a write).
  const writes = new Map<FaroElement, string>();
  const mark = (el: FaroElement, role: string) => {
    if (el.getAttribute(GLASS) !== role) writes.set(el, role);
  };
  const flush = () => {
    for (const [el, role] of writes) el.setAttribute(GLASS, role);
    writes.clear();
    // Bubbles only when a user message changed (or the look or the size did), not on every sync.
    if (state.bubbleDirty) markBubbles(state, root);
  };
  const { side, main, row } = panes;
  if (side) mark(side, "side");
  mark(main, "main");
  for (let node = row ?? main.parentElement; node && node !== doc.body; node = node.parentElement) {
    if (node.getAttribute(GLASS) !== "clear" && base.has(bg(node))) mark(node, "clear");
  }
  const width = main.offsetWidth;
  if (!width) {
    flush();
    return;
  }
  const queue: Array<{ el: FaroElement; depth: number }> = Array.from(main.children).map((el) => ({ el, depth: 0 }));
  let visited = 0;
  while (queue.length && visited < 900) {
    const { el, depth } = queue.shift()!;
    visited++;
    const tid = el.getAttribute("data-testid") ?? "";
    if ((KEEP.test(tid) && !tid.includes("dock")) || el.tagName === "INPUT" || el.tagName === "TEXTAREA") continue;
    const wrapper = el.offsetWidth === 0;
    if (!wrapper && el.offsetWidth < width * 0.85 && !PANES.test(tid)) continue;
    if (!wrapper && el.getAttribute(GLASS) !== "clear" && !state.layersSeen.has(el)) {
      if (base.has(bg(el))) mark(el, "clear");
      else state.layersSeen.add(el);
    }
    if (depth < 40) for (const child of Array.from(el.children)) queue.push({ el: child, depth: depth + 1 });
  }
  flush();
}

export function markScreen(state: WebState, main: FaroElement): void {
  const screen = onScreen(main, '[data-testid="faro-home"]')
    ? "home"
    : onScreen(main, '[data-testid="faro-mission"]')
      ? "mission"
      : onScreen(main, '[data-testid="faro-inbox"]')
        ? "inbox"
        : "chat";
  if (main.getAttribute(SCREEN) !== screen) main.setAttribute(SCREEN, screen);
  if (screen !== state.backdropScreen) {
    state.backdropScreen = screen;
    state.holdBackdrop();
  }
}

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
    const shown = kids.filter((k) => k.offsetWidth > 0 && computedStyleOf(k).visibility !== "hidden");
    if (shown.length !== 1) break;
    levels.push({ box: node, shown: shown[0]! });
    node = shown[0];
  }
  return { pane: main, levels, nodes };
}

function enteredScreen(before: ScreenPath, now: ScreenPath): FaroElement | null {
  const doc = docRef();
  if (!doc) return null;
  for (const level of before.levels) {
    if (!doc.body.contains(level.box)) return null;
    const shown = shownIn(level.box);
    if (shown !== level.shown) return shown && !before.nodes.has(shown) ? shown : null;
  }
  const added = now.levels[before.levels.length];
  return added && !before.nodes.has(added.shown) ? added.shown : null;
}

export function enterScreen(state: WebState, main: FaroElement): void {
  const now = screenPath(main);
  const before = state.screenSeen?.pane === main ? state.screenSeen : null;
  state.screenSeen = now;
  const entered = before ? enteredScreen(before, now) : null;
  if (!entered?.animate) return;
  try {
    const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
    if (typeof mm === "function" && mm("(prefers-reduced-motion: reduce)").matches) return;
  } catch {
    return;
  }
  state.screenEnter?.cancel();
  const lite = state.chromeState?.lite ?? false;
  state.screenEnter = entered.animate(lite ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, filter: "blur(5px)" }, { opacity: 1, filter: "blur(0px)" }], {
    duration: SCREEN_ENTER_MS,
    easing: EASE_FLUID,
  });
}

export function tidyComposer(state: WebState): void {
  const doc = docRef();
  if (!state.chromeState || !doc) return;
  // Read every composer first, then write: hiding the hint between width reads forced a reflow.
  const hide: FaroElement[] = [];
  const clear: FaroElement[] = [];
  for (const root of Array.from(doc.querySelectorAll('[data-testid="message-input-root"]'))) {
    for (const el of Array.from(root.querySelectorAll('div[dir="auto"]'))) {
      if (el.children.length === 0 && el.getAttribute("data-faro-hide") === null && / to focus$/i.test(el.textContent ?? "")) hide.push(el);
    }
    const w = root.offsetWidth;
    for (const el of Array.from(root.querySelectorAll("div"))) {
      if (el.offsetWidth < w * 0.95 || el.getAttribute(GLASS) === "clear") continue;
      if (computedStyleOf(el).backgroundColor !== TRANSPARENT) clear.push(el);
    }
  }
  for (const el of hide) el.setAttribute("data-faro-hide", "");
  for (const el of clear) el.setAttribute(GLASS, "clear");
}

function walkRules(list: ArrayLike<FaroRule>, visit: (rule: FaroRule) => void): void {
  for (const rule of Array.from(list)) {
    visit(rule);
    if (rule.cssRules) walkRules(rule.cssRules, visit);
  }
}

export function refreshBubble(state: WebState): void {
  const doc = docRef();
  if (!state.chromeState || !doc) return;
  const lists: Array<ArrayLike<FaroRule>> = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      lists.push(sheet.cssRules);
    } catch {
      continue;
    }
  }
  // Count first: serialising every rule's cssText is the expensive part, and an unchanged count
  // means nothing new to find.
  let count = 0;
  for (const rules of lists) walkRules(rules, () => count++);
  if (count === state.lastRuleCount) return;
  state.lastRuleCount = count;
  const selectors: string[] = [];
  for (const rules of lists)
    walkRules(rules, (rule) => {
      const sel = rule.selectorText ?? "";
      if (!sel.startsWith(".unistyles_")) return;
      const t = rule.cssText;
      if (t.includes("var(--colors-surface3)") && t.includes("border-top-right-radius")) selectors.push(sel);
    });
  const key = selectors.join(",");
  if (!key || key === state.lastBubble) return;
  state.lastBubble = key;
  const scoped = selectors.map((sel) => `[data-testid="user-message"] ${sel}`).join(", ");
  let el = doc.getElementById(DYN_ID);
  if (!el) {
    el = doc.createElement("style");
    el.id = DYN_ID;
    doc.head.appendChild(el);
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

export function setCrumbTitles(state: WebState, next: Map<string, string>): void {
  state.crumbTitles = next;
  if (isWeb()) safely(() => markCrumb(state));
}

type CrumbEl = FaroElement & { style: { setProperty(k: string, v: string): void } };

export function markCrumb(state: WebState): void {
  const doc = docRef();
  if (!doc) return;
  const titles = doc.querySelectorAll('[data-testid="workspace-header-title"]') as unknown as ArrayLike<CrumbEl>;
  for (let i = 0; i < titles.length; i++) {
    const el = titles[i]!;
    const deck = el.closest('[data-testid^="workspace-deck-entry-"]');
    const key = deck?.getAttribute("data-testid") ?? "";
    const rest = key.replace(/^workspace-deck-entry-/, "");
    const wsId = rest.includes(":") ? rest.slice(rest.lastIndexOf(":") + 1) : rest;
    if (!wsId || !state.crumbTitles.has(wsId)) continue;
    const want = state.crumbTitles.get(wsId) ?? null;
    const shown = el.getAttribute("data-faro-title");
    if (want && want !== (el.textContent ?? "").trim()) {
      if (shown === want) continue;
      if (!shown) {
        const size = computedStyleOf(el).fontSize;
        if (size && size !== "0px") el.style.setProperty("--faro-crumb-size", size);
      }
      el.setAttribute("data-faro-title", want);
    } else if (shown) el.removeAttribute("data-faro-title");
  }
  const els = doc.querySelectorAll('[data-testid="workspace-header-subtitle"]') as unknown as ArrayLike<CrumbEl>;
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

export function markTabs(): void {
  const doc = docRef();
  if (!doc) return;
  for (const row of Array.from(doc.querySelectorAll('[data-testid="workspace-tabs-row"]'))) {
    const solo = row.querySelectorAll('[data-testid^="workspace-tab-"]').length <= 1;
    if (solo && row.getAttribute(SOLO) !== "1") row.setAttribute(SOLO, "1");
    else if (!solo && row.getAttribute(SOLO)) row.removeAttribute(SOLO);
  }
}

export function hasUserBubble(node: FaroElement): boolean {
  if (node.closest?.('[data-testid="user-message"]')) return true;
  if (node.getAttribute?.("data-testid") === "user-message") return true;
  return (node.querySelectorAll?.('[data-testid="user-message"]').length ?? 0) > 0;
}
