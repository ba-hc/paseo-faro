import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, useRpc, useWorkspaces, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { listProfiles } from "../../shared/contracts";
import type { MissionValues } from "../../shared/mission";
import { isTaste, readRecap } from "../../shared/recap";
import { swimlaneRead } from "../../shared/swimlane";
import { readSnooze } from "../../shared/waiting";
import { useCrewCount, useCrewProjects } from "../crew";
import { fuzzyHas } from "../fuzzy";
import { agentMatches } from "../graph";
import type { Translate } from "../i18n";
import { useCardPrs, useEvents, useLinks, useOverlaps } from "../mission-data";
import { byNeedRank, resolvedToday } from "../mission-state";
import { usePendingArchives } from "../pending";
import { useAnswered } from "../undo";
import { agentBucket, byActivity, folderName, isCaptain, isListed, type Bucket } from "../tokens";
import { useArm } from "../ui";
import { OLD_MS, unreadNow } from "./helpers";
import type { DoneFilter } from "./helpers";

export function useMissionData({
  host,
  t,
  prefs,
  q,
  doneFilter,
  doneProject,
  hidden,
}: {
  host: PluginScreenProps["host"];
  t: Translate;
  prefs: MissionValues;
  q: string;
  doneFilter: DoneFilter;
  doneProject: string | null;
  hidden: ReadonlySet<string>;
}) {
  const fetchProfiles = useRpc(listProfiles);
  const listed = (a: PluginAgentSnapshot) => isListed(a) && !isCaptain(a) && !hidden.has(a.id);

  const all = useAgents({ where: listed, orderBy: byActivity, groupBy: agentBucket });
  const answered = usePendingArchives();
  const snoozedRefs = useAgents({ where: (a) => listed(a) && agentBucket(a) === "needs" && !!readSnooze(a.metadata) });
  const snoozedIds = useMemo(() => new Set(snoozedRefs.map((r) => r.id)), [snoozedRefs]);
  const groups = useAgents({ where: (a) => listed(a) && agentMatches(a, q), orderBy: prefs.blockedFirst ? byNeedRank : byActivity, groupBy: agentBucket });
  const changedRefs = useWorkspaces({ where: (ws) => !!ws.diffStat && ws.diffStat.additions + ws.diffStat.deletions > 0 });
  const changed = useMemo(() => new Set(changedRefs.map((r) => r.key)), [changedRefs]);
  const done = (a: PluginAgentSnapshot) => listed(a) && agentBucket(a) === "rest";
  const doneProjects = useAgents({ where: done, groupBy: (a) => folderName(a.cwd) });
  const project = doneProject && doneProjects.some((g) => g.key === doneProject) ? doneProject : null;
  const rest = useAgents({
    where: (a) =>
      done(a) &&
      agentMatches(a, q) &&
      (!project || folderName(a.cwd) === project) &&
      (doneFilter !== "unread" || unreadNow(a)) &&
      (doneFilter !== "changes" || changed.has(a.workspace.key)),
    orderBy: (a, b) => Number(unreadNow(b)) - Number(unreadNow(a)) || byActivity(a, b),
  });
  const unreadGroups = useAgents({ where: (a) => listed(a) && unreadNow(a), groupBy: (a) => a.lastActivityAt });
  const unreadCount = unreadGroups.reduce((n, g) => n + g.items.length, 0);
  const oldDone = useAgents({ where: (a) => done(a) && !unreadNow(a) && Date.now() - Date.parse(a.lastActivityAt) > OLD_MS });
  const archiveArm = useArm();
  const childGroups = useAgents({ where: (a) => !!a.parentAgentId && !a.background, groupBy: (a) => a.parentAgentId! });
  const childCounts = useMemo(() => new Map(childGroups.map((g) => [String(g.key), g.items.length])), [childGroups]);
  const captains = useAgents({ where: isCaptain, orderBy: byActivity });
  const captain = captains[0] ?? null;
  const captainStatus = useAgent(captain ?? "", (a) => a.status);
  const captainSeen = useAgent(captain ?? "", (a) => a.lastActivityAt);
  const captainCwd = useAgent(captain ?? "", (a) => a.cwd);
  const captainWorkspace = useAgent(captain ?? "", (a) => a.workspaceId);
  const captainWorking = captainStatus === "running" || captainStatus === "initializing";
  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}), staleTime: 30_000 });
  // 1.25 Swimlane: the newest orchestrated job on this host. Polls every 5 s only while one runs.
  const fetchSwimlane = useRpc(swimlaneRead);
  const swimlane = useQuery({
    queryKey: ["faro-swimlane", host.id],
    queryFn: () => fetchSwimlane({}),
    staleTime: 5_000,
    refetchInterval: (query) => (query.state.data?.snapshot?.spans.some((s) => s.endMs === null) ? 5_000 : 60_000),
  });
  const tasteGroups = useAgents({ where: (a) => listed(a) && agentBucket(a) === "needs" && isTaste(readRecap(a.metadata)), groupBy: (a) => a.title?.trim() || "Untitled" });

  const cwdGroups = useAgents({ where: (a) => isListed(a) && !isCaptain(a), groupBy: (a) => a.cwd });
  // Sorted, so the PR query key doesn't change when only the agents' order does.
  const cwds = useMemo(() => cwdGroups.map((g) => String(g.key)).sort(), [cwdGroups]);
  const prs = useCardPrs(host.id, cwds);
  const pairs = useOverlaps(host.id);
  const { links, refresh: refreshLinks } = useLinks(host.id);
  const { events: decisionEvents } = useEvents(host.id, "decision", 200);
  const resolved = resolvedToday(decisionEvents, new Date()).length;
  const nameGroups = useAgents({ where: (a) => isListed(a), groupBy: (a) => `${a.id}\n${a.title?.trim() || ""}` });
  const nameMap = useMemo(
    () =>
      new Map(
        nameGroups.map((g) => {
          const [id, ...rest2] = String(g.key).split("\n");
          return [id!, rest2.join("\n")] as const;
        }),
      ),
    [nameGroups],
  );
  const nameOf = useCallback((id: string) => nameMap.get(id) || t("Untitled"), [nameMap, t]);
  const undoHidden = useAnswered();
  const visibleLinks = links.filter((l) => !undoHidden.has(l.id) && (!q || fuzzyHas(q, l.prompt)));
  const livePairs = useMemo(() => pairs.filter((p) => nameMap.has(p.a) && nameMap.has(p.b)), [pairs, nameMap]);
  const crewProjects = useCrewProjects();
  const crewStart = crewProjects[0]?.root ?? null;
  const crewCount = useCrewCount(host.id, crewStart);

  const items = (key: Bucket) => groups.find((g) => g.key === key)?.items ?? [];
  const allItems = (key: Bucket) => all.find((g) => g.key === key)?.items ?? [];
  const total = all.reduce((n, g) => n + g.items.length, 0);
  const shown = groups.reduce((n, g) => n + g.items.length, 0);

  return {
    all,
    answered,
    snoozedIds,
    groups,
    changed,
    doneProjects,
    project,
    rest,
    unreadGroups,
    unreadCount,
    oldDone,
    archiveArm,
    childCounts,
    captains,
    captain,
    captainStatus,
    captainSeen,
    captainCwd,
    captainWorkspace,
    captainWorking,
    profiles,
    swimlane: swimlane.data?.snapshot ?? null,
    tasteGroups,
    prs,
    pairs,
    links,
    refreshLinks,
    decisionEvents,
    resolved,
    nameMap,
    nameOf,
    visibleLinks,
    livePairs,
    crewProjects,
    crewStart,
    crewCount,
    items,
    allItems,
    total,
    shown,
  };
}
