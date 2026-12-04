import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, LayoutAnimation, Pressable, Text, View } from "react-native";
import { R, SANS, alpha, isStepped, markFor, type Colors, type Hover } from "../tokens";
import { PixelLoader, edge, useEase, useReducedMotion } from "../ui";
import { monogram } from "../logic";
import { useTooltip } from "../motion";
import { BOOT_IN_MS, ensureMotionCss } from "../web";
import { WEB, inner } from "./roster";

/** A small icon button for a row or a header, with a tooltip. */
export function RowButton({
  c,
  icon,
  label,
  onPress,
  tone,
  ink,
  shortcut,
  size = 22,
  busy = false,
  dim = false,
  disabled = false,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  /** A colour for the icon and a soft fill of it behind: armed, or on. */
  tone?: string;
  /** The icon's colour when there is no tone. */
  ink?: string;
  shortcut?: string;
  size?: number;
  busy?: boolean;
  dim?: boolean;
  disabled?: boolean;
}) {
  const tip = useTooltip(c, label, shortcut);
  const ease = useEase("background-color, opacity", 120);
  const slop = size < 28 ? Math.max(4, Math.ceil((40 - size) / 2)) : 4;
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }} aria-disabled={disabled}
      hitSlop={slop}
      disabled={busy || disabled}
      onPress={inner(onPress)}
      style={(s) => [
        {
          width: size,
          height: size,
          borderRadius: R.badge,
          alignItems: "center" as const,
          justifyContent: "center" as const,
          opacity: disabled ? 0.35 : dim && !(s as Hover).hovered ? 0.45 : 1,
          backgroundColor: tone ? alpha(tone, 0.14) : (s as Hover).hovered && !disabled ? alpha(c.foreground, 0.1) : "transparent",
        },
        ease,
      ]}
    >
      {busy ? <PixelLoader color={c.foregroundMuted} size={1.5} /> : <Icon name={icon} size={size >= 24 ? 14 : 13} color={tone ?? ink ?? c.foreground} />}
    </Pressable>
  );
}

/**
 * A project's mark: its initial on the project's own colour, a small flat squircle like an app's
 * icon in a Finder sidebar. The same colour on every device.
 */
export function Monogram({ name, size = 16 }: { name: string; size?: number }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size <= 16 ? R.mark : isStepped() ? R.badge : Math.round(size * 0.28),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        ...(m.ring ? edge(`inset 0 0 0 0.5px ${m.ring}`) : null),
      }}
    >
      <Text style={{ color: m.fg, fontSize: Math.round(size * 0.6 * 2) / 2, lineHeight: size, fontWeight: "700", fontFamily: SANS }}>{monogram(name).charAt(0)}</Text>
    </View>
  );
}

// ── Boot: the list slides in once ─────────────────────────────────────────────────────────────

/** How long a row takes to slide in, and how long after the list first fills rows still do. */
const BOOT_MS = BOOT_IN_MS;
const BOOT_WINDOW_MS = 900;
/** The list slid in once this session; switching views and back doesn't replay it. */
let booted = false;

/**
 * True from the first render that has rows until the boot window closes, once per session. Rows
 * that mount inside the window slide in; any later row (a new thread) appears as usual.
 */
export function useBoot(ready: boolean): boolean {
  const [on, setOn] = useState(() => !booted);
  useEffect(() => {
    if (!on || !ready) return;
    booted = true;
    const id = setTimeout(() => setOn(false), BOOT_WINDOW_MS);
    return () => clearTimeout(id);
  }, [on, ready]);
  return on && ready;
}

/** Each header's and row's place in the list while it boots (null after): the stagger's order. */
export const BootContext = createContext<ReadonlyMap<string, number> | null>(null);

type BootNode = {
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  addEventListener?: (type: "animationend", fn: (e: { target: unknown }) => void) => void;
  removeEventListener?: (type: "animationend", fn: (e: { target: unknown }) => void) => void;
  style?: { setProperty?: (k: string, v: string) => void };
};

/**
 * Web: a ref that slides a row in with a CSS animation (web.ts, `faro-boot`) after `delay`: no
 * React state, no frame callbacks, nothing per row once it is in. The mark comes off when it ends.
 */
function bootRef(delay: number): (node: unknown) => void {
  let done = false;
  let current: BootNode | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onEnd = (e: { target: unknown }) => {
    if (e.target === current) off();
  };
  const off = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!current) return;
    current.removeAttribute("data-faro-boot");
    current.removeEventListener?.("animationend", onEnd);
  };
  return (node) => {
    const el = node as BootNode | null;
    // React calls the ref with null on unmount: drop the fallback timer and the listener with it.
    if (!el) {
      off();
      current = null;
      return;
    }
    if (!el.setAttribute || done) return;
    done = true;
    current = el;
    ensureMotionCss();
    el.style?.setProperty?.("--faro-delay", `${delay}ms`);
    el.setAttribute("data-faro-boot", "");
    el.addEventListener?.("animationend", onEnd);
    // A row that never painted (scrolled away, hidden) loses the mark too.
    timer = setTimeout(off, delay + BOOT_MS + 400);
  };
}

/**
 * Slides its child in from 10px left, 26ms after the one above it, the first time the list shows.
 * Decided once when it mounts, so a row never replays it. Web runs it as a CSS animation (the
 * compositor's work); phones on the native driver. Still with reduced motion.
 */
export function BootIn({ id, children }: { id: string | null; children: ReactNode }) {
  const order = useContext(BootContext);
  const reduce = useReducedMotion();
  const [delay] = useState(() => (reduce || !order || id === null ? null : bootDelayMs(order.get(id) ?? -1)));
  const v = useRef(new Animated.Value(delay === null ? 1 : 0)).current;
  const webRef = useMemo(() => (WEB && delay !== null ? bootRef(delay) : undefined), [delay]);
  useEffect(() => {
    if (delay === null || WEB) return;
    const anim = Animated.timing(v, { toValue: 1, duration: BOOT_MS, delay, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [delay, v]);
  if (id === null) return <>{children}</>;
  if (!WEB) {
    return (
      <Animated.View style={delay === null ? undefined : { opacity: v, transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }] }}>{children}</Animated.View>
    );
  }
  return <View ref={webRef as never}>{children}</View>;
}

const BOOT_ROWS = 16;
function bootDelayMs(index: number): number | null {
  return index >= 0 && index < BOOT_ROWS ? index * 26 : null;
}

/** Rows that change places glide there on phones (web has no layout animation without measuring). */
export const REORDER = LayoutAnimation.create(320, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);
