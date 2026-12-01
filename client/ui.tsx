import { Icon } from "@getpaseo/plugin/client/ui";
import { createElement, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, Text, TextInput, View, type ViewStyle } from "react-native";
import { useT } from "./i18n";
import { nativeShadow } from "./logic";
import { CREW, MONO, R, SANS, T, alpha, channels, isLight, isStepped, markFor, seedHash, type Colors, type Hover } from "./tokens";
import { useTooltip } from "./motion";
import { PIXEL_MS, PIXEL_ORDER, ensureMotionCss } from "./web";

const NATIVE_DRIVER = Platform.OS !== "web";
const WEB = Platform.OS === "web";

/**
 * Loops that run forever (the breathing dot, the pixel loader) are CSS animations on web: the
 * compositor runs them, so forty working agents cost the JS thread nothing. Native keeps Animated
 * on the native driver. The rules live in web.ts (ensureMotionCss); elements opt in with a data attribute.
 */
/** A ref that sets one data attribute on the DOM node a View renders on web (a no-op on native). */
export function dataAttr(name: string, value: string) {
  return (node: unknown) => {
    (node as { setAttribute?: (k: string, v: string) => void } | null)?.setAttribute?.(name, value);
  };
}

/**
 * One subscription to the OS setting for the whole app. Every Dot, Chip and Row reads it; each
 * used to register its own query and listener, a hundred of them on a busy screen.
 */
const motion = (() => {
  let reduce = false;
  const listeners = new Set<() => void>();
  let sub: { remove(): void } | undefined;
  const set = (value: boolean) => {
    if (value === reduce) return;
    reduce = value;
    for (const l of listeners) l();
  };
  return {
    get: () => reduce,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        void AccessibilityInfo.isReduceMotionEnabled()
          .then(set)
          .catch(() => undefined);
        sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", set);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          sub?.remove();
          sub = undefined;
        }
      };
    },
  };
})();

export function useReducedMotion(): boolean {
  return useSyncExternalStore(motion.subscribe, motion.get, motion.get);
}

