import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { nativeShadow } from "../logic";
import { R, SANS, T, alpha, channels, isLight, neutral, type Colors, type Hover } from "../tokens";
import { soft } from "./looks";
import { WEB, dataAttr, useEase } from "./motion-store";

/** A hairline inside a control's edge. Web draws it as an inset shadow; native gets a border. */
export function ring(color: string, width = 1): ViewStyle {
  return WEB ? ({ boxShadow: `inset 0 0 0 ${width}px ${color}` } as ViewStyle) : { borderWidth: width, borderColor: color };
}

function mixRgb(a: string, base: string, t: number): string {
  const x = channels(a) ?? [128, 128, 128];
  const y = channels(base) ?? [128, 128, 128];
  return y.map((v, i) => Math.round(v + (x[i]! - v) * t)).join(", ");
}

export type GlassMaterial = {
  fill: string;
  soft: string;
  thick: string;
  edge: string;
  specular: string;
  chip: string;
};

const glassCache = new Map<string, GlassMaterial>();

/** Liquid glass, after Apple's: a translucent sheet that takes a little of the theme's accent. */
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

/** Backdrop blur and vibrancy on web. */
export function backdrop(c: Colors, blur: number): ViewStyle {
  if (!WEB) return {};
  const f = `blur(${blur}px) ${isLight(c.surface0) ? "saturate(1.9) brightness(1.03)" : "saturate(1.6)"}`;
  return { backdropFilter: f, WebkitBackdropFilter: f } as unknown as ViewStyle;
}

/** Liquid glass for floating surfaces. */
export function liquid(c: Colors, tone: "fill" | "soft" | "thick" = "fill", blur = 22): ViewStyle {
  const g = glass(c);
  return { backgroundColor: g[tone], ...edge(g.edge), ...specular(c), ...backdrop(c, blur) } as ViewStyle;
}

/** Glass for cards inside a scrolling list (no backdrop-filter). */
export function listGlass(c: Colors): ViewStyle {
  const g = glass(c);
  return { backgroundColor: g.fill, ...edge(g.edge), ...specular(c) } as ViewStyle;
}

/** The same glass with a halo in `tone`: a thin ring and a soft glow under it. */
export function haloGlass(c: Colors, tone: string): ViewStyle {
  const g = glass(c);
  const light = isLight(c.surface0);
  const r = `0 0 0 1px ${alpha(tone, light ? 0.3 : 0.36)}`;
  const glow = `0 12px 34px -14px ${alpha(tone, light ? 0.5 : 0.62)}`;
  return { backgroundColor: g.fill, ...edge(`${g.edge}, ${r}, ${glow}`), ...specular(c) } as ViewStyle;
}

/** A small glass control resting on glass. */
export function pill(c: Colors, isRaised = false): ViewStyle {
  const g = glass(c);
  const light = isLight(c.surface0);
  const fill = isRaised ? (light ? "rgba(255, 255, 255, 0.86)" : "rgba(255, 255, 255, 0.12)") : g.soft;
  return { backgroundColor: fill, ...edge(g.chip) } as ViewStyle;
}

/** A filled accent control (Send, the primary action). */
export function accentFill(c: Colors, off = false): ViewStyle {
  if (off) return { backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.08 : 0.12) };
  if (!WEB) return { backgroundColor: c.accent };
  return {
    backgroundColor: c.accent,
    boxShadow: `inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 1px 2px ${alpha(c.accent, 0.24)}`,
  } as unknown as ViewStyle;
}

/** A CSS box-shadow on web; on iOS and Android its nearest native form. */
export function edge(css: string | null | undefined): ViewStyle {
  if (Platform.OS === "web") return { boxShadow: css || "none" } as ViewStyle;
  return nativeShadow(css) as ViewStyle;
}

/** The thin light line along the top of a glass surface, for native. */
export function Sheen({ c, inset = 18 }: { c: Colors; inset?: number }) {
  const light = isLight(c.surface0);
  const tone = light ? "rgba(255, 255, 255, 0.9)" : "rgba(255, 255, 255, 0.16)";
  if (WEB) return null;
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, left: inset, right: inset, height: 1, backgroundColor: tone }} />;
}

/** A neutral raised sheet for cards in a list or a stream. */
export function raised(c: Colors, hovered = false): ViewStyle {
  const k = neutral(isLight(c.surface0));
  return { backgroundColor: k.raised, ...edge(hovered ? k.shadowCardHover : k.shadowCard) };
}

/** The shared card: raised (default), liquid glass, or tone wash. */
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
  tone?: string;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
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

/** A card's header row, 44 px minHeight. */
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

/** What a card folds to once it is settled: a 38 px row on a soft wash. */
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
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} hitSlop={4} onPress={onPress}>
      {(st) => body(!!(st as Hover).hovered, !!(st as Hover).pressed)}
    </Pressable>
  );
}

/**
 * 1.25 micro-interactions (ui/depth.ts MICRO_CSS) as one web ref: `press` gives a tactile 0.985
 * scale under a press, `lift` a 1px rise with a brighter top edge on hover, `rise` a 6px settle as
 * it arrives (`delayMs` staggers a list), `depth` a glass level. All of it stops under Motion:
 * Reduced and the system's reduce-motion. A no-op on native, where Pressable styles do the work.
 */
export function micro(opts: { press?: boolean; lift?: boolean; rise?: boolean; delayMs?: number; depth?: "surface" | "elevated" | "floating" }) {
  if (!WEB) return undefined;
  return (node: unknown) => {
    const el = node as { setAttribute?: (k: string, v: string) => void; style?: { setProperty?: (k: string, v: string) => void } } | null;
    if (!el?.setAttribute) return;
    if (opts.press) el.setAttribute("data-faro-press", "");
    if (opts.lift) el.setAttribute("data-faro-lift", "");
    if (opts.rise) {
      if (opts.delayMs) el.style?.setProperty?.("--faro-rise-delay", `${Math.max(0, Math.round(opts.delayMs))}ms`);
      el.setAttribute("data-faro-rise", "");
    }
    if (opts.depth) dataAttr("data-faro-depth", opts.depth)(node);
  };
}
