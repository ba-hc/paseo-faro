import { Icon } from "@getpaseo/plugin/client/ui";
import { ScrollView, View } from "react-native";
import { EmptyState } from "../art";
import { AgentTree, MessageGraph, SectionLabel } from "../graph";
import { Enter, Loading } from "../ui";
import { anchorRect } from "../web";
import { MissionCaptain } from "./captain-section";
import { PairsStrip } from "./board-parts";
import { RadarStrip } from "../radar";
import { SomedaySection } from "../someday";
import { MissionBoard } from "./board-view";
import { CARD_R, MAX_W, REST_LIMIT } from "./helpers";
import { MissionListSection } from "./list";
import { useMissionModel } from "./model";
import { NeedCell } from "./board";
import { MoreLink } from "./parts";
import { ShowMore } from "./windowed";
import { accentInk } from "../tokens";
import { Swimlane, swimlaneVisible } from "./Swimlane";

export function MissionBody() {
  const m = useMissionModel();
  const { c, t, layoutPref, needs, needsWindow } = m;
  const nothingMatches = m.q && m.shown === 0 && m.total > 0;
  const listMore = m.items("rest").length > REST_LIMIT && !m.search;

  return (
    <ScrollView
      ref={m.scrollRef}
      onScroll={(e) => { m.scrollY.current = e.nativeEvent.contentOffset.y; }}
      scrollEventThrottle={32}
      contentContainerStyle={{ paddingHorizontal: m.pad, paddingBottom: 96, alignItems: "center" }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ width: "100%", maxWidth: MAX_W }} onLayout={(e) => m.setContentW(Math.round(e.nativeEvent.layout.width))}>
        {swimlaneVisible(m.swimlane, Date.now()) ? (
          <Enter key="swimlane">
            <Swimlane c={c} snapshot={m.swimlane} compact={m.layout.compact} />
          </Enter>
        ) : null}
        <MissionCaptain />
        {layoutPref === "board" && needs.length > 0 ? (
          <Enter key="inbox" delay={80} style={{ marginBottom: 18 }}>
            <View style={{ marginTop: 2, marginBottom: 6, marginHorizontal: 2 }}>
              <SectionLabel c={c} lead={<Icon name="Hand" size={14} color={c.statusWarning} />} label={t("Needs you")} count={m.needsAll.length} />
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: m.math.NEED_GAP }}>
              {needs.map((ref, i) => (
                <NeedCell key={ref.key} agentRef={ref} c={c} cell={m.cell} minWidth={m.math.NEED_MIN} delay={Math.min(i, 6) * 30} touch={m.touch} compact={m.layout.compact} onOpen={m.openNeed} first={i === 0} />
              ))}
            </View>
            {needsWindow.remaining > 0 ? <ShowMore remaining={needsWindow.remaining} onPress={needsWindow.showMore} color={accentInk(c)} /> : null}
          </Enter>
        ) : null}
        {layoutPref === "board" && m.prefs.sameFiles ? (
          <Enter>
            <PairsStrip c={c} pairs={m.livePairs} nameOf={m.nameOf} busy={m.pairBusy} onCoordinate={(p) => void m.coordinate(p)} />
          </Enter>
        ) : null}
        <SomedaySection c={c} hostId={m.host.id} touch={m.touch} open={m.params.someday === "1"} draft={m.params.draft} cwd={m.params.cwd} />
        {layoutPref === "board" ? <RadarStrip c={c} hostId={m.host.id} /> : null}
        {layoutPref === "tree" ? (
          <Enter delay={120}>
            <AgentTree c={c} q={m.q} count={m.total} touch={m.touch} onOpen={(agentId, serverId) => m.navigation?.openAgent({ agentId, serverId })} />
          </Enter>
        ) : layoutPref === "graph" ? (
          <Enter delay={120}>
            <MessageGraph c={c} hostId={m.host.id} touch={m.touch} onOpen={(agentId) => m.navigation?.openAgent({ agentId, serverId: m.host.id })} isShown={() => m.math.boxShows(anchorRect(m.searchRef.current), m.live.current.view.width, m.live.current.view.height)} />
          </Enter>
        ) : nothingMatches ? (
          <View style={{ borderRadius: CARD_R, backgroundColor: m.k.well }}>
            <EmptyState c={c} art="compass" title={t("No matching agents")} hint={t("Nothing matches “{q}” by title, project or provider.", { q: m.search.trim() })} action={{ label: t("Clear search"), icon: "X", onPress: () => m.setSearch("") }} />
          </View>
        ) : layoutPref === "list" ? (
          <MissionListSection
            c={c}
            listRefs={m.listRefs}
            actions={m.actions}
            wide={m.wide}
            touch={m.touch}
            q={m.q}
            extraFooter={
              m.listWindow.remaining > 0 || listMore ? (
                <>
                  {m.listWindow.remaining > 0 ? <ShowMore remaining={m.listWindow.remaining} onPress={m.listWindow.showMore} color={accentInk(c)} /> : null}
                  {listMore ? <MoreLink c={c} count={m.items("rest").length - REST_LIMIT} expanded={m.showAllRest} onToggle={() => m.setShowAllRest((v) => !v)} /> : null}
                </>
              ) : null
            }
            onClearSearch={() => m.setSearch("")}
          />
        ) : (
          <MissionBoard />
        )}
        {m.profiles.isLoading ? <Loading c={c} /> : null}
      </View>
    </ScrollView>
  );
}
