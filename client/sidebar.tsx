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
import { MONO, R, SANS, agentBucket, ago, alpha, byActivity, isLight, isListed, workspaceBucket, workspaceUnread, type Colors, type Hover } from "./tokens";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { readWaiting } from "../shared/waiting";
import { DiffStat, Glyph, Hop, PixelLoader, StatusSquare, edge, useEase } from "./ui";
import { FleetDock } from "./fleet";
import { rowBucket } from "./logic";
import { useT } from "./i18n";
import { ChimeWatcher } from "./chime";
import { openHomeOnProject, setCardsEnabled, setRefOpener, setThisHost, useCoarsePointer, useThisHost } from "./nav";
import { activeFaroTheme, applyAtmosphere, applyChrome, applyScenery, setTitleBadge, watchPresence } from "./web";
import { Chevron, Collapse, useTooltip } from "./motion";
import { usePendingArchives } from "./pending";

const recency = (ws: PluginWorkspaceSnapshot) => ws.lastPromptAt ?? ws.statusEnteredAt ?? ws.createdAt ?? "";
const byRecency = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => recency(b).localeCompare(recency(a));
const PROJECT_LIMIT = 5;

// ── Header items: Home and Mission Control ───────────────────────────────────────────────────

/**
 * "Home" in the sidebar. It stays mounted while the app is open, so it also owns the
 * background effects: the painting under glass, chat styling, grain and the auto-archive sweep.
 */
export function HomeItem({ currentScreen, openScreen, theme, host }: PluginSidebarItemProps) {
  const t = useT();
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

  // Home's row is always mounted, so it also carries the optional chime.
  return (
    <>
      <ChimeWatcher />
      <SidebarRow icon="Sparkle" label={t("Home")} active={currentScreen?.screenId === "home"} onPress={() => openScreen({ screenId: "home" })} />
    </>
  );
}

/**
 * What needs you, by workspace: Paseo's own "needs" state, plus workspaces whose agent ended its
 * turn on a question. The sidebar's "Needs you", the tab title and Home's chip all count this.
 */
export function useNeedsYou(): { refs: readonly WorkspaceRef[]; waiting: (ws: PluginWorkspaceSnapshot) => boolean } {
  const askingGroups = useAgents({ where: (a) => isListed(a) && !a.parentAgent && waitsOnAnswer(a), groupBy: (a) => a.workspace.key });
  const asking = useMemo(() => new Set(askingGroups.map((g) => g.key)), [askingGroups]);
  // A workspace whose agents were all just archived in Mission Control (Undo still open) stops
  // counting now, not when the archive lands five seconds later.
  const pendingIds = usePendingArchives();
  const leadGroups = useAgents({ where: (a) => isListed(a) && !a.parentAgent, groupBy: (a) => a.workspace.key });
  const archiving = useMemo(
    () => (pendingIds.size ? new Set(leadGroups.filter((g) => g.items.length > 0 && g.items.every((ref) => pendingIds.has(ref.id))).map((g) => g.key)) : null),
    [pendingIds, leadGroups],
  );
  const waiting = (ws: PluginWorkspaceSnapshot) => !archiving?.has(ws.ref.key) && (workspaceBucket(ws) === "needs" || asking.has(ws.ref.key));
  const all = useWorkspaces({ where: (ws) => !ws.background && (workspaceBucket(ws) === "needs" || asking.has(ws.ref.key)), orderBy: byRecency });
  const refs = useMemo(() => (archiving ? all.filter((ref) => !archiving.has(ref.key)) : all), [all, archiving]);
  return { refs, waiting };
}

/** The "+" on a project's header: a new chat there, with a tooltip on hover. */
function AddButton({ c, label, onPress, strong }: { c: Colors; label: string; onPress: () => void; strong: boolean }) {
  const tip = useTooltip(c, label);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={(st) => ({
        width: 20,
        height: 20,
        borderRadius: R.badge,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.1) : "transparent",
      })}
    >
      <Icon name="Plus" size={13} color={strong ? c.foreground : c.foregroundMuted} />
    </Pressable>
  );
}

