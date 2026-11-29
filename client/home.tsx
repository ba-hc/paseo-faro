import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspaces, type AgentRef, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import {
  LABEL_ROLE,
  ROLE_SWARM,
  ROUTE_META,
  SWARM_META,
  faroSettings,
  listProfiles,
  prepareFolder,
  readIssue,
  routeTask,
  startCouncil,
  type FaroProfile,
  type RoutePickOut,
} from "../shared/contracts";
import { seatsFor, type CouncilPack } from "../shared/council";
import { classify } from "../shared/router";
import { slugify } from "../shared/slug";
import { ArenaPanel, ModelPanel, ModelTile, ModelTrigger, launchOf, matches, optionLaunch, profileLaunch, triggerFor, useModels, type Launch, type ModelChoice } from "./picker";
import { enterSends, firstPlaceholder, mergeProjects, presetName, projectFromKey, projectKey, recentProjects, samePreset, submitBlocker, type HomeProject, type PresetShape } from "./logic";
import { useNeedsYou } from "./sidebar";
import { FARO_THEMES, type FaroThemeKey } from "./themes";
import { R, SANS, T, agentBucket, alpha, ago, bucketTone, folderName, hairline, isLight, isListed, isUnread, modelLabel, type Colors, type Hover } from "./tokens";
import { Card, Chip, Dot, Enter, IconButton, Label, LinkButton, Mark, Segmented, Sheen, edge, glass, liquid, useEase } from "./ui";
import { onHomeProject, openFaro, shareNavigation, takeHomeProject } from "./nav";
import { activeFaroTheme, currentThemeKey, switchTheme } from "./web";
import { ProjectSelector } from "./home/ProjectSelector";
import { CouncilSetup } from "./home/CouncilSetup";
import { MAX_PRESETS, PresetBar } from "./home/PresetBar";
import { ThemeGallery } from "./home/ThemeGallery";
import { COUNCIL_STARTERS, HEADLINES, MODES, PLAN_FIRST, STARTERS, type Mode } from "./home/constants";
import { WandPanel } from "./home/Wand";
import { shapePrompt, type Shape } from "./composer";
import { useT } from "./i18n";
import { useDraft } from "./draft";
import { ELEMENT_TAG, elementPrompt, parseElement, speechRecognizer, structureDictation } from "./bridge";

const ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+\S*$/;

/** A stable empty list, so the merged projects memo holds while the list loads. */
const NO_PROJECTS: never[] = [];

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "Late night";
  if (hour < 13) return "Good morning";
  if (hour < 20) return "Good afternoon";
  return "Good evening";
}

/** The one DOM call Home needs; the app's TS config has no DOM lib. */
declare const window: { addEventListener(type: "keydown", fn: (e: { key: string }) => void): void; removeEventListener(type: "keydown", fn: (e: { key: string }) => void): void };

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

function useAppQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

/** The config and metadata for an agent Faro routed. */
function routedAgent(pick: RoutePickOut, kind: string) {
  return {
    config: { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) },
    metadata: {
      [ROUTE_META.lane]: pick.label,
      [ROUTE_META.kind]: kind,
      [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") || "best available",
    } as Record<string, string>,
  };
}

// ── Recent thread row ─────────────────────────────────────────────────────────────────────────

function RecentRow({ agentRef, c, first, onOpen }: { agentRef: AgentRef; c: Colors; first: boolean; onOpen: (id: string, host: string) => void }) {
  const agent = useAgent(agentRef);
  const t = useT();
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <View>
      {first ? null : <View style={{ height: 1, marginLeft: 47, backgroundColor: hairline(c) }} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Open {title}", { title: agent.title ?? t("thread") })}
        onPress={() => onOpen(agent.id, agent.hostId)}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 11,
          minHeight: 52,
          paddingVertical: 9,
          paddingHorizontal: 14,
          backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.04) : "transparent",
        })}
      >
        <Mark seed={agent.id} size={22} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.body, fontWeight: isUnread(agent) ? "600" : "500", fontFamily: SANS }}>
            {agent.title?.trim() || t("Untitled")}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, marginTop: 1, fontFamily: SANS }}>
            {`${folderName(agent.cwd)} · ${modelLabel(agent.provider, agent.model)}`}
          </Text>
        </View>
        {bucket !== "rest" ? <Dot color={tone.color} live={bucket === "running"} /> : isUnread(agent) ? <Dot color={c.accent} size={6} /> : null}
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontVariant: ["tabular-nums"], minWidth: 34, textAlign: "right", fontFamily: SANS }}>
          {t(ago(agent.lastActivityAt))}
        </Text>
      </Pressable>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────────────────────

