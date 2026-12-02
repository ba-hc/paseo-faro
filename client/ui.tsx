import { Icon } from "@getpaseo/plugin/client/ui";
import { createElement, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import { useT } from "./i18n";
import { nativeShadow } from "./logic";
import { CREW, MONO, R, SANS, SPRING_CSS, T, alpha, channels, inkOn, isLight, isStepped, markFor, neutral, seedHash, springCss, type Colors, type Hover } from "./tokens";
import { SPRING, useTooltip } from "./motion";
import { holdsStill } from "./glyph-state";
import { getMotionSetting, subscribeMotionSetting } from "./motion-mode";
import { PIXEL_MS, PIXEL_ORDER, ensureMotionCss, flipList, liteEffects, strainVersion, subscribeStrain, viewMorph, type EffectsSetting } from "./web";

const NATIVE_DRIVER = Platform.OS !== "web";
const WEB = Platform.OS === "web";

// ── Control looks ─────────────────────────────────────────────────────────────────────────────
// Pure functions only, from here to the end marker: tests/controls-port.test.mjs strips the types
// from this block and runs it with tokens.ts, since a .tsx file can't load in Node.

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "xs";
/** What a status pill says: the thread works, waits on you, failed, or is done. */
export type PillKind = "working" | "needs" | "failed" | "done";
/** A control's fill and ink; `ring` is a hairline drawn inside its edge, when it has one. */
export type Look = { fill: string; ink: string; ring: string | null };

/** The prototype's pills: 30, 26 and 22 px tall. A big one gives .97 under the finger, a small one .98. */
export const BUTTON_SIZE: Readonly<Record<ButtonSize, { height: number; padding: number; font: number; icon: number; gap: number; press: number }>> = {
  md: { height: 30, padding: 13, font: 12.5, icon: 14, gap: 6, press: 0.97 },
  sm: { height: 26, padding: 11, font: 12, icon: 13, gap: 6, press: 0.98 },
  xs: { height: 22, padding: 8, font: 11.5, icon: 12, gap: 4, press: 0.98 },
};

/** `a` mixed into `b` at share `t` of `a`, as rgb(): CSS color-mix for both platforms. */
export function blend(a: string, b: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(b) ?? [128, 128, 128];
  return `rgb(${y.map((v, i) => Math.round(v + (x[i]! - v) * t)).join(", ")})`;
}

/**
 * The neutral fills controls stand on, as shares of the ink so every theme reads alike: a control
 * at rest and hovered, a switch's track, and the raised thumb of a switch or a segmented control.
 */
export function hv(c: Colors): { rest: string; hover: string; track: string; trackHover: string; thumb: string; thumbShadow: string } {
  const light = isLight(c.surface0);
  return {
    rest: alpha(c.foreground, light ? 0.06 : 0.08),
    hover: alpha(c.foreground, light ? 0.1 : 0.13),
    track: alpha(c.foreground, light ? 0.13 : 0.17),
    trackHover: alpha(c.foreground, light ? 0.21 : 0.25),
    thumb: light ? "#FFFFFF" : "rgba(255, 255, 255, 0.13)",
    thumbShadow: light
      ? "0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.06), 0 0 1px 0 rgba(0, 0, 0, 0.06)"
      : "inset 0 0 0 0.5px rgba(255, 255, 255, 0.08)",
  };
}

/** The soft fill of a status colour, at the prototype's strength for amber, red and the rest. */
export function soft(c: Colors, tone: string): string {
  const light = isLight(c.surface0);
  if (tone === c.statusWarning) return alpha(tone, light ? 0.12 : 0.13);
  if (tone === c.statusDanger) return alpha(tone, light ? 0.09 : 0.11);
  return alpha(tone, light ? 0.1 : 0.12);
}

/**
 * A button in each variant: primary is the ink, accent the theme's colour, secondary a neutral
 * fill, ghost only on hover, danger a red wash. Armed (a destructive second tap waiting) is red.
 */
export function buttonLook(c: Colors, variant: ButtonVariant, hovered = false, armed = false): Look {
  if (armed) return { fill: c.statusDanger, ink: inkOn(c.statusDanger), ring: null };
  const h = hv(c);
  switch (variant) {
    case "primary":
      return { fill: hovered ? blend(c.foreground, c.foregroundMuted, 0.86) : c.foreground, ink: inkOn(c.foreground), ring: null };
    case "accent":
      return { fill: hovered ? blend(c.accent, "#000000", 0.88) : c.accent, ink: c.accentForeground, ring: null };
    case "ghost":
      return { fill: hovered ? h.rest : "transparent", ink: hovered ? c.foreground : c.foregroundMuted, ring: null };
    case "danger":
      return { fill: alpha(c.statusDanger, hovered ? 0.17 : 0.11), ink: c.statusDanger, ring: null };
    default:
      return { fill: hovered ? h.hover : h.rest, ink: c.foreground, ring: null };
  }
}

/**
 * A chip: on is the accent on its soft fill; flat is bare until hovered (it sits on a composer or
 * a card already); otherwise a neutral fill, like a secondary button.
 */
export function chipLook(c: Colors, s: { active?: boolean; flat?: boolean; hovered?: boolean }): Look {
  const h = hv(c);
  if (s.active) return { fill: alpha(c.accent, s.hovered ? 0.17 : 0.12), ink: c.accent, ring: null };
  if (s.flat) return { fill: s.hovered ? h.rest : "transparent", ink: s.hovered ? c.foreground : c.foregroundMuted, ring: null };
  return { fill: s.hovered ? h.hover : h.rest, ink: c.foreground, ring: null };
}

/** A status pill's colours: amber needs you, red failed, green done; working stays neutral ink. */
export function pillLook(c: Colors, kind: PillKind): Look {
  const k = neutral(isLight(c.surface0));
  if (kind === "needs") return { fill: soft(c, c.statusWarning), ink: c.statusWarning, ring: null };
  if (kind === "failed") return { fill: soft(c, c.statusDanger), ink: c.statusDanger, ring: null };
  if (kind === "done") return { fill: soft(c, c.statusSuccess), ink: c.statusSuccess, ring: null };
  return { fill: k.well, ink: c.foregroundMuted, ring: k.line2 };
}

/** The pill for a status bucket (see tokens.ts agentBucket). */
export function pillKind(bucket: "needs" | "running" | "rest", failed = false): PillKind {
  if (bucket === "needs") return failed ? "failed" : "needs";
  return bucket === "running" ? "working" : "done";
}

/** Where a switch's capsule thumb sits in its 40 × 20 track: 22 wide, 26 while held, 2 from the edge. */
export function switchThumb(on: boolean, pressed: boolean): { x: number; width: number } {
  const width = pressed ? 26 : 22;
  return { x: on ? 40 - 2 - width : 2, width };
}

/** Which segments get a hairline before them: only between two quiet ones, never by the chosen one. */
export function separators(count: number, selected: number): boolean[] {
  return Array.from({ length: count }, (_, i) => i > 0 && i !== selected && i - 1 !== selected);
}

// ── End of control looks ──────────────────────────────────────────────────────────────────────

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
 * One of web.ts's CSS animations, on or off, with its custom properties (a delay, a length). The
 * rules are written before the mark is set, so the first frame already animates. Web only: on
 * native the ref gets a view that has no attributes, and nothing happens.
 */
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

/**
 * A ref for a list whose children glide to their new places when they move (web.ts flipList).
 * Stable while `on` holds, so a re-render doesn't lose the places it remembers.
 */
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

/**
 * A data attribute that comes and goes with `on`: a new ref each render, so React hands it the node
 * again and the mark is set or taken off (dataAttr only ever sets it).
 */
export function dataMark(name: string, on: boolean) {
  return (node: unknown) => {
    const el = node as { setAttribute?: (k: string, v: string) => void; removeAttribute?: (k: string) => void } | null;
    if (on) el?.setAttribute?.(name, "");
    else el?.removeAttribute?.(name);
  };
}

/**
 * One subscription to the OS setting for the whole app. Every Dot, Chip and Row reads it; each
 * used to register its own query and listener, a hundred of them on a busy screen. Faro's Motion
 * setting joins it: Reduced holds everything still, as the system's reduce-motion does.
 */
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
        void AccessibilityInfo.isReduceMotionEnabled()
          .then(set)
          .catch(() => undefined);
        sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", set);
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

/**
 * A change to a layout (grouping, a filter, a view) where what stays glides to its new place: a
 * View Transition on the web (web.ts), for the Views marked with `morphMark`. Reduced motion, and
 * native, just make the change.
 */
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

/**
 * True when loops (breathing dots, pixel loaders, spinners) hold still: reduced motion, or Faro's
 * Motion setting on Calm, which keeps slides and springs but drops what repeats.
 */
export function useStillLoops(): boolean {
  const reduce = useReducedMotion();
  const setting = useSyncExternalStore(subscribeMotionSetting, getMotionSetting, getMotionSetting);
  return reduce || setting !== "full";
}

/**
 * Fades and lifts children in once on mount, on Faro's spring. On the web it is a CSS animation
 * (web.ts), so a board of forty cards costs no JavaScript per frame. `flip`: children that change
 * places glide there (useFlip).
 */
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
    Animated.timing(v, { toValue: 1, duration: 220, delay, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }).start();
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

/** A status dot. Working agents breathe. */
export function Dot({ color, live = false, size = 7 }: { color: string; live?: boolean; size?: number }) {
  const reduce = useStillLoops();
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

/**
 * Section label in sentence case, plus an optional mark before it, a count and a trailing slot.
 * `small` is the quieter header of a panel section: 28 px, 11.5/500.
 */
export function Label({ c, children, count, lead, trailing, small }: { c: Colors; children: string; count?: number; lead?: ReactNode; trailing?: ReactNode; small?: boolean }) {
  const size = small ? T.micro : 13;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: small ? 28 : 24, paddingHorizontal: 2 }}>
      {lead}
      <Text style={{ color: c.foregroundMuted, fontSize: size, fontWeight: small ? "500" : "600", letterSpacing: small ? 0 : -0.1, fontFamily: SANS }}>{children}</Text>
      {count !== undefined ? (
        <Text style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], opacity: 0.6 }}>{count}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

