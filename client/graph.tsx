/**
 * Mission Control's tree: who started whom, live. Captain → workers → critics, council chair →
 * seats, judge → arena candidates. Each node is a small glass pill with its state, mark, what it
 * is doing, context and how many sit under it; the links to a working branch carry a running
 * light. A node with children can archive its finished part, or stop the whole subtree (Paseo has
 * no cancel, so stopping archives).
 *
 * Also the small pieces Mission's board shares with the tree: the state dot, an agent's mark and
 * the section label.
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, useRpc, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { COUNCIL_META, SWARM_META, archiveTree } from "../shared/contracts";
import { readRecap } from "../shared/recap";
import { EASE_FLUID, MONO, R, SANS, agentBucket, ago, alpha, byActivity, folderName, isLight, modelLabel, neutral, roleLabel, type Bucket, type Colors, type Hover } from "./tokens";
import { Button, DiffStat, Dot, Elapsed, IconButton, Mark, dataMark, edge, glass, morphMark, useArm, useEase, useReducedMotion } from "./ui";
import { Chevron, Collapse, useTooltip } from "./motion";
import { useT } from "./i18n";
import { fuzzyHas } from "./fuzzy";
import { EmptyState, VendorMark, hasVendorMark } from "./art";
import { installKeys, ensureMotionCss } from "./web";
import { FARO, YOU, clampStep, clockOf, graphOf, liveAt, mermaidOf, neighbours, nodeName } from "../shared/mission";
import { eventCaption } from "./mission-state";
import { useEvents } from "./mission-data";
import { PopHeader, Popover } from "./popover";

const WEB = Platform.OS === "web";

type Meta = Readonly<Record<string, unknown>> | null | undefined;
const str = (m: Meta, k: string): string | null => (typeof m?.[k] === "string" ? (m[k] as string) : null);

/** Mission's search, shared by the board and the tree: title, project folder or provider, fuzzy. */
export function agentMatches(a: Pick<PluginAgentSnapshot, "title" | "cwd" | "provider">, q: string): boolean {
  if (!q) return true;
  return fuzzyHas(q, `${a.title?.trim() || "Untitled"} ${folderName(a.cwd)} ${a.provider}`);
}

// ── Shared pieces ─────────────────────────────────────────────────────────────────────────────

/** CSS transitions on the fluid curve (web), the one panels, thumbs and lifts move on. Empty with reduced motion. */
export function useFluid(props: string, ms = 250): ViewStyle {
  const reduce = useReducedMotion();
  if (!WEB || reduce) return {};
  return { transitionProperty: props, transitionDuration: `${ms}ms`, transitionTimingFunction: EASE_FLUID } as unknown as ViewStyle;
}

/** What a state dot says: working breathes in ink, amber waits on you, red failed, green finished. */
export type DotState = "work" | "need" | "failed" | "done" | "idle";

export function dotState(agent: Pick<PluginAgentSnapshot, "status" | "attentionReason">, bucket: Bucket): DotState {
  if (bucket === "running") return "work";
  if (bucket === "needs") return agent.status === "error" || agent.attentionReason === "error" ? "failed" : "need";
  return agent.status === "closed" ? "idle" : "done";
}

export function StateDot({ c, state, size = 8 }: { c: Colors; state: DotState; size?: number }) {
  const color =
    state === "work" ? c.foregroundMuted : state === "need" ? c.statusWarning : state === "failed" ? c.statusDanger : state === "done" ? c.statusSuccess : alpha(c.foreground, 0.25);
  return <Dot color={color} live={state === "work"} size={size} />;
}

/** The agent's vendor mark (Claude, Codex, Gemini…) or, for a provider without one, its crew mark. */
export function AgentGlyph({ c, agent, size = 14 }: { c: Colors; agent: Pick<PluginAgentSnapshot, "id" | "provider" | "model">; size?: number }) {
  if (hasVendorMark(agent.provider, agent.model)) return <VendorMark vendor={agent.provider} model={agent.model} size={size} color={c.foreground} />;
  return <Mark seed={agent.id} size={size} />;
}

