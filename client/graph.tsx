/**
 * Mission Control's tree: who started whom, live. Captain → workers → critics, council chair →
 * seats, judge → arena candidates. Each node shows its state, time, model, context and diff; a
 * node with children can archive its finished part, or stop the whole subtree (Paseo has no
 * cancel, so stopping archives).
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, useRpc, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { COUNCIL_META, SWARM_META, archiveTree } from "../shared/contracts";
import { readRecap } from "../shared/recap";
import { MONO, R, SANS, agentBucket, ago, alpha, bucketTone, byActivity, folderName, hairline, modelLabel, roleLabel, type Colors, type Hover } from "./tokens";
import { Chip, DiffStat, Dot, Elapsed, IconButton, Label, Mark, listGlass, useArm, useEase } from "./ui";
import { Chevron, Collapse, useTooltip } from "./motion";
import { useT } from "./i18n";
import { EmptyState } from "./art";

type Meta = Readonly<Record<string, unknown>> | null | undefined;
const str = (m: Meta, k: string): string | null => (typeof m?.[k] === "string" ? (m[k] as string) : null);

/** Mission's search, shared by the board and the tree: title, project folder or provider; `q` is already lowercase. */
export function agentMatches(a: Pick<PluginAgentSnapshot, "title" | "cwd" | "provider">, q: string): boolean {
  if (!q) return true;
  return `${a.title?.trim() || "Untitled"} ${folderName(a.cwd)} ${a.provider}`.toLowerCase().includes(q);
}

