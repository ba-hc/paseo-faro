import { Icon } from "@getpaseo/plugin/client/ui";
import { createElement, useEffect, useRef, useState } from "react";
import { Animated, Easing, Text, View } from "react-native";
import { CREW, alpha, isStepped, markFor, seedHash, type Colors } from "../tokens";
import { PIXEL_MS, PIXEL_ORDER, ensureMotionCss } from "../web";
import { edge } from "./glass";
import { NATIVE_DRIVER, WEB, dataMark, playOnce, useReducedMotion, useStillLoops } from "./motion-store";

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
      {live ? WEB ? <View ref={dataMark("data-faro-pulse", !reduce)} style={halo} /> : <Animated.View style={[halo, { opacity: v }]} /> : null}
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

/** A small dot that breathes: the step a plan is on. */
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
  if (WEB) return <View ref={dataMark("data-faro-pulse", !reduce)} style={dot} />;
  return (
    <Animated.View
      style={[dot, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }]}
    />
  );
}

const SHAPES = [
  ["01010", "11111", "10101", "01010"],
  ["10001", "01110", "11011", "10101"],
  ["01110", "10101", "11111", "10101"],
  ["11111", "10101", "11111", "01010"],
  ["00100", "01110", "10101", "11011"],
  ["10101", "11111", "01110", "10001"],
] as const;

const glyphPaths = new Map<readonly string[], string>();
function glyphPath(shape: readonly string[]): string {
  let d = glyphPaths.get(shape);
  if (d) return d;
  d = shape
    .flatMap((row, r) => row.split("").map((bit, c) => (bit === "1" ? `M${c} ${r}h1v1h-1z` : "")).filter(Boolean))
    .join("");
  glyphPaths.set(shape, d);
  return d;
}

export function Glyph({ seed, size = 20, dim = false }: { seed: string; size?: number; dim?: boolean }) {
  const h = seedHash(seed);
  const color = CREW[h % CREW.length]!;
  const shape = SHAPES[(h >>> 8) % SHAPES.length]!;
  const px = Math.max(1.5, Math.round(size * 0.11 * 2) / 2);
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
    return (
      <View style={{ width: size * 3 + 2, flexDirection: "row", flexWrap: "wrap", gap: 1 }}>
        {cells.map((cell) => (
          <View
            key={cell}
            ref={dataMark("data-faro-px", !reduce, String(cell))}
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

/** A tiny square status chip: needs you, failed or ready to review. */
export function StatusSquare({ color, size = 7 }: { color: string; size?: number }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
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
