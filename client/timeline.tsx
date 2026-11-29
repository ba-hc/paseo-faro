import { guarded } from "./boundary";
import { useAgent, useAgents, useRpc, useWorkspace, type AgentRef, type PluginClientContext, type PluginTimelineItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { VisualCard } from "./visual";
import { VISUAL_KIND, visualCard } from "../shared/contracts";
import {
  ARENA_KIND,
  SWARM_META,
  arenaCard,
  CHOICES_KIND,
  COMPACTION_KIND,
  COUNCIL_KIND,
  COUNCIL_STEP_KIND,
  DELEGATION_KIND,
  GUARD_KIND,
  guardCard,
  HANDOFF_TO_META,
  LIMIT_KIND,
  LIMIT_OPEN_META,
  readHandoff,
  PLAN_KIND,
  choicesCard,
  compactionCard,
  councilCard,
  councilStep,
  delegationCard,
  limitAction,
  limitCard,
  planCard,
} from "../shared/contracts";
import { vendorOf } from "../shared/router";
import { ChoicesCard } from "./choices";
import { GuardCard } from "./guard";
import { CouncilCard, CouncilStepLine } from "./council";
import { councilStepOf } from "../shared/council";
import { untilLabel, vendorColor } from "./fleet";
import { cardsEnabled, openAgent, openAgentRef } from "./nav";
import { SANS, agentBucket, ago, bucketTone, modelLabel, roleLabel, type Colors, type Hover } from "./tokens";
import { DiffStat, Dot, Glyph, PixelLoader, Progress, Sheen, StatusSquare, edge, glass, listGlass } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

// ── Delegated thread ──────────────────────────────────────────────────────────────────────────

function ChildDiff({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11.5} /> : null;
}

function ThreadCard({ item, theme }: PluginTimelineItemProps<z.output<typeof delegationCard>>) {
  const c = theme.colors;
  const d = item.data;
  const agent = useAgent(d.childId);
  const title = agent?.title?.trim() || d.title?.trim() || "Thread";
  const bucket = agent ? agentBucket(agent) : "rest";
  const failed = agent?.status === "error" || agent?.attentionReason === "error";
  const tone = bucketTone(bucket, c, failed);
  const done = agent && bucket !== "running" && bucket !== "needs";
  const role = d.role ?? agent?.labels["faro/role"] ?? null;
  const provider = agent?.provider ?? d.provider;
  const subtitle = [modelLabel(provider, agent?.model), roleLabel(role), agent ? ago(agent.lastActivityAt) : null]
    .filter(Boolean)
    .join("  ·  ");
  const g = glass(c);

  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Thread ${title}. ${tone.label}`}
        onPress={() => agent && openAgentRef(agent.ref)}
        style={(s) => [
          listGlass(c),
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderRadius: 18,
            ...((s as Hover).hovered ? { backgroundColor: g.fill } : {}),
          },
        ]}
      >
        {done && !failed ? (
          <View style={{ width: 22, height: 22, borderRadius: 6, backgroundColor: c.statusSuccess, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Check" size={13} color={c.surface0} />
          </View>
        ) : (
          <Glyph seed={d.childId} size={22} />
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>
            {title}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <StatusSquare color={vendorColor(vendorOf(provider, agent?.model ?? null))} size={6} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
              {subtitle}
            </Text>
          </View>
          {d.route ? (
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.8 }}>
              {`Faro: ${d.route}`}
            </Text>
          ) : null}
        </View>
        {agent ? <ChildDiff c={c} wsRef={agent.workspace} /> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          {bucket === "running" ? <PixelLoader color={tone.color} size={2} /> : <Dot color={tone.color} size={6} />}
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{agent ? tone.label : "Archived"}</Text>
        </View>
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
      </Pressable>
    </View>
  );
}

// ── Quota limit ───────────────────────────────────────────────────────────────────────────────

function LimitCard({ item, theme, host }: PluginTimelineItemProps<z.output<typeof limitCard>>) {
  const c = theme.colors;
  const d = item.data;
  const act = useRpc(limitAction);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [auto, setAuto] = useState(d.autoResume);
  const g = glass(c);
  const until = untilLabel(d.resetsAt);
  // Settled once the agent works again, a later turn cleared this card's open mark, or this very
  // limit was handed off. Faro's own metadata writes never count: they move lastActivityAt too.
  const state = useAgent(
    d.agentId,
    (a) => {
      const handoff = readHandoff(a.metadata[HANDOFF_TO_META]);
      const open = a.metadata[LIMIT_OPEN_META];
      return {
        running: a.status === "running",
        // Cards from before the open mark carry no `at`: any handoff settles them.
        handedTo: handoff && (!d.at || handoff.limitAt === d.at) ? handoff.to : null,
        open: typeof open === "string" ? open : null,
      };
    },
    (x, y) => x === y || (!!x && !!y && x.running === y.running && x.handedTo === y.handedTo && x.open === y.open),
  );
  const resolved = !!state && (state.running || !!state.handedTo || (!!d.at && state.open !== d.at));
  const run = async (action: "handoff" | "resume" | "cancel") => {
    setBusy(action);
    try {
      const result = await act({ agentId: d.agentId, action });
      if (action === "cancel") setAuto(false);
      toast.show(result.message);
      if (action === "handoff" && result.agentId) openAgent(result.agentId, host.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const button = (key: "handoff" | "resume" | "cancel", label: string, icon: string, primary = false) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!!busy}
      onPress={() => void run(key)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 28,
        paddingHorizontal: 11,
        borderRadius: 999,
        backgroundColor: primary ? c.accent : (s as Hover).hovered ? g.fill : "transparent",
        ...edge(primary ? null : g.edge),
        opacity: busy && busy !== key ? 0.5 : 1,
      })}
    >
      {busy === key ? <PixelLoader color={primary ? c.accentForeground : c.foregroundMuted} size={2} /> : <Icon name={icon} size={13} color={primary ? c.accentForeground : c.foreground} />}
      <Text style={{ color: primary ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
  if (resolved) {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, opacity: 0.75 }}>
          <Icon name="Hourglass" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5 }}>
            {state?.handedTo ? `${modelLabel(d.provider)} ran out of quota · handed off` : `${modelLabel(d.provider)} ran out of quota · resolved`}
          </Text>
          {state?.handedTo ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Open the agent that took over" hitSlop={6} onPress={() => openAgent(state.handedTo!, host.id)}>
              {(s) => (
                <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: 11.5, fontWeight: "500" }}>Open</Text>
              )}
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[listGlass(c), { gap: 10, padding: 14, borderRadius: 18, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ width: 22, height: 22, borderRadius: 6, backgroundColor: c.statusWarning, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Hourglass" size={13} color={c.surface0} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{`${modelLabel(d.provider)} is out of quota`}</Text>
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5 }}>
              {d.resumedBy
                ? `${d.resumedBy} resumes it ${until ? `in ${until}` : "at reset"}.`
                : auto && until
                  ? `Resumes in ${until}.`
                  : until
                    ? `Resets in ${until}.`
                    : "Reset time unknown."}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {d.alternative ? button("handoff", `Continue on ${d.alternative}`, "ArrowRightLeft", true) : null}
          {button("resume", "Resume now", "Play")}
          {auto ? button("cancel", "Don't auto-resume", "BellOff") : null}
        </View>
      </View>
    </View>
  );
}

// ── Plan ──────────────────────────────────────────────────────────────────────────────────────

function PlanCard({ item, theme }: PluginTimelineItemProps<z.output<typeof planCard>>) {
  const c = theme.colors;
  const items = item.data.items;
  const done = items.filter((i) => i.status === "completed").length;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[listGlass(c), { borderRadius: 18, overflow: "hidden", padding: 12, gap: 10 }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="ListChecks" size={14} color={c.foregroundMuted} />
          <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", flex: 1 }}>Plan</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>{`${done}/${items.length}`}</Text>
        </View>
        <Progress c={c} value={items.length ? done / items.length : 0} color={done === items.length ? c.statusSuccess : c.accent} />
        <View style={{ gap: 6 }}>
          {items.map((entry, i) => {
            const isDone = entry.status === "completed";
            const active = entry.status === "in_progress";
            return (
              <View key={`${i}:${entry.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
                <View style={{ width: 16, height: 18, alignItems: "center", justifyContent: "center" }}>
                  {isDone ? (
                    <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
                  ) : active ? (
                    <Dot color={c.accent} live size={6} />
                  ) : (
                    <View style={{ width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: c.border }} />
                  )}
                </View>
                <Text
                  style={{
                    flex: 1,
                    color: isDone ? c.foregroundMuted : c.foreground,
                    fontSize: 13,
                    lineHeight: 18,
                    fontWeight: active ? "600" : "400",
                    textDecorationLine: isDone ? "line-through" : "none",
                  }}
                >
                  {entry.text}
                </Text>
              </View>
            );
          })}
        </View>
      </View>
    </View>
  );
}

