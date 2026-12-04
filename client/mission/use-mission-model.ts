import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useOrderEnv, useOrders } from "../brief";
import { useT } from "../i18n";
import { markAgentsRead } from "../nav";
import { createFocusStore, type MissionCtxValue } from "../mission-peek";
import { ago } from "../tokens";
import { useMissionActions } from "./use-mission-actions";
import { useMissionData } from "./use-mission-data";
import { useMissionDerived } from "./use-mission-derived";
import { useMissionState } from "./use-mission-state";
import type { MissionMath } from "./math";

export function useMissionModel({ theme, layout, navigation, params, host, math }: PluginScreenProps & { math: MissionMath }) {
  const t = useT();
  const state = useMissionState({ theme, layout, navigation, params, host, math });
  const data = useMissionData({ host, t, prefs: state.prefs, q: state.q, doneFilter: state.doneFilter, doneProject: state.doneProject, hidden: state.hidden });
  const derived = useMissionDerived({ state, data, math });

  const skip = useMemo(() => new Set<string>([...state.hidden, ...data.answered, ...data.snoozedIds]), [state.hidden, data.answered, data.snoozedIds]);
  const env = useOrderEnv(data.prs, skip, state.hoverId);
  const orders = useOrders({ env, draft: state.draft, setDraft: state.setDraft });

  const { actions, submit, openContract, startLink, unlink, coordinate } = useMissionActions({
    navigation,
    archiveAgents: state.undoable.archive,
    setDraft: state.setDraft,
    draft: state.draft,
    openCaptain: state.openCaptain,
    targets: state.targets,
    linkAnchor: state.linkAnchor,
    setLinkFor: state.setLinkFor,
    profilesData: data.profiles.data as never,
    captain: data.captain,
    captainCwd: data.captainCwd ?? undefined,
    captainWorkspace: data.captainWorkspace ?? undefined,
    fresh: state.fresh,
    setFresh: state.setFresh,
    setBusy: state.setBusy,
    sendingRef: state.sendingRef,
    submittingRef: state.submittingRef,
    orders,
    linkBusy: state.linkBusy,
    setLinkBusy: state.setLinkBusy,
    refreshLinks: data.refreshLinks,
    pairBusy: state.pairBusy,
    setPairBusy: state.setPairBusy,
  });

  // NeedCell is memoised; `actions` is rebuilt whenever any of its many inputs moves (profiles, toast,
  // the undoable archive…), so the cells get one open callback that never changes and calls the latest.
  const openRef = useRef(actions.open);
  openRef.current = actions.open;
  const openNeed = useCallback((agent: PluginAgentSnapshot) => openRef.current(agent), []);

  const markAllRead = () => {
    markAgentsRead(data.unreadGroups.flatMap((g) => g.items.map((r) => ({ id: r.id, lastActivityAt: String(g.key) }))));
    state.markedCount.current = data.unreadCount;
    state.flashMarked();
  };
  const archiveOld = () => {
    if (!data.archiveArm.armed) {
      data.archiveArm.arm();
      return;
    }
    data.archiveArm.disarm();
    state.undoable.archive(data.oldDone.map((ref) => ({ ref, title: null })));
  };

  const status = !data.captain
    ? t("Your first task creates one.")
    : data.captainWorking || state.busy
      ? t("Looking across {n} agents…", { n: data.total })
      : t("Quiet · last active {time}", { time: t(ago(data.captainSeen ?? "")) });
  const briefOn = state.layoutPref === "board" || state.layoutPref === "list";
  const cols = math.gridColumns(state.contentW);
  const cell = state.contentW > 0 ? math.gridCell(state.contentW, cols) : 0;
  const toolsBelow = state.contentW > 0 && (state.wide ? state.contentW / 2 : state.contentW) < 470;

  // The keyboard's card and the brief's pointer go to the cards through their own store, so moving
  // them leaves the context value (and every memoised card that doesn't change) alone.
  const [focus] = useState(createFocusStore);
  useLayoutEffect(() => focus.set({ kbId: state.kbId, hoverId: state.hoverId }), [focus, state.kbId, state.hoverId]);

  const missionCtx: MissionCtxValue = useMemo(
    () => ({
      peek: state.peeks.api,
      focus,
      register: state.register,
      prs: data.prs,
      pairs: data.livePairs,
      line: state.prefs.line,
      onPairs: () => state.setPrefsRef.current({ sameFiles: true }),
      onLink: null,
      nameOf: data.nameOf,
      hold: state.holdLane,
    }),
    [state.peeks.api, focus, state.register, data.prs, data.livePairs, state.prefs.line, data.nameOf, state.holdLane],
  );

  return {
    ...state,
    ...data,
    ...derived,
    t,
    skip,
    env,
    orders,
    actions,
    openNeed,
    submit,
    openContract,
    startLink,
    unlink,
    coordinate,
    markAllRead,
    archiveOld,
    status,
    briefOn,
    cols,
    cell,
    toolsBelow,
    missionCtx,
    math,
  };
}

export type MissionModel = ReturnType<typeof useMissionModel>;
