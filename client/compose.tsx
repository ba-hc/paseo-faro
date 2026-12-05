/**
 * New thread: one box, four chips (project, model, mode, worktree) and Send. Auto's pick is worked out
 * while you type, so Send starts at once; the thread opens as soon as its workspace exists, before
 * the agent has finished starting.
 */
import { usePaseo, useProject, useProjects, useRpc, type PluginPaseoApi, type PluginScreenProps, type ProjectRef } from "@getpaseo/plugin/client";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { LABEL_ROLE, ROLE_SWARM, SWARM_META, prepareFolder, routeTask, startCouncil, type RoutePickOut } from "../shared/contracts";
import { HIVE_DEFAULT_SIZE, hiveStart } from "../shared/hive";
import { warmFolder } from "../shared/project-contracts";
import { getClient, modelFor, setModelFor, setPrefs, useDebounced, usePrefs, type Mode, type ModelChoice } from "./data";
import { t } from "./i18n";
import { Btn, Chip, FONT, MenuItem, Popover, T, enterSends, hairline, isWeb } from "./kit";
import { ModelPicker, choiceLabel, inputSize, useLanes, usableChoice } from "./picker";
import { ProjectMenu, useFallbackProject } from "./project-menu";
import { FRESH_WALK, prompts, walkPrompts } from "./prompts";
import { agentStart, chatFolder as chatFolderOf, keepPrompt, routedConfig, startThread, titleOf, type Route } from "./start";

export const MODES: ReadonlyArray<{ id: Mode; icon: string; label: string; hint: string; needsGit?: boolean }> = [
  { id: "single", icon: "User", label: "Single", hint: "One agent, no extras. Fastest." },
  { id: "orchestrator", icon: "Workflow", label: "Orchestrator", hint: "A lead plans; cheap workers build; checks and a review gate it." },
  { id: "swarm", icon: "Hexagon", label: "Swarm", hint: "Cheap models split the task and build the parts at once.", needsGit: true },
  { id: "arena", icon: "Columns3", label: "Arena", hint: "The same task on several models, each in its worktree; a judge compares.", needsGit: true },
  { id: "council", icon: "Scale", label: "Council", hint: "Models from several vendors debate a decision." },
  { id: "chat", icon: "MessageCircle", label: "Chat", hint: "A quick question, outside any project." },
];

const PLACEHOLDER: Record<Mode, string> = {
  single: "What should we build?",
  orchestrator: "What should we build?",
  swarm: "Describe the task for the swarm",
  arena: "Same task, several models",
  council: "The decision to debate",
  chat: "Ask anything",
};

/**
 * The new thread's own box, when Paseo shows it as the focused composer and it is empty: a prompt is never put
 * over what someone typed, nor into a running agent's composer. False when it can't be reached.
 */
export function promptToDraft(text: string): boolean {
  try {
    const composer = getClient()?.composers({ focused: true })[0];
    if (!composer || composer.context !== "draft" || composer.prompt.trim()) return false;
    composer.setPrompt(text);
    return true;
  } catch {
    return false;
  }
}

/** What Auto's pick is for, after its name on the chip: "Auto · Opus 5.5 · plans". */
export const KIND_WORD: Record<string, string> = { plan: "plans", build: "builds", debug: "debugs", review: "reviews", ui: "UI", explore: "explores", quick: "quick" };
/** Auto's name and what it is for, as the chip and the picker show it. */
export const autoHintOf = (route: Route): string => (KIND_WORD[route.kind] ? `${route.pick.label} · ${t(KIND_WORD[route.kind]!)}` : route.pick.label);