/** A small button holding one chevron that turns: a tree node's fold, a card's. */
export function FoldButton({ c, open, label, onPress, size = 20, from = 0, to = 180 }: { c: Colors; open: boolean; label: string; onPress: () => void; size?: number; from?: number; to?: number }) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={(st) => [{
        width: size,
        height: size,
        borderRadius: R.control,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent",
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

/** Indent per level; a node's chevron is centred on `guideX(depth)`, where its children's guide runs. */
const STEP = 20;
const guideX = (depth: number) => 8 + depth * STEP + STEP / 2;

function TreeNode({
  c,
  agentRef,
  groups,
  depth,
  last,
  fold,
  onOpen,
  q,
}: {
  c: Colors;
  agentRef: AgentRef;
  groups: Groups;
  depth: number;
  /** Last of its siblings: its guide ends in an elbow instead of running on. */
  last: boolean;
  fold: Fold;
  onOpen: (id: string, host: string) => void;
  q: string;
}) {
  const t = useT();
  const agent = useAgent(agentRef);
  const ws = useWorkspace(agent?.workspaceId ?? "");
  const act = useRpc(archiveTree);
  const toast = useToast();
  const stopArm = useArm();
  const [busy, setBusy] = useState(false);
  const ease = useEase("transform, background-color", 140);
  const fade = useEase("opacity", 180);
  if (!agent) return null;
  const arena = str(agent.metadata as Meta, "faro.arena");
  const allKids = [...(groups.get(agent.id) ?? []), ...(arena ? (groups.get(`swarm:${arena}`) ?? []) : [])];
  // Searching hides the branches with no match under them.
  const kids = fold.keep ? allKids.filter((k) => fold.keep!.has(k.id)) : allKids;
  const open = kids.length > 0 && fold.isOpen(agent.id, depth);
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  const roleName = roleLabel(str(agent.metadata as Meta, "faro.role"));
  const role = roleName ? t(roleName) : null;
  const share = readRecap(agent.metadata)?.context ?? null;
  const running = agent.status === "running" || agent.status === "initializing";
  // A diff belongs to the workspace: show it on the topmost node of each workspace only.
  const showDiff = depth === 0 && ws?.diffStat && (ws.diffStat.additions || ws.diffStat.deletions);
  // Ancestors shown only to reach a match step back.
  const matches = !q || agentMatches(agent, q);
  const line = hairline(c);
  const px = guideX(depth - 1);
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
  // Guides: a line from each parent's chevron down to its children, ending in an elbow at the last.
  const rule = { position: "absolute", backgroundColor: line } as const;
  // A leaf has no chevron, so its elbow runs on to the mark.
  const elbow = (kids.length ? STEP / 2 : STEP / 2 + STEP + 8) - 3;
  return (
    <View>
      {depth > 0 && !last ? <View pointerEvents="none" style={[rule, { left: px, top: 0, bottom: 0, width: 1 }]} /> : null}
      <View>
        {depth > 0 ? (
          <View
            pointerEvents="none"
            style={
              last
                ? { position: "absolute", left: px, top: 0, bottom: "50%", width: elbow, borderLeftWidth: 1, borderBottomWidth: 1, borderColor: line, borderBottomLeftRadius: 6 }
                : [rule, { left: px, top: "50%", marginTop: -1, width: elbow, height: 1 }]
            }
          />
        ) : null}
        {kids.length ? <View pointerEvents="none" style={[rule, { left: guideX(depth), top: "50%", marginTop: STEP / 2, bottom: 0, width: 1, opacity: open ? 1 : 0 }, fade]} /> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Open {title}", { title: agent.title?.trim() || t("agent") })}
          onPress={() => onOpen(agent.id, agent.hostId)}
          style={(st) => [{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingVertical: 6,
            paddingRight: 8,
            paddingLeft: 8 + depth * STEP,
            borderRadius: R.control,
            opacity: matches ? 1 : 0.45,
            backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
            transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
          }, ease]}
        >
          {kids.length ? (
            <FoldButton c={c} open={open} from={-90} to={0} label={open ? t("Collapse") : t("Expand")} onPress={() => fold.toggle(agent.id, depth)} />
          ) : (
            <View style={{ width: STEP }} />
          )}
          <Mark seed={agent.id} size={18} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>
              {agent.title?.trim() || t("Untitled")}
            </Text>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
              {[role, modelLabel(agent.provider, agent.model), t(tone.label).toLowerCase(), share !== null ? t("ctx {pct}%", { pct: Math.round(share * 100) }) : null, allKids.length ? t("{n} under", { n: allKids.length }) : null].filter(Boolean).join("  ·  ")}
            </Text>
          </View>
          {showDiff ? <DiffStat c={c} add={ws!.diffStat!.additions} del={ws!.diffStat!.deletions} size={11} /> : null}
          {running ? (
            <Elapsed since={agent.lastActivityAt} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }} />
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{t(ago(agent.lastActivityAt))}</Text>
          )}
          <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
          {allKids.length ? (
            <>
              <IconButton c={c} icon="Archive" label={t("Archive the finished agents in this subtree")} size={22} busy={busy} onPress={() => void group(true)} />
              {stopArm.armed ? (
                <ArmedArchive c={c} label={t("Archive subtree?")} accessibilityLabel={t("Tap again: archive the whole subtree, running agents too")} onPress={() => void group(false)} />
              ) : (
                <IconButton c={c} icon="ArchiveX" tone={c.statusDanger} label={t("Archive the whole subtree, running agents too")} size={22} disabled={busy} onPress={() => void group(false)} />
              )}
            </>
          ) : null}
        </Pressable>
      </View>
      {kids.length ? (
        <Collapse open={open}>
          {kids.map((k, i) => (
            <TreeNode key={k.key} c={c} agentRef={k} groups={groups} depth={depth + 1} last={i === kids.length - 1} fold={fold} onOpen={onOpen} q={q} />
          ))}
        </Collapse>
      ) : null}
    </View>
  );
}

/** The armed second tap of "archive the whole subtree": says what it will do, in the danger tone. */
function ArmedArchive({ c, label, accessibilityLabel, onPress }: { c: Colors; label: string; accessibilityLabel: string; onPress: () => void }) {
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: 22,
        paddingHorizontal: 8,
        borderRadius: R.chip,
        backgroundColor: alpha(c.statusDanger, (st as Hover).hovered ? 0.2 : 0.12),
        transform: [{ scale: (st as Hover).pressed ? 0.96 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name="ArchiveX" size={12} color={c.statusDanger} />
      <Text numberOfLines={1} style={{ color: c.statusDanger, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>
        {label}
      </Text>
    </Pressable>
  );
}

type FoldState = { q: string; all: boolean | null; map: Readonly<Record<string, boolean>> };

export function AgentTree({ c, onOpen, q, count }: { c: Colors; onOpen: (id: string, host: string) => void; q: string; count: number }) {
  const t = useT();
  const grouped = useAgents({ where: (a) => !a.background, orderBy: byActivity, groupBy: (a) => treeParent(a as never) });
  const groups = useMemo(() => new Map(grouped.map((g) => [String(g.key), g.items])), [grouped]);
  // Judges claim their arena's candidates; an arena without a judge yet shows at the top level.
  const judged = useAgents({ where: (a) => typeof (a.metadata as Meta)?.["faro.arena"] === "string", groupBy: (a) => String((a.metadata as Meta)?.["faro.arena"]) });
  const judgedSet = useMemo(() => new Set(judged.map((g) => String(g.key))), [judged]);
  const hits = useAgents({ where: (a) => !!q && !a.background && agentMatches(a, q) });
  // Searching keeps each match and the chain above it: its parent, its arena's judge, and so on up.
  const keep = useMemo(() => {
    if (!q) return null;
    const parentOf = new Map<string, string>();
    for (const [key, refs] of groups) for (const r of refs) parentOf.set(r.id, key);
    const judges = new Map(judged.map((g) => [String(g.key), g.items]));
    const out = new Set<string>();
    const stack = hits.map((r) => r.id);
    while (stack.length) {
      const id = stack.pop()!;
      if (out.has(id)) continue;
      out.add(id);
      const up = parentOf.get(id);
      if (!up || up === "root") continue;
      if (up.startsWith("swarm:")) for (const j of judges.get(up.slice(6)) ?? []) stack.push(j.id);
      else stack.push(up);
    }
    return out;
  }, [q, groups, judged, hits]);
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
  return (
    <View style={{ gap: 8 }}>
      <Label
        c={c}
        count={count}
        trailing={
          nested && top.length ? (
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Chip c={c} flat icon="ChevronsUpDown" label={t("Expand all")} onPress={() => setState({ q, all: true, map: {} })} />
              <Chip c={c} flat icon="ChevronsDownUp" label={t("Collapse all")} onPress={() => setState({ q, all: false, map: {} })} />
            </View>
          ) : null
        }
      >
        {t("Agent tree")}
      </Label>
      {top.length ? (
        <View style={[listGlass(c), { borderRadius: R.card, padding: 6 }]}>
          {top.map((ref, i) => (
            <TreeNode key={ref.key} c={c} agentRef={ref} groups={groups} depth={0} last={i === top.length - 1} fold={fold} onOpen={onOpen} q={q} />
          ))}
        </View>
      ) : (
        <View style={[listGlass(c), { borderRadius: R.card }]}>
          {q ? <EmptyState c={c} compact art="compass" title={t("No matches.")} /> : <EmptyState c={c} compact art="radar" title={t("No agents.")} />}
        </View>
      )}
    </View>
  );
}