/**
 * A hairline inside a control's edge. Web draws it as an inset shadow, so it takes no room; native
 * has no inset shadows and gets a border.
 */
export function ring(color: string, width = 1): ViewStyle {
  return WEB ? ({ boxShadow: `inset 0 0 0 ${width}px ${color}` } as ViewStyle) : { borderWidth: width, borderColor: color };
}

/**
 * The one button: a pill in five variants (primary ink, accent, secondary, ghost, danger) and three
 * sizes (30, 26, 22 px). It gives a little under the finger; `armed` turns it red for a second tap.
 */
export function Button({
  c,
  label,
  icon,
  onPress,
  onLongPress,
  variant = "secondary",
  size = "md",
  busy,
  disabled,
  armed,
  accessibilityLabel,
  tip,
  shortcut,
  trailingIcon,
}: {
  c: Colors;
  label?: string;
  icon?: string;
  onPress: () => void;
  onLongPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a loader in place of the icon and ignores presses until it clears. */
  busy?: boolean;
  disabled?: boolean;
  armed?: boolean;
  accessibilityLabel?: string;
  /** A hover tooltip (none by default: the label says it). */
  tip?: string | null;
  shortcut?: string;
  trailingIcon?: string;
}) {
  const s = BUTTON_SIZE[size];
  const off = !!busy || !!disabled;
  const ease = useEase("background-color, color, opacity, transform", 150);
  const tipProps = useTooltip(c, tip ?? null, shortcut);
  return (
    <Pressable
      {...tipProps}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      onLongPress={onLongPress}
    >
      {(st) => {
        const look = buttonLook(c, variant, !off && !!(st as Hover).hovered, armed);
        return (
          <View
            style={[{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: s.gap,
              height: s.height,
              minWidth: s.height,
              paddingHorizontal: label ? s.padding : 0,
              borderRadius: R.chip,
              backgroundColor: look.fill,
              opacity: disabled && !busy ? 0.5 : 1,
              transform: [{ scale: !off && (st as Hover).pressed ? s.press : 1 }],
            } as ViewStyle, ease]}
          >
            {busy ? <PixelLoader color={look.ink} size={2} /> : icon ? <MotionIcon name={icon} size={s.icon} color={look.ink} active={!off && !!(st as Hover).hovered} /> : null}
            {label ? (
              <Text numberOfLines={1} style={{ color: look.ink, fontSize: s.font, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
                {label}
              </Text>
            ) : null}
            {trailingIcon ? <Icon name={trailingIcon} size={s.icon - 2} color={look.ink} /> : null}
          </View>
        );
      }}
    </Pressable>
  );
}

/**
 * A badge next to a name: 18 px, outlined only, quiet ink. `paid` is billing you should notice
 * (usage, extra credit): full ink at 600.
 */
export function Badge({ c, label, paid, tone, icon }: { c: Colors; label: string; paid?: boolean; tone?: string; icon?: string }) {
  const k = neutral(isLight(c.surface0));
  const ink = tone ?? (paid ? c.foreground : c.foregroundMuted);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 18, paddingHorizontal: 6, borderRadius: R.badge, ...ring(tone ? alpha(tone, 0.35) : k.line) }}>
      {icon ? <Icon name={icon} size={10} color={ink} /> : null}
      <Text numberOfLines={1} style={{ color: ink, fontSize: 10.5, fontWeight: paid ? "600" : "500", fontFamily: SANS }}>
        {label}
      </Text>
    </View>
  );
}