/** A section's name in ink, its count quieter after it, and a trailing slot: "Needs you 6". */
export function SectionLabel({ c, label, count, lead, trailing, height = 30 }: { c: Colors; label: string; count?: number; lead?: ReactNode; trailing?: ReactNode; height?: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height, minWidth: 0 }}>
      {lead}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
        {label}
      </Text>
      {count !== undefined ? <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontWeight: "500", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

// ── Tree math (pure; tests/mission-port.test.mjs runs this block) ──

/**
 * Every id in `starts` and each node above it: its parent, the judges of its arena ("swarm:<id>"
 * hangs under them), and so on up. The search keeps these; the running light follows them.
 */
export function climb(starts: Iterable<string>, parentOf: ReadonlyMap<string, string>, judgesOf: (arena: string) => readonly string[]): Set<string> {
  const out = new Set<string>();
  const stack = [...starts];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const up = parentOf.get(id);
    if (!up || up === "root") continue;
    if (up.startsWith("swarm:")) stack.push(...judgesOf(up.slice(6)));
    else stack.push(up);
  }
  return out;
}

/**
 * Which links from a parent to its children carry the running light. Child `i`'s link down the
 * spine lights while a live child sits at or below it; its link across lights when it is live.
 */
export function flowLinks(live: readonly boolean[]): Array<{ down: boolean; across: boolean }> {
  let below = false;
  const out: Array<{ down: boolean; across: boolean }> = new Array(live.length);
  for (let i = live.length - 1; i >= 0; i--) {
    below = below || !!live[i];
    out[i] = { down: below, across: !!live[i] };
  }
  return out;
}

// ── end of tree math ──

/** A small button holding one chevron that turns: a tree node's fold, a card's. */
export function FoldButton({ c, open, label, onPress, size = 20, from = 0, to = 180 }: { c: Colors; open: boolean; label: string; onPress: () => void; size?: number; from?: number; to?: number }) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }} aria-expanded={open}
      onPress={onPress}
      style={(st) => [{
        width: size,
        height: size,
        borderRadius: Math.min(R.control, Math.round(size / 3)),
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.92 : 1 }],
      }, ease]}
    >
      <Chevron open={open} color={c.foregroundMuted} size={Math.round(size * 0.6)} from={from} to={to} />
    </Pressable>
  );
}

/** The node an agent hangs under: its parent, its council's chair, or its arena. Exported for tests. */
export function treeParent(a: { id: string; parentAgentId?: string | null; metadata?: Meta }): string {
  if (a.parentAgentId) return a.parentAgentId;
  const chair = str(a.metadata, COUNCIL_META.chair);
  if (chair && chair !== a.id) return chair;
  const swarm = str(a.metadata, SWARM_META.id);
  if (swarm) return `swarm:${swarm}`;
  return "root";
}

type Groups = ReadonlyMap<string, readonly AgentRef[]>;

/** The tree's fold: open per node, Expand all / Collapse all, and while searching, what stays. */
type Fold = {
  isOpen: (id: string, depth: number) => boolean;
  toggle: (id: string, depth: number) => void;
  /** Searching: the matches and every node above them. Null shows everything. */
  keep: ReadonlySet<string> | null;
};

/** Node height, and where the link meets it (its middle). */
const NODE_H = 36;
const MID = NODE_H / 2;
/** A child's indent: the spine sits INDENT from the parent's left edge, the link runs ACROSS to the child. */
const INDENT = 22;
const ACROSS = 28;
/** Space between siblings, and from a parent down to its first child. */
const SIB_GAP = 8;
const LINK_W = 1.5;

/** Roles that wear an icon instead of a vendor mark: they lead others rather than write code. */
const ROLE_ICON: Readonly<Record<string, string>> = { captain: "ShipWheel", "council-chair": "Users", judge: "Scale" };

/**
 * The running light along a working branch. Web: a soft ink gradient that web.ts slides along
 * the link (`data-faro-flow`), still with reduced motion. Native: the link drawn in ink.
 */
function Flow({ c, axis, style }: { c: Colors; axis: "x" | "y"; style: ViewStyle }) {
  const reduce = useReducedMotion();
  const ink = c.foregroundMuted;
  useEffect(() => {
    if (!reduce) ensureMotionCss();
  }, [reduce]);
  const look = WEB
    ? ({
        backgroundImage: axis === "x" ? `linear-gradient(90deg, transparent, ${ink}, transparent)` : `linear-gradient(180deg, ${ink}, transparent 60%, ${ink})`,
      } as unknown as ViewStyle)
    : { backgroundColor: alpha(ink, 0.55) };
  return <View pointerEvents="none" ref={dataMark("data-faro-flow", !reduce, axis)} style={[{ position: "absolute", borderRadius: 1 }, look, style]} />;
}

