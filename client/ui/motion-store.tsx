import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, View, type ViewStyle } from "react-native";
import { holdsStill } from "../glyph-state";
import { getMotionSetting, subscribeMotionSetting } from "../motion-mode";
import { SPRING_CSS, springCss } from "../tokens";
import { STILL_ATTR } from "./depth";
import { ensureMotionCss, flipList, liteEffects, strainVersion, subscribeStrain, viewMorph, type EffectsSetting } from "../web";

export const NATIVE_DRIVER = Platform.OS !== "web";
export const WEB = Platform.OS === "web";

/** A ref that sets one data attribute on the DOM node a View renders on web (a no-op on native). */
export function dataAttr(name: string, value: string) {
  return (node: unknown) => {
    (node as { setAttribute?: (k: string, v: string) => void } | null)?.setAttribute?.(name, value);
  };
}

/** One of web.ts's CSS animations, on or off, with its custom properties (a delay, a length). */
export function cssMotion(name: string, on: boolean, vars?: Readonly<Record<string, string>>) {
  return (node: unknown) => {
    const el = node as { setAttribute?: (k: string, v: string) => void; removeAttribute?: (k: string) => void; style?: { setProperty?: (k: string, v: string) => void } } | null;
    if (!WEB || !el?.setAttribute) return;
    if (!on) {
      el.removeAttribute?.(name);
      return;
    }
    ensureMotionCss();
    if (vars) for (const [k, v] of Object.entries(vars)) el.style?.setProperty?.(k, v);
    el.setAttribute(name, "");
  };
}

/** A ref for a list whose children glide to their new places when they move (web.ts flipList). */
export function useFlip(on = true): (node: unknown) => void {
  const reduce = useReducedMotion();
  const stop = useRef<(() => void) | null>(null);
  const live = on && WEB && !reduce;
  return useCallback(
    (node: unknown) => {
      stop.current?.();
      stop.current = node && live ? flipList(node) : null;
    },
    [live],
  );
}

/** A data attribute that comes and goes with `on`: a new ref each render. */
export function dataMark(name: string, on: boolean, value = "") {
  return (node: unknown) => {
    const el = node as { setAttribute?: (k: string, v: string) => void; removeAttribute?: (k: string) => void } | null;
    if (!el) return;
    if (on) el.setAttribute?.(name, value);
    else el.removeAttribute?.(name);
  };
}

/** Mirrors "holding still" onto <html> so CSS (the depth tokens' spring) stops with the app. */
function markStill(on: boolean): void {
  if (!WEB) return;
  try {
    const root = (globalThis as { document?: { documentElement?: { setAttribute?(k: string, v: string): void; removeAttribute?(k: string): void } } }).document?.documentElement;
    if (on) root?.setAttribute?.(STILL_ATTR, "");
    else root?.removeAttribute?.(STILL_ATTR);
  } catch {
    // No page to mark.
  }
}

const motion = (() => {
  let system = false;
  let still = false;
  const listeners = new Set<() => void>();
  let sub: { remove(): void } | undefined;
  let setting: (() => void) | undefined;
  const update = () => {
    const next = holdsStill(getMotionSetting(), system);
    if (next === still) return;
    still = next;
    markStill(still);
    for (const l of Array.from(listeners)) l();
  };
  const set = (value: boolean) => {
    system = value;
    update();
  };
  return {
    get: () => still,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        try {
          void AccessibilityInfo.isReduceMotionEnabled()
            .then(set)
            .catch(() => undefined);
        } catch {
          // No store to ask.
        }
        try {
          sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", set);
        } catch {
          sub = undefined;
        }
        setting = subscribeMotionSetting(update);
        update();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          sub?.remove();
          sub = undefined;
          setting?.();
          setting = undefined;
        }
      };
    },
  };
})();

export function useReducedMotion(): boolean {
  return useSyncExternalStore(motion.subscribe, motion.get, motion.get);
}

/** A change to a layout (grouping, a filter, a view) where what stays glides to its new place. */
export function morph(update: () => void): void {
  viewMorph(update, motion.get());
}

