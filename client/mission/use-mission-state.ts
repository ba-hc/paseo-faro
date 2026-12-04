import { useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWindowDimensions, type ScrollView, type View } from "react-native";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { faroDevice } from "../../shared/contracts";
import { faroMission, type MissionValues } from "../../shared/mission";
import { useDraft } from "../draft";
import { useT } from "../i18n";
import { useFlash } from "../motion";
import { shareNavigation, useCoarsePointer, useReadMarks } from "../nav";
import { usePeeks, type PeekTarget } from "../peek";
import { isLight, neutral } from "../tokens";
import { morph } from "../ui";
import { installCaptainShortcut, isMacKeys } from "../web";
import { DEFAULT_PREFS, useUndoableArchive, type DoneFilter, type MissionView } from "./helpers";
import type { MissionMath } from "./math";

export function useMissionState({ theme, layout, navigation, params, host, math }: PluginScreenProps & { math: MissionMath }) {
  const t = useT();
  const device = useSettings(faroDevice);
  const missionSettings = useSettings(faroMission);
  const prefs = missionSettings.status === "ready" ? missionSettings.values : DEFAULT_PREFS;
  const c = theme.colors;
  const k = neutral(isLight(c.surface0));
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const view = useWindowDimensions();
  useReadMarks();
  const undoable = useUndoableArchive(t);
  const hidden = undoable.hidden;

  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const q = search.trim().toLowerCase();
  const [doneFilter, setDoneFilter] = useState<DoneFilter>("all");
  const [doneProject, setDoneProject] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [contentW, setContentW] = useState(0);

  const [draft, setDraft] = useDraft("captain", params.prompt ?? "");
  useEffect(() => {
    if (params.prompt) setDraft(params.prompt);
  }, [params.prompt]);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const sendingRef = useRef(false);
  const submittingRef = useRef(false);
  const [showAllRest, setShowAllRest] = useState(false);
  const inputRef = useRef<{ focus(): void } | null>(null);
  const searchRef = useRef<{ focus(): void; blur(): void } | null>(null);
  const rootRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const openCaptain = useCallback(() => inputRef.current?.focus(), []);
  useEffect(() => installCaptainShortcut(openCaptain), [openCaptain]);
  const captainKeys = isMacKeys() ? "⌘J" : "Ctrl J";

  const peeks = usePeeks(prefs.peek && !touch);
  const targets = useRef(new Map<string, PeekTarget>());
  const register = useCallback((id: string, target: PeekTarget | null) => {
    if (target) targets.current.set(id, target);
    else targets.current.delete(id);
  }, []);
  const [kbId, setKbId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [laneHeld, setLaneHeld] = useState(false);

  const [crewOpen, setCrewOpen] = useState(false);
  const [crewLine, setCrewLine] = useState<string | null>(null);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const crewRef = useRef<View>(null);
  const resolvedRef = useRef<View>(null);
  const [linkFor, setLinkFor] = useState<PluginAgentSnapshot | null>(null);
  const linkAnchor = useRef<unknown>(null);
  const [linkBusy, setLinkBusy] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState<string | null>(null);

  const layoutPref: MissionView = device.status === "ready" ? device.values.missionLayout : "board";
  const setLayoutPref = (value: MissionView) => {
    if (device.status === "ready") morph(() => void device.save({ ...device.values, missionLayout: value }, device.revision).catch(() => undefined));
  };
  const setPrefs = (patch: Partial<MissionValues>) => {
    if (missionSettings.status === "ready") void missionSettings.save({ ...missionSettings.values, ...patch }, missionSettings.revision).catch(() => undefined);
  };
  const setPrefsRef = useRef(setPrefs);
  setPrefsRef.current = setPrefs;
  const heldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdLane = useCallback((on: boolean) => {
    if (heldTimer.current) clearTimeout(heldTimer.current);
    if (on) setLaneHeld(true);
    else heldTimer.current = setTimeout(() => setLaneHeld(false), 200);
  }, []);
  useEffect(() => () => { if (heldTimer.current) clearTimeout(heldTimer.current); }, []);
  const wide = contentW > 0 ? contentW >= math.WIDE_MIN : !layout.compact;

  const [marked, flashMarked] = useFlash();
  const markedCount = useRef(0);

  return {
    t,
    c,
    k,
    device,
    missionSettings,
    prefs,
    layout,
    navigation,
    params,
    host,
    touch,
    view,
    undoable,
    hidden,
    search,
    setSearch,
    searchFocused,
    setSearchFocused,
    q,
    doneFilter,
    setDoneFilter,
    doneProject,
    setDoneProject,
    projectsOpen,
    setProjectsOpen,
    contentW,
    setContentW,
    draft,
    setDraft,
    fresh,
    setFresh,
    busy,
    setBusy,
    sendingRef,
    submittingRef,
    showAllRest,
    setShowAllRest,
    inputRef,
    searchRef,
    rootRef,
    scrollRef,
    scrollY,
    openCaptain,
    captainKeys,
    peeks,
    targets,
    register,
    kbId,
    setKbId,
    hoverId,
    setHoverId,
    laneHeld,
    crewOpen,
    setCrewOpen,
    crewLine,
    setCrewLine,
    resolvedOpen,
    setResolvedOpen,
    crewRef,
    resolvedRef,
    linkFor,
    setLinkFor,
    linkAnchor,
    linkBusy,
    setLinkBusy,
    pairBusy,
    setPairBusy,
    layoutPref,
    setLayoutPref,
    setPrefs,
    setPrefsRef,
    holdLane,
    wide,
    marked,
    flashMarked,
    markedCount,
  };
}
