/**
 * Faro's design kit: the host theme's colours, one type scale, and a handful of primitives in a quiet,
 * macOS-like hand: hairline borders, soft greys, one accent, tight titles. Rules: no animations, no
 * blur, no gradients, no shadows; hover and press change a background, nothing else.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Dimensions, Pressable, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

export type C = {
  readonly surface0: string;
  readonly surface1: string;
  readonly surface2: string;
  readonly border: string;
  readonly foreground: string;
  readonly foregroundMuted: string;
  readonly accent: string;
  readonly accentForeground: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
};

export const FONT = { tiny: 11, small: 12, base: 13, h: 15, title: 24, big: 28 } as const;
const TRACK: Partial<Record<keyof typeof FONT, number>> = { h: -0.2, title: -0.5, big: -0.9 };
export const RADIUS = 8;

/** Web-only Pressable states (hovered) that react-native's types leave out. */
type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };

type Doc = { addEventListener(type: string, fn: (e: { key: string; stopPropagation(): void }) => void, capture?: boolean): void; removeEventListener(type: string, fn: (e: { key: string; stopPropagation(): void }) => void, capture?: boolean): void };
const doc = (globalThis as { document?: Doc }).document;
export const isWeb = doc !== undefined;

/**
 * Whether some pointer can hover (a mouse or trackpad). Phones, tablets and the native apps cannot, so
 * anything a row reveals on hover must stay visible there. Read once: the input kind rarely changes.
 */
/**
 * A focus ring only for keyboard users: Tab turns it on, any pointer press turns it off, like
 * :focus-visible. Pressables read it when their focus changes.
 */
let keyboardNav = false;
if (doc) {
  doc.addEventListener("keydown", (e) => void (e.key === "Tab" ? (keyboardNav = true) : null), true);
  (doc.addEventListener as (type: string, fn: () => void, capture?: boolean) => void)("pointerdown", () => void (keyboardNav = false), true);
}
/** The ring style for a focused pressable on web, or nothing. */
export function ring(c: C, focused: boolean | undefined): ViewStyle | null {
  return focused && keyboardNav ? ({ outlineStyle: "solid", outlineWidth: 2, outlineColor: c.accent, outlineOffset: 1 } as unknown as ViewStyle) : null;
}

/** What a wrapper View takes to know that keyboard focus is on it or inside it (React's focus events bubble). */
type FocusProps = { onFocus: () => void; onBlur: (e: unknown) => void };
type BlurLike = { relatedTarget?: unknown; currentTarget?: { contains?: (node: unknown) => boolean } | null; nativeEvent?: { relatedTarget?: unknown } };

/**
 * Whether keyboard focus is on this element or anywhere inside it, for what hover reveals: an Archive or New
 * button that shows only on hover must show for Tab too, and stay while it is the thing focused. Spread `props`
 * on a View around the row. A click's focus does not count (the button would stay after the mouse left), and
 * where nothing hovers the button is always there anyway.
 */
export function useFocusWithin(): { within: boolean; props: FocusProps } {
  const [within, set] = useState(false);
  const [props] = useState<FocusProps>(() => ({
    onFocus: () => set(keyboardNav),
    onBlur: (e) => {
      // Focus moving to something inside (the revealed button) is not leaving.
      const ev = e as BlurLike;
      const to = ev.relatedTarget ?? ev.nativeEvent?.relatedTarget;
      if (!to || !ev.currentTarget?.contains?.(to)) set(false);
    },
  }));
  return { within, props };
}

/**
 * Hover shared by a row and the buttons it reveals. On the web, moving from a row onto a button inside it ends
 * the row's hover before the button's starts, so the button would vanish under the pointer: leaving waits a
 * moment, and entering the row or any of its buttons cancels the wait.
 */
