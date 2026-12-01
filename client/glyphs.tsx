/**
 * The state glyphs (1.14): thinking, running, waiting, compacting, to review, snoozed and failed,
 * each its own shape and motion, on one clock per look with a phase from the thread's id so no two
 * rows pulse in step. On web the loops are CSS animations (the compositor's work; the rules live in
 * web.ts, opted into with `data-faro-glyph`); on phones one native-driver clock per look drives
 * every glyph of that look. Calm and Reduced draw them still.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, Platform, Text, View, type ViewStyle } from "react-native";
import { faroAttention, type Phase } from "../shared/attention";
import { faroSettings } from "../shared/contracts";
import { Braille } from "./braille";
import {
  BREATH,
  COMPACT_FADE,
  COMPACT_SLIDE_A,
  COMPACT_SLIDE_B,
  PERIOD_MS,
  THINK_LIFT,
  THINK_OPACITY,
  THINK_STAGGER,
  effectiveMotion,
  glyphKind,
  phaseDelay,
  phaseOf,
  twoPeriods,
  type GlyphKind,
  type MotionLook,
  type Samples,
} from "./glyph-state";
import { alpha, type Colors } from "./tokens";
import { StatusSquare, dataAttr, useReducedMotion } from "./ui";
import { ensureMotionCss, liteEffects } from "./web";

const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;

/** The motion level that applies here: the Motion setting, lowered by the system's reduce-motion and light effects. */
export function useMotionLook(): MotionLook {
  const attention = useSettings(faroAttention);
  const host = useSettings(faroSettings);
  const reduce = useReducedMotion();
  const setting = attention.status === "ready" ? attention.values.motion : "full";
  const effects = host.status === "ready" ? host.values.effects : "auto";
  const lite = useMemo(() => liteEffects(effects), [effects]);
  return useMemo(() => effectiveMotion(setting, { reduce, lite }), [setting, reduce, lite]);
}

// ── One clock per look ────────────────────────────────────────────────────────────────────────

type Clock = { v: Animated.Value; users: number; loop: Animated.CompositeAnimation | null };
const clocks = new Map<number, Clock>();

function clockFor(ms: number): Clock {
  let clock = clocks.get(ms);
  if (!clock) {
    clock = { v: new Animated.Value(0), users: 0, loop: null };
    clocks.set(ms, clock);
  }
  return clock;
}

/** The shared 0-to-1 clock of a period, running while at least one glyph uses it (native only). */
function useClock(ms: number, on: boolean): Animated.Value | null {
  const clock = clockFor(ms);
  useEffect(() => {
    if (!on || WEB) return;
    const c = clockFor(ms);
    c.users++;
    if (c.users === 1) {
      c.loop = Animated.loop(Animated.timing(c.v, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER, isInteraction: false }), { resetBeforeIteration: true });
      c.loop.start();
    }
    return () => {
      c.users--;
      if (c.users === 0) {
        c.loop?.stop();
        c.loop = null;
        c.v.setValue(0);
      }
    };
  }, [ms, on]);
  return on && !WEB ? clock.v : null;
}

/** `samples` read at the clock plus this glyph's offset (0 up to 1): its own place in the shared period. */
function shifted(clock: Animated.Value, offset: number, samples: Samples) {
  const { inputRange, outputRange } = twoPeriods(samples);
  return Animated.add(clock, new Animated.Value(offset)).interpolate({ inputRange, outputRange });
}

/** A CSS delay put on a node that opted into the web loops. */
const delayed = (phase: number, ms: number, lag = 0) => ({ animationDelay: phaseDelay(phase, ms, lag) }) as unknown as ViewStyle;

// ── The seven looks ───────────────────────────────────────────────────────────────────────────

/** Three dots lift one after the other: it is thinking. */
function Think({ c, phase, loops }: { c: Colors; phase: number; loops: boolean }) {
  const clock = useClock(PERIOD_MS.think, loops);
  useEffect(() => {
    if (loops && WEB) ensureMotionCss();
  }, [loops]);
  const dots = useMemo(
    () =>
      [0, 1, 2].map((i) => {
        const offset = (((phase - i * THINK_STAGGER) % 1) + 1) % 1;
        return clock ? { opacity: shifted(clock, offset, THINK_OPACITY), lift: shifted(clock, offset, THINK_LIFT) } : null;
      }),
    [clock, phase],
  );
  return (
    <View style={{ width: 14, height: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 }}>
      {[0, 1, 2].map((i) => {
        const base = { width: 3, height: 3, borderRadius: 1.5, backgroundColor: c.accent } as const;
        const d = dots[i];
        if (d) return <Animated.View key={i} style={[base, { opacity: d.opacity, transform: [{ translateY: d.lift }] }]} />;
        if (loops && WEB) return <View key={i} ref={dataAttr("data-faro-glyph", "think")} style={[base, delayed(phase, PERIOD_MS.think, i * 0.16)]} />;
        return <View key={i} style={[base, { opacity: 0.75 }]} />;
      })}
    </View>
  );
}

