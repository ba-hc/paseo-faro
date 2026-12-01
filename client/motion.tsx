/**
 * Motion and hover primitives shared by every surface: a panel that folds both ways, a chevron
 * that turns instead of swapping icons, a tooltip for icon-only buttons, and a copy button that
 * answers in place. Web gets CSS transitions (the compositor runs them); native keeps it simple.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View, type ViewStyle } from "react-native";
import { EASE, EASE_FLUID, EASE_OUT, MONO, POP_SHADOW_DARK, POP_SHADOW_LIGHT, SANS, alpha, isLight, type Colors } from "./tokens";
import { useReducedMotion } from "./ui";

const WEB = Platform.OS === "web";
export { EASE, EASE_FLUID, EASE_OUT, POP_SHADOW_DARK, POP_SHADOW_LIGHT };
/** Spring presets for Animated.spring: the default, popovers, and pill thumbs. */
export const SPRING = {
  base: { stiffness: 480, damping: 36, mass: 1 },
  popover: { stiffness: 620, damping: 40, mass: 1 },
  pill: { stiffness: 520, damping: 40, mass: 1 },
} as const;

// ── Collapse ──────────────────────────────────────────────────────────────────────────────────

/**
 * Opens and closes its children with the same glide. On web the row grows from 0fr to 1fr (no
 * measuring), the content fades, and closing keeps the children mounted until the fold is done.
 * Reduced motion, and native, show and hide at once.
 */
export function Collapse({ open, children, duration = 180, style }: { open: boolean; children: ReactNode; duration?: number; style?: ViewStyle }) {
  const reduce = useReducedMotion();
  const animate = WEB && !reduce;
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  const [settled, setSettled] = useState(open);
  useEffect(() => {
    if (!animate) {
      setMounted(open);
      setExpanded(open);
      setSettled(open);
      return;
    }
    setSettled(false);
    if (open) {
      setMounted(true);
      // One frame closed first, so the browser has a start value to transition from.
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setExpanded(true));
      });
      const done = setTimeout(() => setSettled(true), duration + 40);
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
        clearTimeout(done);
      };
    }
    setExpanded(false);
    const t = setTimeout(() => setMounted(false), duration + 20);
    return () => clearTimeout(t);
  }, [open, animate, duration]);
  if (!mounted && !open) return null;
  if (!animate) return open ? <View style={style}>{children}</View> : null;
  const outer = {
    display: "grid",
    gridTemplateRows: expanded ? "1fr" : "0fr",
    opacity: expanded ? 1 : 0,
    transitionProperty: "grid-template-rows, opacity",
    transitionDuration: `${duration}ms`,
    transitionTimingFunction: EASE,
  } as unknown as ViewStyle;
  // Overflow is clipped only while folding, so open content keeps its shadows and popovers.
  return (
    <View style={[outer, style]}>
      <View style={{ minHeight: 0, overflow: settled && expanded ? "visible" : "hidden" }}>{children}</View>
    </View>
  );
}

// ── Chevron ───────────────────────────────────────────────────────────────────────────────────

/**
 * A Collapse inside a column that spaces its children with `gap`: it brings that gap in with it
 * (and spaces its own children by it), so opening and closing glide from the sibling above
 * instead of jumping by the gap first.
 */
export function Fold({ open, gap, children }: { open: boolean; gap: number; children: ReactNode }) {
  return (
    <Collapse open={open} style={{ marginTop: -gap }}>
      <View style={{ paddingTop: gap, gap }}>{children}</View>
    </Collapse>
  );
}

/** One chevron that turns to show open or closed. `from` and `to` are degrees from ChevronDown. */
export function Chevron({ open, color, size = 14, from = 0, to = 180 }: { open: boolean; color: string; size?: number; from?: number; to?: number }) {
  const reduce = useReducedMotion();
  const turn = WEB && !reduce ? ({ transitionProperty: "transform", transitionDuration: "200ms", transitionTimingFunction: EASE } as unknown as ViewStyle) : null;
  return (
    <View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center", transform: [{ rotate: `${open ? to : from}deg` }] }, turn]}>
      <Icon name="ChevronDown" size={size} color={color} />
    </View>
  );
}

// ── Tooltip ───────────────────────────────────────────────────────────────────────────────────

// This plugin typechecks without the DOM library; declare only what the tooltip layer uses.
interface TipElement {
  id: string;
  style: Record<string, unknown>;
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  appendChild(node: TipElement): void;
  replaceChildren?(...nodes: TipElement[]): void;
  remove(): void;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
  offsetWidth: number;
  offsetHeight: number;
}
declare const document: {
  getElementById(id: string): TipElement | null;
  createElement(tag: string): TipElement;
  body: TipElement;
};
declare const window: { innerWidth: number; innerHeight: number };

const TIP_ID = "faro-tip";
const TIP_DELAY_MS = 480;
/** Moving from one button to the next within this shows the next tip almost at once, like macOS. */
const TIP_WARM_MS = 600;
const TIP_WARM_DELAY_MS = 40;

type TipState = { timer: ReturnType<typeof setTimeout> | null; owner: object | null; hiddenAt: number };
const tipState = (): TipState => {
  const g = globalThis as unknown as { __faroTip?: TipState };
  return (g.__faroTip ??= { timer: null, owner: null, hiddenAt: 0 });
};