export function useHoverIntent(delayMs = 140): { hovered: boolean; onHover: (on: boolean) => void } {
  const [hovered, setHovered] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onHover = useCallback((on: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (on) setHovered(true);
    else timer.current = setTimeout(() => setHovered(false), delayMs);
  }, [delayMs]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return { hovered, onHover };
}

export const canHover: boolean = (() => {
  const mm = (globalThis as { matchMedia?: (q: string) => { matches: boolean } }).matchMedia;
  return isWeb && typeof mm === "function" ? mm("(any-hover: hover)").matches : false;
})();

/** A hand on a keyboard: the web with a mouse or trackpad. A phone's or tablet's soft keyboard sends with its own button, and Enter is a new line. */
export const enterSends: boolean = isWeb && canHover;

/** A colour at an opacity, for #rrggbb and rgb() inputs; anything else comes back as it was. */
export function alpha(color: string, a: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (rgb) {
    const [r, g, b] = rgb[1]!.split(",").map((x) => x.trim());
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  return color;
}

/** The hairline every card and divider uses: the theme's border, a touch softer. */
export const hairline = (c: C) => alpha(c.border, 0.9);

export function T({
  c,
  children,
  muted,
  size = "base",
  weight,
  color,
  lines,
  style,
  selectable,
  mono,
  nums,
}: {
  c: C;
  children: ReactNode;
  /** Figures that line up and do not jiggle as they change (counts, times, tokens). */
  nums?: boolean;
  muted?: boolean;
  size?: keyof typeof FONT;
  weight?: "400" | "500" | "600" | "700";
  color?: string;
  lines?: number;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  mono?: boolean;
}) {
  return (
    <Text
      numberOfLines={lines}
      selectable={selectable}
      style={[
        {
          color: color ?? (muted ? c.foregroundMuted : c.foreground),
          fontSize: FONT[size],
          fontWeight: weight ?? "400",
          lineHeight: Math.round(FONT[size] * (size === "big" || size === "title" ? 1.15 : 1.45)),
          letterSpacing: TRACK[size] ?? 0,
          ...(mono ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontVariant: ["tabular-nums"] as TextStyle["fontVariant"] } : nums ? { fontVariant: ["tabular-nums"] as TextStyle["fontVariant"] } : {}),
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Ico({ name, size = 14, color }: { name: string; size?: number; color: string }) {
  return <Icon name={name} size={size} color={color} />;
}

export function Btn({
  c,
  label,
  icon,
  onPress,
  kind = "ghost",
  disabled,
  title,
  compact,
  trailing,
  style,
  onPressIn,
  onPressOut,
  onHover,
}: {
  c: C;
  label?: string;
  icon?: string;
  onPress?: () => void;
  /** Pointer over the button: a row that reveals it on hover keeps it while the pointer is on it. */
  onHover?: (hovered: boolean) => void;
  /** For a press-and-hold button (2.0.3): when the press starts and ends. */
  onPressIn?: () => void;
  onPressOut?: () => void;
  kind?: "primary" | "ghost" | "outline" | "soft" | "danger";
  disabled?: boolean;
  title?: string;
  compact?: boolean;
  trailing?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const fg = kind === "primary" ? c.accentForeground : kind === "danger" ? c.statusDanger : c.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title ?? label}
      disabled={disabled}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      onHoverIn={onHover ? () => onHover(true) : undefined}
      onHoverOut={onHover ? () => onHover(false) : undefined}
      // A compact button is 24 px; fingers get the same 40 px a full-size target has.
      hitSlop={compact ? 8 : undefined}
      style={(state) => {
        const { pressed, hovered, focused } = state as PressState;
        const bg =
          kind === "primary"
            ? pressed
              ? alpha(c.accent, 0.8)
              : hovered
                ? alpha(c.accent, 0.9)
                : c.accent
            : kind === "soft"
              ? alpha(c.foreground, pressed ? 0.12 : hovered ? 0.09 : 0.06)
              : pressed
                ? alpha(c.foreground, 0.1)
                : hovered
                  ? alpha(c.foreground, 0.06)
                  : "transparent";
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            height: compact ? 24 : 30,
            paddingHorizontal: label ? (compact ? 8 : 12) : compact ? 4 : 7,
            borderRadius: compact ? 6 : RADIUS,
            backgroundColor: bg,
            borderWidth: kind === "outline" ? 1 : 0,
            borderColor: hairline(c),
            opacity: disabled ? 0.4 : 1,
          },
          ring(c, focused),
          style,
        ];
      }}
    >
      {icon ? <Ico name={icon} size={compact ? 13 : 14} color={kind === "primary" || kind === "danger" ? fg : kind === "soft" ? c.foreground : c.foregroundMuted} /> : null}
      {label ? (
        <T c={c} size={compact ? "small" : "base"} weight="500" color={fg} lines={1}>
          {label}
        </T>
      ) : null}
      {trailing}
    </Pressable>
  );
}

/** A plain pressable row with a hover background. */
export function Row({
  c,
  onPress,
  onHover,
  active,
  children,
  style,
  title,
  selected,
}: {
  c: C;
  onPress?: () => void;
  /** Pointer over the row (web and desktop): menus move their cursor with it. */
  onHover?: (hovered: boolean) => void;
  active?: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  title?: string;
  /** For screen readers only; the look comes from `active`. */
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityLabel={title}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityState={active || selected ? { selected: true } : undefined}
      // Nothing to press: not a stop for Tab.
      focusable={!!onPress}
      onPress={onPress}
      onHoverIn={onHover ? () => onHover(true) : undefined}
      onHoverOut={onHover ? () => onHover(false) : undefined}
      style={(state) => {
        const { pressed, hovered, focused } = state as PressState;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 30,
            paddingHorizontal: 8,
            borderRadius: RADIUS - 2,
            backgroundColor: active ? alpha(c.accent, 0.12) : pressed ? alpha(c.foreground, 0.08) : hovered && onPress ? alpha(c.foreground, 0.05) : "transparent",
          },
          ring(c, focused),
          style,
        ];
      }}
    >
      {children}
    </Pressable>
  );
}

export function Dot({ color, size = 7, hollow }: { color: string; size?: number; hollow?: boolean }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: hollow ? "transparent" : color,
        borderWidth: hollow ? 1.5 : 0,
        borderColor: color,
      }}
    />
  );
}

