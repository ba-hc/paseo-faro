/**
 * Home's agent graph: Faro, then each project worked on in the last day, then its threads, then the
 * workers each thread started. A left-to-right tree drawn with hairline elbows (plain views, so it
 * looks the same on web and phones). Every node is a live view of the app's own state.
 */
import { useAgent, useAgents, useWorkspace, useWorkspaces, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { ROUTE_META } from "../shared/contracts";
import { prettyModel } from "../shared/home";
import { agentView, statusColor, workspaceStatus } from "./data";
import { t } from "./i18n";
import { Card, CardHead, Dot, Ico, T, alpha, hairline, type C } from "./kit";

const DAY = 24 * 3600 * 1000;
const MAX_PROJECTS = 5;
const MAX_THREADS = 4;
const MAX_WORKERS = 5;
const EDGE = 18;

const activity = (w: PluginWorkspaceSnapshot) => Date.parse(w.statusEnteredAt ?? w.lastPromptAt ?? w.createdAt ?? "") || 0;
const live = (w: PluginWorkspaceSnapshot) => w.indicator === "running" || w.indicator === "needs_input" || w.indicator === "failed";
const recentRoot = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt && !w.parentWorkspace && (live(w) || Date.now() - activity(w) < DAY);
const byActivity = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => activity(b) - activity(a);
const groupByProject = (w: PluginWorkspaceSnapshot) => ({ key: w.project.key, title: w.projectDisplayName });
const isChildSpace = (w: PluginWorkspaceSnapshot) => !!w.parentWorkspace && !w.archivingAt;
const byParent = (w: PluginWorkspaceSnapshot) => w.parentWorkspace?.id ?? "";
const isHelper = (a: PluginAgentSnapshot) => !!a.parentAgentId && a.status !== "closed";
const byWorkspace = (a: PluginAgentSnapshot) => a.workspaceId;

/** The status dot; an idle thread's ring stays visible on dark themes. */
const dotColor = (c: C, status: Parameters<typeof statusColor>[1]) => (status === "idle" ? alpha(c.foreground, 0.35) : statusColor(c, status));

type Open = { workspace: (ref: WorkspaceRef) => void; agent: (ref: AgentRef) => void };
/** Each thread's workers, read once for the whole graph: child workspaces and helper agents by parent. */
type Crew = { spaces: ReadonlyMap<string, readonly WorkspaceRef[]>; helpers: ReadonlyMap<string, readonly AgentRef[]> };
const NONE: readonly never[] = [];

/**
 * Home's card for the graph, only while a thread has workers: without them the tree is the sidebar again.
 * A worker counts while it is open (a helper agent) or its workspace is (a child space).
 */
export function AgentGraphCard({ c, hostId, open }: { c: C; hostId: string; open: Open }) {
  const spaces = useWorkspaces({ hosts: [hostId], where: isChildSpace });
  const helpers = useAgents({ hosts: [hostId], where: isHelper });
  if (!spaces.length && !helpers.length) return null;
  return (
    <Card c={c}>
      <CardHead c={c} title={t("Agent graph")} note={t("last 24 hours")} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={{ paddingVertical: 4, paddingRight: 16 }}>
          <AgentGraph c={c} hostId={hostId} open={open} />
        </View>
      </ScrollView>
    </Card>
  );
}

export function AgentGraph({ c, hostId, open }: { c: C; hostId: string; open: Open }) {
  const groups = useWorkspaces({ hosts: [hostId], where: recentRoot, orderBy: byActivity, groupBy: groupByProject });
  const spaceGroups = useWorkspaces({ hosts: [hostId], where: isChildSpace, orderBy: byActivity, groupBy: byParent });
  const helperGroups = useAgents({ hosts: [hostId], where: isHelper, groupBy: byWorkspace });
  const crew: Crew = {
    spaces: new Map(spaceGroups.map((g) => [g.key, g.items])),
    helpers: new Map(helperGroups.map((g) => [g.key, g.items])),
  };
  if (!groups.length) {
    return (
      <T c={c} size="small" muted>
        {t("Nothing in the last day. Threads and the workers they start show up here.")}
      </T>
    );
  }
  const shown = groups.slice(0, MAX_PROJECTS);
  return (
    <Tree
      c={c}
      node={<Node c={c} icon="Sparkles" label="Faro" tone={c.accent} strong />}
      kids={[
        ...shown.map((g) => (
          <Tree
            key={g.key}
            c={c}
            node={<Node c={c} icon="Folder" label={g.title ?? t("Project")} note={g.items.length > 1 ? String(g.items.length) : null} strong />}
            kids={[
              ...g.items.slice(0, MAX_THREADS).map((ref) => <ThreadBranch key={ref.key} c={c} wsRef={ref} crew={crew} open={open} />),
              ...(g.items.length > MAX_THREADS ? [<Node key="more" c={c} label={t("+{count} more", { count: g.items.length - MAX_THREADS })} faint />] : []),
            ]}
          />
        )),
        ...(groups.length > MAX_PROJECTS ? [<Node key="more" c={c} label={t("+{count} more", { count: groups.length - MAX_PROJECTS })} faint />] : []),
      ]}
    />
  );
}

/** A thread and the workers it started: child workspaces, and helper agents inside its own. */
function ThreadBranch({ c, wsRef, crew, open }: { c: C; wsRef: WorkspaceRef; crew: Crew; open: Open }) {
  const w = useWorkspace(wsRef, (x) => ({ title: x.title || x.name, indicator: x.indicator, id: x.id }), (a, b) => a?.title === b?.title && a?.indicator === b?.indicator);
  const childSpaces = crew.spaces.get(wsRef.id) ?? NONE;
  const helpers = crew.helpers.get(wsRef.id) ?? NONE;
  if (!w) return null;
  const status = workspaceStatus(w);
  const kids: ReactNode[] = [
    ...childSpaces.slice(0, MAX_WORKERS).map((ref) => <WorkerSpace key={ref.key} c={c} wsRef={ref} open={open} />),
    ...helpers.slice(0, Math.max(0, MAX_WORKERS - childSpaces.length)).map((ref) => <WorkerAgent key={ref.key} c={c} agentRef={ref} open={open} />),
  ];
  const extra = childSpaces.length + helpers.length - kids.length;
  if (extra > 0) kids.push(<Node key="more" c={c} label={t("+{count} more", { count: extra })} faint />);
  return <Tree c={c} node={<Node c={c} dot={dotColor(c, status)} hollow={status === "idle"} label={w.title} onPress={() => open.workspace(wsRef)} />} kids={kids} />;
}

function WorkerSpace({ c, wsRef, open }: { c: C; wsRef: WorkspaceRef; open: Open }) {
  const w = useWorkspace(wsRef, (x) => ({ title: x.title || x.name, indicator: x.indicator }), (a, b) => a?.title === b?.title && a?.indicator === b?.indicator);
  if (!w) return null;
  const status = workspaceStatus(w);
  return <Node c={c} dot={dotColor(c, status)} hollow={status === "idle"} label={w.title} small onPress={() => open.workspace(wsRef)} />;
}

/** Only what a worker node draws, so a streaming worker does not redraw the graph on every token. */
const pickWorker = (a: PluginAgentSnapshot) => ({ title: a.title, status: a.status, requiresAttention: a.requiresAttention, attentionReason: a.attentionReason, metadata: a.metadata, model: a.model, provider: a.provider });
type WorkerPick = ReturnType<typeof pickWorker>;
const sameWorker = (x: WorkerPick | null, y: WorkerPick | null) =>
  !!x && !!y && x.title === y.title && x.status === y.status && x.requiresAttention === y.requiresAttention && x.attentionReason === y.attentionReason && x.metadata === y.metadata && x.model === y.model;

function WorkerAgent({ c, agentRef, open }: { c: C; agentRef: AgentRef; open: Open }) {
  const a = useAgent(agentRef, pickWorker, sameWorker);
  if (!a) return null;
  const status = agentView(a).status;
  const lane = a.metadata[ROUTE_META.lane];
  return <Node c={c} dot={dotColor(c, status)} hollow={status === "idle"} label={a.title || (typeof lane === "string" ? lane : prettyModel(a.model ?? a.provider))} note={typeof lane === "string" ? lane : null} small onPress={() => open.agent(agentRef)} />;
}


/** A node with its children to the right, joined by elbows. */
function Tree({ c, node, kids }: { c: C; node: ReactNode; kids: ReactNode[] }) {
  const list = kids.filter(Boolean);
  if (!list.length) return <View style={{ alignSelf: "flex-start" }}>{node}</View>;
  const line = alpha(c.foreground, 0.16);
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      {node}
      <View style={{ width: EDGE / 2, height: 1, backgroundColor: line }} />
      <View>
        {list.map((kid, i) => (
          <View key={i} style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ width: EDGE, alignSelf: "stretch" }}>
              {list.length > 1 ? <View style={{ position: "absolute", left: 0, width: 1, top: i === 0 ? "50%" : 0, bottom: i === list.length - 1 ? "50%" : 0, backgroundColor: line }} /> : null}
              <View style={{ position: "absolute", left: 0, right: 0, top: "50%", height: 1, backgroundColor: line }} />
            </View>
            <View style={{ paddingVertical: 3 }}>{kid}</View>
          </View>
        ))}
      </View>
    </View>
  );
}

