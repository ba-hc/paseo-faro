import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useWorkspace,
  type AgentRef,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { LABEL_ROLE, ROLE_CRITIC, ROUTE_META, gitSummary, listProfiles, routeTask } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import { MONO, R, T, agentBucket, ago, bucketTone, modelLabel, type Colors, type Hover } from "./tokens";
import { shareNavigation } from "./nav";
import { Chip, DiffStat, Dot, IconButton, Label, Loading, Mark } from "./ui";

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "muted"> = { A: "success", D: "danger", M: "warning", R: "warning" };

function AgentLine({ agentRef, c, onOpen }: { agentRef: AgentRef; c: Colors; onOpen: (id: string, host: string) => void }) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${agent.title ?? "agent"}`}
      onPress={() => onOpen(agent.id, agent.hostId)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        paddingVertical: 7,
        paddingHorizontal: 8,
        paddingLeft: agent.parentAgentId ? 24 : 8,
        borderRadius: R.control,
        backgroundColor: (s as Hover).hovered ? c.surface2 : "transparent",
      })}
    >
      <Mark seed={agent.id} size={18} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>
          {agent.title?.trim() || "Untitled"}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {`${modelLabel(agent.provider, agent.model)}  ·  ${tone.label.toLowerCase()}  ·  ${ago(agent.lastActivityAt)}`}
        </Text>
      </View>
      <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
    </Pressable>
  );
}

export function OverviewPanel({ theme, workspaceId, navigation, host }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  shareNavigation(navigation);
  const paseo = usePaseo();
  const toast = useToast();
  const ws = useWorkspace(workspaceId);
  const git = useRpc(gitSummary);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const agents = useAgents({
    where: (a) => a.workspaceId === workspaceId && !a.background,
    orderBy: (a, b) => (a.parentAgentId ? 1 : 0) - (b.parentAgentId ? 1 : 0) || b.lastActivityAt.localeCompare(a.lastActivityAt),
  });
  const lead = useAgents({ where: (a) => a.workspaceId === workspaceId && !a.background && !a.parentAgentId, orderBy: ["lastActivityAt", "desc"] })[0];
  const leadProvider = useAgent(lead ?? "", (a) => a.provider);
  const cwd = ws?.directory ?? "";
  const busy = useAgents({ where: (a) => a.workspaceId === workspaceId && a.status === "running" }).length > 0;

  const summary = useQuery({
    queryKey: ["faro-git", host.id, cwd],
    queryFn: () => git({ cwd }),
    enabled: !!cwd,
    refetchInterval: busy ? 6_000 : 30_000,
  });
  const diffKey = `${ws?.diffStat?.additions ?? 0}:${ws?.diffStat?.deletions ?? 0}`;
  useEffect(() => {
    if (cwd) void summary.refetch();
    // Refresh when Paseo reports a different diff for this workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffKey]);

  const send = async (text: string, done: string) => {
    if (!lead) {
      toast.error("No main agent here");
      return;
    }
    try {
      await paseo.agents.ref(lead).send(text, { activeTurnBehavior: "steer" });
      toast.show(done);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  /**
   * One critic, or two from different vendors so their blind spots differ. Faro routes them away
   * from the vendor that wrote the code, to whichever subscription has quota.
   */
  const critic = async (count: 1 | 2) => {
    try {
      type Pickable = { name: string; config: { provider: string; thinkingOptionId?: string }; metadata: Record<string, string> };
      let picked: Pickable[] = [];
      try {
        const route = await fetchRoute({ kind: "review", avoidVendors: leadProvider ? [vendorOf(leadProvider, null)] : [], count });
        picked = route.picks
          .filter((p) => p.score > -5)
          .map((p) => ({
            name: p.label,
            config: { provider: p.key, ...(p.thinking ? { thinkingOptionId: p.thinking } : {}) },
            metadata: { [ROUTE_META.lane]: p.label, [ROUTE_META.kind]: "review", [ROUTE_META.why]: p.reasons.slice(0, 3).join("; ") },
          }));
      } catch {
        // Fall back to the host's profiles below.
      }
      if (picked.length === 0) {
        const data = await fetchProfiles({});
        const first = data.profiles.find((x) => x.id === data.defaultId) ?? data.profiles[0];
        if (!first) throw new Error("No agent profiles.");
        const vendor = (provider: string) => provider.split("/")[0] ?? provider;
        const second = count === 2 ? data.profiles.find((x) => vendor(x.provider) !== vendor(first.provider)) : undefined;
        picked = (second ? [first, second] : [first]).map((p) => ({
          name: p.name,
          config: { provider: p.provider, ...(p.thinkingOptionId ? { thinkingOptionId: p.thinkingOptionId } : {}) },
          metadata: {},
        }));
      }
      const name = ws?.title ?? ws?.name ?? "workspace";
      for (const p of picked) {
        await paseo.workspaces.ref(workspaceId).agents.create({
          config: p.config,
          title: `${count === 2 ? "Cross-exam" : "Critic"} · ${p.name} · ${name}`.slice(0, 70),
          ...(lead ? { parent: lead.id } : {}),
          prompt:
            count === 2
              ? "Cross-examine this workspace's changes; another vendor's critic does the same on its own."
              : "Review this workspace's changes.",
          labels: { [LABEL_ROLE]: ROLE_CRITIC },
          metadata: { ...p.metadata, "faro.role": ROLE_CRITIC },
        });
      }
      toast.show(picked.length === 2 ? `${picked[0]!.name} vs ${picked[1]!.name}` : count === 2 ? "One vendor only: one critic" : "Critic started");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const data = summary.data;
  const files = useMemo(() => data?.files.slice(0, 40) ?? [], [data]);
  const pad = 14;

  if (!ws) {
    return (
      <View style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", justifyContent: "center" }}>
        <Loading c={c} />
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: "transparent" }} contentContainerStyle={{ padding: pad, gap: 18, paddingBottom: 40 }}>
      {/* Header */}
      <View style={{ gap: 8 }}>
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 16, fontWeight: "600", letterSpacing: -0.3 }}>
          {ws.title?.trim() || ws.name}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {data?.branch ? <Chip c={c} icon="GitBranch" label={data.branch} /> : null}
          {data && (data.ahead || data.behind) ? <Chip c={c} icon="ArrowUpDown" label={`↑${data.ahead} ↓${data.behind}`} /> : null}
          {data ? <DiffStat c={c} add={data.additions} del={data.deletions} /> : null}
          <View style={{ flex: 1 }} />
          <IconButton c={c} icon="RefreshCw" label="Refresh" size={26} onPress={() => void summary.refetch()} />
        </View>
      </View>

      {/* Quick actions */}
      <View style={{ gap: 8 }}>
        <Label c={c}>Actions</Label>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Chip c={c} icon="ShieldCheck" label="Critic" onPress={() => void critic(1)} />
          <Chip
            c={c}
            icon="Crosshair"
            label="Cross-examine"
            onPress={() => void critic(2)}
            accessibilityLabel="Two critics from different vendors"
          />
          <Chip
            c={c}
            icon="FlaskConical"
            label="Verify"
            onPress={() =>
              void send(
                data?.check
                  ? `Run \`${data.check}\`, fix what your changes broke, and quote the output.`
                  : "Run the tests, typecheck and lint, fix what fails, and quote the output.",
                "Sent",
              )
            }
          />
          <Chip
            c={c}
            icon="GitCommitHorizontal"
            label="Commit"
            onPress={() => void send("Review the diff and commit with a conventional message. Don't push.", "Sent")}
          />
          <Chip
            c={c}
            icon="GitPullRequest"
            label="Open PR"
            onPress={() => void send("Push the branch and open a PR saying what changed, why, and how it was tested.", "Sent")}
          />
        </View>
        {data?.check ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }} accessibilityLabel={`Check: ${data.check}`}>
            <Icon name="FlaskConical" size={12} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>Check</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {data.check}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Agents */}
      <View style={{ gap: 4 }}>
        <Label c={c} count={agents.length}>
          Agents
        </Label>
        {agents.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No agents.</Text>
        ) : (
          agents.map((ref) => (
            <AgentLine key={ref.key} agentRef={ref} c={c} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
          ))
        )}
      </View>

      {/* Changes */}
      <View style={{ gap: 4 }}>
        <Label c={c} count={data?.files.length}>
          Changes
        </Label>
        {summary.isLoading ? (
          <Loading c={c} />
        ) : !data?.isRepo ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Not a git repo.</Text>
        ) : files.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Clean.</Text>
          </View>
        ) : (
          files.map((f) => {
            const tone = STATUS_TONE[f.status] ?? "muted";
            const color = tone === "success" ? c.statusSuccess : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.foregroundMuted;
            const slash = f.path.lastIndexOf("/");
            return (
              <View key={f.path} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, paddingHorizontal: 8 }}>
                <Text style={{ color, fontSize: 11, fontWeight: "700", width: 12, fontFamily: MONO }}>{f.status}</Text>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontFamily: MONO }}>
                  <Text style={{ color: c.foregroundMuted }}>{slash >= 0 ? f.path.slice(0, slash + 1) : ""}</Text>
                  <Text style={{ color: c.foreground }}>{slash >= 0 ? f.path.slice(slash + 1) : f.path}</Text>
                </Text>
                <DiffStat c={c} add={f.additions} del={f.deletions} size={11} />
              </View>
            );
          })
        )}
        {data && data.files.length > files.length ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingLeft: 8 }}>{`${data.files.length - files.length} more`}</Text>
        ) : null}
      </View>

      {/* Commits */}
      {data?.commits.length ? (
        <View style={{ gap: 4 }}>
          <Label c={c}>Commits</Label>
          {data.commits.map((commit) => (
            <View key={commit.hash} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, paddingHorizontal: 8 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>{commit.hash}</Text>
              <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5 }}>
                {commit.subject}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro }}>{commit.relative.replace(" ago", "")}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}
