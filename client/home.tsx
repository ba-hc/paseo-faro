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
  routeTask,
  startCouncil,
  type FaroProfile,
  type RoutePickOut,
} from "../shared/contracts";
import { COUNCIL_PACKS, COUNCIL_PACK_KEYS, type CouncilPack } from "../shared/council";
import { classify } from "../shared/router";
import { slugify } from "../shared/slug";
import { ArenaPanel, ModelPanel, ModelTile, ModelTrigger, Search, launchOf, matches, optionLaunch, profileLaunch, triggerFor, useModels, type Launch, type ModelChoice } from "./picker";
import { enterSends, firstPlaceholder, mergeProjects, presetName, projectFromKey, projectKey, recentProjects, samePreset, submitBlocker, type HomeProject, type PresetShape } from "./logic";
import { useNeedsYou } from "./sidebar";
import { FARO_THEMES, type FaroThemeKey } from "./themes";
import { R, SANS, T, agentBucket, alpha, ago, bucketTone, folderName, isLight, isListed, isUnread, modelLabel, type Colors, type Hover } from "./tokens";
import { Card, Chip, Dot, Enter, IconButton, Label, LinkButton, Loading, Mark, Segmented, Sheen, edge, liquid, useEase } from "./ui";
import { openFaro, shareNavigation } from "./nav";
import { activeFaroTheme, currentThemeKey, switchTheme } from "./web";

type Mode = "chat" | "project" | "new" | "swarm" | "council";

/** A stable empty list, so the merged projects memo holds while the list loads. */
const NO_PROJECTS: never[] = [];

const MODES: ReadonlyArray<{ key: Mode; label: string; icon: string; hint: string }> = [
  { key: "chat", label: "Chat", icon: "MessageCircle", hint: "No project" },
  { key: "project", label: "Project", icon: "Folder", hint: "An existing project" },
  { key: "new", label: "New", icon: "FolderPlus", hint: "New folder with git" },
  { key: "swarm", label: "Arena", icon: "Swords", hint: "Several models, one worktree each" },
  { key: "council", label: "Council", icon: "Scale", hint: "Several models debate a decision" },
];

const COUNCIL_STARTERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  {
    label: "Architecture",
    icon: "Boxes",
    text: "Which architecture for <system>?\n\nContext: <team, scale, deadline>. Options: <A>, <B>.",
  },
  {
    label: "Build or buy",
    icon: "Scale",
    text: "Build <piece> or use <service or library>?\n\nConstraints: <cost, GDPR, upkeep>.",
  },
  {
    label: "Refactor or rewrite",
    icon: "GitCompare",
    text: "<module> is hard to change. Refactor in steps or rewrite?\n\nWhat hurts: <symptoms>.",
  },
];

const STARTERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  {
    label: "Fix a bug",
    icon: "Bug",
    text: "Bug: <symptom>.\n\nReproduce it, find the root cause, fix it with the smallest change and add a test that fails without the fix.",
  },
  {
    label: "Feature",
    icon: "ListChecks",
    text: "I want <feature>.\n\nWrite a short plan (files, steps, risks) and wait for my OK. Then build and verify it.",
  },
  {
    label: "Review repo",
    icon: "ScanSearch",
    text: "Review this repo: architecture, debt, likely bugs, security. Top 10 findings with file:line.",
  },
  {
    label: "Write tests",
    icon: "FlaskConical",
    text: "Cover the untested paths in <module> with useful tests and leave the suite green.",
  },
  {
    label: "Polish UI",
    icon: "Sparkles",
    text: "Improve <screen>: hierarchy, spacing, type, empty and loading states. Keep the design system.",
  },
];