export function ComposeScreen({ theme, host, params, navigation, layout }: PluginScreenProps) {
  const c = theme.colors;
  const compact = !!layout?.compact;
  const paseo = usePaseo();
  const toast = useToast();
  const prefs = usePrefs();
  const route = useRpc(routeTask);
  const prepare = useRpc(prepareFolder);
  const convene = useRpc(startCouncil);
  const startHive = useRpc(hiveStart);
  const warm = useRpc(warmFolder);

  const projects = useProjects({ hosts: [host.id], orderBy: "displayName" });

  const [text, setText] = useState(params.prompt ?? "");
  const [mode, setModeState] = useState<Mode>(isMode(params.mode) ? params.mode : prefs.mode);
  const [projectId, setProjectId] = useState<string | null>(params.project ?? prefs.project[host.id] ?? null);
  const [menu, setMenu] = useState<null | "project" | "model" | "mode">(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<{ focus(): void } | null>(null);
  const busyRef = useRef(false);
  // Where ArrowUp's walk through the sent prompts stands; a ref, so walking never re-renders more than setText does.
  const walk = useRef(FRESH_WALK);

  // A new open of the screen (the sidebar's +, a slash command) brings its own project and prompt.
  useEffect(() => {
    if (params.project) setProjectId(params.project);
    if (params.prompt) setText(params.prompt);
    if (isMode(params.mode)) setModeState(params.mode);
    const id = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(id);
  }, [params.n]);

  const projectRef = projects.find((p) => p.id === projectId) ?? null;
  const fallbackRef = useFallbackProject(host.id, projects);
  // A project the sidebar's + named that this host doesn't have: say so, never start in another one.
  const missing = mode !== "chat" && !!projectId && projectId === params.project && !projectRef;
  const chosenRef = mode === "chat" || missing ? null : (projectRef ?? (projectId === "" ? null : fallbackRef));
  const project = useProjectSnap(chosenRef);
  const isGit = project?.kind === "git";
  const needsGit = MODES.find((m) => m.id === mode)?.needsGit ?? false;

  // The daemon reads this folder's check and config now, so the first message finds them cached.
  const warmPath = project?.rootPath ?? "";
  useEffect(() => {
    // No project yet (a plain chat): nothing to warm, and no empty-path call to the daemon.
    if (warmPath) void warm({ cwd: warmPath }).catch(() => undefined);
  }, [warmPath, host.id]);

  // Auto's pick for this text, worked out while you type and reused by Send.
  const routeText = useDebounced(text.trim(), 350);
  const [preview, setPreview] = useState<{ text: string; key: string; route: Route } | null>(null);
  // The model remembered for this host, if the host still offers it; else Auto.
  const { lanes, ready } = useLanes(host.id);
  const model = usableChoice(modelFor(prefs, host.id), lanes, ready);
  const autoOn = model.kind === "auto" && (mode === "single" || mode === "orchestrator" || mode === "chat");
  // The mode and folder shape Auto's pick: a lead is picked as for a plan, a chat (no project) stays off max.
  const routeMode: "single" | "orchestrator" | "chat" = mode === "orchestrator" ? "orchestrator" : mode === "chat" || !project ? "chat" : "single";
  const routeCwd = mode === "chat" ? "" : (project?.rootPath ?? "");
  const routeKey = `${routeMode}|${routeCwd}`;
  useEffect(() => {
    if (!autoOn || routeText.length < 4) return;
    let live = true;
    route({ text: routeText.slice(0, 8000), mode: routeMode, ...(routeCwd ? { cwd: routeCwd } : {}) })
      .then((r) => {
        const pick = r.picks[0];
        if (live && pick) setPreview({ text: routeText, key: routeKey, route: { kind: r.kind, pick } });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [routeText, autoOn, routeKey]);

  const setMode = (m: Mode) => {
    setModeState(m);
    setPrefs({ mode: m });
  };
  const setModel = (m: ModelChoice) => setModelFor(host.id, m);
  const chooseProject = (id: string | null) => {
    setProjectId(id ?? "");
    if (id) setPrefs({ project: { ...prefs.project, [host.id]: id } });
    if (!id && (mode === "swarm" || mode === "arena")) setMode("single");
  };

  async function routeNow(prompt: string): Promise<Route> {
    if (preview && preview.text === prompt.trim() && preview.key === routeKey) return preview.route;
    const r = await route({ text: prompt.slice(0, 8000), mode: routeMode, ...(routeCwd ? { cwd: routeCwd } : {}) });
    const pick = r.picks[0];
    if (!pick) throw new Error(r.blocked[0] ?? t("No provider available."));
    return { kind: r.kind, pick };
  }

  const agentFor = (prompt: string, crew: "solo" | "orchestrator") => agentStart(model, crew, () => routeNow(prompt));
  const chatFolder = () => chatFolderOf(host.id, prepare);

  async function submit() {
    const prompt = text.trim();
    if (!prompt || busyRef.current) return;
    if (missing) {
      toast.show(t("Project not on this host."));
      return;
    }
    if (needsGit && !isGit) {
      toast.show(t("Pick a git project for this mode."));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    prompts.push(prompt);
    walk.current = FRESH_WALK;
    let opened = false;
    const openWs = (workspaceId: string | null | undefined) => {
      if (opened || !workspaceId) return;
      opened = true;
      navigation?.openWorkspace({ workspaceId, serverId: host.id });
    };
    try {
      const title = titleOf(prompt);
      if (mode === "swarm" && project) {
        const started = await startHive({ cwd: project.rootPath, projectId: project.ref.id, task: prompt, size: HIVE_DEFAULT_SIZE });
        setText("");
        toast.show(t("Swarm started: the planner is splitting the task."));
        openWs(started.workspaceId);
        return;
      }
      if (mode === "arena" && project) {
        const arena = await startArena(paseo, route, project, prompt, title);
        setText("");
        toast.show(t("Arena started: {count} models.", { count: arena.count }));
        openWs(arena.first);
        return;
      }
      if (mode === "council") {
        const ws = project
          ? await paseo.workspaces.create({ source: { kind: "directory", path: project.rootPath, projectId: project.ref.id }, title: `${t("Council")} · ${title}`.slice(0, 70) })
          : await paseo.workspaces.create({ source: { kind: "directory", path: await chatFolder() }, title: `${t("Council")} · ${title}`.slice(0, 70) });
        const { chairId, members } = await convene({ question: prompt, workspaceId: ws.id, size: 3 });
        setText("");
        toast.show(t("Council started with {count} members.", { count: members.length }));
        navigation?.openAgent({ agentId: chairId, serverId: host.id });
        return;
      }
      // Single, Orchestrator and Chat: one create call carries the workspace, the agent and the prompt.
      const crew = mode === "orchestrator" ? "orchestrator" : "solo";
      const [agent, path] = await Promise.all([agentFor(prompt, crew), project ? Promise.resolve(project.rootPath) : chatFolder()]);
      setText("");
      await startThread(paseo, { path, projectId: project?.ref.id ?? null, worktree: !!(project && prefs.worktree && isGit), title, agent, prompt, opened: openWs });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Before the thread opened the box is still here; after, the thread has the prompt or the history does.
      const home = keepPrompt(opened, prompt, { box: setText, composer: promptToDraft });
      if (home === "box") toast.error(message);
      else toast.error(`${message.replace(/[.\s]+$/, "")}. ${home === "composer" ? t("Your prompt is in the new thread's box.") : t("Your prompt is in history: press ↑ in a new thread.")}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const onKey = (e: { nativeEvent: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean }; preventDefault?: () => void }) => {
    const k = e.nativeEvent;
    // Enter that picks a candidate in an input method is not a send; on a touch screen it is a new line.
    if (enterSends && k.key === "Enter" && !k.shiftKey && !k.isComposing) {
      e.preventDefault?.();
      void submit();
      return;
    }
    // Web: ArrowUp in an empty box recalls the last prompt sent, again goes further back, ArrowDown comes forward.
    // A box with text of its own, an open menu or a modifier key keeps the arrows for themselves.
    if (!isWeb || menu || (k.key !== "ArrowUp" && k.key !== "ArrowDown") || k.shiftKey || k.ctrlKey || k.metaKey || k.altKey || k.isComposing) return;
    const step = walkPrompts(prompts.list(), walk.current, text, k.key === "ArrowUp" ? "up" : "down");
    if (!step) return;
    e.preventDefault?.();
    walk.current = step.walk;
    setText(step.text);
  };
  const onChangeText = (next: string) => {
    if (walk.current.shown !== null && next !== walk.current.shown) walk.current = FRESH_WALK;
    setText(next);
  };

  const modeInfo = MODES.find((m) => m.id === mode)!;
  const autoHint = preview && preview.text === text.trim() && preview.key === routeKey ? autoHintOf(preview.route) : null;
  // Swarm, Council and Arena route their own models.
  const showModel = mode !== "swarm" && mode !== "council" && mode !== "arena";

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
      <View style={{ flex: 1, width: "100%", maxWidth: 720, alignSelf: "center", paddingHorizontal: 20, paddingTop: "18%" as never, paddingBottom: 40 }}>
        <View style={{ borderWidth: 1, borderColor: hairline(c), borderRadius: 16, backgroundColor: c.surface1, zIndex: 2 }}>
          <TextInput
            ref={inputRef as never}
            value={text}
            onChangeText={onChangeText}
            onKeyPress={onKey as never}
            multiline
            placeholder={t(PLACEHOLDER[!project && (mode === "single" || mode === "orchestrator") ? "chat" : mode])}
            placeholderTextColor={c.foregroundMuted}
            style={{ minHeight: 96, maxHeight: 360, color: c.foreground, fontSize: inputSize(compact, FONT.base + 2), lineHeight: 22, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6, outlineStyle: "none", textAlignVertical: "top" } as never}
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingBottom: 10, flexWrap: "wrap" }}>
            {mode !== "chat" ? (
              <View>
                <Chip c={c} icon={missing ? "TriangleAlert" : "Folder"} label={missing ? t("Project not on this host") : (project?.displayName ?? t("No project"))} onPress={() => setMenu(menu === "project" ? null : "project")} />
                <Popover c={c} open={menu === "project"} onClose={() => setMenu(null)} side="bottom" width={280} sheet={compact}>
                  <ProjectMenu c={c} refs={projects} selected={project?.ref.id ?? null} onPick={(id) => (chooseProject(id), setMenu(null))} allowNone={!needsGit} compact={compact} onAdd={() => setMenu(null)} />
                </Popover>
              </View>
            ) : null}
            {showModel ? (
              <View>
                <Chip c={c} icon={model.kind === "auto" ? "Sparkles" : "Cpu"} label={choiceLabel(model, autoHint)} onPress={() => setMenu(menu === "model" ? null : "model")} />
                <ModelPicker c={c} hostId={host.id} open={menu === "model"} onClose={() => setMenu(null)} value={model} onChange={setModel} autoHint={autoHint} side="bottom" compact={compact} />
              </View>
            ) : null}
            <View>
              <Chip c={c} icon={modeInfo.icon} label={t(modeInfo.label)} onPress={() => setMenu(menu === "mode" ? null : "mode")} />
              <Popover c={c} open={menu === "mode"} onClose={() => setMenu(null)} side="bottom" width={320} sheet={compact}>
                {MODES.map((m) => (
                  <MenuItem key={m.id} c={c} icon={m.icon} label={t(m.label)} hint={t(m.hint)} selected={m.id === mode} onPress={() => (setMode(m.id), setMenu(null))} />
                ))}
              </Popover>
            </View>
            {project && isGit && (mode === "single" || mode === "orchestrator") ? (
              <Btn
                c={c}
                compact
                icon="GitBranch"
                label={prefs.worktree ? t("Own worktree") : t("Same folder")}
                onPress={() => setPrefs({ worktree: !prefs.worktree })}
                style={{ borderRadius: 7, height: 28 }}
              />
            ) : null}
            <View style={{ flex: 1 }} />
            <Btn c={c} kind="primary" icon={busy ? undefined : "ArrowUp"} label={busy ? t("Starting…") : undefined} title={t("Send")} disabled={!text.trim() || busy || missing} onPress={() => void submit()} style={{ borderRadius: 16, height: 32, minWidth: 32, paddingHorizontal: busy ? 12 : 0 }} />
          </View>
        </View>
        {isWeb && !menu ? (
          <T c={c} size="small" muted style={{ textAlign: "center", marginTop: 10, zIndex: 1 }}>
            {enterSends ? `${t(modeInfo.hint)}  ·  ${t("Enter to send · Shift+Enter for a new line")}` : t(modeInfo.hint)}
          </T>
        ) : null}
      </View>
    </ScrollView>
  );
}

function isMode(v: unknown): v is Mode {
  return typeof v === "string" && MODES.some((m) => m.id === v);
}

const NO_PROJECT: ProjectRef = { kind: "project", key: "", hostId: "", id: "" };

function useProjectSnap(ref: ProjectRef | null) {
  const snap = useProject(ref ?? NO_PROJECT);
  return ref ? snap : null;
}

/** Arena: one worktree per model, the same prompt, labelled so the daemon compares them when all are done. */
async function startArena(
  paseo: PluginPaseoApi,
  route: (input: { text: string; count: number; cwd?: string }) => Promise<{ kind: string; picks: RoutePickOut[]; blocked: string[] }>,
  project: { rootPath: string; ref: { id: string } },
  prompt: string,
  title: string,
): Promise<{ count: number; first: string | null }> {
  const routed = await route({ text: prompt.slice(0, 8000), count: 3, cwd: project.rootPath });
  const lanes = routed.picks.map((p) => ({ name: p.label, ...routedConfig({ kind: routed.kind, pick: p }) }));
  if (lanes.length < 2) throw new Error(t("Arena needs at least two models."));
  const swarmId = `sw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const made = await Promise.allSettled(
    lanes.map(async (lane) => {
      const ws = await paseo.workspaces.create({
        source: { kind: "worktree", cwd: project.rootPath, projectId: project.ref.id, action: "branch-off" } as never,
        title: `${title} · ${lane.name}`.slice(0, 70),
      });
      await ws.agents.create({
        config: lane.config,
        prompt,
        labels: { [LABEL_ROLE]: ROLE_SWARM },
        metadata: {
          ...lane.metadata,
          [SWARM_META.title]: title,
          [SWARM_META.id]: swarmId,
          [SWARM_META.size]: String(lanes.length),
          [SWARM_META.prompt]: prompt.slice(0, 4000),
          [SWARM_META.root]: project.rootPath,
          [SWARM_META.project]: project.ref.id,
        },
      } as never);
      return ws.id;
    }),
  );
  const ok = made.filter((m) => m.status === "fulfilled").length;
  if (!ok) {
    const first = made.find((m) => m.status === "rejected") as PromiseRejectedResult | undefined;
    throw first?.reason instanceof Error ? first.reason : new Error(String(first?.reason ?? "Arena failed"));
  }
  const first = made.find((m): m is PromiseFulfilledResult<string> => m.status === "fulfilled")?.value ?? null;
  return { count: ok, first };
}
