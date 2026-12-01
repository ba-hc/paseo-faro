import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, View, useWindowDimensions, type ViewStyle } from "react-native";
import { R, isLight, type Colors } from "./tokens";
import { edge, glass, liquid, useReducedMotion } from "./ui";
import { anchorRect } from "./web";

/**
 * A liquid-glass panel that floats from the control that opened it, like a macOS menu: it grows
 * out of its anchor (below it when there's room, else above), over a dense, blurred sheet of
 * glass, and closes on a click outside or Escape. On a phone it is a sheet from the bottom edge.
 *
 * It renders in a Modal, so no scroller or clipped card can cut it off, and Paseo's own Escape
 * and focus handling carry over: focus moves into it when it opens and back when it closes.
 */

const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;
/** Apple's sheet curve: a quick start that settles without a bounce. */
const SETTLE = Easing.bezier(0.32, 0.72, 0, 1);
/** Space kept between the panel and the window's edges. */
const MARGIN = 12;

type Rect = { x: number; y: number; w: number; h: number };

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
  const [rect, setRect] = useState<Rect | null>(null);
  const v = useRef(new Animated.Value(0)).current;

  // Open: mount, then find the anchor. Close: play the exit, then unmount.
  useEffect(() => {
    let live = true;
    if (open) {
      setMounted(true);
      void measure(anchor.current).then((r) => {
        if (live) setRect(r);
      });
    } else if (mounted) {
      Animated.timing(v, { toValue: 0, duration: reduce ? 0 : 150, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE_DRIVER }).start(({ finished }) => {
        if (finished && live) setMounted(false);
      });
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
  }, [win.width, win.height]);

  // The anchor can move while the panel is open (a row folds in above it): keep up with it.
  useEffect(() => {
    if (!open || compact) return;
    const id = setInterval(() => {
      void measure(anchor.current).then((r) => {
        if (r) setRect((was) => (was && Math.abs(was.x - r.x) < 0.5 && Math.abs(was.y - r.y) < 0.5 && was.w === r.w && was.h === r.h ? was : r));
      });
    }, 200);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, compact]);

  const placed = compact || !!rect;
  useEffect(() => {
    if (!open || !placed) return;
    Animated.timing(v, { toValue: 1, duration: reduce ? 0 : 280, easing: SETTLE, useNativeDriver: NATIVE_DRIVER }).start();
  }, [open, placed, reduce, v]);

  if (!mounted) return null;

  const light = isLight(c.surface0);
  const g = glass(c);
  // A popover floats higher than a card: a longer, softer drop under the same lit edge.
  const lift = light
    ? `${g.edge}, 0 28px 70px -20px rgba(20, 24, 36, 0.32)`
    : `${g.edge}, 0 32px 80px -24px rgba(0, 0, 0, 0.85)`;

  let frame: ViewStyle;
  let from: "top" | "bottom" = "top";
  if (compact || !rect) {
    frame = { left: 8, right: 8, bottom: 8, maxHeight: Math.round(win.height * 0.84) };
    from = "bottom";
  } else {
    const w = Math.min(width, win.width - MARGIN * 2);
    const x = Math.max(MARGIN, Math.min(align === "end" ? rect.x + rect.w - w : rect.x, win.width - w - MARGIN));
    const below = win.height - (rect.y + rect.h) - 8 - MARGIN;
    const above = rect.y - 8 - MARGIN;
    const down = below >= Math.min(maxHeight, 420) || below >= above;
    const room = Math.max(160, Math.min(maxHeight, down ? below : above));
    frame = down
      ? { left: x, width: w, top: rect.y + rect.h + 8, maxHeight: room }
      : { left: x, width: w, bottom: win.height - rect.y + 8, maxHeight: room };
    from = down ? "top" : "bottom";
  }
  const sheet = compact || !rect;
  const shift = sheet ? 28 : from === "top" ? -6 : 6;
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
        {sheet ? <Animated.View style={{ flex: 1, backgroundColor: light ? "rgba(20, 24, 36, 0.18)" : "rgba(0, 0, 0, 0.4)", opacity: v }} /> : null}
      </Pressable>
      <Animated.View
        accessibilityViewIsModal
        accessibilityLabel={label}
        style={[
          {
            position: "absolute",
            borderRadius: sheet ? R.float + 4 : R.float - 4,
            overflow: "hidden",
            ...liquid(c, "thick", 40),
            ...edge(lift),
          } as ViewStyle,
          frame,
          origin,
          {
            opacity: v,
            transform: [
              { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [shift, 0] }) },
              { scale: v.interpolate({ inputRange: [0, 1], outputRange: [sheet ? 1 : 0.96, 1] }) },
            ],
          },
        ]}
      >
        {children}
      </Animated.View>
    </Modal>
  );
}
