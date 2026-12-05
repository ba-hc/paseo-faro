/**
 * Faro 2.0's client: Home (the main agent, live work, numbers and the agent graph), New thread, Add
 * project, the pstack checks, the sidebar, the settings and the few chat cards. Everything else is
 * Paseo's own UI.
 */
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Component, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { autoSweep, reportPresence, restartAgent } from "../shared/contracts";
import { addCards } from "./cards";
import { CheckScreen, type CheckKind } from "./check";
import { CheckpointsScreen } from "./checkpoints";
import { ComposeScreen } from "./compose";
import { setClient, startPresence } from "./data";
import { followAppLocale } from "./i18n";
import { HomeScreen } from "./home";
import { ProjectScreen } from "./project";
import { QuotaItem } from "./quota";
import { ReviewPanel } from "./review";
import { SettingsScreen } from "./settings";
import { FaroSidebar, HomeItem, NewThreadItem } from "./sidebar";

/** Keeps one broken surface from taking the app down with it; shows the error in place. */
class Guard extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[faro] ${this.props.name}`, error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={{ padding: 16 }}>
        <Text selectable style={{ color: "#d33", fontSize: 12 }}>{`Faro · ${this.props.name}: ${this.state.error.message}`}</Text>
      </View>
    );
  }
}

function guarded<P extends object>(name: string, Inner: ComponentType<P>): ComponentType<P> {
  const Wrapped = (props: P) => (
    <Guard name={name}>
      <Inner {...props} />
    </Guard>
  );
  Wrapped.displayName = `Faro(${name})`;
  return Wrapped;
}

/**
 * Three deep themes on one electric indigo (2.0). Every text tier clears 4.5:1 on its page, its cards and the
 * sidebar's selected row, the faintest included; the accent clears 4.5:1 on its page and white on the accent
 * clears 3.7:1 (buttons use bold text). The sidebar sits a shade below the canvas so the work floats; cards lift by tone, never a shadow.
 */
/** Ink black with an indigo cast, a darker sidebar, crisp white text; an electric indigo. */
const DARK = {
  background: "#08080C",
  sidebar: "#040406",
  sidebarHover: "#111118",
  sidebarSelected: "#1A1A26",
  raised: "#101017",
  control: "#171720",
  surface3: "#1F1F2B",
  surface4: "#292937",
  border: "#262633",
  foreground: "#F6F6FA",
  mutedForeground: "#ADADBF",
  foregroundExtraMuted: "#86869C",
  accent: "#6F63FF",
  ring: "#6F63FF",
};
/** A cool paper page with white cards on it, a zinc sidebar, near-black text; the same indigo a shade deeper. */
const LIGHT = {
  background: "#F6F6F9",
  sidebar: "#EDEDF2",
  sidebarHover: "#E5E5ED",
  // Selected rows carry a trace of the accent, so where you are reads at a glance.
  sidebarSelected: "#DEDFF3",
  raised: "#FFFFFF",
  control: "#ECECF2",
  surface3: "#E2E2EA",
  surface4: "#D5D5E0",
  border: "#D3D3DF",
  foreground: "#0B0B12",
  mutedForeground: "#45455A",
  foregroundExtraMuted: "#5A5A70",
  accent: "#3A43C9",
  ring: "#3A43C9",
};
/** Deep navy, the night sky over a lighthouse, an almost black sidebar; a bright beam of blue. */
const MIDNIGHT = {
  background: "#050913",
  sidebar: "#02050C",
  sidebarHover: "#0C1322",
  sidebarSelected: "#132037",
  raised: "#0A1222",
  control: "#0F192E",
  surface3: "#16233D",
  surface4: "#1F2E4C",
  border: "#1B2945",
  foreground: "#F1F5FD",
  mutedForeground: "#A0AECC",
  foregroundExtraMuted: "#7F8DAE",
  accent: "#3F7DFF",
  ring: "#3F7DFF",
};

const n = () => String(Date.now());

export default function contribute(client: PluginClientContext) {
  setClient(client);
  followAppLocale(() => (client as { i18n?: { locale?: string } }).i18n?.locale);
  const compose = (params: Record<string, string>) => client.openScreen({ screenId: "new", params: { ...params, n: n() } });
  const check = (kind: CheckKind, cwd: string, intent?: string) =>
    client.openScreen({ screenId: "check", params: { kind, cwd, ...(intent ? { intent } : {}), n: n() } });
  const checkpoints = (agent: { id: string; hostId?: string }) =>
    client.openScreen({ screenId: "checkpoints", params: { agentId: agent.id, ...(agent.hostId ? { host: agent.hostId } : {}), n: n() } });

  const removers: Array<() => void | Promise<void>> = [
    client.addTheme({ id: "dark", name: "Faro Dark", appearance: "dark", colors: DARK }),
    client.addTheme({ id: "light", name: "Faro Light", appearance: "light", colors: LIGHT }),
    client.addTheme({ id: "midnight", name: "Faro Midnight", appearance: "dark", colors: MIDNIGHT }),
    ...addCards(client),
    // The quota left on the plan that pays for each composer; draws nothing when unknown, fails silently.
    client.addComposerItem({ id: "quota", Component: QuotaItem }),

    // Screens
    client.addScreen({ id: "new", title: "New thread", Component: guarded("New thread", ComposeScreen) }),
    client.addScreen({ id: "home", title: "Home", Component: guarded("Home", HomeScreen) }),
    // 2.0's first builds called Home "Mission Control"; their links still land.
    client.addScreen({ id: "mission", title: "Home", Component: guarded("Home", HomeScreen) }),
    client.addScreen({ id: "project", title: "Add project", Component: guarded("Add project", ProjectScreen) }),
    client.addScreen({ id: "check", title: "pstack", Component: guarded("pstack", CheckScreen) }),
    client.addScreen({ id: "checkpoints", title: "Checkpoints", Component: guarded("Checkpoints", CheckpointsScreen) }),

    // Review: the PR, pstack's findings and line comments, one panel per workspace
    client.addWorkspacePanel({ id: "review", title: "Review", icon: "GitPullRequest", Component: guarded("Review", ReviewPanel) }),

    // Sidebar and settings
    client.addSidebarHeaderItem({ id: "home", title: "Home", Component: HomeItem }),
    client.addSidebarHeaderItem({ id: "new", title: "New thread", Component: NewThreadItem }),
    client.addSidebarView({ id: "faro", title: "Faro", description: "What needs you, then your projects and their threads.", Component: guarded("sidebar", FaroSidebar) }),
    client.addSettingsScreen({ id: "faro", title: "Faro", icon: "Sparkle", Component: guarded("settings", SettingsScreen) }),

    // Command Center
    client.addCommandCenterItem({ id: "new", title: "New thread", icon: "SquarePen", keywords: ["new", "thread", "chat", "task", "nuevo", "hilo"], context: "global", onSelect: () => compose({}) }),
    client.addCommandCenterItem({ id: "home", title: "Home", icon: "House", keywords: ["home", "main agent", "stats", "mission", "agents", "inicio", "agente principal", "estadísticas"], context: "global", onSelect: ({ openScreen }) => openScreen({ screenId: "home" }) }),
    client.addCommandCenterItem({ id: "project", title: "Add project", icon: "FolderPlus", keywords: ["project", "clone", "repo", "folder", "git", "proyecto", "clonar"], context: "global", onSelect: () => client.openScreen({ screenId: "project", params: { n: n() } }) }),
    client.addCommandCenterItem({ id: "orchestrator", title: "Orchestrator", icon: "Workflow", keywords: ["orchestrator", "captain", "delegate", "orquestador"], context: "global", onSelect: () => compose({ mode: "orchestrator" }) }),
    client.addCommandCenterItem({ id: "swarm", title: "Swarm", icon: "Hexagon", keywords: ["swarm", "hive", "parallel", "cheap", "enjambre"], context: "global", onSelect: () => compose({ mode: "swarm" }) }),
    client.addCommandCenterItem({ id: "arena", title: "Arena", icon: "Columns3", keywords: ["arena", "best of n", "compare", "comparar"], context: "global", onSelect: () => compose({ mode: "arena" }) }),
    client.addCommandCenterItem({ id: "council", title: "Council", icon: "Scale", keywords: ["council", "debate", "decision", "consejo"], context: "global", onSelect: () => compose({ mode: "council" }) }),
    client.addCommandCenterItem({ id: "review", title: "Review", icon: "GitPullRequest", keywords: ["review", "pr", "pull request", "merge", "comments", "diff", "findings", "revisar", "comentarios"], context: "workspace", onSelect: ({ openPanel }) => openPanel("review") }),
    client.addCommandCenterItem({ id: "interrogate", title: "Interrogate the diff", icon: "ShieldQuestion", keywords: ["pstack", "interrogate", "review", "bugs", "revisar"], context: "workspace", onSelect: ({ workspace }) => check("interrogate", workspace.directory) }),
    client.addCommandCenterItem({ id: "blast", title: "Blast radius", icon: "Radar", keywords: ["pstack", "blast", "risk", "boundaries", "riesgo"], context: "workspace", onSelect: ({ workspace }) => check("blast", workspace.directory) }),
    client.addCommandCenterItem({ id: "verify", title: "Verify setup", icon: "ClipboardCheck", keywords: ["pstack", "verify", "test", "prove", "verificar"], context: "workspace", onSelect: ({ workspace }) => check("verify", workspace.directory) }),
    client.addCommandCenterItem({
      id: "restart",
      title: "Restart fresh",
      icon: "RotateCcw",
      keywords: ["restart", "fresh", "context", "reiniciar"],
      context: "agent",
      onSelect: async ({ agent, rpc }) => void (await rpc(restartAgent, { agentId: agent.id })),
    }),
    client.addCommandCenterItem({
      id: "checkpoints",
      title: "Checkpoints",
      icon: "History",
      keywords: ["checkpoint", "rewind", "restore", "undo", "turn", "punto de control", "restaurar"],
      context: "agent",
      onSelect: ({ agent }) => checkpoints(agent),
    }),
    client.addCommandCenterItem({ id: "settings", title: "Faro settings", icon: "Settings2", keywords: ["faro", "settings", "routing", "ajustes"], context: "global", onSelect: ({ openSettings }) => openSettings("faro") }),

    // Slash commands: the modes open New thread on this project with the words already in.
    ...(["orchestrator", "swarm", "arena", "council"] as const).map((mode) =>
      client.addSlashCommand({
        name: mode === "orchestrator" ? "orchestrate" : mode,
        description:
          mode === "orchestrator"
            ? "A lead that plans and delegates to routed agents"
            : mode === "swarm"
              ? "Cheap models split the task and build it at once"
              : mode === "arena"
                ? "The same task on several models, compared"
                : "Models from several vendors debate a decision",
        argumentHint: "<task>",
        context: "workspace",
        onSubmit: ({ args, workspace }) => compose({ mode, project: workspace.projectId, prompt: args.trim() }),
      }),
    ),
    client.addSlashCommand({
      name: "project",
      description: "Open a folder, clone a repo or start an empty project",
      argumentHint: "[folder | git URL | owner/repo | name]",
      context: "workspace",
      onSubmit: ({ args }) => client.openScreen({ screenId: "project", params: { source: args.trim(), n: n() } }),
    }),
    client.addSlashCommand({ name: "home", description: "Open Home: the main agent, live work and your numbers", argumentHint: "", context: "workspace", onSubmit: ({ openScreen }) => openScreen({ screenId: "home" }) }),
    client.addSlashCommand({
      name: "interrogate",
      description: "Two vendors try to break your diff; only findings that re-run are kept",
      argumentHint: "[what the change should do]",
      context: "workspace",
      onSubmit: ({ args, workspace }) => check("interrogate", workspace.directory, args.trim().slice(0, 2000)),
    }),
    client.addSlashCommand({ name: "blast-radius", description: "Which boundaries this change crosses, with proof", argumentHint: "", context: "workspace", onSubmit: ({ workspace }) => check("blast", workspace.directory) }),
    client.addSlashCommand({ name: "verify-setup", description: "How to prove this repo works (.faro/verify.md)", argumentHint: "", context: "workspace", onSubmit: ({ workspace }) => check("verify", workspace.directory) }),
    client.addSlashCommand({
      name: "restart",
      description: "Save progress, continue in a fresh agent",
      argumentHint: "",
      context: "agent",
      onSubmit: async ({ agent, rpc }) => void (await rpc(restartAgent, { agentId: agent.id })),
    }),
    client.addSlashCommand({ name: "rewind", description: "Restore the files from before an earlier turn, or branch from it", argumentHint: "", context: "agent", onSubmit: ({ agent }) => checkpoints(agent) }),
  ];

  // Daily upkeep (auto-archive, stale holds) once per app load; the daemon skips it when it ran recently.
  const sweep = setTimeout(() => void client.rpc(autoSweep, {}).catch(() => undefined), 4_000);

  // Whether you are at this window: pushes stay quiet and finishes are batched while you look.
  const presenceId = `web-${Math.random().toString(36).slice(2, 10)}`;
  const stopPresence = startPresence((focused) => void client.rpc(reportPresence, { client: presenceId, focused }).catch(() => undefined));

  return async () => {
    clearTimeout(sweep);
    stopPresence();
    setClient(null);
    followAppLocale(null);
    await Promise.all(removers.map((remove) => remove()));
  };
}