/**
 * A thread's state in a 24 px pill: working (neutral, the pixel loader), needs you (amber),
 * failed (red), done (green). `icon` replaces the glyph.
 */
export function StatusPill({ c, kind, label, icon }: { c: Colors; kind: PillKind; label: string; icon?: string }) {
  const look = pillLook(c, kind);
  return (
    <View
      accessibilityLabel={label}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 24, paddingLeft: 8, paddingRight: 9, borderRadius: 12, backgroundColor: look.fill, ...(look.ring ? ring(look.ring) : null) }}
    >
      {icon ? (
        <Icon name={icon} size={13} color={look.ink} />
      ) : kind === "working" ? (
        <PixelLoader color={look.ink} size={2} />
      ) : kind === "done" ? (
        <Icon name="Check" size={12} color={look.ink} />
      ) : (
        <StatusSquare color={look.ink} size={8} />
      )}
      <Text numberOfLines={1} style={{ color: look.ink, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
    </View>
  );
}

/** The changes at a glance in a 26 px outlined pill: +add −del, and a tap to see them. */
export function DiffPill({ c, add, del, label, onPress, accessibilityLabel }: { c: Colors; add: number; del: number; label?: string; onPress?: () => void; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color", 150);
  const body = (hovered: boolean) => (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 9, borderRadius: 8, backgroundColor: hovered ? k.hover : "transparent", ...ring(k.line) } as ViewStyle, ease]}>
      <Icon name="FileDiff" size={14} color={c.foregroundMuted} />
      {label ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text> : null}
      <DiffStat c={c} add={add} del={del} size={12} bar={false} />
    </View>
  );
  if (!onPress) return body(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} onPress={onPress}>
      {(st) => body(!!(st as Hover).hovered)}
    </Pressable>
  );
}

