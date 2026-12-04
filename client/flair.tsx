/**
 * Small motion pieces for numbers, states and people (1.12.1), after transitions.dev, Kobra and
 * Bencho: digits that roll on a drum when a count changes, a state that swaps in from a blur, a
 * shake when something fails, a stack of the models at work that lifts under the pointer, and a
 * meter with the line where Faro starts to suggest something.
 *
 * Each one is still under reduced motion (Settings → Motion, or the system's). Only the skeleton
 * loops, and it holds still on Calm too.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { useTooltip } from "./motion";
import { ModelMark } from "./picker";
import { SANS, alpha, modelLabel, springCss, type Colors } from "./tokens";
import { cssMotion, useReducedMotion, useStillLoops } from "./ui/motion-store";

const WEB = Platform.OS === "web";
const NATIVE = !WEB;
const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
/** Web-only style keys (transitions, filters) that React Native's types don't name. */
const webStyle = (s: Record<string, unknown>): ViewStyle => (WEB ? (s as ViewStyle) : {});

// ── Rolling digits ────────────────────────────────────────────────────────────────────────────

/**
 * The drum's spring (stiffness 240, damping 19), as a CSS transition on the web: the browser rolls
 * the digit with no JavaScript per frame, and a second change mid-roll carries on from where it is.
 */
const ROLL = springCss(240, 19, 0.9);
const ROLL_WEB = webStyle({ transitionProperty: "transform", transitionDuration: `${ROLL.ms}ms`, transitionTimingFunction: ROLL.easing });

const Digit = memo(function Digit({ d, lh, style }: { d: number; lh: number; style: TextStyle }) {
  const y = useRef(new Animated.Value(-d * lh)).current;
  const reduce = useReducedMotion();
  useEffect(() => {
    if (reduce || WEB) {
      y.setValue(-d * lh);
      return;
    }
    const a = Animated.spring(y, { toValue: -d * lh, stiffness: 240, damping: 19, mass: 0.9, useNativeDriver: NATIVE });
    a.start();
    return () => a.stop();
  }, [d, lh, reduce, y]);
  return (
    <View style={{ height: lh, overflow: "hidden" }}>
      <Animated.View style={[{ transform: [{ translateY: y }] }, reduce ? null : ROLL_WEB]}>
        {DIGITS.map((n) => (
          <Text key={n} selectable={false} style={[style, { height: lh, lineHeight: lh }]}>
            {n}
          </Text>
        ))}
      </Animated.View>
    </View>
  );
});

/**
 * A number whose digits roll to their new value with a little bounce ("3 of 7" → "4 of 7"), any
 * other character drawn as it is. Reduced motion draws plain text. Digits are keyed from the right,
 * so a number that gains a digit keeps its units rolling in place.
 */
export function RollNumber({ value, size, color, weight = "600", family = SANS, style }: { value: string | number; size: number; color: string; weight?: TextStyle["fontWeight"]; family?: string; style?: TextStyle }) {
  const text = String(value);
  const lh = Math.round(size * 1.28);
  const base: TextStyle = { color, fontSize: size, fontWeight: weight, fontFamily: family, fontVariant: ["tabular-nums"], ...style };
  const reduce = useReducedMotion();
  if (reduce) return <Text style={[base, { lineHeight: lh }]}>{text}</Text>;
  const chars = [...text];
  return (
    <View accessible accessibilityRole="text" accessibilityLabel={text} style={{ flexDirection: "row", alignItems: "center", height: lh }}>
      {chars.map((ch, i) => {
        const key = chars.length - i;
        return /\d/.test(ch) ? (
          <View key={`d${key}`} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Digit d={Number(ch)} lh={lh} style={base} />
          </View>
        ) : (
          <Text key={`s${key}${ch}`} importantForAccessibility="no" style={[base, { lineHeight: lh }]}>
            {ch}
          </Text>
        );
      })}
    </View>
  );
}

/** Where the number goes in a translated line: `t("{n} need you", { n: SLOT })`. */
export const SLOT = "\u2063";

/**
 * A translated line with one rolling number in it, split where `SLOT` stands, so the words stay in
 * the order the language puts them ("{n} need you", "te necesitan {n}").
 */
