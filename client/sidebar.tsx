import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgents,
  useRpc,
  useSettings,
  useWorkspaces,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayoutAnimation, ScrollView, View } from "react-native";
import { faroDevice, faroSettings, routeTask } from "../shared/contracts";
import { faroAttention } from "../shared/attention";
import { byActivity, workspaceBucket } from "./tokens";
import { morph, useNow, useReducedMotion } from "./ui";
import { FleetDock } from "./fleet";
import { inTimeOrder, lastActive, nextInList, showsRow, timeSection, type ShowFilter } from "./logic";
import { useT } from "./i18n";
import { fuzzy } from "./fuzzy";
import { openFaro, setRefOpener, useCoarsePointer, useThisHost } from "./nav";
import { SIDE_MARK, applySideChrome, narrowSideOnce } from "./web";
import { useStageHeld } from "./stage";
import { EmptyState } from "./art";
import { useMotionLook } from "./glyphs";
import { setHere } from "./here";
import { holdView, holdsNow } from "./hold-list";
import { PeekOverlay, usePeeks } from "./peek";
import { isRovingKey, rovingMove, tabStop, type RovingKey } from "./roving";
import { NewThreadRow, SideBrand, SideFoot, useSideChrome } from "./sidechrome";
import { BootContext, REORDER, RowButton, useBoot } from "./sidebar/boot";
import { ListBar, OrderPill, ViewMenu, ViewOptions, shapeOfList, type ListSnapshot } from "./sidebar/controls";
import { Group, ProjectGroup, TimeGroup, WindowedRows } from "./sidebar/groups";
import { useNeedsYou } from "./sidebar/items";
import { KEY_SEP, PROJECT_LIMIT, RosterContext, RovingContext, TIME_LIMIT, WEB, byRecency, faint, fillsFor, useLite, type Roster, type RouteFn, type Rove } from "./sidebar/roster";
import { WorkspaceRow } from "./sidebar/rows";

export { HomeItem, InboxItem, MissionItem, useNeedsYou } from "./sidebar/items";