// ── Arena ─────────────────────────────────────────────────────────────────────────────────────

function ArenaRow({ c, agentRef, first }: { c: Colors; agentRef: AgentRef; first: boolean }) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const failed = agent.status === "error" || agent.attentionReason === "error";
  const tone = bucketTone(bucket, c, failed);
  const vendor = vendorOf(agent.provider, agent.model);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${modelLabel(agent.provider, agent.model)}. ${tone.label}. Open`}
      onPress={() => openAgentRef(agent.ref)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.border,
        backgroundColor: (s as Hover).hovered ? glass(c).fill : "transparent",
      })}
    >
      <StatusSquare color={vendorColor(vendor)} size={8} />
      <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
        {modelLabel(agent.provider, agent.model)}
      </Text>
      <ChildDiff c={c} wsRef={agent.workspace} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 70, justifyContent: "flex-end" }}>
        {bucket === "running" ? <PixelLoader color={tone.color} size={2} /> : <Dot color={tone.color} size={6} />}
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{tone.label}</Text>
      </View>
      <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />
    </Pressable>
  );
}

/** Every model that took the arena, with its diff and state; a tap opens its worktree chat. */
function ArenaCard({ item, theme }: PluginTimelineItemProps<z.output<typeof arenaCard>>) {
  const c = theme.colors;
  const { swarmId, title } = item.data;
  const candidates = useAgents({ where: (a) => a.metadata[SWARM_META.id] === swarmId, orderBy: ["createdAt", "asc"] });
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[listGlass(c), { borderRadius: 18, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 8 }}>
          <Icon name="Swords" size={14} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{`Arena · ${title}`}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{candidates.length === 1 ? "1 model" : `${candidates.length} models`}</Text>
        </View>
        {candidates.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 12, paddingBottom: 11 }}>The candidates were archived.</Text>
        ) : (
          candidates.map((ref, i) => <ArenaRow key={ref.id} c={c} agentRef={ref} first={i === 0} />)
        )}
      </View>
    </View>
  );
}

// ── Compaction ────────────────────────────────────────────────────────────────────────────────

function CompactionDivider({ item, theme }: PluginTimelineItemProps<z.output<typeof compactionCard>>) {
  const c = theme.colors;
  const d = item.data;
  const tokens = d.preTokens ? `  ·  ${Math.round(d.preTokens / 1000)}k tokens` : "";
  const label = d.status === "loading" ? "Compacting…" : `Compacted${d.trigger === "manual" ? " by hand" : ""}${tokens}`;
  return (
    <View style={[COLUMN, { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 }]}>
      <View style={{ flex: 1, height: 1, backgroundColor: c.border }} />
      {d.status === "loading" ? <Dot color={c.accent} live size={5} /> : <Icon name="Minimize2" size={12} color={c.foregroundMuted} />}
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{label}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: c.border }} />
    </View>
  );
}

// ── Registration ──────────────────────────────────────────────────────────────────────────────

export function addTimeline(client: PluginClientContext): Array<() => void> {
  return [
    client.addTimelineRenderer({ kind: DELEGATION_KIND, version: 1, schema: delegationCard, Component: guarded("thread card", ThreadCard) }),
    client.addTimelineRenderer({ kind: PLAN_KIND, version: 1, schema: planCard, Component: guarded("plan card", PlanCard) }),
    client.addTimelineRenderer({ kind: COMPACTION_KIND, version: 1, schema: compactionCard, Component: guarded("divider", CompactionDivider) }),
    client.addTimelineRenderer({ kind: LIMIT_KIND, version: 1, schema: limitCard, Component: guarded("quota card", LimitCard) }),
    client.addTimelineRenderer({ kind: CHOICES_KIND, version: 1, schema: choicesCard, Component: guarded("options card", ChoicesCard) }),
    client.addTimelineRenderer({ kind: COUNCIL_KIND, version: 1, schema: councilCard, Component: guarded("council card", CouncilCard) }),
    client.addTimelineRenderer({ kind: ARENA_KIND, version: 1, schema: arenaCard, Component: guarded("arena card", ArenaCard) }),
    client.addTimelineRenderer({ kind: COUNCIL_STEP_KIND, version: 1, schema: councilStep, Component: guarded("council step", CouncilStepLine) }),
    client.addTimelineRenderer({ kind: GUARD_KIND, version: 1, schema: guardCard, Component: guarded("guard card", GuardCard) }),
    client.addTimelineRenderer({ kind: VISUAL_KIND, version: 1, schema: visualCard, Component: guarded("before/after card", VisualCard) }),
    client.addTimelineTransformer({
      id: "council-step",
      query: { itemType: "user_message" },
      transform({ item }) {
        const step = councilStepOf(item.text);
        if (!cardsEnabled() || !step) return undefined;
        return { items: [{ type: "plugin", kind: COUNCIL_STEP_KIND, version: 1, data: { step, text: item.text } }] };
      },
    }),
    client.addTimelineTransformer({
      id: "plan",
      query: { itemType: "todo" },
      transform({ item, phase }) {
        if (!cardsEnabled() || item.items.length === 0) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: PLAN_KIND,
              version: 1,
              data: {
                phase,
                items: item.items.map((entry) => ({
                  text: entry.text,
                  status: entry.status ?? (entry.completed ? "completed" : "pending"),
                })),
              },
            },
          ],
        };
      },
    }),
    client.addTimelineTransformer({
      id: "compaction",
      query: { itemType: "compaction" },
      transform({ item }) {
        if (!cardsEnabled()) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: COMPACTION_KIND,
              version: 1,
              data: { status: item.status, trigger: item.trigger ?? null, preTokens: item.preTokens ?? null },
            },
          ],
        };
      },
    }),
  ];
}