export function RollLine({ text, n, size, color, numberColor, weight = "400", numberWeight = "600" }: { text: string; n: number | string; size: number; color: string; numberColor?: string; weight?: TextStyle["fontWeight"]; numberWeight?: TextStyle["fontWeight"] }) {
  const at = text.indexOf(SLOT);
  const before = (at < 0 ? text : text.slice(0, at)).replace(/ $/, " ");
  // A space at the edge of a one-line Text is dropped on web: keep it as a no-break space.
  const after = (at < 0 ? "" : text.slice(at + SLOT.length)).replace(/^ /, " ");
  const base: TextStyle = { color, fontSize: size, fontWeight: weight, fontFamily: SANS, lineHeight: Math.round(size * 1.28) };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}>
      {before ? <Text style={base}>{before}</Text> : null}
      {at >= 0 ? <RollNumber value={n} size={size} weight={numberWeight} color={numberColor ?? color} /> : null}
      {after ? <Text numberOfLines={1} style={[base, { flexShrink: 1 }]}>{after}</Text> : null}
    </View>
  );
}

// ── A state that swaps in ─────────────────────────────────────────────────────────────────────

/**
 * Its children rise in from a blur each time `k` changes: a state tag that turns from Building to
 * Checking, a status line with new words. The first render shows at once.
 */
export function SwapIn({ k, children, style, rise = 6 }: { k: string; children: ReactNode; style?: ViewStyle; rise?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(1)).current;
  const seen = useRef(k);
  useEffect(() => {
    if (seen.current === k) return;
    seen.current = k;
    if (reduce) return;
    v.setValue(0);
    const a = Animated.spring(v, { toValue: 1, stiffness: 300, damping: 26, mass: 1, useNativeDriver: NATIVE });
    a.start();
    return () => a.stop();
  }, [k, reduce, v]);
  const blur = WEB ? { filter: v.interpolate({ inputRange: [0, 1], outputRange: ["blur(5px)", "blur(0px)"], extrapolate: "clamp" }) } : null;
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: v.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 1, 1], extrapolate: "clamp" }),
          transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }) }, { scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }],
        },
        blur as ViewStyle | null,
      ]}
    >
      {children}
    </Animated.View>
  );
}

// ── A shake when it fails ─────────────────────────────────────────────────────────────────────

/** Shakes its children once, side to side, when `k` changes while `on` (a check that just failed). */
export function Shake({ k, on, children, style }: { k: string; on: boolean; children: ReactNode; style?: ViewStyle }) {
  const reduce = useReducedMotion();
  const x = useRef(new Animated.Value(0)).current;
  const seen = useRef(k);
  useEffect(() => {
    if (seen.current === k) return;
    seen.current = k;
    if (!on || reduce) return;
    const ease = Easing.bezier(0.36, 0.07, 0.19, 0.97);
    const a = Animated.sequence([-7, 6, -5, 4, -2, 0].map((to) => Animated.timing(x, { toValue: to, duration: 58, easing: ease, useNativeDriver: NATIVE })));
    a.start();
    return () => a.stop();
  }, [k, on, reduce, x]);
  return <Animated.View style={[style, { transform: [{ translateX: x }] }]}>{children}</Animated.View>;
}

// ── The models at work ────────────────────────────────────────────────────────────────────────

type Person = { vendor: string | null; model: string | null };

