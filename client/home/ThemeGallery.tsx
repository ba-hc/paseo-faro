import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { useTooltip } from "../motion";
import { Popover } from "../popover";
import { FARO_FAMILIES, themeByKey, type FaroFamily, type FaroThemeKey } from "../themes";
import { EASE_FLUID, EASE_OUT, R, isLight, neutral, type Colors, type Hover } from "../tokens";
import { edge, micro, useEase, useReducedMotion } from "../ui";
import { anchorRect, toggledTheme } from "../web";
import { BackdropPanel } from "./Backdrop";
import { HOME_GLASS } from "./constants";
import { magnify } from "./fx";
import { homeGlass } from "./Hero";

const WEB = Platform.OS === "web";
const LIFT_PRESS = micro({ lift: true, press: true });
const DOT = 12;
const GAP = 12;
const PAD_LEFT = 12;

/** Where a pressed control sits in the window, for the theme's circle reveal to start there. */
function centreOf(node: unknown): { x: number; y: number } | null {
  const r = anchorRect(node);
  return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : null;
}

/**
 * A painting's dot: its three swatches in bands at 135°, as the prototype draws them. Web paints a
 * gradient; native turns three columns 45° inside the circle, which is the same picture.
 */
function Swatch({ swatch, size }: { swatch: readonly [string, string, string]; size: number }) {
  if (WEB) {
    return (
      <View
        style={
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundImage: `linear-gradient(135deg, ${swatch[0]} 0 45%, ${swatch[1]} 45% 75%, ${swatch[2]} 75%)`,
          } as unknown as ViewStyle
        }
      />
    );
  }
  const side = size * Math.SQRT2;
  const off = (size - side) / 2;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden" }}>
      <View style={{ position: "absolute", left: off, top: off, width: side, height: side, flexDirection: "row", transform: [{ rotate: "45deg" }] }}>
        <View style={{ width: "45%", backgroundColor: swatch[0] }} />
        <View style={{ width: "30%", backgroundColor: swatch[1] }} />
        <View style={{ width: "25%", backgroundColor: swatch[2] }} />
      </View>
    </View>
  );
}

function ThemeDot({
  c,
  family,
  on,
  scale,
  margin,
  magnifying,
  onPick,
}: {
  c: Colors;
  family: FaroFamily;
  on: boolean;
  scale: number;
  margin: number;
  magnifying: boolean;
  onPick: (origin: { x: number; y: number } | null) => void;
}) {
  const t = useT();
  const tip = useTooltip(c, t(family.name));
  const reduce = useReducedMotion();
  const node = useRef<unknown>(null);
  // One ref callback for the dot's life: an inline one re-attached (null, then the node) on every
  // render, and the magnify re-renders every dot each frame the pointer moves.
  const tipRef = (tip as { ref?: (x: unknown) => void }).ref;
  const setNode = useCallback(
    (n: unknown) => {
      tipRef?.(n);
      node.current = n;
    },
    [tipRef],
  );
  const k = neutral(isLight(c.surface0));
  const light = isLight(c.surface0);
  const ink = light ? HOME_GLASS.light.ink : HOME_GLASS.dark.ink;
  const ease =
    WEB && !reduce
      ? ({
          transitionProperty: "transform, box-shadow, margin",
          transitionDuration: "180ms, 250ms, 180ms",
          transitionTimingFunction: `${EASE_OUT}, ${EASE_FLUID}, ${EASE_OUT}`,
        } as unknown as ViewStyle)
      : null;
  return (
    <Pressable
      {...tip}
      ref={setNode as never}
      accessibilityRole="button"
      accessibilityLabel={t("{name} theme: {tagline}", { name: t(family.name), tagline: t(family.tagline) })}
      accessibilityState={{ selected: on }} aria-selected={on}
      onPress={() => onPick(centreOf(node.current))}
      hitSlop={6}
      style={(st) => [
        {
          width: DOT,
          height: DOT,
          borderRadius: DOT / 2,
          marginHorizontal: margin,
          transformOrigin: "50% 75%",
          // Under the pointer the Dock magnify sizes the dot; without it (or on a phone) a hover lifts it a little.
          transform: [{ scale: (st as Hover).pressed ? scale * 0.9 : magnifying ? scale : (st as Hover).hovered ? 1.2 : 1 }],
          // The chosen dot: a gap in the raised colour, then a ring of ink.
          ...edge(on ? `0 0 0 2px ${k.raised}, 0 0 0 3.5px ${ink}` : "none"),
        } as ViewStyle,
        ease,
      ]}
    >
      <View pointerEvents="none" style={{ borderRadius: DOT / 2, overflow: "hidden" }}>
        <Swatch swatch={family.swatch} size={DOT} />
      </View>
      {/* A hairline over the swatch keeps a pale dot from melting into the glass. */}
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: DOT / 2, ...edge(`inset 0 0 0 0.5px ${light ? "rgba(0, 0, 0, 0.2)" : "rgba(255, 255, 255, 0.3)"}`) }}
      />
    </Pressable>
  );
}

