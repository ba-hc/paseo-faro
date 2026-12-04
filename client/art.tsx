/**
 * Faro's small drawings: each vendor's own mark, Faro's logo, the ASCII lighthouse and the line
 * art of the empty states. The marks and the logo are inline SVG drawn by Paseo's Icon, so phones
 * get them too (the strings live in logos.ts). The lighthouse is text, the same everywhere (its
 * frames live in lighthouse.ts). The line art is vectors on web; native shows an icon.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { Fragment, createElement, useEffect, useId, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { ASCII_CYCLE, ASCII_FRAME_MS, lighthouseFrame } from "./lighthouse";
import { faroLogoSvg, markOf, markSvg } from "./logos";
import { R, SANS, T, alpha, isLight, type Colors, type Hover, accentInk } from "./tokens";
import { edge, useEase, useReducedMotion } from "./ui";
import { ensureMotionCss, pageAsleep } from "./web";

const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;

type Shape = { tag: "path" | "circle" | "line" | "rect" | "polygon"; attrs: Record<string, string | number> };

function svg(size: number, view: number, shapes: readonly Shape[], paint: Record<string, string | number>): ReactNode {
  return createElement(
    "svg",
    { width: size, height: size, viewBox: `0 0 ${view} ${view}`, fill: "none", "aria-hidden": true, ...paint },
    ...shapes.map((s, i) => createElement(s.tag, { key: i, ...s.attrs })),
  );
}

/** A React id safe inside an SVG id: React 19's carry characters an SVG `url(#…)` can trip on. */
function useSvgId(): string {
  return useId().replace(/[^A-Za-z0-9]/g, "");
}

// ── Vendor marks ──────────────────────────────────────────────────────────────────────────────

/**
 * Whether there is a mark for this vendor (a router vendor, a provider id or a maker's name). A
 * gateway's model id can name its maker: "opencode" with "kimi-k3" has Kimi's mark.
 */
export const hasVendorMark = (vendor: string | null | undefined, model?: string | null): boolean => markOf(vendor, model) !== null;

/**
 * The vendor's own mark, or null when there is none (the caller shows its letter). Marks in one
 * colour take `color`; the others keep their own colours, unless `solid` asks for them in `color`
 * too, as on a tile of the vendor's colour.
 */
export function VendorMark({ vendor, model, size, color, solid = false }: { vendor: string; model?: string | null; size: number; color: string; solid?: boolean }) {
  const uid = useSvgId();
  const id = markOf(vendor, model);
  const icon = useMemo(() => (id ? { svg: markSvg(id, { color, size, uid, solid }) } : null), [id, color, size, uid, solid]);
  if (!icon) return null;
  return (
    <View pointerEvents="none" style={{ width: size, height: size }}>
      <Icon icon={icon} size={size} color={color} />
    </View>
  );
}

// ── Faro's logo ───────────────────────────────────────────────────────────────────────────────

/** The prototype's breath: down to .45 and .78 wide and back, 3.2s a cycle, on its ease. */
const BEAM_EASE = Easing.bezier(0.32, 0.72, 0, 1);
const BEAM_HALF_MS = 1600;
/** On web the beam breathes in CSS (web.ts, `faro-logo`): Animated would run it frame by frame in JavaScript. */
const LOGO_ATTR = "data-faro-logo";
const SETTLE_MS = 400;

type BeamNode = {
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  hasAttribute(k: string): boolean;
  animate?: (frames: Array<Record<string, string>>, opts: { duration: number; easing: string }) => unknown;
};
type StyleRead = (el: unknown) => { opacity: string; transform: string };

