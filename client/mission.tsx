import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type PluginScreenProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { LABEL_ROLE, ROLE_CAPTAIN, ROLE_CRITIC, ROUTE_META, captainHome, faroDevice, listProfiles, restartAgent, routeTask } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import {
  BUCKETS,
  MONO,
  R,
  SANS,
  T,
  agentBucket,
  alpha,
  isUnread,
  ago,
  bucketTone,
  byActivity,
  folderName,
  hairline,
  inkOn,
  isCaptain,
  isListed,
  modelLabel,
  roleLabel,
  type Bucket,
  type Colors,
  type Hover,
} from "./tokens";
import { isMarkedRead, markAgentsRead, openFaro, shareNavigation, useCoarsePointer, useReadMarks } from "./nav";
import { enterSends } from "./logic";
import { useT, type Translate } from "./i18n";
import { Card, Chip, DiffStat, Dot, Elapsed, Enter, IconButton, Kbd, Label, Loading, Mark, Sheen, edge, glass, haloGlass, listGlass, liquid, useArm, useEase } from "./ui";
import { ChoiceChips, ContextMeter, RecapLine, useAnswer } from "./choices";
import { asksUser, readRecap } from "../shared/recap";
import { WAITING_LABEL, readWaiting } from "../shared/waiting";
import { AgentTree, FoldButton, agentMatches } from "./graph";
import { useDraft } from "./draft";
import { Chevron, Collapse, useFlash } from "./motion";
import { installCaptainShortcut, isMacKeys } from "./web";
import { setPendingArchives } from "./pending";
import { EmptyState } from "./art";

const WEB = Platform.OS === "web";

const QUICK_ORDERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  { label: "Status", icon: "Radar", text: "Give me the status of every agent: what's running, what waits on me, what needs review." },
  { label: "Review done", icon: "CheckCheck", text: "Review what the agents in Review delivered: read each diff, run its check, tell me what you'd approve." },
  { label: "Unblock", icon: "Unlock", text: "Find agents that are blocked, asking permission or failed. Fix what you can and tell me what you need from me." },
  { label: "Plan today", icon: "CalendarCheck", text: "Propose today's plan from what's open: priorities, what to delegate, in what order." },
];

const REST_LIMIT = 12;
/** How long an archive can be undone before it is sent. */
const UNDO_MS = 5_000;
/** "Archive old done" takes finished, read agents idle this long. */
const OLD_MS = 24 * 3600_000;
/** The captain's last reply, folded: about five lines of body text. */
const EXCERPT_H = 104;
/** The folded excerpt fades out over its last lines instead of stopping mid-line (web). */
const EXCERPT_FADE = WEB
  ? ({ maskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)" } as unknown as ViewStyle)
  : null;

/** Unread in Paseo and not cleared by "Mark all read" here (the SDK can't clear Paseo's own flag). */
const unreadNow = (a: PluginAgentSnapshot) => isUnread(a) && !isMarkedRead(a);

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Actions = {
  open: (agent: PluginAgentSnapshot) => void;
  /** Opens the agent's workspace (its Overview panel lives there); absent on hosts without it. */
  workspace?: (agent: PluginAgentSnapshot) => void;
  /** Hides the card at once and archives after the Undo window. */
  archive: (agent: PluginAgentSnapshot) => void;
  mention: (agent: PluginAgentSnapshot) => void;
  critic: (agent: PluginAgentSnapshot) => Promise<void>;
  restart: (agent: PluginAgentSnapshot) => Promise<void>;
  reply: (agent: PluginAgentSnapshot, text: string) => Promise<void>;
};

// ── Undoable archive ──────────────────────────────────────────────────────────────────────────

type PendingArchive = { ref: AgentRef; title: string | null; sending: boolean; /** When the archive goes out. */ due: number };

/**
 * Paseo has no unarchive, so Undo works by waiting: the card hides at once, the real archive goes
 * out after UNDO_MS, and Undo inside that window just forgets it. Leaving the screen sends what
 * is pending rather than dropping it.
 */
function useUndoableArchive(t: Translate) {
  const paseo = usePaseo();
  const toast = useToast();
  const entries = useRef(new Map<string, PendingArchive>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [version, setVersion] = useState(0);
  // Every count in the window (Home, the sidebar, the title badge) skips what is hidden here until
  // the archive lands. Published on each change, so sends that settle after this screen is gone
  // still clear their ids; the last one to settle leaves this owner empty.
  const owner = useRef(`mission:${Math.random().toString(36).slice(2)}`).current;
  const bump = () => {
    setPendingArchives(owner, entries.current.keys());
    setVersion((v) => v + 1);
  };

  const send = useCallback(
    (id: string) => {
      const entry = entries.current.get(id);
      timers.current.delete(id);
      if (!entry || entry.sending) return;
      entry.sending = true;
      bump();
      void paseo.agents
        .ref(entry.ref)
        .archive()
        // Kept hidden a moment longer, so the card doesn't flash back before the list catches up.
        .then(() => {
          setTimeout(() => {
            entries.current.delete(id);
            bump();
          }, 1_500);
        })
        .catch((e) => {
          entries.current.delete(id);
          bump();
          toast.error(errText(e));
        });
    },
    [paseo, toast],
  );

  const archive = useCallback(
    (items: ReadonlyArray<{ ref: AgentRef; title: string | null }>) => {
      for (const { ref, title } of items) {
        if (entries.current.has(ref.id)) continue;
        entries.current.set(ref.id, { ref, title, sending: false, due: Date.now() + UNDO_MS });
        timers.current.set(ref.id, setTimeout(() => send(ref.id), UNDO_MS));
      }
      bump();
    },
    [send],
  );

  const undo = useCallback(() => {
    for (const [id, entry] of entries.current) {
      if (entry.sending) continue;
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      entries.current.delete(id);
    }
    bump();
  }, []);

  // Leaving Mission Control sends what is still waiting. Read through a ref with no deps: if
  // `send` changed identity (a new toast object), a dep'd cleanup would fire early and skip Undo.
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(
    () => () => {
      for (const id of [...timers.current.keys()]) {
        clearTimeout(timers.current.get(id));
        sendRef.current(id);
      }
    },
    [],
  );

  const hidden = useMemo(() => new Set(entries.current.keys()), [version]);
  const waiting = useMemo(() => [...entries.current.values()].filter((e) => !e.sending), [version]);
  const label =
    waiting.length === 1 && waiting[0]!.title
      ? t("Archived “{title}”", { title: waiting[0]!.title.length > 40 ? `${waiting[0]!.title.slice(0, 39)}…` : waiting[0]!.title })
      : waiting.length === 1
        ? t("Archived 1 agent")
        : waiting.length > 0
          ? t("Archived {n} agents", { n: waiting.length })
          : null;
  // Undo takes back everything still waiting, so the bar runs until the last of them goes out.
  const due = waiting.reduce((m, e) => Math.max(m, e.due), 0);
  return { hidden, archive, undo, label, due };
}

/**
 * A 2 px line along the Undo bar's bottom that runs out with the window: when it is gone, so is
 * Undo. Web: one CSS transition of scaleX to 0 over the time left; native: Animated.
 */
function Countdown({ c, due }: { c: Colors; due: number }) {
  const [run, setRun] = useState({ from: 1, ms: 0, go: false });
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const ms = Math.max(0, due - Date.now());
    const from = Math.min(1, ms / UNDO_MS);
    if (WEB) {
      // One frame at the start value without a transition, then the run to empty.
      setRun({ from, ms, go: false });
      let second = 0;
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setRun({ from, ms, go: true }));
      });
      return () => {
        cancelAnimationFrame(first);
        cancelAnimationFrame(second);
      };
    }
    v.setValue(from);
    const anim = Animated.timing(v, { toValue: 0, duration: ms, easing: Easing.linear, useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [due, v]);
  const line = { position: "absolute", left: R.float, right: R.float, bottom: 0, height: 2, borderRadius: 1, backgroundColor: alpha(c.accent, 0.6), transformOrigin: "left" } as const;
  if (WEB) {
    const glide = { transitionProperty: "transform", transitionDuration: run.go ? `${run.ms}ms` : "0ms", transitionTimingFunction: "linear" } as unknown as ViewStyle;
    return <View pointerEvents="none" style={[line as ViewStyle, { transform: [{ scaleX: run.go ? 0 : run.from }] }, glide]} />;
  }
  return <Animated.View pointerEvents="none" style={[line as ViewStyle, { transform: [{ scaleX: v }] }]} />;
}

