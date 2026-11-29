import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaces,
  type PluginSidebarItemProps,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, TextInput } from "@getpaseo/plugin/client/ui";
import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { autoSweep, faroDevice, faroSettings, readScenery, readWallpaper, reportPresence, wallpaperKey } from "../shared/contracts";
import { agentBucket, ago, byActivity, isLight, isListed, workspaceBucket, workspaceUnread, type Colors, type Hover } from "./tokens";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { readWaiting } from "../shared/waiting";
import { DiffStat, Glyph, Hop, PixelLoader, StatusSquare, edge, useEase } from "./ui";
import { FleetDock } from "./fleet";
import { rowBucket } from "./logic";
import { setCardsEnabled, setRefOpener, setThisHost, useThisHost } from "./nav";
import { activeFaroTheme, applyAtmosphere, applyChrome, applyScenery, setTitleBadge, watchPresence } from "./web";

const recency = (ws: PluginWorkspaceSnapshot) => ws.lastPromptAt ?? ws.statusEnteredAt ?? ws.createdAt ?? "";
const byRecency = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => recency(b).localeCompare(recency(a));
const PROJECT_LIMIT = 5;

// ── Header items: Home and Mission Control ───────────────────────────────────────────────────

/**
 * "Home" in the sidebar. It stays mounted while the app is open, so it also owns the
 * background effects: the painting under glass, chat styling, grain and the auto-archive sweep.
 */
export function HomeItem({ currentScreen, openScreen, theme, host }: PluginSidebarItemProps) {
  useEffect(() => setThisHost(host.id), [host.id]);
  const sweep = useRpc(autoSweep);
  const fetchScenery = useRpc(readScenery);
  const fetchCustom = useRpc(readWallpaper);
  const fingerprint = useRpc(wallpaperKey);
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? settings.values : null;
  const revision = settings.status === "ready" ? settings.revision : null;
  const polish = values?.chromePolish ?? true;
  const backdrop = values?.backdrop ?? "painting";
  const glass = values?.glass ?? "medium";
  const grain = values?.grain ?? true;
  const cards = values?.chatCards ?? true;
  // Timeline transformers read this synchronously; set it after render, not during it.
  useEffect(() => setCardsEnabled(cards), [cards]);

  const faroTheme = activeFaroTheme(theme.colors.surface0);
  const [customKey, setCustomKey] = useState<string | null | undefined>(undefined);
  const [image, setImage] = useState<string | null>(null);

  useEffect(() => {
    void sweep({}).catch(() => undefined);
  }, [sweep]);

  // Calm pushes: the daemon holds finishes while this window has focus.
  const presence = useRpc(reportPresence);
  const calm = values?.calmPush ?? true;
  useEffect(() => {
    if (!calm) return;
    const client = `w-${Math.random().toString(36).slice(2, 10)}`;
    return watchPresence((focused) => void presence({ client, focused }).catch(() => undefined));
  }, [calm, presence]);

  // The digest keeps quiet at night in the user's zone, so the first device that opens Faro tells it.
  useEffect(() => {
    if (settings.status !== "ready" || settings.values.timeZone) return;
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return;
    }
    if (zone) void settings.save({ ...settings.values, timeZone: zone }, settings.revision).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.status, revision]);

  // A custom image from settings replaces the theme's painting. Only polled while one can show:
  // the painting backdrop is on and a custom path is set.
  const wantsCustom = backdrop === "painting" && !!values?.wallpaperPath?.trim();
  useEffect(() => {
    if (revision === null) return;
    if (!wantsCustom) {
      setCustomKey(null);
      return;
    }
    let cancelled = false;
    const check = () =>
      fingerprint({})
        .then((r) => !cancelled && setCustomKey(r.key))
        .catch(() => undefined);
    void check();
    const timer = setInterval(check, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [revision, fingerprint, wantsCustom]);

  useEffect(() => {
    if (backdrop !== "painting") {
      setImage(null);
      return;
    }
    let cancelled = false;
    const load = customKey
      ? fetchCustom({}).then((r) => r.dataUrl)
      : faroTheme?.scenery
        ? fetchScenery({ key: faroTheme.scenery }).then((r) => r.dataUrl)
        : Promise.resolve(null);
    load.then((url) => !cancelled && setImage(url)).catch(() => !cancelled && setImage(null));
    return () => {
      cancelled = true;
    };
  }, [backdrop, customKey, faroTheme?.scenery, fetchCustom, fetchScenery]);

  const glassy = backdrop === "painting" && !!image;

  useEffect(() => {
    applyChrome(polish ? theme.colors : null, glassy);
  }, [polish, theme.colors, glassy]);

  useEffect(() => {
    if (!glassy || !image) {
      applyScenery(null);
      return;
    }
    const canvas = faroTheme?.colors.background ?? theme.colors.surface0;
    const side = faroTheme?.colors.sidebar ?? canvas;
    applyScenery({ image, canvas, side, light: isLight(canvas), level: glass });
  }, [glassy, image, faroTheme, glass, theme.colors.surface0]);

  useEffect(() => {
    applyAtmosphere(faroTheme, backdrop === "plain" ? "off" : "vivid", grain, backdrop === "fields");
  }, [faroTheme, backdrop, grain]);

  return <SidebarRow icon="Sparkle" label="Home" active={currentScreen?.screenId === "home"} onPress={() => openScreen({ screenId: "home" })} />;
}

/**
 * What needs you, by workspace: Paseo's own "needs" state, plus workspaces whose agent ended its
 * turn on a question. The sidebar's "Needs you", the tab title and Home's chip all count this.
 */
export function useNeedsYou(): { refs: readonly WorkspaceRef[]; waiting: (ws: PluginWorkspaceSnapshot) => boolean } {
  const askingGroups = useAgents({ where: (a) => isListed(a) && !a.parentAgent && waitsOnAnswer(a), groupBy: (a) => a.workspace.key });
  const asking = useMemo(() => new Set(askingGroups.map((g) => g.key)), [askingGroups]);
  const waiting = (ws: PluginWorkspaceSnapshot) => workspaceBucket(ws) === "needs" || asking.has(ws.ref.key);
  const refs = useWorkspaces({ where: (ws) => !ws.background && waiting(ws), orderBy: byRecency });
  return { refs, waiting };
}

export function MissionItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const pending = useNeedsYou().refs.length;
  const running = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  useEffect(() => setTitleBadge(pending), [pending]);
  const c = theme.colors;
  return (
    <SidebarRow
      icon="LayoutGrid"
      label="Mission Control"
      active={currentScreen?.screenId === "mission"}
      onPress={() => openScreen({ screenId: "mission" })}
      trailing={
        pending + running > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 10 }}>
            {running > 0 ? <PixelLoader color={c.accent} size={2.5} /> : null}
            {pending > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusSquare color={c.statusWarning} size={6} />
                <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{pending}</Text>
              </View>
            ) : null}
          </View>
        ) : undefined
      }
    />
  );
}

