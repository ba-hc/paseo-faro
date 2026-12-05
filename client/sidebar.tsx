/**
 * The Faro sidebar: what needs you on top, then each project with its latest threads, pinned projects
 * first. A thread that needs you is listed once, on top, not again under its project. Built only from
 * the app's live client state (no RPC, no polling), so it never waits on the daemon. Quiet by design:
 * a thread's state is worked out from its agents (lifecycle.ts): a dot only while it needs you, works
 * or failed, a bold title while unread, a muted one once settled. Actions that appear on hover stay
 * visible where nothing can hover (touch).
 */
import {
  useAgent,
  useHosts,
  useProject,
  useProjects,
  useWorkspace,
  useWorkspaces,
  type PluginSidebarItemProps,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { WAITING_LABEL } from "../shared/waiting";
import { openScreen, useNow, usePageShown } from "./data";
import { ago, t } from "./i18n";
import { Btn, Dot, Ico, Label, T, canHover, useFocusWithin, useHoverIntent, type C } from "./kit";
import { activityOf, seen, type Phase } from "./lifecycle";
import { ArchivedRow, PressRow, freshThread, tnum, useThread, useUndoArchive } from "./thread-ui";

/** Threads a project lists before "Show N more": the latest few, so the list stays a glance. */
const PER_PROJECT = 3;

const activity = (w: PluginWorkspaceSnapshot) => Date.parse(w.statusEnteredAt ?? w.lastPromptAt ?? w.createdAt ?? "") || 0;
/** When you last asked it something: what orders a project's threads, so a thread starting or finishing work never moves its row. */
const recency = (w: PluginWorkspaceSnapshot) => Date.parse(w.lastPromptAt ?? w.createdAt ?? w.statusEnteredAt ?? "") || 0;
const visible = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
const byActivity = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => activity(b) - activity(a);
const byRecency = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => recency(b) - recency(a);
const needsYou = (w: PluginWorkspaceSnapshot) => visible(w) && (w.indicator === "needs_input" || w.indicator === "failed");
const groupByProject = (w: PluginWorkspaceSnapshot) => ({ key: w.project.key, title: w.projectDisplayName });

// ── Collapsed and pinned projects, kept on this device ────────────────────────────────────────

/** A set of project keys in this device's storage: one read, then memory; every change written back. */
function deviceSet(storageKey: string) {
  let set: Set<string> | null = null;
  const listeners = new Set<() => void>();
  const get = (): Set<string> => {
    if (set) return set;
    try {
      set = new Set(JSON.parse((globalThis as { localStorage?: Storage }).localStorage?.getItem(storageKey) ?? "[]") as string[]);
    } catch {
      set = new Set();
    }
    return set;
  };
  const toggle = (key: string): void => {
    const next = new Set(get());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    set = next;
    try {
      (globalThis as { localStorage?: Storage }).localStorage?.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      // Memory only.
    }
    for (const l of listeners) l();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  };
  const use = (): Set<string> => useSyncExternalStore(subscribe, get, get);
  return { toggle, use };
}

const folds = deviceSet("faro.sidebar.folded.v2");
/** Pinned projects stay in Projects even when idle, and sort first. */
const pins = deviceSet("faro.sidebar.pinned.v1");

// ── Header items (shown above any sidebar view) ───────────────────────────────────────────────

/** The host the header items (and so Faro's screens) are on; the sidebar view itself is not told. */
let activeHost: string | null = null;

/** New thread in a project: Faro's screen on the active host, else Paseo's own project page on the project's host. */
function newThreadIn(projectId: string, hostId: string, ref: ProjectRef | null, openProject: (ref: ProjectRef) => void): void {
  if (!ref || !activeHost || hostId === activeHost) openScreen("new", { project: projectId, host: hostId });
  else openProject(ref);
}

export function NewThreadItem({ host, currentScreen }: PluginSidebarItemProps) {
  activeHost = host.id;
  return <SidebarRow id="faro-new" icon="SquarePen" label={t("New thread")} active={currentScreen?.screenId === "new"} onPress={() => openScreen("new")} />;
}

export function HomeItem({ theme, host, currentScreen }: PluginSidebarItemProps) {
  activeHost = host.id;
  const c = theme.colors;
  const waiting = useWorkspaces({ where: needsYou });
  return (
    <SidebarRow
      id="faro-home"
      icon="House"
      label={t("Home")}
      active={currentScreen?.screenId === "home" || currentScreen?.screenId === "mission"}
      onPress={() => openScreen("home")}
      trailing={waiting.length ? <Count c={c} n={waiting.length} /> : undefined}
    />
  );
}

function Count({ c, n }: { c: C; n: number }) {
  return (
    <View style={{ minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }}>
      <T c={c} size="tiny" weight="600" color={c.accentForeground} style={tnum}>
        {String(n)}
      </T>
    </View>
  );
}

// ── The view ──────────────────────────────────────────────────────────────────────────────────

export function FaroSidebar(props: PluginSidebarViewProps) {
  const c = props.theme.colors;
  const needs = useWorkspaces({ where: needsYou, orderBy: byActivity });
  // By key: a workspace id is only unique on its host.
  const activeKey = props.active.workspace?.key ?? null;
  // Projects lists only what is current: a project whose threads all settled over 48 hours ago joins More projects.
  // A thread on top under Needs you is not listed again under its project.
  const fresh = useWorkspaces({ where: (w) => visible(w) && !needsYou(w) && (freshThread(w, Date.now()) || w.ref.key === activeKey), orderBy: byRecency, groupBy: groupByProject });
  // A project whose only current thread waits on you is still current: it does not drop to More projects.
  const waitingIn = useWorkspaces({ where: needsYou, groupBy: groupByProject });
  const pinned = pins.use();
  const groups = [...fresh.filter((g) => pinned.has(g.key)), ...fresh.filter((g) => !pinned.has(g.key))];
  const active = new Set([...fresh.map((g) => g.key), ...waitingIn.map((g) => g.key)]);
  // Pinned projects with nothing current stay in Projects, as a row you can open.
  const pinnedIdle = useProjects({ where: (p) => pinned.has(p.ref.key) && !active.has(p.ref.key), orderBy: "displayName" });
  const idle = useProjects({ where: (p) => !active.has(p.ref.key) && !pinned.has(p.ref.key), orderBy: "displayName" });
  const [moreOpen, setMoreOpen] = useState(false);
  const multiHost = useHosts().filter((h) => h.status === "online").length > 1;

  // The agent open in the app is read: whatever it finishes while you watch is never Unread. A turn still
  // running is not marked, so the finish that ends it is what gets recorded. Not while the window is hidden
  // or behind another: it is marked when you come back to it.
  const shown = usePageShown();
  const openAgent = props.active.agent;
  const openState = useAgent(openAgent ?? "", (a) => ({ at: activityOf(a), live: a.status === "running" || a.status === "initializing" }), shallowEq);
  useEffect(() => {
    if (shown && openAgent && openState && !openState.live) seen.mark(openAgent.key, openState.at);
  }, [openAgent?.key, openState?.at, openState?.live, shown]);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 6, paddingBottom: 16 }}>
      {needs.length ? (
        <>
          <Label c={c} count={needs.length}>
            {t("Needs you")}
          </Label>
          {needs.map((ref) => (
            <ThreadRow key={ref.key} c={c} wsRef={ref} active={ref.key === activeKey} open={() => props.navigation.openWorkspace(ref)} showProject />
          ))}
        </>
      ) : null}

      <Label c={c} trailing={<Btn c={c} icon="Plus" compact title={t("Add project")} onPress={() => openScreen("project")} />}>
        {t("Projects")}
      </Label>
      {groups.map((g) => {
        const first = g.items[0];
        return first ? <ProjectBlock key={g.key} c={c} groupKey={g.key} items={g.items} activeKey={activeKey} multiHost={multiHost} pinned={pinned.has(g.key)} openWorkspace={props.navigation.openWorkspace} openProject={props.navigation.openProject} /> : null;
      })}
      {pinnedIdle.map((ref) => (
        <IdleProject key={ref.key} c={c} projectRef={ref} multiHost={multiHost} pinned activeKey={activeKey} openWorkspace={props.navigation.openWorkspace} openProject={props.navigation.openProject} />
      ))}
      {!groups.length && !pinnedIdle.length ? (
        <PressRow c={c} onPress={() => openScreen("project")} label={t("Add project")}>
          <Ico name="FolderPlus" color={c.foregroundMuted} />
          <T c={c} muted>
            {t("Add project")}
          </T>
        </PressRow>
      ) : null}

      {idle.length ? (
        <>
          <PressRow c={c} onPress={() => setMoreOpen((v) => !v)} expanded={moreOpen} label={`${t("More projects")} ${idle.length}`} style={{ marginTop: 4 }}>
            <Ico name={moreOpen ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />
            <T c={c} size="small" muted style={tnum}>
              {`${t("More projects")}  ${idle.length}`}
            </T>
          </PressRow>
          {moreOpen ? idle.map((ref) => <IdleProject key={ref.key} c={c} projectRef={ref} multiHost={multiHost} pinned={false} activeKey={activeKey} openWorkspace={props.navigation.openWorkspace} openProject={props.navigation.openProject} />) : null}
        </>
      ) : null}
    </ScrollView>
  );
}