/** Web: the beam breathes while `pulse`; when work ends it eases back from where it was. */
function breatheWeb(node: BeamNode | null, pulse: boolean, reduce: boolean): void {
  if (!node?.setAttribute) return;
  if (pulse) {
    ensureMotionCss();
    node.setAttribute(LOGO_ATTR, "");
    return;
  }
  if (!node.hasAttribute(LOGO_ATTR)) return;
  const read = (globalThis as { getComputedStyle?: StyleRead }).getComputedStyle;
  const from = read ? read(node) : null;
  const at = from ? { opacity: from.opacity, transform: from.transform } : null;
  node.removeAttribute(LOGO_ATTR);
  if (reduce || !at || !node.animate) return;
  node.animate([at, { opacity: "1", transform: "none" }], { duration: SETTLE_MS, easing: "cubic-bezier(0.33, 1, 0.68, 1)" });
}

/**
 * Faro's logo: a dark rounded square, a beam of light both ways and the lamp. While `busy` the
 * beam breathes, dimming and narrowing; it holds still when the system asks for less motion. The
 * drawing changes at 20 and 30px so the lamp and beam stay legible small (logos.ts). It is drawn
 * as three stacked Icons so only the beam moves, the same on web and phones.
 */
export function FaroLogo({ size = 22, busy = false }: { size?: number; busy?: boolean }) {
  const reduce = useReducedMotion();
  const uid = useSvgId();
  const layers = useMemo(
    () => ({ tile: { svg: faroLogoSvg(size, "tile", uid) }, beam: { svg: faroLogoSvg(size, "beam", uid) }, lamp: { svg: faroLogoSvg(size, "lamp", uid) } }),
    [size, uid],
  );
  const v = useRef(new Animated.Value(0)).current;
  const beamStyle = useMemo(
    () => ({
      opacity: v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] }),
      transform: [{ scaleX: v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.78] }) }],
    }),
    [v],
  );
  const pulse = busy && !reduce;
  const beam = useRef<BeamNode | null>(null);
  useEffect(() => {
    if (WEB) {
      breatheWeb(beam.current, pulse, reduce);
      return;
    }
    if (!pulse) {
      if (reduce) {
        v.setValue(0);
        return;
      }
      // Work done: the beam eases back to full rather than snapping.
      const settle = Animated.timing(v, { toValue: 0, duration: SETTLE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: NATIVE_DRIVER });
      settle.start();
      return () => settle.stop();
    }
    const half = (toValue: number) => Animated.timing(v, { toValue, duration: BEAM_HALF_MS, easing: BEAM_EASE, useNativeDriver: NATIVE_DRIVER });
    const loop = Animated.loop(Animated.sequence([half(1), half(0)]));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduce, v]);
  const layer: ViewStyle = { position: "absolute", top: 0, left: 0, width: size, height: size };
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Faro"
      style={[{ width: size, height: size, borderRadius: size * 0.235 }, edge("0 1px 2px rgba(0, 0, 0, 0.22)")]}
    >
      <View pointerEvents="none" style={layer}>
        <Icon icon={layers.tile} size={size} />
      </View>
      {WEB ? (
        <View ref={beam as never} pointerEvents="none" style={layer}>
          <Icon icon={layers.beam} size={size} />
        </View>
      ) : (
        <Animated.View pointerEvents="none" style={[layer, beamStyle]}>
          <Icon icon={layers.beam} size={size} />
        </Animated.View>
      )}
      <View pointerEvents="none" style={layer}>
        <Icon icon={layers.lamp} size={size} />
      </View>
    </View>
  );
}

// ── The ASCII lighthouse ──────────────────────────────────────────────────────────────────────

/**
 * The prototype's Cascadia Mono, then faces that also draw the shade blocks (▓ ░) at the same
 * width, so the tower stays straight. Phones take one family name: Menlo, or Android's monospace.
 */
const ASCII_FONT = Platform.select({ ios: "Menlo", android: "monospace", default: "'Cascadia Mono', Consolas, Menlo, ui-monospace, monospace" });

type Source = { get: () => number; subscribe: (fn: () => void) => () => void };