export function HomeScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const queryClient = useAppQueryClient();
  const fetchProfiles = useRpc(listProfiles);
  const prepare = useRpc(prepareFolder);
  const fetchRoute = useRpc(routeTask);
  const settings = useSettings(faroSettings);
  const c = theme.colors;
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const display = (activeFaroTheme(c.surface0) ?? FARO_THEMES[0]!).display;
  const light = isLight(c.surface0);
  const t = useT();
  const g = glass(c);
  // Phones and compact panes have no hover: row actions (preset rename and remove) always show.
  const touch = Platform.OS !== "web" || layout.compact;
  const heroShadow = light ? "rgba(255, 255, 255, 0.55)" : "rgba(0, 0, 0, 0.45)";
  // Over a painting or a custom image the headline can land on a busy patch: give it a soft
  // glass capsule so it always reads. Plain and colour-field backdrops don't need one.
  const busyBackdrop = settings.status === "ready" && (settings.values.backdrop === "painting" || !!settings.values.wallpaperPath.trim());
  const tabEase = useEase("background-color, box-shadow", 200);

  const modeOf = (value: string | undefined): Mode | null => (["chat", "project", "new", "swarm", "council"] as const).find((m) => m === value) ?? null;
  const [mode, setModeState] = useState<Mode>(modeOf(params.mode) ?? "chat");
  const [name, setName] = useState(params.name ?? "");
  // The draft survives a reload on this device; a prompt passed in (a link, Command Center) wins.
  const [prompt, setPromptRaw] = useDraft("home", params.prompt ?? "");
  /** A pasted DOM-bridge line becomes a brief about that element. */
  const setPrompt = (next: string) => {
    if (next.includes(ELEMENT_TAG)) {
      const el = parseElement(next);
      if (el) {
        const before = next.slice(0, next.indexOf(ELEMENT_TAG)).trimEnd();
        setPromptRaw(before ? `${before}\n\n${elementPrompt(el)}` : elementPrompt(el));
        return;
      }
    }
    setPromptRaw(next);
  };
  /** An imported issue's brief and the mode it suggests; the mode applies while the brief is unchanged. */
  const [intake, setIntake] = useState<{ prompt: string; kind: "plan" | "build" | "debug" | "review" | "ui" | "explore" | "quick"; number: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const fetchIssue = useRpc(readIssue);
  const recognizer = useMemo(() => (Platform.OS === "web" ? speechRecognizer() : null), []);
  const [listening, setListening] = useState(false);
  /** What the recognizer is hearing right now, before it settles into words. */
  const [interim, setInterim] = useState("");
  // Leaving Home turns the microphone off; nothing heard after that lands anywhere.
  useEffect(
    () => () => {
      if (!recognizer) return;
      recognizer.onresult = null;
      recognizer.onend = null;
      recognizer.onerror = null;
      try {
        if (recognizer.abort) recognizer.abort();
        else recognizer.stop();
      } catch {
        // Already stopped.
      }
    },
    [recognizer],
  );
  /** Set once to land the cursor on a starter's first placeholder; cleared on the next move. */
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const [showAllProjects, setShowAllProjects] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [triedSubmit, setTriedSubmit] = useState(false);
  /** Council: a lane key per seat the user changed by tapping it; unset seats follow the router. */
  const [seatOverrides, setSeatOverrides] = useState<Record<number, string>>({});
  const [forceDebate, setForceDebate] = useState(false);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [arenaIds, setArenaIds] = useState<string[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isolate, setIsolate] = useState(false);
  const [planFirst, setPlanFirst] = useState(false);
  const [picking, setPicking] = useState(false);
  /** The wand's panel (Structure, Sharpen, starters), and the prompt before its last change while it still shows. */
  const [wandOpen, setWandOpen] = useState(false);
  /** The council row's panel: a seat's model list or the round options. One panel open in Home at a time. */
  const [councilOpen, setCouncilOpen] = useState<number | "options" | null>(null);
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [themeKey, setThemeKey] = useState<FaroThemeKey | null>(() => currentThemeKey());
  // A theme switched elsewhere (Settings, a command) changes the colours; follow it here.
  useEffect(() => setThemeKey(currentThemeKey()), [c.surface0, c.accent]);
  const [councilSize, setCouncilSize] = useState(3);
  const [councilPack, setCouncilPack] = useState<CouncilPack>("general");
  const [quickCouncil, setQuickCouncil] = useState(false);
  // Escape closes an open model or arena panel and puts focus back on the button that opened it.
  const triggerRef = useRef<{ focus?: () => void } | null>(null);
  // Escape also closes the project list (once its search is empty: the search's own Escape clears it first).
  useEffect(() => {
    if ((!picking && !showAllProjects && !wandOpen && councilOpen === null) || Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: { key: string }) => {
      if (e.key !== "Escape") return;
      if (councilOpen !== null) {
        setCouncilOpen(null);
        return;
      }
      if (wandOpen) {
        setWandOpen(false);
        return;
      }
      if (picking) {
        setPicking(false);
        triggerRef.current?.focus?.();
        return;
      }
      if (!projectQuery.trim()) setShowAllProjects(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking, showAllProjects, projectQuery, wandOpen, councilOpen]);
  const [councilInProject, setCouncilInProject] = useState(false);
  // Paseo's compact flag only knows the window; a side pane can be narrow on a wide screen.
  const [width, setWidth] = useState<number | null>(null);
  const narrow = layout.compact || (width !== null && width < 640);
  const convene = useRpc(startCouncil);

  /** Changing mode closes the open picker and project list, so the layout doesn't jump under them. */
  const setMode = (next: Mode) => {
    setModeState(next);
    setPicking(false);
    setWandOpen(false);
    setCouncilOpen(null);
    setShowAllProjects(false);
    setProjectQuery("");
    setTriedSubmit(false);
  };
  /** Opening one of Home's panels closes the others, so they never stack under the composer. */
  const openCouncilPanel = (what: number | "options" | null) => {
    setCouncilOpen(what);
    if (what === null) return;
    setPicking(false);
    setWandOpen(false);
    setShowAllProjects(false);
  };

  // ── Presets: the launch setup, saved with the host's settings ──
  const presets = settings.status === "ready" ? settings.values.presets : [];
  const currentPreset: PresetShape = {
    mode,
    choice: choice ? { kind: choice.kind, ...(choice.kind === "profile" ? { id: choice.id } : {}), ...(choice.kind === "lane" ? { key: choice.key, effort: choice.effort } : {}) } : null,
    arenaIds,
    councilSize,
    debate: forceDebate,
    isolate,
    planFirst,
    ...(mode === "council" ? { councilPack, quickCouncil } : {}),
  };
  // Something worth keeping: not the plain starting setup, and not already saved.
  const plain = mode === "chat" && !choice && !isolate && !planFirst;
  const canSavePreset = settings.status === "ready" && !plain && presets.length < MAX_PRESETS && !presets.some((p) => samePreset(p, currentPreset));
  const applyPreset = (p: PresetShape) => {
    setMode(p.mode);
    setChoice(
      !p.choice ? null : p.choice.kind === "profile" && p.choice.id ? { kind: "profile", id: p.choice.id } : p.choice.kind === "lane" && p.choice.key ? { kind: "lane", key: p.choice.key, effort: p.choice.effort ?? null } : { kind: "auto" },
    );
    setArenaIds(p.arenaIds);
    setCouncilSize(p.councilSize);
    setForceDebate(p.debate);
    setIsolate(p.isolate);
    setPlanFirst(p.planFirst);
    setCouncilPack(p.councilPack ?? "general");
    setQuickCouncil(!!p.quickCouncil);
    setSeatOverrides({});
  };
  const savePresets = (next: typeof presets) => {
    if (settings.status !== "ready") return;
    void settings.save({ ...settings.values, presets: next }, settings.revision).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const savePreset = () => {
    const name = presetName(currentPreset, (ch) =>
      ch.kind === "profile" ? (profiles.data?.profiles.find((x) => x.id === ch.id)?.name ?? null) : ch.key ? modelLabel(ch.key) : null,
    );
    savePresets([...presets, { id: `p${Date.now().toString(36)}`, name, ...currentPreset }]);
    toast.show(t('Saved "{label}".', { label: name }));
  };
  const removePreset = (id: string) => {
    const gone = presets.find((p) => p.id === id);
    savePresets(presets.filter((p) => p.id !== id));
    if (gone) toast.show(t('Removed "{label}".', { label: gone.name }));
  };
  const renamePreset = (id: string, name: string) => savePresets(presets.map((p) => (p.id === id ? { ...p, name } : p)));

  // Home reopened with new params (a command, a deep link) while already mounted: take them in.
  const lastParams = useRef(`${params.mode ?? ""}\u0001${params.name ?? ""}\u0001${params.prompt ?? ""}`);
  useEffect(() => {
    const key = `${params.mode ?? ""}\u0001${params.name ?? ""}\u0001${params.prompt ?? ""}`;
    if (key === lastParams.current) return;
    lastParams.current = key;
    const next = modeOf(params.mode);
    if (next) setMode(next);
    if (params.name !== undefined) setName(params.name);
    if (params.prompt !== undefined) setPrompt(params.prompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.mode, params.name, params.prompt]);

  // The sidebar's "+" on a project: start there. A chat has no project, so it becomes a project task.
  const takeProject = (id: string | null) => {
    if (!id) return;
    setProjectId(id);
    if (council) setCouncilInProject(true);
    else if (mode === "chat" || mode === "new") setMode("project");
  };
  const takeProjectRef = useRef(takeProject);
  takeProjectRef.current = takeProject;
  useEffect(() => {
    takeProjectRef.current(takeHomeProject() ?? params.project ?? null);
  }, [params.n, params.project]);
  // Already mounted: the "+" tells this Home directly, whether or not new params arrive.
  useEffect(() => onHomeProject(() => takeProjectRef.current(takeHomeProject())), []);

  const recent = useAgents({ where: isListed, orderBy: ["lastActivityAt", "desc"] }).slice(0, 5);
  const working = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  // The same count as the sidebar's "Needs you" and the tab title.
  const waiting = useNeedsYou().refs.length;

  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}) });
  const projectsQuery = useQuery({ queryKey: ["faro-projects", host.id], queryFn: () => paseo.projects.list() });
  const list: FaroProfile[] = profiles.data?.profiles ?? [];
  const models = useModels(host.id);
  const autoDefault = settings.status === "ready" ? settings.values.autoRoute : true;
  const fallback = list.find((p) => p.id === profiles.data?.defaultId) ?? list[0];
  const current: ModelChoice = choice ?? (autoDefault || !fallback ? { kind: "auto" } : { kind: "profile", id: fallback.id });
  const auto = current.kind === "auto";
  const manual: Launch | null = (() => {
    if (current.kind === "profile") {
      const p = list.find((x) => x.id === current.id);
      return p ? profileLaunch(p) : null;
    }
    if (current.kind === "lane") {
      const o = models.options.find((x) => x.lane.key === current.key);
      return o ? optionLaunch(o, current.effort) : null;
    }
    return null;
  })();
  const arenaPicks = arenaIds.map((id) => launchOf(id, models.options, list)).filter((l): l is Launch => !!l);
  const arenaAuto = mode === "swarm" && arenaIds.length === 0;
  const council = mode === "council";
  // Classified once typing pauses: the Auto pill doesn't flicker and no route RPC fires per keystroke.
  // Launching re-routes from the full text, so the pause never decides the model.
  const settled = useDebounced(prompt, 350);
  const typed = useMemo(() => classify(settled), [settled]);
  const kind = council ? "plan" : typed;
  const routeCount = mode === "swarm" ? 3 : council ? councilSize : 1;
  const routing = useQuery({
    queryKey: ["faro-route", host.id, kind, routeCount],
    queryFn: () => fetchRoute({ kind, count: routeCount }),
    enabled: (auto && mode !== "swarm") || arenaAuto || council || picking,
    staleTime: 30_000,
  });
  const routePick = routing.data?.picks[0] ?? null;
  const route = { pick: routePick, picks: routing.data?.picks ?? [], blocked: routing.data?.blocked ?? [], loading: routing.isLoading };
  const trigger = triggerFor(current, route, models.options, list);
  const listedProjects = projectsQuery.data?.projects ?? NO_PROJECTS;
  // Projects of open workspaces, most recently prompted first, for hosts with no project records.
  const workspaceProjects = useWorkspaces({
    where: (w) => !w.background && !!w.projectId,
    orderBy: (a, b) => (b.lastPromptAt ?? b.createdAt ?? "").localeCompare(a.lastPromptAt ?? a.createdAt ?? ""),
    groupBy: (w) => ({ key: projectKey(w), title: w.projectDisplayName }),
  });
  const projects = useMemo(
    () => mergeProjects(listedProjects, workspaceProjects.map((g) => projectFromKey(g.key, g.title)).filter((p): p is HomeProject => !!p)),
    [listedProjects, workspaceProjects],
  );
  const project = projects.find((p) => p.projectId === projectId) ?? projects[0] ?? null;
  const isGit = (project as { projectKind?: string } | null)?.projectKind !== "non_git";
  const projectsDir = (settings.status === "ready" && settings.values.projectsDir.trim()) || "~/Work";
  const chatsDir = (settings.status === "ready" && settings.values.chatsDir.trim()) || "~/Paseo/Chats";
  const slug = slugify(name);

  const needsProject = mode === "project" || mode === "swarm";
  const blocker = submitBlocker({
    mode,
    busy,
    prompt,
    slug,
    hasProject: !!project,
    auto,
    routePick: !!routePick,
    manual: !!manual,
    routedCount: routing.data?.picks.length ?? 0,
    arenaPicked: arenaAuto ? 0 : arenaPicks.length,
    routeLoading: routing.isLoading,
  });
  const canSubmit = blocker === null;
  const shownProjects = recentProjects(projects, project?.projectId ?? null);
  const q = projectQuery.trim().toLowerCase();
  const allProjects = projects.filter((p) => matches(q, p.projectDisplayName, p.projectRootPath));

  /** The council's seats as they will run: the router's picks, with the user's taps on top. */
  const ranked = routing.data?.ranked ?? [];
  // One row per seat, filled the way the daemon fills them (models repeat when vendors run out).
  const seatPicks = seatsFor(routing.data?.picks ?? [], [...(routing.data?.picks ?? []), ...ranked], councilSize, Array.from({ length: councilSize }, (_, i) => seatOverrides[i]));
  // Only taps on seats that still exist count: shrinking the council drops the rest.
  const seatsChanged = Object.keys(seatOverrides).some((k) => Number(k) < councilSize);
  // What a seat can take: the live ranking, as seatsFor reads it (a key outside it would be ignored).
  const seatPool = useMemo(() => {
    const seen = new Set<string>();
    return [...(routing.data?.picks ?? []), ...ranked].filter((r) => r.score > -5 && !seen.has(r.key) && !!seen.add(r.key));
  }, [routing.data]);
  const pickSeat = (i: number, key: string | null) =>
    setSeatOverrides((o) => {
      const next = { ...o };
      if (key) next[i] = key;
      else delete next[i];
      return next;
    });

  // ── The wand: shape the prompt before the workspace exists ──
  const canRevert = !!undo && prompt === undo.after;
  const shape = (id: Shape) => {
    const out = shapePrompt(id, prompt);
    if ("why" in out) {
      toast.show(t(out.why));
      return;
    }
    setUndo({ before: prompt, after: out.next });
    setPromptRaw(out.next);
    setWandOpen(false);
    toast.show(t(id === "sharpen" ? "Sharpened. The wand's Revert undoes it." : "Structured. The wand's Revert undoes it."));
  };
  const applyStarter = (st: { text: string }) => {
    // A starter over a draft replaces it; Revert in the wand brings the draft back.
    if (prompt.trim()) setUndo({ before: prompt, after: st.text });
    setPrompt(st.text);
    // Land on the first <placeholder>, selected, so typing replaces it.
    setSelection(firstPlaceholder(st.text) ?? undefined);
    setWandOpen(false);
  };

  async function submit() {
    if (!canSubmit) {
      setTriedSubmit(true);
      return;
    }
    setTriedSubmit(false);
    setBusy(true);
    try {
      const text = prompt.trim() + (planFirst ? PLAN_FIRST : "");
      const firstLine = prompt.trim().split("\n")[0]!.slice(0, 60);

      if (council) {
        // The chair gets its own workspace; members read the project if one is picked.
        const title = `Council · ${firstLine}`.slice(0, 70);
        const inProject = councilInProject && project;
        const workspace = inProject
          ? await paseo.workspaces.create({ source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId }, title })
          : await paseo.workspaces.create({ source: { kind: "directory", path: (await prepare({ kind: "chat" })).path }, title });
        const seats = seatsChanged ? seatPicks.map((p) => p.key) : undefined;
        const { chairId, members } = await convene({ question: prompt.trim(), workspaceId: workspace.id, size: councilSize,
          seats,
          debate: (forceDebate && !quickCouncil) || undefined,
          quick: quickCouncil || undefined,
          pack: councilPack === "general" ? undefined : councilPack,
        });
        setSeatOverrides({});
        toast.show(t("Council started with {count} members.", { count: members.length }));
        setPrompt("");
        navigation?.openAgent({ agentId: chairId, serverId: host.id });
        return;
      }

      if (mode === "swarm" && project) {
        // Best-of-N: one worktree per model, same prompt, labelled for the daemon.
        const created: string[] = [];
        const swarmId = `sw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const routed = arenaAuto ? await fetchRoute({ text: prompt.trim().slice(0, 8000), count: 3 }) : null;
        const lanes = routed
          ? routed.picks.map((p) => ({ name: p.label, ...routedAgent(p, routed.kind) }))
          : arenaPicks.map((p) => ({ ...p, metadata: {} as Record<string, string> }));
        if (lanes.length < 2) throw new Error(t("Arena needs at least two models."));
        // Worktrees first: a failure there starts no agent, and the size counts only what exists.
        const ready: Array<{ lane: (typeof lanes)[number]; ws: Awaited<ReturnType<typeof paseo.workspaces.create>> }> = [];
        let firstError: unknown = null;
        for (const lane of lanes) {
          try {
            const ws = await paseo.workspaces.create({
              source: { kind: "worktree", cwd: project.projectRootPath, projectId: project.projectId, action: "branch-off" },
              title: `${firstLine} · ${lane.name}`.slice(0, 70),
            });
            ready.push({ lane, ws });
          } catch (error) {
            firstError ??= error;
          }
        }
        if (ready.length < 2) throw firstError instanceof Error ? firstError : new Error(t("Couldn't create the arena's worktrees."));
        for (const { lane: p, ws } of ready) {
          try {
            await ws.agents.create({
              config: p.config,
              prompt: text,
              labels: { [LABEL_ROLE]: ROLE_SWARM },
              metadata: {
                ...p.metadata,
                [SWARM_META.title]: firstLine,
                [SWARM_META.id]: swarmId,
                [SWARM_META.size]: String(ready.length),
                [SWARM_META.prompt]: text.slice(0, 4000),
                [SWARM_META.root]: project.projectRootPath,
                [SWARM_META.project]: project.projectId,
              },
            });
            created.push(ws.id);
          } catch (error) {
            // The daemon settles an arena that comes up short once everyone who did start is done.
            firstError ??= error;
          }
        }
        if (created.length === 0) throw firstError instanceof Error ? firstError : new Error(t("No arena model started."));
        const judged = settings.status === "ready" && settings.values.autoJudge;
        const short = created.length < lanes.length ? ` ${t("{count} couldn't start.", { count: lanes.length - created.length })}` : "";
        toast.show(`${t("Arena started: {count} models.", { count: created.length })}${short}${judged && created.length >= 2 ? ` ${t("A judge will compare them.")}` : ""}`);
        setPrompt("");
        if (created[0]) navigation?.openWorkspace({ workspaceId: created[0] });
        return;
      }

      let launch: { config: { provider: string; thinkingOptionId?: string; modeId?: string }; metadata?: Record<string, string> };
      if (auto) {
        // Route at launch so the pick reflects quota right now.
        const fresh = await fetchRoute({ text: prompt.trim().slice(0, 8000), ...(intake && intake.prompt === prompt ? { kind: intake.kind } : {}) });
        const pick = fresh.picks[0];
        if (!pick) throw new Error(fresh.blocked[0] ?? t("No provider available."));
        launch = routedAgent(pick, fresh.kind);
      } else {
        if (!manual) throw new Error(t("Pick a model."));
        launch = { config: manual.config };
      }
      let workspace;
      if (mode === "project" && project) {
        const title = firstLine;
        if (isolate && isGit) {
          workspace = await paseo.workspaces.create({
            source: { kind: "worktree", cwd: project.projectRootPath, projectId: project.projectId, action: "branch-off" },
            title,
          });
          await workspace.agents.create({ ...launch, prompt: text });
        } else {
          workspace = await paseo.workspaces.create({
            source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
            title,
            agent: { ...launch, cwd: project.projectRootPath, prompt: text },
          });
        }
      } else {
        const folder = await prepare({ kind: mode === "new" ? "project" : "chat", name: mode === "new" ? name : undefined });
        if (mode === "new") toast.show(t(folder.created ? "Created {path}" : "Using {path}", { path: folder.path }));
        workspace = await paseo.workspaces.create({
          source: { kind: "directory", path: folder.path },
          title: mode === "new" ? name.trim() : firstLine,
          agent: { ...launch, cwd: folder.path, prompt: text },
        });
      }
      setPrompt("");
      setName("");
      setUndo(null);
      navigation?.openWorkspace({ workspaceId: workspace.id });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const s = useMemo(
    () => ({
      composer: {
        ...liquid(c, "fill", 28),
        borderRadius: R.composer,
        borderWidth: 0,
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 10,
        gap: 10,
      },
      input: {
        color: c.foreground,
        fontSize: 15,
        lineHeight: 23,
        minHeight: narrow ? 64 : 84,
        textAlignVertical: "top" as const,
        outlineWidth: 0,
        borderWidth: 0,
        fontFamily: SANS,
      },
      toolbar: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, flexWrap: "wrap" as const },
    }),
    [c, narrow],
  );

  const placeholder =
    mode === "chat"
      ? t("Ask anything…")
      : mode === "new"
        ? t("What to build…")
        : mode === "swarm"
          ? t("One task, several models…")
          : council
            ? t("The decision, with context…")
            : t("Task for {project}…", { project: project?.projectDisplayName ?? t("the project") });
  const headline = HEADLINES[mode];

  const pathHint =
    mode === "new" && slug
      ? `${projectsDir}/${slug}`
      : (needsProject || (council && councilInProject)) && project
        ? project.projectRootPath
        : `${host.label}  ·  ${chatsDir}`;

  return (
    <View testID="faro-home" style={{ flex: 1, backgroundColor: "transparent" }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: narrow ? 16 : 40, paddingBottom: 56 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ width: "100%", maxWidth: 700, gap: 18 }}>
          {/* Hero */}
          <Enter
            style={{
              alignItems: "center",
              gap: 6,
              alignSelf: "center",
              ...(busyBackdrop ? { ...liquid(c, "soft", 14), paddingHorizontal: narrow ? 18 : 32, paddingVertical: narrow ? 12 : 16, borderRadius: R.float } : {}),
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 }}>
              <Mark seed="faro" size={20} bg={c.accent} fg={c.accentForeground} />
              <Text style={{ color: c.foregroundMuted, fontSize: 14, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>{t(greeting())}</Text>
            </View>
            <Text
              style={{
                color: c.foreground,
                fontFamily: display.family,
                fontStyle: display.italic ? "italic" : "normal",
                fontWeight: display.weight,
                fontSize: narrow ? 36 : 56,
                lineHeight: narrow ? 42 : 62,
                letterSpacing: display.tracking,
                textAlign: "center",
                textShadowColor: heroShadow,
                textShadowRadius: 18,
              }}
            >
              {t(headline.title)}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: narrow ? 13 : 14, lineHeight: 20, textAlign: "center", fontFamily: SANS, maxWidth: 460 }}>{t(headline.subtitle)}</Text>
            {working + waiting > 0 ? (
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                {waiting > 0 ? <Chip c={c} dot={c.statusWarning} label={t("{count} need you", { count: waiting })} onPress={() => openFaro("mission")} /> : null}
                {working > 0 ? <Chip c={c} dot={c.accent} label={t("{count} working", { count: working })} onPress={() => openFaro("mission")} /> : null}
              </View>
            ) : null}
          </Enter>

          {/* Mode tabs: one glass capsule, active mode raised */}
          <Enter delay={40} style={{ alignItems: "center" }}>
            <View style={[liquid(c, "soft", 20), { flexDirection: "row", justifyContent: "center", gap: 2, padding: 3, borderRadius: R.chip }]}>
            {MODES.map((m) => {
              const active = mode === m.key;
              return (
                <Pressable
                  key={m.key}
                  accessibilityRole="tab"
                  accessibilityLabel={`${t(m.label)}: ${t(m.hint)}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => setMode(m.key)}
                  style={(st) => [
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 6,
                      height: 30,
                      paddingHorizontal: narrow ? 11 : 13,
                      borderRadius: R.chip,
                      backgroundColor: active ? g.fill : (st as Hover).hovered ? g.soft : "transparent",
                      borderWidth: 0,
                      ...edge(active ? g.edge : "none"),
                    },
                    tabEase,
                  ]}
                >
                  {narrow ? null : <Icon name={m.icon} size={13} color={active ? c.foreground : c.foregroundMuted} />}
                  <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>{t(m.label)}</Text>
                </Pressable>
              );
            })}
            </View>
          </Enter>

          {/* Presets: saved setups, one tap to restore; hover for rename and remove */}
          {settings.status === "ready" ? (
            <PresetBar
              c={c}
              touch={touch}
              presets={presets}
              current={currentPreset}
              canSave={canSavePreset}
              onApply={applyPreset}
              onRemove={removePreset}
              onRename={renamePreset}
              onSave={savePreset}
            />
          ) : null}

          {/* Composer */}
          <Enter delay={80}>
            <View style={s.composer}>
              <Sheen c={c} inset={24} />
              {mode === "new" ? (
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={t("Project name")}
                  placeholderTextColor={c.foregroundMuted}
                  accessibilityLabel={t("Project name")}
                  style={{
                    color: c.foreground,
                    fontSize: 14,
                    fontWeight: "600",
                    fontFamily: SANS,
                    paddingVertical: 4,
                    borderBottomWidth: 1,
                    borderBottomColor: hairline(c),
                    outlineWidth: 0,
                  }}
                />
              ) : null}

              <ProjectSelector
                c={c}
                council={council}
                needsProject={needsProject}
                councilInProject={councilInProject}
                project={project}
                projects={projects}
                shownProjects={shownProjects}
                allProjects={allProjects}
                loading={projectsQuery.isLoading}
                showAll={showAllProjects}
                query={projectQuery}
                onQuery={setProjectQuery}
                onToggleAll={() => {
                  setCouncilOpen(null);
                  setShowAllProjects((v) => !v);
                }}
                onNoProject={() => setCouncilInProject(false)}
                onChoose={(id, fromList) => {
                  setProjectId(id);
                  if (council) setCouncilInProject(true);
                  if (fromList) {
                    setShowAllProjects(false);
                    setProjectQuery("");
                  }
                }}
              />

              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                multiline
                autoFocus
                placeholder={placeholder}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel={t("Task")}
                style={s.input}
                selection={selection}
                onSelectionChange={() => {
                  if (selection) setSelection(undefined);
                }}
                onKeyPress={(event) => {
                  const native = event.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
                  // Web only: on a phone Enter adds a line and the button sends; IME composition is left alone.
                  if (enterSends(native, Platform.OS)) {
                    event.preventDefault?.();
                    void submit();
                  }
                }}
              />

              {council ? (
                <CouncilSetup
                  c={c}
                  open={councilOpen}
                  onOpen={openCouncilPanel}
                  seats={seatPicks}
                  size={councilSize}
                  overridden={(i) => !!seatOverrides[i]}
                  seatsChanged={seatsChanged}
                  councilPack={councilPack}
                  quickCouncil={quickCouncil}
                  forceDebate={forceDebate}
                  route={routing.data}
                  pool={seatPool}
                  loading={routing.isLoading}
                  onPickSeat={pickSeat}
                  onPack={setCouncilPack}
                  onToggleQuick={() => setQuickCouncil((v) => !v)}
                  onToggleDebate={() => setForceDebate((v) => !v)}
                  onResetSeats={() => setSeatOverrides({})}
                />
              ) : null}

              {listening ? (
                <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
                  <Dot color={c.statusDanger} live />
                  <Text numberOfLines={2} style={{ flex: 1, color: interim ? c.foreground : c.foregroundMuted, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>
                    {interim || t("Listening… speak, then press Stop.")}
                  </Text>
                </View>
              ) : null}

              {/* Send stays bottom-right while the controls wrap beside it. */}
              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
                <View style={[s.toolbar, { flex: 1, minWidth: 0 }]}>
                  {council ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Segmented
                        c={c}
                        stretch={false}
                        label={t("Council members")}
                        options={[2, 3, 4].map((n) => ({ key: String(n), label: String(n) }))}
                        value={String(councilSize)}
                        onChange={(n) => {
                          const size = Number(n);
                          setCouncilSize(size);
                          // Taps on seats that no longer exist would ride along with the next council.
                          setSeatOverrides((o) => Object.fromEntries(Object.entries(o).filter(([k]) => Number(k) < size)));
                        }}
                      />
                      <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{t("members")}</Text>
                    </View>
                  ) : mode === "swarm" ? (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => {
                        setWandOpen(false);
                        setCouncilOpen(null);
                        setPicking((v) => !v);
                      }}
                      tile={<ModelTile c={c} auto={arenaAuto} vendor={arenaAuto ? undefined : "other"} size={20} />}
                      title={arenaAuto ? t("Auto") : t(arenaPicks.length === 1 ? "{count} model" : "{count} models", { count: arenaPicks.length })}
                      detail={arenaAuto ? t("{count} models", { count: route.picks.length || 3 }) : arenaPicks.map((p) => p.name).join(", ")}
                      label={t("Arena models. Change")}
                    />
                  ) : (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => {
                        setWandOpen(false);
                        setCouncilOpen(null);
                        setPicking((v) => !v);
                      }}
                      tile={<ModelTile c={c} auto={!trigger.vendor} vendor={trigger.vendor ?? undefined} size={20} />}
                      title={t(trigger.title)}
                      detail={trigger.detail ? t(trigger.detail) : null}
                      label={t("Model: {model}. Change", { model: trigger.detail ? `${t(trigger.title)}, ${t(trigger.detail)}` : t(trigger.title) })}
                    />
                  )}
                  {mode === "project" && isGit ? (
                    <Chip c={c} flat icon="GitBranch" label={t("Worktree")} active={isolate} onPress={() => setIsolate((v) => !v)} accessibilityLabel={t("Use a worktree")} />
                  ) : null}
                  {!council ? <Chip c={c} flat icon="ListChecks" label={t("Plan first")} active={planFirst} onPress={() => setPlanFirst((v) => !v)} /> : null}
                  {ISSUE_URL.test(prompt.trim()) ? (
                    <Chip
                      c={c}
                      flat
                      icon="CircleDot"
                      label={t("Import issue")}
                      busy={importing}
                      disabled={importing}
                      accessibilityLabel={t("Read the issue with the GitHub CLI and turn it into a brief")}
                      onPress={() => {
                        setImporting(true);
                        void fetchIssue({ url: prompt.trim(), ...(project ? { cwd: project.projectRootPath } : {}) })
                          .then((r) => {
                            setPromptRaw(r.prompt);
                            setIntake({ prompt: r.prompt, kind: r.kind, number: r.number });
                            toast.show(t("Issue #{number} imported · suggested mode: {kind}", { number: r.number, kind: r.kind }));
                          })
                          .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
                          .finally(() => setImporting(false));
                      }}
                    />
                  ) : intake && intake.prompt === prompt ? (
                    <Chip c={c} flat icon="CircleDot" label={`#${intake.number} · ${intake.kind}`} active accessibilityLabel={t("Routed as {kind} work, as the issue suggests", { kind: intake.kind })} />
                  ) : null}
                  {recognizer ? (
                    <Chip
                      c={c}
                      flat
                      icon={listening ? "MicOff" : "Mic"}
                      label={listening ? t("Stop") : t("Dictate")}
                      active={listening}
                      accessibilityLabel={listening ? t("Stop dictation") : t("Dictate the task; Faro sorts it into goal, limits and done-when")}
                      onPress={() => {
                        if (listening) {
                          recognizer.stop();
                          return;
                        }
                        let heard = "";
                        recognizer.onresult = (e) => {
                          let pending = "";
                          for (let i = e.resultIndex; i < e.results.length; i++) {
                            const r = e.results[i]!;
                            if (r.isFinal) heard += ` ${r[0]?.transcript ?? ""}`;
                            else pending += r[0]?.transcript ?? "";
                          }
                          setInterim(`${heard} ${pending}`.replace(/\s+/g, " ").trim());
                        };
                        recognizer.onerror = (e) => {
                          if (e.error && e.error !== "no-speech" && e.error !== "aborted") toast.error(t("Dictation: {error}", { error: e.error }));
                        };
                        recognizer.onend = () => {
                          setListening(false);
                          setInterim("");
                          const shaped = structureDictation(heard);
                          if (shaped) setPromptRaw((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${shaped}` : shaped));
                        };
                        try {
                          recognizer.start();
                          setListening(true);
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : String(e));
                        }
                      }}
                    />
                  ) : null}
                </View>
                {blocker && (triedSubmit || prompt.trim()) && !busy ? (
                  <Text numberOfLines={1} accessibilityLiveRegion="polite" style={{ color: triedSubmit ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, alignSelf: "center", fontFamily: SANS }}>
                    {t(blocker)}
                  </Text>
                ) : null}
                <IconButton
                  c={c}
                  icon="Wand2"
                  label={wandOpen ? t("Close the wand") : t("Refine the prompt: Structure, Sharpen, starters")}
                  tone={wandOpen || canRevert ? c.accent : undefined}
                  size={32}
                  onPress={() => {
                    setPicking(false);
                    setCouncilOpen(null);
                    setWandOpen((v) => !v);
                  }}
                />
                <IconButton
                  c={c}
                  icon="ArrowUp"
                  busy={busy}
                  label={blocker && !busy ? t("Can't start: {why}", { why: t(blocker) }) : t(mode === "swarm" ? "Start arena" : council ? "Start council" : "Start")}
                  onPress={() => void submit()}
                  filled
                  size={34}
                  disabled={busy}
                  // Still pressable when it can't start, so a press says why; it just looks off.
                  dimmed={!canSubmit}
                />
              </View>

              {wandOpen ? (
                <WandPanel
                  c={c}
                  empty={!prompt.trim()}
                  canRevert={canRevert}
                  starters={council ? COUNCIL_STARTERS : STARTERS}
                  onShape={shape}
                  onRevert={() => {
                    if (undo) setPromptRaw(undo.before);
                    setUndo(null);
                    setWandOpen(false);
                  }}
                  onStarter={applyStarter}
                />
              ) : picking && mode === "swarm" ? (
                <ArenaPanel c={c} ids={arenaIds} onChange={setArenaIds} profiles={list} models={models} route={route} />
              ) : picking && !council ? (
                <ModelPanel
                  c={c}
                  choice={current}
                  onChoose={(next, done) => {
                    setChoice(next);
                    if (done) setPicking(false);
                  }}
                  profiles={list}
                  models={models}
                  route={route}
                />
              ) : null}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 12, paddingTop: 10 }}>
              <Icon name={needsProject || mode === "new" || (council && councilInProject) ? "FolderOpen" : "Server"} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
                {pathHint}
              </Text>
            </View>
          </Enter>

          {/* Starters */}
          {!prompt.trim() ? (
            <Enter delay={120} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "center" }}>
              {(council ? COUNCIL_STARTERS : STARTERS).map((st) => (
                <Chip
                  key={st.label}
                  c={c}
                  icon={st.icon}
                  label={t(st.label)}
                  onPress={() => applyStarter(st)}
                />
              ))}
            </Enter>
          ) : null}

          {/* Recent */}
          {recent.length > 0 ? (
            <Enter delay={160} style={{ gap: 8, marginTop: 6 }}>
              <Label c={c} trailing={<LinkButton c={c} label={t("Mission Control")} onPress={() => openFaro("mission")} />}>
                {t("Recent")}
              </Label>
              <Card c={c} padded={false}>
                {recent.map((ref, i) => (
                  <RecentRow key={ref.key} agentRef={ref} c={c} first={i === 0} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
                ))}
              </Card>
            </Enter>
          ) : null}

          {/* Theme gallery */}
          <ThemeGallery
            c={c}
            narrow={narrow}
            themeKey={themeKey}
            onPick={(key) => {
              setThemeKey(key);
              switchTheme(key, queryClient);
            }}
          />
        </View>
      </ScrollView>
    </View>
  );
}