/** A small dot that breathes: the step a plan is on. Web runs it in CSS, native on the native driver. */
export function PulseDot({ color, size = 5 }: { color: string; size?: number }) {
  const reduce = useStillLoops();
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (WEB) {
      ensureMotionCss();
      return;
    }
    if (reduce) {
      v.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(v, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduce, v]);
  const dot = { width: size, height: size, borderRadius: size / 2, backgroundColor: color } as const;
  if (WEB) return <View ref={reduce ? undefined : dataAttr("data-faro-pulse", "")} style={dot} />;
  return (
    <Animated.View
      style={[dot, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }]}
    />
  );
}

/**
 * An on/off switch: a 40 × 20 track and a capsule thumb that springs across and stretches while
 * you hold it. On is the accent.
 */
/**
 * Web: a pill thumb glides by CSS on the same spring the phones run (motion.tsx SPRING.pill), as a
 * transform and a width: no JavaScript per frame, and no left to lay out again on every frame.
 */
let pillMove: ViewStyle | null = null;
// Built on first use: motion.tsx and this file import each other, so SPRING isn't there yet at load.
const PILL_MOVE = (): ViewStyle => {
  if (pillMove) return pillMove;
  const css = springCss(SPRING.pill.stiffness, SPRING.pill.damping, SPRING.pill.mass);
  return (pillMove = { transitionProperty: "transform, width", transitionDuration: `${css.ms}ms`, transitionTimingFunction: css.easing } as unknown as ViewStyle);
};

