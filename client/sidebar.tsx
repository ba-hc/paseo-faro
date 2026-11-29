import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaces,
  type PluginSidebarItemProps,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { LABEL_ROLE, autoSweep, faroDevice, faroSettings, readScenery, readWallpaper, reportPresence, routeTask, wallpaperKey, type RoutePickOut } from "../shared/contracts";
import { MONO, R, SANS, agentBucket, ago, alpha, byActivity, isLight, isListed, isStepped, markFor, modelLabel, workspaceBucket, workspaceUnread, type Colors, type Hover } from "./tokens";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { readWaiting } from "../shared/waiting";
import { DiffStat, Enter, Hop, PixelLoader, Sigil, StatusSquare, edge, useArm, useEase } from "./ui";
import { FleetDock } from "./fleet";
import { bubbledPress, monogram, rowBucket, rowTitle } from "./logic";
import { quickStart, type ProjectTarget, type QuickWhere } from "./launch";
import { useT } from "./i18n";
import { ChimeWatcher } from "./chime";
import { openHomeOnProject, setCardsEnabled, setRefOpener, setThisHost, useCoarsePointer, useThisHost } from "./nav";
import { activeFaroTheme, applyAtmosphere, applyChrome, applyScenery, setTitleBadge, syncLook, watchPresence } from "./web";
import { Chevron, Collapse, useTooltip } from "./motion";
import { usePendingArchives } from "./pending";
import { EmptyState } from "./art";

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
  syncLook(theme.colors);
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

// ── Buttons inside pressable rows ─────────────────────────────────────────────────────────────

/**
 * When a button inside a row or a group header was last pressed. The row's own press that comes
 * with that same click is ignored, so "+" never also folds its project and Pin never also opens
 * the thread, whether or not the platform lets the press bubble. It is ignored once and only
 * within the same click: the next click is yours, even on the row just below.
 */
let innerPressAt = 0;
type PressEvent = { stopPropagation?: () => void } | undefined;
function inner(fn: () => void) {
  return (e?: PressEvent) => {
    e?.stopPropagation?.();
    innerPressAt = Date.now();
    fn();
  };
}
function outer(fn: () => void) {
  return () => {
    const bubbled = bubbledPress(Date.now(), innerPressAt);
    innerPressAt = 0;
    if (bubbled) return;
    fn();
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A small icon button for a row or a header, with a tooltip. */
function RowButton({ c, icon, label, onPress, tone, busy = false, dim = false }: { c: Colors; icon: string; label: string; onPress: () => void; tone?: string; busy?: boolean; dim?: boolean }) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, opacity", 120);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      disabled={busy}
      onPress={inner(onPress)}
      style={(s) => [
        {
          width: 22,
          height: 22,
          borderRadius: R.badge,
          alignItems: "center" as const,
          justifyContent: "center" as const,
          opacity: dim && !(s as Hover).hovered ? 0.45 : 1,
          backgroundColor: tone ? alpha(tone, 0.14) : (s as Hover).hovered ? alpha(c.foreground, 0.1) : "transparent",
        },
        ease,
      ]}
    >
      {busy ? <PixelLoader color={c.foregroundMuted} size={1.5} /> : <Icon name={icon} size={13} color={tone ?? c.foreground} />}
    </Pressable>
  );
}

/** A project's mark in its header: two letters on the project's own colour, the same on every device. */
function Monogram({ name }: { name: string }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  return (
    <View
      style={{
        width: 18,
        height: 18,
        borderRadius: isStepped() ? R.badge : 5,
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        ...(m.ring ? edge(`inset 0 0 0 1px ${m.ring}`) : null),
      }}
    >
      <Text style={{ color: m.fg, fontSize: 8.5, fontWeight: "700", letterSpacing: 0.3, fontFamily: SANS }}>{monogram(name)}</Text>
    </View>
  );
}

// ── Sidebar view: a crew roster ───────────────────────────────────────────────────────────────

type Fills = { selected: string; hover: string; edge: string | undefined };

function fillsFor(c: Colors): Fills {
  return isLight(c.surface0)
    ? { selected: "rgba(255, 255, 255, 0.78)", hover: "rgba(255, 255, 255, 0.42)", edge: "0 0 0 1px rgba(22, 26, 34, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04)" }
    : { selected: "rgba(255, 255, 255, 0.09)", hover: "rgba(255, 255, 255, 0.05)", edge: undefined };
}

