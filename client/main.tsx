import type { PluginClientContext } from "@getpaseo/plugin/client";
import { restartAgent, sendDigest, startCouncil } from "../shared/contracts";
import { addComposerItems } from "./composer";
import { guarded } from "./boundary";
import { HomeScreen } from "./home";
import { MissionScreen } from "./mission";
import { OnboardingScreen } from "./onboarding";
import { NextScreen, installUnreadShortcut } from "./next";
import { InboxScreen } from "./inbox";
import { RecallScreen } from "./recall";
import { getThisHost, setOpenScreen, setOpenSettings } from "./nav";
import { setAudioPlayer } from "./chime";
import { setIslandHost } from "./island";
import { setThreadBarHost } from "./threadbar";
import { OverviewPanel } from "./panel";
import { SettingsScreen } from "./settings";
import { FaroSidebarView, HomeItem, InboxItem, MissionItem } from "./sidebar";
import { addFaroThemes } from "./themes";
import { addTimeline } from "./timeline";
import { addReviewTimeline } from "./evidence";
import { addPinsTimeline } from "./pins";
import { addContract } from "./contract-wire";
import { addTurns } from "./turns-wire";
import { addLabTimeline } from "./lab";
import { addTaintTimeline } from "./taint";
import { WhyScreen } from "./why";
import { parseWhyArg } from "../shared/provenance";
import { isStep } from "../shared/onboarding";
import { somedayAdd } from "../shared/harvest-contracts";
import { applyFontOnce, installNextShortcut, installShortcuts, releaseLook, switchTheme, toggledTheme } from "./web";

/** The middle of the window on web, where a theme switched from the keyboard grows from. */
function centre(): { x: number; y: number } | null {
  const win = globalThis as { innerWidth?: number; innerHeight?: number };
  return win.innerWidth && win.innerHeight ? { x: win.innerWidth / 2, y: win.innerHeight / 2 } : null;
}