/** Fades and lifts children in once on mount. */
export function Enter({ children, delay = 0, style }: { children: ReactNode; delay?: number; style?: ViewStyle }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) {
      v.setValue(1);
      return;
    }
    Animated.timing(v, { toValue: 1, duration: 220, delay, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
  }, [reduce, v, delay]);
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/** A status dot. Working agents breathe. */
export function Dot({ color, live = false, size = 7 }: { color: string; live?: boolean; size?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (WEB) {
      if (live) ensureMotionCss();
      return;
    }
    if (!live || reduce) {
      v.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.35, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(v, { toValue: 1, duration: 750, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [live, reduce, v]);
  const halo = { position: "absolute", width: size + 6, height: size + 6, borderRadius: size, backgroundColor: alpha(color, 0.22) } as const;
  return (
    <View style={{ width: size + 6, height: size + 6, alignItems: "center", justifyContent: "center" }}>
      {live ? WEB ? <View ref={reduce ? undefined : dataAttr("data-faro-pulse", "")} style={halo} /> : <Animated.View style={[halo, { opacity: v }]} /> : null}
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}

/** A small rounded-square agent mark: pastel fill with two eyes. */
export function Mark({ seed, size = 22, bg, fg }: { seed: string; size?: number; bg?: string; fg?: string }) {
  const m = markFor(seed);
  const fill = bg ?? m.bg;
  const ink = fg ?? m.fg;
  const ring = bg ? null : m.ring;
  const eyeW = Math.max(2, Math.round(size * 0.11));
  const eyeH = Math.max(3, Math.round(size * 0.24));
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        backgroundColor: fill,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "row",
        gap: Math.round(size * 0.16),
        ...(ring ? edge(`inset 0 0 0 1px ${ring}`) : null),
      }}
    >
      <View style={{ width: eyeW, height: eyeH, borderRadius: eyeW, backgroundColor: ink }} />
      <View style={{ width: eyeW, height: eyeH, borderRadius: eyeW, backgroundColor: ink }} />
    </View>
  );
}

/** Section label in sentence case, plus an optional mark before it, a count and a trailing slot. */
export function Label({ c, children, count, lead, trailing }: { c: Colors; children: string; count?: number; lead?: ReactNode; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24, paddingHorizontal: 2 }}>
      {lead}
      <Text style={{ color: c.foregroundMuted, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>{children}</Text>
      {count !== undefined ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 13, fontVariant: ["tabular-nums"], opacity: 0.6 }}>{count}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

/**
 * A pill chip. `active` tints it with the accent; `onPress` makes it a button. `flat` is for chips
 * that sit on a glass surface already, like the composer: a soft tint instead of more glass.
 */
export function Chip({
  c,
  label,
  icon,
  active,
  onPress,
  dot,
  count,
  mono,
  flat,
  accessibilityLabel,
  busy,
  disabled,
  onLongPress,
}: {
  c: Colors;
  label: string;
  icon?: string;
  active?: boolean;
  onPress?: () => void;
  dot?: string;
  count?: number;
  mono?: boolean;
  flat?: boolean;
  accessibilityLabel?: string;
  /** Shows a loader in place of the icon and ignores presses until it clears. */
  busy?: boolean;
  disabled?: boolean;
  onLongPress?: () => void;
}) {
  const off = !!busy || !!disabled;
  const ease = useEase("background-color, box-shadow, color, transform", 150);
  const light = isLight(c.surface0);
  const ink = active ? c.accent : c.foreground;
  const g = glass(c);
  const body = (hovered: boolean, pressed = false) => (
    <View
      style={[{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        paddingHorizontal: 12,
        borderRadius: R.chip,
        backgroundColor: active
          ? alpha(c.accent, light ? (hovered ? 0.16 : 0.12) : hovered ? 0.28 : 0.22)
          : flat
            ? alpha(c.foreground, hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07)
            : hovered
              ? g.fill
              : g.soft,
        ...edge(active ? `inset 0 0 0 1px ${alpha(c.accent, light ? 0.22 : 0.3)}` : flat ? "none" : g.chip),
        opacity: disabled && !busy ? 0.45 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
      } as ViewStyle, ease]}
    >
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} /> : null}
      {busy ? (
        <PixelLoader color={active ? c.accent : c.foregroundMuted} size={2} />
      ) : icon ? (
        <Icon name={icon} size={13} color={active ? c.accent : c.foregroundMuted} />
      ) : null}
      <Text
        numberOfLines={1}
        style={{
          color: ink,
          fontSize: 13,
          fontWeight: active ? "600" : "500",
          letterSpacing: -0.1,
          fontFamily: mono ? undefined : SANS,
        }}
      >
        {label}
      </Text>
      {count !== undefined ? (
        <Text style={{ color: active ? c.accent : c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{count}</Text>
      ) : null}
    </View>
  );
  if (!onPress) return body(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active, disabled: off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      {(state) => body(!off && !!(state as Hover).hovered, !off && !!(state as Hover).pressed)}
    </Pressable>
  );
}

/** An iOS-style segmented control: the chosen segment rises out of a soft track. */
export function Segmented<K extends string>({
  c,
  options,
  value,
  onChange,
  label,
  stretch = true,
}: {
  c: Colors;
  options: ReadonlyArray<{ key: K; label: string }>;
  value: K | null;
  onChange: (key: K) => void;
  label: string;
  stretch?: boolean;
}) {
  const light = isLight(c.surface0);
  const ease = useEase("background-color, box-shadow", 180);
  const reduce = useReducedMotion();
  // Web: one raised thumb that slides to the chosen segment. It appears once the segments have
  // been measured; until then (and on native) the chosen segment raises itself.
  const [boxes, setBoxes] = useState<Record<string, { x: number; w: number }>>({});
  const box = WEB && value !== null ? boxes[value] : undefined;
  const raised = light ? "rgba(255, 255, 255, 0.96)" : "rgba(255, 255, 255, 0.14)";
  const raisedEdge = light
    ? "inset 0 1px 0 rgba(255, 255, 255, 1), 0 0 0 0.5px rgba(20, 24, 36, 0.08), 0 1px 2px rgba(20, 24, 36, 0.08), 0 3px 8px -2px rgba(20, 24, 36, 0.12)"
    : "inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.4), 0 2px 6px rgba(0, 0, 0, 0.35)";
  const slide = reduce ? null : ({ transitionProperty: "left, width", transitionDuration: "260ms", transitionTimingFunction: "cubic-bezier(0.32, 0.72, 0, 1)" } as unknown as ViewStyle);
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignSelf: stretch ? "stretch" : "flex-start",
        padding: 2,
        gap: 2,
        borderRadius: R.control,
        backgroundColor: alpha(c.foreground, light ? 0.055 : 0.1),
        ...edge(light ? "inset 0 1px 2px rgba(20, 24, 36, 0.06), inset 0 0 0 0.5px rgba(20, 24, 36, 0.05)" : "inset 0 1px 2px rgba(0, 0, 0, 0.3), inset 0 0 0 0.5px rgba(255, 255, 255, 0.05)"),
      }}
    >
      {box ? (
        <View
          pointerEvents="none"
          style={[{ position: "absolute", top: 2, bottom: 2, left: box.x, width: box.w, borderRadius: R.control - 2, backgroundColor: raised, ...edge(raisedEdge) } as ViewStyle, slide]}
        />
      ) : null}
      {options.map((o) => {
        const on = o.key === value;
        const own = on && !box;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.key)}
            onLayout={
              WEB
                ? (e) => {
                    const { x, width } = e.nativeEvent.layout;
                    setBoxes((b) => (b[o.key]?.x === x && b[o.key]?.w === width ? b : { ...b, [o.key]: { x, w: width } }));
                  }
                : undefined
            }
            style={(st) => [{
              flexGrow: stretch ? 1 : 0,
              flexBasis: stretch ? 0 : "auto",
              height: 26,
              paddingHorizontal: stretch ? 4 : 10,
              borderRadius: R.control - 2,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: own ? raised : !on && (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
              ...edge(own ? raisedEdge : "none"),
            } as ViewStyle, ease]}
          >
            <Text numberOfLines={1} style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: on ? "600" : "500", fontFamily: SANS }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A plain accent text button with a chevron, like "See all" on iOS. */
export function LinkButton({ c, label, onPress, accessibilityLabel }: { c: Colors; label: string; onPress: () => void; accessibilityLabel?: string }) {
  const ease = useEase("opacity", 120);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 1, paddingVertical: 4, opacity: (st as Hover).pressed ? 0.45 : (st as Hover).hovered ? 0.7 : 1 } as ViewStyle, ease]}
    >
      <Text style={{ color: c.accent, fontSize: 13, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>{label}</Text>
      <Icon name="ChevronRight" size={14} color={c.accent} />
    </Pressable>
  );
}

