import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { useTooltip } from "../motion";
import { R, SANS, alpha, isLight, markFor, type Colors, type Hover } from "../tokens";
import { useEase } from "../ui";

/** A ref a Popover can anchor to, set alongside the tooltip's own ref. */
export type Anchor = { current: unknown };

const hoverFill = (c: Colors) => alpha(c.foreground, isLight(c.surface0) ? 0.06 : 0.08);

/**
 * An icon in the composer's chip row: a 30 px circle that takes a soft fill under the pointer and
 * the accent when it's on (Plan first, an open panel). Named in a tooltip.
 */
export function ComposerIcon({
  c,
  icon,
  label,
  onPress,
  on,
  tone,
  anchor,
  tip,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  on?: boolean;
  /** A colour for the icon when it isn't on (red while dictating). */
  tone?: string;
  anchor?: Anchor;
  /** The tooltip, when it says more than the label. */
  tip?: string;
}) {
  const tipProps = useTooltip(c, tip ?? label);
  const ease = useEase("background-color, color, transform", 150);
  const light = isLight(c.surface0);
  return (
    <Pressable
      {...tipProps}
      ref={(node) => {
        (tipProps as { ref?: (n: unknown) => void }).ref?.(node);
        if (anchor) anchor.current = node;
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!on }} aria-selected={!!on}
      onPress={onPress}
      style={(st) => [
        {
          width: 30,
          height: 30,
          borderRadius: R.chip,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: on ? alpha(c.accent, light ? 0.12 : 0.18) : (st as Hover).hovered ? hoverFill(c) : "transparent",
          transform: [{ scale: (st as Hover).pressed ? 0.94 : 1 }],
        } as ViewStyle,
        ease,
      ]}
    >
      <Icon name={icon} size={15} color={on ? c.accent : (tone ?? c.foregroundMuted)} />
    </Pressable>
  );
}

/** A text chip in the composer's row (where it runs): 30 px, 12.5 px, a caret when it opens a list. */
export function ComposerChip({
  c,
  label,
  open,
  onPress,
  anchor,
  children,
}: {
  c: Colors;
  /** What a screen reader says. */
  label: string;
  open: boolean;
  onPress: () => void;
  anchor?: Anchor;
  children: ReactNode;
}) {
  const ease = useEase("background-color, transform", 150);
  return (
    <Pressable
      ref={(node) => {
        if (anchor) anchor.current = node;
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }} aria-expanded={open}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 30,
          maxWidth: 240,
          flexShrink: 1,
          paddingHorizontal: 9,
          borderRadius: R.chip,
          backgroundColor: open || (st as Hover).hovered ? hoverFill(c) : "transparent",
          transform: [{ scale: (st as Hover).pressed ? 0.97 : 1 }],
        } as ViewStyle,
        ease,
      ]}
    >
      {children}
      <Icon name="ChevronDown" size={11} color={c.foregroundMuted} />
    </Pressable>
  );
}

/** A project's initial on its own colour: the same seed as the sidebar's mark, so it reads as the same project. */
export function ProjectInitial({ name, size = 16 }: { name: string; size?: number }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  // The first letter or digit: "@acme/web" shows A, not @.
  const letter = ([...name.trim()].find((ch) => /[0-9]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase()) ?? "·").toUpperCase();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.31),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: m.fg, fontSize: size * 0.6, lineHeight: size, fontWeight: "700", fontFamily: SANS }}>{letter}</Text>
    </View>
  );
}

/**
 * A row in one of Home's menus: a 34 px line with a leading mark, the label, and a check or a quiet
 * hint at the end. `selected` adds the check.
 */
export function MenuRow({
  c,
  lead,
  label,
  hint,
  selected,
  disabled,
  onPress,
  accessibilityLabel,
  trailing,
}: {
  c: Colors;
  lead: ReactNode;
  label: string;
  hint?: string | null;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  trailing?: ReactNode;
}) {
  const ease = useEase("background-color", 120);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected, disabled: !!disabled }} aria-selected={!!selected} aria-disabled={!!disabled}
      disabled={disabled}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
          minHeight: 34,
          paddingHorizontal: 8,
          borderRadius: R.control,
          opacity: disabled ? 0.45 : 1,
          backgroundColor: !disabled && (st as Hover).hovered ? hoverFill(c) : "transparent",
        } as ViewStyle,
        ease,
      ]}
    >
      <View style={{ width: 18, alignItems: "center" }}>{lead}</View>
      <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: selected ? "500" : "400", fontFamily: SANS }}>
        {label}
      </Text>
      {trailing}
      {hint ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{hint}</Text> : null}
      {selected ? <Icon name="Check" size={14} color={c.accent} /> : null}
    </Pressable>
  );
}

/** A menu's small header: what the list is, and a quiet note on the right. */
export function MenuHeader({ c, title, note }: { c: Colors; title: string; note?: string | null }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 28, paddingHorizontal: 8 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{title}</Text>
      {note ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, opacity: 0.8, fontFamily: SANS, flexShrink: 1, marginLeft: 8 }}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** A hairline between a menu's groups. */
export function MenuRule({ c }: { c: Colors }) {
  return <View style={{ height: 1, marginVertical: 4, marginHorizontal: 6, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.08 : 0.09) }} />;
}
