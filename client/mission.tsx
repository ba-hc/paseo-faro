import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  type AgentRef,
  type PluginScreenProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { LABEL_ROLE, ROLE_CAPTAIN, ROLE_CRITIC, ROUTE_META, captainHome, faroDevice, listProfiles, restartAgent, routeTask } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import {
  BUCKETS,
  SANS,
  T,
  agentBucket,
  alpha,
  isUnread,
  ago,
  bucketTone,
  byActivity,
  folderName,
  isCaptain,
  isListed,
  modelLabel,
  roleLabel,
  type Bucket,
  type Colors,
  type Hover,
} from "./tokens";
import { shareNavigation } from "./nav";
import { enterSends } from "./logic";
import { Card, Chip, DiffStat, Dot, Elapsed, Enter, IconButton, Label, Loading, Mark, edge, glass, liquid, useEase } from "./ui";
import { ChoiceChips, ContextMeter, RecapLine, useAnswer } from "./choices";
import { asksUser, readRecap } from "../shared/recap";
import { WAITING_LABEL, readWaiting } from "../shared/waiting";
import { AgentTree } from "./graph";
import { useDraft } from "./draft";

const QUICK_ORDERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  { label: "Status", icon: "Radar", text: "Give me the status of every agent: what's running, what waits on me, what needs review." },
  { label: "Review done", icon: "CheckCheck", text: "Review what the agents in Review delivered: read each diff, run its check, tell me what you'd approve." },
  { label: "Unblock", icon: "Unlock", text: "Find agents that are blocked, asking permission or failed. Fix what you can and tell me what you need from me." },
  { label: "Plan today", icon: "CalendarCheck", text: "Propose today's plan from what's open: priorities, what to delegate, in what order." },
];

const REST_LIMIT = 12;

/** Mission's search: title, project folder or provider; `q` is already lowercase. */
export function agentMatches(a: Pick<PluginAgentSnapshot, "title" | "cwd" | "provider">, q: string): boolean {
  if (!q) return true;
  return `${a.title?.trim() || "Untitled"} ${folderName(a.cwd)} ${a.provider}`.toLowerCase().includes(q);
}

type Actions = {
  open: (agent: PluginAgentSnapshot) => void;
  archive: (agent: PluginAgentSnapshot) => void;
  mention: (agent: PluginAgentSnapshot) => void;
  critic: (agent: PluginAgentSnapshot) => void;
  restart: (agent: PluginAgentSnapshot) => void;
  reply: (agent: PluginAgentSnapshot, text: string) => Promise<void>;
};

// ── Cards ─────────────────────────────────────────────────────────────────────────────────────

function WorkspaceDiff({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11.5} /> : null;
}

/** "working 2:14": a live clock instead of another spinner. */
function Working({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const since = useWorkspace(wsRef, (ws) => ws.statusEnteredAt);
  return (
    <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5 }}>
      {"working  "}
      {since ? <Elapsed since={since} /> : null}
    </Text>
  );
}