/** The links from the spine to one child: a tee, or an elbow for the last; lit while the branch works. */
function Links({ c, last, down, across }: { c: Colors; last: boolean; down: boolean; across: boolean }) {
  const line = neutral(isLight(c.surface0)).line;
  const x = -ACROSS;
  const arm = ACROSS - 2;
  return (
    <>
      {last ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: x, top: -SIB_GAP, width: arm, height: SIB_GAP + MID + LINK_W / 2, borderLeftWidth: LINK_W, borderBottomWidth: LINK_W, borderColor: line, borderBottomLeftRadius: 6 }}
        />
      ) : (
        <>
          <View pointerEvents="none" style={{ position: "absolute", left: x, top: -SIB_GAP, bottom: 0, width: LINK_W, backgroundColor: line }} />
          <View pointerEvents="none" style={{ position: "absolute", left: x, top: MID - LINK_W / 2, width: arm, height: LINK_W, backgroundColor: line }} />
        </>
      )}
      {down ? <Flow c={c} axis="y" style={last ? { left: x, top: -SIB_GAP, height: SIB_GAP + MID - 4, width: LINK_W } : { left: x, top: -SIB_GAP, bottom: 0, width: LINK_W }} /> : null}
      {across ? <Flow c={c} axis="x" style={{ left: x + (last ? 4 : 0), top: MID - LINK_W / 2, width: arm - (last ? 4 : 0), height: LINK_W }} /> : null}
    </>
  );
}