/** The Undo bar: floats at the bottom of Mission Control while an archive can still be taken back. */
function UndoBar({ c, label, due, onUndo }: { c: Colors; label: string; due: number; onUndo: () => void }) {
  const t = useT();
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 20, alignItems: "center", paddingHorizontal: 16 }}>
      <Enter>
        <View
          accessibilityRole="alert"
          style={[liquid(c, "fill", 24), { flexDirection: "row", alignItems: "center", gap: 14, height: 44, paddingLeft: 16, paddingRight: 6, borderRadius: R.float, maxWidth: 520 }]}
        >
          <Sheen c={c} inset={R.float} />
          <Icon name="Archive" size={14} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: T.body, fontFamily: SANS }}>
            {label}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Undo archive")}
            onPress={onUndo}
            style={(s) => ({ height: 32, paddingHorizontal: 12, borderRadius: R.chip, justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.accent, 0.14) : "transparent" })}
          >
            <Text style={{ color: c.accent, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{t("Undo")}</Text>
          </Pressable>
          <Countdown c={c} due={due} />
        </View>
      </Enter>
    </View>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────────────────────────

function WorkspaceDiff({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11.5} /> : null;
}

/** "working 2:14": a live clock instead of another spinner. */
function Working({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const t = useT();
  const since = useWorkspace(wsRef, (ws) => ws.statusEnteredAt);
  return (
    <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontFamily: SANS }}>
      {`${t("working")}  `}
      {since ? <Elapsed since={since} style={{ fontFamily: MONO }} /> : null}
    </Text>
  );
}

type CardAction = "restart" | "critic" | "mention" | "archive";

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
  /** No reliable hover: the actions stay visible. */
  touch?: boolean;
}) {
  const t = useT();
  const agent = useAgent(agentRef);
  useReadMarks();
  const [hover, setHover] = useState(false);
  // One flag per action: a second press while it runs does nothing, and the others stay usable.
  const [busy, setBusy] = useState<Partial<Record<CardAction, boolean>>>({});
  const ease = useEase("transform, border-color, background-color");
  const fade = useEase("opacity, visibility", 140);
  if (!agent) return null;
  const run = (key: CardAction, fn: () => void | Promise<void>) => {
    if (busy[key]) return;
    setBusy((b) => ({ ...b, [key]: true }));
    void Promise.resolve()
      .then(fn)
      .finally(() => setBusy((b) => ({ ...b, [key]: false })));
  };
  const title = agent.title?.trim() || t("Untitled");
  const project = folderName(agent.cwd);
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error" || agent.attentionReason === "error");
  const role = roleLabel(agent.labels["faro/role"]);
  const unread = unreadNow(agent);
  // Past 60 % of its window, a fresh agent reading a progress file does better.
  const share = readRecap(agent.metadata)?.context ?? 0;
  const heavy = bucket !== "running" && share >= 0.6;
  // Past 75 % the context meter offers Restart fresh itself; the hover button covers 60–75 %.
  const meterOffers = share >= 0.75;
  const showActions = hover || touch || Object.values(busy).some(Boolean);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${t(tone.label)}${unread ? `. ${t("Unread")}` : ""}`}
      onPress={() => actions.open(agent)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={(st) => [
        listGlass(c),
        {
          backgroundColor: hover ? glass(c).fill : glass(c).soft,
          borderRadius: R.card,
          padding: dense ? 10 : 12,
          gap: 8,
          transform: [{ translateY: hover ? -1 : 0 }, { scale: (st as Hover).pressed ? 0.985 : 1 }],
        },
        ease,
      ]}
    >
      <Sheen c={c} inset={R.card} />
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <Mark seed={agent.id} size={dense ? 20 : 24} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: T.body, fontWeight: unread || bucket !== "rest" ? "600" : "500", fontFamily: SANS, letterSpacing: -0.15 }}>
            {agent.parentAgentId ? "↳ " : ""}
            {title}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {[project, modelLabel(agent.provider, agent.model), role ? t(role) : null].filter(Boolean).join(" · ")}
          </Text>
        </View>
        {bucket !== "rest" ? <Dot color={tone.color} live={bucket === "running"} /> : unread ? <Dot color={c.accent} size={6} /> : null}
      </View>
      {bucket !== "running" ? <RecapLine c={c} metadata={agent.metadata} lines={dense ? 2 : 3} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 24 }}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, overflow: "hidden" }}>
          {bucket === "running" ? (
            <Working c={c} wsRef={agent.workspace} />
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{t(ago(agent.lastActivityAt))}</Text>
          )}
          <ContextMeter c={c} metadata={agent.metadata} agentId={agent.id} idle={bucket !== "running"} />
          {threads > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <Icon name="GitFork" size={11} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro + 0.5, fontFamily: SANS }}>{t("{n} threads", { n: threads })}</Text>
            </View>
          ) : null}
          <WorkspaceDiff c={c} wsRef={agent.workspace} />
        </View>
        {/* The actions keep their room while hidden, so hovering fades them in without moving the card. */}
        <View>
          <View
            pointerEvents={showActions ? "auto" : "none"}
            style={[{ flexDirection: "row", gap: 2, opacity: showActions ? 1 : 0, ...(WEB ? { visibility: showActions ? "visible" : "hidden" } : null) } as ViewStyle, fade]}
          >
            {heavy && !meterOffers ? (
              <IconButton c={c} icon="RotateCcw" label={t("Restart fresh")} size={24} busy={busy.restart} disabled={busy.restart} onPress={() => run("restart", () => actions.restart(agent))} />
            ) : null}
            {actions.workspace ? <IconButton c={c} icon="FolderOpen" label={t("Open workspace")} size={24} onPress={() => actions.workspace?.(agent)} /> : null}
            <IconButton c={c} icon="ShieldCheck" label={t("Critic")} size={24} busy={busy.critic} disabled={busy.critic} onPress={() => run("critic", () => actions.critic(agent))} />
            <IconButton c={c} icon="AtSign" label={t("Mention to captain")} size={24} onPress={() => actions.mention(agent)} />
            {bucket === "rest" ? (
              <IconButton c={c} icon="Archive" label={t("Archive")} size={24} busy={busy.archive} disabled={busy.archive} onPress={() => run("archive", () => actions.archive(agent))} />
            ) : null}
          </View>
          {heavy && !meterOffers ? (
            <View
              pointerEvents="none"
              accessible={!showActions}
              accessibilityLabel={t("Context is heavy: restart fresh")}
              style={[{ position: "absolute", top: 0, bottom: 0, right: 6, justifyContent: "center", opacity: showActions ? 0 : 1 }, fade]}
            >
              <Icon name="RotateCcw" size={12} color={c.statusWarning} />
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

/**
 * A finished agent as one dense row, Linear-style: its mark, the title, then project · model ·
 * where it left off on a second line, the diff and its age at the right. The card's actions fade
 * in over the right edge on hover (always there on touch), so a row never changes height.
 */
function DoneRow({
  agentRef,
  c,
  actions,
  threads,
  first,
  touch,
}: {
  agentRef: AgentRef;
  c: Colors;
  actions: Actions;
  threads: number;
  first: boolean;
  touch?: boolean;
}) {
  const t = useT();
  const agent = useAgent(agentRef);
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState<Partial<Record<CardAction, boolean>>>({});
  const ease = useEase("background-color", 120);
  const fade = useEase("opacity, visibility", 140);
  if (!agent) return null;
  const run = (key: CardAction, fn: () => void | Promise<void>) => {
    if (busy[key]) return;
    setBusy((b) => ({ ...b, [key]: true }));
    void Promise.resolve()
      .then(fn)
      .finally(() => setBusy((b) => ({ ...b, [key]: false })));
  };
  const title = agent.title?.trim() || t("Untitled");
  const unread = unreadNow(agent);
  const failed = agent.status === "error" || agent.attentionReason === "error";
  const role = roleLabel(agent.labels["faro/role"]);
  const recap = readRecap(agent.metadata);
  const gist = recap?.next ? t("Next: {next}", { next: recap.next }) : recap?.gist;
  const share = recap?.context ?? 0;
  const heavy = share >= 0.6;
  const showActions = hover || !!touch || Object.values(busy).some(Boolean);
  return (
    <View>
      {first ? null : <View style={{ height: 1, marginLeft: 44, backgroundColor: hairline(c) }} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}${unread ? `. ${t("Unread")}` : ""}`}
        onPress={() => actions.open(agent)}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={[{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingLeft: 12, paddingRight: 12, paddingVertical: 6, backgroundColor: hover ? alpha(c.foreground, 0.04) : "transparent" }, ease]}
      >
        <Mark seed={agent.id} size={22} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
            {unread ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} /> : null}
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 13.5, fontWeight: unread ? "600" : "500", letterSpacing: -0.15, fontFamily: SANS }}>
              {agent.parentAgentId ? "↳ " : ""}
              {title}
            </Text>
          </View>
          <Text numberOfLines={1} style={{ color: failed ? c.statusDanger : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {[folderName(agent.cwd), modelLabel(agent.provider, agent.model), role ? t(role) : null, failed ? t("Failed") : gist].filter(Boolean).join("  ·  ")}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          {threads > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <Icon name="GitFork" size={11} color={c.foregroundMuted} />
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{threads}</Text>
            </View>
          ) : null}
          {heavy ? <Icon name="RotateCcw" size={11} color={c.statusWarning} /> : null}
          <WorkspaceDiff c={c} wsRef={agent.workspace} />
          <Text style={{ minWidth: 30, textAlign: "right", color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{t(ago(agent.lastActivityAt))}</Text>
        </View>
        <View
          pointerEvents={showActions ? "auto" : "none"}
          style={[
            {
              position: "absolute",
              right: 8,
              top: 0,
              bottom: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              opacity: showActions ? 1 : 0,
              ...(WEB ? { visibility: showActions ? "visible" : "hidden" } : null),
            } as ViewStyle,
            fade,
          ]}
        >
          <View style={{ flexDirection: "row", gap: 2, padding: 2, borderRadius: R.control, backgroundColor: glass(c).fill, ...edge(`0 0 0 1px ${hairline(c)}`) }}>
            {heavy ? <IconButton c={c} icon="RotateCcw" label={t("Restart fresh")} size={24} busy={busy.restart} disabled={busy.restart} onPress={() => run("restart", () => actions.restart(agent))} /> : null}
            {actions.workspace ? <IconButton c={c} icon="FolderOpen" label={t("Open workspace")} size={24} onPress={() => actions.workspace?.(agent)} /> : null}
            <IconButton c={c} icon="ShieldCheck" label={t("Critic")} size={24} busy={busy.critic} disabled={busy.critic} onPress={() => run("critic", () => actions.critic(agent))} />
            <IconButton c={c} icon="AtSign" label={t("Mention to captain")} size={24} onPress={() => actions.mention(agent)} />
            <IconButton c={c} icon="Archive" label={t("Archive")} size={24} busy={busy.archive} disabled={busy.archive} onPress={() => run("archive", () => actions.archive(agent))} />
          </View>
        </View>
      </Pressable>
    </View>
  );
}

/** A header pill: the captain while idle ("Ask Captain ⌘J"), or "0 working · New task". */
function HeaderPill({ c, label, onPress, lead, hint, accessibilityLabel }: { c: Colors; label: string; onPress: () => void; lead: ReactNode; hint?: string; accessibilityLabel?: string }) {
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={(s) => [
        liquid(c, "soft", 16),
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          height: 34,
          paddingLeft: 7,
          paddingRight: hint ? 7 : 12,
          borderRadius: R.control,
          backgroundColor: (s as Hover).hovered ? glass(c).fill : glass(c).soft,
          transform: [{ scale: (s as Hover).pressed ? 0.97 : 1 }],
        },
        ease,
      ]}
    >
      {lead}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
        {label}
      </Text>
      {hint ? <Kbd c={c}>{hint}</Kbd> : null}
    </Pressable>
  );
}