/** `id` seeds the row's avatar, so a workspace wears the same colour as its lead agent's Mark. */
type Lead = { id: string | null; title: string | null; reason: string | null; question: string | null; asks: boolean; role: string | null; model: string | null };
const NO_LEAD: Lead = { id: null, title: null, reason: null, question: null, asks: false, role: null, model: null };
const sameLead = (a: Lead | null, b: Lead | null) =>
  a === b ||
  (!!a && !!b && a.id === b.id && a.title === b.title && a.reason === b.reason && a.question === b.question && a.asks === b.asks && a.role === b.role && a.model === b.model);

type RouteFn = (input: { text: string }) => Promise<{ kind: string; picks: RoutePickOut[]; blocked: string[] }>;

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
  /** Opens a workspace Faro just created, once it shows up in the window's state. */
  openWhenReady: (workspaceId: string) => void;
  /** Faro's router, for a thread started from the sidebar. */
  route: RouteFn;
};
const RosterContext = createContext<Roster>({
  leads: new Map(),
  children: new Map(),
  filter: "",
  hits: null,
  busy: new Set(),
  touch: false,
  openWhenReady: () => undefined,
  route: () => Promise.reject(new Error("No router.")),
});

/** Right edge of a row: a loader while working, a square when it needs you, a dot when unread. */
function RowStatus({ ws, c, asks }: { ws: PluginWorkspaceSnapshot; c: Colors; asks: boolean }) {
  const bucket = rowBucket(ws, asks);
  if (bucket === "running") return <PixelLoader color={c.accent} />;
  if (bucket === "needs") return <StatusSquare color={ws.indicator === "failed" ? c.statusDanger : c.statusWarning} />;
  if (workspaceUnread(ws)) return <View style={{ width: 6, height: 6, borderRadius: R.chip, backgroundColor: c.accent, marginRight: 1 }} />;
  return null;
}

/** On hover (or the selected row on touch): pin, a new worktree off this checkout, archive (two taps). */
function RowActions({ ws, c }: { ws: PluginWorkspaceSnapshot; c: Colors }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const arm = useArm(4_000);
  const [busy, setBusy] = useState<null | "pin" | "worktree" | "archive">(null);
  const run = (what: "pin" | "worktree" | "archive", job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    void job()
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const pinned = !!ws.pinnedAt;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 1, marginRight: -4 }}>
      <RowButton c={c} icon={pinned ? "PinOff" : "Pin"} label={pinned ? t("Unpin") : t("Pin")} busy={busy === "pin"} onPress={() => run("pin", () => paseo.workspaces.ref(ws.ref).setPinned(!pinned))} />
      {ws.projectKind === "git" ? (
        <RowButton
          c={c}
          icon="GitBranch"
          label={t("New worktree from here")}
          busy={busy === "worktree"}
          onPress={() =>
            run("worktree", async () => openWhenReady(await quickStart(paseo, route, { project: ws.project, projectId: ws.projectId, root: ws.directory, git: true }, "worktree", "")))
          }
        />
      ) : null}
      <RowButton
        c={c}
        icon="Archive"
        label={arm.armed ? t("Archive? Tap again") : t("Archive")}
        tone={arm.armed ? c.statusDanger : undefined}
        busy={busy === "archive"}
        onPress={() => {
          if (!arm.armed) return arm.arm();
          arm.disarm();
          run("archive", () => paseo.workspaces.ref(ws.ref).archive());
        }}
      />
    </View>
  );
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

/** Where a row's avatar starts: the row's 8 margin and 7 padding, then 18 per level. */
const glyphLeft = (depth: number) => 15 + depth * 18;
const glyphSize = (depth: number) => (depth > 0 ? 16 : 20);

/**
 * The tree line from a worktree up to the workspace it hangs from: a vertical down from the
 * parent's avatar (on through this row's own worktrees unless it is the last) and an elbow to it.
 */