function TreeNode({
  c,
  agentRef,
  groups,
  depth,
  fold,
  onOpen,
  q,
  live,
  touch,
}: {
  c: Colors;
  agentRef: AgentRef;
  groups: Groups;
  depth: number;
  fold: Fold;
  onOpen: (id: string, host: string) => void;
  q: string;
  /** Agents working now, and every node above one. */
  live: ReadonlySet<string>;
  /** No hover: a parent's actions stay visible. */
  touch: boolean;
}) {
  const t = useT();
  const agent = useAgent(agentRef);
  const ws = useWorkspace(agent?.workspaceId ?? "");
  const act = useRpc(archiveTree);
  const toast = useToast();
  const stopArm = useArm();
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState(false);
  const ease = useFluid("transform, box-shadow, background-color", 200);
  const fade = useFluid("opacity, transform", 180);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const arena = str(agent.metadata as Meta, "faro.arena");
  const allKids = [...(groups.get(agent.id) ?? []), ...(arena ? (groups.get(`swarm:${arena}`) ?? []) : [])];
  // Searching hides the branches with no match under them.
  const kids = fold.keep ? allKids.filter((x) => fold.keep!.has(x.id)) : allKids;
  const open = kids.length > 0 && fold.isOpen(agent.id, depth);
  const bucket = agentBucket(agent);
  const role = str(agent.metadata as Meta, "faro.role") ?? agent.labels["faro/role"] ?? null;
  const roleName = roleLabel(role);
  const recap = readRecap(agent.metadata);
  const share = recap?.context ?? null;
  const running = agent.status === "running" || agent.status === "initializing";
  // A diff belongs to the workspace: show it on the topmost node of each workspace only.
  const showDiff = depth === 0 && ws?.diffStat && (ws.diffStat.additions || ws.diffStat.deletions);
  // Searching: matches ring in the accent, the ancestors shown only to reach them step back.
  const matches = !q || agentMatches(agent, q);
  const hit = !!q && matches;
  const what = running ? t("working") : (recap?.gist ?? null);
  const detail = [roleName ? t(roleName) : null, modelLabel(agent.provider, agent.model), what].filter(Boolean).join(" · ");
  const icon = role ? ROLE_ICON[role] : undefined;
  const links = flowLinks(kids.map((x) => live.has(x.id)));
  const parent = allKids.length > 0;
  const showActs = parent && (hover || touch || stopArm.armed || busy);
  const group = async (finishedOnly: boolean) => {
    if (!finishedOnly && !stopArm.armed) {
      stopArm.arm();
      return;
    }
    stopArm.disarm();
    setBusy(true);
    try {
      const r = await act({ rootId: agent.id, finishedOnly });
      toast.show(r.kept ? t("Archived {n}, kept {kept} still working", { n: r.archived, kept: r.kept }) : t("Archived {n}", { n: r.archived }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const acts = parent ? (
    <View
      pointerEvents={showActs ? "auto" : "none"}
      style={[
        touch
          ? { flexDirection: "row", alignItems: "center", gap: 2, marginLeft: 2 }
          : // Beside the pill, inside its hover area: no blank glass while hidden, no reflow when shown.
            { position: "absolute", left: "100%", top: 0, bottom: 0, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 6 },
        { opacity: showActs ? 1 : 0, transform: [{ translateX: showActs || touch ? 0 : -4 }] } as ViewStyle,
        fade,
      ]}
    >
      <Button c={c} size="xs" variant="ghost" icon="Archive" label={t("Archive finished")} tip={t("Archive the finished agents in this subtree")} busy={busy} onPress={() => void group(true)} />
      {stopArm.armed ? (
        <Button c={c} size="xs" armed icon="ArchiveX" label={t("Archive subtree?")} accessibilityLabel={t("Tap again: archive the whole subtree, running agents too")} onPress={() => void group(false)} />
      ) : (
        <Button c={c} size="xs" variant="ghost" icon="Square" label={t("Stop subtree")} tip={t("Archive the whole subtree, running agents too")} disabled={busy} onPress={() => void group(false)} />
      )}
    </View>
  ) : null;
  return (
    <View>
      <Pressable
        ref={morphMark(`m-${agent.id}`)}
        accessibilityRole="button"
        accessibilityLabel={t("Open {title}", { title: agent.title?.trim() || t("agent") })}
        onPress={() => onOpen(agent.id, agent.hostId)}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={(st) => [
          {
            alignSelf: "flex-start",
            maxWidth: "100%",
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            height: NODE_H,
            paddingLeft: kids.length ? 6 : 10,
            paddingRight: 12,
            borderRadius: 10,
            backgroundColor: glass(c).fill,
            ...edge(`inset 0 0 0 1px ${hover ? k.line : k.line2}${hit ? `, 0 0 0 1.5px ${c.accent}` : ""}`),
            opacity: matches ? 1 : 0.5,
            transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
          } as ViewStyle,
          ease,
        ]}
      >
        {kids.length ? <FoldButton c={c} open={open} size={18} from={-90} to={0} label={open ? t("Collapse") : t("Expand")} onPress={() => fold.toggle(agent.id, depth)} /> : null}
        <StateDot c={c} state={dotState(agent, bucket)} />
        {icon ? <Icon name={icon} size={15} color={c.foregroundMuted} /> : <AgentGlyph c={c} agent={agent} size={14} />}
        <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: 320, color: c.foreground, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
          {agent.title?.trim() || t("Untitled")}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={{ flexShrink: 2, maxWidth: 300, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {detail}
          </Text>
        ) : null}
        {running ? (
          <Elapsed since={agent.lastActivityAt} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }} />
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{t(ago(agent.lastActivityAt))}</Text>
        )}
        {share !== null ? (
          <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: R.badge, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.06 : 0.08) }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("ctx {pct}%", { pct: Math.round(share * 100) })}</Text>
          </View>
        ) : null}
        {parent ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{t("{n} under", { n: allKids.length })}</Text> : null}
        {showDiff ? <DiffStat c={c} add={ws!.diffStat!.additions} del={ws!.diffStat!.deletions} size={11} bar={false} /> : null}
        {acts}
      </Pressable>
      {kids.length ? (
        <Collapse open={open}>
          <View style={{ marginLeft: INDENT, paddingLeft: ACROSS, paddingTop: SIB_GAP, gap: SIB_GAP }}>
            {kids.map((x, i) => (
              <View key={x.key}>
                <Links c={c} last={i === kids.length - 1} down={links[i]!.down} across={links[i]!.across} />
                <TreeNode c={c} agentRef={x} groups={groups} depth={depth + 1} fold={fold} onOpen={onOpen} q={q} live={live} touch={touch} />
              </View>
            ))}
          </View>
        </Collapse>
      ) : null}
    </View>
  );
}

type FoldState = { q: string; all: boolean | null; map: Readonly<Record<string, boolean>> };