export function Switch({ c, value, onChange, label, disabled }: { c: Colors; value: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  const reduce = useReducedMotion();
  const h = hv(c);
  const ease = useEase("background-color", 250);
  const [held, setHeld] = useState(false);
  const target = switchThumb(value, held);
  const x = useRef(new Animated.Value(target.x)).current;
  const w = useRef(new Animated.Value(target.width)).current;
  useEffect(() => {
    if (WEB) return;
    if (reduce) {
      x.setValue(target.x);
      w.setValue(target.width);
      return;
    }
    // Width and left can't run on the native driver; a 300 ms spring on two values is cheap.
    const anim = Animated.parallel([
      Animated.spring(x, { toValue: target.x, ...SPRING.pill, useNativeDriver: false }),
      Animated.spring(w, { toValue: target.width, ...SPRING.pill, useNativeDriver: false }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [reduce, x, w, target.x, target.width]);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      disabled={disabled}
      hitSlop={6}
      onPressIn={() => setHeld(true)}
      onPressOut={() => setHeld(false)}
      onPress={() => onChange(!value)}
    >
      {(st) => {
        const hovered = !disabled && !!(st as Hover).hovered;
        const track = value ? (hovered ? blend(c.accent, "#000000", 0.88) : c.accent) : hovered ? h.trackHover : h.track;
        return (
          <View style={[{ width: 40, height: 20, borderRadius: 10, backgroundColor: track, opacity: disabled ? 0.5 : 1 } as ViewStyle, ease]}>
            {WEB ? (
              <View
                style={[
                  {
                    position: "absolute",
                    top: 2,
                    left: 0,
                    width: target.width,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: "#FFFFFF",
                    transform: [{ translateX: target.x }],
                    ...edge("0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.12), 0 0 1px 0 rgba(0, 0, 0, 0.06)"),
                  },
                  reduce ? null : PILL_MOVE(),
                ]}
              />
            ) : (
              <Animated.View
                style={{
                  position: "absolute",
                  top: 2,
                  left: x,
                  width: w,
                  height: 16,
                  borderRadius: 8,
                  backgroundColor: "#FFFFFF",
                  ...edge("0 2px 4px 0 rgba(0, 0, 0, 0.04), 0 1px 2px 0 rgba(0, 0, 0, 0.12), 0 0 1px 0 rgba(0, 0, 0, 0.06)"),
                }}
              />
            )}
          </View>
        );
      }}
    </Pressable>
  );
}

/**
 * A pill chip. `active` tints it with the accent; `onPress` makes it a button. `flat` is for chips
 * that sit on a composer or a card already: bare until hovered.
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
  const ease = useEase("background-color, color, transform, opacity", 150);
  const body = (hovered: boolean, pressed = false) => {
    const look = chipLook(c, { active, flat, hovered });
    // The icon stays a step quieter than the words, except when the chip is on.
    const quiet = active ? c.accent : flat && !hovered ? look.ink : c.foregroundMuted;
    return (
      <View
        style={[{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 30,
          paddingHorizontal: flat ? 10 : 12,
          borderRadius: R.chip,
          backgroundColor: look.fill,
          opacity: disabled && !busy ? 0.5 : 1,
          transform: [{ scale: pressed ? 0.97 : 1 }],
        } as ViewStyle, ease]}
      >
        {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} /> : null}
        {busy ? <PixelLoader color={quiet} size={2} /> : icon ? <MotionIcon name={icon} size={14} color={quiet} active={hovered && !off} /> : null}
        <Text
          numberOfLines={1}
          style={{
            color: look.ink,
            fontSize: T.small,
            fontWeight: "500",
            letterSpacing: -0.1,
            fontFamily: mono ? MONO : SANS,
          }}
        >
          {label}
        </Text>
        {count !== undefined ? <Text style={{ color: quiet, fontSize: 12, fontVariant: ["tabular-nums"] }}>{count}</Text> : null}
      </View>
    );
  };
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

/**
 * A segmented control: a pill track, and one raised pill that springs to the chosen segment.
 * Hairlines part the quiet segments, never the chosen one. Until the segments have been measured,
 * the chosen one raises itself, so the first frame is already right.
 */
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
  const h = hv(c);
  const ease = useEase("color, opacity", 150);
  const reduce = useReducedMotion();
  const [boxes, setBoxes] = useState<Record<string, { x: number; w: number }>>({});
  const box = value !== null ? boxes[value] : undefined;
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  useEffect(() => {
    if (!box) return;
    // The first placement jumps: the thumb appears where it belongs and only later moves.
    if (!placed.current || reduce) {
      placed.current = true;
      x.setValue(box.x);
      w.setValue(box.w);
      return;
    }
    // Web glides by CSS (PILL_MOVE), from the second placement on.
    if (WEB) return;
    const anim = Animated.parallel([
      Animated.spring(x, { toValue: box.x, ...SPRING.pill, useNativeDriver: false }),
      Animated.spring(w, { toValue: box.w, ...SPRING.pill, useNativeDriver: false }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [box?.x, box?.w, reduce, x, w]);
  const selected = options.findIndex((o) => o.key === value);
  const lines = separators(options.length, selected);
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignSelf: stretch ? "stretch" : "flex-start",
        padding: 3,
        borderRadius: R.chip,
        backgroundColor: h.rest,
      }}
    >
      {box ? (
        WEB ? (
          <View
            pointerEvents="none"
            style={[
              { position: "absolute", top: 3, bottom: 3, left: 0, width: box.w, transform: [{ translateX: box.x }], borderRadius: R.chip, backgroundColor: h.thumb, ...edge(h.thumbShadow) },
              placed.current && !reduce ? PILL_MOVE() : null,
            ]}
          />
        ) : (
          <Animated.View
            pointerEvents="none"
            style={{ position: "absolute", top: 3, bottom: 3, left: x, width: w, borderRadius: R.chip, backgroundColor: h.thumb, ...edge(h.thumbShadow) }}
          />
        )
      ) : null}
      {options.map((o, i) => {
        const on = o.key === value;
        const own = on && !box;
        return (
          <Pressable
            key={o.key}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(o.key)}
            onLayout={(e) => {
              const { x: left, width } = e.nativeEvent.layout;
              setBoxes((b) => (b[o.key]?.x === left && b[o.key]?.w === width ? b : { ...b, [o.key]: { x: left, w: width } }));
            }}
            style={{
              flexGrow: stretch ? 1 : 0,
              flexBasis: stretch ? 0 : "auto",
              height: 24,
              paddingHorizontal: stretch ? 8 : 11,
              borderRadius: R.chip,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: own ? h.thumb : "transparent",
              ...edge(own ? h.thumbShadow : "none"),
            }}
          >
            {(st) => (
              <>
                <View
                  pointerEvents="none"
                  style={[{ position: "absolute", left: 0, top: "28%", height: "44%", width: 1, borderRadius: 1, backgroundColor: alpha(c.foregroundMuted, 0.28), opacity: lines[i] ? 1 : 0 } as ViewStyle, ease]}
                />
                <Text
                  numberOfLines={1}
                  style={[{ color: on || (st as Hover).hovered ? c.foreground : c.foregroundMuted, opacity: on ? 1 : (st as Hover).hovered ? 0.82 : 1, fontSize: T.micro, fontWeight: "500", fontFamily: SANS } as TextStyle, ease as TextStyle]}
                >
                  {o.label}
                </Text>
              </>
            )}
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
      {(state) =>
        busy ? (
          <PixelLoader color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)} size={Math.max(2, Math.round(size / 12))} />
        ) : (
          <MotionIcon
            name={icon}
            size={Math.round(size * 0.5)}
            color={filled ? (off ? c.foregroundMuted : c.accentForeground) : (tone ?? c.foregroundMuted)}
            active={!off && !!(state as Hover).hovered}
          />
        )
      }
    </Pressable>
  );
}

// ── Icons that answer the pointer ─────────────────────────────────────────────────────────────

/**
 * What a Lucide icon does while the pointer is on its control (lucide-animated's idea, without its
 * library): refresh turns, an arrow steps where it points, a bell tips, a close turns a quarter, a
 * spark pops. A CSS transition on a spring, so leaving mid-way turns it back from where it is.
 */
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
/** The icons' spring: a 6% overshoot, playful but brief. */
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

/**
 * A horizontal scroller whose edges fade only where there is more to see: a scroll-driven
 * animation (web.ts), so the fade follows the scroll on the compositor with no listener. Web only.
 */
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

/**
 * A neutral raised sheet for cards in a list or a stream: the raised fill (white, or graphite in
 * the dark) with a hairline and a close soft drop. No blur, so it scrolls for free.
 */
export function raised(c: Colors, hovered = false): ViewStyle {
  const k = neutral(isLight(c.surface0));
  return { backgroundColor: k.raised, ...edge(hovered ? k.shadowCardHover : k.shadowCard) };
}

/**
 * The shared card. `raised` (the default) is the neutral sheet; `glass` the liquid glass for a
 * card that floats on the backdrop; `tone` a soft wash of a status colour with no edge (a guard,
 * a notice). With `onPress` it lifts a pixel on hover (a transform, so nothing around it moves)
 * and gives a little when pressed. On web it carries the mark the cursor light follows.
 */
export function Card({
  c,
  children,
  style,
  padded = true,
  material = "raised",
  tone,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  disabled,
  glow = true,
}: {
  c: Colors;
  children: ReactNode;
  style?: ViewStyle;
  padded?: boolean;
  material?: "raised" | "glass";
  /** A status colour: the card becomes its soft wash. */
  tone?: string;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  /** The cursor light on web; off for a card inside another card. */
  glow?: boolean;
}) {
  const ease = useEase("transform, box-shadow, background-color", 200);
  const mark = WEB && glow ? dataAttr("data-faro-glow", "") : undefined;
  const look = (hovered: boolean): ViewStyle =>
    tone ? { backgroundColor: soft(c, tone) } : material === "glass" ? liquid(c, "fill", 18) : raised(c, hovered);
  const base: ViewStyle = { borderRadius: R.card, overflow: "hidden", padding: padded ? 14 : 0 };
  const sheen = material === "glass" && !tone ? <Sheen c={c} /> : null;
  if (!onPress) {
    return (
      <View ref={mark} style={[look(false), base, style]}>
        {sheen}
        {children}
      </View>
    );
  }
  return (
    <Pressable
      ref={mark}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      onPress={onPress}
      style={(st) => {
        const hovered = !disabled && !!(st as Hover).hovered;
        const pressed = !disabled && !!(st as Hover).pressed;
        return [look(hovered), base, { transform: [{ translateY: hovered && !pressed ? -1 : 0 }, { scale: pressed ? 0.99 : 1 }] }, ease, style];
      }}
    >
      {sheen}
      {children}
    </Pressable>
  );
}

/**
 * A card's header row, 44 px: a 16 px icon, the title at 13/500, a quieter line after it, and a
 * trailing slot (a tag, a count, a close button).
 */
export function CardHeader({ c, icon, iconColor, title, sub, trailing, lead }: { c: Colors; icon?: string; iconColor?: string; title: string; sub?: string | null; trailing?: ReactNode; lead?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingVertical: 8, paddingLeft: 14, paddingRight: 10 }}>
      {lead ?? (icon ? <Icon name={icon} size={16} color={iconColor ?? c.foregroundMuted} /> : null)}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: T.body, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
        {title}
      </Text>
      {sub ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
          {sub}
        </Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

/** A card's footer: its actions in a row under a hairline. */
export function CardFoot({ c, children, style }: { c: Colors; children: ReactNode; style?: ViewStyle }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={[{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingVertical: 10, paddingLeft: 14, paddingRight: 10, borderTopWidth: 1, borderTopColor: k.line2 }, style]}>
      {children}
    </View>
  );
}

/**
 * What a card folds to once it is settled: a 38 px row on a soft wash (green by default), the
 * outcome and, at the far end, when or who. A tap can open what it led to.
 */
export function Resolved({ c, label, detail, icon = "CircleCheck", tone, onPress, accessibilityLabel }: { c: Colors; label: string; detail?: string | null; icon?: string; tone?: string; onPress?: () => void; accessibilityLabel?: string }) {
  const ink = tone ?? c.statusSuccess;
  const ease = useEase("opacity, transform", 150);
  const body = (hovered: boolean, pressed: boolean) => (
    <View
      style={[{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 38,
        paddingHorizontal: 12,
        borderRadius: R.control,
        backgroundColor: soft(c, ink),
        opacity: hovered ? 0.86 : 1,
        transform: [{ scale: pressed ? 0.99 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={15} color={ink} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
      <View style={{ flex: 1 }} />
      {detail ? <Text numberOfLines={1} style={{ color: ink, opacity: 0.75, fontSize: T.small, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{detail}</Text> : null}
      {onPress ? <Icon name="ChevronRight" size={13} color={ink} /> : null}
    </View>
  );
  if (!onPress) return <View accessibilityLabel={label}>{body(false, false)}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} onPress={onPress}>
      {(st) => body(!!(st as Hover).hovered, !!(st as Hover).pressed)}
    </Pressable>
  );
}

/** A 20 px tag: a status colour on its soft wash, or a quiet neutral one with a hairline. */
export function Tag({ c, label, tone, icon }: { c: Colors; label: string; tone?: string; icon?: string }) {
  const k = neutral(isLight(c.surface0));
  const ink = tone ?? c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 7, borderRadius: R.badge, backgroundColor: tone ? soft(c, tone) : k.well, ...(tone ? null : ring(k.line2)) }}>
      {icon ? <Icon name={icon} size={11} color={ink} /> : null}
      <Text numberOfLines={1} style={{ color: ink, fontSize: 11, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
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
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: neutral(isLight(c.surface0)).line, overflow: "hidden" }}>
      <GlideFill to={pct} style={{ height: 4, borderRadius: 2, backgroundColor: color ?? c.accent }} />
    </View>
  );
}

/** Easing.out(Easing.cubic), the curve useGlide runs, for CSS. */
const GLIDE_EASE = "cubic-bezier(0.33, 1, 0.68, 1)";

/**
 * A bar's fill that glides to `to` (0 to 1): full width, scaled from the left edge. Web: a CSS
 * transition on the transform, the compositor's work with nothing per frame; phones: useGlide.
 */
export function GlideFill({ to, ms = 420, style }: { to: number; ms?: number; style?: ViewStyle | Array<ViewStyle | null | false | undefined> }) {
  const reduce = useReducedMotion();
  const v = useGlide(to, ms, !WEB);
  if (WEB) {
    const glide = reduce ? null : ({ transitionProperty: "transform", transitionDuration: `${ms}ms`, transitionTimingFunction: GLIDE_EASE } as unknown as ViewStyle);
    return <View style={[{ width: "100%", transform: [{ scaleX: to }], transformOrigin: "left" } as ViewStyle, glide, style]} />;
  }
  return <Animated.View style={[glideFill(v), style]} />;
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
export function useGlide(target: number, duration = 420, live = true): Animated.Value {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(target)).current;
  useEffect(() => {
    if (!live) return;
    if (reduce) {
      v.setValue(target);
      return;
    }
    const anim = Animated.timing(v, { toValue: target, duration, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [reduce, v, target, duration, live]);
  return v;
}

/**
 * CSS transitions for hover and state changes on web, where they cost nothing; native ignores
 * them. Empty with reduced motion.
 */
export function useEase(props: string, ms = 160): ViewStyle {
  const reduce = useReducedMotion();
  if (Platform.OS !== "web" || reduce) return {};
  // Faro's base spring as a CSS curve: presses and hovers land with a 1% give, not a stop.
  return { transitionProperty: props, transitionDuration: `${ms}ms`, transitionTimingFunction: SPRING_CSS.easing } as unknown as ViewStyle;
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
  hive: "Hexagon",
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
  const reduce = useStillLoops();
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

type OnceNode = {
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  addEventListener?: (type: "animationend", fn: (e: { target: unknown }) => void) => void;
  animate?: (frames: Array<Record<string, string | number>>, opts: { duration: number; easing?: string }) => unknown;
};

/**
 * Web: a ref that plays one of web.ts's CSS animations once on the node it gets, and takes the mark
 * off when it ends, so a node React moves (a list reordering) never plays it again.
 */
function playOnce(name: string, ms: number): (node: unknown) => void {
  let done = false;
  return (node) => {
    const el = node as OnceNode | null;
    if (!el?.setAttribute || done) return;
    done = true;
    ensureMotionCss();
    el.setAttribute(name, "");
    const off = () => el.removeAttribute(name);
    el.addEventListener?.("animationend", (e) => {
      if (e.target === el) off();
    });
    setTimeout(off, ms + 400);
  };
}

/** Gives its child a small double hop each time `when` turns true: a glance-able "look at me". */
export function Hop({ when, children }: { when: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  const node = useRef<OnceNode | null>(null);
  // Only a change to `when` is news. Mounting already true (a group opened, a view switched) stays
  // still, so agents that have waited for hours don't all jump at once.
  const prev = useRef(when);
  useEffect(() => {
    const rose = when && !prev.current;
    prev.current = when;
    if (!rose || reduce) return;
    if (WEB) {
      // The same two hops for the compositor: up 3px and down with a bounce, a pause, then 1.5px.
      node.current?.animate?.(
        [
          { transform: "translateY(0px)", offset: 0, easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)" },
          { transform: "translateY(-3px)", offset: 0.2, easing: "cubic-bezier(0.55, 0.085, 0.68, 0.53)" },
          { transform: "translateY(0px)", offset: 0.457 },
          { transform: "translateY(0px)", offset: 0.543, easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)" },
          { transform: "translateY(-1.5px)", offset: 0.743, easing: "cubic-bezier(0.55, 0.085, 0.68, 0.53)" },
          { transform: "translateY(0px)", offset: 1 },
        ],
        { duration: 700 },
      );
      return;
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

/** A tiny square status chip: needs you, failed or ready to review. It pops in when it appears. */
export function StatusSquare({ color, size = 7 }: { color: string; size?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  // Web: a CSS pop (web.ts, `faro-pop`) instead of a spring run in JavaScript for every square that appears.
  const [webRef] = useState(() => (WEB && !reduce ? playOnce("data-faro-pop", 520) : undefined));
  useEffect(() => {
    if (WEB) return;
    if (reduce) {
      v.setValue(1);
      return;
    }
    const anim = Animated.spring(v, { toValue: 1, friction: 5, tension: 160, useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [reduce, v]);
  if (WEB) return <View ref={webRef as never} style={{ width: size, height: size, borderRadius: 1.5, backgroundColor: color }} />;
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