/** Marks a View as one thing across a `morph`, by a key unique on the screen. */
export function morphMark(key: string) {
  return dataAttr("data-faro-vt", key);
}

/** Light effects for this setting, following Auto as the machine gets busy or its battery low. */
export function useLiteEffects(setting: EffectsSetting): boolean {
  const strain = useSyncExternalStore(subscribeStrain, strainVersion, strainVersion);
  return useMemo(() => liteEffects(setting), [setting, strain]);
}

/** True when loops (breathing dots, pixel loaders, spinners) hold still. */
export function useStillLoops(): boolean {
  const reduce = useReducedMotion();
  const setting = useSyncExternalStore(subscribeMotionSetting, getMotionSetting, getMotionSetting);
  return reduce || setting !== "full";
}

/** Fades and lifts children in once on mount, on Faro's spring. */
export function Enter({ children, delay = 0, style, flip = false }: { children: ReactNode; delay?: number; style?: ViewStyle; flip?: boolean }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(WEB ? 1 : 0)).current;
  const flipRef = useFlip(flip);
  const webRef = useCallback(
    (node: unknown) => {
      cssMotion("data-faro-enter", !reduce, delay ? { "--faro-delay": `${delay}ms` } : undefined)(node);
      flipRef(node);
    },
    [reduce, delay, flipRef],
  );
  useEffect(() => {
    if (WEB) return;
    if (reduce) {
      v.setValue(1);
      return;
    }
    const anim = Animated.timing(v, { toValue: 1, duration: 220, delay, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [reduce, v, delay]);
  if (WEB) {
    return (
      <View ref={webRef} style={style}>
        {children}
      </View>
    );
  }
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/** CSS transitions for hover and state changes on web. */
export function useEase(props: string, ms = 160): ViewStyle {
  const reduce = useReducedMotion();
  if (Platform.OS !== "web" || reduce) return {};
  return { transitionProperty: props, transitionDuration: `${ms}ms`, transitionTimingFunction: SPRING_CSS.easing } as unknown as ViewStyle;
}

const ICON_MOTION: Readonly<Record<string, ViewStyle["transform"]>> = (() => {
  const out: Record<string, ViewStyle["transform"]> = {};
  const put = (names: string, t: ViewStyle["transform"]) => {
    for (const n of names.split(" ")) out[n] = t;
  };
  put("RefreshCw RefreshCcw RotateCw Repeat Repeat2", [{ rotate: "180deg" }]);
  put("RotateCcw History Undo2 Undo", [{ rotate: "-40deg" }]);
  put("Settings Settings2 Cog Sun", [{ rotate: "60deg" }]);
  put("X Plus CirclePlus", [{ rotate: "90deg" }]);
  put("ArrowRight ChevronRight ChevronsRight MoveRight Forward CornerDownRight LogIn SendHorizontal", [{ translateX: 2 }]);
  put("ArrowLeft ChevronLeft ChevronsLeft Reply", [{ translateX: -2 }]);
  put("ArrowDown ChevronDown Download ArrowDownToLine", [{ translateY: 2 }]);
  put("ArrowUp ChevronUp Upload ArrowUpToLine", [{ translateY: -2 }]);
  put("Send ArrowUpRight ExternalLink SquareArrowOutUpRight Rocket", [{ translateX: 2 }, { translateY: -2 }]);
  put("Sparkles Star Heart Check CircleCheck Pin Zap WandSparkles Wand2 GitPullRequest GitBranch GitMerge CalendarCheck Activity Eye", [{ scale: 1.16 }]);
  put("Search Pencil PenLine SquarePen MessageSquare MessageCircle MessageCircleQuestion Unlock Trash2 Flag", [{ rotate: "-12deg" }]);
  put("Bell BellRing", [{ rotate: "16deg" }]);
  put("Moon", [{ rotate: "-24deg" }]);
  put("Hexagon", [{ rotate: "30deg" }]);
  put("Play", [{ translateX: 1.5 }, { scale: 1.08 }]);
  put("Copy Archive ListFilter Filter", [{ translateY: -1.5 }]);
  return out;
})();

const ICON_SPRING = springCss(420, 27);
const ICON_EASE = WEB ? ({ transitionProperty: "transform", transitionDuration: `${ICON_SPRING.ms}ms`, transitionTimingFunction: ICON_SPRING.easing } as unknown as ViewStyle) : null;

/** A Lucide icon that moves a little while `active` (its control is under the pointer), on the web. */
export function MotionIcon({ name, size, color, active }: { name: string; size: number; color: string; active: boolean }) {
  const reduce = useReducedMotion();
  const move = WEB && !reduce ? ICON_MOTION[name] : undefined;
  if (!move) return <Icon name={name} size={size} color={color} />;
  const origin = name === "Bell" || name === "BellRing" ? ({ transformOrigin: "50% 15%" } as ViewStyle) : null;
  return (
    <View style={[{ transform: active ? move : [] }, origin, ICON_EASE]}>
      <Icon name={name} size={size} color={color} />
    </View>
  );
}

/** A horizontal scroller whose edges fade only where there is more to see (web only). */
export function edgeFade(on = true) {
  return (node: unknown) => {
    const host = node as { getScrollableNode?: () => unknown } | null;
    const el = (host?.getScrollableNode?.() ?? node) as { setAttribute?: (k: string, v: string) => void; removeAttribute?: (k: string) => void } | null;
    if (!WEB || !el?.setAttribute) return;
    if (!on) {
      el.removeAttribute?.("data-faro-edges");
      return;
    }
    ensureMotionCss();
    el.setAttribute("data-faro-edges", "x");
  };
}

export type OnceNode = {
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  addEventListener?: (type: "animationend", fn: (e: { target: unknown }) => void) => void;
  animate?: (frames: Array<Record<string, string | number>>, opts: { duration: number; easing?: string }) => unknown;
};

/** Web: plays one of web.ts's CSS animations once on the node it gets, then removes the mark. */
export function playOnce(name: string, ms: number): (node: unknown) => void {
  let done = false;
  let el: OnceNode | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    el?.removeAttribute(name);
    el = null;
  };
  return (node) => {
    if (!node) {
      off();
      return;
    }
    const next = node as OnceNode;
    if (!next.setAttribute || done) return;
    done = true;
    el = next;
    ensureMotionCss();
    next.setAttribute(name, "");
    next.addEventListener?.("animationend", (e) => {
      if (e.target === next) off();
    });
    timer = setTimeout(off, ms + 400);
  };
}

/** Gives its child a small double hop each time `when` turns true: a glance-able "look at me". */
export function Hop({ when, children }: { when: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  const node = useRef<OnceNode | null>(null);
  const prev = useRef(when);
  useEffect(() => {
    const rose = when && !prev.current;
    prev.current = when;
    if (!rose || reduce) return;
    if (WEB) {
      const anim = node.current?.animate?.(
        [
          { transform: "translateY(0px)", offset: 0, easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)" },
          { transform: "translateY(-3px)", offset: 0.2, easing: "cubic-bezier(0.55, 0.085, 0.68, 0.53)" },
          { transform: "translateY(0px)", offset: 0.457 },
          { transform: "translateY(0px)", offset: 0.543, easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)" },
          { transform: "translateY(-1.5px)", offset: 0.743, easing: "cubic-bezier(0.55, 0.085, 0.68, 0.53)" },
          { transform: "translateY(0px)", offset: 1 },
        ],
        { duration: 700 },
      ) as { cancel?: () => void } | undefined;
      return () => anim?.cancel?.();
    }
    const up = (h: number) =>
      Animated.sequence([
        Animated.timing(v, { toValue: h, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(v, { toValue: 0, duration: 180, easing: Easing.bounce, useNativeDriver: NATIVE_DRIVER }),
      ]);
    const anim = Animated.sequence([up(-3), Animated.delay(60), up(-1.5)]);
    anim.start();
    return () => anim.stop();
  }, [when, reduce, v]);
  if (WEB) return <View ref={node as never}>{children}</View>;
  return <Animated.View style={{ transform: [{ translateY: v }] }}>{children}</Animated.View>;
}