export function AgentTree({ c, onOpen, q, count, touch = false }: { c: Colors; onOpen: (id: string, host: string) => void; q: string; count: number; touch?: boolean }) {
  const t = useT();
  const grouped = useAgents({ where: (a) => !a.background, orderBy: byActivity, groupBy: (a) => treeParent(a as never) });
  const groups = useMemo(() => new Map(grouped.map((g) => [String(g.key), g.items])), [grouped]);
  // Judges claim their arena's candidates; an arena without a judge yet shows at the top level.
  const judged = useAgents({ where: (a) => typeof (a.metadata as Meta)?.["faro.arena"] === "string", groupBy: (a) => String((a.metadata as Meta)?.["faro.arena"]) });
  const judgedSet = useMemo(() => new Set(judged.map((g) => String(g.key))), [judged]);
  const hits = useAgents({ where: (a) => !!q && !a.background && agentMatches(a, q) });
  const working = useAgents({ where: (a) => !a.background && (a.status === "running" || a.status === "initializing") });
  const parentOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const [key, refs] of groups) for (const r of refs) m.set(r.id, key);
    return m;
  }, [groups]);
  const judgesOf = useMemo(() => {
    const m = new Map(judged.map((g) => [String(g.key), g.items.map((r) => r.id)]));
    return (arena: string) => m.get(arena) ?? [];
  }, [judged]);
  // Searching keeps each match and the chain above it; the running light climbs the same chain.
  const keep = useMemo(() => (q ? climb(hits.map((r) => r.id), parentOf, judgesOf) : null), [q, hits, parentOf, judgesOf]);
  const live = useMemo(() => climb(working.map((r) => r.id), parentOf, judgesOf), [working, parentOf, judgesOf]);
  // What is open. A new search starts over, with every branch that leads to a match open.
  const [state, setState] = useState<FoldState>({ q, all: null, map: {} });
  const cur: FoldState = state.q === q ? state : { q, all: null, map: {} };
  const isOpen = (id: string, depth: number) => cur.map[id] ?? cur.all ?? (q ? true : depth < 2);
  const fold: Fold = {
    isOpen,
    toggle: (id, depth) => setState({ ...cur, map: { ...cur.map, [id]: !isOpen(id, depth) } }),
    keep,
  };
  const roots = [
    ...(groups.get("root") ?? []),
    ...[...groups.entries()].filter(([k]) => k.startsWith("swarm:") && !judgedSet.has(k.slice(6))).flatMap(([, v]) => v),
  ];
  // Children whose parent is archived or gone would vanish: they show at the top level too.
  const known = new Set<string>([...groups.values()].flat().map((r) => r.id));
  const orphans = [...groups.entries()].filter(([k]) => k !== "root" && !k.startsWith("swarm:") && !known.has(k)).flatMap(([, v]) => v);
  const top = [...roots, ...orphans].filter((r) => !keep || keep.has(r.id));
  // Expand all and Collapse all only mean something once some agent has children.
  const nested = [...groups.keys()].some((k) => k !== "root");
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ gap: 6 }}>
      <SectionLabel
        c={c}
        label={t("Agent tree")}
        count={count}
        trailing={
          nested && top.length ? (
            <View style={{ flexDirection: "row", gap: 2 }}>
              <Button c={c} size="xs" variant="ghost" icon="ChevronsUpDown" label={t("Expand all")} onPress={() => setState({ q, all: true, map: {} })} />
              <Button c={c} size="xs" variant="ghost" icon="ChevronsDownUp" label={t("Collapse all")} onPress={() => setState({ q, all: false, map: {} })} />
            </View>
          ) : null
        }
      />
      {top.length ? (
        <View style={{ paddingTop: 6, paddingHorizontal: 2, paddingBottom: 30, gap: 10 }}>
          {top.map((ref) => (
            <TreeNode key={ref.key} c={c} agentRef={ref} groups={groups} depth={0} fold={fold} onOpen={onOpen} q={q} live={live} touch={touch} />
          ))}
        </View>
      ) : (
        <View style={{ borderRadius: 16, backgroundColor: k.well }}>
          {q ? <EmptyState c={c} compact art="compass" title={t("No matches.")} /> : <EmptyState c={c} compact art="radar" title={t("No agents.")} />}
        </View>
      )}
    </View>
  );
}

// ── Who talked to whom (4.13) ─────────────────────────────────────────────────────────────────

const GN_H = 38;
const GRAPH_MIN_COL = 168;
const LINE_W = 1.5;

type P = { x: number; y: number };
type Box = { left: number; top: number; w: number; h: number };

