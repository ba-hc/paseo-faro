import { useAgent, useAgents, usePaseo, useRpc, useSettings, type AgentRef, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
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
import { COUNCIL_LENSES } from "../shared/council";
import { KIND_LABEL, classify } from "../shared/router";
import { RouteChip, vendorColor } from "./fleet";
import { FARO_THEMES, type FaroThemeKey } from "./themes";
import { R, SANS, T, agentBucket, ago, bucketTone, folderName, isLight, isListed, isUnread, modelLabel, type Colors, type Hover } from "./tokens";
import { Card, Chip, Dot, Enter, IconButton, Kbd, Label, Loading, Mark, Sheen, liquid, useEase } from "./ui";
import { openFaro, shareNavigation } from "./nav";
import { activeFaroTheme, currentThemeKey, switchTheme } from "./web";

type Mode = "chat" | "project" | "new" | "swarm" | "council";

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

function slugPreview(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
}

function useAppQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

const AUTO = "auto";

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

function agentConfig(p: FaroProfile) {
  return {
    provider: p.provider,
    ...(p.thinkingOptionId ? { thinkingOptionId: p.thinkingOptionId } : {}),
    ...(p.modeId ? { modeId: p.modeId } : {}),
  };
}

// ── Recent thread row ─────────────────────────────────────────────────────────────────────────

function RecentRow({ agentRef, c, first, onOpen }: { agentRef: AgentRef; c: Colors; first: boolean; onOpen: (id: string, host: string) => void }) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${agent.title ?? "thread"}`}
      onPress={() => onOpen(agent.id, agent.hostId)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.border,
        backgroundColor: (s as Hover).hovered ? c.surface2 : "transparent",
      })}
    >
      <Mark seed={agent.id} size={22} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.body, fontWeight: isUnread(agent) ? "600" : "500", fontFamily: SANS }}>
          {agent.title?.trim() || "Untitled"}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, marginTop: 1 }}>
          {`${folderName(agent.cwd)}  ·  ${modelLabel(agent.provider, agent.model)}`}
        </Text>
      </View>
      {bucket !== "rest" ? <Dot color={tone.color} live={bucket === "running"} /> : isUnread(agent) ? <Dot color={c.accent} size={6} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontVariant: ["tabular-nums"], minWidth: 34, textAlign: "right" }}>
        {ago(agent.lastActivityAt)}
      </Text>
    </Pressable>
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
  shareNavigation(navigation);
  const display = (activeFaroTheme(c.surface0) ?? FARO_THEMES[0]!).display;
  const light = isLight(c.surface0);
  const glassFill = light ? "rgba(255, 255, 255, 0.86)" : "rgba(30, 30, 34, 0.68)";
  const glassSoft = light ? "rgba(255, 255, 255, 0.6)" : "rgba(30, 30, 34, 0.5)";
  const glassEdge = light
    ? "inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 0 0 1px rgba(22, 26, 34, 0.07), 0 6px 18px -10px rgba(0, 0, 0, 0.28), 0 28px 70px -30px rgba(20, 24, 34, 0.35)"
    : "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 0 1px rgba(255, 255, 255, 0.08), 0 10px 28px -12px rgba(0, 0, 0, 0.7)";
  const heroShadow = light ? "rgba(255, 255, 255, 0.55)" : "rgba(0, 0, 0, 0.45)";
  const tabEase = useEase("background-color, box-shadow", 200);

  const initialMode: Mode = (["chat", "project", "new", "swarm", "council"] as const).find((m) => m === params.mode) ?? "chat";
  const [mode, setMode] = useState<Mode>(initialMode);
  const [name, setName] = useState(params.name ?? "");
  const [prompt, setPrompt] = useState(params.prompt ?? "");
  const [profileId, setProfileId] = useState<string | null>(null);
  const [swarmIds, setSwarmIds] = useState<string[]>([]);
  const [arenaManual, setArenaManual] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isolate, setIsolate] = useState(false);
  const [planFirst, setPlanFirst] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [themeKey, setThemeKey] = useState<FaroThemeKey | null>(() => currentThemeKey());
  const [councilSize, setCouncilSize] = useState(3);
  const [councilInProject, setCouncilInProject] = useState(false);
  const convene = useRpc(startCouncil);

  const recent = useAgents({ where: isListed, orderBy: ["lastActivityAt", "desc"] }).slice(0, 5);
  const working = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  const waiting = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "needs" }).length;

  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}) });
  const projectsQuery = useQuery({ queryKey: ["faro-projects", host.id], queryFn: () => paseo.projects.list() });
  const list = profiles.data?.profiles ?? [];
  const autoDefault = settings.status === "ready" ? settings.values.autoRoute : true;
  const auto = profileId === AUTO || (profileId === null && autoDefault);
  const selected = list.find((p) => p.id === (profileId ?? profiles.data?.defaultId)) ?? list[0];
  const swarm = list.filter((p) => swarmIds.includes(p.id));
  const arenaAuto = mode === "swarm" && !arenaManual;
  const council = mode === "council";
  const typed = useMemo(() => classify(prompt), [prompt]);
  const kind = council ? "plan" : typed;
  const routeCount = arenaAuto ? 3 : council ? councilSize : 1;
  const routing = useQuery({
    queryKey: ["faro-route", host.id, kind, routeCount],
    queryFn: () => fetchRoute({ kind, count: routeCount }),
    enabled: (auto && mode !== "swarm") || arenaAuto || council,
    staleTime: 30_000,
  });
  const routePick = routing.data?.picks[0] ?? null;
  const projects = projectsQuery.data?.projects ?? [];
  const project = projects.find((p) => p.projectId === projectId) ?? projects[0] ?? null;
  const isGit = (project as { projectKind?: string } | null)?.projectKind !== "non_git";
  const projectsDir = (settings.status === "ready" && settings.values.projectsDir.trim()) || "~/Work";
  const slug = slugPreview(name);

  const needsProject = mode === "project" || mode === "swarm";
  const canSubmit =
    !busy &&
    prompt.trim().length > (council ? 2 : 0) &&
    (!council || (routing.data?.picks.length ?? 0) >= 2) &&
    (council || (mode === "swarm" ? (arenaAuto ? (routing.data?.picks.length ?? 0) >= 2 : swarm.length >= 2) && !!project : auto ? !!routePick : !!selected)) &&
    (!needsProject || !!project) &&
    (mode !== "new" || slug.length > 0);

  async function submit() {
    if (!canSubmit) return;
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
        const { chairId, members } = await convene({ question: prompt.trim(), workspaceId: workspace.id, size: councilSize });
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
          : swarm.map((p) => ({ name: p.name, config: agentConfig(p), metadata: {} as Record<string, string> }));
        if (lanes.length < 2) throw new Error("Arena needs at least two models.");
        for (const p of lanes) {
          const ws = await paseo.workspaces.create({
            source: { kind: "worktree", cwd: project.projectRootPath, projectId: project.projectId, action: "branch-off" },
            title: `${firstLine} · ${p.name}`.slice(0, 70),
          });
          await ws.agents.create({
            config: p.config,
            prompt: text,
            labels: { [LABEL_ROLE]: ROLE_SWARM },
            metadata: {
              ...p.metadata,
              [SWARM_META.title]: firstLine,
              [SWARM_META.id]: swarmId,
              [SWARM_META.size]: String(swarm.length),
              [SWARM_META.prompt]: text.slice(0, 4000),
              [SWARM_META.root]: project.projectRootPath,
              [SWARM_META.project]: project.projectId,
            },
          });
          created.push(ws.id);
        }
        const judged = settings.status === "ready" && settings.values.autoJudge;
        toast.show(`Arena started: ${created.length} models.${judged ? " A judge will compare them." : ""}`);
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
        if (!selected) throw new Error("No agent profiles.");
        launch = { config: agentConfig(selected) };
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
        boxShadow: glassEdge,
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 10,
        gap: 10,
      },
      input: {
        color: c.foreground,
        fontSize: 15,
        lineHeight: 23,
        minHeight: layout.compact ? 72 : 88,
        textAlignVertical: "top" as const,
        outlineWidth: 0,
        borderWidth: 0,
        fontFamily: SANS,
      },
      toolbar: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, flexWrap: "wrap" as const },
    }),
    [c, layout.compact, glassFill, glassEdge],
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
        : `${host.label}  ·  ~/Paseo/Chats`;

  return (
    <View testID="faro-home" style={{ flex: 1, backgroundColor: "transparent" }}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: layout.compact ? 16 : 40, paddingBottom: 56 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ width: "100%", maxWidth: 700, gap: 18 }}>
          {/* Hero */}
          <Enter style={{ alignItems: "center", gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <Mark seed="faro" size={22} bg={c.accent} fg={c.accentForeground} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", letterSpacing: 1.4, textTransform: "uppercase" }}>
                {`${greeting()}  ·  ${host.label}`}
              </Text>
            </View>
            <Text
              style={{
                color: c.foreground,
                fontFamily: display.family,
                fontStyle: display.italic ? "italic" : "normal",
                fontWeight: display.weight,
                fontSize: layout.compact ? 36 : 56,
                lineHeight: layout.compact ? 42 : 62,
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
            <View style={[liquid(c, "soft", 20), { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 2, padding: 3, borderRadius: 999 }]}>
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
                      paddingHorizontal: layout.compact ? 10 : 13,
                      borderRadius: R.chip,
                      backgroundColor: active ? glassFill : (st as Hover).hovered ? glassSoft : "transparent",
                      borderWidth: 0,
                      boxShadow: active ? glassEdge : "none",
                    },
                    tabEase,
                  ]}
                >
                  <Icon name={m.icon} size={13} color={active ? c.foreground : c.foregroundMuted} />
                  <Text style={{ color: active ? c.foreground : c.foregroundMuted, fontSize: 12.5, fontWeight: active ? "600" : "500" }}>{m.label}</Text>
                </Pressable>
              );
            })}
            </View>
          </Enter>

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
                  <Chip c={c} icon="MessageCircle" label="No project" active={!councilInProject} onPress={() => setCouncilInProject(false)} />
                  {projects.slice(0, 12).map((p) => (
                    <Chip
                      key={p.projectId}
                      c={c}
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
                </ScrollView>
              ) : null}

              {needsProject ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {projectsQuery.isLoading ? (
                    <Loading c={c} />
                  ) : projects.length === 0 ? (
                    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No projects on this host.</Text>
                  ) : (
                    projects.slice(0, 12).map((p) => (
                      <Chip
                        key={p.projectId}
                        c={c}
                        icon="Folder"
                        label={p.projectDisplayName}
                        active={p.projectId === project?.projectId}
                        onPress={() => setProjectId(p.projectId)}
                      />
                    ))
                  )}
                </ScrollView>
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
                onKeyPress={(event) => {
                  const native = event.nativeEvent as { key: string; shiftKey?: boolean };
                  if (native.key === "Enter" && !native.shiftKey) {
                    event.preventDefault?.();
                    void submit();
                  }
                }}
              />

              {council ? (
                <View style={{ gap: 4 }}>
                  {(routing.data?.picks ?? []).slice(0, councilSize).map((p, i) => (
                    <View key={`${p.key}-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
                      <View style={{ width: 7, height: 7, borderRadius: 1.5, backgroundColor: vendorColor(p.vendor) }} />
                      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600", minWidth: 128 }}>{COUNCIL_LENSES[i % COUNCIL_LENSES.length]!.split(":")[0]}</Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>{p.label}</Text>
                    </View>
                  ))}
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

              {mode === "swarm" ? (
                <View style={{ gap: 6 }}>
                  <View style={s.toolbar}>
                    <Chip c={c} icon="Sparkles" label="Auto" active={!arenaManual} onPress={() => setArenaManual(false)} />
                    <Chip c={c} icon="ListChecks" label="Manual" active={arenaManual} onPress={() => setArenaManual(true)} />
                  </View>
                  {!arenaManual ? (
                    <View style={{ gap: 4 }}>
                      {(routing.data?.picks ?? []).map((p) => (
                        <View key={p.key} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
                          <View style={{ width: 7, height: 7, borderRadius: 1.5, backgroundColor: vendorColor(p.vendor) }} />
                          <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{p.label}</Text>
                          {p.quota ? (
                            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{`${Math.round(p.quota.remaining * 100)}% left`}</Text>
                          ) : null}
                        </View>
                      ))}
                      {routing.data && routing.data.picks.length < 2 ? (
                        <Text style={{ color: c.statusWarning, fontSize: 11.5, paddingHorizontal: 4 }}>
                          {`Only ${routing.data.picks.length} model available. ${routing.data.blocked.slice(0, 2).join(" · ")}`}
                        </Text>
                      ) : null}
                    </View>
                  ) : (
                    <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5 }}>Pick 2 to 4 models.</Text>
                  )}
                  {arenaManual ? (
                  <View style={s.toolbar}>
                    {list.map((p) => {
                      const on = swarmIds.includes(p.id);
                      return (
                        <Chip
                          key={p.id}
                          c={c}
                          icon={on ? "Check" : "Plus"}
                          label={p.name}
                          active={on}
                          onPress={() =>
                            setSwarmIds((ids) => (on ? ids.filter((id) => id !== p.id) : ids.length >= 4 ? ids : [...ids, p.id]))
                          }
                        />
                      );
                    })}
                  </View>
                  ) : null}
                </View>
              ) : null}

              <View style={s.toolbar}>
                {council ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {[2, 3, 4].map((n) => (
                      <Chip key={n} c={c} label={String(n)} active={councilSize === n} onPress={() => setCouncilSize(n)} accessibilityLabel={`${n} members`} />
                    ))}
                    <Text style={{ color: c.foregroundMuted, fontSize: 12, marginLeft: 2 }}>members</Text>
                  </View>
                ) : mode !== "swarm" ? (
                  profiles.isLoading ? (
                    <Loading c={c} />
                  ) : (
                    <Chip
                      c={c}
                      icon={auto ? "Sparkles" : "Cpu"}
                      label={auto ? "Auto" : selected ? selected.name : "No profiles"}
                      onPress={() => setPicking((v) => !v)}
                      accessibilityLabel={`Model: ${auto ? "auto" : (selected?.name ?? "")}. Change`}
                    />
                  )
                ) : null}
                {mode === "project" && isGit ? (
                  <Chip c={c} icon="GitBranch" label="Worktree" active={isolate} onPress={() => setIsolate((v) => !v)} accessibilityLabel="Use a worktree" />
                ) : null}
                {!council ? <Chip c={c} icon="ListChecks" label="Plan first" active={planFirst} onPress={() => setPlanFirst((v) => !v)} /> : null}
                <View style={{ flex: 1 }} />
                <IconButton
                  c={c}
                  icon="ArrowUp" busy={busy}
                  label={mode === "swarm" ? "Start arena" : council ? "Start council" : "Start"}
                  onPress={() => void submit()}
                  filled
                  size={34}
                  disabled={!canSubmit}
                />
              </View>

              {auto && mode !== "swarm" && !council ? (
                <RouteChip c={c} kind={prompt.trim() ? kind : null} pick={routePick} blocked={routing.data?.blocked ?? []} loading={routing.isLoading} />
              ) : null}

              {picking && mode !== "swarm" && !council ? (
                <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 6, gap: 1 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Let Faro pick the model"
                    accessibilityState={{ selected: auto }}
                    onPress={() => {
                      setProfileId(AUTO);
                      setPicking(false);
                    }}
                    style={(st) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingVertical: 7,
                      paddingHorizontal: 8,
                      borderRadius: R.control,
                      backgroundColor: (st as Hover).hovered ? c.surface2 : "transparent",
                    })}
                  >
                    <View style={{ width: 14 }}>{auto ? <Icon name="Check" size={14} color={c.foreground} /> : null}</View>
                    <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>Auto</Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{`By task and quota · ${KIND_LABEL[kind].toLowerCase()}`}</Text>
                  </Pressable>
                  {list.map((p) => {
                    const active = !auto && p.id === selected?.id;
                    return (
                      <Pressable
                        key={p.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Use ${p.name}`}
                        accessibilityState={{ selected: active }}
                        onPress={() => {
                          setProfileId(p.id);
                          setPicking(false);
                        }}
                        style={(st) => ({
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 10,
                          paddingVertical: 7,
                          paddingHorizontal: 8,
                          borderRadius: R.control,
                          backgroundColor: (st as Hover).hovered ? c.surface2 : "transparent",
                        })}
                      >
                        <View style={{ width: 14 }}>{active ? <Icon name="Check" size={14} color={c.foreground} /> : null}</View>
                        <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }}>{p.name}</Text>
                        <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{modelLabel(p.provider)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingTop: 8 }}>
              <Icon name={needsProject || mode === "new" || (council && councilInProject) ? "FolderOpen" : "Server"} size={12} color={c.foregroundMuted} />
              <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro + 0.5 }}>
                {pathHint}
              </Text>
              {!layout.compact ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Kbd c={c}>⏎</Kbd>
                  <Text style={{ color: c.foregroundMuted, fontSize: T.micro }}>send</Text>
                  <View style={{ width: 6 }} />
                  <Kbd c={c}>⇧⏎</Kbd>
                  <Text style={{ color: c.foregroundMuted, fontSize: T.micro }}>newline</Text>
                </View>
              ) : null}
            </View>
          </Enter>

          {/* Starters */}
          {!prompt.trim() ? (
            <Enter delay={120} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "center" }}>
              {(council ? COUNCIL_STARTERS : STARTERS).map((st) => (
                <Chip key={st.label} c={c} icon={st.icon} label={st.label} onPress={() => setPrompt(st.text)} />
              ))}
            </Enter>
          ) : null}

          {/* Recent */}
          {recent.length > 0 ? (
            <Enter delay={160} style={{ gap: 8, marginTop: 6 }}>
              <Label c={c} trailing={<Chip c={c} label="Mission Control" icon="LayoutGrid" onPress={() => openFaro("mission")} />}>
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
                      flexBasis: layout.compact ? "46%" : "22%",
                      gap: 8,
                      padding: 10,
                      borderRadius: R.card,
                      borderWidth: active ? 2 : 1,
                      borderColor: active ? c.accent : "transparent",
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
