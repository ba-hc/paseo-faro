import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Text, View, type ViewStyle } from "react-native";
import { alpha, isLight, neutral, type Colors } from "../tokens";
import { NATIVE_DRIVER, WEB, useReducedMotion } from "./motion-store";

const GLIDE_EASE = "cubic-bezier(0.33, 1, 0.68, 1)";

/** A thin progress bar whose fill glides to each new value. */
export function Progress({ c, value, color }: { c: Colors; value: number; color?: string }) {
  const pct = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: neutral(isLight(c.surface0)).line, overflow: "hidden" }}>
      <GlideFill to={pct} style={{ height: 4, borderRadius: 2, backgroundColor: color ?? c.accent }} />
    </View>
  );
}

/** A bar's fill that glides to `to` (0 to 1): full width, scaled from the left edge. */
export function GlideFill({ to, ms = 420, style }: { to: number; ms?: number; style?: ViewStyle | Array<ViewStyle | null | false | undefined> }) {
  const reduce = useReducedMotion();
  const v = useGlide(to, ms, !WEB);
  if (WEB) {
    const glide = reduce ? null : ({ transitionProperty: "transform", transitionDuration: `${ms}ms`, transitionTimingFunction: GLIDE_EASE } as unknown as ViewStyle);
    return <View style={[{ width: "100%", transform: [{ scaleX: to }], transformOrigin: "left" } as ViewStyle, glide, style]} />;
  }
  return <Animated.View style={[glideFill(v), style]} />;
}

/** The fill of a bar driven by `useGlide`: full width, scaled from the left edge. */
export function glideFill(v: Animated.Value): Animated.WithAnimatedObject<ViewStyle> {
  return { width: "100%", transform: [{ scaleX: v }], transformOrigin: "left" } as Animated.WithAnimatedObject<ViewStyle>;
}

/** An animated value that eases to `target` whenever it changes (instantly with reduced motion). */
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

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

type ClockEntry = { now: number; subs: Set<(now: number) => void>; id: ReturnType<typeof setInterval> | null };
const clocks: Map<number, ClockEntry> =
  ((globalThis as Record<string, unknown>).__faro_clocks__ as Map<number, ClockEntry> | undefined) ??
  ((globalThis as Record<string, unknown>).__faro_clocks__ = new Map());

function subscribeClock(period: number, fn: (now: number) => void): () => void {
  let entry = clocks.get(period);
  if (!entry) {
    entry = { now: Date.now(), subs: new Set(), id: null };
    clocks.set(period, entry);
  }
  const active = entry;
  active.subs.add(fn);
  if (!active.id) {
    active.id = setInterval(() => {
      active.now = Date.now();
      for (const sub of active.subs) sub(active.now);
    }, period);
    (active.id as { unref?: () => void }).unref?.();
  }
  return () => {
    active.subs.delete(fn);
    if (active.subs.size === 0 && active.id) {
      clearInterval(active.id);
      active.id = null;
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

/** The tone for a share left of a quota: the theme's red under 15%, amber under 35%, else `ok`. */
export function quotaTone(c: Colors, left: number, ok: string): string {
  return left < 0.15 ? c.statusDanger : left < 0.35 ? c.statusWarning : ok;
}

/** A ring gauge, like the battery widget's: `value` (0 to 1) of the ring lit in `color` over a faint track. */
export function Ring({ c, value, color, size = 16, stroke = 2.5 }: { c: Colors; value: number; color: string; size?: number; stroke?: number }) {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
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

/** A two-tap confirm for actions that are hard to undo: the first tap arms, the second acts. */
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