/** Icon-only button with a soft hover fill. */
export function IconButton({
  c,
  icon,
  label,
  onPress,
  size = 30,
  tone,
  filled,
  disabled,
  dimmed,
  busy,
  tip,
  shortcut,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  size?: number;
  tone?: string;
  filled?: boolean;
  disabled?: boolean;
  /** Looks unavailable but still takes the press, so it can say why it can't act yet. */
  dimmed?: boolean;
  /** Swaps the icon for a pixel loader while an action runs. */
  busy?: boolean;
  /** The hover tooltip; the label by default, null for none. */
  tip?: string | null;
  /** A keyboard shortcut shown in the tooltip, like "⌘⇧.". */
  shortcut?: string;
}) {
  const ease = useEase("background-color, transform, opacity, box-shadow", 150);
  const off = disabled || dimmed;
  const tipProps = useTooltip(c, tip === undefined ? label : tip, shortcut);
  return (
    <Pressable
      {...tipProps}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [{
        width: size,
        height: size,
        borderRadius: filled ? size / 2 : R.control,
        alignItems: "center",
        justifyContent: "center",
        ...(filled ? accentFill(c, off) : { backgroundColor: (state as Hover).hovered ? alpha(c.foreground, isLight(c.surface0) ? 0.06 : 0.09) : "transparent" }),
        opacity: off && !filled ? 0.4 : 1,
        transform: [{ scale: (state as { pressed?: boolean }).pressed && !disabled ? 0.92 : 1 }],
      }, ease]}
    >
      {busy ? (
        <PixelLoader color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)} size={Math.max(2, Math.round(size / 12))} />
      ) : (
        <Icon name={icon} size={Math.round(size * 0.5)} color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)} />
      )}
    </Pressable>
  );
}

/** `a` mixed into `base` at share `t`, as "r, g, b". */
function mixRgb(a: string, base: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(base) ?? [128, 128, 128];
  return y.map((v, i) => Math.round(v + (x[i]! - v) * t)).join(", ");
}

export type GlassMaterial = {
  /** The panel's body: translucent, a breath of the accent in it. */
  fill: string;
  /** A thinner sheet for controls that sit on glass already. */
  soft: string;
  /** A denser sheet for what floats over everything (a menu, a popover), so its text stays crisp. */
  thick: string;
  /** Rim light, specular top line, bounce light at the foot, hairline and the drop that lifts it. */
  edge: string;
  /** The highlight light paints across the top-left of a curved sheet (web, as a background image). */
  specular: string;
  /** A small control's edge: the same rim and specular line, a lighter drop. */
  chip: string;
};

const glassCache = new Map<string, GlassMaterial>();

/**
 * Liquid glass, after Apple's: a translucent sheet that takes a little of the theme's accent, lit
 * from above. Its edge is three lights (a bright specular line along the top, a faint bounce along
 * the foot, a rim all around) over a hairline and a long soft drop; across the top-left a radial
 * highlight shows where the light hits the curve. The tint keeps every theme's glass its own
 * material (indigo on Aurora, ember on Brasa, green on Pixel) instead of one grey.
 */