export default function contribute(client: PluginClientContext) {
  // Only moves fonts an older Faro set; the Faro layout itself is a button in Settings.
  applyFontOnce();
  setOpenScreen((input) => client.openScreen(input));
  setOpenSettings(() => client.openSettings("faro"));
  const openInbox = (process = false) => client.openScreen({ screenId: "inbox", params: process ? { process: "1", n: String(Date.now()) } : {} });
  const openNext = () => client.openScreen({ screenId: "next", params: { n: String(Date.now()) } });
  const openUnread = () => client.openScreen({ screenId: "next", params: { unread: "1", n: String(Date.now()) } });

  const removers: Array<() => void> = [
    ...addFaroThemes(client),
    ...addTimeline(client),
    // ── 1.12 F review ──
    ...addReviewTimeline(client),
    // ── 1.12 G pins + accounts ── the frames a message with pins carried
    ...addPinsTimeline(client),
    // ── 1.12 D contract ── the mission contract and its cards, the sheet, questions that don't block
    ...addContract(client),
    // ── 1.12 E turns ── cost under answers, the mission budget, restore and branch, the handoff sheet, a vendor that is down, the transcript
    ...addTurns(client),
    ...addComposerItems(client),
    // ── 1.13 P ── the proof lab's two cards: "Prove the tests" and "Which turn broke it"
    ...addLabTimeline(client),
    // ── 1.13 R ──
    // ── 1.13 S ──
    // ── 1.13 M ── Recall: what earlier threads of a project asked and found, found by words (no model)
    client.addScreen({ id: "recall", title: "Recall", Component: guarded("Recall", RecallScreen) }),
    client.addCommandCenterItem({
      id: "recall",
      title: "Recall",
      icon: "History",
      keywords: ["recall", "memory", "history", "search", "earlier", "notes", "decisions", "recordar", "memoria", "historial", "buscar"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "recall", params: { n: String(Date.now()) } }),
    }),
    client.addSlashCommand({
      name: "recall",
      description: "Search what earlier threads of this project found",
      argumentHint: "<words>",
      context: "workspace",
      onSubmit: ({ args, workspace, openScreen }) => openScreen({ screenId: "recall", params: { q: args.trim(), cwd: workspace.directory, n: String(Date.now()) } }),
    }),
    // ── 1.13 L ──
    // ── 1.13 H ── /someday keeps a task for when there's spare quota (it starts no agent) and opens Mission Control's list
    client.addSlashCommand({
      name: "someday",
      description: "Keep a task for when there's spare quota",
      argumentHint: "<task>",
      context: "workspace",
      onSubmit: async ({ args, workspace, rpc, openScreen }) => {
        const text = args.trim();
        const n = String(Date.now());
        if (!text) {
          openScreen({ screenId: "mission", params: { someday: "1", n } });
          return;
        }
        // Added without starting anything; if the daemon refuses (no such folder), the words wait in the list's box.
        try {
          await rpc(somedayAdd, { text, cwd: workspace.directory });
          openScreen({ screenId: "mission", params: { someday: "1", n } });
        } catch {
          openScreen({ screenId: "mission", params: { someday: "1", draft: text, cwd: workspace.directory, n } });
        }
      },
    }),
    // ── 1.13 T ── the card a full-access agent leaves after a turn that had all three of the Rule of Two
    ...addTaintTimeline(client),
    // ── 1.14 A ──
    // ── 1.14 B ──
    // ── 1.14 C ── Why: which thread made a line, by /why <path>[:line] (the commit rows' "by <thread>" is client/why.tsx's CommitThread)
    client.addScreen({ id: "why", title: "Why", Component: guarded("Why", WhyScreen) }),
    client.addSlashCommand({
      name: "why",
      description: "Which thread made a line, and what it was asked",
      argumentHint: "<path>[:line]",
      context: "workspace",
      onSubmit: ({ args, workspace, openScreen }) => {
        const { path, line } = parseWhyArg(args);
        openScreen({ screenId: "why", params: { ...(path ? { path } : {}), ...(line ? { line: String(line) } : {}), cwd: workspace.directory, n: String(Date.now()) } });
      },
    }),
    // ── 1.14 D ──
    // ── 1.15 A ──
    // ── 1.15 B ──
    // ── 1.15 C ──
    // ── 1.15 D ──
    // ── 1.16 A ──
    // ── 1.16 B ──
    // ── 1.16 C ──
    // ── 1.16 D ──
    // ── 1.17 A ──
    // ── 1.17 B ──
    // ── 1.17 C ──
    // ── 1.17 D ──
    // ── 1.18 A ──
    // ── 1.18 B ──
    // ── 1.18 C ──
    // ── 1.18 D ──

    // ── 1.12 B attention ── the app's audio for phones' sounds, and the header button the status island uses
    setAudioPlayer((source) => client.playAudio(source)),
    setIslandHost(client),
    setThreadBarHost(client),

    // Screens and sidebar
    client.addScreen({
      id: "home",
      title: (params) => (params.mode === "new" ? "New project" : params.mode === "swarm" ? "Arena" : params.mode === "council" ? "Council" : "Home"),
      Component: guarded("Home screen", HomeScreen),
    }),
    client.addScreen({ id: "inbox", title: "Inbox", Component: guarded("Inbox", InboxScreen) }),
    client.addScreen({ id: "mission", title: "Mission Control", Component: guarded("Mission Control", MissionScreen) }),
    client.addScreen({ id: "next", title: "Next", Component: guarded("screen", NextScreen) }),
    // ── 1.26 A1 ── the setup wizard: look, router, workflow, launch
    client.addScreen({ id: "onboarding", title: "Set up Faro", Component: guarded("Set up Faro", OnboardingScreen) }),
    installNextShortcut(openNext),
    installUnreadShortcut(openUnread),
    installShortcuts(
      {
        mission: () => client.openScreen({ screenId: "mission" }),
        toggleLook: () => switchTheme(toggledTheme(), null, centre()),
        overview: (workspaceId) => client.openPanel("overview", { workspaceId }),
      },
      getThisHost,
    ),
    client.addSidebarHeaderItem({ id: "home", title: "Home", Component: HomeItem }),
    client.addSidebarHeaderItem({ id: "inbox", title: "Inbox", Component: InboxItem }),
    client.addSidebarHeaderItem({ id: "mission", title: "Mission Control", Component: MissionItem }),
    client.addSidebarView({
      id: "faro",
      title: "Faro",
      description: "What needs you on top, then pinned, then each project.",
      Component: guarded("sidebar", FaroSidebarView),
    }),
    client.addWorkspacePanel({ id: "overview", title: "Overview", icon: "PanelRight", locations: ["explorer"], Component: guarded("panel", OverviewPanel) }),
    client.addSettingsScreen({ id: "faro", title: "Faro", icon: "Sparkle", Component: guarded("settings screen", SettingsScreen) }),

    // Command Center
    client.addCommandCenterItem({
      id: "home",
      title: "Home",
      icon: "Sparkle",
      keywords: ["new", "chat", "task", "launcher", "inicio", "nuevo"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "home" }),
    }),
    client.addCommandCenterItem({
      id: "swarm",
      title: "Arena",
      icon: "Layers",
      keywords: ["arena", "best of n", "compare", "contenders", "worktrees", "comparar"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "home", params: { mode: "swarm" } }),
    }),
    client.addCommandCenterItem({
      id: "hive",
      title: "Swarm",
      icon: "Hexagon",
      keywords: ["swarm", "hive", "cheap models", "split", "parallel", "agents", "enjambre", "baratos", "dividir"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "home", params: { mode: "hive" } }),
    }),
    client.addCommandCenterItem({
      id: "council",
      title: "Council",
      icon: "Scale",
      keywords: ["council", "debate", "decision", "decide", "second opinion", "consejo", "decisión"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "home", params: { mode: "council" } }),
    }),
    client.addCommandCenterItem({
      id: "new-project",
      title: "New project",
      icon: "FolderPlus",
      keywords: ["project", "folder", "git init", "proyecto"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "home", params: { mode: "new" } }),
    }),
    client.addCommandCenterItem({
      id: "inbox",
      title: "Inbox",
      icon: "Inbox",
      keywords: ["inbox", "needs you", "approve", "permission", "question", "bandeja", "pendiente"],
      context: "global",
      onSelect: () => openInbox(),
    }),
    client.addCommandCenterItem({
      id: "process-inbox",
      title: "Process inbox",
      icon: "ListChecks",
      keywords: ["process", "triage", "one by one", "inbox", "procesar", "bandeja"],
      context: "global",
      onSelect: () => openInbox(true),
    }),
    client.addCommandCenterItem({
      id: "mission",
      title: "Mission Control",
      icon: "LayoutGrid",
      keywords: ["mission", "board", "kanban", "agents", "captain", "tablero", "capitán"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "mission" }),
    }),
    client.addCommandCenterItem({
      id: "next",
      title: "Next agent waiting",
      icon: "BellDot",
      keywords: ["next", "waiting", "question", "permission", "inbox", "siguiente"],
      context: "global",
      onSelect: () => openNext(),
    }),
    client.addCommandCenterItem({
      id: "next-unread",
      title: "Next unread agent",
      icon: "MailOpen",
      keywords: ["next", "unread", "finished", "done", "review", "no leído", "siguiente"],
      context: "global",
      onSelect: () => openUnread(),
    }),
    client.addCommandCenterItem({
      id: "overview",
      title: "Overview",
      icon: "PanelRight",
      keywords: ["overview", "git", "changes", "diff", "commits", "critic", "resumen"],
      context: "workspace",
      onSelect: ({ openPanel }) => openPanel("overview"),
    }),
    client.addCommandCenterItem({
      id: "restart",
      title: "Restart fresh",
      icon: "RotateCcw",
      keywords: ["restart", "fresh", "context", "progress", "handoff", "reiniciar"],
      context: "agent",
      onSelect: async ({ agent, rpc }) => {
        await rpc(restartAgent, { agentId: agent.id });
      },
    }),
    client.addCommandCenterItem({
      id: "theme",
      title: "Toggle light / dark",
      icon: "SunMoon",
      keywords: ["theme", "dark", "light", "tema", "oscuro"],
      context: "global",
      onSelect: () => switchTheme(toggledTheme(), null, centre()),
    }),
    client.addCommandCenterItem({
      id: "onboarding",
      title: "Set up Faro",
      icon: "Wand2",
      keywords: ["onboarding", "setup", "wizard", "welcome", "first run", "configurar", "asistente", "bienvenida"],
      context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: "onboarding", params: { n: String(Date.now()) } }),
    }),
    client.addCommandCenterItem({
      id: "settings",
      title: "Faro settings",
      icon: "Settings2",
      keywords: ["faro", "settings", "archive", "notifications", "ajustes"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings("faro"),
    }),

    // Slash commands
    client.addSlashCommand({
      name: "captain",
      description: "Send a task to the captain",
      argumentHint: "<task>",
      context: "workspace",
      onSubmit: ({ args, openScreen }) => openScreen({ screenId: "mission", params: args.trim() ? { prompt: args.trim() } : {} }),
    }),
    client.addSlashCommand({
      name: "arena",
      description: "Same task, several models",
      argumentHint: "<task>",
      context: "workspace",
      onSubmit: ({ args, openScreen }) => openScreen({ screenId: "home", params: { mode: "swarm", prompt: args.trim() } }),
    }),
    client.addSlashCommand({
      name: "swarm",
      description: "Cheap models split a task and build it at once",
      argumentHint: "<task>",
      context: "workspace",
      onSubmit: ({ args, openScreen }) => openScreen({ screenId: "home", params: { mode: "hive", prompt: args.trim() } }),
    }),
    client.addSlashCommand({
      name: "project",
      description: "New folder with git and an agent",
      argumentHint: "<name>: <what to build>",
      context: "workspace",
      onSubmit: ({ args, openScreen }) => {
        const [rawName, ...rest] = args.split(":");
        openScreen({ screenId: "home", params: { mode: "new", name: (rawName ?? "").trim(), prompt: rest.join(":").trim() } });
      },
    }),
    client.addSlashCommand({
      name: "council",
      description: "Models from several vendors debate a decision",
      argumentHint: "<decision>",
      context: "workspace",
      onSubmit: async ({ args, workspace, rpc, openScreen }) => {
        const question = args.trim();
        if (question.length < 3) {
          openScreen({ screenId: "home", params: { mode: "council" } });
          return;
        }
        const { chairId } = await rpc(startCouncil, { question, workspaceId: workspace.id, size: 3 });
        openScreen({ screenId: "next", params: { agent: chairId, n: String(Date.now()) } });
      },
    }),
    client.addSlashCommand({
      name: "restart",
      description: "Save progress, continue in a fresh agent",
      argumentHint: "",
      context: "agent",
      onSubmit: async ({ agent, rpc }) => {
        await rpc(restartAgent, { agentId: agent.id });
      },
    }),
    client.addSlashCommand({
      name: "next",
      description: "Open the next agent waiting (Ctrl+Shift+.; unread: Ctrl+Shift+,)",
      argumentHint: "",
      context: "workspace",
      onSubmit: () => openNext(),
    }),
    client.addSlashCommand({
      name: "digest",
      description: "Push what waits on you now",
      argumentHint: "",
      context: "workspace",
      onSubmit: async ({ rpc }) => {
        await rpc(sendDigest, { force: true });
      },
    }),
    client.addSlashCommand({
      name: "doctor",
      description: "Check Faro's setup (Settings → Insights → Doctor)",
      argumentHint: "",
      context: "workspace",
      onSubmit: ({ openSettings }) => openSettings("faro"),
    }),
    client.addSlashCommand({
      name: "onboarding",
      description: "Open the setup wizard (look, router, workflow)",
      argumentHint: "[look|router|workflow|ready]",
      context: "workspace",
      onSubmit: ({ args, openScreen }) => {
        const step = args.trim().toLowerCase();
        openScreen({ screenId: "onboarding", params: { ...(isStep(step) ? { step } : {}), n: String(Date.now()) } });
      },
    }),
    client.addSlashCommand({
      name: "inbox",
      description: "Open the inbox (add \"process\" to take them one at a time)",
      argumentHint: "[process]",
      context: "workspace",
      onSubmit: ({ args }) => openInbox(/^(process|procesar|p)$/i.test(args.trim())),
    }),
    client.addSlashCommand({
      name: "mission",
      description: "Open Mission Control",
      argumentHint: "",
      context: "workspace",
      onSubmit: ({ openScreen }) => openScreen({ screenId: "mission" }),
    }),
  ];

  return () => {
    for (const remove of removers) remove();
    setOpenScreen(null);
    setOpenSettings(null);
    releaseLook();
  };
}
