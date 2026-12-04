import { Icon } from "@getpaseo/plugin/client/ui";
import { Platform, Text, TextInput, View, type ViewStyle } from "react-native";
import { RollLine, SLOT } from "../flair";
import { YourQueue } from "../load";
import { openFaro } from "../nav";
import { SANS, accentInk, alpha, isLight, neutral, type Colors } from "../tokens";
import { Button, Dot, Enter, IconButton, Kbd, Segmented, dataAttr, edge, useEase, useReducedMotion } from "../ui";
import { useT } from "../i18n";
import { depthTokens, specularTop } from "../ui/depth";
import { telemetryCells, telemetryCollapsed, type TelemetryCell } from "./telemetry";
import { MAX_W } from "./helpers";
import { useMissionModel } from "./model";

const WEB = Platform.OS === "web";

/** Micro-labels: 10.5 px, uppercase, +0.07em tracking (Taste v2.5). */
const MICRO_LABEL = { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.07 * 10.5, textTransform: "uppercase", fontFamily: SANS } as const;

export function MissionHeader() {
  const m = useMissionModel();
  const { c, k, t, layout, search, setSearch, searchFocused, setSearchFocused, openFirst, touch, pad } = m;
  const reduce = useReducedMotion();
  const focusEase = useEase("box-shadow", 180);

  const summary =
    m.total === 0 ? (
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>
        {t("No active agents.")}
      </Text>
    ) : null;

  const searchField = (
    <View
      style={[{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 30,
        width: layout.compact ? undefined : 200,
        flex: layout.compact ? 1 : undefined,
        minWidth: 0,
        paddingLeft: 10,
        paddingRight: 5,
        borderRadius: 9,
        backgroundColor: k.well,
        // Same two shadow layers focused or not (the halo only goes transparent), so the ring eases instead of snapping.
        ...edge(`inset 0 0 0 1px ${searchFocused ? k.line : k.line2}, 0 0 0 3px ${alpha(c.accent, searchFocused ? 0.16 : 0)}`),
      } as ViewStyle, focusEase]}
    >
      <Icon name="Search" size={14} color={c.foregroundMuted} />
      <TextInput
        ref={m.searchRef as never}
        value={search}
        onChangeText={setSearch}
        onFocus={() => setSearchFocused(true)}
        onBlur={() => setSearchFocused(false)}
        onSubmitEditing={openFirst}
        onKeyPress={(event) => {
          if ((event.nativeEvent as { key: string }).key !== "Escape") return;
          event.preventDefault?.();
          if (search) setSearch("");
          else m.searchRef.current?.blur();
        }}
        returnKeyType="search"
        placeholder={t("Search")}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={t("Search agents")}
        style={{ flex: 1, minWidth: 0, height: 30, paddingVertical: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
      />
      {search ? (
        <IconButton c={c} icon="X" label={t("Clear search")} size={20} onPress={() => setSearch("")} />
      ) : touch || searchFocused ? null : (
        <Kbd c={c}>/</Kbd>
      )}
    </View>
  );

  const tools = (
    <View style={{ flexDirection: "row", flexWrap: layout.compact ? "wrap" : "nowrap", alignItems: "center", gap: 8, flexGrow: layout.compact ? 1 : 0, minWidth: 0 }}>
      <Segmented
        c={c}
        stretch={false}
        label={t("Mission view")}
        value={m.layoutPref}
        onChange={m.setLayoutPref}
        options={[
          { key: "board", label: t("Board") },
          { key: "list", label: t("List") },
          { key: "tree", label: t("Tree") },
          { key: "graph", label: t("Graph") },
        ]}
      />
      {searchField}
      <Button c={c} variant="primary" size={layout.compact ? "sm" : "md"} icon="Plus" label={layout.compact ? undefined : t("New task")} accessibilityLabel={t("New task")} onPress={() => openFaro("home")} />
    </View>
  );

  const titleBlock = (
    <View style={{ gap: 5, flexShrink: 1, minWidth: 0 }}>
      <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "flex-start" : "baseline", gap: layout.compact ? 2 : 14, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ flexShrink: 0, color: c.foreground, fontSize: 22, fontWeight: "600", letterSpacing: -0.55, fontFamily: SANS }}>
          {t("Mission Control")}
        </Text>
        {summary}
      </View>
      <YourQueue c={c} />
    </View>
  );

  const ribbon =
    m.total === 0 ? null : (
      <TelemetryRibbon
        c={c}
        width={m.contentW}
        cells={telemetryCells({ needs: m.allItems("needs").length, working: m.allItems("running").length, done: m.doneCount, fleet: m.total, reducedMotion: reduce })}
      />
    );

  return (
    <View style={{ paddingTop: layout.compact ? 14 : 20, paddingBottom: 14, paddingHorizontal: pad, alignItems: "center" }}>
      <Enter style={{ width: "100%", maxWidth: MAX_W, ...(layout.compact ? { gap: 10 } : { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", columnGap: 8, rowGap: 10 }) }}>
        {titleBlock}
        {layout.compact ? null : <View style={{ flex: 1 }} />}
        {layout.compact ? tools : <View style={{ marginTop: -2 }}>{tools}</View>}
        {ribbon ? <View style={{ width: "100%", flexBasis: "100%" }}>{ribbon}</View> : null}
      </Enter>
    </View>
  );
}

/** A cell's dot colour: the status tone, or a quiet grey at zero. */
function toneColor(c: Colors, tone: TelemetryCell["tone"]): string {
  return tone === "warning" ? c.statusWarning : tone === "accent" ? c.accent : tone === "success" ? c.statusSuccess : c.foregroundMuted;
}

/**
 * The "Torre de Control" ribbon: Needs you · Working · Done · Fleet on one glass strip, each a dot,
 * a label and a count. Working's dot pulses while agents work (still under reduced motion). Under
 * 560 px it folds to a 2×2 grid so a phone keeps every count readable.
 */
export function TelemetryRibbon({ c, cells, width }: { c: Colors; cells: readonly TelemetryCell[]; width: number }) {
  const t = useT();
  const light = isLight(c.surface0);
  const k = neutral(light);
  const collapsed = telemetryCollapsed(width);
  const label = cells.map((x) => `${t(x.label)} ${x.n}`).join(" · ");
  return (
    <View
      testID="faro-mission-telemetry"
      ref={WEB ? (dataAttr("data-faro-depth", "surface") as never) : undefined}
      accessibilityRole="summary"
      accessibilityLabel={`${t("Mission telemetry")}: ${label}`}
      style={{
        flexDirection: "row",
        flexWrap: collapsed ? "wrap" : "nowrap",
        marginTop: 2,
        borderRadius: 12,
        backgroundColor: k.raised,
        overflow: "hidden",
        // Liquid Glass 2.0: a crisp specular line along the top edge over the resting surface shadow.
        ...edge(`${specularTop(light)}, ${depthTokens(c.surface0, c.accent).surface.shadow}`),
      }}
    >
      {cells.map((cell, i) => {
        const tone = toneColor(c, cell.tone);
        const divider = collapsed ? i % 2 === 1 : i > 0;
        const below = collapsed && i >= 2;
        return (
          <View
            key={cell.key}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              minHeight: 40,
              paddingHorizontal: 12,
              paddingVertical: 7,
              minWidth: 0,
              ...(collapsed ? { width: "50%" } : { flex: 1 }),
              borderLeftWidth: divider ? 1 : 0,
              borderLeftColor: k.line2,
              borderTopWidth: below ? 1 : 0,
              borderTopColor: k.line2,
            } as ViewStyle}
          >
            <Dot color={tone} live={cell.pulse} size={7} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, ...MICRO_LABEL, fontVariant: ["tabular-nums"] }}>
              {t(cell.label)}
            </Text>
            <View style={{ flex: 1 }} />
            {/* Counts sit right-aligned in a fixed slot, so the columns line up as the numbers roll. */}
            <View style={{ minWidth: 28, alignItems: "flex-end" }}>
              <RollLine text={SLOT} n={cell.n} size={15} color={c.foreground} numberColor={cell.strong ? (cell.tone === "accent" ? accentInk(c) : c.foreground) : c.foreground} numberWeight={cell.strong ? "700" : "600"} />
            </View>
          </View>
        );
      })}
    </View>
  );
}