export function MissionItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const t = useT();
  const pending = useNeedsYou().refs.length;
  const running = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  useEffect(() => setTitleBadge(pending), [pending]);
  const c = theme.colors;
  return (
    <SidebarRow
      icon="LayoutGrid"
      label={t("Mission Control")}
      active={currentScreen?.screenId === "mission"}
      onPress={() => openScreen({ screenId: "mission" })}
      trailing={
        pending + running > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 10 }}>
            {running > 0 ? <PixelLoader color={c.accent} size={2.5} /> : null}
            {pending > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusSquare color={c.statusWarning} size={6} />
                <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: MONO }}>{pending}</Text>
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

/** `id` seeds the row's Glyph, so a workspace wears the same colour as its lead agent's Mark. */
type Lead = { id: string | null; title: string | null; reason: string | null; question: string | null; asks: boolean };
const NO_LEAD: Lead = { id: null, title: null, reason: null, question: null, asks: false };
const sameLead = (a: Lead | null, b: Lead | null) =>
  a === b || (!!a && !!b && a.id === b.id && a.title === b.title && a.reason === b.reason && a.question === b.question && a.asks === b.asks);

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
  /** No reliable hover (touch, native): hover-only controls stay visible. */
  touch: boolean;
};
const RosterContext = createContext<Roster>({ leads: new Map(), children: new Map(), filter: "", hits: null, busy: new Set(), touch: false });

/** Right edge of a row: a loader while working, a square when it needs you, a dot when unread. */
function RowStatus({ ws, c, hovered, asks }: { ws: PluginWorkspaceSnapshot; c: Colors; hovered: boolean; asks: boolean }) {
  const bucket = rowBucket(ws, asks);
  if (bucket === "running") return <PixelLoader color={c.accent} />;
  if (bucket === "needs") return <StatusSquare color={ws.indicator === "failed" ? c.statusDanger : c.statusWarning} />;
  if (hovered) {
    if (ws.diffStat && (ws.diffStat.additions || ws.diffStat.deletions)) return <DiffStat c={c} add={ws.diffStat.additions} del={ws.diffStat.deletions} size={10.5} />;
    return <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{ago(recency(ws))}</Text>;
  }
  if (workspaceUnread(ws)) return <View style={{ width: 6, height: 6, borderRadius: R.chip, backgroundColor: c.accent, marginRight: 1 }} />;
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
  /** The last of its parent's worktrees: its guide line stops at its own row. */
  last?: boolean;
};

/** Where a row's Glyph starts: the row's 8 margin and 7 padding, then 18 per level. */
const glyphLeft = (depth: number) => 15 + depth * 18;
const glyphSize = (depth: number) => (depth > 0 ? 16 : 20);

/**
 * The tree line from a worktree up to the workspace it hangs from: a vertical down from the
 * parent's Glyph (on through this row's own worktrees unless it is the last) and an elbow to it.
 */
function Guide({ c, depth, last }: { c: Colors; depth: number; last: boolean }) {
  const x = glyphLeft(depth - 1) + glyphSize(depth - 1) / 2;
  const mid = 14; // half a worktree row (minHeight 28)
  // A notch stronger than a hairline: it has to read against the sidebar's glass at 1 px.
  const ink = alpha(c.foreground, 0.14);
  return (
    <>
      <View pointerEvents="none" style={{ position: "absolute", left: x, top: -5, width: 1, ...(last ? { height: mid + 5 } : { bottom: 0 }), backgroundColor: ink }} />
      <View pointerEvents="none" style={{ position: "absolute", left: x, top: mid, width: glyphLeft(depth) - 3 - x, height: 1, backgroundColor: ink }} />
    </>
  );
}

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
        id: a.id,
        title: a.title?.trim() || null,
        reason: a.status === "error" ? "error" : readWaiting(a.metadata)?.kind ?? a.attentionReason ?? null,
        question: readRecap(a.metadata)?.question ?? null,
        asks: waitsOnAnswer(a),
      }),
      sameLead,
    ) ?? NO_LEAD;
  return <RowView {...props} lead={lead} />;
}