function ProjectBlock({
  c,
  groupKey,
  items,
  activeKey,
  multiHost,
  pinned,
  openWorkspace,
  openProject,
}: {
  c: C;
  groupKey: string;
  items: readonly WorkspaceRef[];
  openProject: (ref: ProjectRef) => void;
  activeKey: string | null;
  multiHost: boolean;
  pinned: boolean;
  openWorkspace: (ref: WorkspaceRef) => void;
}) {
  const head = useWorkspace(items[0]!, (w) => ({ name: w.projectDisplayName, projectId: w.projectId, hostId: w.hostId, ref: w.project as ProjectRef | null }), shallowEq);
  const isFolded = folds.use().has(groupKey);
  const [all, setAll] = useState(false);
  const hover = useHoverIntent();
  const focus = useFocusWithin();
  if (!head) return null;
  const shown = all ? items : items.slice(0, PER_PROJECT);
  const more = all ? t("Show less") : t("Show {count} more", { count: items.length - PER_PROJECT });
  return (
    <View style={{ marginTop: 2 }}>
      <View {...focus.props}>
        <PressRow c={c} onPress={() => folds.toggle(groupKey)} onHover={hover.onHover} expanded={!isFolded} label={head.name}>
          <Ico name={isFolded ? "Folder" : "FolderOpen"} size={14} color={c.foregroundMuted} />
          <T c={c} weight="500" lines={1} style={{ flex: 1 }}>
            {head.name}
          </T>
          {isFolded ? (
            <T c={c} size="tiny" muted style={tnum}>
              {String(items.length)}
            </T>
          ) : null}
          {multiHost ? <HostTag c={c} hostId={head.hostId} /> : null}
          <ProjectActions c={c} groupKey={groupKey} name={head.name} pinned={pinned} shown={!canHover || hover.hovered || focus.within} onHover={hover.onHover} onNew={() => newThreadIn(head.projectId, head.hostId, head.ref, openProject)} />
        </PressRow>
      </View>
      {isFolded ? null : (
        <>
          {shown.map((ref) => (
            <ThreadRow key={ref.key} c={c} wsRef={ref} active={ref.key === activeKey} open={() => openWorkspace(ref)} />
          ))}
          {items.length > PER_PROJECT ? (
            <PressRow c={c} onPress={() => setAll((v) => !v)} expanded={all} label={more} style={{ paddingLeft: 30 }}>
              <T c={c} size="small" muted style={tnum}>
                {more}
              </T>
            </PressRow>
          ) : null}
        </>
      )}
    </View>
  );
}