// ── Sidebar view: a crew roster ───────────────────────────────────────────────────────────────

type Fills = { selected: string; hover: string; edge: string | undefined };

function fillsFor(c: Colors): Fills {
  return isLight(c.surface0)
    ? { selected: "rgba(255, 255, 255, 0.78)", hover: "rgba(255, 255, 255, 0.42)", edge: "0 0 0 1px rgba(22, 26, 34, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04)" }
    : { selected: "rgba(255, 255, 255, 0.09)", hover: "rgba(255, 255, 255, 0.05)", edge: undefined };
}

/** A checkout named after its branch says nothing; the agent's title says what it is for. */
const GENERIC = /^(main|master|develop|dev|trunk|default)$/i;
const isGeneric = (ws: PluginWorkspaceSnapshot) => ws.kind !== "directory" && (ws.name === ws.branch || GENERIC.test(ws.name));

type Lead = { title: string | null; reason: string | null; question: string | null; asks: boolean };
const NO_LEAD: Lead = { title: null, reason: null, question: null, asks: false };
const sameLead = (a: Lead | null, b: Lead | null) =>
  a === b || (!!a && !!b && a.title === b.title && a.reason === b.reason && a.question === b.question && a.asks === b.asks);

/**
 * What every row needs from the collections, read once by the view instead of once per row: the
 * latest top-level agent of each workspace and the children of each workspace.
 */
type Roster = {
  leads: ReadonlyMap<string, AgentRef>;
  children: ReadonlyMap<string, readonly WorkspaceRef[]>;
  filter: string;
  /** While filtering: the workspaces that match themselves (not through a child). */
  hits: ReadonlySet<string> | null;
  /** Project groups with a workspace working, keyed like the groups. */
  busy: ReadonlySet<string>;
};
const RosterContext = createContext<Roster>({ leads: new Map(), children: new Map(), filter: "", hits: null, busy: new Set() });