function RowView({ reference, c, fills, active, open, depth = 0, inbox = false, last = false, lead }: RowProps & { lead: Lead }) {
  const t = useT();
  const ws = useWorkspace(reference);
  const roster = useContext(RosterContext);
  const children = roster.children.get(reference.key) ?? [];
  const ease = useEase("background-color, box-shadow", 140);
  if (!ws) return null;
  // Top-level rows are filtered by the view. A child shows when it matches or its parent does, so
  // a matching worktree keeps its parent row (as context) without dragging in its siblings.
  if (roster.hits && depth > 0 && !roster.hits.has(reference.key) && !(ws.parentWorkspace && roster.hits.has(ws.parentWorkspace.key))) return null;
  // The same rule from the parent's side, so the guide line knows which visible child is last.
  const kids = roster.hits && !roster.hits.has(reference.key) ? children.filter((k) => roster.hits!.has(k.key)) : children;
  const selected = active?.key === reference.key;
  const title = ws.title?.trim() || (isGeneric(ws) && lead.title) || ws.name;
  const bucket = rowBucket(ws, lead.asks);
  const unread = workspaceUnread(ws);
  const quiet = bucket === "rest" && !unread && !selected;
  const failed = ws.indicator === "failed" || lead.reason === "error";
  const waitingOn = failed
    ? t("Failed")
    : lead.reason === "plan"
      ? t("Wants plan approval")
      : lead.reason === "question"
        ? t("Has a question")
        : lead.reason === "permission"
          ? t("Wants permission")
          : lead.question || (lead.asks ? t("Asks you to choose") : t("Waiting for you"));
  const state = bucket === "running" ? t("working") : bucket === "needs" ? (failed ? t("failed") : t("needs you")) : unread ? t("unread") : t("idle");
  const small = depth > 0;
  return (
    <View>
      {small ? <Guide c={c} depth={depth} last={last} /> : null}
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
          borderRadius: R.control,
          backgroundColor: selected ? fills.selected : (s as Hover).hovered ? fills.hover : "transparent",
          ...(selected && fills.edge ? edge(fills.edge) : {}),
        }, ease]}
      >
        {(s) => (
          <>
            <Hop when={bucket === "needs"}>
              {/* Seeded like the lead agent's Mark elsewhere, so one thread keeps one colour. */}
              <Glyph seed={lead.id ?? reference.key} size={glyphSize(depth)} dim={quiet && small} />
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
                  fontFamily: SANS,
                }}
              >
                {title}
              </Text>
              {inbox ? (
                <Text numberOfLines={1} style={{ color: failed ? c.statusDanger : c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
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
        : kids.map((child, i) => (
            <WorkspaceRow key={child.key} reference={child} c={c} fills={fills} active={active} open={open} depth={depth + 1} last={i === kids.length - 1} />
          ))}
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
  onAdd,
  addLabel,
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
  /** A "+" on the header (on hover; always on touch), e.g. a new chat in this project. */
  onAdd?: () => void;
  addLabel?: string;
  children: ReactNode;
}) {
  const t = useT();
  const { touch } = useContext(RosterContext);
  const fade = useEase("opacity", 120);
  return (
    <View style={{ marginTop: 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${count}. ${collapsed ? t("Expand") : t("Collapse")}`}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => toggle(id)}
        style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 24, paddingLeft: 16, paddingRight: onAdd ? 10 : 16 }}
      >
        {(s) => {
          const hovered = !!(s as Hover).hovered;
          return (
            <>
              {marker ? <StatusSquare color={marker} size={6} /> : null}
              <Text numberOfLines={1} style={{ flex: 1, color: hovered ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.1, fontFamily: SANS }}>
                {title}
              </Text>
              {collapsed && busy ? <PixelLoader color={c.accent} size={2} /> : null}
              {/* The count and the chevron share one slot and trade places by fading, so hover never moves the title. */}
              <View style={{ minWidth: 12, height: 16, alignItems: "center", justifyContent: "center" }}>
                {collapsed || marker ? (
                  <Text style={[{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], opacity: hovered ? 0 : 0.75, fontFamily: MONO }, fade]}>{count}</Text>
                ) : null}
                <View pointerEvents="none" style={[{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center", opacity: hovered ? 1 : 0 }, fade]}>
                  <Chevron open={!collapsed} from={-90} to={0} size={12} color={c.foregroundMuted} />
                </View>
              </View>
              {onAdd && (hovered || touch) ? (
                <AddButton c={c} label={addLabel ?? t("New chat")} onPress={onAdd} strong={hovered} />
              ) : onAdd ? (
                // Holds the button's place, so the count doesn't shift when it appears.
                <View style={{ width: 20 }} />
              ) : null}
            </>
          );
        }}
      </Pressable>
      <Collapse open={!collapsed}>
        <View style={{ gap: 1, marginTop: 2 }}>{children}</View>
      </Collapse>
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
  const t = useT();
  const [all, setAll] = useState(false);
  const { filter, busy: busyGroups } = useContext(RosterContext);
  const busy = busyGroups.has(group.key);
  // Two checkouts of one repo share a group; "+" starts in the most recent one's project.
  const projectId = useWorkspace(group.items[0] ?? "", (ws) => ws.projectId);
  // The open workspace always shows, even past the fold; a filter searches the whole project.
  const shown = all || filter ? group.items : group.items.filter((r, i) => i < PROJECT_LIMIT || r.key === active?.key);
  const hidden = group.items.length - shown.length;
  const title = group.title ?? t("No project");
  return (
    <Group
      id={`p:${group.key}`}
      title={title}
      count={group.items.length}
      c={c}
      collapsed={collapsed}
      toggle={toggle}
      busy={busy}
      onAdd={projectId ? () => openHomeOnProject(projectId) : undefined}
      addLabel={t("New chat in {project}", { project: title })}
    >
      {shown.map((ref) => (
        <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} />
      ))}
      {hidden > 0 || all ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAll((v) => !v)}
          style={(s) => ({ height: 24, justifyContent: "center", paddingLeft: 44, opacity: (s as Hover).hovered ? 1 : 0.8 })}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{all ? t("Show less") : t("{n} older", { n: hidden })}</Text>
        </Pressable>
      ) : null}
    </Group>
  );
}

export function FaroSidebarView({ theme, active, navigation }: PluginSidebarViewProps) {
  const t = useT();
  const c = theme.colors;
  const touch = useCoarsePointer();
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
      touch,
    }),
    [leadGroups, childGroups, filter, hits, busy, touch],
  );
  const total = needs.length + pinned.length + projects.reduce((n, g) => n + g.items.length, 0);
  // While filtering, folded groups open so their matches show; the fold itself isn't changed.
  const folded = (id: string) => !filter && collapsedList.includes(id);

  return (
    <RosterContext.Provider value={roster}>
    <View style={{ flex: 1 }}>
      {total > 8 || filter ? (
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 28, paddingHorizontal: 9, borderRadius: R.control, backgroundColor: fills.hover }}>
            <Icon name="Search" size={12} color={c.foregroundMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t("Filter threads")}
              placeholderTextColor={c.foregroundMuted}
              accessibilityLabel={t("Filter threads")}
              onKeyPress={(e) => {
                if ((e.nativeEvent as { key: string }).key === "Escape") setQuery("");
              }}
              style={{ flex: 1, color: c.foreground, fontSize: 12, paddingVertical: 0, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
            />
            {query ? (
              <Pressable accessibilityRole="button" accessibilityLabel={t("Clear filter")} onPress={() => setQuery("")}>
                <Icon name="X" size={12} color={c.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
        {filter && total === 0 ? (
          <View style={{ alignItems: "center", gap: 6, paddingTop: 22, paddingHorizontal: 16 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{t("No matching threads")}</Text>
            <Pressable accessibilityRole="button" onPress={() => setQuery("")}>
              {(s) => (
                <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Clear filter")}</Text>
              )}
            </Pressable>
          </View>
        ) : null}
        {needs.length > 0 ? (
          <Group id="needs" title={t("Needs you")} marker={c.statusWarning} count={needs.length} c={c} collapsed={folded("needs")} toggle={toggle}>
            {needs.map((ref) => (
              <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />
            ))}
          </Group>
        ) : null}
        {pinned.length > 0 ? (
          <Group id="pinned" title={t("Pinned")} count={pinned.length} c={c} collapsed={folded("pinned")} toggle={toggle}>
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
            collapsed={folded(`p:${group.key}`)}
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