/** A line from `a` to `b` as one rotated view: no SVG in React Native, and a view is all a straight line needs. */
function Line({ a, b, color, width = LINE_W, arrow = true, style }: { a: P; b: P; color: string; width?: number; arrow?: boolean; style?: ViewStyle }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  if (len < 1) return null;
  const origin = "0px 50%" as unknown as ViewStyle["transformOrigin"];
  return (
    <>
      <View pointerEvents="none" style={[{ position: "absolute", left: a.x, top: a.y - width / 2, width: Math.max(0, len - (arrow ? 5 : 0)), height: width, backgroundColor: color, borderRadius: width / 2, transformOrigin: origin, transform: [{ rotate: `${angle}rad` }] }, style]} />
      {arrow ? (
        <View
          pointerEvents="none"
          style={[
            { position: "absolute", left: b.x - 7, top: b.y - 4, width: 0, height: 0, borderTopWidth: 4, borderBottomWidth: 4, borderLeftWidth: 7, borderTopColor: "transparent", borderBottomColor: "transparent", borderLeftColor: color, transformOrigin: "7px 4px" as unknown as ViewStyle["transformOrigin"], transform: [{ rotate: `${angle}rad` }] },
            style,
          ]}
        />
      ) : null}
    </>
  );
}

/** Where an edge leaves one node and meets the other: side to side across columns, top to bottom within one. */
function endpoints(a: Box, b: Box, shift: number): [P, P] {
  const ax = a.left + a.w / 2;
  const bx = b.left + b.w / 2;
  if (Math.abs(ax - bx) < 6) {
    const down = b.top > a.top;
    return [
      { x: ax + shift, y: down ? a.top + a.h : a.top },
      { x: bx + shift, y: down ? b.top : b.top + b.h },
    ];
  }
  const right = bx > ax;
  return [
    { x: right ? a.left + a.w : a.left, y: a.top + a.h / 2 + shift },
    { x: right ? b.left : b.left + b.w, y: b.top + b.h / 2 + shift },
  ];
}

/** The replay's track: press or drag to a message; its fill shows how far in you are. */
function StepSlider({ c, value, max, onChange, label }: { c: Colors; value: number; max: number; onChange: (step: number) => void; label: string }) {
  const [w, setW] = useState(0);
  const share = max > 1 ? (value - 1) / (max - 1) : 1;
  const at = (x: number) => (max > 1 && w > 0 ? 1 + Math.round(Math.max(0, Math.min(1, x / w)) * (max - 1)) : max);
  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 1, max, now: value }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onChange(clampStep(value + (e.nativeEvent.actionName === "increment" ? 1 : -1), max))}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(e) => onChange(at(e.nativeEvent.locationX))}
      onResponderMove={(e) => onChange(at(e.nativeEvent.locationX))}
      style={{ flex: 1, height: 24, justifyContent: "center", minWidth: 80 }}
    >
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1) }}>
        <View style={{ width: `${Math.round(share * 100)}%`, height: 4, borderRadius: 2, backgroundColor: c.accent }} />
      </View>
      <View pointerEvents="none" style={{ position: "absolute", left: Math.max(0, share * Math.max(0, w - 14)), top: 5, width: 14, height: 14, borderRadius: 7, backgroundColor: "#FFFFFF", ...edge("0 0 0 0.5px rgba(0,0,0,0.2), 0 1px 3px rgba(0,0,0,0.3)") }} />
    </View>
  );
}

/**
 * "Who talked to whom": every message the event log holds as an arrow between the two who
 * exchanged it, drawn only from that log, so the same log is the same picture. Replay it with play,
 * the slider or the left and right arrows; rest on a node to light it and who it spoke to; press
 * one to open its thread; copy the whole thing as a Mermaid diagram.
 */