function StackItem({ c, m, d, i, n, hover, setHover }: { c: Colors; m: Person; d: number; i: number; n: number; hover: number | null; setHover: (f: (h: number | null) => number | null) => void }) {
  const name = modelLabel((m.model ?? "").split("/")[0] ?? "", m.model ?? "") || m.vendor || "";
  const tip = useTooltip(c, name);
  const dist = hover === null ? null : Math.abs(hover - i);
  const lift = dist === null ? 0 : dist === 0 ? -4 : dist === 1 ? -1.5 : 0;
  return (
    <Pressable
      {...tip}
      accessibilityLabel={name}
      onHoverIn={() => setHover(() => i)}
      onHoverOut={() => setHover((h) => (h === i ? null : h))}
      style={[
        {
          width: d,
          height: d,
          borderRadius: d / 2,
          marginLeft: i ? -Math.round(d * 0.3) : 0,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: c.surface2,
          borderWidth: 1.5,
          borderColor: c.surface1,
          zIndex: hover === i ? n + 1 : n - i,
          transform: [{ translateY: lift }, { scale: dist === 0 ? 1.08 : 1 }],
        },
        webStyle({ transitionProperty: "transform", transitionDuration: "260ms", transitionTimingFunction: "cubic-bezier(.34,1.56,.64,1)" }),
      ]}
    >
      <ModelMark c={c} vendor={m.vendor} model={m.model} size={Math.round(d * 0.5)} />
    </Pressable>
  );
}

/**
 * The models on a piece of work as overlapping marks: the one under the pointer lifts, its
 * neighbours a little (a fall-off, not a jump), with its name as a tooltip. One mark per model.
 */
export function ModelStack({ c, models, size = 22, max = 4 }: { c: Colors; models: ReadonlyArray<Person>; size?: number; max?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const seen = new Set<string>();
  const list = models.filter((m) => {
    const key = m.model ?? m.vendor ?? "";
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!list.length) return null;
  const shown = list.slice(0, max);
  const more = list.length - shown.length;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingTop: 2 }}>
      {shown.map((m, i) => (
        <StackItem key={m.model ?? m.vendor ?? i} c={c} m={m} d={size} i={i} n={shown.length} hover={hover} setHover={setHover} />
      ))}
      {more > 0 ? (
        <View style={{ marginLeft: -Math.round(size * 0.3), height: size, minWidth: size, paddingHorizontal: 4, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2, borderWidth: 1.5, borderColor: c.surface1 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 10, fontWeight: "600", fontFamily: SANS }}>{`+${more}`}</Text>
        </View>
      ) : null}
    </View>
  );
}

// ── A meter with a line on it ─────────────────────────────────────────────────────────────────

/**
 * A share as a bar that fills with a spring, its colour stepping from calm to warning to danger,
 * with a thin tick where Faro starts to suggest something (Restart fresh at 60% of the context).
 */
export function Meter({ c, share, mark, width = 110, warn = 0.6, danger = 0.85 }: { c: Colors; share: number; mark?: number; width?: number; warn?: number; danger?: number }) {
  const pct = Math.max(0, Math.min(1, share));
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? pct : 0)).current;
  useEffect(() => {
    if (reduce) {
      v.setValue(pct);
      return;
    }
    const a = Animated.spring(v, { toValue: pct, stiffness: 120, damping: 18, mass: 1, useNativeDriver: NATIVE });
    a.start();
    return () => a.stop();
  }, [pct, reduce, v]);
  const tone = pct >= danger ? c.statusDanger : pct >= warn ? c.statusWarning : c.accent;
  return (
    <View style={{ width, height: 6, borderRadius: 3, backgroundColor: alpha(c.foreground, 0.09), overflow: "hidden" }}>
      <Animated.View
        style={[
          { position: "absolute", left: 0, top: 0, bottom: 0, width: "100%", borderRadius: 3, backgroundColor: tone, transform: [{ scaleX: v }] },
          { transformOrigin: "left" } as ViewStyle,
          webStyle({ transitionProperty: "background-color", transitionDuration: "400ms", backgroundImage: `linear-gradient(90deg, ${alpha(tone, 0.55)}, ${tone})` }),
        ]}
      />
      {mark != null ? <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: Math.round(width * mark) - 1, width: 2, backgroundColor: c.surface1, opacity: 0.9 }} /> : null}
    </View>
  );
}

/** A small icon that pops in with a turn when it first shows (a step that just merged). */
export function PopIcon({ name, size, color, k }: { name: string; size: number; color: string; k: string }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(1)).current;
  const seen = useRef(k);
  useEffect(() => {
    if (seen.current === k) return;
    seen.current = k;
    if (reduce) return;
    v.setValue(0);
    const a = Animated.spring(v, { toValue: 1, stiffness: 380, damping: 14, mass: 0.8, useNativeDriver: NATIVE });
    a.start();
    return () => a.stop();
  }, [k, reduce, v]);
  return (
    <Animated.View style={{ opacity: v.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1], extrapolate: "clamp" }), transform: [{ scale: v }, { rotate: v.interpolate({ inputRange: [0, 1], outputRange: ["-40deg", "0deg"] }) }] }}>
      <Icon name={name} size={size} color={color} />
    </Animated.View>
  );
}