/** Two bars close in on each other and part: it is compacting its context. */
function Compact({ c, phase, loops }: { c: Colors; phase: number; loops: boolean }) {
  const clock = useClock(PERIOD_MS.compact, loops);
  useEffect(() => {
    if (loops && WEB) ensureMotionCss();
  }, [loops]);
  const bars = useMemo(
    () => (clock ? [{ x: shifted(clock, phase, COMPACT_SLIDE_A), o: shifted(clock, phase, COMPACT_FADE) }, { x: shifted(clock, phase, COMPACT_SLIDE_B), o: shifted(clock, phase, COMPACT_FADE) }] : null),
    [clock, phase],
  );
  const base = { width: 2.5, height: 11, borderRadius: 2, backgroundColor: c.accent } as const;
  return (
    <View style={{ width: 14, height: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 }}>
      {[0, 1].map((i) => {
        const b = bars?.[i];
        if (b) return <Animated.View key={i} style={[base, { opacity: b.o, transform: [{ translateX: b.x }] }]} />;
        if (loops && WEB) return <View key={i} ref={dataAttr("data-faro-glyph", i ? "cmp-b" : "cmp-a")} style={[base, delayed(phase, PERIOD_MS.compact)]} />;
        return <View key={i} style={[base, { opacity: 0.75, transform: [{ translateX: i ? 1 : -1 }] }]} />;
      })}
    </View>
  );
}

/** The amber square that asks for you, its halo breathing. */
function Wait({ c, phase, loops }: { c: Colors; phase: number; loops: boolean }) {
  const clock = useClock(PERIOD_MS.wait, loops);
  useEffect(() => {
    if (loops && WEB) ensureMotionCss();
  }, [loops]);
  const breath = useMemo(() => (clock ? shifted(clock, phase, BREATH) : null), [clock, phase]);
  const halo = { position: "absolute", width: 15, height: 15, borderRadius: 4, backgroundColor: alpha(c.statusWarning, 0.28) } as const;
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      {breath ? <Animated.View style={[halo, { opacity: breath }]} /> : loops && WEB ? <View ref={dataAttr("data-faro-glyph", "wait")} style={[halo, delayed(phase, PERIOD_MS.wait)]} /> : null}
      <StatusSquare color={c.statusWarning} size={8} />
    </View>
  );
}

/** A finished thread you haven't read: a dot with a ring, which settles once if it has just arrived. */
function ToReview({ c, fresh, moves }: { c: Colors; fresh: boolean; moves: boolean }) {
  const v = useRef(new Animated.Value(0)).current;
  const settle = fresh && moves;
  useEffect(() => {
    if (!settle) return;
    if (WEB) {
      ensureMotionCss();
      return;
    }
    const anim = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1400, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER }), { iterations: 2 });
    anim.start();
    return () => anim.stop();
  }, [settle, v]);
  const ring = { position: "absolute", width: 13, height: 13, borderRadius: 6.5, borderWidth: 1.2, borderColor: alpha(c.accent, 0.55) } as const;
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      {settle && !WEB ? (
        <Animated.View style={[ring, { opacity: v.interpolate({ inputRange: [0, 0.45, 0.46, 1], outputRange: [1, 0, 0, 1] }), transform: [{ scale: v.interpolate({ inputRange: [0, 0.45, 0.46, 1], outputRange: [1, 1.7, 0.7, 1] }) }] }]} />
      ) : (
        <View ref={settle ? dataAttr("data-faro-glyph", "settle") : undefined} style={ring} />
      )}
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: c.foreground }} />
    </View>
  );
}

export type StateGlyphProps = {
  kind: Exclude<GlyphKind, "mark">;
  c: Colors;
  /** The thread's id: it sets where in its period this glyph starts. */
  seed: string;
  look: MotionLook;
  /** It just arrived (a finish): it settles once. */
  fresh?: boolean;
};

/** One glyph of the seven. A resting thread's maker mark isn't one: the row draws that itself. */
export function StateGlyph({ kind, c, seed, look, fresh = false }: StateGlyphProps) {
  const phase = useMemo(() => phaseOf(seed), [seed]);
  switch (kind) {
    case "think":
      return <Think c={c} phase={phase} loops={look.loops} />;
    case "compact":
      return <Compact c={c} phase={phase} loops={look.loops} />;
    case "run":
      return <Braille color={c.accent} size={13} still={!look.loops} />;
    case "wait":
      return <Wait c={c} phase={phase} loops={look.loops} />;
    case "bad":
      return <StatusSquare color={c.statusDanger} size={8} />;
    case "done":
      return <ToReview c={c} fresh={fresh} moves={look.moves} />;
    case "snoozed":
      return (
        <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
          <Icon name="Moon" size={11} color={alpha(c.foreground, 0.5)} />
        </View>
      );
  }
}

/** The glyph for a sidebar row's state and what its thread is doing, or null for a resting thread. */
export function glyphFor(row: Parameters<typeof glyphKind>[0], phase: Phase | null | undefined): Exclude<GlyphKind, "mark"> | null {
  const kind = glyphKind(row, phase);
  return kind === "mark" ? null : kind;
}

/** For the state legend in Settings: a glyph with its name. */
export function GlyphLegendItem({ kind, label, c, seed, look }: { kind: Exclude<GlyphKind, "mark">; label: string; c: Colors; seed: string; look: MotionLook }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 28, paddingLeft: 9, paddingRight: 11, borderRadius: 14, backgroundColor: alpha(c.foreground, 0.06) }}>
      <View style={{ width: 16, alignItems: "center" }}>
        <StateGlyph kind={kind} c={c} seed={seed} look={look} />
      </View>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{label}</Text>
    </View>
  );
}
