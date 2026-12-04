import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { shapeOf } from "../hold-list";
import { useT } from "../i18n";
import type { ShowFilter } from "../logic";
import { Popover } from "../popover";
import { SANS, alpha, hairline, isLight, type Colors, type Hover, accentInk } from "../tokens";
import { Enter, Segmented, edge, useEase } from "../ui";
import { RowButton } from "./boot";
import type { ListGroup } from "./groups";
import { corner, faint } from "./roster";

/** An on/off switch, 40 by 20, its thumb sliding 14px. */
function Toggle({ c, on }: { c: Colors; on: boolean }) {
  const fill = useEase("background-color", 300);
  const slide = useEase("transform", 300);
  return (
    <View
      style={[
        { width: 40, height: 20, borderRadius: 10, padding: 2, backgroundColor: on ? c.accent : alpha(c.foreground, isLight(c.surface0) ? 0.13 : 0.17) },
        fill,
      ]}
    >
      <View
        style={[
          { width: 22, height: 16, borderRadius: 8, backgroundColor: "#FFFFFF", transform: [{ translateX: on ? 14 : 0 }], ...edge("0 1px 2px rgba(0, 0, 0, 0.22)") },
          slide,
        ]}
      />
    </View>
  );
}

function OptionLine({ c, label, children }: { c: Colors; label: string; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text numberOfLines={1} style={{ width: 54, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
        {label}
      </Text>
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** The view menu: group by time or project, show all, unread or working, previews on or off. */
export function ViewOptions({
  c,
  listBy,
  dense,
  show,
  onListBy,
  onDense,
  onShow,
  allFolded = false,
  onFoldAll,
  onJump,
}: {
  c: Colors;
  listBy: "time" | "project";
  dense: boolean;
  show: ShowFilter;
  onListBy: (v: "time" | "project") => void;
  onDense: () => void;
  onShow: (v: ShowFilter) => void;
  /** 1.23 (after Sidebar+): fold or open every section at once. */
  allFolded?: boolean;
  onFoldAll?: () => void;
  /** Bring the open thread back into view, opening its section. */
  onJump?: (() => void) | null;
}) {
  const t = useT();
  return (
    <View style={{ padding: 8, gap: 8 }}>
      <OptionLine c={c} label={t("Group")}>
        <Segmented
          c={c}
          label={t("Group")}
          value={listBy}
          onChange={onListBy}
          options={[
            { key: "time", label: t("Time") },
            { key: "project", label: t("Project") },
          ]}
        />
      </OptionLine>
      <OptionLine c={c} label={t("Show")}>
        <Segmented
          c={c}
          label={t("Show")}
          value={show}
          onChange={onShow}
          options={[
            { key: "all", label: t("All") },
            { key: "unread", label: t("Unread") },
            { key: "working", label: t("Working") },
          ]}
        />
      </OptionLine>
      <View style={{ height: 1, marginHorizontal: -8, backgroundColor: hairline(c) }} />
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={t("Previews")}
        accessibilityState={{ checked: !dense }} aria-checked={!dense}
        hitSlop={6}
        onPress={onDense}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 28 }}
      >
        <Icon name="AlignLeft" size={14} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>{t("Previews")}</Text>
        <Toggle c={c} on={!dense} />
      </Pressable>
      {onFoldAll || onJump ? <View style={{ height: 1, marginHorizontal: -8, backgroundColor: hairline(c) }} /> : null}
      {onFoldAll ? <MenuAction c={c} icon={allFolded ? "ChevronsUpDown" : "ChevronsDownUp"} label={allFolded ? t("Expand all") : t("Collapse all")} onPress={onFoldAll} /> : null}
      {onJump ? <MenuAction c={c} icon="LocateFixed" label={t("Jump to the open thread")} onPress={onJump} /> : null}
    </View>
  );
}

/** One plain action in the view menu: an icon and a label, 28px tall like the switch above it. */
function MenuAction({ c, icon, label, onPress }: { c: Colors; icon: string; label: string; onPress: () => void }) {
  const ease = useEase("background-color", 120);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(st) => [
        { flexDirection: "row", alignItems: "center", gap: 8, height: 28, marginHorizontal: -4, paddingHorizontal: 4, borderRadius: 6, backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent" },
        ease,
      ]}
    >
      <Icon name={icon} size={14} color={c.foregroundMuted} />
      <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

/**
 * The top of the list: the filter, always there, and the view menu at its right end. A tinted
 * icon says the view isn't the default one.
 */
export function ListBar({
  c,
  query,
  setQuery,
  compact,
  options,
  tuned,
}: {
  c: Colors;
  query: string;
  setQuery: (q: string) => void;
  compact: boolean;
  options: ReactNode;
  tuned: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchor = useRef<View>(null);
  const light = isLight(c.surface0);
  const ink = faint(c);
  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 4 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          height: 30,
          paddingLeft: 9,
          paddingRight: 3,
          borderRadius: corner(9),
          backgroundColor: light ? "rgba(255, 255, 255, 0.34)" : "rgba(255, 255, 255, 0.05)",
        }}
      >
        <Icon name="Search" size={13} color={ink} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t("Filter")}
          placeholderTextColor={ink}
          accessibilityLabel={t("Filter threads")}
          onKeyPress={(e) => {
            if ((e.nativeEvent as { key: string }).key === "Escape") setQuery("");
          }}
          style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, paddingVertical: 0, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
        />
        {query ? <RowButton c={c} ink={ink} icon="X" label={t("Clear filter")} onPress={() => setQuery("")} /> : null}
        <View ref={anchor} collapsable={false}>
          <RowButton c={c} size={24} ink={ink} icon="SlidersHorizontal" label={t("View options")} tone={tuned || open ? c.accent : undefined} onPress={() => setOpen((v) => !v)} />
        </View>
      </View>
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} compact={compact} width={280} maxHeight={300} align="end" label={t("View options")}>
        {options}
      </Popover>
    </View>
  );
}