function Node({
  c,
  label,
  note,
  icon,
  dot,
  hollow,
  tone,
  strong,
  small,
  faint,
  onPress,
}: {
  c: C;
  label: string;
  note?: string | null;
  icon?: string;
  dot?: string;
  hollow?: boolean;
  tone?: string;
  strong?: boolean;
  small?: boolean;
  faint?: boolean;
  onPress?: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered;
        return {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: small ? 24 : 28,
          maxWidth: small ? 190 : 220,
          paddingHorizontal: 9,
          borderRadius: 8,
          borderWidth: faint ? 0 : 1,
          borderColor: tone ? alpha(tone, 0.35) : hairline(c),
          backgroundColor: tone ? alpha(tone, 0.1) : hovered && onPress ? alpha(c.foreground, 0.05) : faint ? "transparent" : c.surface1,
        };
      }}
    >
      {icon ? <Ico name={icon} size={12} color={tone ?? c.foregroundMuted} /> : null}
      {dot ? <Dot color={dot} hollow={hollow} size={hollow ? 6 : 7} /> : null}
      <T c={c} size={small ? "tiny" : "small"} weight={strong ? "600" : "400"} muted={faint} lines={1} color={tone} style={{ flexShrink: 1 }}>
        {label}
      </T>
      {note ? (
        <T c={c} size="tiny" muted lines={1} style={{ flexShrink: 2 }}>
          {note}
        </T>
      ) : null}
    </Pressable>
  );
}