function Guide({ c, depth, last, mid }: { c: Colors; depth: number; last: boolean; mid: number }) {
  const x = glyphLeft(depth - 1) + glyphSize(depth - 1) / 2;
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
        role: a.labels?.[LABEL_ROLE] ?? null,
        model: a.provider ? modelLabel(a.provider, a.model) : null,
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
  const title = rowTitle(ws, lead.title);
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
  // The open thread and the ones working say what runs them and how much they changed.
  const diff = ws.diffStat && (ws.diffStat.additions || ws.diffStat.deletions) ? ws.diffStat : null;
  const detail = !inbox && (selected || bucket === "running") && !!(lead.model || diff);
  const height = inbox ? 44 : detail ? 40 : small ? 28 : 32;
  const role = lead.role ?? (ws.kind === "worktree" ? "worktree" : null);
  const when = ago(recency(ws));
  return (
    <View>
      {small ? <Guide c={c} depth={depth} last={last} mid={height / 2} /> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${state}`}
        accessibilityState={{ selected }}
        onPress={outer(() => open(reference))}
        style={(s) => [{
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 9,
          minHeight: height,
          paddingVertical: inbox || detail ? 5 : 0,
          paddingLeft: 7 + depth * 18,
          paddingRight: 10,
          marginHorizontal: 8,
          borderRadius: R.control,
          backgroundColor: selected ? fills.selected : (s as Hover).hovered ? fills.hover : "transparent",
          ...(selected && fills.edge ? edge(fills.edge) : {}),
        }, ease]}
      >
        {(s) => {
          const hovered = !!(s as Hover).hovered;
          const actions = !inbox && (hovered || (roster.touch && selected));
          return (
            <>
              <Hop when={bucket === "needs"}>
                {/* Seeded like the lead agent's Mark elsewhere, so one thread keeps one colour. */}
                <Sigil seed={lead.id ?? reference.key} size={glyphSize(depth)} role={role} dim={quiet && small} />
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
                ) : detail ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
                    {lead.model ? (
                      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
                        {lead.model}
                      </Text>
                    ) : null}
                    {diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={10} /> : null}
                    {when ? <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"], fontFamily: MONO, opacity: 0.8 }}>{when}</Text> : null}
                  </View>
                ) : null}
              </View>
              {actions ? <RowActions ws={ws} c={c} /> : <RowStatus ws={ws} c={c} asks={lead.asks} />}
            </>
          );
        }}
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
  lead,
  busy = false,
  onAdd,
  addLabel,
  adding = false,
  above,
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
  /** A project's monogram before the title: a project header, not a section label. */
  lead?: ReactNode;
  /** Something inside is working: a loader shows while the group is folded. */
  busy?: boolean;
  /** A "+" on the header, always there (faint until hover): a new thread in this project. */
  onAdd?: () => void;
  addLabel?: string;
  /** The "+" composer is open: the button shows it. */
  adding?: boolean;
  /** Between the header and the rows, shown even while folded (the "+" composer). */
  above?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const fade = useEase("opacity", 120);
  const project = !!lead;
  return (
    <View style={{ marginTop: project ? 10 : 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${count}. ${collapsed ? t("Expand") : t("Collapse")}`}
        accessibilityState={{ expanded: !collapsed }}
        onPress={outer(() => toggle(id))}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          height: project ? 28 : 24,
          marginHorizontal: project ? 8 : 0,
          paddingLeft: project ? 7 : 16,
          paddingRight: onAdd ? (project ? 4 : 10) : 16,
          borderRadius: R.control,
          backgroundColor: project && (s as Hover).hovered ? alpha(c.foreground, 0.04) : "transparent",
        })}
      >
        {(s) => {
          const hovered = !!(s as Hover).hovered;
          return (
            <>
              {lead ?? (marker ? <StatusSquare color={marker} size={6} /> : null)}
              <Text
                numberOfLines={1}
                style={
                  project
                    ? { flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1, opacity: hovered ? 1 : 0.88, fontFamily: SANS }
                    : { flex: 1, color: hovered ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.1, fontFamily: SANS }
                }
              >
                {title}
              </Text>
              {busy ? <PixelLoader color={c.accent} size={2} /> : null}
              {/* The count and the chevron share one slot and trade places by fading, so hover never moves the title. */}
              <View style={{ minWidth: 14, height: 16, alignItems: "center", justifyContent: "center" }}>
                <Text style={[{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], opacity: hovered ? 0 : 0.75, fontFamily: MONO }, fade]}>{count}</Text>
                <View pointerEvents="none" style={[{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center", opacity: hovered ? 1 : 0 }, fade]}>
                  <Chevron open={!collapsed} from={-90} to={0} size={12} color={c.foregroundMuted} />
                </View>
              </View>
              {onAdd ? (
                <RowButton c={c} icon={adding ? "X" : "Plus"} label={adding ? t("Close") : (addLabel ?? t("New chat"))} onPress={onAdd} dim={!adding && !hovered} tone={adding ? c.accent : undefined} />
              ) : null}
            </>
          );
        }}
      </Pressable>
      {above}
      <Collapse open={!collapsed}>
        <View style={{ gap: 1, marginTop: 2 }}>{children}</View>
      </Collapse>
    </View>
  );
}

const sameTarget = (a: ProjectTarget | null, b: ProjectTarget | null) =>
  a === b || (!!a && !!b && a.projectId === b.projectId && a.root === b.root && a.git === b.git && a.project?.key === b.project?.key);

/**
 * The "+" on a project: one line, right under its header. Enter starts it in the project's folder,
 * routed by Faro; empty, it opens a blank chat there. A worktree, or Home's Arena, from the icons.
 */