export function glass(c: Colors): GlassMaterial {
  const key = `${c.surface0}|${c.accent}`;
  const hit = glassCache.get(key);
  if (hit) return hit;
  const light = isLight(c.surface0);
  const tinted = light ? mixRgb(c.accent, "#FFFFFF", 0.04) : mixRgb(c.accent, "#1C1C22", 0.1);
  const g: GlassMaterial = light
    ? {
        fill: `rgba(${tinted}, 0.64)`,
        soft: `rgba(${tinted}, 0.44)`,
        thick: `rgba(${tinted}, 0.8)`,
        edge: [
          "inset 0 1px 0 0 rgba(255, 255, 255, 0.92)",
          "inset 0 -1px 0 0 rgba(255, 255, 255, 0.3)",
          "inset 0 0 0 1px rgba(255, 255, 255, 0.34)",
          "0 0 0 0.5px rgba(20, 24, 36, 0.1)",
          "0 1px 2px rgba(20, 24, 36, 0.05)",
          "0 16px 40px -16px rgba(20, 24, 36, 0.26)",
        ].join(", "),
        specular:
          "radial-gradient(120% 90% at 0% 0%, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0) 46%), linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0) 30%)",
        chip: [
          "inset 0 1px 0 0 rgba(255, 255, 255, 0.85)",
          "inset 0 0 0 1px rgba(255, 255, 255, 0.3)",
          "0 0 0 0.5px rgba(20, 24, 36, 0.1)",
          "0 1px 3px rgba(20, 24, 36, 0.07)",
        ].join(", "),
      }
    : {
        fill: `rgba(${tinted}, 0.54)`,
        soft: `rgba(${tinted}, 0.36)`,
        thick: `rgba(${tinted}, 0.74)`,
        edge: [
          "inset 0 1px 0 0 rgba(255, 255, 255, 0.13)",
          "inset 0 -1px 0 0 rgba(255, 255, 255, 0.04)",
          "inset 0 0 0 1px rgba(255, 255, 255, 0.07)",
          "0 0 0 0.5px rgba(0, 0, 0, 0.5)",
          "0 20px 48px -20px rgba(0, 0, 0, 0.78)",
        ].join(", "),
        specular:
          "radial-gradient(120% 90% at 0% 0%, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0) 48%), linear-gradient(180deg, rgba(255, 255, 255, 0.045) 0%, rgba(255, 255, 255, 0) 34%)",
        chip: [
          "inset 0 1px 0 0 rgba(255, 255, 255, 0.1)",
          "inset 0 0 0 1px rgba(255, 255, 255, 0.07)",
          "0 0 0 0.5px rgba(0, 0, 0, 0.45)",
          "0 2px 6px rgba(0, 0, 0, 0.25)",
        ].join(", "),
      };
  if (glassCache.size > 32) glassCache.clear();
  glassCache.set(key, g);
  return g;
}

/** The specular highlight as a background image (web only: native draws no gradients). */
export function specular(c: Colors): ViewStyle {
  return WEB ? ({ backgroundImage: glass(c).specular } as unknown as ViewStyle) : {};
}

/** Backdrop blur and vibrancy on web. Light glass saturates more, as Apple's does. */
export function backdrop(c: Colors, blur: number): ViewStyle {
  if (!WEB) return {};
  const f = `blur(${blur}px) ${isLight(c.surface0) ? "saturate(1.9) brightness(1.03)" : "saturate(1.6)"}`;
  return { backdropFilter: f, WebkitBackdropFilter: f } as unknown as ViewStyle;
}

/**
 * Liquid glass for the surfaces that float: the glass fill with its specular highlight, the blur
 * and vibrancy of whatever is behind it on web, and the lit edge. Native gets the fill and edge.
 */
export function liquid(c: Colors, tone: "fill" | "soft" | "thick" = "fill", blur = 22): ViewStyle {
  const g = glass(c);
  return { backgroundColor: g[tone], ...edge(g.edge), ...specular(c), ...backdrop(c, blur) } as ViewStyle;
}

/**
 * Glass for cards inside a scrolling list (chat cards, council rows): the same fill, highlight and
 * edge with no backdrop-filter. A blurred card in a scroller makes the GPU re-sample what is behind
 * it on every scrolled frame; behind the window's own glass, the opaque-enough fill reads the same.
 */
export function listGlass(c: Colors): ViewStyle {
  const g = glass(c);
  return { backgroundColor: g.fill, ...edge(g.edge), ...specular(c) } as ViewStyle;
}

/**
 * The same glass with a halo in `tone`: a thin ring and a soft glow under it, for the few cards
 * that wait on you (a question, a guard, a quota). Quiet enough to sit in the stream, clear
 * enough to find while scrolling. Native keeps the ring and the glow as its border and shadow.
 */
export function haloGlass(c: Colors, tone: string): ViewStyle {
  const g = glass(c);
  const light = isLight(c.surface0);
  const ring = `0 0 0 1px ${alpha(tone, light ? 0.3 : 0.36)}`;
  const glow = `0 12px 34px -14px ${alpha(tone, light ? 0.5 : 0.62)}`;
  return { backgroundColor: g.fill, ...edge(`${g.edge}, ${ring}, ${glow}`), ...specular(c) } as ViewStyle;
}