export function MessageGraph({ c, hostId, touch, onOpen, isShown }: { c: Colors; hostId: string; touch: boolean; onOpen: (agentId: string) => void; isShown: () => boolean }) {
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const { events, path } = useEvents(hostId, "all", 60, 8_000);
  const count = events.length;
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [width, setWidth] = useState(0);
  const logRef = useRef<View>(null);
  const atEnd = useRef(true);
  const reduce = useReducedMotion();
  const fade = useFluid("opacity, background-color", 220);

  // A new message arrives while you are at the end: the end moves with it. Elsewhere you stay where you were.
  useEffect(() => {
    setStep((cur) => (atEnd.current || cur === 0 ? count : Math.min(cur, count)));
  }, [count]);
  useEffect(() => {
    atEnd.current = step >= count;
  }, [step, count]);
  const go = useCallback(
    (n: number) => {
      setPlaying(false);
      setStep(clampStep(n, count));
    },
    [count],
  );

  // Play: one message every 1.1 s, and a press on play at the end starts over.
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (stepRef.current >= count) setPlaying(false);
      else setStep(stepRef.current + 1);
    }, 1_100);
    return () => clearInterval(timer);
  }, [playing, count]);
  const play = () => {
    if (playing) return setPlaying(false);
    setStep((cur) => (cur >= count ? 1 : cur + 1));
    setPlaying(true);
  };

  // The left and right arrows step through it (web), while this graph is the one on screen.
  const shownRef = useRef(isShown);
  useEffect(() => {
    shownRef.current = isShown;
  }, [isShown]);
  useEffect(() => {
    if (touch) return;
    return installKeys((key) => {
      if (key.mod || key.alt || key.typing || key.dialog || (key.key !== "ArrowLeft" && key.key !== "ArrowRight") || !shownRef.current()) return false;
      go(stepRef.current + (key.key === "ArrowRight" ? 1 : -1));
      return true;
    });
  }, [touch, go]);

  const graph = useMemo(() => graphOf(events), [events]);
  const rows = Math.max(1, ...Array.from({ length: graph.cols }, (_, col) => graph.nodes.filter((n) => n.col === col).length));
  // Narrow panes scroll across instead of squeezing the columns into nothing.
  const canvasW = Math.max(width, graph.cols * GRAPH_MIN_COL);
  const canvasH = Math.min(560, Math.max(320, rows * 64 + 60));
  const nodeW = Math.min(176, Math.floor(canvasW / graph.cols) - 28);
  const boxes = useMemo(() => {
    const m = new Map<string, Box>();
    for (const n of graph.nodes) m.set(n.id, { left: Math.round(n.x * canvasW - nodeW / 2), top: Math.round(n.y * canvasH - GN_H / 2), w: nodeW, h: GN_H });
    return m;
  }, [graph, canvasW, canvasH, nodeW]);
  const { live, current } = liveAt(events, step);
  const near = focus ? neighbours(graph.edges, focus) : null;
  const both = (a: string, b: string) => graph.edges.some((e) => e.a === b && e.b === a);

  const nameOf = (id: string) => nodeName(id, events);
  const cur = step >= 1 && step <= count ? events[step - 1]! : null;
  const caption = cur ? eventCaption(cur) : null;
  const since = events[0] ? clockOf(events[0].at) : "";

  const copy = () => {
    void copyText(mermaidOf(events, nameOf))
      .then(() => toast.show(t("Copied the diagram.")))
      .catch(() => toast.error(t("Copy failed")));
  };

  if (!count) {
    return (
      <View style={{ borderRadius: 16, backgroundColor: k.well }}>
        <EmptyState c={c} art="radar" title={t("No messages yet")} hint={t("When you, the captain and your threads start handing work to each other, it is drawn here from the event log.")} />
      </View>
    );
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }}>{t("Who talked to whom")}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {t("Drawn only from the event log, so the same log always draws the same graph. {n} messages since {time}.", { n: count, time: since })}
          </Text>
        </View>
        <View ref={logRef}>
          <Button c={c} size="xs" variant="ghost" icon="FileText" label={t("Event log")} onPress={() => setLogOpen(true)} />
        </View>
        <Button c={c} size="xs" variant="ghost" icon="Copy" label={t("Copy as Mermaid")} onPress={copy} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} scrollEnabled={canvasW > width} contentContainerStyle={{ minWidth: "100%" }}>
        <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ width: width ? canvasW : "100%", height: canvasH, borderRadius: 16, backgroundColor: k.well, overflow: "hidden" }}>
          {width > 0 ? (
            <>
              {graph.edges.map((e) => {
                const A = boxes.get(e.a);
                const B = boxes.get(e.b);
                if (!A || !B) return null;
                const on = e.ks.some((n) => n <= step);
                const isCur = e.ks.includes(step);
                const lit = !focus || e.a === focus || e.b === focus;
                const [p0, p1] = endpoints(A, B, both(e.a, e.b) ? (e.a < e.b ? -6 : 6) : 0);
                const color = isCur ? c.accent : on ? alpha(c.foregroundMuted, lit ? 0.7 : 0.18) : alpha(c.foreground, 0.07);
                const shown = e.ks.filter((n) => n <= step);
                const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
                return (
                  <View key={`${e.a}>${e.b}`} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                    <Line a={p0} b={p1} color={color} width={isCur ? 2 : LINE_W} style={reduce ? undefined : fade} />
                    {shown.length ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("Jump to message {n}", { n: shown[shown.length - 1]! })}
                        onPress={() => go(shown[shown.length - 1]!)}
                        hitSlop={6}
                        style={[{ position: "absolute", left: mid.x - 14, top: mid.y - 9, minWidth: 28, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: isCur ? c.accent : k.raised, opacity: lit ? 1 : 0.25, ...edge(isCur ? "none" : `0 0 0 1px ${k.line2}`) } as ViewStyle, reduce ? null : fade]}
                      >
                        <Text style={{ color: isCur ? c.accentForeground : c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{shown.length > 3 ? `${shown.slice(-2).join("·")}+${shown.length - 2}` : shown.join("·")}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
              {graph.nodes.map((n) => {
                const box = boxes.get(n.id)!;
                const isLive = live.has(n.id);
                const isCur = !!current && current.includes(n.id);
                const dim = near ? !near.has(n.id) : false;
                const agent = n.id !== YOU && n.id !== FARO;
                return (
                  <Pressable
                    key={n.id}
                    accessibilityRole="button"
                    accessibilityLabel={agent ? t("Open {title}", { title: n.name }) : n.name}
                    disabled={!agent}
                    onPress={() => onOpen(n.id)}
                    onHoverIn={() => setFocus(n.id)}
                    onHoverOut={() => setFocus((f) => (f === n.id ? null : f))}
                    onFocus={() => setFocus(n.id)}
                    onBlur={() => setFocus((f) => (f === n.id ? null : f))}
                    style={[{ position: "absolute", left: box.left, top: box.top, width: box.w, height: box.h, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, borderRadius: 10, backgroundColor: k.raised, opacity: dim ? 0.3 : isLive || step === 0 ? 1 : 0.5, ...edge(isCur ? `0 0 0 1.5px ${c.accent}` : `0 0 0 1px ${k.line2}`) } as ViewStyle, reduce ? null : fade]}
                  >
                    {n.id === YOU ? <Icon name="User" size={14} color={c.foreground} /> : n.id === FARO ? <Icon name="ShieldCheck" size={14} color={c.foreground} /> : <Mark seed={n.id} size={14} />}
                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
                      {n.name}
                    </Text>
                  </Pressable>
                );
              })}
            </>
          ) : null}
        </View>
      </ScrollView>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <IconButton c={c} icon={playing ? "Pause" : "Play"} size={28} label={playing ? t("Pause") : t("Replay")} onPress={play} />
        <StepSlider c={c} value={Math.max(1, step)} max={count} onChange={go} label={t("Message")} />
        <Text style={{ minWidth: 52, textAlign: "right", color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{`${step} / ${count}`}</Text>
      </View>
      <View style={{ minHeight: 38, flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: 6, paddingHorizontal: 2 }} accessibilityLiveRegion="polite">
        {cur ? (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{clockOf(cur.at)}</Text>
            <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{nameOf(cur.from)}</Text>
            <Icon name="ArrowRight" size={13} color={c.foregroundMuted} />
            <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{nameOf(cur.to)}</Text>
            <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>{caption?.say ? t(caption.say.text, caption.say.vars) : caption?.plain ? `“${caption.plain}”` : ""}</Text>
          </>
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("Press play, or drag to a message.")}</Text>
        )}
      </View>

      <Popover c={c} open={logOpen} onClose={() => setLogOpen(false)} anchor={logRef} compact={touch} width={560} maxHeight={460} align="end" label={t("Event log")}>
        <PopHeader c={c} title={path ? path : t("Event log")} right={t("{n} lines", { n: count })} />
        <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false}>
          <View style={{ paddingHorizontal: 10, paddingBottom: 6, gap: 3 }}>
            {events.slice(-40).map((e, i, all) => (
              <Text key={`${e.at}:${i}`} numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                {JSON.stringify({ seq: count - all.length + i + 1, at: clockOf(e.at), from: nameOf(e.from), to: nameOf(e.to), text: e.text })}
              </Text>
            ))}
          </View>
        </ScrollView>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, paddingHorizontal: 10, paddingTop: 4, paddingBottom: 8, fontFamily: SANS }}>{t("The graph reads only this log: the same lines draw the same graph.")}</Text>
      </Popover>
    </View>
  );
}