export function FaroSidebarView({ theme, active, navigation, layout }: PluginSidebarViewProps) {
  const t = useT();
  const c = theme.colors;
  const touch = useCoarsePointer();
  const reduce = useReducedMotion();
  const motionLook = useMotionLook();
  const attention = useSettings(faroAttention);
  // One object per palette, so memo(WorkspaceRow) sees the same fills on every render.
  const fills = useMemo(() => fillsFor(c), [c]);
  useEffect(() => setRefOpener(navigation.openAgent), [navigation.openAgent]);
  // Where you are, for the quiet sounds and the island: the workspace and thread open here.
  const openWorkspaceKey = active.workspace?.key ?? null;
  const openAgentId = active.agent?.id ?? null;
  useEffect(() => {
    setHere({ workspaceKey: openWorkspaceKey, agentId: openAgentId });
    return () => setHere({ workspaceKey: null, agentId: null });
  }, [openWorkspaceKey, openAgentId]);
  const dockHost = useThisHost();
  // Faro's own sidebar top and foot (web); Paseo's rows above and below step out of sight.
  const chrome = useSideChrome();
  useEffect(() => {
    applySideChrome(chrome);
    if (chrome) narrowSideOnce();
    return () => applySideChrome(false);
  }, [chrome]);
  const device = useSettings(faroDevice);
  const look = useSettings(faroSettings);
  const listBy = look.status === "ready" ? look.values.listBy : "time";
  const dense = look.status === "ready" ? look.values.dense : true;
  const stallClock = look.status === "ready" ? look.values.stallClock !== false : true;
  const lite = useLite();
  const saveLook = (patch: { listBy?: "time" | "project"; dense?: boolean }) => {
    if (look.status !== "ready") return;
    void look.save({ ...look.values, ...patch }, look.revision).catch(() => undefined);
  };
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<ShowFilter>("all");
  const filter = query.trim().toLowerCase();
  // Fuzzy, as Linear and Raycast filter: words in any order, a slip in a longer word, accents ignored.
  const match = useMemo(() => fuzzy(filter), [filter]);
  // Time sections count from local midnight; a slow tick carries a thread into Yesterday overnight.
  const now = useNow(5 * 60_000);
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
  // What needs you rises to the top; snoozed waits rest under it; the rest go by time or project.
  const { waiting, snoozed } = useNeedsYou();

  // The filter matches a workspace's title, name or project, or its lead agent's title. It runs
  // here, before grouping, so groups with no match disappear and their counts are what is shown.
  const agentHits = useAgents({ where: (a) => !!match && !a.background && !a.parentAgent && match.test(a.title ?? ""), groupBy: (a) => a.workspace.key });
  const agentHitKeys = useMemo(() => new Set(agentHits.map((g) => String(g.key))), [agentHits]);
  const selfMatch = (ws: PluginWorkspaceSnapshot) =>
    agentHitKeys.has(ws.ref.key) || !!match?.test(`${ws.title ?? ""} ${ws.name} ${ws.projectDisplayName}`);
  const hitRefs = useWorkspaces({ where: (ws) => !!filter && !ws.background && selfMatch(ws) });
  const hits = useMemo(() => (filter ? new Set(hitRefs.map((r) => r.key)) : null), [filter, hitRefs]);
  // Parents of matching children stay, so the child has a row to hang from.
  const childHits = useWorkspaces({ where: (ws) => !!filter && !ws.background && !!ws.parentWorkspace && selfMatch(ws), groupBy: (ws) => ws.parentWorkspace!.key });
  const parentKeys = useMemo(() => new Set(childHits.map((g) => String(g.key))), [childHits]);
  const shows = (ws: PluginWorkspaceSnapshot) => (!hits || hits.has(ws.ref.key) || parentKeys.has(ws.ref.key)) && showsRow(show, ws);
  const listed = (ws: PluginWorkspaceSnapshot) => topLevel(ws) && !waiting(ws) && !snoozed.has(ws.ref.key) && shows(ws);

  const liveNeeds = useWorkspaces({ where: (ws) => !ws.background && waiting(ws) && shows(ws), orderBy: byRecency });
  const liveDozing = useWorkspaces({ where: (ws) => !ws.background && snoozed.has(ws.ref.key) && !waiting(ws) && shows(ws), orderBy: byRecency });
  const livePinned = useWorkspaces({ where: (ws) => listed(ws) && !!ws.pinnedAt, orderBy: byRecency });
  // Two checkouts of one repo read as one project.
  const projectOf = (ws: PluginWorkspaceSnapshot) => ({ key: `${ws.hostId}:${ws.projectDisplayName.trim().toLowerCase()}`, title: ws.projectDisplayName });
  // Both groupings are asked for every render (hooks can't be skipped); the one not shown matches nothing.
  const byTime = useWorkspaces({ where: (ws) => listBy === "time" && listed(ws) && !ws.pinnedAt, orderBy: byRecency, groupBy: (ws) => timeSection(lastActive(ws), now) });
  const liveProjects = useWorkspaces({ where: (ws) => listBy === "project" && listed(ws) && !ws.pinnedAt, orderBy: byRecency, groupBy: projectOf });
  const timeGroups = useMemo(() => inTimeOrder(byTime), [byTime]);

  // ── Hold the list while you read (1.16) ──
  // While the pointer rests on the list, the order it had on arrival stays on screen and a pill says
  // the new one waits; a press, or leaving, lets it in. Rows still update their own content.
  const holdOn = (attention.status === "ready" ? attention.values.holdList : true) && !touch;
  const [hovering, setHovering] = useState(false);
  const pressedAt = useRef(0);
  const [, redraw] = useState(0);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldList = useRef<ListSnapshot | null>(null);
  const listHold = useMemo(
    () => ({
      enter() {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = null;
        setHovering(true);
      },
      leave() {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = setTimeout(() => setHovering(false), 180);
      },
      pressed() {
        pressedAt.current = Date.now();
        heldList.current = null;
        redraw((n) => n + 1);
        if (releaseTimer.current) clearTimeout(releaseTimer.current);
        releaseTimer.current = setTimeout(() => {
          releaseTimer.current = null;
          redraw((n) => n + 1);
        }, 480);
      },
    }),
    [],
  );
  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
      if (releaseTimer.current) clearTimeout(releaseTimer.current);
    },
    [],
  );
  const liveList: ListSnapshot = { listBy, filter, show, needs: liveNeeds, dozing: liveDozing, pinned: livePinned, groups: listBy === "time" ? timeGroups : liveProjects };
  // A change you made yourself (grouping, the filter) applies at once.
  const hs = heldList.current;
  if (hs && (hs.listBy !== listBy || hs.filter !== filter || hs.show !== show)) heldList.current = null;
  const heldView = holdView({ holding: holdsNow({ enabled: holdOn, hovering, pressedAt: pressedAt.current, now: Date.now() }), held: heldList.current, live: liveList, shape: shapeOfList });
  heldList.current = heldView.held;
  const { needs, dozing, pinned, groups } = heldView.view;
  // One subscription for every group's "working" spinner, keyed by group id, not one per group.
  const busyGroups = useWorkspaces({
    where: (ws) => topLevel(ws) && !ws.pinnedAt && !waiting(ws) && workspaceBucket(ws) === "running",
    groupBy: (ws) => (listBy === "time" ? `t:${timeSection(lastActive(ws), now)}` : `p:${projectOf(ws).key}`),
  });
  const busy = useMemo(() => new Set(busyGroups.map((g) => String(g.key))), [busyGroups]);
  const openWorkspace = navigation.openWorkspace;
  const open = useCallback((ref: WorkspaceRef) => openWorkspace(ref), [openWorkspace]);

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
  const peek = usePeeks(!touch);
  const roster = useMemo<Roster>(
    () => ({
      leads: new Map(leadGroups.filter((g) => g.items[0]).map((g) => [g.key, g.items[0]!])),
      children: new Map(childGroups.map((g) => [g.key, g.items])),
      filter,
      match,
      hits,
      busy,
      snoozed,
      dense,
      lite,
      touch,
      openWhenReady,
      route,
      look: motionLook,
      stallClock,
      hold: listHold,
      peeks: peek.api,
    }),
    [leadGroups, childGroups, filter, match, hits, busy, snoozed, dense, lite, touch, openWhenReady, route, motionLook, stallClock, listHold, peek.api],
  );
  const total = needs.length + dozing.length + pinned.length + groups.reduce((n, g) => n + g.items.length, 0);
  // While filtering, folded groups open so their matches show; the fold itself isn't changed.
  const folded = (id: string) => !filter && collapsedList.includes(id);

  // 1.23 (after Sidebar+): fold or open every section at once, and bring the open thread back into view.
  const sectionOf = (g: { key: string }) => `${listBy === "time" ? "t" : "p"}:${g.key}`;
  const sectionIds = [...(needs.length ? ["needs"] : []), ...(dozing.length ? ["snoozed"] : []), ...(pinned.length ? ["pinned"] : []), ...groups.map(sectionOf)];
  const allFolded = sectionIds.length > 0 && sectionIds.every((id) => collapsedList.includes(id));
  const foldAll = () => {
    if (device.status !== "ready") return;
    const rest = device.values.collapsed.filter((id) => !sectionIds.includes(id));
    void device.save({ ...device.values, collapsed: allFolded ? rest : [...rest, ...sectionIds] }, device.revision).catch(() => undefined);
  };
  const openKey = active.workspace?.key ?? null;
  const jumpTo = openKey
    ? () => {
        const has = (list: readonly WorkspaceRef[]) => list.some((r) => r.key === openKey);
        const home = has(needs) ? "needs" : has(dozing) ? "snoozed" : has(pinned) ? "pinned" : (() => { const g = groups.find((x) => has(x.items)); return g ? sectionOf(g) : null; })();
        if (filter) setQuery("");
        if (home && collapsedList.includes(home)) toggle(home);
        // After the section opens: the row carries data-faro-row (web); on native the list stays where it is.
        setTimeout(() => {
          const doc = (globalThis as { document?: { querySelector: (q: string) => { scrollIntoView?: (o: object) => void } | null } }).document;
          doc?.querySelector(`[data-faro-row="${openKey.replace(/["\\]/g, "")}"]`)?.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
        }, 120);
      }
    : null;

  // "Next waiting" walks "Needs you" from the open thread, wrapping.
  const nextKey = nextInList(
    needs.map((r) => r.key),
    active.workspace?.key ?? null,
  );
  const nextRef = nextKey ? (needs.find((r) => r.key === nextKey) ?? null) : null;

  // The first time the list fills, headers and rows slide in, top to bottom: as the intro's veil
  // lifts when it plays, not underneath it.
  const held = useStageHeld();
  const booting = useBoot(total > 0 && !held);
  const order = useMemo(() => {
    if (!booting) return null;
    const m = new Map<string, number>();
    let i = 0;
    const section = (id: string, refs: readonly WorkspaceRef[], limit = Infinity) => {
      if (refs.length === 0) return;
      m.set(`s:${id}`, i++);
      if (folded(id)) return;
      for (const r of refs.slice(0, limit)) m.set(r.key, i++);
    };
    section("needs", needs);
    section("snoozed", dozing);
    section("pinned", pinned);
    for (const g of groups) section(listBy === "time" ? `t:${g.key}` : `p:${g.key}`, g.items, listBy === "project" ? PROJECT_LIMIT : g.key === "week" || g.key === "earlier" ? TIME_LIMIT : Infinity);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booting, needs, dozing, pinned, groups, listBy, collapsedList, filter]);

  // Phones: a thread that changes places (it needs you now, you prompted it) glides there. Web
  // would need to measure the rows (FLIP), which a React Native view can't; it moves at once.
  // Not while the list boots: the rows are sliding in already.
  const shape = `${listBy}|${[needs, dozing, pinned, ...groups.map((g) => g.items)].map((l) => l.map((r) => r.key).join(",")).join("|")}`;
  const lastShape = useRef(shape);
  if (lastShape.current !== shape) {
    lastShape.current = shape;
    if (!WEB && !reduce && !booting) LayoutAnimation.configureNext(REORDER);
  }

  // ── Roving focus (4.15): one Tab stop, arrows move, Home and End jump (web) ──
  const stopNodes = useRef(new Map<string, { focus?: () => void }>());
  const sectionKeys = useRef(new Map<string, string>());
  const [lastStop, setLastStop] = useState<string | null>(null);
  const [, bumpStops] = useState(0);
  const kidKeys = (ref: WorkspaceRef) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)];
  const stopOrder = (): string[] => {
    const out: string[] = [];
    const section = (id: string, rows: readonly string[]) => {
      out.push(`s:${id}`);
      if (!folded(id)) out.push(...rows);
    };
    if (needs.length) section("needs", needs.map((r) => r.key));
    if (dozing.length) section("snoozed", dozing.map((r) => r.key));
    if (pinned.length) section("pinned", pinned.flatMap(kidKeys));
    for (const g of groups) {
      const id = listBy === "time" ? `t:${g.key}` : `p:${g.key}`;
      section(id, (sectionKeys.current.get(id) ?? "").split(KEY_SEP).filter(Boolean));
    }
    return out;
  };
  // The callbacks never change, so a row isn't re-registered on every arrow key; only `stop` moves.
  const register = useCallback((key: string, node: unknown) => {
    if (node) stopNodes.current.set(key, node as { focus?: () => void });
    else stopNodes.current.delete(key);
  }, []);
  const publish = useCallback((id: string, keys: readonly string[] | null) => {
    const joined = keys ? keys.join(KEY_SEP) : null;
    if (joined === null) {
      if (sectionKeys.current.delete(id)) bumpStops((n) => n + 1);
    } else if (sectionKeys.current.get(id) !== joined) {
      sectionKeys.current.set(id, joined);
      bumpStops((n) => n + 1);
    }
  }, []);
  const stopKey = WEB ? tabStop(stopOrder(), lastStop, openWorkspaceKey) : null;
  const rove = useMemo<Rove>(() => ({ stop: stopKey, focused: setLastStop, register, publish }), [stopKey, register, publish]);
  const onKeys = (e: { key: string; target?: unknown; preventDefault?: () => void }) => {
    if (!isRovingKey(e.key)) return;
    // Only from a row or a header: an arrow in the filter or a project's composer is its own.
    const from = [...stopNodes.current].find(([, node]) => node === e.target)?.[0];
    if (from === undefined) return;
    e.preventDefault?.();
    const next = rovingMove(stopOrder(), from, e.key as RovingKey);
    if (!next) return;
    setLastStop(next);
    stopNodes.current.get(next)?.focus?.();
  };
  const rootRef = useRef<View>(null);

  const clearAll = () => {
    setQuery("");
    setShow("all");
  };

  // Under the intro the rows aren't mounted yet, so they slide in once it lifts.
  if (held) return <View testID={chrome ? SIDE_MARK : undefined} style={{ flex: 1 }} />;

  const viewOptions = (
    <ViewOptions
      c={c}
      listBy={listBy}
      dense={dense}
      show={show}
      onListBy={(v) => morph(() => saveLook({ listBy: v }))}
      onDense={() => morph(() => saveLook({ dense: !dense }))}
      onShow={(v) => morph(() => setShow(v))}
      allFolded={allFolded}
      onFoldAll={sectionIds.length > 1 ? () => morph(foldAll) : undefined}
      onJump={jumpTo}
    />
  );

  return (
    <RosterContext.Provider value={roster}>
      <BootContext.Provider value={order}>
        <RovingContext.Provider value={rove}>
          <View ref={rootRef} testID={chrome ? SIDE_MARK : undefined} collapsable={false} style={{ flex: 1 }}>
            {chrome ? (
              <>
                <SideBrand c={c} compact={layout.compact} />
                <NewThreadRow c={c} compact={layout.compact} tuned={!!filter || show !== "all" || listBy !== "time" || !dense} menu={(close) => <ViewMenu c={c} query={query} setQuery={setQuery} close={close} options={viewOptions} />} />
              </>
            ) : (
              <ListBar c={c} query={query} setQuery={setQuery} compact={layout.compact} tuned={show !== "all" || listBy !== "time" || !dense} options={viewOptions} />
            )}
            <ScrollView
              testID="faro-side-list"
              style={{ flex: 1 }}
              contentContainerStyle={{ paddingBottom: 22 }}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={100}
              onScroll={() => {
                if (peek.target && !peek.engaged) peek.api.close();
              }}
            >
              {/* The keys are read here, on a plain View: it passes them through on web. */}
              <View {...(WEB ? ({ onKeyDown: onKeys } as object) : null)}>
                {(filter || show !== "all") && total === 0 ? (
                  <EmptyState c={c} art="compass" compact title={t("No matching threads")} action={{ label: t("Clear filter"), icon: "X", onPress: clearAll }} />
                ) : null}
                {needs.length > 0 ? (
                  <Group
                    id="needs"
                    title={t("Needs you")}
                    tone={c.statusWarning}
                    count={needs.length}
                    c={c}
                    fills={fills}
                    collapsed={folded("needs")}
                    toggle={toggle}
                    trailing={
                      <>
                        <RowButton c={c} size={24} ink={faint(c)} icon="Inbox" label={t("Inbox")} onPress={() => openFaro("inbox")} />
                        <RowButton
                          c={c}
                          size={24}
                          ink={faint(c)}
                          icon="CornerDownRight"
                          label={t("Next waiting")}
                          shortcut="Ctrl Shift ."
                          disabled={!nextRef}
                          onPress={() => {
                            if (nextRef) open(nextRef);
                          }}
                        />
                      </>
                    }
                  >
                    <WindowedRows items={needs} activeKey={openWorkspaceKey} c={c} fills={fills} renderRow={(ref) => <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />} />
                  </Group>
                ) : null}
                {dozing.length > 0 ? (
                  <Group id="snoozed" title={t("Snoozed")} count={dozing.length} c={c} fills={fills} collapsed={folded("snoozed")} toggle={toggle}>
                    <WindowedRows items={dozing} activeKey={openWorkspaceKey} c={c} fills={fills} renderRow={(ref) => <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />} />
                  </Group>
                ) : null}
                {pinned.length > 0 ? (
                  <Group id="pinned" title={t("Pinned")} count={pinned.length} c={c} fills={fills} collapsed={folded("pinned")} toggle={toggle}>
                    <WindowedRows items={pinned} activeKey={openWorkspaceKey} c={c} fills={fills} renderRow={(ref) => <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} />} />
                  </Group>
                ) : null}
                {listBy === "time"
                  ? groups.map((group) => <TimeGroup key={group.key} group={group} c={c} fills={fills} active={active.workspace} open={open} collapsed={folded(`t:${group.key}`)} toggle={toggle} />)
                  : groups.map((group) => <ProjectGroup key={group.key} group={group} c={c} fills={fills} active={active.workspace} open={open} collapsed={folded(`p:${group.key}`)} toggle={toggle} />)}
              </View>
            </ScrollView>
            {/* The new order waits behind a pill that floats over the list: nothing moves to make room. */}
            {heldView.waits ? <OrderPill c={c} onShow={listHold.pressed} top={chrome ? 86 : 42} /> : null}
            <PeekOverlay peeks={peek} c={c} rootRef={rootRef} touch={touch} compact={layout.compact} onOpen={(a) => navigation.openAgent(a.ref)} />
            {/* The sidebar spans hosts and has no host of its own; its RPCs go to the one it was loaded from. */}
            {chrome ? <SideFoot c={c} hostId={dockHost} /> : dockHost ? <FleetDock c={c} hostId={dockHost} /> : null}
          </View>
        </RovingContext.Provider>
      </BootContext.Provider>
    </RosterContext.Provider>
  );
}