const PLAN_FIRST = "\n\nWork in phases: plan briefly, build, then verify and summarize what changed.";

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
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <View>
      {first ? null : <View style={{ height: 1, marginLeft: 47, backgroundColor: alpha(c.foreground, 0.06) }} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${agent.title ?? "thread"}`}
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
            {agent.title?.trim() || "Untitled"}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, marginTop: 1, fontFamily: SANS }}>
            {`${folderName(agent.cwd)} · ${modelLabel(agent.provider, agent.model)}`}
          </Text>
        </View>
        {bucket !== "rest" ? <Dot color={tone.color} live={bucket === "running"} /> : isUnread(agent) ? <Dot color={c.accent} size={6} /> : null}
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontVariant: ["tabular-nums"], minWidth: 34, textAlign: "right" }}>
          {ago(agent.lastActivityAt)}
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
  const glassFill = light ? "rgba(255, 255, 255, 0.86)" : "rgba(30, 30, 34, 0.68)";
  const glassSoft = light ? "rgba(255, 255, 255, 0.6)" : "rgba(30, 30, 34, 0.5)";
  const glassEdge = light
    ? "inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 0 0 1px rgba(22, 26, 34, 0.07), 0 6px 18px -10px rgba(0, 0, 0, 0.28), 0 28px 70px -30px rgba(20, 24, 34, 0.35)"
    : "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 10px 28px -12px rgba(0, 0, 0, 0.7)";
  const heroShadow = light ? "rgba(255, 255, 255, 0.55)" : "rgba(0, 0, 0, 0.45)";
  // Over a painting or a custom image the headline can land on a busy patch: give it a soft
  // glass capsule so it always reads. Plain and colour-field backdrops don't need one.
  const busyBackdrop = settings.status === "ready" && (settings.values.backdrop === "painting" || !!settings.values.wallpaperPath.trim());
  const tabEase = useEase("background-color, box-shadow", 200);

  const modeOf = (value: string | undefined): Mode | null => (["chat", "project", "new", "swarm", "council"] as const).find((m) => m === value) ?? null;
  const [mode, setModeState] = useState<Mode>(modeOf(params.mode) ?? "chat");
  const [name, setName] = useState(params.name ?? "");
  const [prompt, setPrompt] = useState(params.prompt ?? "");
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
  const [busy, setBusy] = useState(false);
  const [themeKey, setThemeKey] = useState<FaroThemeKey | null>(() => currentThemeKey());
  // A theme switched elsewhere (Settings, a command) changes the colours; follow it here.
  useEffect(() => setThemeKey(currentThemeKey()), [c.surface0, c.accent]);
  const [councilSize, setCouncilSize] = useState(3);
  const [councilPack, setCouncilPack] = useState<CouncilPack>("general");
  const [quickCouncil, setQuickCouncil] = useState(false);
  // Escape closes an open model or arena panel and puts focus back on the button that opened it.
  const triggerRef = useRef<{ focus?: () => void } | null>(null);
  useEffect(() => {
    if (!picking || Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: { key: string }) => {
      if (e.key !== "Escape") return;
      setPicking(false);
      triggerRef.current?.focus?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);
  const [councilInProject, setCouncilInProject] = useState(false);
  // Paseo's compact flag only knows the window; a side pane can be narrow on a wide screen.
  const [width, setWidth] = useState<number | null>(null);
  const narrow = layout.compact || (width !== null && width < 640);
  const convene = useRpc(startCouncil);

  /** Changing mode closes the open picker, so the layout doesn't jump under it. */
  const setMode = (next: Mode) => {
    setModeState(next);
    setPicking(false);
    setTriedSubmit(false);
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
  };
  // Something worth keeping: not the plain starting setup, and not already saved.
  const plain = mode === "chat" && !choice && !isolate && !planFirst;
  const canSavePreset = settings.status === "ready" && !plain && presets.length < 12 && !presets.some((p) => samePreset(p, currentPreset));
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
    toast.show(`Saved "${name}". Long press a preset to remove it.`);
  };
  const removePreset = (id: string) => {
    const gone = presets.find((p) => p.id === id);
    savePresets(presets.filter((p) => p.id !== id));
    if (gone) toast.show(`Removed "${gone.name}".`);
  };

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
  const seatPicks = (routing.data?.picks ?? []).slice(0, councilSize).map((p, i) => ranked.find((r) => r.key === seatOverrides[i]) ?? p);
  const cycleSeat = (i: number) => {
    const pool = ranked.filter((r) => r.score > -5);
    if (pool.length < 2) return;
    const at = pool.findIndex((r) => r.key === seatPicks[i]?.key);
    const next = pool[(at + 1) % pool.length]!;
    setSeatOverrides((o) => ({ ...o, [i]: next.key }));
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
        const seats = Object.keys(seatOverrides).length ? seatPicks.map((p) => p.key) : undefined;
        const { chairId, members } = await convene({ question: prompt.trim(), workspaceId: workspace.id, size: councilSize,
          seats,
          debate: (forceDebate && !quickCouncil) || undefined,
          quick: quickCouncil || undefined,
          pack: councilPack === "general" ? undefined : councilPack,
        });
        setSeatOverrides({});
        toast.show(`Council started with ${members.length} members.`);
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
        if (lanes.length < 2) throw new Error("Arena needs at least two models.");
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
        if (ready.length < 2) throw firstError instanceof Error ? firstError : new Error("Couldn't create the arena's worktrees.");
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
        if (created.length === 0) throw firstError instanceof Error ? firstError : new Error("No arena model started.");
        const judged = settings.status === "ready" && settings.values.autoJudge;
        const short = created.length < lanes.length ? ` ${lanes.length - created.length} couldn't start.` : "";
        toast.show(`Arena started: ${created.length} models.${short}${judged && created.length >= 2 ? " A judge will compare them." : ""}`);
        setPrompt("");
        if (created[0]) navigation?.openWorkspace({ workspaceId: created[0] });
        return;
      }

      let launch: { config: { provider: string; thinkingOptionId?: string; modeId?: string }; metadata?: Record<string, string> };
      if (auto) {
        // Route at launch so the pick reflects quota right now.
        const fresh = await fetchRoute({ text: prompt.trim().slice(0, 8000) });
        const pick = fresh.picks[0];
        if (!pick) throw new Error(fresh.blocked[0] ?? "No provider available.");
        launch = routedAgent(pick, fresh.kind);
      } else {
        if (!manual) throw new Error("Pick a model.");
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
        if (mode === "new") toast.show(folder.created ? `Created ${folder.path}` : `Using ${folder.path}`);
        workspace = await paseo.workspaces.create({
          source: { kind: "directory", path: folder.path },
          title: mode === "new" ? name.trim() : firstLine,
          agent: { ...launch, cwd: folder.path, prompt: text },
        });
      }
      setPrompt("");
      setName("");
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
        backgroundColor: glassFill,
        borderRadius: 26,
        borderWidth: 0,
        ...edge(glassEdge),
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
    [c, narrow, glassFill, glassEdge],
  );

  const placeholder =
    mode === "chat"
      ? "Ask anything…"
      : mode === "new"
        ? "What to build…"
        : mode === "swarm"
          ? "One task, several models…"
          : council
            ? "The decision, with context…"
            : `Task for ${project?.projectDisplayName ?? "the project"}…`;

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
              ...(busyBackdrop ? { ...liquid(c, "soft", 14), paddingHorizontal: narrow ? 18 : 32, paddingVertical: narrow ? 12 : 16, borderRadius: 28 } : {}),
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 }}>
              <Mark seed="faro" size={20} bg={c.accent} fg={c.accentForeground} />
              <Text style={{ color: c.foregroundMuted, fontSize: 14, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>{greeting()}</Text>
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
              What are we building?
            </Text>
            {working + waiting > 0 ? (
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                {waiting > 0 ? <Chip c={c} dot={c.statusWarning} label={`${waiting} need you`} onPress={() => openFaro("mission")} /> : null}
                {working > 0 ? <Chip c={c} dot={c.accent} label={`${working} working`} onPress={() => openFaro("mission")} /> : null}
              </View>
            ) : null}
          </Enter>

          {/* Mode tabs: one glass capsule, active mode raised */}
          <Enter delay={40} style={{ alignItems: "center" }}>
            <View style={[liquid(c, "soft", 20), { flexDirection: "row", justifyContent: "center", gap: 2, padding: 3, borderRadius: 999 }]}>
            {MODES.map((m) => {
              const active = mode === m.key;
              return (
                <Pressable
                  key={m.key}
                  accessibilityRole="tab"
                  accessibilityLabel={`${m.label}: ${m.hint}`}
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
                      backgroundColor: active ? glassFill : (st as Hover).hovered ? glassSoft : "transparent",
                      borderWidth: 0,
                      ...edge(active ? glassEdge : "none"),
                    },
                    tabEase,
                  ]}
                >
                  {narrow ? null : <Icon name={m.icon} size={13} color={active ? c.foreground : c.foregroundMuted} />}
                  <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 13, fontWeight: active ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>{m.label}</Text>
                </Pressable>
              );
            })}
            </View>
          </Enter>

          {/* Presets: saved setups, one tap to restore; long press removes */}
          {/* The row and the Save chip keep their space while hidden, so toggling a mode doesn't shift the composer */}
          {settings.status === "ready" ? (
            <Enter delay={60} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 }}>
              {presets.map((p) => (
                <Chip
                  key={p.id}
                  c={c}
                  flat
                  icon="Bookmark"
                  label={p.name}
                  active={samePreset(p, currentPreset)}
                  accessibilityLabel={`Preset ${p.name}. Long press to remove`}
                  onPress={() => applyPreset(p)}
                  onLongPress={() => removePreset(p.id)}
                />
              ))}
              {canSavePreset || presets.length < 12 ? (
                <View
                  pointerEvents={canSavePreset ? "auto" : "none"}
                  aria-hidden={!canSavePreset}
                  importantForAccessibility={canSavePreset ? "auto" : "no-hide-descendants"}
                  accessibilityElementsHidden={!canSavePreset}
                  style={{ opacity: canSavePreset ? 1 : 0 }}
                >
                  <Chip c={c} flat icon="BookmarkPlus" label={presets.length ? "Save" : "Save as preset"} accessibilityLabel="Save this setup as a preset" disabled={!canSavePreset} onPress={savePreset} />
                </View>
              ) : null}
            </Enter>
          ) : null}

          {/* Composer */}
          <Enter delay={80}>
            <View style={s.composer}>
              <Sheen c={c} inset={24} />
              {mode === "new" ? (
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder="Project name"
                  placeholderTextColor={c.foregroundMuted}
                  accessibilityLabel="Project name"
                  style={{
                    color: c.foreground,
                    fontSize: 14,
                    fontWeight: "600",
                    paddingVertical: 4,
                    borderBottomWidth: 1,
                    borderBottomColor: c.border,
                    outlineWidth: 0,
                  }}
                />
              ) : null}

              {council ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  <Chip c={c} flat icon="MessageCircle" label="No project" active={!councilInProject} onPress={() => setCouncilInProject(false)} />
                  {shownProjects.map((p) => (
                    <Chip
                      key={p.projectId}
                      c={c}
                      flat
                      icon="Folder"
                      label={p.projectDisplayName}
                      active={councilInProject && p.projectId === project?.projectId}
                      onPress={() => {
                        setProjectId(p.projectId);
                        setCouncilInProject(true);
                      }}
                      accessibilityLabel={`Council reads ${p.projectDisplayName}`}
                    />
                  ))}
                  {projects.length > shownProjects.length ? (
                    <Chip c={c} flat icon="FolderSearch" label={`All projects (${projects.length})`} active={showAllProjects} onPress={() => setShowAllProjects((v) => !v)} />
                  ) : null}
                </ScrollView>
              ) : null}

              {needsProject ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {projectsQuery.isLoading && projects.length === 0 ? (
                    <Loading c={c} />
                  ) : projects.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No projects on this host.</Text>
                  ) : (
                    <>
                      {shownProjects.map((p) => (
                        <Chip
                          key={p.projectId}
                          c={c}
                          flat
                          icon="Folder"
                          label={p.projectDisplayName}
                          active={p.projectId === project?.projectId}
                          onPress={() => setProjectId(p.projectId)}
                        />
                      ))}
                      {projects.length > shownProjects.length ? (
                        <Chip c={c} flat icon="FolderSearch" label={`All projects (${projects.length})`} active={showAllProjects} onPress={() => setShowAllProjects((v) => !v)} />
                      ) : null}
                    </>
                  )}
                </ScrollView>
              ) : null}

              {showAllProjects && (needsProject || council) ? (
                <View style={{ gap: 4 }}>
                  <Search
                    c={c}
                    value={projectQuery}
                    onChange={setProjectQuery}
                    placeholder="Search projects"
                    onSubmit={() => {
                      const p = allProjects[0];
                      if (!p) return;
                      setProjectId(p.projectId);
                      if (council) setCouncilInProject(true);
                      setShowAllProjects(false);
                      setProjectQuery("");
                    }}
                  />
                  <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                    {allProjects.length === 0 ? (
                      <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 8 }}>No project matches.</Text>
                    ) : (
                      allProjects.map((p) => {
                        const selected = p.projectId === project?.projectId && (!council || councilInProject);
                        return (
                          <Pressable
                            key={p.projectId}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            accessibilityLabel={`Use ${p.projectDisplayName}`}
                            onPress={() => {
                              setProjectId(p.projectId);
                              if (council) setCouncilInProject(true);
                              setShowAllProjects(false);
                              setProjectQuery("");
                            }}
                            style={(st) => ({
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 9,
                              paddingVertical: 7,
                              paddingHorizontal: 10,
                              borderRadius: 10,
                              backgroundColor: selected ? alpha(c.accent, 0.14) : (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
                            })}
                          >
                            <Icon name="Folder" size={13} color={selected ? c.accent : c.foregroundMuted} />
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: selected ? "600" : "500", fontFamily: SANS }}>
                                {p.projectDisplayName}
                              </Text>
                              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
                                {p.projectRootPath}
                              </Text>
                            </View>
                          </Pressable>
                        );
                      })
                    )}
                  </ScrollView>
                </View>
              ) : null}

              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                multiline
                autoFocus
                placeholder={placeholder}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel="Task"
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
                <View style={{ gap: 4 }}>
                  {seatPicks.map((p, i) => (
                    <Pressable
                      key={`${p.key}-${i}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Seat ${i + 1}: ${p.modelLabel ?? p.label}. Tap for another model`}
                      onPress={() => cycleSeat(i)}
                      style={(st) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        paddingHorizontal: 4,
                        minHeight: 30,
                        borderRadius: 8,
                        backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
                      })}
                    >
                      <ModelTile c={c} vendor={p.vendor} size={22} />
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", minWidth: narrow ? 0 : 140, fontFamily: SANS }}>
                        {`Seat ${i + 1}`}
                      </Text>
                      <Text numberOfLines={1} style={{ color: seatOverrides[i] ? c.foreground : c.foregroundMuted, fontSize: 12.5, flex: 1, fontFamily: SANS }}>
                        {p.modelLabel ?? p.label}
                      </Text>
                      <Icon name="RefreshCw" size={11} color={c.foregroundMuted} />
                    </Pressable>
                  ))}
                  {seatPicks.length >= 2 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 4, fontFamily: SANS }}>
                      {`Lenses: ${COUNCIL_PACKS[councilPack].lenses
                        .slice(0, councilSize)
                        .map((l) => l.split(":")[0])
                        .join(" · ")}, rotated across seats.`}
                    </Text>
                  ) : null}
                  {seatPicks.length >= 2 ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingTop: 2 }}>
                      {COUNCIL_PACK_KEYS.map((k) => (
                        <Chip
                          key={k}
                          c={c}
                          flat
                          label={COUNCIL_PACKS[k].label}
                          active={councilPack === k}
                          onPress={() => setCouncilPack(k)}
                          accessibilityLabel={`${COUNCIL_PACKS[k].label} lenses`}
                        />
                      ))}
                      <Chip
                        c={c}
                        flat
                        icon="FastForward"
                        label="Quick (1 round)"
                        active={quickCouncil}
                        onPress={() => setQuickCouncil((v) => !v)}
                        accessibilityLabel="One round only: no rebuttals"
                      />
                      {!quickCouncil ? (
                        <Chip
                          c={c}
                          flat
                          icon="Swords"
                          label="Always rebut"
                          active={forceDebate}
                          onPress={() => setForceDebate((v) => !v)}
                          accessibilityLabel="Hold the rebuttal round even when everyone agrees"
                        />
                      ) : null}
                      {Object.keys(seatOverrides).length ? <LinkButton c={c} label="Reset seats" onPress={() => setSeatOverrides({})} /> : null}
                    </View>
                  ) : null}
                  {routing.isLoading ? <Loading c={c} /> : null}
                  {routing.data && routing.data.picks.length < 2 ? (
                    <Text style={{ color: c.statusWarning, fontSize: 11.5, paddingHorizontal: 4 }}>
                      {`Needs two models. ${routing.data.blocked.slice(0, 2).join(" · ")}`}
                    </Text>
                  ) : routing.data && routing.data.picks.length < councilSize ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 4 }}>
                      {`${routing.data.picks.length} providers free. Some models repeat.`}
                    </Text>
                  ) : null}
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
                        label="Council members"
                        options={[2, 3, 4].map((n) => ({ key: String(n), label: String(n) }))}
                        value={String(councilSize)}
                        onChange={(n) => setCouncilSize(Number(n))}
                      />
                      <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>members</Text>
                    </View>
                  ) : mode === "swarm" ? (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => setPicking((v) => !v)}
                      tile={<ModelTile c={c} auto={arenaAuto} vendor={arenaAuto ? undefined : "other"} size={20} />}
                      title={arenaAuto ? "Auto" : `${arenaPicks.length} ${arenaPicks.length === 1 ? "model" : "models"}`}
                      detail={arenaAuto ? `${route.picks.length || 3} models` : arenaPicks.map((p) => p.name).join(", ")}
                      label="Arena models. Change"
                    />
                  ) : (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => setPicking((v) => !v)}
                      tile={<ModelTile c={c} auto={!trigger.vendor} vendor={trigger.vendor ?? undefined} size={20} />}
                      title={trigger.title}
                      detail={trigger.detail}
                      label={`Model: ${trigger.title}${trigger.detail ? `, ${trigger.detail}` : ""}. Change`}
                    />
                  )}
                  {mode === "project" && isGit ? (
                    <Chip c={c} flat icon="GitBranch" label="Worktree" active={isolate} onPress={() => setIsolate((v) => !v)} accessibilityLabel="Use a worktree" />
                  ) : null}
                  {!council ? <Chip c={c} flat icon="ListChecks" label="Plan first" active={planFirst} onPress={() => setPlanFirst((v) => !v)} /> : null}
                </View>
                {blocker && (triedSubmit || prompt.trim()) && !busy ? (
                  <Text numberOfLines={1} accessibilityLiveRegion="polite" style={{ color: triedSubmit ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, alignSelf: "center", fontFamily: SANS }}>
                    {blocker}
                  </Text>
                ) : null}
                <IconButton
                  c={c}
                  icon="ArrowUp"
                  busy={busy}
                  label={blocker && !busy ? `Can't start: ${blocker}` : mode === "swarm" ? "Start arena" : council ? "Start council" : "Start"}
                  onPress={() => void submit()}
                  filled
                  size={34}
                  disabled={busy}
                />
              </View>

              {picking && mode === "swarm" ? (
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
                  label={st.label}
                  onPress={() => {
                    setPrompt(st.text);
                    // Land on the first <placeholder>, selected, so typing replaces it.
                    setSelection(firstPlaceholder(st.text) ?? undefined);
                  }}
                />
              ))}
            </Enter>
          ) : null}

          {/* Recent */}
          {recent.length > 0 ? (
            <Enter delay={160} style={{ gap: 8, marginTop: 6 }}>
              <Label c={c} trailing={<LinkButton c={c} label="Mission Control" onPress={() => openFaro("mission")} />}>
                Recent
              </Label>
              <Card c={c} padded={false}>
                {recent.map((ref, i) => (
                  <RecentRow key={ref.key} agentRef={ref} c={c} first={i === 0} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
                ))}
              </Card>
            </Enter>
          ) : null}

          {/* Theme gallery */}
          <Enter delay={200} style={{ gap: 8, marginTop: 8 }}>
            <Label c={c}>Theme</Label>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {FARO_THEMES.map((t) => {
                const active = themeKey === t.key;
                return (
                  <Pressable
                    key={t.key}
                    accessibilityRole="button"
                    accessibilityLabel={`${t.name} theme`}
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setThemeKey(t.key);
                      switchTheme(t.key, queryClient);
                    }}
                    style={(st) => ({
                      flexGrow: 1,
                      flexBasis: narrow ? "46%" : "22%",
                      gap: 8,
                      padding: 10,
                      borderRadius: R.card,
                      ...edge(active ? `0 0 0 2px ${c.accent}` : "none"),
                      backgroundColor: (st as Hover).hovered ? glassFill : glassSoft,
                    })}
                  >
                    <View
                      style={{
                        height: 46,
                        borderRadius: 10,
                        backgroundColor: t.colors.background,
                        overflow: "hidden",
                        flexDirection: "row",
                        alignItems: "flex-end",
                        padding: 7,
                        gap: 4,
                      }}
                    >
                      {t.swatch.map((color, i) => (
                        <View
                          key={color}
                          style={{
                            width: 16 + i * 2,
                            height: 16 + i * 2,
                            borderRadius: 999,
                            backgroundColor: color,
                            marginLeft: i === 0 ? 0 : -8,
                            borderWidth: 2,
                            borderColor: t.colors.background,
                          }}
                        />
                      ))}
                      <View style={{ flex: 1 }} />
                      <View style={{ width: 18, height: 6, borderRadius: 3, backgroundColor: t.colors.accent ?? t.colors.foreground }} />
                    </View>
                    <View>
                      <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{t.name}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                        {t.tagline}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </Enter>
        </View>
      </ScrollView>
    </View>
  );
}