/**
 * A small glass control resting on glass (a chip, a key, a selected row): the soft fill, a lit
 * rim and a light drop. `raised` lifts it a little more, for the thumb of a segmented control.
 */
export function pill(c: Colors, raised = false): ViewStyle {
  const g = glass(c);
  const light = isLight(c.surface0);
  const fill = raised ? (light ? "rgba(255, 255, 255, 0.86)" : "rgba(255, 255, 255, 0.12)") : g.soft;
  return { backgroundColor: fill, ...edge(g.chip) } as ViewStyle;
}

/**
 * A filled accent control (Send, the primary action): the flat accent with a hairline of light
 * along its top. Off, it is a quiet wash of ink. Native gets the flat accent.
 */
export function accentFill(c: Colors, off = false): ViewStyle {
  if (off) return { backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.08 : 0.12) };
  if (!WEB) return { backgroundColor: c.accent };
  return {
    backgroundColor: c.accent,
    boxShadow: `inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 1px 2px ${alpha(c.accent, 0.24)}`,
  } as unknown as ViewStyle;
}

/**
 * A CSS box-shadow on web; on iOS and Android its nearest native form (a hairline border and one
 * soft shadow), since stacked and inset shadows aren't drawn there on every architecture.
 */
export function edge(css: string | null | undefined): ViewStyle {
  if (Platform.OS === "web") return { boxShadow: css || "none" } as ViewStyle;
  return nativeShadow(css) as ViewStyle;
}

/**
 * The thin light line along the top of a glass surface, for native, where inset shadows aren't
 * drawn: a solid line inset from the rounded corners. On web the glass edge carries it.
 */
export function Sheen({ c, inset = 18 }: { c: Colors; inset?: number }) {
  const light = isLight(c.surface0);
  const tone = light ? "rgba(255, 255, 255, 0.9)" : "rgba(255, 255, 255, 0.16)";
  // On web the glass edge already draws this line, bent around the corners; a second one doubles it.
  if (WEB) return null;
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, left: inset, right: inset, height: 1, backgroundColor: tone }} />;
}

export function Card({ c, children, style, padded = true }: { c: Colors; children: ReactNode; style?: ViewStyle; padded?: boolean }) {
  return (
    <View style={[liquid(c, "fill", 18), { borderRadius: R.card, overflow: "hidden", padding: padded ? 14 : 0 }, style]}>
      <Sheen c={c} />
      {children}
    </View>
  );
}

/** How much of the 24 px bar a change fills: a few lines barely, a few hundred most of it. */
export function diffShare(total: number): number {
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0.12, Math.log10(total + 1) / 3));
}

/**
 * +additions −deletions in mono, with a 24 × 4 bar after them on cards and panels: its length
 * says how big the change is, its green and red how much was added and removed.
 */
export function DiffStat({ c, add, del, size = 12, bar }: { c: Colors; add: number; del: number; size?: number; bar?: boolean }) {
  if (!add && !del) return null;
  const showBar = bar ?? size >= 11.5;
  const filled = Math.round(24 * diffShare(add + del));
  const green = Math.round((filled * add) / (add + del));
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Text style={{ color: c.statusSuccess, fontSize: size, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>+{add}</Text>
      <Text style={{ color: c.statusDanger, fontSize: size, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>−{del}</Text>
      {showBar ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", width: 24, height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.1) }}>
          <View style={{ width: green, backgroundColor: c.statusSuccess }} />
          <View style={{ width: filled - green, backgroundColor: c.statusDanger }} />
        </View>
      ) : null}
    </View>
  );
}

/** A thin progress bar whose fill glides to each new value. */
export function Progress({ c, value, color }: { c: Colors; value: number; color?: string }) {
  const pct = Math.max(0, Math.min(1, value));
  const fill = useGlide(pct);
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: c.surface2, overflow: "hidden" }}>
      <Animated.View style={[glideFill(fill), { height: 4, borderRadius: 2, backgroundColor: color ?? c.accent }]} />
    </View>
  );
}

/**
 * The fill of a bar driven by `useGlide`: full width, scaled from the left edge. A transform moves
 * on the compositor; animating `width` laid the page out again on every frame.
 */
export function glideFill(v: Animated.Value): Animated.WithAnimatedObject<ViewStyle> {
  return { width: "100%", transform: [{ scaleX: v }], transformOrigin: "left" } as Animated.WithAnimatedObject<ViewStyle>;
}

/**
 * An animated value that eases to `target` whenever it changes (instantly with reduced motion).
 * Drive a transform with it (see `glideFill`): it runs on the native driver.
 */