function QuickComposer({ c, target, title, onClose }: { c: Colors; target: ProjectTarget; title: string; onClose: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<QuickWhere | null>(null);
  const start = (where: QuickWhere) => {
    if (busy) return;
    setBusy(where);
    quickStart(paseo, route, target, where, text)
      .then((id) => {
        openWhenReady(id);
        setText("");
        onClose();
      })
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const arena = () => {
    openHomeOnProject(target.projectId, { mode: "swarm", prompt: text.trim() || undefined });
    onClose();
  };
  const typed = !!text.trim();
  return (
    <Enter>
      <View
        style={{
          marginHorizontal: 10,
          marginTop: 4,
          marginBottom: 4,
          paddingLeft: 10,
          paddingRight: 4,
          paddingTop: 5,
          paddingBottom: 4,
          gap: 3,
          borderRadius: R.control,
          backgroundColor: alpha(c.foreground, 0.05),
          ...edge(`inset 0 0 0 1px ${alpha(c.accent, 0.4)}`),
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            autoFocus
            value={text}
            editable={!busy}
            onChangeText={setText}
            placeholder={t("New thread in {project}…", { project: title })}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("New thread in {project}…", { project: title })}
            onSubmitEditing={() => start("chat")}
            onKeyPress={(e) => {
              if ((e.nativeEvent as { key: string }).key === "Escape") onClose();
            }}
            style={{ flex: 1, color: c.foreground, fontSize: 12.5, paddingVertical: 3, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
          />
          {busy ? <PixelLoader color={c.accent} size={2} /> : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
            {typed ? t("Enter starts it, routed by Faro") : t("Enter opens an empty chat")}
          </Text>
          <RowButton c={c} icon="MessageSquarePlus" label={t("Chat in the repo")} busy={busy === "chat"} onPress={() => start("chat")} />
          {target.git ? <RowButton c={c} icon="GitBranch" label={t("On a new worktree")} busy={busy === "worktree"} onPress={() => start("worktree")} /> : null}
          {target.git && target.projectId ? <RowButton c={c} icon="Swords" label={t("Arena, in Home")} onPress={arena} /> : null}
        </View>
      </View>
    </Enter>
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
  const [composing, setComposing] = useState(false);
  const { filter, busy: busyGroups } = useContext(RosterContext);
  const busy = busyGroups.has(group.key);
  // Two checkouts of one repo share a group; "+" starts in the most recent one's project. A plain
  // folder with no project record still has a root to start in.
  const target = useWorkspace(
    group.items[0] ?? "",
    (ws): ProjectTarget => ({ project: ws.project ?? null, projectId: ws.projectId ?? "", root: ws.projectRootPath || ws.directory, git: ws.projectKind === "git" }),
    sameTarget,
  );
  // The open workspace always shows, even past the fold; a filter searches the whole project.
  const shown = all || filter ? group.items : group.items.filter((r, i) => i < PROJECT_LIMIT || r.key === active?.key);
  const hidden = group.items.length - shown.length;
  const title = group.title ?? t("No project");
  return (
    <Group
      id={`p:${group.key}`}
      title={title}
      lead={<Monogram name={title} />}
      count={group.items.length}
      c={c}
      collapsed={collapsed}
      toggle={toggle}
      busy={busy}
      onAdd={target?.root ? () => setComposing((v) => !v) : undefined}
      adding={composing}
      addLabel={t("New thread in {project}", { project: title })}
      above={
        <Collapse open={composing && !!target}>
          {composing && target ? <QuickComposer c={c} target={target} title={title} onClose={() => setComposing(false)} /> : null}
        </Collapse>
      }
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

  // A thread started from a "+" opens once its workspace reaches this window's state.
  const route = useRpc(routeTask) as RouteFn;
  const [opening, setOpening] = useState<string | null>(null);
  const openWhenReady = useCallback((id: string) => setOpening(id), []);
  const arrived = useWorkspaces({ where: (ws) => !!opening && ws.id === opening })[0] ?? null;
  useEffect(() => {
    if (!opening || !arrived) return;
    navigation.openWorkspace(arrived);
    setOpening(null);
  }, [opening, arrived, navigation]);
  // Gives up after 15 s, counted from the request: a workspace that turns up later stays where it is.
  useEffect(() => {
    if (!opening) return;
    const id = setTimeout(() => setOpening((v) => (v === opening ? null : v)), 15_000);
    return () => clearTimeout(id);
  }, [opening]);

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
      openWhenReady,
      route,
    }),
    [leadGroups, childGroups, filter, hits, busy, touch, openWhenReady, route],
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
          <EmptyState c={c} art="compass" compact title={t("No matching threads")} action={{ label: t("Clear filter"), icon: "X", onPress: () => setQuery("") }} />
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
