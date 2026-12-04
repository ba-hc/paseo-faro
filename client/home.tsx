import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspaces, type AgentRef, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type TextInput as NativeTextInput, type ViewStyle } from "react-native";
import {
  LABEL_ROLE,
  ROLE_SWARM,
  SWARM_META,
  faroSettings,
  listProfiles,
  prepareFolder,
  readIssue,
  routeTask,
  startCouncil,
  CREW_META,
  type FaroProfile,
} from "../shared/contracts";
import { seatsFor, type CouncilPack } from "../shared/council";
import { HIVE_DEFAULT_SIZE, hiveStart } from "../shared/hive";
import { classify } from "../shared/router";
import { slugify } from "../shared/slug";
import { ArenaPanel, ModelMark, ModelPanel, ModelTrigger, effortLabel, launchOf, matches, optionLaunch, profileLaunch, triggerFor, triggerSpoken, useModels, type Launch, type ModelChoice } from "./picker";
import { Fold } from "./motion";
import { Popover } from "./popover";
import { routedAgent } from "./launch";
import { enterSends, firstPlaceholder, mergeProjects, presetName, projectFromKey, projectKey, samePreset, submitBlocker, type HomeProject, type PresetShape } from "./logic";
import { useNeedsYou } from "./sidebar";
import { FARO_THEMES, type FaroThemeKey } from "./themes";
import { SANS, agentBucket, alpha, ago, folderName, hairline, isLight, isListed, isUnread, modelLabel, neutral, type Colors, type Hover } from "./tokens";
import { Button, Chip, Dot, Enter, IconButton, PixelLoader, Segmented, StatusSquare, dataAttr, edge, micro, useEase } from "./ui";
import { onHomeProject, openFaro, shareNavigation, takeHomeProject, type HomeAsk } from "./nav";
import { activeFaroTheme, canPickFiles, currentThemeKey, pickFiles, switchTheme, type PickedFile } from "./web";
import { WherePicker } from "./home/ProjectSelector";
import { CouncilSetup } from "./home/CouncilSetup";
import { MAX_PRESETS, PresetMenu } from "./home/PresetBar";
import { ThemeGallery } from "./home/ThemeGallery";
import { ComposerIcon } from "./home/Chips";
import { CapabilityDock, type CapabilityAction } from "./home/Capabilities";
import { Headline, ModeCapsule, WhyLine, homeGlass, useFirstHome, useRise, withBold, type Why, type WhyPart } from "./home/Hero";
import { HiveHow, HiveSize } from "./hive";
import { SomedayButton } from "./someday";
import { EtaLine } from "./eta";
import { composerHost } from "./self";
import { COUNCIL_STARTERS, HEADLINES, HOME_GLASS, KIND_PHRASE, MODES, PLACEHOLDERS, PLAN_FIRST, STARTERS, heroInk, inProjectMode, type Mode } from "./home/constants";
import { homeTop, insideRoot, riseOf } from "./home/fx";
import { HOME_PROMPT_ID, WandPanel } from "./home/Wand";
import { shapePrompt, type Shape } from "./composer";
import { useT } from "./i18n";
import { readDraft, useDraft, writeDraft } from "./draft";
import { ReviewBrake, useReviewBrake } from "./load";
import { FaroFeeds } from "./inbox";
import { focusGlow, specularTop, wallpaperScrim } from "./ui/depth";
import { ELEMENT_TAG, elementPrompt, parseElement, speechRecognizer, structureDictation } from "./bridge";
import { openOnboarding } from "./onboarding";

const WEB = Platform.OS === "web";
const ISSUE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+\S*$/;

/** A stable empty list, so the merged projects memo holds while the list loads. */
const NO_PROJECTS: never[] = [];

/** A draft this long, or on several lines (pasted, dictated), gets a Clear button. */
const LONG_DRAFT = 80;
/** How many recent threads Home lists, and the window height below which it lists none. */
const RECENT_ROWS = 3;
const RECENT_MIN_HEIGHT = 600;
/** The Mission Control link's fade under the pointer (a fixed style: it sits in a render callback). */
const LINK_FADE = WEB ? ({ transitionProperty: "opacity", transitionDuration: "150ms" } as unknown as ViewStyle) : null;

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

// ── Recent thread row ─────────────────────────────────────────────────────────────────────────

/** A recent row's glass: 70 % of the sheet at rest, the full sheet under the pointer, a 1 px edge of light. */
function rowGlass(light: boolean, on: boolean): ViewStyle {
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  return { ...homeGlass(light, on ? 1 : 0.7, 24, 1.4), ...edge(`inset 0 0 0 1px ${g.edge}`) };
}

/**
 * One recent thread on its own glass strip: what it's doing (a pixel loader while it works, a
 * square when it needs you, a dot when unread), its title and folder, and when it last moved.
 * It lifts a pixel under the pointer, and a soft light follows the pointer across it.
 */