/** One clock for every lighthouse on screen: they turn together, on one timer that runs only while one shows. */
const beacon: Source = (() => {
  let frame = 0;
  let id: ReturnType<typeof setInterval> | null = null;
  const subs = new Set<() => void>();
  return {
    get: () => frame,
    subscribe(fn) {
      subs.add(fn);
      if (!id) {
        id = setInterval(() => {
          // Nobody looking (web.ts): the beam holds where it is.
          if (WEB && pageAsleep()) return;
          frame = (frame + 1) % ASCII_CYCLE;
          for (const s of subs) s();
        }, ASCII_FRAME_MS);
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0 && id) {
          clearInterval(id);
          id = null;
        }
      };
    },
  };
})();

/** The held frame: the beam out to the right, as the prototype draws it before it turns. */
const STILL_BEACON: Source = { get: () => 0, subscribe: () => () => undefined };

/**
 * Faro's lighthouse in characters, for empty states: in faint ink, its beam in the accent turning
 * a quarter every 420ms while the sea moves under it. It holds its first frame with reduced motion
 * or where the caller asks (light effects). `small` is the 7.5px one for a footer, set left; the
 * caller gives it room around it (the prototype's 18px above, 12px below).
 */
export function AsciiLighthouse({ c, caption, small = false, still = false }: { c: Colors; caption?: string; small?: boolean; still?: boolean }) {
  const reduce = useReducedMotion();
  const source = reduce || still ? STILL_BEACON : beacon;
  const n = useSyncExternalStore(source.subscribe, source.get, source.get);
  const size = small ? 7.5 : 11;
  const art: TextStyle = {
    color: alpha(c.foreground, 0.24),
    fontFamily: ASCII_FONT,
    fontSize: size,
    lineHeight: small ? 8.25 : 12.3,
    includeFontPadding: false,
    ...(WEB ? ({ whiteSpace: "pre", userSelect: "none" } as unknown as TextStyle) : null),
  };
  return (
    <View style={{ alignItems: small ? "flex-start" : "center", gap: 10, opacity: small ? 0.8 : 1 }}>
      <Text accessibilityElementsHidden importantForAccessibility="no" selectable={false} style={art}>
        {lighthouseFrame(n).map((line, i) => (
          <Fragment key={i}>
            {i > 0 ? "\n" : null}
            {line.map((run, j) =>
              run.beam ? (
                <Text key={j} style={{ color: accentInk(c) }}>
                  {run.text}
                </Text>
              ) : (
                <Fragment key={j}>{run.text}</Fragment>
              ),
            )}
          </Fragment>
        ))}
      </Text>
      {caption ? <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontFamily: SANS, textAlign: "center" }}>{caption}</Text> : null}
    </View>
  );
}

// ── Empty states ──────────────────────────────────────────────────────────────────────────────

export type EmptyArt = "lighthouse" | "radar" | "compass";