/** A plain filled button: the one thing to do on a card. */
function PrimaryButton({ c, label, icon, onPress }: { c: Colors; label: string; icon?: string; onPress: () => void }) {
  const ink = inkOn(c.accent);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        height: 34,
        paddingHorizontal: 14,
        borderRadius: R.control,
        backgroundColor: c.accent,
        opacity: (s as Hover).pressed ? 0.8 : (s as Hover).hovered ? 0.92 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={14} color={ink} /> : null}
      <Text style={{ color: ink, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

/** "New task" in the header: Home's composer, so a new start doesn't need the sidebar. */
function NewTaskButton({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(s) => [
        liquid(c, "soft", 16),
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 34,
          paddingHorizontal: 12,
          borderRadius: R.control,
          backgroundColor: (s as Hover).hovered ? glass(c).fill : glass(c).soft,
          transform: [{ scale: (s as Hover).pressed ? 0.96 : 1 }],
        },
        ease,
      ]}
    >
      <Icon name="Plus" size={14} color={c.accent} />
      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

/** A blocked agent with an inline reply, so most unblocks never leave this screen. */
function InboxCard({ agentRef, c, actions }: { agentRef: AgentRef; c: Colors; actions: Actions }) {
  const t = useT();
  const agent = useAgent(agentRef);
  // A half-written reply survives a reload, per agent.
  const [text, setText] = useDraft(`inbox:${agentRef.id}`);
  const [sending, setSending] = useState(false);
  // The question's time ties this card to the chat's buttons: one answer, wherever it is given.
  const answer = useAnswer(agentRef.id, readRecap(agent?.metadata)?.at);
  // The option tapped here: it shows a loader while it sends and a check once it has gone.
  const [picked, setPicked] = useState<string | null>(null);
  if (!agent) return null;
  const recap = readRecap(agent.metadata);
  // Mid-turn waits come with their own text; the recap is from the turn before.
  const waiting = readWaiting(agent.metadata);
  const asking = !!waiting || agent.attentionReason === "permission";
  // A permission or a plan is approved in the chat; typing here steers the agent and approves
  // nothing, so the card says so instead of letting a reply look like an answer.
  const question = waiting?.kind === "question";
  const choices = !asking && agent.status !== "running" ? recap?.choices : null;
  const failed = agent.status === "error" || agent.attentionReason === "error";
  const reason = failed ? t("Failed") : waiting ? t(WAITING_LABEL[waiting.kind]) : asking ? t("Permission") : asksUser(recap) ? t("Question") : t("Needs you");
  const said = waiting ? (waiting.title ?? null) : (recap?.question ?? (recap?.next ? `${t("Next:")} ${recap.next}` : (recap?.gist ?? null)));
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
    <View style={[haloGlass(c, tone), { borderRadius: R.card, padding: 14, gap: 10 }]}>
      <Sheen c={c} inset={R.card} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Mark seed={agent.id} size={24} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", letterSpacing: -0.15, fontFamily: SANS }}>
            {agent.title?.trim() || t("Untitled")}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {/* Faro re-sends marks when the app opens, which moves lastActivityAt; the marks keep the real start. */}
            {`${folderName(agent.cwd)} · ${t("waiting {time}", { time: t(ago(waiting?.at ?? (recap && asksUser(recap) ? recap.at : agent.lastActivityAt))) })}`}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 9, height: 22, borderRadius: R.chip, backgroundColor: alpha(tone, 0.14) }}>
          <Text style={{ color: tone, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{reason}</Text>
        </View>
      </View>
      {said ? (
        <Text numberOfLines={3} style={{ color: c.foreground, fontSize: 13.5, lineHeight: 19, fontFamily: SANS }}>
          {said}
        </Text>
      ) : null}
      {choices?.length ? (
        <ChoiceChips
          c={c}
          choices={choices}
          compact
          onPick={(x) => {
            setPicked(x.letter);
            void answer.pick(x);
          }}
          onNote={answer.note}
          disabled={answer.sending || answer.done}
          pending={answer.sending ? picked : null}
          answered={answer.done ? picked : null}
        />
      ) : null}
      {asking ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <PrimaryButton c={c} icon="ArrowUpRight" label={question ? t("Open to answer") : t("Open to approve")} onPress={() => actions.open(agent)} />
          <Text style={{ flex: 1, minWidth: 140, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
            {question ? t("Answer in the chat.") : t("Approval happens in the chat.")}
          </Text>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={asking ? (question ? t("Or reply without answering…") : t("Or reply without approving…")) : t("Reply…")}
          placeholderTextColor={c.foregroundMuted}
          accessibilityLabel={asking ? t("Reply to the agent without approving") : t("Reply")}
          onSubmitEditing={() => void send()}
          style={{
            flex: 1,
            height: asking ? 32 : 36,
            paddingHorizontal: 12,
            borderRadius: R.control,
            backgroundColor: alpha(c.foreground, asking ? 0.035 : 0.05),
            color: c.foreground,
            fontSize: asking ? 13 : 13.5,
            fontFamily: SANS,
            outlineWidth: 0,
            borderWidth: 0,
          }}
        />
        {/* While asking, sending is the secondary action: no accent fill competing with the CTA. */}
        <IconButton c={c} icon="ArrowUp" busy={sending} label={asking ? t("Send without approving") : t("Send")} filled={!asking} size={30} disabled={!text.trim()} onPress={() => void send()} />
        {asking ? null : <IconButton c={c} icon="ArrowUpRight" label={t("Open")} onPress={() => actions.open(agent)} />}
      </View>
    </View>
  );
}

/** What the captain is doing, and its last answer once the turn ends. */
function CaptainReply({ agentRef, c }: { agentRef: AgentRef; c: Colors }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const [reply, setReply] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  // The whole reply's height: the fold glides between the excerpt and this (web).
  const [full, setFull] = useState(0);
  const [copied, flashCopied] = useFlash();
  const glide = useEase("max-height", 220);
  const tall = full > EXCERPT_H + 4;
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
        // A new reply opens folded again.
        setExpanded(false);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [paseo, agentRef, working, stamp]);

  if (working) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: hairline(c) }}>
        <Dot color={c.accent} live />
        <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{t("Captain is working…")}</Text>
      </View>
    );
  }
  if (!reply) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: hairline(c), paddingTop: 10, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1, fontFamily: SANS }}>{t("Last reply · {time}", { time: t(ago(stamp)) })}</Text>
        <IconButton
          c={c}
          icon={copied ? "Check" : "Copy"}
          tone={copied ? c.statusSuccess : undefined}
          label={copied ? t("Copied") : t("Copy reply")}
          size={24}
          onPress={() => {
            void copyText(reply)
              .then(flashCopied)
              .catch(() => toast.error(t("Copy failed")));
          }}
        />
        {/* Up here as well, so a long reply folds back without scrolling to its end. */}
        {tall ? <FoldButton c={c} open={expanded} size={24} label={expanded ? t("Collapse") : t("Expand")} onPress={() => setExpanded((v) => !v)} /> : null}
      </View>
      {/* Clipped, not a nested scroller: an inner ScrollView traps the wheel on desktop. */}
      <View style={[{ maxHeight: expanded && full ? full : EXCERPT_H, overflow: "hidden" }, glide, tall && !expanded ? EXCERPT_FADE : null]}>
        <View onLayout={(e) => setFull(e.nativeEvent.layout.height)}>
          <Markdown>{reply}</Markdown>
        </View>
      </View>
      {tall ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((v) => !v)}
          style={(s) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 2, opacity: (s as Hover).hovered ? 0.7 : 1 })}
        >
          <Text style={{ color: c.accent, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{expanded ? t("Collapse") : t("Expand")}</Text>
          <Chevron open={expanded} size={13} color={c.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────────────────────

export function MissionScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const home = useRpc(captainHome);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const restart = useRpc(restartAgent);
  const device = useSettings(faroDevice);
  const c = theme.colors;
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  useReadMarks();
  const undoable = useUndoableArchive(t);
  const hidden = undoable.hidden;
  const columnEase = useEase("flex-grow", 220);

  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  // Done-column triage. A project chip filters by folder; the toggles stack.
  const [doneProject, setDoneProject] = useState<string | null>(null);
  const [doneUnread, setDoneUnread] = useState(false);
  const [doneChanges, setDoneChanges] = useState(false);
  // The project filter is one chip; its projects unfold under the row only when asked.
  const [projectsOpen, setProjectsOpen] = useState(false);
  const listed = (a: PluginAgentSnapshot) => isListed(a) && !isCaptain(a) && !hidden.has(a.id);
  // The header counts the whole fleet; the inbox and columns show what the search matches.
  const all = useAgents({ where: listed, orderBy: byActivity, groupBy: agentBucket });
  const groups = useAgents({ where: (a) => listed(a) && agentMatches(a, q), orderBy: byActivity, groupBy: agentBucket });
  // Workspaces with uncommitted changes, for "Has changes".
  const changedRefs = useWorkspaces({ where: (ws) => !!ws.diffStat && ws.diffStat.additions + ws.diffStat.deletions > 0 });
  const changed = useMemo(() => new Set(changedRefs.map((r) => r.key)), [changedRefs]);
  const done = (a: PluginAgentSnapshot) => listed(a) && agentBucket(a) === "rest";
  const doneProjects = useAgents({ where: done, groupBy: (a) => folderName(a.cwd) });
  const project = doneProject && doneProjects.some((g) => g.key === doneProject) ? doneProject : null;
  // Unread first, then by activity: what you haven't seen is what you came for.
  const rest = useAgents({
    where: (a) =>
      done(a) &&
      agentMatches(a, q) &&
      (!project || folderName(a.cwd) === project) &&
      (!doneUnread || unreadNow(a)) &&
      (!doneChanges || changed.has(a.workspace.key)),
    orderBy: (a, b) => Number(unreadNow(b)) - Number(unreadNow(a)) || byActivity(a, b),
  });
  // Grouped by activity time, so a read mark carries the daemon's own timestamp, not this clock's.
  const unreadGroups = useAgents({ where: (a) => listed(a) && unreadNow(a), groupBy: (a) => a.lastActivityAt });
  const unreadCount = unreadGroups.reduce((n, g) => n + g.items.length, 0);
  const oldDone = useAgents({ where: (a) => done(a) && !unreadNow(a) && Date.now() - Date.parse(a.lastActivityAt) > OLD_MS });
  const archiveArm = useArm();
  // Threads per parent, one subscription for every card.
  const childGroups = useAgents({ where: (a) => !!a.parentAgentId && !a.background, groupBy: (a) => a.parentAgentId! });
  const childCounts = useMemo(() => new Map(childGroups.map((g) => [String(g.key), g.items.length])), [childGroups]);
  const captains = useAgents({ where: isCaptain, orderBy: byActivity });
  const captain = captains[0] ?? null;
  const captainStatus = useAgent(captain ?? "", (a) => a.status);
  const captainWorking = captainStatus === "running" || captainStatus === "initializing";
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
  // An idle captain folds to one line. Once opened (a tap, a mention, a turn seen running) it stays
  // open for this visit, so the reply it is about to write doesn't fold away under you.
  const [captainOpen, setCaptainOpen] = useState(false);
  const wantFocus = useRef(false);
  useEffect(() => {
    if (captainWorking || busy) setCaptainOpen(true);
  }, [captainWorking, busy]);
  const captainShown = captainOpen || !!draft.trim();
  useEffect(() => {
    if (captainShown && wantFocus.current) {
      wantFocus.current = false;
      inputRef.current?.focus();
    }
  }, [captainShown]);
  const openCaptain = useCallback(() => {
    if (inputRef.current) inputRef.current.focus();
    else wantFocus.current = true;
    setCaptainOpen(true);
  }, []);
  // Cmd+J / Ctrl+J opens the captain from anywhere on this screen.
  useEffect(() => installCaptainShortcut(openCaptain), [openCaptain]);
  const captainKeys = isMacKeys() ? "⌘J" : "Ctrl J";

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

  const archiveAgents = undoable.archive;
  const actions: Actions = useMemo(
    () => ({
      open: (agent) => navigation?.openAgent({ agentId: agent.id, serverId: agent.hostId }),
      workspace: navigation?.openWorkspace ? (agent) => navigation.openWorkspace({ workspaceId: agent.workspaceId, serverId: agent.hostId }) : undefined,
      archive: (agent) => archiveAgents([{ ref: agent.ref, title: agent.title?.trim() || null }]),
      mention: (agent) => {
        const m = `Re "${agent.title?.trim() || "untitled"}" (${agent.id.slice(0, 7)}, ${folderName(agent.cwd)}): `;
        setDraft((d) => (d.trim() ? `${d.trimEnd()}\n${m}` : m));
        openCaptain();
      },
      critic: async (agent) => {
        try {
          // Faro routes the critic to another vendor with quota; profiles are the fallback.
          const route = await fetchRoute({ kind: "review", avoidVendors: [vendorOf(agent.provider, agent.model ?? null)] }).catch(() => null);
          const pick = route?.picks.find((x) => x.score > -5) ?? null;
          const data = pick ? null : (profiles.data ?? (await fetchProfiles({})));
          const p = data ? (data.profiles.find((x) => x.id === data.defaultId) ?? data.profiles[0]) : null;
          if (!pick && !p) throw new Error(t("No agent profiles."));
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
          toast.show(pick ? t("Critic: {lane}", { lane: pick.label }) : t("Critic started"));
        } catch (e) {
          toast.error(errText(e));
        }
      },
      restart: async (agent) => {
        try {
          const r = await restart({ agentId: agent.id });
          toast.show(r.message);
        } catch (e) {
          toast.error(errText(e));
        }
      },
      reply: async (agent, text) => {
        try {
          await paseo.agents.ref(agent.ref).send(text, { activeTurnBehavior: "steer" });
          toast.show(t("Sent"));
        } catch (e) {
          toast.error(errText(e));
        }
      },
    }),
    [navigation, paseo, toast, profiles.data, fetchProfiles, fetchRoute, restart, archiveAgents, openCaptain, t],
  );

  // "Mark all read" answers in place: the chip turns into a green check with the count for a moment.
  const [marked, flashMarked] = useFlash();
  const markedCount = useRef(0);
  const markAllRead = () => {
    markAgentsRead(unreadGroups.flatMap((g) => g.items.map((r) => ({ id: r.id, lastActivityAt: String(g.key) }))));
    markedCount.current = unreadCount;
    flashMarked();
  };
  const archiveOld = () => {
    if (!archiveArm.armed) {
      archiveArm.arm();
      return;
    }
    archiveArm.disarm();
    archiveAgents(oldDone.map((ref) => ({ ref, title: null })));
  };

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
        if (!pick && !chosen) throw new Error(t("No provider available for the captain."));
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
      toast.show(t("Sent to captain"));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const pad = layout.compact ? 16 : 28;
  const needs = items("needs");
  const filtering = !!project || doneUnread || doneChanges;
  const restShown = showAllRest || search || filtering ? rest : rest.slice(0, REST_LIMIT);

  /**
   * Done's triage on one line: the project (one chip that unfolds its projects), Unread and
   * Changes on the left; the sweeps on the right as quieter buttons.
   */
  const doneCount = allItems("rest").length;
  const doneTools = (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: layout.compact ? "wrap" : "nowrap" }}>
        {doneProjects.length > 1 ? (
          <Chip
            c={c}
            flat
            icon="Folder"
            label={project ?? t("All projects")}
            count={project ? (doneProjects.find((g) => g.key === project)?.items.length ?? 0) : doneCount}
            active={!!project || projectsOpen}
            onPress={() => setProjectsOpen((v) => !v)}
            accessibilityLabel={t("Project: {project}. Change", { project: project ?? t("All projects") })}
          />
        ) : null}
        <Chip c={c} flat icon="Mail" label={t("Unread")} count={unreadCount || undefined} active={doneUnread} onPress={() => setDoneUnread((v) => !v)} accessibilityLabel={t("Unread only")} />
        <Chip c={c} flat icon="FileDiff" label={t("Changes")} active={doneChanges} onPress={() => setDoneChanges((v) => !v)} accessibilityLabel={t("Has changes")} />
        <View style={{ flex: 1 }} />
        {marked ? (
          <View accessibilityRole="text" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 8 }}>
            <Icon name="Check" size={13} color={c.statusSuccess} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
              {t("Marked {n} read", { n: markedCount.current })}
            </Text>
          </View>
        ) : unreadCount > 0 ? (
          <IconButton c={c} icon="CheckCheck" label={t("Mark all read")} size={30} onPress={markAllRead} />
        ) : null}
        {oldDone.length > 0 ? (
          archiveArm.armed ? (
            <Chip
              c={c}
              flat
              icon="Archive"
              active
              label={t("Archive {n}? Tap again", { n: oldDone.length })}
              accessibilityLabel={t("Archive {n} finished, read agents idle for over a day", { n: oldDone.length })}
              onPress={archiveOld}
            />
          ) : (
            <IconButton c={c} icon="Archive" label={t("Archive old done")} size={30} onPress={archiveOld} />
          )
        ) : null}
      </View>
      <Collapse open={projectsOpen && doneProjects.length > 1}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
          <Chip
            c={c}
            flat
            label={t("All projects")}
            count={doneCount}
            active={!project}
            onPress={() => {
              setDoneProject(null);
              setProjectsOpen(false);
            }}
          />
          {doneProjects.map((g) => (
            <Chip
              key={String(g.key)}
              c={c}
              flat
              icon="Folder"
              label={String(g.key)}
              count={g.items.length}
              active={project === g.key}
              onPress={() => {
                setDoneProject((p) => (p === g.key ? null : String(g.key)));
                setProjectsOpen(false);
              }}
              accessibilityLabel={t("Only {project}", { project: String(g.key) })}
            />
          ))}
        </View>
      </Collapse>
    </View>
  );

  // Nothing running: the Working column folds into a header pill and Done takes the width.
  // A search keeps the column, so "No matches." says where nothing matched.
  const runningEmpty = items("running").length === 0;
  const runningShown = !runningEmpty || !!q;

  const empty = (key: Bucket) => (
    <View style={[listGlass(c), { borderRadius: R.card }]}>
      {q || (key === "rest" && filtering) ? (
        <EmptyState c={c} compact art="compass" title={t("No matches.")} />
      ) : key === "running" ? (
        <EmptyState c={c} compact art="radar" title={t("Nothing running.")} action={{ label: t("New task"), icon: "Plus", onPress: () => openFaro("home") }} />
      ) : (
        <EmptyState c={c} compact art="lighthouse" title={t("Nothing finished yet.")} />
      )}
    </View>
  );

  const column = (key: Bucket, refs: readonly AgentRef[], footer?: ReactNode, tools?: ReactNode, grow = 1) => {
    const meta = BUCKETS.find((b) => b.key === key)!;
    const tone = bucketTone(key, c);
    return (
      <View key={key} style={[{ flex: board ? grow : undefined, minWidth: 0, gap: 8 }, board ? columnEase : null]}>
        <Label c={c} count={key === "rest" ? rest.length : refs.length} trailing={<Dot color={tone.color} live={key === "running" && refs.length > 0} size={6} />}>
          {t(meta.title)}
        </Label>
        {tools}
        {refs.length === 0 ? (
          empty(key)
        ) : key === "rest" ? (
          // Done reads as a list: one glass sheet, a row per agent.
          <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden" }]}>
            {refs.map((ref, i) => (
              <Enter key={ref.key} delay={Math.min(i, 8) * 18}>
                <DoneRow agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} first={i === 0} touch={touch} />
              </Enter>
            ))}
          </View>
        ) : (
          // Keyed per agent: a card that changes column fades and lifts into its new place.
          refs.map((ref, i) => (
            <Enter key={ref.key} delay={Math.min(i, 6) * 25}>
              <AgentCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} dense={board} touch={touch} />
            </Enter>
          ))
        )}
        {footer}
      </View>
    );
  };

  const captainCard = captainShown ? (
    <Enter key="captain" delay={40}>
      <Card c={c} style={{ gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Mark seed="captain" size={28} bg={c.accent} fg={c.accentForeground} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }}>{t("Captain")}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {captain ? t("Splits, delegates, asks only for decisions.") : t("Your first task creates one.")}
            </Text>
          </View>
          {captain ? (
            <>
              <Chip c={c} flat label={t("New")} icon="RotateCcw" active={fresh} onPress={() => setFresh((v) => !v)} accessibilityLabel={t("Start a new captain")} />
              <IconButton c={c} icon="ArrowUpRight" label={t("Open captain")} onPress={() => navigation?.openAgent({ agentId: captain.id, serverId: captain.hostId })} />
            </>
          ) : null}
          {!captainWorking && !busy && !draft.trim() ? <IconButton c={c} icon="X" label={t("Close")} onPress={() => setCaptainOpen(false)} /> : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, backgroundColor: alpha(c.foreground, 0.05), borderRadius: R.control + 4, paddingLeft: 14, paddingRight: 6, paddingVertical: 6 }}>
          <TextInput
            ref={inputRef as never}
            value={draft}
            onChangeText={setDraft}
            multiline
            placeholder={t("Ask the captain…")}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("Task for the captain")}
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
          <IconButton c={c} icon="ArrowUp" busy={busy} label={t("Send to captain")} filled size={32} disabled={!draft.trim() || busy} onPress={() => void sendToCaptain()} />
        </View>
        {!draft.trim() ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {QUICK_ORDERS.map((o) => (
              <Chip key={o.label} c={c} flat icon={o.icon} label={t(o.label)} onPress={() => setDraft(o.text)} />
            ))}
          </View>
        ) : null}
        {captain ? <CaptainReply agentRef={captain} c={c} /> : null}
      </Card>
    </Enter>
  ) : null;

  const inboxSection =
    needs.length > 0 ? (
      <Enter key="inbox" delay={80} style={{ gap: 8 }}>
        <Label c={c} count={needs.length} trailing={<Dot color={c.statusWarning} size={6} />}>
          {t("Needs you")}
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
    ) : null;

  return (
    <View testID="faro-mission" style={{ flex: 1, backgroundColor: "transparent" }}>
      <ScrollView contentContainerStyle={{ padding: pad, paddingBottom: 96, alignItems: "center" }} keyboardShouldPersistTaps="handled">
        <View style={{ width: "100%", maxWidth: board ? 1240 : 780, gap: 22 }}>
          {/* Header */}
          <Enter style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: layout.compact ? 26 : 30, fontWeight: "700", letterSpacing: -0.9, fontFamily: SANS }}>
                {t("Mission Control")}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 14, fontFamily: SANS }}>
                {total === 0
                  ? t("No active agents.")
                  : [
                      t("{n} agents", { n: total }),
                      t("{n} working", { n: allItems("running").length }),
                      allItems("needs").length ? t("{n} need you", { n: allItems("needs").length }) : null,
                      unreadCount ? t("{n} unread", { n: unreadCount }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
              </Text>
            </View>
            <View style={[liquid(c, "soft", 16), { flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: 11, borderRadius: R.control, minWidth: 200 }]}>
              <Icon name="Search" size={14} color={c.foregroundMuted} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={t("Search")}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel={t("Search agents")}
                style={{ flex: 1, color: c.foreground, fontSize: 13.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
              />
            </View>
            {!layout.compact || tree ? (
              <View style={[liquid(c, "soft", 16), { flexDirection: "row", padding: 2, gap: 2, borderRadius: R.control }]}>
                {(["board", "list", "tree"] as const).map((key) => {
                  const on = key === "tree" ? tree : !tree && (key === "board") === board;
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="radio"
                      accessibilityLabel={key === "board" ? t("Board") : key === "list" ? t("List") : t("Tree")}
                      accessibilityState={{ checked: on }}
                      onPress={() => setLayoutPref(key)}
                      style={(st) => ({
                        width: 32,
                        height: 30,
                        borderRadius: R.control - 2,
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
            {captainShown ? null : (
              <HeaderPill
                c={c}
                label={t("Ask Captain")}
                hint={layout.compact ? undefined : captainKeys}
                accessibilityLabel={t("Ask the captain…")}
                onPress={openCaptain}
                lead={<Mark seed="captain" size={22} bg={c.accent} fg={c.accentForeground} />}
              />
            )}
            {runningShown || tree ? (
              <NewTaskButton c={c} label={t("New task")} onPress={() => openFaro("home")} />
            ) : (
              <HeaderPill
                c={c}
                label={`${t("{n} working", { n: 0 })}  ·  ${t("New task")}`}
                accessibilityLabel={t("Nothing running. New task")}
                onPress={() => openFaro("home")}
                lead={
                  <View style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}>
                    <Icon name="Plus" size={14} color={c.accent} />
                  </View>
                }
              />
            )}
          </Enter>

          {/* The captain once called (the header's pill, Cmd/Ctrl+J, a mention), then what needs you. */}
          {captainCard}
          {inboxSection}

          {tree ? (
            <Enter delay={120}>
              <AgentTree c={c} q={q} count={total} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
            </Enter>
          ) : q && shown === 0 && total > 0 ? (
            <View style={[listGlass(c), { borderRadius: R.card }]}>
              <EmptyState
                c={c}
                art="compass"
                title={t("No matching agents")}
                hint={t("Nothing matches “{q}” by title, project or provider.", { q: search.trim() })}
                action={{ label: t("Clear search"), icon: "X", onPress: () => setSearch("") }}
              />
            </View>
          ) : (
            /* Board */
            <Enter delay={120} style={{ flexDirection: board ? "row" : "column", gap: board ? 14 : 22, alignItems: "flex-start" }}>
              {runningShown ? column("running", items("running"), undefined, undefined, 1) : null}
              {column(
                "rest",
                restShown,
                rest.length > REST_LIMIT && !search && !filtering ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllRest((v) => !v)}
                    style={(s) => ({ alignItems: "center", paddingVertical: 8, borderRadius: R.control, opacity: (s as Hover).hovered ? 0.7 : 1 })}
                  >
                    <Text style={{ color: c.accent, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>{showAllRest ? t("Show less") : t("{n} more", { n: rest.length - REST_LIMIT })}</Text>
                  </Pressable>
                ) : undefined,
                allItems("rest").length > 0 ? doneTools : undefined,
                runningShown ? 1.35 : 1,
              )}
            </Enter>
          )}

          {profiles.isLoading ? <Loading c={c} /> : null}
        </View>
      </ScrollView>
      {undoable.label ? <UndoBar c={c} label={undoable.label} due={undoable.due} onUndo={undoable.undo} /> : null}
    </View>
  );
}