function tipLayer(): TipElement {
  let el = document.getElementById(TIP_ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = TIP_ID;
  el.setAttribute("role", "tooltip");
  Object.assign(el.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    zIndex: "2147483600",
    pointerEvents: "none",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    maxWidth: "280px",
    padding: "6px 9px",
    borderRadius: "10px",
    fontFamily: SANS,
    fontSize: "12px",
    fontWeight: "500",
    lineHeight: "16px",
    letterSpacing: "-0.07px",
    opacity: "0",
    transform: "translateY(2px) scale(0.98)",
    transition: `opacity 150ms ${EASE_OUT}, transform 150ms ${EASE_FLUID}`,
    whiteSpace: "normal",
    WebkitBackdropFilter: "blur(30px) saturate(1.8)",
    backdropFilter: "blur(30px) saturate(1.8)",
  });
  document.body.appendChild(el);
  return el;
}

function paintTip(c: Colors, text: string, shortcut: string | undefined, target: TipElement): void {
  const el = tipLayer();
  const light = isLight(c.surface0);
  Object.assign(el.style, {
    color: light ? "#1B1B1D" : "#F4F4F6",
    backgroundColor: light ? "rgba(252, 252, 252, 0.86)" : "rgba(34, 34, 39, 0.88)",
    boxShadow: light ? POP_SHADOW_LIGHT : POP_SHADOW_DARK,
  });
  const label = document.createElement("span");
  label.textContent = text;
  const nodes = [label];
  if (shortcut) {
    const kbd = document.createElement("span");
    kbd.textContent = shortcut;
    Object.assign(kbd.style, {
      fontFamily: MONO,
      fontSize: "10.5px",
      padding: "0 5px",
      borderRadius: "5px",
      // The shortcut part reads quieter than the label, like the prototype's ink3.
      color: light ? "#7C7C83" : "#787881",
      boxShadow: `0 0 0 1px ${alpha(light ? "#1B1B1D" : "#F4F4F6", 0.14)}`,
    });
    nodes.push(kbd);
  }
  if (el.replaceChildren) el.replaceChildren(...nodes);
  else {
    el.textContent = "";
    for (const n of nodes) el.appendChild(n);
  }
  const r = target.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const vw = window.innerWidth;
  const left = Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2));
  // Above the button; below it when there is no room at the top of the window.
  const above = r.top - h - 8;
  const top = above >= 6 ? above : Math.min(window.innerHeight - h - 6, r.bottom + 8);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.opacity = "1";
  el.style.transform = "translateY(0) scale(1)";
}

function hideTip(owner?: object): void {
  const s = tipState();
  if (owner && s.owner !== owner) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
  if (s.owner) s.hiddenAt = Date.now();
  s.owner = null;
  const el = document.getElementById(TIP_ID);
  if (el) {
    el.style.opacity = "0";
    el.style.transform = "translateY(2px) scale(0.98)";
  }
}

export type TipProps = {
  ref: (node: unknown) => void;
  onHoverIn: () => void;
  onHoverOut: () => void;
  onPressIn: () => void;
};

/**
 * A tooltip for the element these props are spread on (a Pressable): its text and an optional
 * shortcut in a small glass capsule after a short hover. One layer for the whole window, outside
 * every card, so nothing clips it. Native has no hover: the props do nothing there.
 */
export function useTooltip(c: Colors, text: string | null | undefined, shortcut?: string): TipProps | Record<string, never> {
  const node = useRef<TipElement | null>(null);
  const owner = useRef({}).current;
  const live = useRef({ c, text, shortcut });
  live.current = { c, text, shortcut };
  useEffect(() => () => hideTip(owner), [owner]);
  const ref = useCallback((n: unknown) => {
    node.current = (n as TipElement | null) ?? null;
  }, []);
  const onHoverIn = useCallback(() => {
    const s = tipState();
    if (s.timer) clearTimeout(s.timer);
    const show = () => {
      s.timer = null;
      const { c: colors, text: label, shortcut: keys } = live.current;
      if (!label || !node.current?.getBoundingClientRect) return;
      s.owner = owner;
      paintTip(colors, label, keys, node.current);
    };
    const warm = Date.now() - s.hiddenAt < TIP_WARM_MS;
    s.timer = setTimeout(show, warm ? TIP_WARM_DELAY_MS : TIP_DELAY_MS);
  }, [owner]);
  const onHoverOut = useCallback(() => {
    const s = tipState();
    if (s.timer && s.owner !== owner) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    hideTip(owner);
  }, [owner]);
  if (!WEB || typeof document === "undefined" || !text) return {};
  return { ref, onHoverIn, onHoverOut, onPressIn: onHoverOut };
}

// ── Copy → check ──────────────────────────────────────────────────────────────────────────────

/**
 * A flag that turns on for `ms` after `flash()`: an icon that becomes a green check after a copy,
 * instead of a toast for something you can see happened. Restarting it extends the flash.
 */
export function useFlash(ms = 1_300): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const flash = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setOn(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setOn(false);
    }, ms);
  }, [ms]);
  return [on, flash];
}
