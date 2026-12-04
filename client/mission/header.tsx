import { Icon } from "@getpaseo/plugin/client/ui";
import { Fragment } from "react";
import { Text, TextInput, View } from "react-native";
import { RollLine, SLOT } from "../flair";
import { YourQueue } from "../load";
import { openFaro } from "../nav";
import { SANS, alpha } from "../tokens";
import { Button, Enter, IconButton, Kbd, Segmented, edge } from "../ui";
import { MAX_W } from "./helpers";
import { useMissionModel } from "./model";

export function MissionHeader() {
  const m = useMissionModel();
  const { c, k, t, layout, search, setSearch, searchFocused, setSearchFocused, openFirst, touch, pad } = m;

  const summaryParts = [
    { key: "needs", text: t("{n} need you", { n: SLOT }), n: m.allItems("needs").length },
    { key: "running", text: t("{n} working", { n: SLOT }), n: m.allItems("running").length },
    { key: "done", text: t("{n} done", { n: SLOT }), n: m.doneCount },
  ];
  const summary =
    m.total === 0 ? (
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>
        {t("No active agents.")}
      </Text>
    ) : (
      <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0, overflow: "hidden" }}>
        {summaryParts.map((p, i) => (
          <Fragment key={p.key}>
            {i ? <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{" · "}</Text> : null}
            <RollLine text={p.text} n={p.n} size={13} color={c.foregroundMuted} numberColor={p.key === "needs" && p.n ? c.foreground : c.foregroundMuted} numberWeight="500" />
          </Fragment>
        ))}
      </View>
    );

  const searchField = (
    <View
      style={{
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
        ...edge(`inset 0 0 0 1px ${searchFocused ? k.line : k.line2}${searchFocused ? `, 0 0 0 3px ${alpha(c.accent, 0.16)}` : ""}`),
      }}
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

  return (
    <View style={{ paddingTop: layout.compact ? 14 : 20, paddingBottom: 14, paddingHorizontal: pad, alignItems: "center" }}>
      <Enter style={{ width: "100%", maxWidth: MAX_W, ...(layout.compact ? { gap: 10 } : { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", columnGap: 8, rowGap: 10 }) }}>
        {titleBlock}
        {layout.compact ? null : <View style={{ flex: 1 }} />}
        {layout.compact ? tools : <View style={{ marginTop: -2 }}>{tools}</View>}
      </Enter>
    </View>
  );
}