function BarButton({ c, icon, label, anchor, onPress }: { c: Colors; icon: string; label: string; anchor?: { current: unknown }; onPress: (origin: { x: number; y: number } | null) => void }) {
  const tip = useTooltip(c, label);
  const node = useRef<unknown>(null);
  const light = isLight(c.surface0);
  const barEase = useEase("background-color", 160);
  const tipRef = (tip as { ref?: (x: unknown) => void }).ref;
  const setNode = useCallback(
    (n: unknown) => {
      tipRef?.(n);
      node.current = n;
      if (anchor) anchor.current = n;
      // 1.25: on web the button lifts a hair under the pointer and gives under a press (ui/depth.ts).
      LIFT_PRESS?.(n);
    },
    [tipRef, anchor],
  );
  return (
    <Pressable
      {...tip}
      ref={setNode as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => onPress(centreOf(node.current))}
      style={(st) => ({
        width: 26,
        height: 26,
        borderRadius: R.badge + 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (st as Hover).hovered ? (light ? HOME_GLASS.light.hover : HOME_GLASS.dark.hover) : "transparent",
        // Native keeps its own give; web's comes from `[data-faro-press]`, which an inline transform would block.
        ...(WEB ? null : { transform: [{ scale: (st as Hover).pressed ? 0.92 : 1 }] }),
        ...barEase,
      })}
    >
      <Icon name={icon} size={14} color={light ? HOME_GLASS.light.ink2 : HOME_GLASS.dark.ink2} />
    </Pressable>
  );
}

/**
 * Home's theme bar: a glass pill at the foot of the screen with a dot per painting, a light/dark
 * switch that keeps the painting, and the backdrop's settings. On web the dots swell under the
 * pointer like the Dock and push their neighbours aside; a press starts the new theme as a circle
 * from the dot. A phone gets the same row, scrolling when it runs out of room.
 */
export function ThemeGallery({
  c,
  narrow,
  themeKey,
  onPick,
  rise,
}: {
  c: Colors;
  narrow: boolean;
  themeKey: FaroThemeKey | null;
  /** `origin`: the pressed control's centre in the window, where the reveal starts. */
  onPick: (key: FaroThemeKey, origin: { x: number; y: number } | null) => void;
  rise: object;
}) {
  const t = useT();
  const reduce = useReducedMotion();
  const active = themeByKey(themeKey);
  const light = isLight(c.surface0);
  const appearance = active?.appearance ?? (light ? "light" : "dark");
  // toggledTheme() keeps the painting; from another app theme, go to Aurora or Sunset directly.
  const flip = (origin: { x: number; y: number } | null) => onPick(active ? toggledTheme() : appearance === "light" ? "aurora" : "atardecer", origin);
  const [backdropOpen, setBackdropOpen] = useState(false);
  const backdropAnchor = useRef<unknown>(null);
  const bar = useRef<unknown>(null);
  // The pointer's x from the bar's resting left edge, while it's over the bar; null when away.
  const [pointer, setPointer] = useState<number | null>(null);
  const rest = useRef(0);
  const frame = useRef<number | null>(null);
  // A frame still queued when Home goes would set state on an unmounted bar.
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );
  const setBar = useCallback((n: unknown) => {
    bar.current = n;
  }, []);
  const magnifies = WEB && !reduce && !narrow;
  const onLayout = (e: LayoutChangeEvent) => {
    if (pointer === null) rest.current = e.nativeEvent.layout.width;
  };
  const track = (clientX: number) => {
    const r = anchorRect(bar.current);
    if (!r) return;
    // The bar stays centred while the dots spread, so measure from its centre and its resting width.
    const left = r.x + r.w / 2 - (rest.current || r.w) / 2;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setPointer(clientX - left);
    });
  };
  const leave = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setPointer(null);
  };
  const pointerProps = magnifies
    ? {
        onPointerMove: (e: { nativeEvent: { clientX?: number; pointerType?: string } }) => {
          if (e.nativeEvent.pointerType === "touch" || typeof e.nativeEvent.clientX !== "number") return;
          track(e.nativeEvent.clientX);
        },
        onPointerLeave: leave,
      }
    : null;
  const dots = FARO_FAMILIES.map((family, i) => {
    const centre = PAD_LEFT + i * (DOT + GAP) + DOT / 2;
    const m = pointer === null ? { scale: 1, margin: 0 } : magnify(pointer - centre);
    return (
      <ThemeDot
        key={family.key}
        c={c}
        family={family}
        on={active?.family === family.key}
        scale={m.scale}
        margin={m.margin}
        magnifying={pointer !== null}
        onPick={(origin) => onPick(appearance === "dark" ? family.dark : family.light, origin)}
      />
    );
  });
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  return (
    <>
      <Animated.View
        ref={setBar as never}
        onLayout={onLayout}
        {...(pointerProps as object)}
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: GAP,
            maxWidth: "100%",
            paddingVertical: 6,
            paddingLeft: PAD_LEFT,
            paddingRight: 6,
            borderRadius: 999,
            ...homeGlass(light, 1, 20, 1),
          } as ViewStyle,
          rise,
        ]}
      >
        {narrow ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexShrink: 1 }} contentContainerStyle={{ alignItems: "center", gap: GAP, paddingVertical: 4, paddingHorizontal: 2 }}>
            {dots}
          </ScrollView>
        ) : (
          dots
        )}
        <View style={{ width: 1, height: 12, backgroundColor: g.line }} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <BarButton c={c} icon={appearance === "light" ? "Moon" : "Sun"} label={appearance === "light" ? t("Dark") : t("Light")} onPress={flip} />
          <BarButton c={c} icon="SlidersHorizontal" label={t("Backdrop")} anchor={backdropAnchor} onPress={() => setBackdropOpen((v) => !v)} />
        </View>
      </Animated.View>
      <Popover c={c} open={backdropOpen} onClose={() => setBackdropOpen(false)} anchor={backdropAnchor} width={300} align="end" compact={narrow} label={t("Backdrop")}>
        <BackdropPanel c={c} themeName={active ? t(active.name) : null} />
      </Popover>
    </>
  );
}