function RecentRow({ agentRef, c, light, onOpen }: { agentRef: AgentRef; c: Colors; light: boolean; onOpen: (id: string, host: string) => void }) {
  const agent = useAgent(agentRef);
  const t = useT();
  const ease = useEase("background-color, box-shadow, transform", 200);
  const glow = useMemo(() => (WEB ? dataAttr("data-faro-glow", "") : undefined), []);
  if (!agent) return null;
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const bucket = agentBucket(agent);
  const unread = isUnread(agent);
  const lead =
    bucket === "running" ? (
      <PixelLoader color={c.accent} size={3} />
    ) : bucket === "needs" ? (
      <StatusSquare color={agent.status === "error" ? c.statusDanger : c.statusWarning} size={7} />
    ) : unread ? (
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
    ) : (
      <View style={{ width: 7, height: 7, borderRadius: 3.5, borderWidth: 1.2, borderColor: g.ink3 }} />
    );
  return (
    <Pressable
      ref={glow}
      accessibilityRole="button"
      accessibilityLabel={t("Open {title}", { title: agent.title ?? t("thread") })}
      onPress={() => onOpen(agent.id, agent.hostId)}
      style={(st) => {
        const hovered = !!(st as Hover).hovered;
        const pressed = !!(st as Hover).pressed;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            height: 34,
            paddingHorizontal: 10,
            borderRadius: 10,
            ...rowGlass(light, hovered),
            transform: [{ translateY: hovered && !pressed ? -1 : 0 }, { scale: pressed ? 0.99 : 1 }],
          } as ViewStyle,
          ease,
        ];
      }}
    >
      <View style={{ width: 16, alignItems: "center", justifyContent: "center" }}>{lead}</View>
      {/* As the prototype: the title on the left, where it runs on the right beside the time. */}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: g.ink, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.05, fontFamily: SANS }}>
        {agent.title?.trim() || t("Untitled")}
      </Text>
      <Text numberOfLines={1} style={{ flexShrink: 2, maxWidth: 160, color: g.ink3, fontSize: 11.5, fontFamily: SANS }}>
        {folderName(agent.cwd)}
      </Text>
      <Text numberOfLines={1} style={{ maxWidth: 170, color: g.ink3, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
        {bucket === "running" ? <EtaLine c={c} metadata={agent.metadata} working color={g.ink3} fallback={t("working")} /> : t(ago(agent.lastActivityAt))}
      </Text>
    </Pressable>
  );
}

// ── First-run banner (1.26) ───────────────────────────────────────────────────────────────────

/** The device-local draft key that remembers the banner was closed here. */
const SETUP_DISMISSED = "onboarding-banner";

/**
 * "Set up Faro": a calm frosted strip over Home until the setup wizard has run on this host (or it was
 * closed on this device). One tap opens the wizard; the cross hides it here without changing a setting.
 */
