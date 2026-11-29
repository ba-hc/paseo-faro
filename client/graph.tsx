/**
 * Mission Control's tree: who started whom, live. Captain → workers → critics, council chair →
 * seats, judge → arena candidates. Each node shows its state, time, model, context and diff; a
 * node with children can archive its finished part, or stop the whole subtree (Paseo has no
 * cancel, so stopping archives).
 */
import { useAgent, useAgents, useRpc, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { COUNCIL_META, SWARM_META, archiveTree } from "../shared/contracts";
import { readRecap } from "../shared/recap";
import { MONO, R, SANS, agentBucket, ago, alpha, bucketTone, byActivity, modelLabel, roleLabel, type Colors, type Hover } from "./tokens";
import { DiffStat, Dot, Elapsed, IconButton, Mark, listGlass, useArm } from "./ui";
import { useT } from "./i18n";

type Meta = Readonly<Record<string, unknown>> | null | undefined;
const str = (m: Meta, k: string): string | null => (typeof m?.[k] === "string" ? (m[k] as string) : null);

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

function TreeNode({ c, agentRef, groups, depth, onOpen, q }: { c: Colors; agentRef: AgentRef; groups: Groups; depth: number; onOpen: (id: string, host: string) => void; q: string }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const ws = useWorkspace(agent?.workspaceId ?? "");
  const act = useRpc(archiveTree);
  const toast = useToast();
  const stopArm = useArm();
  const [open, setOpen] = useState(depth < 2);
  const [busy, setBusy] = useState(false);
  if (!agent) return null;
  const arena = str(agent.metadata as Meta, "faro.arena");
  const kids = [...(groups.get(agent.id) ?? []), ...(arena ? (groups.get(`swarm:${arena}`) ?? []) : [])];
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  const role = roleLabel(str(agent.metadata as Meta, "faro.role"));
  const share = readRecap(agent.metadata)?.context ?? null;
  const running = agent.status === "running" || agent.status === "initializing";
  // A diff belongs to the workspace: show it on the topmost node of each workspace only.
  const showDiff = depth === 0 && ws?.diffStat && (ws.diffStat.additions || ws.diffStat.deletions);
  const matches = !q || (agent.title ?? "").toLowerCase().includes(q);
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
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Open {title}", { title: agent.title?.trim() || t("agent") })}
        onPress={() => onOpen(agent.id, agent.hostId)}
        style={(st) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: 6,
          paddingRight: 8,
          paddingLeft: 8 + depth * 20,
          borderRadius: R.control,
          opacity: matches ? 1 : 0.45,
          backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
        })}
      >
        {kids.length ? (
          <IconButton c={c} icon={open ? "ChevronDown" : "ChevronRight"} label={open ? t("Collapse") : t("Expand")} size={20} onPress={() => setOpen((v) => !v)} />
        ) : (
          <View style={{ width: 20 }} />
        )}
        <Mark seed={agent.id} size={18} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>
            {agent.title?.trim() || t("Untitled")}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {[role, modelLabel(agent.provider, agent.model), t(tone.label).toLowerCase(), share !== null ? t("ctx {pct}%", { pct: Math.round(share * 100) }) : null, kids.length ? t("{n} under", { n: kids.length }) : null].filter(Boolean).join("  ·  ")}
          </Text>
        </View>
        {showDiff ? <DiffStat c={c} add={ws!.diffStat!.additions} del={ws!.diffStat!.deletions} size={11} /> : null}
        {running ? (
          <Elapsed since={agent.lastActivityAt} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }} />
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{ago(agent.lastActivityAt)}</Text>
        )}
        <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
        {kids.length ? (
          <>
            <IconButton c={c} icon="Archive" label={t("Archive the finished agents in this subtree")} size={22} busy={busy} onPress={() => void group(true)} />
            <IconButton c={c} icon={stopArm.armed ? "OctagonX" : "Square"} label={stopArm.armed ? t("Tap again: archive the whole subtree, running agents too") : t("Stop the subtree")} size={22} disabled={busy} onPress={() => void group(false)} />
          </>
        ) : null}
      </Pressable>
      {open
        ? kids.map((k) => <TreeNode key={k.key} c={c} agentRef={k} groups={groups} depth={depth + 1} onOpen={onOpen} q={q} />)
        : null}
    </View>
  );
}

export function AgentTree({ c, onOpen, q }: { c: Colors; onOpen: (id: string, host: string) => void; q: string }) {
  const t = useT();
  const grouped = useAgents({ where: (a) => !a.background, orderBy: byActivity, groupBy: (a) => treeParent(a as never) });
  const groups = useMemo(() => new Map(grouped.map((g) => [String(g.key), g.items])), [grouped]);
  // Judges claim their arena's candidates; an arena without a judge yet shows at the top level.
  const judged = useAgents({ where: (a) => typeof (a.metadata as Meta)?.["faro.arena"] === "string", groupBy: (a) => String((a.metadata as Meta)?.["faro.arena"]) });
  const judgedSet = useMemo(() => new Set(judged.map((g) => String(g.key))), [judged]);
  const roots = [
    ...(groups.get("root") ?? []),
    ...[...groups.entries()].filter(([k]) => k.startsWith("swarm:") && !judgedSet.has(k.slice(6))).flatMap(([, v]) => v),
  ];
  // Children whose parent is archived or gone would vanish: they show at the top level too.
  const known = new Set<string>([...groups.values()].flat().map((r) => r.id));
  const orphans = [...groups.entries()].filter(([k]) => k !== "root" && !k.startsWith("swarm:") && !known.has(k)).flatMap(([, v]) => v);
  const top = [...roots, ...orphans];
  if (!top.length) {
    return (
      <View style={[listGlass(c), { borderRadius: R.card, paddingVertical: 18, alignItems: "center" }]}>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{t("No agents.")}</Text>
      </View>
    );
  }
  return (
    <View style={[listGlass(c), { borderRadius: R.card, padding: 6 }]}>
      {top.map((ref) => (
        <TreeNode key={ref.key} c={c} agentRef={ref} groups={groups} depth={0} onOpen={onOpen} q={q} />
      ))}
    </View>
  );
}
