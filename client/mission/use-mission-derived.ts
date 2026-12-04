import { useEffect, useRef } from "react";
import { laneOrder } from "../../shared/mission";
import { anchorRect, installKeys } from "../web";
import { REST_LIMIT, useStalled } from "./helpers";
import type { MissionMath } from "./math";
import { kbAct, kbMove, kbStarts } from "../mission-state";
import type { useMissionData } from "./use-mission-data";
import type { useMissionState } from "./use-mission-state";
import { useWindowedRows } from "./windowed";

export function useMissionDerived({ state, data, math }: { state: ReturnType<typeof useMissionState>; data: ReturnType<typeof useMissionData>; math: MissionMath }) {
  const { layout, layoutPref, navigation, prefs, search, showAllRest, touch, view, kbId, setKbId, targets, peeks, scrollRef, scrollY } = state;
  const { items, allItems, rest } = data;

  const pad = layout.compact ? 16 : 24;
  const needsAll = items("needs").filter((ref) => !data.snoozedIds.has(ref.id) && !data.answered.has(ref.id));
  const stalled = useStalled(prefs.blockedFirst);
  const runningRaw = items("running");
  const lastLane = useRef<string[] | null>(null);
  const laneIds = laneOrder(runningRaw.map((r) => r.id), stalled, { first: prefs.blockedFirst, hold: state.laneHeld, prev: lastLane.current });
  if (!state.laneHeld) lastLane.current = laneIds;
  const byRunId = new Map(runningRaw.map((r) => [r.id, r]));
  const runningAll = laneIds.map((id) => byRunId.get(id)!).filter(Boolean);
  const filtering = !!data.project || state.doneFilter !== "all";
  const restAll = showAllRest || search || filtering ? rest : rest.slice(0, REST_LIMIT);
  const listRestAll = showAllRest || search ? items("rest") : items("rest").slice(0, REST_LIMIT);
  const doneCount = allItems("rest").length;
  const listRefsAll = [...needsAll, ...runningAll, ...listRestAll];

  const needsWindow = useWindowedRows(needsAll, (r) => r.key, kbId);
  const runningWindow = useWindowedRows(runningAll, (r) => r.key, kbId);
  const restWindow = useWindowedRows(restAll, (r) => r.key, kbId);
  const listWindow = useWindowedRows(listRefsAll, (r) => r.key, kbId);
  const needs = needsWindow.rows;
  const running = runningWindow.rows;
  const restShown = restWindow.rows;
  const listRefs = listWindow.rows;

  const lanes = layoutPref === "list" ? [listRefs.map((r) => r.id)] : layoutPref === "board" ? [needs.map((r) => r.id), running.map((r) => r.id), restShown.map((r) => r.id)] : [];
  const live = useRef({ lanes, kbId, board: layoutPref === "board", peeks, view, host: state.host.id, navigation, touch });
  live.current = { lanes, kbId, board: layoutPref === "board", peeks, view, host: state.host.id, navigation, touch };
  const kbRows = lanes.flat().join("|");
  useEffect(() => {
    if (kbId && !lanes.flat().includes(kbId)) setKbId(null);
  }, [kbRows]);

  const reveal = (id: string) => {
    const node = targets.current.get(id)?.anchor.current;
    const card = anchorRect(node);
    const pane = anchorRect(scrollRef.current);
    if (!card || !pane) return;
    const top = pane.y + 12;
    const bottom = pane.y + pane.h - 72;
    if (card.y < top) scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + (card.y - top)), animated: true });
    else if (card.y + card.h > bottom) scrollRef.current?.scrollTo({ y: scrollY.current + (card.y + card.h - bottom), animated: true });
  };

  useEffect(() => {
    if (touch) return;
    return installKeys((key) => {
      const on = () => math.boxShows(anchorRect(state.searchRef.current), live.current.view.width, live.current.view.height);
      if (math.slashFocuses(key)) {
        if (!on()) return false;
        state.searchRef.current?.focus();
        return true;
      }
      const act = kbAct(key);
      const now = live.current;
      if (!act || !now.lanes.flat().length || !on()) return false;
      if (act === "leave") {
        if (now.peeks.target) { now.peeks.api.close(); return true; }
        if (now.kbId) { setKbId(null); return true; }
        return false;
      }
      if (now.kbId === null && !kbStarts(act)) return false;
      if (act === "look") {
        const tgt = targets.current.get(now.kbId!);
        if (!tgt) return false;
        if (tgt.key.startsWith("grid:")) return true;
        if (now.peeks.target?.key === tgt.key) now.peeks.api.close();
        else now.peeks.api.openFor(tgt);
        return true;
      }
      if (act === "open") {
        if (!now.kbId) return false;
        now.navigation?.openAgent({ agentId: now.kbId, serverId: now.host });
        return true;
      }
      const next = kbMove(now.lanes, now.kbId, act);
      if (!next) return false;
      setKbId(next);
      reveal(next);
      const tgt = targets.current.get(next);
      if (now.peeks.target && tgt) now.peeks.api.openFor(tgt);
      return true;
    });
  }, [touch]);

  const openFirst = () => {
    const first = needs[0] ?? running[0] ?? (layoutPref === "list" ? listRefs[0] : restShown[0]);
    if (state.q && first) navigation?.openAgent({ agentId: first.id, serverId: first.hostId });
  };

  return {
    pad,
    needs,
    needsAll,
    needsWindow,
    running,
    runningAll,
    runningWindow,
    restShown,
    restShownWindow: restWindow,
    listRefs,
    listRefsAll,
    listWindow,
    filtering,
    doneCount,
    lanes,
    live,
    byRunId,
    reveal,
    openFirst,
  };
}