/** Right edge of a row: a loader while working, a square when it needs you, a dot when unread. */
function RowStatus({ ws, c, hovered, asks }: { ws: PluginWorkspaceSnapshot; c: Colors; hovered: boolean; asks: boolean }) {
  const bucket = rowBucket(ws, asks);
  if (bucket === "running") return <PixelLoader color={c.accent} />;
  if (bucket === "needs") return <StatusSquare color={ws.indicator === "failed" ? c.statusDanger : c.statusWarning} />;
  if (hovered) {
    if (ws.diffStat && (ws.diffStat.additions || ws.diffStat.deletions)) return <DiffStat c={c} add={ws.diffStat.additions} del={ws.diffStat.deletions} size={10.5} />;
    return <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>{ago(recency(ws))}</Text>;
  }
  if (workspaceUnread(ws)) return <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent, marginRight: 1 }} />;
  return null;
}

type RowProps = {
  reference: WorkspaceRef;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  depth?: number;
  /** In "Needs you": the project and what it waits on, on a second line. */
  inbox?: boolean;
};

/** A row reads the workspace's latest top-level agent for its title and what it waits on. */
const WorkspaceRow = memo(function WorkspaceRow(props: RowProps) {
  const lead = useContext(RosterContext).leads.get(props.reference.key);
  return lead ? <LeadRow {...props} agent={lead} /> : <RowView {...props} lead={NO_LEAD} />;
});

/** One subscription per row; it redraws only when one of these fields changes. */
function LeadRow({ agent, ...props }: RowProps & { agent: AgentRef }) {
  const lead =
    useAgent(
      agent,
      (a): Lead => ({
        title: a.title?.trim() || null,
        reason: a.status === "error" ? "error" : readWaiting(a.metadata)?.kind ?? a.attentionReason ?? null,
        question: readRecap(a.metadata)?.question ?? null,
        asks: waitsOnAnswer(a),
      }),
      sameLead,
    ) ?? NO_LEAD;
  return <RowView {...props} lead={lead} />;
}

function RowView({ reference, c, fills, active, open, depth = 0, inbox = false, lead }: RowProps & { lead: Lead }) {
  const ws = useWorkspace(reference);
  const roster = useContext(RosterContext);
  const children = roster.children.get(reference.key) ?? [];
  const ease = useEase("background-color, box-shadow", 140);
  if (!ws) return null;
  // Top-level rows are filtered by the view. A child shows when it matches or its parent does, so
  // a matching worktree keeps its parent row (as context) without dragging in its siblings.
  if (roster.hits && depth > 0 && !roster.hits.has(reference.key) && !(ws.parentWorkspace && roster.hits.has(ws.parentWorkspace.key))) return null;
  const selected = active?.key === reference.key;
  const title = ws.title?.trim() || (isGeneric(ws) && lead.title) || ws.name;
  const bucket = rowBucket(ws, lead.asks);
  const unread = workspaceUnread(ws);
  const quiet = bucket === "rest" && !unread && !selected;
  const failed = ws.indicator === "failed" || lead.reason === "error";
  const waitingOn = failed
    ? "Failed"
    : lead.reason === "plan"
      ? "Wants plan approval"
      : lead.reason === "question"
        ? "Has a question"
        : lead.reason === "permission"
          ? "Wants permission"
          : lead.question || (lead.asks ? "Asks you to choose" : "Waiting for you");
  const state = bucket === "running" ? "working" : bucket === "needs" ? (failed ? "failed" : "needs you") : unread ? "unread" : "idle";
  const small = depth > 0;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${state}`}
        accessibilityState={{ selected }}
        onPress={() => open(reference)}
        style={(s) => [{
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 9,
          minHeight: small ? 28 : inbox ? 44 : 32,
          paddingVertical: inbox ? 5 : 0,
          paddingLeft: 7 + depth * 18,
          paddingRight: 10,
          marginHorizontal: 8,
          borderRadius: 10,
          backgroundColor: selected ? fills.selected : (s as Hover).hovered ? fills.hover : "transparent",
          ...(selected && fills.edge ? edge(fills.edge) : {}),
        }, ease]}
      >
        {(s) => (
          <>
            <Hop when={bucket === "needs"}>
              <Glyph seed={reference.key} size={small ? 16 : 20} dim={quiet && small} />
            </Hop>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: c.foreground,
                  fontSize: small ? 12.5 : 13,
                  fontWeight: selected || unread || bucket === "needs" ? "600" : "500",
                  letterSpacing: -0.1,
                  opacity: quiet ? 0.78 : 1,
                }}
              >
                {title}
              </Text>
              {inbox ? (
                <Text numberOfLines={1} style={{ color: failed ? c.statusDanger : c.foregroundMuted, fontSize: 11 }}>
                  {`${ws.projectDisplayName}  ·  ${waitingOn}`}
                </Text>
              ) : null}
            </View>
            <RowStatus ws={ws} c={c} hovered={!!(s as Hover).hovered} asks={lead.asks} />
          </>
        )}
      </Pressable>
      {inbox
        ? null
        : children.map((child) => <WorkspaceRow key={child.key} reference={child} c={c} fills={fills} active={active} open={open} depth={depth + 1} />)}
    </View>
  );
}

function Group({
  id,
  title,
  count,
  c,
  collapsed,
  toggle,
  marker,
  busy = false,
  children,
}: {
  id: string;
  title: string;
  count: number;
  c: Colors;
  collapsed: boolean;
  toggle: (id: string) => void;
  /** A coloured square before the title, for "Needs you". */
  marker?: string;
  /** Something inside is working: a loader shows while the group is folded. */
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <View style={{ marginTop: 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${count}. ${collapsed ? "Expand" : "Collapse"}`}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => toggle(id)}
        style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 24, paddingLeft: 16, paddingRight: 16 }}
      >
        {(s) => {
          const hovered = !!(s as Hover).hovered;
          return (
            <>
              {marker ? <StatusSquare color={marker} size={6} /> : null}
              <Text numberOfLines={1} style={{ flex: 1, color: hovered ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.1 }}>
                {title}
              </Text>
              {collapsed && busy ? <PixelLoader color={c.accent} size={2} /> : null}
              {hovered ? (
                <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={12} color={c.foregroundMuted} />
              ) : collapsed || marker ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], opacity: 0.75 }}>{count}</Text>
              ) : null}
            </>
          );
        }}
      </Pressable>
      {collapsed ? null : <View style={{ gap: 1, marginTop: 2 }}>{children}</View>}
    </View>
  );
}

