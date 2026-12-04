import { View } from "react-native";
import { EmptyState } from "../art";
import { Collapse } from "../motion";
import type { LinkRow } from "../mission-data";
import { QueuedCard } from "../mission-link";
import { ToggleChip } from "../mission-chips";
import { openFaro } from "../nav";
import { RadarChip } from "../radar";
import { Button, Enter, IconButton } from "../ui";
import { FilterTab } from "./bits";
import { BoardCard, Lane } from "./board";
import { REST_LIMIT } from "./helpers";
import { useMissionModel } from "./model";
import { MoreLink } from "./parts";
import { ShowMore } from "./windowed";
import { accentInk } from "../tokens";

export function MissionBoard() {
  const m = useMissionModel();
  const { c, t, prefs, setPrefs, running, runningAll, runningWindow, rest, restShown, restShownWindow, doneCount, filtering, actions, childCounts, touch, wide, toolsBelow } = m;

  const doneTools =
    doneCount > 0 ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2, flexShrink: 1, minWidth: 0 }}>
        <FilterTab c={c} label={t("All")} on={m.doneFilter === "all"} onPress={() => m.setDoneFilter("all")} />
        <FilterTab c={c} label={t("Unread")} on={m.doneFilter === "unread"} onPress={() => m.setDoneFilter("unread")} accessibilityLabel={t("Unread only")} />
        <FilterTab c={c} label={t("Changes")} on={m.doneFilter === "changes"} onPress={() => m.setDoneFilter("changes")} accessibilityLabel={t("Has changes")} />
        {m.doneProjects.length > 1 ? (
          <FilterTab c={c} label={m.project ?? t("All projects")} trailing="ChevronDown" on={!!m.project} onPress={() => m.setProjectsOpen((v) => !v)} accessibilityLabel={t("Project: {project}. Change", { project: m.project ?? t("All projects") })} />
        ) : null}
        {m.marked ? (
          <IconButton c={c} icon="Check" tone={c.statusSuccess} label={t("Marked {n} read", { n: m.markedCount.current })} size={24} onPress={() => undefined} />
        ) : m.unreadCount > 0 ? (
          <IconButton c={c} icon="CheckCheck" label={t("Mark all read")} size={24} onPress={m.markAllRead} />
        ) : null}
        {m.oldDone.length > 0 ? (
          m.archiveArm.armed ? (
            <Button c={c} size="xs" armed icon="Archive" label={t("Archive {n}? Tap again", { n: m.oldDone.length })} accessibilityLabel={t("Archive {n} finished, read agents idle for over a day", { n: m.oldDone.length })} onPress={m.archiveOld} />
          ) : (
            <IconButton c={c} icon="Archive" label={t("Archive old done")} size={24} onPress={m.archiveOld} />
          )
        ) : null}
      </View>
    ) : undefined;

  const workTools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
      <ToggleChip c={c} icon="ArrowUpNarrowWide" label={t("Blocked first")} on={prefs.blockedFirst} onPress={() => setPrefs({ blockedFirst: !prefs.blockedFirst })} accessibilityLabel={t("Blocked first: failures and stopped threads go to the top")} />
      {m.livePairs.length ? <ToggleChip c={c} icon="Files" label={t("Same files")} count={m.livePairs.length} on={prefs.sameFiles} onPress={() => setPrefs({ sameFiles: !prefs.sameFiles })} accessibilityLabel={t("Same files: threads that edit the same files")} /> : null}
      <RadarChip c={c} hostId={m.host.id} />
    </View>
  );

  const laneEmpty = (key: "running" | "rest") =>
    m.q || (key === "rest" && filtering) ? (
      <EmptyState c={c} compact art="compass" title={t("No matches.")} action={m.q ? { label: t("Clear search"), icon: "X", onPress: () => m.setSearch("") } : undefined} />
    ) : key === "running" ? (
      <EmptyState c={c} compact art="radar" title={t("Nothing running.")} action={{ label: t("New task"), icon: "Plus", onPress: () => openFaro("home") }} />
    ) : (
      <EmptyState c={c} compact art="lighthouse" title={t("Nothing finished yet.")} />
    );

  const queued = (link: LinkRow) => (
    <Enter key={`link:${link.id}`}>
      <QueuedCard c={c} link={link} afterTitle={m.byRunId.has(link.after) ? m.nameOf(link.after) : null} busy={m.linkBusy === link.id} onStart={() => void m.startLink(link.id)} onUnlink={() => m.unlink(link)} />
    </Enter>
  );
  const orphanLinks = m.visibleLinks.filter((l) => !m.byRunId.has(l.after));

  return (
    <Enter delay={120} style={{ flexDirection: wide ? "row" : "column", gap: 14, alignItems: wide ? "flex-start" : "stretch" }}>
      <Lane c={c} wide={wide} state="work" title={t("Working")} count={runningAll.length} tools={toolsBelow ? undefined : workTools} below={toolsBelow ? <View style={{ paddingHorizontal: 4 }}>{workTools}</View> : undefined}>
        {running.length === 0 && orphanLinks.length === 0
          ? laneEmpty("running")
          : [
              ...orphanLinks.map(queued),
              ...running.flatMap((ref, i) => [
                <Enter key={ref.key} delay={Math.min(i, 6) * 25}>
                  <BoardCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} touch={touch} />
                </Enter>,
                ...m.visibleLinks.filter((l) => l.after === ref.id).map(queued),
              ]),
              runningWindow.remaining > 0 ? <ShowMore key="running-more" remaining={runningWindow.remaining} onPress={runningWindow.showMore} color={accentInk(c)} /> : null,
            ]}
      </Lane>
      <Lane
        c={c}
        wide={wide}
        state="done"
        title={t("Done")}
        count={rest.length}
        tools={toolsBelow ? undefined : doneTools}
        below={
          <>
            {toolsBelow && doneTools ? <View style={{ paddingHorizontal: 4 }}>{doneTools}</View> : null}
            <Collapse open={m.projectsOpen && m.doneProjects.length > 1}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2, paddingHorizontal: 4, paddingBottom: 2 }}>
                <FilterTab c={c} label={t("All projects")} on={!m.project} onPress={() => { m.setDoneProject(null); m.setProjectsOpen(false); }} />
                {m.doneProjects.map((g) => (
                  <FilterTab key={String(g.key)} c={c} label={`${String(g.key)} ${g.items.length}`} on={m.project === g.key} onPress={() => { m.setDoneProject((p) => (p === g.key ? null : String(g.key))); m.setProjectsOpen(false); }} accessibilityLabel={t("Only {project}", { project: String(g.key) })} />
                ))}
              </View>
            </Collapse>
          </>
        }
      >
        {restShown.length === 0
          ? laneEmpty("rest")
          : restShown.map((ref, i) => (
              <Enter key={ref.key} delay={Math.min(i, 8) * 18}>
                <BoardCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} touch={touch} />
              </Enter>
            ))}
        {restShownWindow.remaining > 0 ? <ShowMore remaining={restShownWindow.remaining} onPress={restShownWindow.showMore} color={accentInk(c)} /> : null}
        {rest.length > REST_LIMIT && !m.search && !filtering ? <MoreLink c={c} count={rest.length - REST_LIMIT} expanded={m.showAllRest} onToggle={() => m.setShowAllRest((v) => !v)} /> : null}
      </Lane>
    </Enter>
  );
}