/** The dot says only what is live: a wait, a failure or work in progress. Unread and settled rows have none. */
function dotOf(c: C, phase: Phase): { color: string; size: number } | null {
  return phase === "needs" ? { color: c.statusWarning, size: 7 } : phase === "failed" ? { color: c.statusDanger, size: 7 } : phase === "working" ? { color: c.foregroundMuted, size: 6 } : null;
}

const PHASE_LABEL: Partial<Record<Phase, string>> = { needs: "Needs you", working: "Working", failed: "Failed", unread: "Unread" };

function ThreadRow({ c, wsRef, active, open, showProject }: { c: C; wsRef: WorkspaceRef; active: boolean; open: () => void; showProject?: boolean }) {
  const w = useWorkspace(
    wsRef,
    (x) => ({ title: x.title || x.name, indicator: x.indicator, at: x.statusEnteredAt ?? x.lastPromptAt ?? x.createdAt, project: x.projectDisplayName, kind: x.kind }),
    shallowEq,
  );
  const now = useNow();
  const thread = useThread(wsRef, w?.indicator ?? "done");
  const archive = useUndoArchive(wsRef);
  const hover = useHoverIntent();
  const focus = useFocusWithin();
  if (!w) return null;
  const dotInset = showProject ? 8 : 12;
  if (archive.state !== "idle") return <ArchivedRow c={c} state={archive.state} onUndo={archive.undo} inset={dotInset + 22} />;

  const { phase, ask } = thread;
  const dot = dotOf(c, phase);
  const second = phase === "needs" ? (ask?.text ?? t(WAITING_LABEL[ask?.kind ?? "permission"])) : phase === "failed" ? t("Failed") : null;
  const label = [w.title, PHASE_LABEL[phase] ? t(PHASE_LABEL[phase]!) : null, phase === "needs" ? second : null].filter(Boolean).join(", ");
  const time = (
    <T c={c} size="tiny" muted style={tnum}>
      {ago(w.at, now)}
    </T>
  );
  const archiveBtn = <Btn c={c} icon="Archive" compact title={t("Archive")} onPress={archive.begin} onHover={hover.onHover} />;
  return (
    <View {...focus.props}>
      <PressRow
        c={c}
        onPress={() => {
          // Opening it from the row is reading it.
          if (thread.lead) seen.mark(thread.lead.key, thread.lead.at);
          open();
        }}
        onHover={hover.onHover}
        active={active}
        label={label}
        style={{ paddingLeft: dotInset, minHeight: 28, alignItems: "flex-start", paddingVertical: 4 }}
      >
        <View style={{ width: 14, height: 20, alignItems: "center", justifyContent: "center" }}>{dot ? <Dot color={dot.color} size={dot.size} /> : null}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <T c={c} lines={1} muted={phase === "settled"} weight={phase === "needs" || phase === "unread" ? "600" : phase === "failed" ? "500" : "400"} style={{ flexShrink: 1 }}>
              {w.title}
            </T>
            {w.kind === "worktree" ? <Ico name="GitBranch" size={11} color={c.foregroundMuted} /> : null}
            {showProject ? (
              <T c={c} size="small" muted lines={1} style={{ flexShrink: 2 }}>
                {w.project}
              </T>
            ) : null}
          </View>
          {second ? (
            <T c={c} size="small" muted={phase !== "failed"} color={phase === "failed" ? c.statusDanger : undefined} lines={1}>
              {second}
            </T>
          ) : null}
        </View>
        {/* A fixed slot: the time and the Archive button swap in place, so the title never reflows on hover. */}
        <View style={{ height: 20, minWidth: canHover ? 32 : undefined, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
          {canHover ? (hover.hovered || focus.within ? archiveBtn : time) : (
            <>
              {time}
              {archiveBtn}
            </>
          )}
        </View>
      </PressRow>
    </View>
  );
}

/**
 * A project's pin and New thread. The pin shows while it is pinned, so you can tell; both show on hover or
 * focus, and always where nothing can hover.
 */
function ProjectActions({ c, groupKey, name, pinned, shown, onNew, onHover }: { c: C; groupKey: string; name: string; pinned: boolean; shown: boolean; onNew: () => void; onHover?: (on: boolean) => void }) {
  // A fixed slot as wide as both buttons: they appear without pushing the name, and stay while the pointer is on them.
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2, minWidth: canHover ? 50 : undefined }}>
      {shown ? (
        <Btn c={c} icon={pinned ? "PinOff" : "Pin"} compact title={pinned ? t("Unpin {name}", { name }) : t("Pin {name}", { name })} onPress={() => pins.toggle(groupKey)} onHover={onHover} />
      ) : pinned ? (
        <Ico name="Pin" size={11} color={c.foregroundMuted} />
      ) : null}
      {shown ? <Btn c={c} icon="Plus" compact title={t("New thread in {name}", { name })} onPress={onNew} onHover={onHover} /> : null}
    </View>
  );
}