// ── Skeleton ──────────────────────────────────────────────────────────────────────────────────

/** How wide each placeholder bar is, row by row, so the rows don't read as one block. */
const WIDTHS = [64, 46, 72, 54, 38, 66, 50, 58];

/**
 * Opacity over one loop for a row whose crest passes at `phase` (0 to 0.5): 1 at the crest, 0.45
 * half a loop later. Shifted per row, the light runs down the list like a wave.
 */
function wave(v: Animated.Value, phase: number) {
  const low = 0.45;
  const at0 = 1 - (1 - low) * (phase / 0.5);
  return v.interpolate({ inputRange: [0, phase, phase + 0.5, 1], outputRange: [at0, 1, low, at0] });
}

/** The skeleton's light: one pass down the rows, in ms. */
const SK_MS = 1500;

/**
 * Rows shaped like what is coming while it loads: a file list (a status, a path, a diff count, a
 * box to tick) or lines of code. A light runs down them, in CSS on the web (no work per frame); with
 * Motion on Calm or reduced motion they hold still. Wrap what replaces them in Enter so it fades in
 * where they were.
 */
export function Skeleton({ c, rows = 4, kind = "files", label }: { c: Colors; rows?: number; kind?: "files" | "lines"; label?: string }) {
  const still = useStillLoops();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still || WEB) {
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: SK_MS, easing: Easing.linear, useNativeDriver: NATIVE }));
    loop.start();
    return () => loop.stop();
  }, [still, v]);
  const bar = alpha(c.foreground, 0.09);
  const faint = alpha(c.foreground, 0.06);
  const pill = (w: number | `${number}%`, h: number, color = bar) => <View style={{ width: w, height: h, borderRadius: h / 2, backgroundColor: color }} />;
  const row = (i: number, style: ViewStyle, children: ReactNode) => {
    const phase = (i * 0.11) % 0.5;
    if (WEB) {
      return (
        <View key={i} ref={cssMotion("data-faro-sk", !still, { "--faro-delay": `${Math.round((phase - 1) * SK_MS)}ms` })} style={[style, { opacity: still ? 0.8 : 1 }]}>
          {children}
        </View>
      );
    }
    return (
      <Animated.View key={i} style={[style, { opacity: still ? 0.8 : wave(v, phase) }]}>
        {children}
      </Animated.View>
    );
  };
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label ?? "Loading"} style={{ gap: kind === "files" ? 2 : 1 }}>
      {Array.from({ length: rows }, (_, i) => {
        const w = WIDTHS[i % WIDTHS.length]!;
        return kind === "files"
          ? row(
              i,
              { flexDirection: "row", alignItems: "center", gap: 8, height: 30, paddingLeft: 8, paddingRight: 8 },
              <>
                <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: bar }} />
                <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>
                  {pill(`${Math.round(w * 0.42)}%`, 8, faint)}
                  {pill(`${Math.round(w * 0.38)}%`, 8)}
                </View>
                <View style={{ flexDirection: "row", gap: 4 }}>
                  {pill(16 + (i % 3) * 4, 7)}
                  {pill(12 + ((i + 1) % 3) * 3, 7, faint)}
                </View>
                <View style={{ width: 13, height: 13, borderRadius: 4, borderWidth: 1.5, borderColor: bar, marginLeft: 4 }} />
              </>,
            )
          : row(
              i,
              { flexDirection: "row", alignItems: "center", gap: 10, height: 17, paddingHorizontal: 4 },
              <>
                {pill(14, 6, faint)}
                <View style={{ width: i % 4 === 1 ? 14 : 0 }} />
                {pill(`${w}%`, 7)}
              </>,
            );
      })}
    </View>
  );
}
