import { Icon } from "@getpaseo/plugin/client/ui";
import { useStageHeld } from "../stage";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { SPRING } from "../motion";
import { EASE, EASE_FLUID, SANS, type Colors, type Hover } from "../tokens";
import { edge, useReducedMotion } from "../ui";
import { specularTop } from "../ui/depth";
import { HOME_GLASS, MODES, heroInk, tabOf, type Mode } from "./constants";
import { SCRAMBLE_MS, narrowSize, riseOf, scrambleFrame } from "./fx";

const WEB = Platform.OS === "web";

/** The active mode pill's lift: a tight contact shadow and a soft ambient one, so it reads as raised. */
export const ACTIVE_PILL_LIFT = "0 1px 2px rgba(0, 0, 0, 0.12), 0 6px 16px -6px rgba(0, 0, 0, 0.28)";

// ── Glass ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Home's neutral glass at `share` of its full fill (the capsule's track is a thinner sheet than its
 * thumb), with its blur and vibrancy on web and a hairline of light round the edge.
 */
export function homeGlass(light: boolean, share = 1, blur = 20, saturate = 1.6, extra?: string): ViewStyle {
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const fill = light ? `rgba(255, 255, 255, ${(0.52 * share).toFixed(3)})` : `rgba(26, 26, 32, ${(0.5 * share).toFixed(3)})`;
  const filter = `blur(${blur}px) saturate(${saturate})`;
  return {
    backgroundColor: fill,
    ...edge(`inset 0 0 0 0.5px ${g.edge}${extra ? `, ${extra}` : ""}`),
    ...(WEB ? ({ backdropFilter: filter, WebkitBackdropFilter: filter } as unknown as ViewStyle) : null),
  };
}

// ── Boot rise ─────────────────────────────────────────────────────────────────────────────────

let booted = false;

/** True for the first Home of this session: its pieces get the slow boot rise, later visits a quick lift. */
export function useFirstHome(): boolean {
  const first = useRef(!booted).current;
  useEffect(() => {
    booted = true;
  }, []);
  return first;
}

/**
 * The style that brings piece `index` in on mount: from below, transparent and (with `blur`) out of
 * focus, settling in turn. On web a CSS transition runs it and every property it set is dropped once
 * it lands, so no leftover filter or opacity cuts the glass inside off from the painting. Native runs
 * opacity and lift on the native driver. Reduced motion shows everything at once.
 *
 * A piece made of glass takes the style on its own glass sheet with `blur` off: a filter or opacity
 * on an ancestor would hide the painting from the glass until the rise ends, then snap it in.
 */
export function useRise(index: number, first: boolean, blur = false): Animated.WithAnimatedObject<ViewStyle> | ViewStyle {
  const reduce = useReducedMotion();
  // Under the intro the pieces wait out of sight, and rise as its veil lifts.
  const held = useStageHeld();
  const spec = riseOf(first, index);
  const [phase, setPhase] = useState<"from" | "to" | "done">(reduce ? "done" : "from");
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (held && !reduce) return;
    if (reduce) {
      setPhase("done");
      v.setValue(1);
      return;
    }
    if (!WEB) {
      const anim = Animated.timing(v, { toValue: 1, duration: spec.duration, delay: spec.delay, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true });
      anim.start(({ finished }) => finished && setPhase("done"));
      return () => anim.stop();
    }
    // One frame at the start values first, so the browser has something to transition from.
    let second = 0;
    const firstFrame = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setPhase("to"));
    });
    const done = setTimeout(() => setPhase("done"), spec.delay + spec.duration + 80);
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(second);
      clearTimeout(done);
    };
    // Once: the rise plays when the stage is free, and never again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduce, held]);
  if (phase === "done") return {};
  if (!WEB) return { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [spec.distance, 0] }) }] };
  const to = phase === "to";
  return {
    opacity: to ? 1 : 0,
    transform: [{ translateY: to ? 0 : spec.distance }],
    ...(blur ? { filter: `blur(${to ? 0 : spec.blur}px)` } : null),
    transitionProperty: blur ? "opacity, transform, filter" : "opacity, transform",
    transitionDuration: `${spec.duration}ms`,
    transitionDelay: `${spec.delay}ms`,
    transitionTimingFunction: first ? EASE : EASE_FLUID,
  } as unknown as ViewStyle;
}