function SetupBanner({ c, light, onOpen, onDismiss }: { c: Colors; light: boolean; onOpen: () => void; onDismiss: () => void }) {
  const t = useT();
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const press = useMemo(() => micro({ press: true, lift: true, rise: true }), []);
  return (
    <Enter>
      <View
        ref={press}
        testID="faro-setup-banner"
        accessibilityRole="summary"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          marginBottom: 18,
          paddingVertical: 10,
          paddingLeft: 14,
          paddingRight: 8,
          borderRadius: 16,
          ...homeGlass(light, 1.5, 28, 1.6, light ? "0 10px 30px rgba(0, 0, 0, 0.08)" : "0 10px 30px rgba(0, 0, 0, 0.35)"),
        }}
      >
        <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.accent, light ? 0.16 : 0.26) }}>
          <Icon name="Wand2" size={16} color={g.ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ color: g.ink, fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
            {t("Set up Faro")}
          </Text>
          <Text numberOfLines={2} style={{ color: light ? "#4A4A52" : "#C4C4CC", fontSize: 12, fontFamily: SANS }}>
            {t("Theme, models, price and how agents work, in four short steps.")}
          </Text>
        </View>
        <Button c={c} variant="primary" size="sm" label={t("Open setup")} onPress={onOpen} />
        <IconButton c={c} icon="X" label={t("Dismiss")} size={26} onPress={onDismiss} />
      </View>
    </Enter>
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
  const ink = heroInk(light);
  const t = useT();
  const win = useWindowDimensions();
  // Phones and compact panes have no hover: row actions (preset rename and remove) always show.
  const touch = Platform.OS !== "web" || layout.compact;
  // Over a painting, the dots or a custom image the headline can land on a busy patch: a soft pool
  // of the theme's paper sits behind it. Plain and colour-field backdrops don't need one.
  const busyBackdrop =
    settings.status === "ready" && (settings.values.backdrop === "painting" || settings.values.backdrop === "dots" || !!settings.values.wallpaperPath.trim());

  // The first Home of a session rises slowly, piece by piece; later visits lift in quickly.
  const first = useFirstHome();
  const riseHeadline = useRise(0, first, true);
  const riseModes = useRise(1, first);
  const riseComposer = useRise(2, first, true);
  const riseRecent = useRise(4, first);
  const riseBar = useRise(5, first);
  const whyDelay = riseOf(first, 3).delay + (first ? 420 : 120);

  const modeOf = (value: string | undefined): Mode | null => (["chat", "solo", "project", "new", "swarm", "hive", "council"] as const).find((m) => m === value) ?? null;
  const [mode, setModeState] = useState<Mode>(modeOf(params.mode) ?? "project");
  const [name, setName] = useState(params.name ?? "");
  /** While the prompt has focus, the composer wears the Liquid Glass 2.0 focus glow. */
  const [composerFocus, setComposerFocus] = useState(false);
  /** The capability dock's Bento sheet: closed until asked for, so Home stays quiet. */
  const [capsOpen, setCapsOpen] = useState(false);
  /** The first-run banner was closed on this device (kept like a draft, never synced). */
  const [setupDismissed, setSetupDismissed] = useState(() => readDraft(SETUP_DISMISSED) === "1");
  const showSetup = settings.status === "ready" && settings.values.onboarded === false && !setupDismissed;
  const composerEase = useEase("box-shadow", 220);
  // The draft survives a reload on this device; a prompt passed in (a link, Command Center) wins.
  const [prompt, setPromptRaw] = useDraft("home", params.prompt ?? "");
  // When you already owe a lot of review, a gentle offer to queue the next task (load.tsx).
  const brake = useReviewBrake();
  const [startQueued, setStartQueued] = useState<string | null>(null);
  useEffect(() => {
    if (startQueued === null || prompt !== startQueued) return;
    setStartQueued(null);
    void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startQueued, prompt]);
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
  const inputRef = useRef<NativeTextInput | null>(null);
  /**
   * Home's one open panel: the model list, the wand (Structure, Sharpen, starters), the where-picker,
   * the presets, or the council row's panel (a seat's model list by its index, or the round options).
   * Opening one closes the others, and one Escape closes whichever is open.
   */
  const [panel, setPanel] = useState<"model" | "wand" | "where" | "presets" | "options" | number | null>(null);
  const togglePanel = (what: "model" | "wand" | "where" | "presets") => setPanel((p) => (p === what ? null : what));
  const picking = panel === "model";
  const wandOpen = panel === "wand";
  const councilOpen = typeof panel === "number" || panel === "options" ? panel : null;
  const [projectQuery, setProjectQuery] = useState("");
  const closeWhere = () => {
    setPanel(null);
    setProjectQuery("");
  };
  const [triedSubmit, setTriedSubmit] = useState(false);
  /** Council: a lane key per seat the user changed by tapping it; unset seats follow the router. */
  const [seatOverrides, setSeatOverrides] = useState<Record<number, string>>({});
  const [forceDebate, setForceDebate] = useState(false);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [arenaIds, setArenaIds] = useState<string[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [isolate, setIsolate] = useState(false);
  const [planFirst, setPlanFirst] = useState(false);
  // Mission contract: agree on approach, budget and limits before the agent starts. The setting
  // decides the default (Always; Over 30 min reads a long brief); a tap overrides it for this task.
  const [contractPick, setContractPick] = useState<boolean | null>(null);
  // The paperclip: images and text files that travel with the first message.
  const [files, setFiles] = useState<PickedFile[]>([]);
  /** The prompt before the wand's (or Clear's) last change, while the composer still shows the result. */
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [themeKey, setThemeKey] = useState<FaroThemeKey | null>(() => currentThemeKey());
  // A theme switched elsewhere (Settings, a command) changes the colours; follow it here.
  useEffect(() => setThemeKey(currentThemeKey()), [c.surface0, c.accent]);
  const [councilSize, setCouncilSize] = useState(3);
  const [hiveSize, setHiveSize] = useState<number>(HIVE_DEFAULT_SIZE);
  const [hiveHelp, setHiveHelp] = useState(false);
  const [councilPack, setCouncilPack] = useState<CouncilPack>("general");
  const [quickCouncil, setQuickCouncil] = useState(false);
  // Escape closes the open panel; closing the model or arena list puts focus back on its button.
  const triggerRef = useRef<{ focus?: () => void } | null>(null);
  // The where-picker waits for an empty search: the search's own Escape clears it first.
  useEffect(() => {
    if (panel === null || Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: { key: string }) => {
      if (e.key !== "Escape") return;
      if (panel === "where" && projectQuery.trim()) return;
      setPanel(null);
      if (panel === "model") triggerRef.current?.focus?.();
      if (panel === "where") setProjectQuery("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, projectQuery]);
  const [councilInProject, setCouncilInProject] = useState(false);
  // Paseo's compact flag only knows the window; a side pane can be narrow on a wide screen.
  const [width, setWidth] = useState<number | null>(null);
  const narrow = layout.compact || (width !== null && width < 640);
  const convene = useRpc(startCouncil);
  const startHive = useRpc(hiveStart);
  // The composer's moving ring of light (web.ts draws it on anything with this attribute).
  const beam = useMemo(() => dataAttr("data-faro-beam", "1"), []);
  // 1.25: the send button gives under a press (ui/depth.ts `[data-faro-press]`).
  const pressRef = useMemo(() => micro({ press: true }), []);
  const scrimEase = useEase("opacity, background-color", 600);

  /** Changing mode closes the open panel, so the layout doesn't jump under it. */
  const setMode = (next: Mode) => {
    setModeState(next);
    setPanel(null);
    setProjectQuery("");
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
    ...(mode === "council" ? { councilPack, quickCouncil } : {}),
    ...(mode === "hive" ? { hiveSize } : {}),
  };
  // Something worth keeping: not the plain starting setup, and not already saved.
  const plain = inProjectMode(mode) && !choice && !isolate && !planFirst;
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
    setHiveSize(p.hiveSize ?? HIVE_DEFAULT_SIZE);
    setSeatOverrides({});
  };
  const savePresets = (next: typeof presets) => {
    if (settings.status !== "ready") return;
    void settings.save({ ...settings.values, presets: next }, settings.revision).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const savePreset = () => {
    const name = presetName(
      currentPreset,
      (ch) => (ch.kind === "profile" ? (profiles.data?.profiles.find((x) => x.id === ch.id)?.name ?? null) : ch.key ? modelLabel(ch.key) : null),
      t,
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

  // The sidebar's "+" on a project: start there. A chat has no project, so it becomes a project
  // task; the "+" composer's Arena button asks for Arena and brings what was typed.
  const takeProject = (ask: HomeAsk | null) => {
    if (!ask?.id) return;
    setProjectId(ask.id);
    const asked = modeOf(ask.mode ?? undefined);
    if (asked) setMode(asked);
    else if (council) setCouncilInProject(true);
    else if (mode === "chat" || mode === "new") setMode("project");
    if (ask.prompt) setPrompt(ask.prompt);
  };
  const takeProjectRef = useRef(takeProject);
  takeProjectRef.current = takeProject;
  useEffect(() => {
    takeProjectRef.current(takeHomeProject() ?? (params.project ? { id: params.project, mode: null, prompt: null } : null));
  }, [params.n, params.project]);
  // Already mounted: the "+" tells this Home directly, whether or not new params arrive.
  useEffect(() => onHomeProject(() => takeProjectRef.current(takeHomeProject())), []);

  const recent = useAgents({ where: isListed, orderBy: ["lastActivityAt", "desc"] }).slice(0, RECENT_ROWS);
  const working = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  // The same count as the sidebar's "Needs you" and the tab title.
  const waiting = useNeedsYou().refs.length;

  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}), staleTime: 30_000 });
  const projectsQuery = useQuery({ queryKey: ["faro-projects", host.id], queryFn: () => paseo.projects.list(), staleTime: 30_000 });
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
  const hive = mode === "hive";
  // Classified once typing pauses: the why line doesn't flicker and no route RPC fires per keystroke.
  // Launching re-routes from the full text, so the pause never decides the model.
  const settled = useDebounced(prompt, 350);
  const typed = useMemo(() => classify(settled), [settled]);
  // An imported issue's suggested kind holds while its brief is unchanged, as it does at launch.
  const kind = council ? "plan" : hive ? "build" : intake && intake.prompt === settled ? intake.kind : typed;
  // A swarm shows the cheap models it would spread over, one per vendor.
  const routeCount = mode === "swarm" || hive ? 3 : council ? councilSize : 1;
  const routing = useQuery({
    queryKey: ["faro-route", host.id, kind, routeCount, hive],
    queryFn: () => fetchRoute({ kind, count: routeCount, ...(hive ? { cheap: true } : {}) }),
    enabled: (auto && mode !== "swarm") || arenaAuto || council || hive || picking,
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
  // Agents working in this project's own checkout right now (a worktree is out of their way).
  const projectRoot = project?.projectRootPath ?? "";
  const busyHere = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" && insideRoot(a.cwd, projectRoot) }).length;

  const needsProject = inProjectMode(mode) || mode === "swarm" || hive;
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
    hasGit: isGit,
  });
  const canSubmit = blocker === null;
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
    setPanel(null);
    toast.show(t(id === "sharpen" ? "Sharpened. The wand's Revert undoes it." : "Structured. The wand's Revert undoes it."));
  };
  const applyStarter = (st: { text: string }) => {
    // A starter is a form you fill in, so it comes in the interface's language.
    const text = t(st.text);
    // A starter over a draft replaces it; Revert in the wand brings the draft back.
    if (prompt.trim()) setUndo({ before: prompt, after: text });
    setPrompt(text);
    // Land on the first <placeholder>, selected, so typing replaces it.
    setSelection(firstPlaceholder(text) ?? undefined);
    setPanel(null);
  };
  /** Your templates from the composer's Tools sheet (steers need a running chat). */
  const yours = settings.status === "ready" ? settings.values.snippets.filter((x) => !x.steer) : [];
  /** One of your saved prompts: the whole prompt when it's empty, else added after the draft, as in a chat. */
  const applySnippet = (sn: { text: string }) => {
    const draft = prompt.trimEnd();
    const next = draft ? `${draft}\n\n${sn.text}` : sn.text;
    if (draft) setUndo({ before: prompt, after: next });
    setPromptRaw(next);
    setPanel(null);
  };
  /** Clear for a long draft (pasted, dictated); the wand's Revert brings it back. */
  const clearPrompt = () => {
    setUndo({ before: prompt, after: "" });
    setPromptRaw("");
    inputRef.current?.focus();
  };

  const contractWhen = settings.status === "ready" ? settings.values.contractWhen : "never";
  const longBrief = prompt.trim().length > 400 || prompt.trim().split("\n").length > 6;
  const contractOn = contractPick ?? (contractWhen === "always" || (contractWhen === "long" && longBrief));
  const contractShows = inProjectMode(mode) && !!project;
  const attach = async () => {
    const got = await pickFiles();
    const big = got.filter((f) => f.tooBig);
    if (big.length) toast.error(t("Too big to attach: {names}", { names: big.map((f) => f.name).join(", ") }));
    const fit = got.filter((f) => !f.tooBig);
    if (fit.length) setFiles((cur) => [...cur.filter((x) => !fit.some((f) => f.name === x.name)), ...fit].slice(0, 10));
  };
  /** What the paperclip adds to the agent's first message. */
  const carried = () => {
    const images = files.filter((f) => f.image).map((f) => ({ data: f.image!, mimeType: f.mimeType }));
    const attachments = files.filter((f) => f.text != null).map((f) => ({ type: "text" as const, mimeType: "text/plain" as const, text: f.text!, title: f.name }));
    return { ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}) };
  };

  const submittingRef = useRef(false);
  async function submit() {
    if (submittingRef.current) return;
    if (!canSubmit) {
      setTriedSubmit(true);
      return;
    }
    setTriedSubmit(false);
    if (mode !== "new" && brake.shouldQueue()) {
      brake.enqueue({ text: prompt.trim(), setup: { mode, planFirst } });
      setPromptRaw("");
      toast.show(t("Queued until you've caught up on review."));
      return;
    }
    // `busy` is state and lands a render late: a double Enter or click would start two threads.
    submittingRef.current = true;
    setBusy(true);
    try {
      const text = prompt.trim() + (planFirst ? PLAN_FIRST : "");
      const firstLine = prompt.trim().split("\n")[0]!.slice(0, 60);

      if (contractOn && contractShows && project) {
        // The workspace first, with no agent: the contract sheet drafts the plan and starts it.
        const ws =
          isolate && isGit
            ? await paseo.workspaces.create({ source: { kind: "worktree", cwd: project.projectRootPath, projectId: project.projectId, action: "branch-off" }, title: firstLine })
            : await paseo.workspaces.create({ source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId }, title: firstLine });
        setPrompt("");
        setUndo(null);
        setContractPick(null);
        openFaro("contract", { prompt: text, cwd: ws.directory ?? project.projectRootPath, workspaceId: ws.id, n: String(Date.now()) });
        return;
      }

      if (council) {
        // The chair gets its own workspace; members read the project if one is picked.
        const title = `Council · ${firstLine}`.slice(0, 70);
        const inProject = councilInProject && project;
        const workspace = inProject
          ? await paseo.workspaces.create({ source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId }, title })
          : await paseo.workspaces.create({ source: { kind: "directory", path: (await prepare({ kind: "chat" })).path }, title });
        const seats = seatsChanged ? seatPicks.map((p) => p.key) : undefined;
        const { chairId, members } = await convene({
          question: prompt.trim(),
          workspaceId: workspace.id,
          size: councilSize,
          seats,
          debate: (forceDebate && !quickCouncil) || undefined,
          quick: quickCouncil || undefined,
          pack: councilPack === "general" ? undefined : councilPack,
        });
        setSeatOverrides({});
        toast.show(t("Council started with {count} members.", { count: members.length }));
        setPrompt("");
        setUndo(null);
        navigation?.openAgent({ agentId: chairId, serverId: host.id });
        return;
      }

      if (hive && project) {
        // The daemon makes the swarm's worktree, routes the planner and runs the rest (server/hive.ts).
        const started = await startHive({ cwd: project.projectRootPath, projectId: project.projectId, task: prompt.trim(), size: hiveSize });
        toast.show(t("Swarm started: the planner is splitting the task."));
        setPrompt("");
        setUndo(null);
        navigation?.openWorkspace({ workspaceId: started.workspaceId });
        // Its Overview holds the honeycomb: open it beside the planner's chat once the route is there.
        setTimeout(() => composerHost()?.openPanel("overview", { workspaceId: started.workspaceId, location: "explorer" }), 300);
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
        setUndo(null);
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
      // 1.23: Home's Single agent and Orchestrator tabs say how the lead works; a new project is orchestrated.
      if (mode !== "chat") launch = { ...launch, metadata: { ...(launch.metadata ?? {}), [CREW_META]: mode === "solo" ? "solo" : "orchestrator" } };
      let workspace;
      if (inProjectMode(mode) && project) {
        const title = firstLine;
        if (isolate && isGit) {
          workspace = await paseo.workspaces.create({
            source: { kind: "worktree", cwd: project.projectRootPath, projectId: project.projectId, action: "branch-off" },
            title,
          });
          await workspace.agents.create({ ...launch, prompt: text, ...carried() });
        } else {
          workspace = await paseo.workspaces.create({
            source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
            title,
            agent: { ...launch, cwd: project.projectRootPath, prompt: text, ...carried() },
          });
        }
      } else {
        const folder = await prepare({ kind: mode === "new" ? "project" : "chat", name: mode === "new" ? name : undefined });
        if (mode === "new") toast.show(t(folder.created ? "Created {path}" : "Using {path}", { path: folder.path }));
        workspace = await paseo.workspaces.create({
          source: { kind: "directory", path: folder.path },
          title: mode === "new" ? name.trim() : firstLine,
          agent: { ...launch, cwd: folder.path, prompt: text, ...carried() },
        });
      }
      setPrompt("");
      setName("");
      setUndo(null);
      setFiles([]);
      navigation?.openWorkspace({ workspaceId: workspace.id });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
      submittingRef.current = false;
    }
  }

  const k = neutral(light);
  const s = useMemo(
    () => ({
      // The prototype's composer: an opaque raised sheet (white, or #1F1F23 on dark) with a deep
      // warm shadow, so it reads as the one solid thing over the painting.
      composer: {
        backgroundColor: k.raised,
        borderRadius: 20,
        paddingTop: 14,
        paddingRight: 10,
        paddingBottom: 10,
        paddingLeft: 16,
        gap: 10,
        // Liquid Glass 2.0 at rest: a crisp 1px specular line along the top and a hairline of light
        // round the edge, over the deep shadow, so the sheet reads as lit, elevated glass. Focus
        // swaps the hairline for the accent glow in the same slot, so the shadow eases across.
        ...edge(`${specularTop(light)}, inset 0 0 0 0.5px ${(light ? HOME_GLASS.light : HOME_GLASS.dark).edge}, ${k.shadowHome}`),
      } as ViewStyle,
      // 1.25: a refined focus ring: the specular top stays lit, a crisp inner accent hairline sits
      // inside the glass edge and the soft glow outside it, so focus reads without a heavy outline.
      composerFocused: edge(`${specularTop(light)}, ${focusGlow(c.accent, light)}, inset 0 0 0 0.5px ${alpha(c.accent, light ? 0.34 : 0.46)}, ${k.shadowHome}`),
      input: {
        color: c.foreground,
        fontSize: 14.5,
        lineHeight: 22.5,
        minHeight: 48,
        // Room for the Clear button, kept even without it so the text never reflows when it shows.
        paddingRight: 28,
        paddingLeft: 0,
        paddingVertical: 0,
        textAlignVertical: "top" as const,
        outlineWidth: 0,
        borderWidth: 0,
        fontFamily: SANS,
      },
    }),
    [c, k, light],
  );

  const placeholder = t(PLACEHOLDERS[mode], { project: project?.projectDisplayName ?? t("the project") });

  /** Where it runs, in full, for screen readers on the where chip. */
  const pathHint =
    mode === "new"
      ? `${projectsDir}/${slug || "…"}`
      : (needsProject || (council && councilInProject)) && project
        ? project.projectRootPath
        : `${host.label}  ·  ${chatsDir}`;

  // ── The why line: what will happen when you press send ──
  const judged = settings.status === "ready" && settings.values.autoJudge;
  const why: Why | null = (() => {
    if (council) {
      return {
        icon: "Users",
        parts: [t(quickCouncil ? "{count} seats answer once, then a chair writes the decision." : "{count} seats answer and rebut, then a chair writes the decision.", { count: councilSize })],
        link: { label: t(quickCouncil ? "Let them debate" : "Answer once instead"), onPress: () => setQuickCouncil((v) => !v) },
      };
    }
    if (hive) {
      const names = route.picks.filter((p) => p.score > -5).map((p) => modelLabel(p.provider, p.model));
      const parts: WhyPart[] = [t("A planner splits it; up to {count} cheap models build the parts at once, each in its own worktree.", { count: hiveSize })];
      if (names.length) parts.push(" ", ...withBold(t("Today: {models}"), "models", names.join(", ")));
      return { icon: "Hexagon", parts, link: { label: t("How it works"), onPress: () => setHiveHelp((v) => !v) } };
    }
    if (mode === "swarm") {
      if (arenaAuto) {
        const n = route.picks.length || 3;
        return { icon: "Scale", parts: [t("Auto picks {count} contenders from different vendors, each in its own worktree.", { count: n }), judged ? ` ${t("A judge will compare them.")}` : ""] };
      }
      if (arenaPicks.length < 2) return null;
      return { icon: "Scale", parts: [t("{count} contenders, each in its own worktree.", { count: arenaPicks.length }), judged ? ` ${t("A judge will compare them.")}` : ""] };
    }
    if (!auto) {
      if (!manual) return null;
      const effort = trigger.effort ? ` · ${t("Effort: {effort}", { effort: t(effortLabel(trigger.effort)) })}` : "";
      return {
        lead: <ModelMark c={c} vendor={trigger.vendor} model={trigger.model} size={12} />,
        parts: [...withBold(t("You picked {model}"), "model", t(trigger.title)), effort],
      };
    }
    if (routePick && settled.trim()) {
      const parts = withBold(t("Auto picks {model} for {kind}", { kind: t(KIND_PHRASE[kind]) }), "model", routePick.modelLabel ?? routePick.label);
      if (routePick.quota) parts.push(` · ${t("{pct}% left", { pct: Math.round(routePick.quota.remaining * 100) })}`);
      if (inProjectMode(mode) && !isolate && busyHere > 0) parts.push(` · ${busyHere === 1 ? t("1 agent already on this project") : t("{count} agents already on this project", { count: busyHere })}`);
      return { icon: "Sparkles", parts };
    }
    if (mode === "chat") return { icon: "MessageCircle", parts: [t("Just a conversation. No project is touched.")] };
    return null;
  })();

  /** A capability Home handles in place: switch to its mode (or turn the contract on) and focus the composer. */
  const runCapability = (action: CapabilityAction) => {
    if (action === "contract") {
      if (!inProjectMode(mode)) setMode("project");
      setContractPick(true);
    } else if (action === "solo" || action === "project" || action === "hive" || action === "swarm" || action === "council") {
      setMode(action);
    } else return;
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const showRecent = recent.length > 0 && win.height >= RECENT_MIN_HEIGHT;
  const recentSummary = [waiting > 0 ? t("{count} need you", { count: waiting }) : null, working > 0 ? t("{count} working", { count: working }) : null].filter(Boolean).join(" · ") || t("Recent");
  const currentLabel = mode === "new" ? t("New project") : t(MODES.find((m) => m.key === mode)?.label ?? "Project");
  const glow = busyBackdrop ? alpha(c.surface0, light ? 0.5 : 0.42) : null;
  // 1.25: a contrast-preserving scrim over a busy wallpaper, just enough that the cards' ink holds AA.
  const scrim = wallpaperScrim(c.surface0, (light ? HOME_GLASS.light : HOME_GLASS.dark).ink);

  return (
    <View testID="faro-home" style={{ flex: 1, backgroundColor: "transparent" }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <FaroFeeds />
      <View
        pointerEvents="none"
        testID="faro-home-scrim"
        style={[{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: scrim.color, opacity: busyBackdrop && scrim.alpha > 0 ? 1 : 0 }, scrimEase]}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, alignItems: "center", paddingHorizontal: narrow ? 16 : 32, paddingTop: homeTop(win.height, narrow), paddingBottom: 110 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ width: "100%", maxWidth: 690 }}>
          {showSetup ? (
            <SetupBanner
              c={c}
              light={light}
              onOpen={() => openOnboarding({ n: String(Date.now()) })}
              onDismiss={() => {
                writeDraft(SETUP_DISMISSED, "1");
                setSetupDismissed(true);
              }}
            />
          ) : null}
          <Headline text={t(HEADLINES[mode].title)} subtitle={t(HEADLINES[mode].subtitle)} display={display} light={light} narrow={narrow} rise={riseHeadline} glow={glow} />

          <ModeCapsule c={c} light={light} mode={mode} narrow={narrow} onPick={setMode} rise={riseModes} />

          {/* Composer */}
          <Animated.View style={riseComposer}>
            <View ref={beam} testID="faro-home-composer" style={[s.composer, composerFocus ? s.composerFocused : null, composerEase]}>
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
                    marginRight: 6,
                    borderBottomWidth: 1,
                    borderBottomColor: hairline(c),
                    outlineWidth: 0,
                  }}
                />
              ) : null}

              <View>
                <TextInput
                  ref={inputRef}
                  nativeID={HOME_PROMPT_ID}
                  value={prompt}
                  onChangeText={setPrompt}
                  multiline
                  autoFocus
                  placeholder={placeholder}
                  placeholderTextColor={c.foregroundMuted}
                  accessibilityLabel={t("Task")}
                  style={s.input}
                  onFocus={() => setComposerFocus(true)}
                  onBlur={() => setComposerFocus(false)}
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
                {/* Over the text's top-right corner, in room the input keeps free: nothing moves when it shows. */}
                {prompt.length > LONG_DRAFT || prompt.includes("\n") ? (
                  <View style={{ position: "absolute", top: -3, right: -2 }}>
                    <IconButton c={c} icon="X" label={t("Clear")} size={26} onPress={clearPrompt} />
                  </View>
                ) : null}
              </View>

              {council ? (
                <CouncilSetup
                  c={c}
                  open={councilOpen}
                  onOpen={setPanel}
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
                <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 4 }}>
                  <Dot color={c.statusDanger} live />
                  <Text numberOfLines={2} style={{ flex: 1, color: interim ? c.foreground : c.foregroundMuted, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>
                    {interim || t("Listening… speak, then press Stop.")}
                  </Text>
                </View>
              ) : null}

              {files.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 2 }}>
                  {files.map((f) => (
                    <Enter key={f.name}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingLeft: 8, paddingRight: 2, borderRadius: 8, backgroundColor: alpha(c.foreground, 0.06) }}>
                        <Icon name={f.image ? "Image" : "FileText"} size={13} color={c.foregroundMuted} />
                        <Text numberOfLines={1} style={{ maxWidth: 180, color: c.foreground, fontSize: 12, fontFamily: SANS }}>
                          {f.name}
                        </Text>
                        <IconButton c={c} icon="X" size={22} label={t("Remove {name}", { name: f.name })} onPress={() => setFiles((cur) => cur.filter((x) => x.name !== f.name))} />
                      </View>
                    </Enter>
                  ))}
                </View>
              ) : null}

              {/* The chip row: where it runs, the model, the wand and presets; send stays bottom-right while the rest wraps. */}
              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, marginLeft: -6 }}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 2 }}>
                  {canPickFiles() && !council && !hive ? (
                    <ComposerIcon c={c} icon="Paperclip" label={files.length ? t("Attach files ({n})", { n: files.length }) : t("Attach files")} on={files.length > 0} onPress={() => void attach()} />
                  ) : null}
                  {mode === "chat" ? null : (
                    <WherePicker
                      c={c}
                      compact={narrow}
                      newProject={mode === "new"}
                      council={council}
                      councilInProject={councilInProject}
                      project={project}
                      projects={projects}
                      matching={allProjects}
                      loading={projectsQuery.isLoading}
                      isGit={isGit && mode !== "swarm" && !hive}
                      isolate={isolate}
                      projectsDir={projectsDir}
                      where={pathHint}
                      open={panel === "where"}
                      onToggle={() => (panel === "where" ? closeWhere() : togglePanel("where"))}
                      onClose={closeWhere}
                      query={projectQuery}
                      onQuery={setProjectQuery}
                      onChoose={(id) => {
                        setProjectId(id);
                        if (council) setCouncilInProject(true);
                        if (mode === "new") setMode("project");
                        closeWhere();
                      }}
                      onNoProject={() => {
                        setCouncilInProject(false);
                        closeWhere();
                      }}
                      onIsolate={() => {
                        setIsolate((v) => !v);
                        closeWhere();
                      }}
                      onNewProject={() => setMode("new")}
                    />
                  )}
                  {council ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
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
                          setSeatOverrides((o) => Object.fromEntries(Object.entries(o).filter(([key]) => Number(key) < size)));
                        }}
                      />
                      <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("members")}</Text>
                    </View>
                  ) : hive ? (
                    <HiveSize c={c} size={hiveSize} onSize={setHiveSize} narrow={narrow} />
                  ) : mode === "swarm" ? (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => togglePanel("model")}
                      tile={<ModelMark c={c} auto={arenaAuto} icon={arenaAuto ? undefined : "Layers"} size={14} />}
                      title={arenaAuto ? t("Auto") : t(arenaPicks.length === 1 ? "{count} model" : "{count} models", { count: arenaPicks.length })}
                      detail={arenaAuto ? t("{count} models", { count: route.picks.length || 3 }) : arenaPicks.map((p) => p.name).join(", ")}
                      label={t("Arena models. Change")}
                    />
                  ) : (
                    <ModelTrigger
                      focusRef={triggerRef}
                      c={c}
                      open={picking}
                      onPress={() => togglePanel("model")}
                      tile={<ModelMark c={c} auto={!trigger.vendor} vendor={trigger.vendor} model={trigger.model} size={14} />}
                      title={t(trigger.title)}
                      detail={trigger.detail ? t(trigger.detail) : null}
                      effort={trigger.effort}
                      efforts={trigger.efforts}
                      billing={trigger.billing}
                      label={t("Model: {model}. Change", { model: triggerSpoken(t, trigger) })}
                    />
                  )}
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
                  <ComposerIcon
                    c={c}
                    icon="Wand2"
                    label={wandOpen ? t("Close the wand") : t("Refine the prompt: Structure, Sharpen, starters")}
                    on={wandOpen || canRevert}
                    onPress={() => togglePanel("wand")}
                  />
                  <PresetMenu
                    c={c}
                    compact={narrow}
                    touch={touch}
                    open={panel === "presets"}
                    onToggle={() => togglePanel("presets")}
                    onClose={() => setPanel(null)}
                    presets={presets}
                    current={currentPreset}
                    currentLabel={currentLabel}
                    canSave={canSavePreset}
                    onApply={applyPreset}
                    onRemove={removePreset}
                    onRename={renamePreset}
                    onSave={savePreset}
                  />
                </View>
                {blocker && (triedSubmit || prompt.trim()) && !busy && !narrow ? (
                  <Text numberOfLines={1} accessibilityLiveRegion="polite" style={{ flexShrink: 1, color: triedSubmit ? c.statusWarning : c.foregroundMuted, fontSize: 11.5, alignSelf: "center", marginRight: 2, fontFamily: SANS }}>
                    {t(blocker)}
                  </Text>
                ) : null}
                {!council && !hive ? <ComposerIcon c={c} icon="ListChecks" label={planFirst ? t("Plan first: on") : t("Plan first")} on={planFirst} onPress={() => setPlanFirst((v) => !v)} /> : null}
                {contractShows ? (
                  <ComposerIcon
                    c={c}
                    icon="Handshake"
                    label={contractOn ? t("Mission contract: on. Agree on approach, budget and limits first") : t("Mission contract")}
                    on={contractOn}
                    onPress={() => setContractPick(!contractOn)}
                  />
                ) : null}
                {recognizer ? (
                  <ComposerIcon
                    c={c}
                    icon={listening ? "MicOff" : "Mic"}
                    label={listening ? t("Stop dictation") : t("Dictate the task; Faro sorts it into goal, limits and done-when")}
                    tone={listening ? c.statusDanger : undefined}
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
                <View ref={pressRef as never} style={{ marginLeft: 2 }}>
                  <IconButton
                    c={c}
                    icon="ArrowUp"
                    busy={busy}
                    label={blocker && !busy ? t("Can't start: {why}", { why: t(blocker) }) : t(mode === "swarm" ? "Start arena" : hive ? "Start swarm" : council ? "Start council" : "Start")}
                    onPress={() => void submit()}
                    filled
                    size={30}
                    disabled={busy}
                    // Still pressable when it can't start, so a press says why; it just looks off.
                    dimmed={!canSubmit}
                  />
                </View>
              </View>

              {/* The composer's gap is 10: the wand folds open below the chip row with it. */}
              <Fold open={wandOpen} gap={10}>
                <WandPanel
                  c={c}
                  active={wandOpen}
                  empty={!prompt.trim()}
                  canRevert={canRevert}
                  starters={council ? COUNCIL_STARTERS : STARTERS}
                  yours={yours}
                  onShape={shape}
                  onRevert={() => {
                    if (undo) setPromptRaw(undo.before);
                    setUndo(null);
                    setPanel(null);
                  }}
                  onStarter={applyStarter}
                  onSnippet={applySnippet}
                />
              </Fold>
              {/* The model picker floats from its trigger, over everything, like a menu. */}
              <Popover c={c} open={picking && !council && !hive} onClose={() => setPanel(null)} anchor={triggerRef} compact={narrow} label={t("Model")}>
                {mode === "swarm" ? (
                  <ArenaPanel c={c} ids={arenaIds} onChange={setArenaIds} profiles={list} models={models} route={route} compact={narrow} onDone={() => setPanel(null)} />
                ) : (
                  <ModelPanel
                    c={c}
                    compact={narrow}
                    choice={current}
                    onChoose={(next, done) => {
                      setChoice(next);
                      if (done) setPanel(null);
                    }}
                    profiles={list}
                    models={models}
                    route={route}
                    refreshing={models.refreshing || routing.isFetching}
                    onRefresh={() => {
                      void models
                        .refresh()
                        .then(() => routing.refetch())
                        .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
                    }}
                  />
                )}
              </Popover>
            </View>
          </Animated.View>

          {mode !== "new" ? (
            <View style={{ marginTop: 10 }}>
              <ReviewBrake
                c={c}
                brake={brake}
                typed={!!prompt.trim()}
                onStart={(task) => {
                  // Back in the composer and sent as it stands, past the brake this once. The mode
                  // and Plan-first toggle travel with the queued task, so it starts as it was set.
                  const setup = task.setup as { mode?: unknown; planFirst?: unknown } | undefined;
                  const queuedMode = modeOf(typeof setup?.mode === "string" ? setup.mode : undefined);
                  if (queuedMode) setMode(queuedMode);
                  if (typeof setup?.planFirst === "boolean") setPlanFirst(setup.planFirst);
                  brake.setQueueOn(false);
                  setPromptRaw(task.text);
                  setStartQueued(task.text);
                }}
              />
            </View>
          ) : null}

          {/* What will happen: who Auto picks and why, who you picked, how an arena or council runs. */}
          <WhyLine c={c} light={light} why={why} appearDelay={whyDelay} />
          {hive ? <HiveHow c={c} light={light} open={hiveHelp} size={hiveSize} /> : null}

          {/* Every Faro capability, one tap away; the Bento sheet folds open under the dock. */}
          <CapabilityDock c={c} light={light} narrow={narrow} needsCount={waiting} open={capsOpen} onToggle={setCapsOpen} onAction={runCapability} />

          {/* Recent */}
          {showRecent ? (
            <Animated.View style={[{ alignSelf: "center", width: "100%", maxWidth: 560, marginTop: 22, padding: 6, borderRadius: 16, ...homeGlass(light, 1, 24, 1.6) } as ViewStyle, riseRecent]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 26, paddingHorizontal: 10, marginBottom: 4 }}>
                <Text numberOfLines={1} style={{ flex: 1, color: ink.color, opacity: 0.6, fontSize: 11.5, fontFamily: SANS }}>
                  {recentSummary}
                </Text>
                {/* Someday: the tasks waiting for spare quota, and a run still going. Nothing when there are none. */}
                <SomedayButton c={c} hostId={host.id} onPress={() => openFaro("mission", { someday: "1", n: String(Date.now()) })} />
                <Pressable accessibilityRole="button" accessibilityLabel={t("Open Mission Control")} hitSlop={6} onPress={() => openFaro("mission")}>
                  {(st) => (
                    <View style={[{ flexDirection: "row", alignItems: "center", gap: 4, opacity: (st as Hover).hovered ? 1 : 0.6 } as ViewStyle, LINK_FADE]}>
                      <Text style={{ color: ink.color, fontSize: 11.5, fontFamily: SANS }}>{t("Mission Control")}</Text>
                      <Icon name="ArrowRight" size={12} color={ink.color} />
                    </View>
                  )}
                </Pressable>
              </View>
              <View style={{ gap: 5 }}>
                {recent.map((ref) => (
                  <RecentRow key={ref.key} agentRef={ref} c={c} light={light} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
                ))}
              </View>
            </Animated.View>
          ) : null}
        </View>
      </ScrollView>

      {/* The theme bar floats at the foot of the screen, over the scroll. */}
      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 18, alignItems: "center", paddingHorizontal: 16 }}>
        <ThemeGallery
          c={c}
          narrow={narrow}
          themeKey={themeKey}
          rise={riseBar}
          onPick={(key, origin) => {
            setThemeKey(key);
            switchTheme(key, queryClient, origin);
          }}
        />
      </View>
    </View>
  );
}