export function useGlide(target: number, duration = 420): Animated.Value {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(target)).current;
  useEffect(() => {
    if (reduce) {
      v.setValue(target);
      return;
    }
    const anim = Animated.timing(v, { toValue: target, duration, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [reduce, v, target, duration]);
  return v;
}

/**
 * CSS transitions for hover and state changes on web, where they cost nothing; native ignores
 * them. Empty with reduced motion.
 */
export function useEase(props: string, ms = 160): ViewStyle {
  const reduce = useReducedMotion();
  if (Platform.OS !== "web" || reduce) return {};
  return { transitionProperty: props, transitionDuration: `${ms}ms`, transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)" } as unknown as ViewStyle;
}

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "2:14" since `since`, ticking every second: proof of life that needs no animation. */
/**
 * One shared clock per period: every component ticking at that period reads the same timer, so a
 * board of forty running agents keeps one interval, not forty.
 */
const clocks = new Map<number, { now: number; subs: Set<(now: number) => void>; id: ReturnType<typeof setInterval> | null }>();

function subscribeClock(period: number, fn: (now: number) => void): () => void {
  let clock = clocks.get(period);
  if (!clock) {
    clock = { now: Date.now(), subs: new Set(), id: null };
    clocks.set(period, clock);
  }
  const entry = clock;
  entry.subs.add(fn);
  if (!entry.id) {
    entry.id = setInterval(() => {
      entry.now = Date.now();
      for (const sub of entry.subs) sub(entry.now);
    }, period);
  }
  return () => {
    entry.subs.delete(fn);
    if (entry.subs.size === 0 && entry.id) {
      clearInterval(entry.id);
      entry.id = null;
      clocks.delete(period);
    }
  };
}

/** The current time, re-rendering every `period` ms from a shared timer. `enabled: false` stops it. */
export function useNow(period = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    return subscribeClock(period, setNow);
  }, [period, enabled]);
  return now;
}

export function Elapsed({ since, style }: { since: string | null | undefined; style?: object }) {
  const start = since ? Date.parse(since) : NaN;
  const now = useNow(1000, Number.isFinite(start));
  if (!Number.isFinite(start)) return null;
  return <Text style={[{ fontVariant: ["tabular-nums"] }, style]}>{clock(now - start)}</Text>;
}

/** A keyboard hint like ⏎ or ⌘K. */
export function Kbd({ c, children }: { c: Colors; children: string }) {
  const light = isLight(c.surface0);
  return (
    <View
      style={{
        paddingHorizontal: 5,
        height: 18,
        minWidth: 18,
        borderRadius: R.badge,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: light ? "rgba(255, 255, 255, 0.7)" : "rgba(255, 255, 255, 0.08)",
        ...edge(light ? "inset 0 -1px 0 rgba(20, 24, 36, 0.08), 0 0 0 0.5px rgba(20, 24, 36, 0.12)" : "inset 0 -1px 0 rgba(0, 0, 0, 0.3), 0 0 0 0.5px rgba(255, 255, 255, 0.1)"),
      }}
    >
      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "500", fontFamily: SANS }}>{children}</Text>
    </View>
  );
}

/** The tone for a share left of a quota: the theme's red under 15%, amber under 35%, else `ok`. */
export function quotaTone(c: Colors, left: number, ok: string): string {
  return left < 0.15 ? c.statusDanger : left < 0.35 ? c.statusWarning : ok;
}

/**
 * A ring gauge, like the battery widget's: `value` (0 to 1) of the ring lit in `color` over a faint
 * track. Web draws it with a conic gradient masked to a ring; native lights it in quarter turns.
 */
export function Ring({ c, value, color, size = 16, stroke = 2.5 }: { c: Colors; value: number; color: string; size?: number; stroke?: number }) {
  const v = Math.max(0, Math.min(1, value));
  const track = alpha(c.foreground, isLight(c.surface0) ? 0.1 : 0.16);
  if (WEB) {
    const deg = Math.round(v * 360);
    const mask = `radial-gradient(farthest-side, transparent calc(100% - ${stroke}px), #000 calc(100% - ${stroke - 0.5}px))`;
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundImage: `conic-gradient(${color} ${deg}deg, ${track} ${deg}deg)`,
          WebkitMaskImage: mask,
          maskImage: mask,
        } as unknown as ViewStyle}
      />
    );
  }
  const q = Math.round(v * 4);
  const side = (i: number) => (i < q ? color : track);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: stroke,
        borderTopColor: side(0),
        borderRightColor: side(1),
        borderBottomColor: side(2),
        borderLeftColor: side(3),
        transform: [{ rotate: "45deg" }],
      }}
    />
  );
}

// ── Pixel glyphs: one small invader per session, like a crew roster ─────────────────────────

/** Clonk-like crew colours, picked from a seed so a session keeps its colour. */