/**
 * A project with nothing current: pinned ones in Projects, the rest under More projects. Opening it lists its
 * last threads, so an older thread is a click away; the plus starts a new one.
 */
function IdleProject({
  c,
  projectRef,
  multiHost,
  pinned,
  activeKey,
  openWorkspace,
  openProject,
}: {
  c: C;
  projectRef: ProjectRef;
  openProject: (ref: ProjectRef) => void;
  multiHost: boolean;
  pinned: boolean;
  activeKey: string | null;
  openWorkspace: (ref: WorkspaceRef) => void;
}) {
  const p = useProject(projectRef, (x) => ({ name: x.displayName, hostId: x.hostId, id: x.ref.id }), shallowEq);
  const [open, setOpen] = useState(false);
  const hover = useHoverIntent();
  const focus = useFocusWithin();
  if (!p) return null;
  return (
    <View style={{ marginTop: pinned ? 2 : 0 }}>
      <View {...focus.props}>
        <PressRow c={c} onPress={() => setOpen((v) => !v)} onHover={hover.onHover} expanded={open} label={p.name} style={pinned ? undefined : { paddingLeft: 30 }}>
          {pinned ? <Ico name={open ? "FolderOpen" : "Folder"} size={14} color={c.foregroundMuted} /> : null}
          <T c={c} weight={pinned ? "500" : "400"} muted={!pinned} lines={1} style={{ flex: 1 }}>
            {p.name}
          </T>
          {multiHost ? <HostTag c={c} hostId={p.hostId} /> : null}
          <ProjectActions c={c} groupKey={projectRef.key} name={p.name} pinned={pinned} shown={!canHover || hover.hovered || focus.within} onHover={hover.onHover} onNew={() => newThreadIn(p.id, p.hostId, projectRef, openProject)} />
        </PressRow>
      </View>
      {open ? <IdleThreads c={c} projectKey={projectRef.key} name={p.name} activeKey={activeKey} openWorkspace={openWorkspace} onNew={() => newThreadIn(p.id, p.hostId, projectRef, openProject)} /> : null}
    </View>
  );
}