// ── Headline ──────────────────────────────────────────────────────────────────────────────────

/**
 * The headline's text, decoding through glyphs for SCRAMBLE_MS whenever it changes (the mode, the
 * language). The first text shows as it is; reduced motion swaps at once.
 */
function useScramble(text: string, reduce: boolean): string {
  const [shown, setShown] = useState(text);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current || reduce) {
      mounted.current = true;
      setShown(text);
      return;
    }
    const start = Date.now();
    let frame = 0;
    const step = () => {
      const p = (Date.now() - start) / SCRAMBLE_MS;
      setShown(scrambleFrame(text, p));
      if (p < 1) frame = requestAnimationFrame(step);
    };
    setShown(scrambleFrame(text, 0));
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [text, reduce]);
  return shown;
}

/**
 * 1.25 optical tracking for the hero's upright faces: large sans display type reads loose at its
 * default spacing, so it pulls in to −0.028em. Italic serif faces keep their own tighter-than-text em.
 */
export const HERO_TRACKING_EM = -0.028;

/** The hero's letter-spacing in px for `display` at `size`. */
export function heroTracking(display: Pick<DisplayFace, "italic" | "em">, size: number): number {
  const em = display.italic ? display.em : HERO_TRACKING_EM;
  return Math.round(em * size * 100) / 100;
}

export type DisplayFace = { family: string; italic?: boolean; weight: string; size: number; em: number };

/**
 * Home's headline in the theme's display face, with the glow that lifts it off the painting. Over a
 * busy backdrop (a painting, dots, an image) `glow` lays a soft, borderless pool of the theme's
 * paper behind it on web, so the words never land on a loud patch.
 */
export function Headline({
  text,
  subtitle,
  display,
  light,
  narrow,
  rise,
  glow,
}: {
  text: string;
  /** A quiet secondary line under the headline: what this mode does, in one breath. */
  subtitle?: string;
  display: DisplayFace;
  light: boolean;
  narrow: boolean;
  rise: object;
  glow?: string | null;
}) {
  const reduce = useReducedMotion();
  const shown = useScramble(text, reduce);
  const size = narrow ? narrowSize(display.size) : display.size;
  const ink = heroInk(light);
  // A balanced, serene line: tight enough for display type, open enough that two lines breathe.
  const line = Math.round(size * 1.1);
  return (
    <Animated.View style={[{ alignItems: "center", marginBottom: subtitle ? (narrow ? 12 : 16) : narrow ? 16 : 22, minHeight: line, paddingHorizontal: narrow ? 4 : 12 }, rise]}>
      {glow && WEB ? (
        <View
          pointerEvents="none"
          style={
            {
              position: "absolute",
              left: narrow ? -24 : -90,
              right: narrow ? -24 : -90,
              top: -34,
              bottom: -28,
              backgroundImage: `radial-gradient(closest-side, ${glow}, transparent)`,
            } as unknown as ViewStyle
          }
        />
      ) : null}
      <Text
        accessibilityRole="header"
        accessibilityLabel={text}
        style={{
          color: ink.color,
          fontFamily: display.family,
          fontStyle: display.italic ? "italic" : "normal",
          fontWeight: display.weight as "600",
          fontSize: size,
          lineHeight: line,
          letterSpacing: heroTracking(display, size),
          textAlign: "center",
          textShadowColor: ink.shadow,
          textShadowRadius: 30,
          textShadowOffset: { width: 0, height: 1 },
        }}
      >
        {shown}
      </Text>
      {subtitle ? (
        <Text
          numberOfLines={2}
          style={{
            marginTop: narrow ? 6 : 8,
            maxWidth: 480,
            color: ink.color,
            opacity: 0.7,
            fontSize: 13,
            lineHeight: 19,
            letterSpacing: -0.08,
            textAlign: "center",
            fontFamily: SANS,
          }}
        >
          {subtitle}
        </Text>
      ) : null}
    </Animated.View>
  );
}

