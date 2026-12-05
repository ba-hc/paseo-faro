import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, Text, View, useWindowDimensions, type ViewStyle } from "react-native";
import { SPRING } from "./motion";
import { placePopover, type Rect } from "./overlays";
import { EASE_OUT, R, SANS, T, alpha, isLight, neutral, springCss, type Colors, type Hover } from "./tokens";
import { edge, useReducedMotion } from "./ui";
import { anchorRect, hostOverlayOpen, watchHostOverlay } from "./web";

/**
 * A frosted panel that floats from the control that opened it, like a macOS menu: it springs out
 * of its anchor (below it when there's room, else above) and closes on a click outside or Escape.
 * On a phone it is a sheet from the bottom edge. It never leaves the window: a long list shrinks
 * and scrolls inside it.
 *
 * It renders in a Modal, so no scroller or clipped card can cut it off, and Paseo's own Escape
 * and focus handling carry over: focus moves into it when it opens and back when it closes.
 *
 * The rows, headings and dividers that go inside (PopRow, PopHeader, PopDivider) share one
 * geometry: 6 of padding around 34px rows rounded 12, so the panel's corner (18) is concentric.
 */

const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;
/** How a popover lets go: a quick fade and shrink that speeds up as it leaves. */
const LET_GO = Easing.bezier(0.4, 0, 1, 1);
const CLOSE_MS = 120;
const SHEET_CLOSE_MS = 200;
/** The open spring and the let-go curve for the browser: on web the panel animates with no JavaScript per frame. */
let popSpring: { ms: number; easing: string } | null = null;
// Built on first open: motion.tsx sits in an import cycle with ui.tsx, so SPRING may not be there at load.
const POP_SPRING = () => (popSpring ??= springCss(SPRING.popover.stiffness, SPRING.popover.damping, SPRING.popover.mass));
const LET_GO_CSS = "cubic-bezier(0.4, 0, 1, 1)";

/** The DOM node a View renders on web, for the Web Animations API. */
type WebAnimation = { cancel(): void; onfinish: (() => void) | null };
type Animatable = { animate?: (frames: Array<Record<string, string>>, opts: { duration: number; easing: string; fill?: string }) => WebAnimation };
/** The panel's padding: rows sit 6 in from its edge. */
export const POP_PAD = 6;

