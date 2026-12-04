/**
 * The Overview's foot, as the prototype has it: one quiet "··· Review, rewind and more" link that
 * opens a menu of what you reach for now and then (a critic, a rewind, the editor, a restart), so
 * the panel above it stays short. On a phone the menu is a sheet.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { Fragment, useRef, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { PopDivider, PopHeader, PopRow, Popover } from "./popover";
import { SANS, type Colors, type Hover } from "./tokens";
import { useEase } from "./ui";

export type MoreItem = {
  key: string;
  icon: string;
  label: string;
  /** A quiet note on the right: "4m", "VS Code", "full check first". */
  note?: string | null;
  /** Greyed, and a press does nothing. */
  disabled?: boolean;
  /** Return true to keep the menu open (an item that asks for a second tap). */
  onPress: () => boolean | void;
  tone?: string;
};
export type MoreGroup = { key: string; title?: string; items: ReadonlyArray<MoreItem | null | false> };

export function MoreMenu({ c, label, groups, compact }: { c: Colors; label: string; groups: ReadonlyArray<MoreGroup>; compact: boolean }) {
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const ease = useEase("opacity, background-color", 140);
  const shown = groups.map((g) => ({ ...g, items: g.items.filter((x): x is MoreItem => !!x) })).filter((g) => g.items.length > 0);
  return (
    <View style={{ alignItems: "center", paddingTop: 2 }}>
      <Pressable
        ref={anchor}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => setOpen((v) => !v)}
        style={(st) => [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            height: 28,
            paddingHorizontal: 10,
            borderRadius: 8,
            opacity: open || (st as Hover).hovered ? 1 : 0.72,
            backgroundColor: (st as Hover).hovered || open ? "rgba(127, 127, 127, 0.1)" : "transparent",
          } as ViewStyle,
          ease,
        ]}
      >
        <Icon name="Ellipsis" size={14} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
      </Pressable>
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} compact={compact} width={280} maxHeight={600} align="end" label={label}>
        {shown.map((g, gi) => (
          <Fragment key={g.key}>
            {gi > 0 ? <PopDivider c={c} /> : null}
            {g.title ? <PopHeader c={c} title={g.title} /> : null}
            {g.items.map((it) => (
              <PopRow
                key={it.key}
                c={c}
                label={it.note ? `${it.label}, ${it.note}` : it.label}
                check={false}
                dim={it.disabled}
                onPress={() => {
                  if (it.disabled) return;
                  const keep = it.onPress();
                  if (!keep) setOpen(false);
                }}
              >
                <Icon name={it.icon} size={15} color={it.tone ?? c.foregroundMuted} />
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: it.tone ?? c.foreground, fontSize: 13, fontFamily: SANS }}>
                  {it.label}
                </Text>
                {it.note ? (
                  <Text numberOfLines={1} style={{ maxWidth: 110, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
                    {it.note}
                  </Text>
                ) : null}
              </PopRow>
            ))}
          </Fragment>
        ))}
      </Popover>
    </View>
  );
}