function AgentCard({
  agentRef,
  c,
  actions,
  threads,
  dense,
  touch,
}: {
  agentRef: AgentRef;
  c: Colors;
  actions: Actions;
  /** Threads this agent started; counted once for the whole board, not per card. */
  threads: number;
  dense?: boolean;
  touch?: boolean;
}) {
  const agent = useAgent(agentRef);
  const [hover, setHover] = useState(false);
  const ease = useEase("transform, border-color, background-color");
  if (!agent) return null;
  const title = agent.title?.trim() || "Untitled";
  const project = folderName(agent.cwd);
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error" || agent.attentionReason === "error");
  const role = agent.labels["faro/role"];
  // Past 60 % of its window, a fresh agent reading a progress file does better.
  const share = readRecap(agent.metadata)?.context ?? 0;
  const heavy = bucket !== "running" && share >= 0.6;
  // Past 75 % the context meter offers Restart fresh itself; the hover button covers 60–75 %.
  const meterOffers = share >= 0.75;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${tone.label}`}
      onPress={() => actions.open(agent)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[
        {
          backgroundColor: hover ? glass(c).fill : glass(c).soft,
          borderRadius: 16,
          ...edge(glass(c).edge),
          padding: dense ? 10 : 12,
          gap: 8,
          transform: [{ translateY: hover ? -1 : 0 }],
        },
        ease,
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <Mark seed={agent.id} size={dense ? 20 : 24} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS, letterSpacing: -0.15 }}>
            {agent.parentAgentId ? "↳ " : ""}
            {title}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {[project, modelLabel(agent.provider, agent.model), roleLabel(role)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        {bucket !== "rest" ? <Dot color={tone.color} live={bucket === "running"} /> : isUnread(agent) ? <Dot color={c.accent} size={6} /> : null}
      </View>
      {bucket !== "running" ? <RecapLine c={c} metadata={agent.metadata} lines={dense ? 2 : 3} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 22 }}>
        {bucket === "running" ? (
          <Working c={c} wsRef={agent.workspace} />
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontVariant: ["tabular-nums"] }}>{ago(agent.lastActivityAt)}</Text>
        )}
        <ContextMeter c={c} metadata={agent.metadata} agentId={agent.id} idle={bucket !== "running"} />
        {threads > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="GitFork" size={11} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5 }}>{threads} threads</Text>
          </View>
        ) : null}
        <WorkspaceDiff c={c} wsRef={agent.workspace} />
        <View style={{ flex: 1 }} />
        {heavy && !meterOffers && !(hover || touch) ? (
          <View accessible accessibilityLabel="Context is heavy: restart fresh">
            <Icon name="RotateCcw" size={12} color={c.statusWarning} />
          </View>
        ) : null}
        {hover || touch ? (
          <View style={{ flexDirection: "row", gap: 2 }}>
            {heavy && !meterOffers ? (
              <IconButton c={c} icon="RotateCcw" label="Restart fresh" size={24} onPress={() => actions.restart(agent)} />
            ) : null}
            <IconButton c={c} icon="ShieldCheck" label="Critic" size={24} onPress={() => void actions.critic(agent)} />
            <IconButton c={c} icon="AtSign" label="Mention to captain" size={24} onPress={() => actions.mention(agent)} />
            {bucket === "rest" ? (
              <IconButton c={c} icon="Archive" label="Archive" size={24} onPress={() => actions.archive(agent)} />
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** A blocked agent with an inline reply, so most unblocks never leave this screen. */
function InboxCard({ agentRef, c, actions }: { agentRef: AgentRef; c: Colors; actions: Actions }) {
  const agent = useAgent(agentRef);
  // A half-written reply survives a reload, per agent.
  const [text, setText] = useDraft(`inbox:${agentRef.id}`);
  const [sending, setSending] = useState(false);
  // The question's time ties this card to the chat's buttons: one answer, wherever it is given.
  const answer = useAnswer(agentRef.id, readRecap(agent?.metadata)?.at);
  if (!agent) return null;
  const recap = readRecap(agent.metadata);
  // Mid-turn waits come with their own text; the recap is from the turn before.
  const waiting = readWaiting(agent.metadata);
  const asking = !!waiting || agent.attentionReason === "permission";
  const choices = !asking && agent.status !== "running" ? recap?.choices : null;
  const failed = agent.status === "error" || agent.attentionReason === "error";
  const reason = failed ? "Failed" : waiting ? WAITING_LABEL[waiting.kind] : asking ? "Permission" : asksUser(recap) ? "Question" : "Needs you";
  const said = waiting ? (waiting.title ?? null) : (recap?.question ?? (recap?.next ? `Next: ${recap.next}` : (recap?.gist ?? null)));
  const tone = failed ? c.statusDanger : c.statusWarning;
  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await actions.reply(agent, text.trim());
      setText("");
    } finally {
      setSending(false);
    }
  };
  return (
    <View style={[liquid(c, "fill", 18), { borderRadius: 18, padding: 14, gap: 10 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Mark seed={agent.id} size={24} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", letterSpacing: -0.15, fontFamily: SANS }}>
            {agent.title?.trim() || "Untitled"}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {/* Faro re-sends marks when the app opens, which moves lastActivityAt; the marks keep the real start. */}
            {`${folderName(agent.cwd)} · waiting ${ago(waiting?.at ?? (recap && asksUser(recap) ? recap.at : agent.lastActivityAt))}`}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 9, height: 22, borderRadius: 999, backgroundColor: alpha(tone, 0.14) }}>
          <Text style={{ color: tone, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{reason}</Text>
        </View>
      </View>
      {said ? (
        <Text numberOfLines={3} style={{ color: c.foreground, fontSize: 13.5, lineHeight: 19, fontFamily: SANS }}>
          {said}
        </Text>
      ) : null}
      {choices?.length ? <ChoiceChips c={c} choices={choices} compact onPick={(x) => void answer.pick(x)} onNote={answer.note} disabled={answer.sending || answer.done} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={asking ? "Open to approve, or reply" : "Reply…"}
          placeholderTextColor={c.foregroundMuted}
          accessibilityLabel="Reply"
          onSubmitEditing={() => void send()}
          style={{
            flex: 1,
            height: 36,
            paddingHorizontal: 12,
            borderRadius: 10,
            backgroundColor: alpha(c.foreground, 0.05),
            color: c.foreground,
            fontSize: 13.5,
            fontFamily: SANS,
            outlineWidth: 0,
            borderWidth: 0,
          }}
        />
        <IconButton c={c} icon="ArrowUp" busy={sending} label="Send" filled size={30} disabled={!text.trim()} onPress={() => void send()} />
        <IconButton c={c} icon="ArrowUpRight" label="Open" onPress={() => actions.open(agent)} />
      </View>
    </View>
  );
}

/** What the captain is doing, and its last answer once the turn ends. */
function CaptainReply({ agentRef, c }: { agentRef: AgentRef; c: Colors }) {
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const [reply, setReply] = useState<string | null>(null);
  const working = agent?.status === "running" || agent?.status === "initializing";
  const stamp = agent?.lastActivityAt ?? "";

  useEffect(() => {
    if (working) return;
    let cancelled = false;
    paseo.agents
      .ref(agentRef)
      .timeline.refetch({ direction: "tail", limit: 40 })
      .then((page) => {
        if (cancelled) return;
        const entries = (page as { entries?: ReadonlyArray<{ item?: { type?: string; text?: string } }> }).entries ?? [];
        const last = [...entries].reverse().find((e) => e.item?.type === "assistant_message" && e.item.text?.trim());
        setReply(last?.item?.text?.trim().slice(0, 8000) ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [paseo, agentRef, working, stamp]);

  if (working) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: alpha(c.foreground, 0.07) }}>
        <Dot color={c.accent} live />
        <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Captain is working…</Text>
      </View>
    );
  }
  if (!reply) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: alpha(c.foreground, 0.07), paddingTop: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1, fontFamily: SANS }}>{`Last reply · ${ago(stamp)}`}</Text>
        <IconButton
          c={c}
          icon="Copy"
          label="Copy reply"
          size={24}
          onPress={() => {
            void copyText(reply)
              .then(() => toast.show("Copied"))
              .catch(() => toast.error("Copy failed"));
          }}
        />
      </View>
      <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
        <Markdown>{reply}</Markdown>
      </ScrollView>
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────────────────────

export function MissionScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const home = useRpc(captainHome);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const restart = useRpc(restartAgent);
  const device = useSettings(faroDevice);
  const c = theme.colors;
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);

  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  // The header counts the whole fleet; the inbox and columns show what the search matches.
  const all = useAgents({ where: (a) => isListed(a) && !isCaptain(a), orderBy: byActivity, groupBy: agentBucket });
  const groups = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentMatches(a, q), orderBy: byActivity, groupBy: agentBucket });
  // Threads per parent, one subscription for every card.
  const childGroups = useAgents({ where: (a) => !!a.parentAgentId && !a.background, groupBy: (a) => a.parentAgentId! });
  const childCounts = useMemo(() => new Map(childGroups.map((g) => [String(g.key), g.items.length])), [childGroups]);
  const captains = useAgents({ where: isCaptain, orderBy: byActivity });
  const captain = captains[0] ?? null;
  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}) });

  const [draft, setDraft] = useDraft("captain", params.prompt ?? "");
  // A new prompt passed in (Command Center, a link) replaces the draft; reopening with the same one doesn't.
  useEffect(() => {
    if (params.prompt) setDraft(params.prompt);
  }, [params.prompt]);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAllRest, setShowAllRest] = useState(false);
  const inputRef = useRef<{ focus(): void } | null>(null);

  const layoutPref = device.status === "ready" ? device.values.missionLayout : "board";
  const board = layoutPref === "board" && !layout.compact;
  const tree = layoutPref === "tree";
  const setLayoutPref = (value: "board" | "list" | "tree") => {
    if (device.status === "ready") void device.save({ ...device.values, missionLayout: value }, device.revision).catch(() => undefined);
  };

  const items = (key: Bucket) => groups.find((g) => g.key === key)?.items ?? [];
  const allItems = (key: Bucket) => all.find((g) => g.key === key)?.items ?? [];
  const total = all.reduce((n, g) => n + g.items.length, 0);
  const shown = groups.reduce((n, g) => n + g.items.length, 0);

  const actions: Actions = useMemo(
    () => ({
      open: (agent) => navigation?.openAgent({ agentId: agent.id, serverId: agent.hostId }),
      archive: (agent) => {
        void paseo.agents
          .ref(agent.ref)
          .archive()
          .then(() => toast.show("Archived"))
          .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
      },
      mention: (agent) => {
        const m = `Re "${agent.title?.trim() || "untitled"}" (${agent.id.slice(0, 7)}, ${folderName(agent.cwd)}): `;
        setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${m}` : m));
        inputRef.current?.focus();
      },
      critic: (agent) => {
        void (async () => {
          try {
            // Faro routes the critic to another vendor with quota; profiles are the fallback.
            const route = await fetchRoute({ kind: "review", avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] }).catch(() => null);
            const pick = route?.picks.find((x) => x.score > -5) ?? null;
            const data = pick ? null : (profiles.data ?? (await fetchProfiles({})));
            const p = data ? (data.profiles.find((x) => x.id === data.defaultId) ?? data.profiles[0]) : null;
            if (!pick && !p) throw new Error("No agent profiles.");
            await paseo.workspaces.ref(agent.workspace).agents.create({
              config: pick
                ? { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) }
                : { provider: p!.provider, ...(p!.thinkingOptionId ? { thinkingOptionId: p!.thinkingOptionId } : {}) },
              title: `Critic · ${agent.title?.trim() || "thread"}`.slice(0, 70),
              parent: agent.id,
              prompt: `Review the work agent "${agent.title?.trim() || agent.id}" left in this workspace.`,
              labels: { [LABEL_ROLE]: ROLE_CRITIC },
              metadata: {
                ...(pick ? { [ROUTE_META.lane]: pick.label, [ROUTE_META.kind]: "review", [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") } : {}),
                "faro.role": ROLE_CRITIC,
              },
            });
            toast.show(pick ? `Critic: ${pick.label}` : "Critic started");
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
          }
        })();
      },
      restart: (agent) => {
        void restart({ agentId: agent.id })
          .then((r) => toast.show(r.message))
          .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
      },
      reply: async (agent, text) => {
        try {
          await paseo.agents.ref(agent.ref).send(text, { activeTurnBehavior: "steer" });
          toast.show("Sent");
        } catch (e) {
          toast.error(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    [navigation, paseo, toast, profiles.data, fetchProfiles, fetchRoute, restart],
  );

  async function sendToCaptain() {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      let delivered = false;
      if (captain && !fresh) {
        try {
          await paseo.agents.ref(captain).send(text, { activeTurnBehavior: "steer" });
          delivered = true;
        } catch {
          delivered = false;
        }
      }
      if (!delivered) {
        const { path, profile } = await home({});
        // The captain plans and manages: Faro routes it like planning work, unless a captain
        // profile exists on the host.
        const pinnedProfile = profile && ["claude-orquestador", "claude-capitan", "captain"].includes(profile.id) ? profile : null;
        const pick = pinnedProfile ? null : ((await fetchRoute({ kind: "plan" }).catch(() => null))?.picks.find((x) => x.score > -5) ?? null);
        const chosen = pinnedProfile ?? (pick ? null : profile);
        if (!pick && !chosen) throw new Error("No provider available for the captain.");
        const ws = await paseo.workspaces.create({ source: { kind: "directory", path }, title: "Captain" });
        await ws.agents.create({
          config: pick
            ? { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) }
            : {
                provider: chosen!.provider,
                ...(chosen!.thinkingOptionId ? { thinkingOptionId: chosen!.thinkingOptionId } : {}),
                ...(chosen!.modeId ? { modeId: chosen!.modeId } : {}),
              },
          title: "Captain",
          prompt: text,
          labels: { [LABEL_ROLE]: ROLE_CAPTAIN },
          metadata: {
            ...(pick ? { [ROUTE_META.lane]: pick.label, [ROUTE_META.kind]: "plan", [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") } : {}),
            "faro.role": ROLE_CAPTAIN,
          },
        });
      }
      setDraft("");
      setFresh(false);
      toast.show("Sent to captain");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const pad = layout.compact ? 16 : 28;
  const needs = items("needs");
  const rest = items("rest");
  const restShown = showAllRest || search ? rest : rest.slice(0, REST_LIMIT);

  const column = (key: Bucket, refs: readonly AgentRef[], footer?: ReactNode) => {
    const meta = BUCKETS.find((b) => b.key === key)!;
    const tone = bucketTone(key, c);
    return (
      <View key={key} style={{ flex: board ? 1 : undefined, minWidth: 0, gap: 8 }}>
        <Label c={c} count={key === "rest" ? rest.length : refs.length} trailing={<Dot color={tone.color} live={key === "running" && refs.length > 0} size={6} />}>
          {meta.title}
        </Label>
        {refs.length === 0 ? (
          <View style={[liquid(c, "soft", 14), { borderRadius: 16, paddingVertical: 18, paddingHorizontal: 14, alignItems: "center" }]}>
            <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{q ? "No matches." : key === "running" ? "Nothing running." : "Nothing finished yet."}</Text>
          </View>
        ) : (
          // Keyed per agent: a card that changes column fades and lifts into its new place.
          refs.map((ref, i) => (
            <Enter key={ref.key} delay={Math.min(i, 6) * 25}>
              <AgentCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} dense={board} touch={layout.compact} />
            </Enter>
          ))
        )}
        {footer}
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <ScrollView contentContainerStyle={{ padding: pad, paddingBottom: 72, alignItems: "center" }} keyboardShouldPersistTaps="handled">
        <View style={{ width: "100%", maxWidth: board ? 1240 : 780, gap: 22 }}>
          {/* Header */}
          <Enter style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: layout.compact ? 26 : 30, fontWeight: "700", letterSpacing: -0.9, fontFamily: SANS }}>
                Mission Control
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 14, fontFamily: SANS }}>
                {total === 0
                  ? "No active agents."
                  : [`${total} agents`, `${allItems("running").length} working`, allItems("needs").length ? `${allItems("needs").length} need you` : null].filter(Boolean).join(" · ")}
              </Text>
            </View>
            <View
              style={[liquid(c, "soft", 16), { flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: 11, borderRadius: 10, minWidth: 200 }]}
            >
              <Icon name="Search" size={14} color={c.foregroundMuted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Search"
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel="Search agents"
                style={{ flex: 1, color: c.foreground, fontSize: 13.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
              />
            </View>
            {!layout.compact || tree ? (
              <View style={[liquid(c, "soft", 16), { flexDirection: "row", padding: 2, gap: 2, borderRadius: 10 }]}>
                {(["board", "list", "tree"] as const).map((key) => {
                  const on = key === "tree" ? tree : !tree && (key === "board") === board;
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="radio"
                      accessibilityLabel={key === "board" ? "Board" : key === "list" ? "List" : "Tree"}
                      accessibilityState={{ checked: on }}
                      onPress={() => setLayoutPref(key)}
                      style={(st) => ({
                        width: 32,
                        height: 30,
                        borderRadius: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: on ? glass(c).fill : (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
                        ...edge(on ? "0 1px 3px rgba(0, 0, 0, 0.1)" : "none"),
                      })}
                    >
                      <Icon name={key === "board" ? "Columns3" : key === "list" ? "Rows3" : "Network"} size={15} color={on ? c.foreground : c.foregroundMuted} />
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </Enter>

          {/* Captain */}
          <Enter delay={40}>
            <Card c={c} style={{ gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Mark seed="captain" size={28} bg={c.accent} fg={c.accentForeground} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }}>Captain</Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
                    {captain ? "Splits, delegates, asks only for decisions." : "Your first task creates one."}
                  </Text>
                </View>
                {captain ? (
                  <>
                    <Chip c={c} flat label="New" icon="RotateCcw" active={fresh} onPress={() => setFresh((v) => !v)} accessibilityLabel="Start a new captain" />
                    <IconButton c={c} icon="ArrowUpRight" label="Open captain" onPress={() => navigation?.openAgent({ agentId: captain.id, serverId: captain.hostId })} />
                  </>
                ) : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, backgroundColor: alpha(c.foreground, 0.05), borderRadius: 16, paddingLeft: 14, paddingRight: 6, paddingVertical: 6 }}>
                <TextInput
                  ref={inputRef as never}
                  value={draft}
                  onChangeText={setDraft}
                  multiline
                  placeholder="Ask the captain…"
                  placeholderTextColor={c.foregroundMuted}
                  accessibilityLabel="Task for the captain"
                  style={{ flex: 1, minHeight: 36, maxHeight: 160, paddingVertical: 8, color: c.foreground, fontSize: 14, lineHeight: 20, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
                  onKeyPress={(event) => {
                    const native = event.nativeEvent as { key: string; shiftKey?: boolean };
                    // Same rule as Home: Enter sends on web, a hardware Enter on iPad, never mid-IME.
                    if (enterSends(native, Platform.OS)) {
                      event.preventDefault?.();
                      void sendToCaptain();
                    }
                  }}
                />
                <IconButton c={c} icon="ArrowUp" busy={busy} label="Send to captain" filled size={32} disabled={!draft.trim() || busy} onPress={() => void sendToCaptain()} />
              </View>
              {!draft.trim() ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {QUICK_ORDERS.map((o) => (
                    <Chip key={o.label} c={c} flat icon={o.icon} label={o.label} onPress={() => setDraft(o.text)} />
                  ))}
                </View>
              ) : null}
              {captain ? <CaptainReply agentRef={captain} c={c} /> : null}
            </Card>
          </Enter>

          {/* Inbox */}
          {needs.length > 0 ? (
            <Enter delay={80} style={{ gap: 8 }}>
              <Label c={c} count={needs.length} trailing={<Dot color={c.statusWarning} size={6} />}>
                Needs you
              </Label>
              {/* Wrapping a column sizes each card to its content, so only the board wraps. */}
              <View style={{ gap: 8, flexDirection: board ? "row" : "column", flexWrap: board ? "wrap" : "nowrap" }}>
                {needs.map((ref, i) => (
                  // Two per row when they fit; a narrow pane or a lone card gets the full width.
                  <Enter key={ref.key} delay={Math.min(i, 4) * 35} style={board ? { flexGrow: 1, flexBasis: 300, minWidth: 0 } : undefined}>
                    <InboxCard agentRef={ref} c={c} actions={actions} />
                  </Enter>
                ))}
              </View>
            </Enter>
          ) : null}

          {tree ? (
            <Enter delay={120} style={{ gap: 8 }}>
              <Label c={c} count={total}>
                Agent tree
              </Label>
              <AgentTree c={c} q={q} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
            </Enter>
          ) : q && shown === 0 && total > 0 ? (
            <View style={[liquid(c, "soft", 14), { borderRadius: 16, paddingVertical: 22, paddingHorizontal: 14, alignItems: "center", gap: 8 }]}>
              <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", fontFamily: SANS }}>No matching agents</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{`Nothing matches "${search.trim()}" by title, project or provider.`}</Text>
              <Chip c={c} flat icon="X" label="Clear search" onPress={() => setSearch("")} />
            </View>
          ) : (
            /* Board */
            <Enter delay={120} style={{ flexDirection: board ? "row" : "column", gap: board ? 14 : 22, alignItems: "flex-start" }}>
              {column("running", items("running"))}
              {column(
                "rest",
                restShown,
                rest.length > REST_LIMIT && !search ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllRest((v) => !v)}
                    style={(s) => ({ alignItems: "center", paddingVertical: 8, borderRadius: 10, opacity: (s as Hover).hovered ? 0.7 : 1 })}
                  >
                    <Text style={{ color: c.accent, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>{showAllRest ? "Show less" : `${rest.length - REST_LIMIT} more`}</Text>
                  </Pressable>
                ) : undefined,
              )}
            </Enter>
          )}

          {profiles.isLoading ? <Loading c={c} /> : null}
        </View>
      </ScrollView>
    </View>
  );
}