/** An idle project's last few threads, read only while it is open. */
function IdleThreads({ c, projectKey, name, activeKey, openWorkspace, onNew }: { c: C; projectKey: string; name: string; activeKey: string | null; openWorkspace: (ref: WorkspaceRef) => void; onNew: () => void }) {
  const threads = useWorkspaces({ where: (w) => visible(w) && w.project.key === projectKey, orderBy: byRecency });
  const shown = threads.slice(0, PER_PROJECT);
  return (
    <>
      {shown.map((ref) => (
        <ThreadRow key={ref.key} c={c} wsRef={ref} active={ref.key === activeKey} open={() => openWorkspace(ref)} />
      ))}
      {!shown.length ? (
        <PressRow c={c} onPress={onNew} label={t("New thread in {name}", { name })} style={{ paddingLeft: 30 }}>
          <T c={c} size="small" muted>
            {t("No threads yet. Start one")}
          </T>
        </PressRow>
      ) : null}
    </>
  );
}

function HostTag({ c, hostId }: { c: C; hostId: string }) {
  const host = useHosts().find((h) => h.serverId === hostId);
  return host ? (
    <T c={c} size="tiny" muted lines={1} style={{ maxWidth: 70 }}>
      {host.label}
    </T>
  ) : null;
}

function shallowEq<T extends Record<string, unknown>>(a: T | null, b: T | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k of Object.keys(a)) if (a[k] !== b[k]) return false;
  return true;
}