/** 5×4 pixel shapes. "1" is a lit pixel. */
const SHAPES = [
  ["01010", "11111", "10101", "01010"],
  ["10001", "01110", "11011", "10101"],
  ["01110", "10101", "11111", "10101"],
  ["11111", "10101", "11111", "01010"],
  ["00100", "01110", "10101", "11011"],
  ["10101", "11111", "01110", "10001"],
] as const;

const hash = seedHash;

/** A rounded tile in the session's colour holding a dark pixel invader. */
const glyphPaths = new Map<readonly string[], string>();

/** The filled cells of a glyph as one SVG path, built once per shape. */
function glyphPath(shape: readonly string[]): string {
  let d = glyphPaths.get(shape);
  if (d) return d;
  d = shape
    .flatMap((row, r) =>
      row
        .split("")
        .map((bit, c) => (bit === "1" ? `M${c} ${r}h1v1h-1z` : ""))
        .filter(Boolean),
    )
    .join("");
  glyphPaths.set(shape, d);
  return d;
}

export function Glyph({ seed, size = 20, dim = false }: { seed: string; size?: number; dim?: boolean }) {
  const h = hash(seed);
  const color = CREW[h % CREW.length]!;
  const shape = SHAPES[(h >>> 8) % SHAPES.length]!;
  const px = Math.max(1.5, Math.round((size * 0.11) * 2) / 2);
  const box = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.3),
    backgroundColor: color,
    alignItems: "center",
    justifyContent: "center",
    opacity: dim ? 0.55 : 1,
  } as const;
  if (WEB) {
    // One vector element instead of a View per pixel (26 nodes per avatar, ~1,000 on a busy sidebar).
    const cols = shape[0]!.length;
    return (
      <View style={box}>
        {createElement(
          "svg",
          { width: px * cols, height: px * shape.length, viewBox: `0 0 ${cols} ${shape.length}`, shapeRendering: "crispEdges", "aria-hidden": true },
          createElement("path", { d: glyphPath(shape), fill: "rgba(16, 20, 26, 0.82)" }),
        )}
      </View>
    );
  }
  return (
    <View style={box}>
      <View style={{ gap: 0 }}>
        {shape.map((rowBits, r) => (
          <View key={r} style={{ flexDirection: "row" }}>
            {rowBits.split("").map((bit, i) => (
              <View key={i} style={{ width: px, height: px, backgroundColor: bit === "1" ? "rgba(16, 20, 26, 0.82)" : "transparent" }} />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

/** What a thread is for, drawn in its tile instead of eyes. */
const ROLE_ICONS: Readonly<Record<string, string>> = {
  captain: "Compass",
  swarm: "Swords",
  council: "Scale",
  "council-chair": "Scale",
  judge: "Gavel",
  critic: "MessageSquareWarning",
  worktree: "GitBranch",
};

/**
 * The sidebar's avatar. The same tile and colour as Home's Mark (so a thread looks the same in
 * both), with its role drawn in it: a compass for the Captain, swords for an Arena lane, scales
 * for a Council, a branch for a worktree. Pixel keeps its invaders; no other theme shows them.
 */
export function Sigil({ seed, size = 20, role, dim = false }: { seed: string; size?: number; role?: string | null; dim?: boolean }) {
  if (isStepped()) return <Glyph seed={seed} size={size} dim={dim} />;
  const icon = role ? ROLE_ICONS[role] : undefined;
  if (!icon) {
    return (
      <View style={{ opacity: dim ? 0.55 : 1 }}>
        <Mark seed={seed} size={size} />
      </View>
    );
  }
  const m = markFor(seed);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        opacity: dim ? 0.55 : 1,
        ...(m.ring ? edge(`inset 0 0 0 1px ${m.ring}`) : null),
      }}
    >
      <Icon name={icon} size={Math.max(9, Math.round(size * 0.58))} color={m.fg} />
    </View>
  );
}

/** Working: a 3×2 grid of pixels lighting up in turn. */
export function PixelLoader({ color, size = 3 }: { color: string; size?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (WEB) {
      ensureMotionCss();
      return;
    }
    if (reduce) {
      v.setValue(2.5);
      return;
    }
    const loop = Animated.loop(Animated.timing(v, { toValue: 6, duration: PIXEL_MS, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER }));
    loop.start();
    return () => loop.stop();
  }, [reduce, v]);
  const cells = [0, 1, 2, 3, 4, 5];
  if (WEB) {
    // CSS keyframes (see ensureMotionCss): no Animated values, no per-frame work on the JS thread.
    return (
      <View style={{ width: size * 3 + 2, flexDirection: "row", flexWrap: "wrap", gap: 1 }}>
        {cells.map((cell) => (
          <View
            key={cell}
            ref={reduce ? undefined : dataAttr("data-faro-px", String(cell))}
            style={{ width: size, height: size, borderRadius: 0.5, backgroundColor: color, opacity: reduce ? 0.6 : undefined }}
          />
        ))}
      </View>
    );
  }
  return (
    <View style={{ width: size * 3 + 2, flexDirection: "row", flexWrap: "wrap", gap: 1 }}>
      {cells.map((cell) => {
        const step = PIXEL_ORDER.indexOf(cell);
        const opacity = v.interpolate({
          inputRange: [0, step, step + 0.5, step + 1.6, 6],
          outputRange: [0.25, 0.25, 1, 0.25, 0.25],
          extrapolate: "clamp",
        });
        return <Animated.View key={cell} style={{ width: size, height: size, borderRadius: 0.5, backgroundColor: color, opacity }} />;
      })}
    </View>
  );
}

/** Faro's loading state: the pixel loader, centred, with an optional line under it. */
export function Loading({ c, label }: { c: Colors; label?: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label ?? "Loading"} style={{ alignItems: "center", gap: 8, paddingVertical: 10 }}>
      <PixelLoader color={c.foregroundMuted} size={3.5} />
      {label ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{label}</Text> : null}
    </View>
  );
}

/** Gives its child a small double hop each time `when` turns true: a glance-able "look at me". */
export function Hop({ when, children }: { when: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  // Only a change to `when` is news. Mounting already true (a group opened, a view switched) stays
  // still, so agents that have waited for hours don't all jump at once.
  const prev = useRef(when);
  useEffect(() => {
    const rose = when && !prev.current;
    prev.current = when;
    if (!rose || reduce) return;
    const up = (h: number) =>
      Animated.sequence([
        Animated.timing(v, { toValue: h, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(v, { toValue: 0, duration: 180, easing: Easing.bounce, useNativeDriver: NATIVE_DRIVER }),
      ]);
    const anim = Animated.sequence([up(-3), Animated.delay(60), up(-1.5)]);
    anim.start();
    return () => anim.stop();
  }, [when, reduce, v]);
  return <Animated.View style={{ transform: [{ translateY: v }] }}>{children}</Animated.View>;
}

/** A tiny square status chip: needs you, failed or ready to review. It pops in when it appears. */
export function StatusSquare({ color, size = 7 }: { color: string; size?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) {
      v.setValue(1);
      return;
    }
    const anim = Animated.spring(v, { toValue: 1, friction: 5, tension: 160, useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [reduce, v]);
  return (
    <Animated.View
      style={{
        width: size,
        height: size,
        borderRadius: 1.5,
        backgroundColor: color,
        opacity: v.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] }),
        transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }) }],
      }}
    />
  );
}

