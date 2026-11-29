/**
 * Faro's small drawings: a mark per model vendor for the model tiles, and the line art of the
 * empty states. Vectors on web (one <svg> each); native, which has no SVG here, falls back to a
 * letter or an icon.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { createElement, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { R, SANS, T, alpha, isLight, type Colors, type Hover } from "./tokens";
import { useEase } from "./ui";

const WEB = Platform.OS === "web";

type Shape = { tag: "path" | "circle" | "line" | "rect" | "polygon"; attrs: Record<string, string | number> };

function svg(size: number, view: number, shapes: readonly Shape[], paint: Record<string, string | number>): ReactNode {
  return createElement(
    "svg",
    { width: size, height: size, viewBox: `0 0 ${view} ${view}`, fill: "none", "aria-hidden": true, ...paint },
    ...shapes.map((s, i) => createElement(s.tag, { key: i, ...s.attrs })),
  );
}

// ── Vendor marks ──────────────────────────────────────────────────────────────────────────────

/** Rays of uneven length around a centre: a spark. */
function spark(): Shape[] {
  const rays: Shape[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6 + Math.PI / 12;
    const r = i % 2 ? 7.2 : 10.4;
    rays.push({
      tag: "line",
      attrs: { x1: 12 + Math.cos(a) * 2.6, y1: 12 + Math.sin(a) * 2.6, x2: (12 + Math.cos(a) * r).toFixed(2), y2: (12 + Math.sin(a) * r).toFixed(2), strokeWidth: 2.1 },
    });
  }
  return rays;
}

/** Three rounded links turned 60° apart: a knot. */
function knot(): Shape[] {
  return [0, 60, 120].map((deg) => ({ tag: "rect", attrs: { x: 5.5, y: 8.8, width: 13, height: 6.4, rx: 3.2, transform: `rotate(${deg} 12 12)`, strokeWidth: 1.7 } }));
}

/** A four-pointed star with curved sides. */
const STAR: Shape[] = [{ tag: "path", attrs: { d: "M12 2.5C12.6 7.6 16.4 11.4 21.5 12C16.4 12.6 12.6 16.4 12 21.5C11.4 16.4 7.6 12.6 2.5 12C7.6 11.4 11.4 7.6 12 2.5Z", stroke: "none" } }];

/** A whale's back and tail over a wave. */
const WHALE: Shape[] = [
  { tag: "path", attrs: { d: "M3.5 13.5C5 9 9.5 7 14 8.2C17 9 18.6 11.4 18.8 13.6C19.6 12.6 20.6 11.2 21 9.6C21.6 11.8 21 14.2 19.4 15.8C17.4 17.8 13.6 18.6 9.6 17.6C6.6 16.8 4.4 15.4 3.5 13.5Z", stroke: "none" } },
];

/** Angle brackets: code. */
const BRACKETS: Shape[] = [
  { tag: "path", attrs: { d: "M8.5 7L3.5 12L8.5 17", strokeWidth: 2 } },
  { tag: "path", attrs: { d: "M15.5 7L20.5 12L15.5 17", strokeWidth: 2 } },
  { tag: "line", attrs: { x1: 13.4, y1: 5.5, x2: 10.6, y2: 18.5, strokeWidth: 1.8 } },
];

const MARKS: Record<string, { shapes: Shape[]; filled: boolean }> = {
  anthropic: { shapes: spark(), filled: false },
  openai: { shapes: knot(), filled: false },
  google: { shapes: STAR, filled: true },
  deepseek: { shapes: WHALE, filled: true },
  opencode: { shapes: BRACKETS, filled: false },
};

/** Whether a vector mark exists for this vendor on this platform. */
export const hasVendorMark = (vendor: string | undefined): boolean => WEB && !!vendor && vendor in MARKS;

/** The vendor's mark in one colour, or null when there is none (the tile shows its letter). */
export function VendorMark({ vendor, size, color }: { vendor: string; size: number; color: string }) {
  const mark = WEB ? MARKS[vendor] : undefined;
  if (!mark) return null;
  return (
    <View pointerEvents="none" style={{ width: size, height: size }}>
      {svg(size, 24, mark.shapes, mark.filled ? { fill: color, stroke: color } : { stroke: color, strokeLinecap: "round", strokeLinejoin: "round" })}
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
 * An empty list that says what would be here and how to get there: thin line art, a title, a
 * hint, and the one action that fills it.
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
  art: EmptyArt;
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
      <View style={{ opacity: light ? 0.32 : 0.38 }}>
        {WEB ? svg(size, 64, ART[art], { stroke: c.foreground, strokeWidth: 1.25, strokeLinecap: "round", strokeLinejoin: "round", color: c.foreground }) : <Icon name={ART_ICON[art]} size={Math.round(size * 0.6)} color={c.foreground} />}
      </View>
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
          <Text style={{ color: c.accent, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
