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

/**
 * 1.25 feature glyphs: crisp, geometric strokes on a 24-unit grid (whole and half units only, so
 * every line lands on the pixel grid at 12, 16 and 24 px). Web draws them as inline SVG; native,
 * which has no SVG here, falls back to the nearest Lucide icon so it is never an emoji or a bitmap.
 */
export type FeatureGlyphKind = "swimlane" | "orchestrate" | "interrogate" | "blast" | "verify" | "router";

export const FEATURE_GLYPHS: Readonly<Record<FeatureGlyphKind, { paths: readonly string[]; dots?: ReadonlyArray<readonly [number, number]>; fallback: string }>> = {
  // Three lanes of bars, staggered like a Gantt: the batch wait and its swimlane.
  swimlane: { paths: ["M4 6h9", "M8 12h12", "M6 18h7", "M3 3v18"], fallback: "Layers" },
  // Three layers: one lead, two sub-leads, four workers, joined by straight ties.
  orchestrate: { paths: ["M12 6.6V10", "M7 10h10", "M7 10v2.9", "M17 10v2.9", "M7 16l-2 2", "M7 16l2 2", "M17 16l-2 2", "M17 16l2 2"], dots: [[12, 5], [7, 14.5], [17, 14.5], [5, 19.5], [9, 19.5], [15, 19.5], [19, 19.5]], fallback: "Workflow" },
  // A lens over a crossed mark: two adversaries trying to break the diff.
  interrogate: { paths: ["M10.5 4.5a6 6 0 1 0 0 12a6 6 0 1 0 0-12z", "M15 15l5 5", "M8.5 8.5l4 4", "M12.5 8.5l-4 4"], fallback: "SearchCheck" },
  // A shield holding five proof rungs (L1–L5) inside a ring of the radius.
  blast: { paths: ["M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5c-4-1.7-7-5-7-9.5V6z", "M9 9.5h6", "M9 12.5h6", "M10 15.5h4"], fallback: "ShieldCheck" },
  // A play triangle that ends in a check: launch, drive, evidence.
  verify: { paths: ["M5 4.5v15l7-4.5", "M5 4.5l11 7", "M13.5 17.5l2.5 2.5l4.5-5"], fallback: "ListChecks" },
  // Three rungs rising in quality, one path choosing between them.
  router: { paths: ["M4 18h4", "M10 13h4", "M16 8h4", "M6 18l6-5l6-5", "M18 8V4"], dots: [[18, 4]], fallback: "Route" },
};

/** One feature glyph in `color`, `size` px square. */
export function FeatureGlyph({ kind, color, size = 14, weight = 1.6 }: { kind: FeatureGlyphKind; color: string; size?: number; weight?: number }) {
  const g = FEATURE_GLYPHS[kind];
  if (!WEB) return <Icon name={g.fallback} size={size} color={color} />;
  return createElement(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: color,
      strokeWidth: weight,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      shapeRendering: "geometricPrecision",
      "aria-hidden": true,
      "data-faro-glyph-kind": kind,
      style: { display: "block", flexShrink: 0 },
    },
    ...g.paths.map((d, i) => createElement("path", { key: `p${i}`, d })),
    ...(g.dots ?? []).map(([cx, cy], i) => createElement("circle", { key: `d${i}`, cx, cy, r: 1.6, fill: color, stroke: "none" })),
  );
}