/**
 * A one-line field that sends or backs out: Enter sends, Escape cancels (web), and both have a
 * button. For notes left in place: a review comment, a reason to reject.
 */
export function InlineInput({
  c,
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  submitLabel,
  submitIcon = "Send",
  busy = false,
  optional = false,
  maxWidth,
}: {
  c: Colors;
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  placeholder: string;
  submitLabel: string;
  submitIcon?: string;
  busy?: boolean;
  /** Sending an empty field is fine (the note is extra). */
  optional?: boolean;
  maxWidth?: number;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const empty = !optional && !value.trim();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", maxWidth }}>
      <TextInput
        autoFocus
        value={value}
        onChangeText={onChange}
        onSubmitEditing={() => {
          if (!empty && !busy) onSubmit();
        }}
        onKeyPress={(e) => {
          if (e.nativeEvent.key !== "Escape") return;
          (e as unknown as { stopPropagation?: () => void }).stopPropagation?.();
          onCancel();
        }}
        editable={!busy}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        style={{
          flexGrow: 1,
          flexBasis: 200,
          minWidth: 0,
          color: c.foreground,
          fontSize: 12.5,
          fontFamily: SANS,
          paddingVertical: 7,
          paddingHorizontal: 10,
          borderRadius: R.control,
          borderWidth: 0,
          outlineWidth: 0,
          backgroundColor: alpha(c.foreground, light ? 0.05 : 0.08),
        }}
      />
      <View style={{ flexDirection: "row", gap: 6 }}>
        <Chip c={c} icon={submitIcon} label={submitLabel} busy={busy} disabled={empty || busy} onPress={onSubmit} />
        <Chip c={c} label={t("Cancel")} disabled={busy} onPress={onCancel} />
      </View>
    </View>
  );
}

/**
 * A two-tap confirm for actions that are hard to undo: the first tap arms, the second acts, and an
 * armed button disarms itself after `ms`. The timer is cleared on unmount and restarted on re-arm,
 * so an old timeout never disarms a newer tap.
 */
export function useArm(ms = 5_000): { armed: boolean; arm: () => void; disarm: () => void } {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const arm = () => {
    clear();
    setArmed(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setArmed(false);
    }, ms);
  };
  const disarm = () => {
    clear();
    setArmed(false);
  };
  return { armed, arm, disarm };
}