/** Where the anchor is now: its bounding box on web, measureInWindow on native. */
function measure(node: unknown): Promise<Rect | null> {
  const web = anchorRect(node);
  if (web) return Promise.resolve(web);
  const n = node as { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null;
  if (!n?.measureInWindow) return Promise.resolve(null);
  return new Promise((resolve) => n.measureInWindow!((x, y, w, h) => resolve({ x, y, w, h })));
}

/**
 * A field inside a popover that used Escape for itself (clearing a search) calls this, so the same
 * key's release doesn't also close the panel.
 */
let swallowUntil = 0;
export function swallowEscape(): void {
  swallowUntil = Date.now() + 400;
}

/**
 * The popover material: the neutral pop fill, frosted on web (blur 40, saturate 1.8) under the pop
 * shadow (a hairline, a close soft drop and a long one). Native draws no backdrop blur, so the
 * fill there is opaque. Toasts wear it too, with `extra` shadow layers under it.
 */
export function popSurface(c: Colors, extra?: string): ViewStyle {
  const light = isLight(c.surface0);
  const n = neutral(light);
  const shadow = extra ? `${n.shadowPop}, ${extra}` : n.shadowPop;
  if (!WEB) return { backgroundColor: light ? "#FCFCFC" : "#222227", ...edge(shadow) };
  const frost = "blur(40px) saturate(1.8)";
  return { backgroundColor: n.pop, boxShadow: shadow, backdropFilter: frost, WebkitBackdropFilter: frost } as unknown as ViewStyle;
}

export function Popover({
  c,
  open,
  onClose,
  anchor,
  width = 440,
  maxHeight = 560,
  compact = false,
  align = "start",
  label,
  children,
}: {
  c: Colors;
  open: boolean;
  onClose: () => void;
  /** The control it opens from. */
  anchor: { current: unknown };
  width?: number;
  maxHeight?: number;
  /** A phone or a narrow pane: a sheet from the bottom instead of a menu by its anchor. */
  compact?: boolean;
  /** Line up with the anchor's left edge, or its right one. */
  align?: "start" | "end";
  label: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const win = useWindowDimensions();
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const [rect, setRect] = useState<Rect | null>(null);
  // Whether the anchor has been looked for: one that can't be measured opens as a sheet.
  const [measured, setMeasured] = useState(false);
  const v = useRef(new Animated.Value(0)).current;
  const sheet = compact || !rect;
  // Web: the panel and the sheet's dim, and what plays on them now.
  const panelEl = useRef<Animatable | null>(null);
  const dimEl = useRef<Animatable | null>(null);
  const playing = useRef<WebAnimation[]>([]);
  const play = (frames: (el: "panel" | "dim") => Array<Record<string, string>>, opts: { duration: number; easing: string; fill?: string }): WebAnimation | null => {
    for (const a of playing.current) a.cancel();
    playing.current = [];
    let main: WebAnimation | null = null;
    for (const [which, ref] of [["panel", panelEl], ["dim", dimEl]] as const) {
      const a = ref.current?.animate?.(frames(which), opts);
      if (!a) continue;
      playing.current.push(a);
      if (which === "panel") main = a;
    }
    return main;
  };

  // Open: mount, then find the anchor. Close: play the exit, then unmount.
  useEffect(() => {
    let live = true;
    if (open) {
      setClosing(false);
      setMounted(true);
      void measure(anchor.current).then((r) => {
        if (!live) return;
        setRect(r);
        setMeasured(true);
      });
    } else if (mounted) {
      setClosing(true);
      const gone = () => {
        if (!live) return;
        setMounted(false);
        // The next open measures again before it springs, so it never starts from a stale spot.
        setRect(null);
        setMeasured(false);
      };
      if (WEB) {
        // A menu fades and shrinks a little where it is; a sheet sinks 28px.
        const away = sheet ? "translateY(28px)" : "scale(0.97)";
        const a = reduce
          ? null
          : play((el) => (el === "dim" ? [{ opacity: "1" }, { opacity: "0" }] : [{ opacity: "1", transform: "none" }, { opacity: "0", transform: away }]), {
              duration: sheet ? SHEET_CLOSE_MS : CLOSE_MS,
              easing: LET_GO_CSS,
              fill: "forwards",
            });
        if (a) a.onfinish = gone;
        else gone();
      } else {
        Animated.timing(v, { toValue: 0, duration: reduce ? 0 : sheet ? SHEET_CLOSE_MS : CLOSE_MS, easing: LET_GO, useNativeDriver: NATIVE_DRIVER }).start(({ finished }) => {
          if (finished) gone();
        });
      }
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The window moved under it (a resize, a rotation): follow the anchor.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void measure(anchor.current).then((r) => {
      if (live && r) setRect(r);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, win.width, win.height]);

  // The anchor can move while the panel is open (a row folds in above it): keep up with it.
  useEffect(() => {
    if (!open || compact) return;
    let live = true;
    type DocVis = { visibilityState?: string; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void };
    const doc = WEB ? (globalThis as { document?: DocVis }).document : undefined;
    const sample = () => {
      if (!live) return;
      if (doc?.visibilityState === "hidden") return;
      void measure(anchor.current).then((r) => {
        if (live && r) setRect((was) => (was && Math.abs(was.x - r.x) < 0.5 && Math.abs(was.y - r.y) < 0.5 && was.w === r.w && was.h === r.h ? was : r));
      });
    };
    // No 200ms polling: re-measure (once per frame at most) when the anchor or the boxes around it
    // change size, or when anything scrolls or the window resizes.
    type Raf = (fn: () => void) => number;
    const g = globalThis as {
      requestAnimationFrame?: Raf;
      cancelAnimationFrame?: (id: number) => void;
      ResizeObserver?: new (cb: () => void) => { observe(el: unknown): void; disconnect(): void };
      addEventListener?: (t: string, f: () => void, o?: unknown) => void;
      removeEventListener?: (t: string, f: () => void, o?: unknown) => void;
    };
    let frameId: number | null = null;
    const schedule = () => {
      if (!live || frameId !== null) return;
      if (!g.requestAnimationFrame) return sample();
      frameId = g.requestAnimationFrame(() => {
        frameId = null;
        sample();
      });
    };
    let observer: { observe(el: unknown): void; disconnect(): void } | null = null;
    const node = anchor.current as { parentElement?: unknown } | null;
    if (WEB && g.ResizeObserver && node && typeof node === "object" && "parentElement" in node) {
      observer = new g.ResizeObserver(schedule);
      // The anchor and a few boxes above it: a row folding in above moves the anchor by resizing them.
      let el: { parentElement?: unknown } | null = node;
      for (let i = 0; el && i < 6; i++) {
        observer.observe(el);
        el = (el.parentElement as { parentElement?: unknown } | null) ?? null;
      }
    }
    g.addEventListener?.("scroll", schedule, true);
    g.addEventListener?.("resize", schedule);
    doc?.addEventListener?.("visibilitychange", sample);
    return () => {
      live = false;
      if (frameId !== null) g.cancelAnimationFrame?.(frameId);
      observer?.disconnect();
      g.removeEventListener?.("scroll", schedule, true);
      g.removeEventListener?.("resize", schedule);
      doc?.removeEventListener?.("visibilitychange", sample);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, compact]);

  // Once it knows where it goes, it springs open (stiff and well damped: no wobble, just life).
  const placed = compact || measured;
  const frame = !sheet && rect ? placePopover(rect, win, { width, maxHeight, align }) : null;
  const from = frame?.from ?? "bottom";
  // A menu drops 4px into place from its anchor's side; a sheet rises from the bottom edge.
  const shift = sheet ? 28 : from === "top" ? -4 : 4;
  useEffect(() => {
    if (WEB || !open || !placed) return;
    if (reduce) {
      v.setValue(1);
      return;
    }
    const anim = Animated.spring(v, { toValue: 1, ...SPRING.popover, useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [open, placed, reduce, v]);
  // Web: the spring as a CSS linear() curve, started before the first paint so it never flashes.
  useLayoutEffect(() => {
    if (!WEB || !open || !placed || !mounted) return;
    if (reduce) {
      play(() => [], { duration: 0, easing: "linear" });
      return;
    }
    play((el) => (el === "dim" ? [{ opacity: "0" }, { opacity: "1" }] : [{ opacity: "0", transform: `translateY(${shift}px) scale(${sheet ? 1 : 0.96})` }, { opacity: "1", transform: "none" }]), {
      duration: POP_SPRING().ms,
      easing: POP_SPRING().easing,
      fill: "backwards",
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, placed, reduce, mounted]);
  const motion = useMemo(
    () => ({
      opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: "clamp" }),
      translateY: v.interpolate({ inputRange: [0, 1], outputRange: [closing && !sheet ? 0 : shift, 0] }),
      scale: v.interpolate({ inputRange: [0, 1], outputRange: [sheet ? 1 : closing ? 0.97 : 0.96, 1] }),
    }),
    [v, closing, sheet, shift],
  );

  // Paseo 0.19.1's own overlays (#overlay-root) trap focus too: next to this Modal's trap they
  // would bounce focus forever and freeze the window. One opening closes this at once.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useLayoutEffect(() => {
    if (!mounted) return;
    return watchHostOverlay(() => {
      setMounted(false);
      setClosing(false);
      closeRef.current();
    });
  }, [mounted]);

  if (!mounted || hostOverlayOpen()) return null;

  const light = isLight(c.surface0);
  const place: ViewStyle = frame
    ? { left: frame.left, width: frame.width, maxHeight: frame.maxHeight, ...(frame.top !== undefined ? { top: frame.top } : { bottom: frame.bottom }) }
    : { left: 8, right: 8, bottom: 8, maxHeight: Math.round(win.height * 0.84) };
  const origin = WEB ? ({ transformOrigin: sheet ? "50% 100%" : `${align === "end" ? "100%" : "0%"} ${from === "top" ? "0%" : "100%"}` } as unknown as ViewStyle) : null;

  return (
    <Modal transparent visible animationType="none" onRequestClose={() => (Date.now() < swallowUntil ? undefined : onClose())} statusBarTranslucent>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        focusable={false}
        onPress={onClose}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      >
        {sheet ? (
          WEB ? (
            <View ref={dimEl as never} style={{ flex: 1, backgroundColor: light ? "rgba(20, 24, 36, 0.18)" : "rgba(0, 0, 0, 0.4)", opacity: placed ? 1 : 0 }} />
          ) : (
            <Animated.View style={{ flex: 1, backgroundColor: light ? "rgba(20, 24, 36, 0.18)" : "rgba(0, 0, 0, 0.4)", opacity: motion.opacity }} />
          )
        ) : null}
      </Pressable>
      <PopPanel
        web={WEB}
        panelRef={panelEl}
        accessibilityViewIsModal
        accessibilityLabel={label}
        style={[
          { position: "absolute", borderRadius: sheet ? R.float + 4 : R.control + POP_PAD, overflow: "hidden", ...popSurface(c) } as ViewStyle,
          place,
          origin,
          WEB ? { opacity: placed ? 1 : 0 } : { opacity: motion.opacity, transform: [{ translateY: motion.translateY }, { scale: motion.scale }] },
        ]}
      >
        {children}
      </PopPanel>
    </Modal>
  );
}

/** The panel: a plain View on web (the Web Animations API moves it), an Animated one on phones. */
function PopPanel({ web, panelRef, children, ...rest }: { web: boolean; panelRef: { current: Animatable | null }; children: ReactNode } & Record<string, unknown>) {
  if (web) {
    return (
      <View ref={panelRef as never} {...(rest as object)}>
        {children}
      </View>
    );
  }
  return <Animated.View {...(rest as object)}>{children}</Animated.View>;
}

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The fill of a line in a list: a faint wash under the pointer, a firmer one for the keyboard's
 * highlight (what Enter picks), firmer still while pressed. The choice itself is the tick and the
 * bolder name, so a chosen row at rest stays clear.
 */
export function rowFill(c: Colors, st: Hover, highlighted: boolean): string {
  const light = isLight(c.surface0);
  if (st.pressed) return alpha(c.foreground, light ? 0.1 : 0.13);
  if (highlighted) return neutral(light).sel;
  if (st.hovered) return neutral(light).hover;
  return "transparent";
}

/** A crisp 100ms fade between row fills on web; none with reduced motion. */
export function useRowEase(): ViewStyle | null {
  const reduce = useReducedMotion();
  if (!WEB || reduce) return null;
  return { transitionProperty: "background-color", transitionDuration: "100ms", transitionTimingFunction: EASE_OUT } as unknown as ViewStyle;
}

/** Keeps a highlighted line in view while the arrows move through a list that scrolls. */
export function useKeepInView(highlighted: boolean) {
  const ref = useRef<unknown>(null);
  useEffect(() => {
    if (highlighted && WEB) (ref.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [highlighted]);
  return ref;
}

/**
 * One line of a popover's list: 34px, rounded 12, its content 8 in from the row's edge. `selected`
 * draws the accent tick at the end unless `check` is off (rows that act rather than choose).
 */
export function PopRow({
  c,
  label,
  onPress,
  children,
  selected = false,
  highlighted = false,
  dim = false,
  check = true,
  height = 34,
}: {
  c: Colors;
  label: string;
  onPress: () => void;
  children: ReactNode;
  selected?: boolean;
  /** The keyboard highlight: what Enter picks. */
  highlighted?: boolean;
  /** A row that can't be picked now (a full arena). */
  dim?: boolean;
  check?: boolean;
  height?: number;
}) {
  const ease = useRowEase();
  const ref = useKeepInView(highlighted);
  return (
    <Pressable
      ref={ref as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }} aria-selected={selected}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          height,
          paddingHorizontal: 8,
          borderRadius: R.control,
          opacity: dim ? 0.42 : 1,
          backgroundColor: rowFill(c, st as Hover, highlighted),
        } as ViewStyle,
        ease,
      ]}
    >
      {children}
      {check && selected ? <Icon name="Check" size={14} color={c.accent} /> : null}
    </Pressable>
  );
}

/**
 * A group's heading in a popover's list: 28px with its words at the foot, 11.5/500 in grey, an
 * optional mark before them and a note on the right ("62% left", "model and effort").
 */
export function PopHeader({ c, title, mark, right, rightColor, label }: { c: Colors; title: string; mark?: ReactNode; right?: string | null; rightColor?: string; label?: string }) {
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={label ?? (right ? `${title}, ${right}` : title)}
      style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8, height: 28, paddingHorizontal: 8, paddingBottom: 5 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
        {mark ? <View style={{ opacity: 0.9 }}>{mark}</View> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>
          {title}
        </Text>
      </View>
      {right ? (
        <Text numberOfLines={1} style={{ color: rightColor ?? alpha(c.foregroundMuted, 0.8), fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

/** The hairline between a popover's parts, 2 in from the padding. */
export function PopDivider({ c }: { c: Colors }) {
  return <View style={{ height: 1, marginVertical: 4, marginHorizontal: 2, backgroundColor: neutral(isLight(c.surface0)).line2 }} />;
}