/** A quiet section label in sentence case, with an optional count and an action on the right. */
export function Label({ c, children, count, trailing, style }: { c: C; children: string; count?: number; trailing?: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 28, marginTop: 8 }, style]}>
      <T c={c} size="small" weight="500" muted>
        {children}
      </T>
      {count ? (
        <T c={c} size="small" muted nums style={{ opacity: 0.7 }}>
          {String(count)}
        </T>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

export function Divider({ c, vertical }: { c: C; vertical?: boolean }) {
  return <View style={vertical ? { width: 1, alignSelf: "stretch", backgroundColor: hairline(c) } : { height: 1, backgroundColor: hairline(c), marginVertical: 6 }} />;
}

/** A card: the raised surface, a hairline, rounded corners. */
export function Card({ c, children, style, pad = 16 }: { c: C; children: ReactNode; style?: StyleProp<ViewStyle>; pad?: number }) {
  return <View style={[{ backgroundColor: c.surface1, borderWidth: 1, borderColor: hairline(c), borderRadius: 12, padding: pad }, style]}>{children}</View>;
}

/** A card's heading: a title, a quiet note and an action. */
export function CardHead({ c, title, note, trailing }: { c: C; title: string; note?: string | null; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12, minHeight: 22 }}>
      <T c={c} size="base" weight="600">
        {title}
      </T>
      {note ? (
        <T c={c} size="small" muted lines={1} style={{ flexShrink: 1 }}>
          {note}
        </T>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

/** One figure: a big number, what it counts, and a quiet line under it. */
export function Stat({ c, value, label, note, tone }: { c: C; value: string; label: string; note?: string | null; tone?: string }) {
  return (
    <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
      <T c={c} size="small" muted lines={1}>
        {label}
      </T>
      <T c={c} size="big" weight="600" color={tone} lines={1} nums>
        {value}
      </T>
      {note ? (
        <T c={c} size="tiny" muted lines={1}>
          {note}
        </T>
      ) : null}
    </View>
  );
}

/** Calls `onEscape` on Escape while mounted (web only). */
export function useEscape(onEscape: (() => void) | null): void {
  useEffect(() => {
    if (!doc || !onEscape) return;
    const handler = (e: { key: string; stopPropagation(): void }) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onEscape();
      }
    };
    doc.addEventListener("keydown", handler, true);
    return () => doc.removeEventListener("keydown", handler, true);
  }, [onEscape]);
}

/**
 * A popover anchored to its parent (the parent must be `position: relative`, which RN views are). It
 * appears at once, with a transparent full-window backdrop that closes it on an outside press.
 */
export function Popover({
  c,
  open,
  onClose,
  children,
  side = "bottom",
  align = "left",
  width = 300,
  sheet = false,
}: {
  c: C;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  side?: "top" | "bottom";
  align?: "left" | "right";
  width?: number;
  /** On a compact layout: a bottom sheet across the window on web, a popover that fits the screen on the apps. */
  sheet?: boolean;
}) {
  useEscape(open ? onClose : null);
  if (!open) return null;
  if (sheet && isWeb) {
    const fixed = "fixed" as "absolute";
    return (
      <>
        <Pressable
          accessibilityLabel="Close"
          onPress={onClose}
          style={[{ position: fixed, top: 0, left: 0, right: 0, bottom: 0, zIndex: 40, backgroundColor: alpha("#000000", 0.32), cursor: "default" } as unknown as ViewStyle]}
        />
        <View
          accessibilityViewIsModal
          style={{
            position: fixed,
            zIndex: 41,
            left: 0,
            right: 0,
            bottom: 0,
            maxHeight: "72%",
            backgroundColor: c.surface1,
            borderTopWidth: 1,
            borderColor: hairline(c),
            borderTopLeftRadius: 14,
            borderTopRightRadius: 14,
            padding: 8,
            paddingBottom: 20,
            overflow: "hidden",
          }}
        >
          {children}
        </View>
      </>
    );
  }
  if (sheet) width = Math.min(width, Dimensions.get("window").width - 24);
  return (
    <>
      <Pressable
        accessibilityLabel="Close"
        onPress={onClose}
        style={[{ position: (isWeb ? "fixed" : "absolute") as "absolute", top: -2000, left: -2000, right: -2000, bottom: -2000, zIndex: 40, cursor: "default" } as unknown as ViewStyle]}
      />
      <View
        style={{
          position: "absolute",
          zIndex: 41,
          width,
          [side === "bottom" ? "top" : "bottom"]: "100%",
          [align === "left" ? "left" : "right"]: 0,
          marginTop: side === "bottom" ? 6 : 0,
          marginBottom: side === "top" ? 6 : 0,
          backgroundColor: c.surface1,
          borderWidth: 1,
          borderColor: hairline(c),
          borderRadius: 12,
          padding: 5,
          overflow: "hidden",
        }}
      >
        {children}
      </View>
    </>
  );
}

/** One choice inside a Popover. */
export function MenuItem({
  c,
  label,
  hint,
  icon,
  lead,
  selected,
  active,
  onPress,
  onHover,
  trailing,
}: {
  c: C;
  label: string;
  hint?: string;
  icon?: string;
  lead?: ReactNode;
  selected?: boolean;
  active?: boolean;
  onPress: () => void;
  onHover?: (hovered: boolean) => void;
  trailing?: ReactNode;
}) {
  return (
    <Row c={c} onPress={onPress} onHover={onHover} active={active} selected={selected} title={hint ? `${label}. ${hint}` : label} style={{ minHeight: hint ? 40 : 30, alignItems: hint ? "flex-start" : "center", paddingVertical: hint ? 5 : 0 }}>
      {lead ?? (icon ? <View style={{ paddingTop: hint ? 2 : 0 }}><Ico name={icon} size={14} color={c.foregroundMuted} /></View> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T c={c} lines={1} weight={selected ? "600" : "400"}>
          {label}
        </T>
        {hint ? (
          <T c={c} size="small" muted lines={2}>
            {hint}
          </T>
        ) : null}
      </View>
      {trailing}
      {selected ? <Ico name="Check" size={14} color={c.accent} /> : null}
    </Row>
  );
}

/** A compact selector that opens a Popover: an icon, the value and a chevron, borderless until hovered. */
export function Chip({ c, icon, label, onPress, title, lead }: { c: C; icon?: string; label: string; onPress: () => void; title?: string; lead?: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title ?? label}
      onPress={onPress}
      style={(state) => {
        const { pressed, hovered, focused } = state as PressState;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            height: 28,
            paddingHorizontal: 8,
            borderRadius: 7,
            backgroundColor: pressed ? alpha(c.foreground, 0.1) : hovered ? alpha(c.foreground, 0.06) : "transparent",
            maxWidth: 260,
          },
          ring(c, focused),
        ];
      }}
    >
      {lead ?? (icon ? <Ico name={icon} size={13} color={c.foregroundMuted} /> : null)}
      <T c={c} size="small" weight="500" lines={1} style={{ flexShrink: 1 }}>
        {label}
      </T>
      <Ico name="ChevronDown" size={11} color={c.foregroundMuted} />
    </Pressable>
  );
}

/** A thin quota bar: the accent above 40 %, amber above 15 %, red below. */
/** A thin bar. `pct` is what is left (a low value turns amber, then red) unless `color` says how to paint it. */
export function Meter({ c, pct, width = 56, height = 4, color: given }: { c: C; pct: number | null; width?: number | `${number}%`; height?: number; color?: string }) {
  const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  const color = given ?? (pct == null ? c.border : v > 40 ? c.accent : v > 15 ? c.statusWarning : c.statusDanger);
  return (
    <View style={{ width, height, borderRadius: height / 2, backgroundColor: alpha(c.foreground, 0.08), overflow: "hidden" }}>
      <View style={{ width: `${v}%`, height, borderRadius: height / 2, backgroundColor: color }} />
    </View>
  );
}

/**
 * Vertical bars, one per value, the tallest filling the height. Hovering a bar shows its label and
 * value under the chart (web); nothing moves.
 */
export function Bars({ c, values, labels, height = 72, color, format, ticks }: { c: C; values: readonly number[]; labels?: readonly string[]; height?: number; color?: string; format?: (v: number) => string; ticks?: readonly string[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // A floor of 4, so one busy hour on a quiet day reads as a short bar, not the tallest thing on the screen.
  const max = Math.max(4, ...values);
  const fill = color ?? c.accent;
  return (
    <View>
      <View style={{ height, flexDirection: "row", alignItems: "flex-end", gap: 3 }}>
        {values.map((v, i) => (
          <Pressable key={i} onHoverIn={() => setHover(i)} onHoverOut={() => setHover((h) => (h === i ? null : h))} onPress={() => setHover(i)} style={{ flex: 1, height: "100%", justifyContent: "flex-end" }}>
            <View
              style={{
                height: v > 0 ? Math.max(3, Math.round((v / max) * height)) : 2,
                borderRadius: 3,
                backgroundColor: v > 0 ? (hover === i ? fill : alpha(fill, i === values.length - 1 ? 0.95 : 0.7)) : alpha(c.foreground, 0.07),
              }}
            />
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6, minHeight: 15 }}>
        {hover !== null ? (
          <T c={c} size="tiny" muted nums>
            {`${labels?.[hover] ?? ""}${labels?.[hover] ? "  ·  " : ""}${format ? format(values[hover] ?? 0) : String(values[hover] ?? 0)}`}
          </T>
        ) : (
          (ticks ?? []).map((tk, i) => (
            <T key={i} c={c} size="tiny" muted>
              {tk}
            </T>
          ))
        )}
      </View>
    </View>
  );
}

/** One horizontal share bar with its label and figure: the models card. */
export function ShareBar({ c, label, value, pct, color }: { c: C; label: string; value: string; pct: number; color: string }) {
  return (
    <View style={{ gap: 5, paddingVertical: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Dot color={color} size={7} />
        <T c={c} size="small" lines={1} style={{ flex: 1 }}>
          {label}
        </T>
        <T c={c} size="small" muted nums>
          {value}
        </T>
      </View>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.06), overflow: "hidden" }}>
        <View style={{ width: `${Math.max(1.5, Math.min(100, pct))}%`, height: 4, borderRadius: 2, backgroundColor: color }} />
      </View>
    </View>
  );
}

/** True on a dark page: the series and soft fills take their dark steps. */
export function isDark(c: C): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(c.surface0.trim());
  if (!hex) return true;
  const n = Number.parseInt(hex[1]!, 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) < 128;
}

/**
 * The chart series, in a fixed order: indigo, orange, aqua, yellow, magenta, green, violet, red. Each
 * mode has its own steps, checked for colour-blind separation and contrast on Faro's surfaces
 * (adjacent CVD ΔE ≥ 9, normal-vision ΔE ≥ 18; the dark steps clear 3:1). A colour follows its entity,
 * never its rank.
 */
const SERIES_LIGHT = ["#4F5BD5", "#E8702A", "#0FA888", "#D99A06", "#D9488A", "#1F8F35", "#8A5CE0", "#DE3F45"] as const;
const SERIES_DARK = ["#7C8CFF", "#E07A30", "#1FAE8E", "#C49018", "#E86BA6", "#46B85A", "#A07AE8", "#F06A6A"] as const;
export const series = (c: C, slot: number) => (isDark(c) ? SERIES_DARK : SERIES_LIGHT)[slot % 8]!;

/** Each vendor's series slot; the rest are grey. */
const VENDOR_SLOT: Record<string, number> = { google: 0, anthropic: 1, openai: 2, opencode: 3, minimax: 4, moonshot: 4, alibaba: 5, zhipu: 5, deepseek: 6, xiaomi: 7 };
export const vendorColor = (vendor: string, c: C) => {
  const slot = VENDOR_SLOT[vendor.toLowerCase()];
  return slot === undefined ? alpha(c.foreground, 0.35) : series(c, slot);
};

/** A screen's scrollable centred column. */
export function Page({ c, children, width = 760 }: { c: C; children: ReactNode; width?: number }) {
  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <View style={{ width: "100%", maxWidth: width, alignSelf: "center", paddingHorizontal: 20, paddingTop: 28, paddingBottom: 48, flex: 1 }}>{children}</View>
    </View>
  );
}