const ART: Record<EmptyArt, Shape[]> = {
  // A lighthouse on a calm sea, its beam both ways.
  lighthouse: [
    { tag: "path", attrs: { d: "M27 54L29 24H35L37 54Z" } },
    { tag: "rect", attrs: { x: 27.5, y: 16, width: 9, height: 8, rx: 1.5 } },
    { tag: "path", attrs: { d: "M26 16L32 10L38 16" } },
    { tag: "line", attrs: { x1: 28.4, y1: 33, x2: 35.6, y2: 33 } },
    { tag: "line", attrs: { x1: 27.8, y1: 43, x2: 36.2, y2: 43 } },
    { tag: "path", attrs: { d: "M38.5 18.5L58 13M38.5 21L58 26", opacity: 0.6 } },
    { tag: "path", attrs: { d: "M25.5 18.5L6 13M25.5 21L6 26", opacity: 0.6 } },
    { tag: "path", attrs: { d: "M4 57.5C8 55.5 12 55.5 16 57.5S24 59.5 28 57.5S36 55.5 40 57.5S48 59.5 52 57.5S58 56 60 57" } },
  ],
  // A radar screen with its sweep and one quiet blip.
  radar: [
    { tag: "circle", attrs: { cx: 32, cy: 32, r: 24 } },
    { tag: "circle", attrs: { cx: 32, cy: 32, r: 16, opacity: 0.7 } },
    { tag: "circle", attrs: { cx: 32, cy: 32, r: 8, opacity: 0.5 } },
    { tag: "line", attrs: { x1: 32, y1: 32, x2: 49, y2: 15 } },
    { tag: "line", attrs: { x1: 8, y1: 32, x2: 56, y2: 32, opacity: 0.35 } },
    { tag: "line", attrs: { x1: 32, y1: 8, x2: 32, y2: 56, opacity: 0.35 } },
    { tag: "circle", attrs: { cx: 22, cy: 41, r: 1.8, fill: "currentColor" } },
  ],
  // A compass rose, needle at rest.
  compass: [
    { tag: "circle", attrs: { cx: 32, cy: 32, r: 22 } },
    { tag: "polygon", attrs: { points: "32,14 36,32 32,50 28,32" } },
    { tag: "line", attrs: { x1: 28, y1: 32, x2: 36, y2: 32, opacity: 0.6 } },
    { tag: "circle", attrs: { cx: 32, cy: 32, r: 1.6, fill: "currentColor" } },
    { tag: "line", attrs: { x1: 32, y1: 6, x2: 32, y2: 9.5 } },
    { tag: "line", attrs: { x1: 58, y1: 32, x2: 54.5, y2: 32 } },
    { tag: "line", attrs: { x1: 32, y1: 58, x2: 32, y2: 54.5 } },
    { tag: "line", attrs: { x1: 6, y1: 32, x2: 9.5, y2: 32 } },
  ],
};

const ART_ICON: Record<EmptyArt, string> = { lighthouse: "Lightbulb", radar: "Radar", compass: "Compass" };

/**
 * An empty list that says what would be here and how to get there: thin line art (or, as `ascii`,
 * the turning ASCII lighthouse), a title, a hint, and the one action that fills it.
 */
export function EmptyState({
  c,
  art,
  title,
  hint,
  action,
  compact = false,
}: {
  c: Colors;
  art: EmptyArt | "ascii";
  title: string;
  hint?: string;
  action?: { label: string; icon?: string; onPress: () => void };
  compact?: boolean;
}) {
  const light = isLight(c.surface0);
  const ease = useEase("background-color, transform", 140);
  const size = compact ? 44 : 64;
  return (
    <View style={{ alignItems: "center", gap: compact ? 6 : 8, paddingVertical: compact ? 14 : 24, paddingHorizontal: 16 }}>
      {art === "ascii" ? (
        <View style={{ marginBottom: 2 }}>
          <AsciiLighthouse c={c} />
        </View>
      ) : (
        <View style={{ opacity: light ? 0.32 : 0.38 }}>
          {WEB ? svg(size, 64, ART[art], { stroke: c.foreground, strokeWidth: 1.25, strokeLinecap: "round", strokeLinejoin: "round", color: c.foreground }) : <Icon name={ART_ICON[art]} size={Math.round(size * 0.6)} color={c.foreground} />}
        </View>
      )}
      <Text style={{ color: c.foreground, fontSize: compact ? T.small : T.body, fontWeight: "600", fontFamily: SANS, textAlign: "center" }}>{title}</Text>
      {hint ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS, textAlign: "center", maxWidth: 320 }}>{hint}</Text> : null}
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          style={(st) => [
            {
              marginTop: 4,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              height: 30,
              paddingHorizontal: 12,
              borderRadius: R.chip,
              backgroundColor: alpha(c.accent, (st as Hover).hovered ? 0.2 : 0.13),
              transform: [{ scale: (st as Hover).pressed ? 0.97 : 1 }],
            } as ViewStyle,
            ease,
          ]}
        >
          {action.icon ? <Icon name={action.icon} size={13} color={c.accent} /> : null}
          <Text style={{ color: accentInk(c), fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