/** The view menu under the funnel (Faro's own sidebar top): the filter, then the view options. */
export function ViewMenu({ c, query, setQuery, options, close }: { c: Colors; query: string; setQuery: (q: string) => void; options: ReactNode; close: () => void }) {
  const t = useT();
  const ink = faint(c);
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 38, paddingLeft: 14, paddingRight: 8 }}>
        <Icon name="ListFilter" size={14} color={ink} />
        <TextInput
          autoFocus
          value={query}
          onChangeText={setQuery}
          placeholder={t("Filter threads")}
          placeholderTextColor={ink}
          accessibilityLabel={t("Filter threads")}
          onSubmitEditing={close}
          onKeyPress={(e) => {
            if ((e.nativeEvent as { key: string }).key === "Escape" && query) setQuery("");
          }}
          style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 13, paddingVertical: 0, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
        />
        {query ? <RowButton c={c} ink={ink} icon="X" label={t("Clear filter")} onPress={() => setQuery("")} /> : null}
      </View>
      <View style={{ height: 1, backgroundColor: hairline(c) }} />
      {options}
    </View>
  );
}

/** What the list draws: the structure the hold keeps still while the pointer rests on it. */
export type ListSnapshot = {
  listBy: "time" | "project";
  filter: string;
  show: ShowFilter;
  needs: readonly WorkspaceRef[];
  dozing: readonly WorkspaceRef[];
  pinned: readonly WorkspaceRef[];
  groups: readonly ListGroup[];
};

export const shapeOfList = (v: ListSnapshot): string =>
  shapeOf([
    ["needs", v.needs.map((r) => r.key)],
    ["snoozed", v.dozing.map((r) => r.key)],
    ["pinned", v.pinned.map((r) => r.key)],
    ...v.groups.map((g): [string, string[]] => [g.key, g.items.map((r) => r.key)]),
  ]);

/** "New order waits while you read": floats under the filter, so the list never moves to fit it. */
export function OrderPill({ c, onShow, top = 42 }: { c: Colors; onShow: () => void; top?: number }) {
  const t = useT();
  return (
    <Enter style={{ position: "absolute", top, left: 12, right: 12, zIndex: 5 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Show the new order")}
        hitSlop={6}
        onPress={onShow}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          height: 28,
          paddingHorizontal: 10,
          borderRadius: 14,
          backgroundColor: alpha(c.accent, (s as Hover).hovered ? 0.2 : 0.14),
        })}
      >
        <Icon name="ArrowDownUp" size={13} color={c.accent} />
        <Text numberOfLines={1} style={{ flex: 1, color: accentInk(c), fontSize: 11.5, fontFamily: SANS }}>
          {t("New order waits while you read")}
        </Text>
        <Text style={{ color: accentInk(c), fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Show")}</Text>
      </Pressable>
    </Enter>
  );
}