// ── Mode capsule ──────────────────────────────────────────────────────────────────────────────

/**
 * The four modes in a thin glass track. A thicker glass pill sits behind the chosen one and springs
 * to the next (520/40, a breath of overshoot); the labels are the hero's ink, quieter when not chosen.
 */
export function ModeCapsule({ c, light, mode, narrow, onPick, rise }: { c: Colors; light: boolean; mode: Mode; narrow: boolean; onPick: (m: Mode) => void; rise: object }) {
  const t = useT();
  const reduce = useReducedMotion();
  const tab = tabOf(mode);
  const ink = heroInk(light).color;
  const [boxes, setBoxes] = useState<Partial<Record<Mode, { x: number; w: number }>>>({});
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const [placed, setPlaced] = useState(false);
  const box = boxes[tab];
  useEffect(() => {
    if (!box) return;
    if (!placed || reduce) {
      x.setValue(box.x);
      w.setValue(box.w);
      setPlaced(true);
      return;
    }
    const springs = Animated.parallel([
      Animated.spring(x, { toValue: box.x, ...SPRING.pill, useNativeDriver: false }),
      Animated.spring(w, { toValue: box.w, ...SPRING.pill, useNativeDriver: false }),
    ]);
    springs.start();
    return () => springs.stop();
    // The spring follows the chosen tab's box; `placed` only gates the first, instant placement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, box?.x, box?.w, reduce]);
  const fade = WEB && !reduce ? ({ transitionProperty: "opacity", transitionDuration: "200ms", transitionTimingFunction: EASE_FLUID } as unknown as ViewStyle) : null;
  return (
    <Animated.View
      accessibilityRole="tablist"
      style={[
        {
          alignSelf: "center",
          flexDirection: "row",
          alignItems: "center",
          gap: narrow ? 0 : 4,
          padding: 3,
          marginBottom: 16,
          borderRadius: 999,
          ...homeGlass(light, 0.46, 14, 1.4),
        } as ViewStyle,
        rise,
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            top: 3,
            left: 0,
            height: 30,
            borderRadius: 999,
            opacity: placed ? 1 : 0,
            // Liquid Glass 2.0: the chosen mode sits clearly above the track, lit along its top edge.
            ...homeGlass(light, 1, 20, 1.6, `${specularTop(light)}, ${ACTIVE_PILL_LIFT}`),
          } as ViewStyle,
          { width: w, transform: [{ translateX: x }] },
        ]}
      />
      {MODES.map((m) => {
        const on = m.key === tab;
        return (
          <Pressable
            key={m.key}
            accessibilityRole="tab"
            accessibilityLabel={`${t(m.label)}: ${t(m.hint)}`}
            accessibilityState={{ selected: on }} aria-selected={on}
            onPress={() => onPick(m.key)}
            onLayout={(e) => {
              const { x: bx, width } = e.nativeEvent.layout;
              setBoxes((b) => (b[m.key]?.x === bx && b[m.key]?.w === width ? b : { ...b, [m.key]: { x: bx, w: width } }));
            }}
            style={(st) => [
              {
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: 30,
                paddingHorizontal: narrow ? 10 : 13,
                borderRadius: 999,
                opacity: on || (st as Hover).hovered ? 1 : 0.74,
                transform: [{ scale: (st as Hover).pressed ? 0.97 : 1 }],
              } as ViewStyle,
              fade,
            ]}
          >
            <Icon name={m.icon} size={14} color={ink} />
            {/* Five tabs don't fit a phone: there the others keep their icon and the chosen one its name. */}
            {narrow && !on ? null : <Text style={{ color: ink, fontSize: 13, fontWeight: on ? "600" : "400", letterSpacing: -0.08, fontFamily: SANS }}>{t(m.label)}</Text>}
          </Pressable>
        );
      })}
    </Animated.View>
  );
}

// ── Why line ──────────────────────────────────────────────────────────────────────────────────

/** A piece of the why line: plain text, or a name set in the ink at 600. */
export type WhyPart = string | { b: string };
export type Why = { icon?: string; lead?: ReactNode; parts: WhyPart[]; link?: { label: string; onPress: () => void } };

/**
 * One quiet line under the composer that says what will happen: who Auto picks and why, who you
 * picked, how an arena or a council runs. A small glass pill; with nothing to say it fades up and
 * away, and its room stays, so nothing below it moves.
 */
export function WhyLine({ c, light, why, appearDelay }: { c: Colors; light: boolean; why: Why | null; appearDelay: number }) {
  const reduce = useReducedMotion();
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  // Held for the fade out, so the pill doesn't empty before it has gone.
  const last = useRef<Why | null>(why);
  if (why) last.current = why;
  const shown = last.current;
  // The first Home holds the line back until the pieces above it have risen.
  const [armed, setArmed] = useState(reduce || appearDelay <= 0);
  useEffect(() => {
    if (armed) return;
    const id = setTimeout(() => setArmed(true), appearDelay);
    return () => clearTimeout(id);
  }, [armed, appearDelay]);
  const visible = armed && !!why;
  const ease = WEB && !reduce ? ({ transitionProperty: "opacity, transform", transitionDuration: "300ms", transitionTimingFunction: EASE_FLUID } as unknown as ViewStyle) : null;
  return (
    <View style={{ marginTop: 12, minHeight: 26, alignItems: "center" }} accessibilityLiveRegion="polite">
      {shown ? (
        <View
          pointerEvents={visible ? "auto" : "none"}
          accessibilityElementsHidden={!visible}
          style={[
            {
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              maxWidth: "100%",
              paddingVertical: 5,
              paddingHorizontal: 12,
              borderRadius: 999,
              ...homeGlass(light, 0.62, 16, 1.4),
              opacity: visible ? 1 : 0,
              transform: [{ translateY: visible ? 0 : -3 }],
            } as ViewStyle,
            ease,
          ]}
        >
          {shown.lead ?? (shown.icon ? <Icon name={shown.icon} size={13} color={c.accent} /> : null)}
          <Text numberOfLines={2} style={{ flexShrink: 1, color: g.ink2, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
            {shown.parts.map((p, i) =>
              typeof p === "string" ? (
                p
              ) : (
                <Text key={i} style={{ color: g.ink, fontWeight: "600" }}>
                  {p.b}
                </Text>
              ),
            )}
          </Text>
          {shown.link ? (
            <Pressable accessibilityRole="button" onPress={shown.link.onPress} hitSlop={6} style={{ marginLeft: 1 }}>
              {(st) => (
                <Text
                  style={
                    {
                      color: (st as Hover).hovered ? g.ink : g.ink2,
                      fontSize: 12,
                      lineHeight: 16,
                      fontFamily: SANS,
                      textDecorationLine: "underline",
                      ...(WEB ? { textDecorationColor: (st as Hover).hovered ? "currentColor" : "rgba(127, 127, 135, 0.45)", textUnderlineOffset: 3 } : null),
                    } as object
                  }
                >
                  {shown.link!.label}
                </Text>
              )}
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Splits a translated sentence on `{token}` and sets `value` there in bold, for the why line. */
export function withBold(sentence: string, token: string, value: string): WhyPart[] {
  const at = sentence.indexOf(`{${token}}`);
  if (at < 0) return [sentence];
  return [sentence.slice(0, at), { b: value }, sentence.slice(at + token.length + 2)].filter((p) => typeof p !== "string" || p.length > 0);
}