function ProjectGroup({
  group,
  c,
  fills,
  active,
  open,
  collapsed,
  toggle,
}: {
  group: { key: string; title?: string | null; items: readonly WorkspaceRef[] };
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  collapsed: boolean;
  toggle: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { filter, busy: busyGroups } = useContext(RosterContext);
  const busy = busyGroups.has(group.key);
  // The open workspace always shows, even past the fold; a filter searches the whole project.
  const shown = all || filter ? group.items : group.items.filter((r, i) => i < PROJECT_LIMIT || r.key === active?.key);
  const hidden = group.items.length - shown.length;
  return (
    <Group id={`p:${group.key}`} title={group.title ?? "No project"} count={group.items.length} c={c} collapsed={collapsed} toggle={toggle} busy={busy}>
      {shown.map((ref) => (
        <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} />
      ))}
      {hidden > 0 || all ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAll((v) => !v)}
          style={(s) => ({ height: 24, justifyContent: "center", paddingLeft: 44, opacity: (s as Hover).hovered ? 1 : 0.8 })}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{all ? "Show less" : `${hidden} older`}</Text>
        </Pressable>
      ) : null}
    </Group>
  );
}

export function FaroSidebarView({ theme, active, navigation }: PluginSidebarViewProps) {
  const c = theme.colors;
  const fills = fillsFor(c);
  useEffect(() => setRefOpener(navigation.openAgent), [navigation.openAgent]);
  const dockHost = useThisHost();
  const device = useSettings(faroDevice);
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const collapsedList = device.status === "ready" ? device.values.collapsed : [];
  const toggle = (id: string) => {
    if (device.status !== "ready") return;
    const set = new Set(device.values.collapsed);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    void device.save({ ...device.values, collapsed: [...set] }, device.revision).catch(() => undefined);
  };

  const topLevel = (ws: PluginWorkspaceSnapshot) => !ws.background && !ws.parentWorkspace;
  // Workspaces whose agent ended on a question count too; Paseo shows them as merely unread.
  // What needs you rises to the top; everything else keeps its place in its project.
  const { waiting } = useNeedsYou();

  // The filter matches a workspace's title, name or project, or its lead agent's title. It runs
  // here, before grouping, so groups with no match disappear and their counts are what is shown.
  const agentHits = useAgents({ where: (a) => !!filter && !a.background && !a.parentAgent && (a.title ?? "").toLowerCase().includes(filter), groupBy: (a) => a.workspace.key });
  const agentHitKeys = useMemo(() => new Set(agentHits.map((g) => String(g.key))), [agentHits]);
  const selfMatch = (ws: PluginWorkspaceSnapshot) =>
    agentHitKeys.has(ws.ref.key) || `${ws.title ?? ""} ${ws.name} ${ws.projectDisplayName}`.toLowerCase().includes(filter);
  const hitRefs = useWorkspaces({ where: (ws) => !!filter && !ws.background && selfMatch(ws) });
  const hits = useMemo(() => (filter ? new Set(hitRefs.map((r) => r.key)) : null), [filter, hitRefs]);
  // Parents of matching children stay, so the child has a row to hang from.
  const childHits = useWorkspaces({ where: (ws) => !!filter && !ws.background && !!ws.parentWorkspace && selfMatch(ws), groupBy: (ws) => ws.parentWorkspace!.key });
  const parentKeys = useMemo(() => new Set(childHits.map((g) => String(g.key))), [childHits]);
  const shows = (ws: PluginWorkspaceSnapshot) => !hits || hits.has(ws.ref.key) || parentKeys.has(ws.ref.key);

  const needs = useWorkspaces({ where: (ws) => !ws.background && waiting(ws) && shows(ws), orderBy: byRecency });
  const pinned = useWorkspaces({ where: (ws) => topLevel(ws) && !!ws.pinnedAt && !waiting(ws) && shows(ws), orderBy: byRecency });
  // Two checkouts of one repo read as one project.
  const projectOf = (ws: PluginWorkspaceSnapshot) => ({ key: `${ws.hostId}:${ws.projectDisplayName.trim().toLowerCase()}`, title: ws.projectDisplayName });
  const projects = useWorkspaces({
    where: (ws) => topLevel(ws) && !ws.pinnedAt && !waiting(ws) && shows(ws),
    orderBy: byRecency,
    groupBy: projectOf,
  });
  // One subscription for every project's "working" mark, not one per group.
  const busyGroups = useWorkspaces({ where: (ws) => topLevel(ws) && !ws.pinnedAt && !waiting(ws) && workspaceBucket(ws) === "running", groupBy: projectOf });
  const busy = useMemo(() => new Set(busyGroups.map((g) => String(g.key))), [busyGroups]);
  const open = (ref: WorkspaceRef) => navigation.openWorkspace(ref);

  // Read once here, handed to every row through context.
  const leadGroups = useAgents({ where: (a) => !a.background && !a.parentAgent, orderBy: byActivity, groupBy: (a) => a.workspace.key });
  const childGroups = useWorkspaces({ where: (w) => !w.background && !!w.parentWorkspace, orderBy: byRecency, groupBy: (w) => w.parentWorkspace!.key });
  const roster = useMemo<Roster>(
    () => ({
      leads: new Map(leadGroups.filter((g) => g.items[0]).map((g) => [g.key, g.items[0]!])),
      children: new Map(childGroups.map((g) => [g.key, g.items])),
      filter,
      hits,
      busy,
    }),
    [leadGroups, childGroups, filter, hits, busy],
  );
  const total = needs.length + pinned.length + projects.reduce((n, g) => n + g.items.length, 0);

  return (
    <RosterContext.Provider value={roster}>
    <View style={{ flex: 1 }}>
      {total > 8 || filter ? (
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 28, paddingHorizontal: 9, borderRadius: 9, backgroundColor: fills.hover }}>
            <Icon name="Search" size={12} color={c.foregroundMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Filter threads"
              placeholderTextColor={c.foregroundMuted}
              accessibilityLabel="Filter threads"
              onKeyPress={(e) => {
                if ((e.nativeEvent as { key: string }).key === "Escape") setQuery("");
              }}
              style={{ flex: 1, color: c.foreground, fontSize: 12, paddingVertical: 0, borderWidth: 0, outlineWidth: 0 }}
            />
            {query ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" onPress={() => setQuery("")}>
                <Icon name="X" size={12} color={c.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
        {needs.length > 0 ? (
          <Group id="needs" title="Needs you" marker={c.statusWarning} count={needs.length} c={c} collapsed={collapsedList.includes("needs")} toggle={toggle}>
            {needs.map((ref) => (
              <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />
            ))}
          </Group>
        ) : null}
        {pinned.length > 0 ? (
          <Group id="pinned" title="Pinned" count={pinned.length} c={c} collapsed={collapsedList.includes("pinned")} toggle={toggle}>
            {pinned.map((ref) => (
              <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} />
            ))}
          </Group>
        ) : null}
        {projects.map((group) => (
          <ProjectGroup
            key={group.key}
            group={group}
            c={c}
            fills={fills}
            active={active.workspace}
            open={open}
            collapsed={collapsedList.includes(`p:${group.key}`)}
            toggle={toggle}
          />
        ))}
      </ScrollView>
      {/* The sidebar spans hosts and has no host of its own; its RPCs go to the one it was loaded from. */}
      {dockHost ? <FleetDock c={c} hostId={dockHost} /> : null}
    </View>
    </RosterContext.Provider>
  );
}
