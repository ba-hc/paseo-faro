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
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RollLine, SLOT } from "./flair";
import { Animated, Easing, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type TextStyle, type ViewStyle } from "react-native";
import { LABEL_ROLE, ROLE_CAPTAIN, ROLE_CRITIC, ROUTE_META, captainHome, faroDevice, listProfiles, restartAgent, routeTask } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import { WAITING_LABEL, readSnooze, readWaiting } from "../shared/waiting";
import { isTaste, readRecap, waitsOnAnswer } from "../shared/recap";
import {
  EASE_FLUID,
  MONO,
  R,
  SANS,
  agentBucket,
  alpha,
  isUnread,
  ago,
  byActivity,
  folderName,
  isCaptain,
  isLight,
  isListed,
  markFor,
  modelLabel,
  neutral,
  roleLabel,
  type Bucket,
  type Colors,
  type Hover,
} from "./tokens";
import { isMarkedRead, markAgentsRead, openFaro, shareNavigation, useCoarsePointer, useReadMarks } from "./nav";
import { enterSends, monogram } from "./logic";
import { useT, type Translate } from "./i18n";
import { Button, Enter, IconButton, Kbd, Loading, PixelLoader, Segmented, Sheen, backdrop, dataAttr, edge, edgeFade, liquid, morph, morphMark, raised, useArm, useEase, useFlip, useReducedMotion, DiffStat, Elapsed } from "./ui";
import { AgentGlyph, AgentTree, FoldButton, MessageGraph, SectionLabel, StateDot, agentMatches, dotState, useFluid } from "./graph";
import { fuzzyHas } from "./fuzzy";
import { useDraft } from "./draft";
import { Chevron, Collapse, useFlash } from "./motion";
import { anchorRect, installCaptainShortcut, installKeys, isMacKeys } from "./web";
import { setPendingArchives, usePendingArchives } from "./pending";
import { AnswerCard } from "./answer";
import { UndoToast, offerUndo, useAnswered } from "./undo";
import { EmptyState } from "./art";
import { UNBLOCK_BASE, clockOf, faroMission, laneOrder, pairKey, titleFrom, unblockText, type MissionValues } from "../shared/mission";
import { linkRemove, linkStart, missionCoordinate, missionNote } from "../shared/mission-rpc";
import { BriefSection, OrderLog, OrderSuggestions, useOrderEnv, useOrders } from "./brief";
import { CrewSheet, ResolvedSheet, useCrewCount, useCrewProjects } from "./crew";
import { SoftTag } from "./contract-ask";
import { YourQueue } from "./load";
import { LiveLineView, OverlapBadge, PrBadge, Ring, StatusLineView, ToggleChip, VerdictTag, statusLook } from "./mission-chips";
import { useCardPrs, useEvents, useLinks, useOverlaps, type Pair } from "./mission-data";
import { LinkPopover, QueuedCard } from "./mission-link";
import { MissionCtx, MissionPeekOverlay, useMission, type MissionCtxValue } from "./mission-peek";
import { byNeedRank, kbAct, kbMove, kbStarts, peekKindOf, resolvedToday, statusLine } from "./mission-state";
import { usePeeks, type PeekTarget } from "./peek";
import { RadarChip, RadarStrip } from "./radar";
import { SomedaySection } from "./someday";
import { EtaLine } from "./eta";
import { pulseOf } from "./pulse";
import { stallOf } from "./stall";

const WEB = Platform.OS === "web";

const QUICK_ORDERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  { label: "Status", icon: "Activity", text: "Give me the status of every agent: what's running, what waits on me, what needs review." },
  { label: "Review done", icon: "Eye", text: "Review what the agents in Review delivered: read each diff, run its check, tell me what you'd approve." },
  { label: "Unblock", icon: "Unlock", text: UNBLOCK_BASE },
  { label: "Plan today", icon: "CalendarCheck", text: "Propose today's plan from what's open: priorities, what to delegate, in what order." },
];

const REST_LIMIT = 12;
/** How long an archive can be undone before it is sent. */
const UNDO_MS = 5_000;
/** "Archive old done" takes finished, read agents idle this long. */
const OLD_MS = 24 * 3600_000;
/** The captain's last reply, folded: about five lines of body text. */
const EXCERPT_H = 104;
/** The widest the board grows; past it the lanes would read as two far-apart lists. */
const MAX_W = 1400;
/** The board's cards and lanes: the prototype's 16. */
const CARD_R = 16;
/** The folded excerpt fades out over its last lines instead of stopping mid-line (web). */
const EXCERPT_FADE = WEB
  ? ({ maskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)" } as unknown as ViewStyle)
  : null;

// ── Layout math (pure; tests/mission-port.test.mjs runs this block) ──

/** "Needs you" cards: at least 250 px wide and 10 apart, as many to a row as fit (CSS auto-fill minmax(250px, 1fr)). */
export const NEED_MIN = 250;
export const NEED_GAP = 10;
/** From this width the board's lanes sit side by side and the list shows every column. */
export const WIDE_MIN = 640;

/** How many columns of at least `min` fit in `width` with `gap` between them; one at the least. */
export function gridColumns(width: number, min: number = NEED_MIN, gap: number = NEED_GAP): number {
  if (!(width > 0)) return 1;
  return Math.max(1, Math.floor((width + gap) / (min + gap)));
}

/** Each column's width, floored so rounding never pushes the last card onto a new row. */
export function gridCell(width: number, cols: number, gap: number = NEED_GAP): number {
  const n = Math.max(1, Math.floor(cols));
  return Math.max(0, Math.floor((width - gap * (n - 1)) / n));
}

/**
 * Whether a key focuses Mission's search: the "/" character, however the layout types it (Shift+7
 * on a Spanish keyboard), never with ⌘/Ctrl or Alt, a held key, inside a field or under a dialog.
 */
export function slashFocuses(k: { key: string; mod: boolean; alt: boolean; typing: boolean; dialog: boolean; repeat: boolean }): boolean {
  return k.key === "/" && !k.mod && !k.alt && !k.typing && !k.dialog && !k.repeat;
}

/** On screen: laid out (a screen Paseo keeps mounted while hidden measures zero) and inside the window. */
export function boxShows(box: { x: number; y: number; w: number; h: number } | null, viewW: number, viewH: number): boolean {
  return !!box && box.w > 0 && box.h > 0 && box.x < viewW && box.x + box.w > 0 && box.y < viewH && box.y + box.h > 0;
}

// ── end of layout math ──

/** Unread in Paseo and not cleared by "Mark all read" here (the SDK can't clear Paseo's own flag). */
const unreadNow = (a: PluginAgentSnapshot) => isUnread(a) && !isMarkedRead(a);

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a waiting agent asks of you, in one or two words. */
function needLabel(agent: PluginAgentSnapshot): string {
  if (agent.status === "error" || agent.attentionReason === "error") return "Failed";
  const waiting = readWaiting(agent.metadata);
  if (waiting) return WAITING_LABEL[waiting.kind];
  if (agent.attentionReason === "permission") return "Permission";
  if (waitsOnAnswer(agent)) return "Question";
  return "Needs you";
}

type Actions = {
  open: (agent: PluginAgentSnapshot) => void;
  /** Opens the agent's workspace (its Overview panel lives there); absent on hosts without it. */
  workspace?: (agent: PluginAgentSnapshot) => void;
  /** Hides the card at once and archives after the Undo window. */
  archive: (agent: PluginAgentSnapshot) => void;
  mention: (agent: PluginAgentSnapshot) => void;
  /** "Then...": start another task when this thread finishes. */
  link?: (agent: PluginAgentSnapshot) => void;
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
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 13, fontFamily: SANS }}>
            {label}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Undo archive")}
            onPress={onUndo}
            style={(s) => ({ height: 32, paddingHorizontal: 12, borderRadius: R.chip, justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.accent, 0.14) : "transparent" })}
          >
            <Text style={{ color: c.accent, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Undo")}</Text>
          </Pressable>
          <Countdown c={c} due={due} />
        </View>
      </Enter>
    </View>
  );
}

// ── Small pieces ──────────────────────────────────────────────────────────────────────────────

function WorkspaceDiff({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11} bar={false} /> : null;
}

/** Working: a live clock since the turn began ("2:14"), proof of life with no spinner. Otherwise how long ago it last moved. */
function Since({ c, agent, size = 11.5 }: { c: Colors; agent: PluginAgentSnapshot; size?: number }) {
  const t = useT();
  const since = useWorkspace(agent.workspace, (ws) => ws.statusEnteredAt);
  const style: TextStyle = { color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], fontFamily: MONO };
  if ((agent.status === "running" || agent.status === "initializing") && since) return <Elapsed since={since} style={style} />;
  return <Text style={style}>{t(ago(agent.lastActivityAt))}</Text>;
}

/** A project's initial on its own colour, the same squircle the sidebar shows, at 14 px. */
function ProjectInitial({ name, size = 14 }: { name: string; size?: number }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        ...(m.ring ? edge(`inset 0 0 0 0.5px ${m.ring}`) : null),
      }}
    >
      <Text style={{ color: m.fg, fontSize: Math.round(size * 0.6), lineHeight: size, fontWeight: "700", fontFamily: SANS }}>{monogram(name).charAt(0)}</Text>
    </View>
  );
}

/** One of the Done lane's filters: a 22 px tab that rises when chosen. */
function FilterTab({ c, label, on, onPress, trailing, accessibilityLabel }: { c: Colors; label: string; on: boolean; onPress: () => void; trailing?: string; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color, box-shadow", 150);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 3,
          height: 22,
          paddingHorizontal: 8,
          borderRadius: 6,
          flexShrink: 1,
          minWidth: 0,
          backgroundColor: on ? k.raised : (st as Hover).hovered ? k.hover : "transparent",
          ...edge(on ? `0 0 0 0.5px ${k.line}` : "none"),
        } as ViewStyle,
        ease,
      ]}
    >
      <Text numberOfLines={1} style={{ flexShrink: 1, color: on ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {label}
      </Text>
      {trailing ? <Icon name={trailing} size={11} color={c.foregroundMuted} /> : null}
    </Pressable>
  );
}

// ── Card actions ──────────────────────────────────────────────────────────────────────────────

type CardAction = "critic" | "archive";

/** The actions an agent offers on the board and in the list, by its state. */
function ActionButtons({ c, agent, actions, onBusy }: { c: Colors; agent: PluginAgentSnapshot; actions: Actions; onBusy?: (busy: boolean) => void }) {
  const t = useT();
  // One flag per action: a second press while it runs does nothing, and the others stay usable.
  const [busy, setBusy] = useState<Partial<Record<CardAction, boolean>>>({});
  const any = Object.values(busy).some(Boolean);
  useEffect(() => onBusy?.(any), [any]);
  const run = (key: CardAction, fn: () => void | Promise<void>) => {
    if (busy[key]) return;
    setBusy((b) => ({ ...b, [key]: true }));
    void Promise.resolve()
      .then(fn)
      .finally(() => setBusy((b) => ({ ...b, [key]: false })));
  };
  const bucket = agentBucket(agent);
  return (
    <>
      {actions.workspace ? <IconButton c={c} icon="FolderOpen" label={t("Open workspace")} size={26} onPress={() => actions.workspace?.(agent)} /> : null}
      {bucket !== "needs" ? (
        <IconButton c={c} icon="ShieldCheck" label={t("Critic")} size={26} busy={busy.critic} disabled={busy.critic} onPress={() => run("critic", () => actions.critic(agent))} />
      ) : null}
      {bucket === "running" && actions.link ? <IconButton c={c} icon="Link" label={t("Then…")} tip={t("Start another task when this one finishes")} size={26} onPress={() => actions.link?.(agent)} /> : null}
      <IconButton c={c} icon="AtSign" label={t("Mention to captain")} size={26} onPress={() => actions.mention(agent)} />
      {bucket === "rest" ? (
        <IconButton c={c} icon="Archive" label={t("Archive")} size={26} busy={busy.archive} disabled={busy.archive} onPress={() => run("archive", () => actions.archive(agent))} />
      ) : null}
    </>
  );
}

/**
 * The actions over a card's corner while the pointer or focus is on it: a small glass capsule that
 * drops in. It holds its place while hidden, so nothing under it moves.
 */
function ActionCapsule({ c, show, children, style }: { c: Colors; show: boolean; children: ReactNode; style: ViewStyle }) {
  const k = neutral(isLight(c.surface0));
  const reduce = useReducedMotion();
  const motion =
    WEB && !reduce
      ? ({ transitionProperty: "opacity, transform, visibility", transitionDuration: "180ms, 300ms, 180ms", transitionTimingFunction: `ease, ${EASE_FLUID}, linear` } as unknown as ViewStyle)
      : null;
  return (
    <View
      pointerEvents={show ? "auto" : "none"}
      style={[
        {
          position: "absolute",
          zIndex: 2,
          flexDirection: "row",
          gap: 1,
          padding: 2,
          borderRadius: R.chip,
          backgroundColor: k.pop,
          ...edge(k.shadowPop),
          ...backdrop(c, 24),
          opacity: show ? 1 : 0,
          transform: [{ translateY: show ? 0 : -3 }, { scale: show ? 1 : 0.96 }],
          transformOrigin: "100% 0",
          ...(WEB ? { visibility: show ? "visible" : "hidden" } : null),
        } as ViewStyle,
        motion,
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** "Past 60 %": a fresh agent that reads a progress file thinks clearer than one this full. */
function RestartHint({ c, agent, actions }: { c: Colors; agent: PluginAgentSnapshot; actions: Actions }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 7 }}>
      <Icon name="RefreshCw" size={12} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {t("Past 60%. A fresh agent would think clearer.")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Restart fresh")}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void actions.restart(agent).finally(() => setBusy(false));
        }}
        style={(s) => ({ opacity: busy ? 0.5 : (s as Hover).hovered ? 0.7 : 1 })}
      >
        <Text style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Restart fresh")}</Text>
      </Pressable>
    </View>
  );
}

// ── Board card ────────────────────────────────────────────────────────────────────────────────

/**
 * An agent on the board, the prototype's card: its mark and model, the title, what it is doing (or
 * where it left off), and a footer with the project, threads, diff and time. A raised sheet that
 * lifts a pixel on hover, with its actions in a capsule over the corner (in the footer on touch).
 * Resting on it opens its peek (a long press on touch); what it waits on, what is off, its PR and
 * the files it shares sit on its own lines, and nothing here changes its height after it appears.
 */
const BoardCard = memo(function BoardCard({ agentRef, c, actions, threads, touch }: { agentRef: AgentRef; c: Colors; actions: Actions; threads: number; touch: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const mission = useMission();
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const reduce = useReducedMotion();
  const lift = useFluid("box-shadow, transform", 250);
  const anchor = useRef<View | null>(null);
  const glow = useMemo(() => (WEB ? dataAttr("data-faro-glow", "") : null), []);
  const bucketNow = agent ? agentBucket(agent) : "rest";
  const kind = peekKindOf(bucketNow);
  const target = useMemo<PeekTarget>(() => ({ key: agentRef.key, ref: agentRef, kind, anchor }), [agentRef.key, kind]);
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  const mark = useMemo(() => morphMark(`m-${agentRef.id}`), [agentRef.id]);
  const place = useCallback(
    (node: View | null) => {
      anchor.current = node;
      glow?.(node);
      mark(node);
    },
    [glow, mark],
  );
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const title = agent.title?.trim() || t("Untitled");
  const project = folderName(agent.cwd);
  const bucket = bucketNow;
  const running = bucket === "running";
  const role = roleLabel(agent.labels["faro/role"]);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const gist = recap?.next ? t("Next: {next}", { next: recap.next }) : recap?.gist;
  // Past 60 % of its window, a fresh agent reading a progress file does better.
  const heavy = !running && (recap?.context ?? 0) >= 0.6;
  const showActions = !touch && (hover || focused || busy);
  const status = statusLine(agent.metadata, bucket);
  const pr = mission.prs[agent.cwd] ?? null;
  const pair = mission.pairs.find((p) => p.a === agent.id || p.b === agent.id);
  return (
    <Pressable
      ref={place}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${t(running ? "Working" : "Done")}${unread ? `. ${t("Unread")}` : ""}`}
      onPress={() => actions.open(agent)}
      onLongPress={touch ? () => mission.peek?.openFor(target) : undefined}
      onHoverIn={() => {
        setHover(true);
        if (running) mission.hold(true);
        mission.peek?.hoverRow(target, target.key);
      }}
      onHoverOut={() => {
        setHover(false);
        if (running) mission.hold(false);
        mission.peek?.leaveRow();
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={(st) => [
        {
          ...raised(c, hover),
          borderRadius: CARD_R,
          paddingTop: 11,
          paddingHorizontal: 12,
          paddingBottom: 10,
          transform: [{ translateY: hover && !reduce && !(st as Hover).pressed ? -1 : 0 }, { scale: (st as Hover).pressed ? 0.985 : 1 }],
        } as ViewStyle,
        lift,
      ]}
    >
      <Ring c={c} on={mission.kbId === agent.id} radius={CARD_R} />
      {touch ? null : (
        <ActionCapsule c={c} show={showActions} style={{ top: 8, right: 8 }}>
          <ActionButtons c={c} agent={agent} actions={actions} onBusy={setBusy} />
        </ActionCapsule>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 7, minWidth: 0 }}>
        {unread ? (
          <View style={{ width: 14, alignItems: "center" }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.foreground }} />
          </View>
        ) : (
          <AgentGlyph c={c} agent={agent} size={14} />
        )}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {[modelLabel(agent.provider, agent.model), role ? t(role) : null].filter(Boolean).join(" · ")}
        </Text>
        <View style={{ flex: 1 }} />
        {running ? <Since c={c} agent={agent} /> : null}
      </View>
      <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: unread ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS, marginBottom: 6 }}>
        {agent.parentAgentId ? "↳ " : ""}
        {title}
      </Text>
      {running ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
          <PixelLoader color={c.foregroundMuted} size={2} />
          {mission.line === "live" ? (
            <LiveLineView c={c} agentId={agent.id} fallback={gist ?? t("Working")} shimmer={WEB && !reduce} />
          ) : (
            // The text shimmers on web (data-faro-shimmer, web.ts): alive without another spinner.
            <Text ref={WEB && !reduce ? dataAttr("data-faro-shimmer", "") : undefined} numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
              {gist ?? t("Working")}
            </Text>
          )}
        </View>
      ) : gist ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          {gist}
        </Text>
      ) : null}
      {/* How long turns like this one usually take, from the ones that finished before (nothing until there are five). */}
      {running ? (
        <View style={{ marginTop: 3, paddingLeft: 18 }}>
          <EtaLine c={c} metadata={agent.metadata} working />
        </View>
      ) : null}
      {status ? <StatusLineView c={c} line={status} /> : null}
      {heavy ? <RestartHint c={c} agent={agent} actions={actions} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 9, paddingTop: 9, borderTopWidth: 1, borderTopColor: k.line2, minHeight: 24, minWidth: 0 }}>
        <ProjectInitial name={project} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {project}
        </Text>
        <View style={{ flex: 1 }} />
        {threads > 0 ? (
          <View accessibilityLabel={t("{n} threads", { n: threads })} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon name="GitFork" size={11} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{threads}</Text>
          </View>
        ) : null}
        <SoftTag c={c} metadata={agent.metadata} />
        {pair ? <OverlapBadge c={c} pair={pair} other={mission.nameOf(pair.a === agent.id ? pair.b : pair.a)} onPress={mission.onPairs} /> : null}
        {pr ? <PrBadge c={c} chip={pr} /> : null}
        <WorkspaceDiff c={c} wsRef={agent.workspace} />
        {running ? null : <Since c={c} agent={agent} size={11} />}
        {touch ? (
          <View style={{ flexDirection: "row", marginRight: -4 }}>
            <ActionButtons c={c} agent={agent} actions={actions} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

/** A lane of the board: a soft well, its state and count on top, the cards inside. */
function Lane({ c, state, title, count, tools, below, wide, children }: { c: Colors; state: "work" | "done"; title: string; count: number; tools?: ReactNode; below?: ReactNode; wide: boolean; children: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  // Cards that change places in the lane glide there; one that arrives fades in (Enter).
  const flip = useFlip();
  return (
    <View
      ref={flip}
      style={{
        flexGrow: wide ? 1 : 0,
        flexBasis: wide ? 0 : "auto",
        minWidth: 0,
        alignSelf: wide ? "flex-start" : "stretch",
        backgroundColor: k.well,
        borderRadius: CARD_R,
        padding: 6,
        gap: 6,
        minHeight: 120,
      }}
    >
      <View style={{ paddingLeft: 8, paddingRight: 2 }}>
        <SectionLabel c={c} height={32} lead={<StateDot c={c} state={state} />} label={title} count={count} trailing={tools} />
      </View>
      {below}
      {children}
    </View>
  );
}

// ── List ──────────────────────────────────────────────────────────────────────────────────────

/** A column title in the list's header row. */
function Head({ c, children, flex, width, right }: { c: Colors; children: string; flex?: number; width?: number; right?: boolean }) {
  return (
    <Text numberOfLines={1} style={{ flex, width, minWidth: 0, textAlign: right ? "right" : "left", color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
      {children}
    </Text>
  );
}

/**
 * One agent as a 44 px row: state, title, project, what it is doing, model and time. Narrow, the
 * project and what it is doing share a second line. Actions drop in over the right on hover; resting
 * on the row opens its peek. Open questions, its PR and shared files sit after the title; what is
 * off (drift) or what it waits on replaces "what it is doing", and its verdict is a tag after it.
 */
const ListRow = memo(function ListRow({ agentRef, c, actions, wide, touch, last }: { agentRef: AgentRef; c: Colors; actions: Actions; wide: boolean; touch: boolean; last: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const mission = useMission();
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState(false);
  const ease = useEase("background-color", 120);
  const anchor = useRef<View | null>(null);
  const bucketNow = agent ? agentBucket(agent) : "rest";
  const kind = peekKindOf(bucketNow);
  const target = useMemo<PeekTarget>(() => ({ key: agentRef.key, ref: agentRef, kind, anchor }), [agentRef.key, kind]);
  const mark = useMemo(() => morphMark(`m-${agentRef.id}`), [agentRef.id]);
  const place = useCallback(
    (node: View | null) => {
      anchor.current = node;
      mark(node);
    },
    [mark],
  );
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const bucket = bucketNow;
  const state = dotState(agent, bucket);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const project = folderName(agent.cwd);
  const title = agent.title?.trim() || t("Untitled");
  const status = statusLine(agent.metadata, bucket);
  const look = status && status.kind !== "verdict" ? statusLook(c, status, t) : null;
  const verdict = status && status.kind === "verdict" ? status : null;
  const now = look
    ? look.text
    : bucket === "needs"
      ? t(needLabel(agent))
      : bucket === "running"
        ? recap?.next
          ? t("Next: {next}", { next: recap.next })
          : t("Working")
        : (recap?.gist ?? (unread ? t("Unread") : ""));
  const nowColor = look ? look.tone : state === "failed" ? c.statusDanger : state === "need" ? c.statusWarning : c.foregroundMuted;
  const showActions = !touch && (hover || busy);
  const pr = mission.prs[agent.cwd] ?? null;
  const pair = mission.pairs.find((p) => p.a === agent.id || p.b === agent.id);
  const badges = (
    <>
      <SoftTag c={c} metadata={agent.metadata} />
      {pair ? <OverlapBadge c={c} pair={pair} other={mission.nameOf(pair.a === agent.id ? pair.b : pair.a)} onPress={mission.onPairs} /> : null}
      {pr ? <PrBadge c={c} chip={pr} /> : null}
    </>
  );
  return (
    <Pressable
      ref={place}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${now}`}
      onPress={() => actions.open(agent)}
      onLongPress={touch ? () => mission.peek?.openFor(target) : undefined}
      onHoverIn={() => {
        setHover(true);
        mission.peek?.hoverRow(target, target.key);
      }}
      onHoverOut={() => {
        setHover(false);
        mission.peek?.leaveRow();
      }}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: wide ? 44 : 52,
          paddingHorizontal: 14,
          paddingVertical: wide ? 0 : 7,
          backgroundColor: mission.kbId === agent.id ? alpha(c.accent, 0.12) : mission.hoverId === agent.id ? alpha(c.accent, 0.07) : hover ? k.hover : "transparent",
          borderBottomWidth: last ? 0 : 1,
          borderBottomColor: k.line2,
        },
        ease,
      ]}
    >
      <View style={{ width: 18, alignItems: "center" }}>
        <StateDot c={c} state={state} />
      </View>
      {wide ? (
        <>
          <View style={{ flex: 2.2, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
              {agent.parentAgentId ? "↳ " : ""}
              {title}
            </Text>
            {badges}
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <ProjectInitial name={project} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {project}
            </Text>
          </View>
          <View style={{ flex: 1.6, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            {look ? <Icon name={look.icon} size={12} color={look.tone} /> : null}
            {bucket === "running" && mission.line === "live" && !look ? (
              <LiveLineView c={c} agentId={agent.id} fallback={now} size={12.5} />
            ) : (
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: nowColor, fontSize: 12.5, fontWeight: bucket === "needs" ? "500" : "400", fontFamily: SANS }}>
                {now}
              </Text>
            )}
            {verdict ? <VerdictTag c={c} line={verdict} /> : null}
          </View>
          <View style={{ width: 90, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AgentGlyph c={c} agent={agent} size={12} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {modelLabel(agent.provider, agent.model)}
            </Text>
          </View>
        </>
      ) : (
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 13, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
              {agent.parentAgentId ? "↳ " : ""}
              {title}
            </Text>
            {badges}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: nowColor, fontSize: 11.5, fontFamily: SANS }}>
              {[project, now].filter(Boolean).join(" · ")}
            </Text>
            {verdict ? <VerdictTag c={c} line={verdict} /> : null}
          </View>
        </View>
      )}
      <View style={{ width: wide ? 60 : undefined, alignItems: "flex-end" }}>
        <Since c={c} agent={agent} />
      </View>
      {touch ? null : (
        <ActionCapsule c={c} show={showActions} style={{ right: 8, top: "50%", marginTop: -15 }}>
          <ActionButtons c={c} agent={agent} actions={actions} onBusy={setBusy} />
        </ActionCapsule>
      )}
    </Pressable>
  );
});

// ── Header and captain ────────────────────────────────────────────────────────────────────────

/** The captain's tile: a dark square with the ship's wheel, like an app icon, in every theme. */
function CaptainTile() {
  const look = WEB
    ? ({ backgroundImage: "linear-gradient(145deg, #2C2C33, #0F0F12)", boxShadow: "inset 0 0 0 0.5px rgba(255, 255, 255, 0.15)" } as unknown as ViewStyle)
    : { backgroundColor: "#1C1C21" };
  return (
    <View style={[{ width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" }, look]}>
      <Icon name="ShipWheel" size={17} color="#FFFFFF" />
    </View>
  );
}

/** The captain's last answer once its turn ends, folded to a few lines. */
function CaptainReply({ agentRef, c, inset }: { agentRef: AgentRef; c: Colors; inset: number }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const [reply, setReply] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  // The whole reply's height: the fold glides between the excerpt and this (web).
  const [full, setFull] = useState(0);
  const [copied, flashCopied] = useFlash();
  const glide = useFluid("max-height", 300);
  const tall = full > EXCERPT_H + 4;
  const working = agent?.status === "running" || agent?.status === "initializing";
  const stamp = agent?.lastActivityAt ?? "";
  const k = neutral(isLight(c.surface0));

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

  // While it works the status line says so; the reply comes back when the turn ends.
  if (working || !reply) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: k.line2, paddingTop: 10, paddingBottom: 12, paddingLeft: inset, paddingRight: 12, gap: 6 }}>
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

type MissionView = "board" | "list" | "tree" | "graph";
type DoneFilter = "all" | "unread" | "changes";

const DEFAULT_PREFS: MissionValues = faroMission.schema.parse({});

/** A needs-you card in the grid: its answer card, the ring the keyboard or the brief puts on it, and its place for the peek. */
function NeedCell({ agentRef, c, cell, delay, touch, compact, onOpen, first }: { agentRef: AgentRef; c: Colors; cell: number; delay: number; touch: boolean; compact: boolean; onOpen: (agent: PluginAgentSnapshot) => void; first: boolean }) {
  const mission = useMission();
  const anchor = useRef<View | null>(null);
  const target = useMemo<PeekTarget>(() => ({ key: `grid:${agentRef.key}`, ref: agentRef, kind: "ask", anchor }), [agentRef.key]);
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  return (
    <Enter delay={delay} style={cell ? { width: cell } : { flexGrow: 1, flexBasis: NEED_MIN, minWidth: 0 }}>
      <View ref={anchor}>
        <AnswerCard agentRef={agentRef} c={c} touch={touch} compact={compact} onOpen={onOpen} keys={first && !touch} />
        <Ring c={c} on={mission.kbId === agentRef.id} radius={CARD_R} />
        <Ring c={c} on={mission.hoverId === agentRef.id && mission.kbId !== agentRef.id} soft radius={CARD_R} />
      </View>
    </Enter>
  );
}

/** The pairs of threads that edited the same files, with a way to ask both to coordinate. */
function PairsStrip({ c, pairs, nameOf, busy, onCoordinate }: { c: Colors; pairs: readonly Pair[]; nameOf: (id: string) => string; busy: string | null; onCoordinate: (pair: Pair) => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  if (!pairs.length) return null;
  return (
    <View style={{ gap: 2, marginBottom: 14, padding: 6, borderRadius: CARD_R, backgroundColor: k.well }}>
      {pairs.map((p) => {
        const key = pairKey(p.a, p.b);
        return (
          <View key={key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="Files" size={14} color={p.co ? c.foregroundMuted : c.statusWarning} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
              <Text style={{ fontWeight: "600" }}>{nameOf(p.a)}</Text>
              {" ↔ "}
              <Text style={{ fontWeight: "600" }}>{nameOf(p.b)}</Text>
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, flexShrink: 1, minWidth: 0 }}>
              {p.files.slice(0, 3).map((f) => (
                <View key={f} style={{ paddingHorizontal: 6, height: 20, justifyContent: "center", borderRadius: 5, backgroundColor: alpha(c.foreground, 0.07) }}>
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11, fontFamily: MONO }}>
                    {f.split("/").pop()}
                  </Text>
                </View>
              ))}
              {p.files.length > 3 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, alignSelf: "center", fontFamily: SANS }}>{`+${p.files.length - 3}`}</Text> : null}
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${t("since")} ${clockOf(p.at)}`}</Text>
            <View style={{ flex: 1 }} />
            {p.co ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Coordinated")}</Text>
              </View>
            ) : (
              <Button c={c} size="xs" variant="secondary" icon="ArrowLeftRight" label={t("Coordinate")} tip={t("Each one gets a note with the other's files.")} busy={busy === key} disabled={busy === key} onPress={() => onCoordinate(p)} />
            )}
          </View>
        );
      })}
    </View>
  );
}

/** The keys Mission answers, as a quiet pill at the foot while the keyboard is on a card. */
function KeyHint({ c, board, bottom }: { c: Colors; board: boolean; bottom: number }) {
  const t = useT();
  const Item = ({ keys, label }: { keys: string[]; label: string }) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {keys.map((x) => (
        <Kbd key={x} c={c}>
          {x}
        </Kbd>
      ))}
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text>
    </View>
  );
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom, alignItems: "center", paddingHorizontal: 16 }}>
      <Enter>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[liquid(c, "fill", 24), { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "center", gap: 14, minHeight: 36, paddingHorizontal: 14, paddingVertical: 6, borderRadius: R.float }]}>
          <Item keys={["↑", "↓"]} label={t("move")} />
          {board ? <Item keys={["←", "→"]} label={t("lanes")} /> : null}
          <Item keys={["Space"]} label={t("look")} />
          <Item keys={["↵"]} label={t("open")} />
          <Item keys={["Esc"]} label={t("done")} />
        </View>
      </Enter>
    </View>
  );
}

const NONE_STALLED: ReadonlySet<string> = new Set();

/**
 * Threads that have gone quiet while they work, for "Blocked first": the stream's own read, five
 * seconds apart. The read runs off the render: the screen redraws only when the set itself changes.
 */
function useStalled(enabled: boolean): ReadonlySet<string> {
  const working = useAgents({ where: (a) => enabled && isListed(a) && !isCaptain(a) && agentBucket(a) === "running", groupBy: (a) => `${a.id}|${a.backgroundWork?.count ?? 0}` });
  const [stalled, setStalled] = useState<ReadonlySet<string>>(NONE_STALLED);
  useEffect(() => {
    const read = () => {
      const out = new Set<string>();
      const now = Date.now();
      for (const g of enabled ? working : []) {
        const [id, bg] = String(g.key).split("|");
        const p = pulseOf(id);
        const s = stallOf({ working: true, known: !!p, lastOutputAt: p?.lastOutputAt ?? null, tool: p?.tool ?? null, toolSince: p?.toolSince ?? null, backgroundWork: Number(bg) || 0, now });
        if (s?.kind === "stuck") out.add(id!);
      }
      setStalled((was) => (was.size === out.size && [...out].every((id) => was.has(id)) ? was : out.size ? out : NONE_STALLED));
    };
    read();
    if (!enabled) return;
    const timer = setInterval(read, 5_000);
    return () => clearInterval(timer);
  }, [enabled, working]);
  return stalled;
}

export function MissionScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const home = useRpc(captainHome);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const restart = useRpc(restartAgent);
  const noteRpc = useRpc(missionNote);
  const coordinateRpc = useRpc(missionCoordinate);
  const linkStartRpc = useRpc(linkStart);
  const linkRemoveRpc = useRpc(linkRemove);
  const device = useSettings(faroDevice);
  const missionSettings = useSettings(faroMission);
  const prefs = missionSettings.status === "ready" ? missionSettings.values : DEFAULT_PREFS;
  const c = theme.colors;
  const k = neutral(isLight(c.surface0));
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const view = useWindowDimensions();
  useReadMarks();
  const undoable = useUndoableArchive(t);
  const hidden = undoable.hidden;

  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const q = search.trim().toLowerCase();
  // Done's triage: one filter at a time, and a project picked from a row that unfolds when asked.
  const [doneFilter, setDoneFilter] = useState<DoneFilter>("all");
  const [doneProject, setDoneProject] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  // The content's width, measured: the needs grid and the lanes follow it, not the window.
  const [contentW, setContentW] = useState(0);
  const listed = (a: PluginAgentSnapshot) => isListed(a) && !isCaptain(a) && !hidden.has(a.id);
  // The header counts the whole fleet; the inbox and lanes show what the search matches.
  const all = useAgents({ where: listed, orderBy: byActivity, groupBy: agentBucket });
  const answered = usePendingArchives();
  const snoozedRefs = useAgents({ where: (a) => listed(a) && agentBucket(a) === "needs" && !!readSnooze(a.metadata) });
  const snoozedIds = useMemo(() => new Set(snoozedRefs.map((r) => r.id)), [snoozedRefs]);
  // Needs you goes by what blocks most when "Blocked first" is on, newest first otherwise.
  const groups = useAgents({ where: (a) => listed(a) && agentMatches(a, q), orderBy: prefs.blockedFirst ? byNeedRank : byActivity, groupBy: agentBucket });
  // Workspaces with uncommitted changes, for "Changes".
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
      (doneFilter !== "unread" || unreadNow(a)) &&
      (doneFilter !== "changes" || changed.has(a.workspace.key)),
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
  const captainSeen = useAgent(captain ?? "", (a) => a.lastActivityAt);
  const captainCwd = useAgent(captain ?? "", (a) => a.cwd);
  const captainWorkspace = useAgent(captain ?? "", (a) => a.workspaceId);
  const captainWorking = captainStatus === "running" || captainStatus === "initializing";
  const profiles = useQuery({ queryKey: ["faro-profiles", host.id], queryFn: () => fetchProfiles({}) });
  // Taste calls ("your call") are never settled in bulk: "Unblock" names them and leaves them alone.
  const tasteGroups = useAgents({ where: (a) => listed(a) && agentBucket(a) === "needs" && isTaste(readRecap(a.metadata)), groupBy: (a) => a.title?.trim() || "Untitled" });

  // What the daemon knows that the agents' own snapshots don't: PRs, shared files, linked tasks, what Faro did for you.
  const cwdGroups = useAgents({ where: (a) => isListed(a) && !isCaptain(a), groupBy: (a) => a.cwd });
  const cwds = useMemo(() => cwdGroups.map((g) => String(g.key)), [cwdGroups]);
  const prs = useCardPrs(host.id, cwds);
  const pairs = useOverlaps(host.id);
  const { links, refresh: refreshLinks } = useLinks(host.id);
  const { events: decisionEvents } = useEvents(host.id, "decision", 200);
  const resolved = resolvedToday(decisionEvents, new Date()).length;
  const nameGroups = useAgents({ where: (a) => isListed(a), groupBy: (a) => `${a.id}\n${a.title?.trim() || ""}` });
  const nameMap = useMemo(
    () =>
      new Map(
        nameGroups.map((g) => {
          const [id, ...rest2] = String(g.key).split("\n");
          return [id!, rest2.join("\n")] as const;
        }),
      ),
    [nameGroups],
  );
  const nameOf = useCallback((id: string) => nameMap.get(id) || t("Untitled"), [nameMap, t]);
  const undoHidden = useAnswered();
  const visibleLinks = links.filter((l) => !undoHidden.has(l.id) && (!q || fuzzyHas(q, l.prompt)));
  const livePairs = useMemo(() => pairs.filter((p) => nameMap.has(p.a) && nameMap.has(p.b)), [pairs, nameMap]);

  const [draft, setDraft] = useDraft("captain", params.prompt ?? "");
  // A new prompt passed in (Command Center, a link) replaces the draft; reopening with the same one doesn't.
  useEffect(() => {
    if (params.prompt) setDraft(params.prompt);
  }, [params.prompt]);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAllRest, setShowAllRest] = useState(false);
  const inputRef = useRef<{ focus(): void } | null>(null);
  const searchRef = useRef<{ focus(): void; blur(): void } | null>(null);
  const rootRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const openCaptain = useCallback(() => inputRef.current?.focus(), []);
  // Cmd+J / Ctrl+J opens the captain from anywhere on this screen.
  useEffect(() => installCaptainShortcut(openCaptain), [openCaptain]);
  const captainKeys = isMacKeys() ? "⌘J" : "Ctrl J";

  // ── Looking at a card, and the keyboard ──
  const peeks = usePeeks(prefs.peek && !touch);
  const targets = useRef(new Map<string, PeekTarget>());
  const register = useCallback((id: string, target: PeekTarget | null) => {
    if (target) targets.current.set(id, target);
    else targets.current.delete(id);
  }, []);
  const [kbId, setKbId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [laneHeld, setLaneHeld] = useState(false);

  // ── Sheets and popovers ──
  const [crewOpen, setCrewOpen] = useState(false);
  const [crewLine, setCrewLine] = useState<string | null>(null);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const crewRef = useRef<View>(null);
  const resolvedRef = useRef<View>(null);
  const crewProjects = useCrewProjects();
  const crewStart = crewProjects[0]?.root ?? null;
  const crewCount = useCrewCount(host.id, crewStart);
  const [linkFor, setLinkFor] = useState<PluginAgentSnapshot | null>(null);
  const linkAnchor = useRef<unknown>(null);
  const [linkBusy, setLinkBusy] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState<string | null>(null);

  const layoutPref: MissionView = device.status === "ready" ? device.values.missionLayout : "board";
  const setLayoutPref = (value: MissionView) => {
    // Board, List and Tree share their cards: switching glides each to its place in the new view.
    if (device.status === "ready") morph(() => void device.save({ ...device.values, missionLayout: value }, device.revision).catch(() => undefined));
  };
  const setPrefs = (patch: Partial<MissionValues>) => {
    if (missionSettings.status === "ready") void missionSettings.save({ ...missionSettings.values, ...patch }, missionSettings.revision).catch(() => undefined);
  };
  const setPrefsRef = useRef(setPrefs);
  setPrefsRef.current = setPrefs;
  // While the pointer is on a working card the lane's order holds; it lets go a moment after the pointer leaves.
  const heldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdLane = useCallback((on: boolean) => {
    if (heldTimer.current) clearTimeout(heldTimer.current);
    if (on) setLaneHeld(true);
    else heldTimer.current = setTimeout(() => setLaneHeld(false), 200);
  }, []);
  useEffect(
    () => () => {
      if (heldTimer.current) clearTimeout(heldTimer.current);
    },
    [],
  );
  // Lanes side by side once there is room for both; before the first measure, trust the layout.
  const wide = contentW > 0 ? contentW >= WIDE_MIN : !layout.compact;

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
      link: (agent) => {
        linkAnchor.current = targets.current.get(agent.id)?.anchor.current ?? null;
        setLinkFor(agent);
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
          void noteRpc({ to: agent.id, text, tn: agent.title?.trim() || undefined }).catch(() => undefined);
        } catch (e) {
          toast.error(errText(e));
        }
      },
    }),
    [navigation, paseo, toast, profiles.data, fetchProfiles, fetchRoute, restart, noteRpc, archiveAgents, openCaptain, t],
  );

  // "Mark all read" answers in place: the button turns into a green check for a moment.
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

  // The brief and the orders read what is on the board.
  const skip = useMemo(() => new Set<string>([...hidden, ...answered, ...snoozedIds]), [hidden, answered, snoozedIds]);
  const env = useOrderEnv(prs, skip, hoverId);
  const orders = useOrders({ env, draft, setDraft });

  /** Sends free text to the captain, starting one when there is none. Returns who got it. */
  async function sendToCaptain(): Promise<void> {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      let delivered = false;
      let targetId: string | null = captain?.id ?? null;
      if (captain && !fresh) {
        try {
          await paseo.agents.ref(captain).send(text, { activeTurnBehavior: "steer" });
          delivered = true;
        } catch {
          delivered = false;
        }
      }
      if (!delivered) {
        const { path, profile, pinned } = await home({});
        // The captain plans and manages: Faro routes it like planning work, unless a profile on
        // the host is tagged [faro:captain] (or named "captain").
        const pinnedProfile = pinned ? profile : null;
        const pick = pinnedProfile ? null : ((await fetchRoute({ kind: "plan" }).catch(() => null))?.picks.find((x) => x.score > -5) ?? null);
        const chosen = pinnedProfile ?? (pick ? null : profile);
        if (!pick && !chosen) throw new Error(t("No provider available for the captain."));
        const ws = await paseo.workspaces.create({ source: { kind: "directory", path }, title: "Captain" });
        const created = await ws.agents.create({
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
        targetId = created.id;
      }
      setDraft("");
      setFresh(false);
      toast.show(t("Sent to captain"));
      if (targetId) void noteRpc({ to: targetId, text, tn: "Captain" }).catch(() => undefined);
      // A line that reads like a standing rule offers to become one in CREW.md.
      orders.noted(text);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Enter in the Captain's box: an order Faro runs itself, or free text for the captain. */
  async function submit(): Promise<void> {
    const text = draft.trim();
    if (!text || busy) return;
    if (await orders.run(text)) return;
    await sendToCaptain();
  }

  /** The "Mission" button: the mission contract sheet, with the captain leading it. */
  async function openContract(): Promise<void> {
    try {
      let cwd = captainCwd ?? "";
      let workspaceId = captainWorkspace ?? "";
      if (!cwd || !workspaceId) {
        // No captain yet: its workspace is made now (a folder entry, nothing starts) so the sheet has somewhere to put the mission.
        const { path } = await home({});
        const ws = await paseo.workspaces.create({ source: { kind: "directory", path }, title: "Captain" });
        cwd = ws.directory ?? path;
        workspaceId = ws.id;
      }
      openFaro("contract", { prompt: draft.trim(), cwd, workspaceId, captain: "1", n: String(Date.now()) });
    } catch (e) {
      toast.error(errText(e));
    }
  }

  // ── Linked cards ──
  const startLink = async (id: string) => {
    if (linkBusy) return;
    setLinkBusy(id);
    try {
      const r = await linkStartRpc({ id });
      if (r.ok) toast.show(t("Started."));
      else toast.error(r.message);
      await refreshLinks();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setLinkBusy(null);
    }
  };
  const unlink = (link: { id: string; prompt: string }) => {
    offerUndo({
      label: "Unlinked",
      detail: titleFrom(link.prompt),
      icon: "Unlink",
      hide: [link.id],
      run: async () => {
        await linkRemoveRpc({ id: link.id });
        await refreshLinks();
      },
      onError: (m) => toast.error(m),
    });
  };
  const coordinate = async (p: Pair) => {
    const key = pairKey(p.a, p.b);
    if (pairBusy) return;
    setPairBusy(key);
    try {
      const r = await coordinateRpc({ a: p.a, b: p.b });
      if (r.ok) toast.show(t("Both were asked to coordinate."));
      else toast.error(r.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setPairBusy(null);
    }
  };

  const pad = layout.compact ? 16 : 24;
  // Snoozed threads wait in the inbox's "Coming up"; one just answered waits out its Undo.
  const needs = items("needs").filter((ref) => !snoozedIds.has(ref.id) && !answered.has(ref.id));
  const stalled = useStalled(prefs.blockedFirst);
  // The Working lane: stalled threads first. While the pointer is on it the order holds, so nothing moves under it.
  const runningAll = items("running");
  const lastLane = useRef<string[] | null>(null);
  const laneIds = laneOrder(
    runningAll.map((r) => r.id),
    stalled,
    { first: prefs.blockedFirst, hold: laneHeld, prev: lastLane.current },
  );
  if (!laneHeld) lastLane.current = laneIds;
  const byRunId = new Map(runningAll.map((r) => [r.id, r]));
  const running = laneIds.map((id) => byRunId.get(id)!).filter(Boolean);
  const filtering = !!project || doneFilter !== "all";
  const restShown = showAllRest || search || filtering ? rest : rest.slice(0, REST_LIMIT);
  // The list keeps every finished agent the search matches; the lane's filters are the board's.
  const listRest = showAllRest || search ? items("rest") : items("rest").slice(0, REST_LIMIT);
  const doneCount = allItems("rest").length;
  const listRefs = [...needs, ...running, ...listRest];

  // The keyboard moves through the cards in the order they are drawn: needs you, working, done; or the list.
  const lanes = layoutPref === "list" ? [listRefs.map((r) => r.id)] : layoutPref === "board" ? [needs.map((r) => r.id), running.map((r) => r.id), restShown.map((r) => r.id)] : [];
  const live = useRef({ lanes, kbId, board: layoutPref === "board", peeks, view, host: host.id, navigation, touch });
  live.current = { lanes, kbId, board: layoutPref === "board", peeks, view, host: host.id, navigation, touch };
  const kbRows = lanes.flat().join("|");
  // A card that left the board takes the keyboard's place with it.
  useEffect(() => {
    if (kbId && !lanes.flat().includes(kbId)) setKbId(null);
  }, [kbRows]);

  /** Scrolls the card the keyboard is on into view, clear of the header and the hint at the foot. */
  const reveal = (id: string) => {
    const node = targets.current.get(id)?.anchor.current;
    const card = anchorRect(node);
    const pane = anchorRect(scrollRef.current);
    if (!card || !pane) return;
    const top = pane.y + 12;
    const bottom = pane.y + pane.h - 72;
    if (card.y < top) scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + (card.y - top)), animated: true });
    else if (card.y + card.h > bottom) scrollRef.current?.scrollTo({ y: scrollY.current + (card.y + card.h - bottom), animated: true });
  };
  // "/" focuses the search; the arrows, j and k, Space, Enter and Esc move through the cards (web).
  // installKeys says whether focus is in a field or under a dialog; the field's own box says whether
  // Mission is the screen you see, since Paseo keeps hidden screens mounted at zero size.
  useEffect(() => {
    if (touch) return;
    return installKeys((key) => {
      const on = () => boxShows(anchorRect(searchRef.current), live.current.view.width, live.current.view.height);
      if (slashFocuses(key)) {
        if (!on()) return false;
        searchRef.current?.focus();
        return true;
      }
      const act = kbAct(key);
      const now = live.current;
      if (!act || !now.lanes.flat().length || !on()) return false;
      if (act === "leave") {
        if (now.peeks.target) {
          now.peeks.api.close();
          return true;
        }
        if (now.kbId) {
          setKbId(null);
          return true;
        }
        return false;
      }
      if (now.kbId === null && !kbStarts(act)) return false;
      if (act === "look") {
        const tgt = targets.current.get(now.kbId!);
        if (!tgt) return false;
        if (tgt.key.startsWith("grid:")) return true;
        if (now.peeks.target?.key === tgt.key) now.peeks.api.close();
        else now.peeks.api.openFor(tgt);
        return true;
      }
      if (act === "open") {
        if (!now.kbId) return false;
        now.navigation?.openAgent({ agentId: now.kbId, serverId: now.host });
        return true;
      }
      const next = kbMove(now.lanes, now.kbId, act);
      if (!next) return false;
      setKbId(next);
      reveal(next);
      // The look follows the keyboard when one is open.
      const tgt = targets.current.get(next);
      if (now.peeks.target && tgt) now.peeks.api.openFor(tgt);
      return true;
    });
  }, [touch]);

  // Enter in the search opens the first match, in the order the board reads.
  const openFirst = () => {
    const first = needs[0] ?? running[0] ?? (layoutPref === "list" ? listRest[0] : restShown[0]);
    if (q && first) navigation?.openAgent({ agentId: first.id, serverId: first.hostId });
  };

  const moreLink = (count: number, align: "center" | "flex-start" = "center") => (
    <Pressable
      accessibilityRole="button"
      onPress={() => setShowAllRest((v) => !v)}
      style={(s) => ({ alignItems: align, justifyContent: "center", height: 34, paddingHorizontal: 14, borderRadius: R.control, opacity: (s as Hover).hovered ? 0.7 : 1 })}
    >
      <Text style={{ color: c.accent, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{showAllRest ? t("Show less") : t("{n} more", { n: count })}</Text>
    </Pressable>
  );

  // ── Header ──

  // Each count rolls to its new value as threads move (transitions.dev's number pop-in).
  const summaryParts = [
    { key: "needs", text: t("{n} need you", { n: SLOT }), n: allItems("needs").length },
    { key: "running", text: t("{n} working", { n: SLOT }), n: allItems("running").length },
    { key: "done", text: t("{n} done", { n: SLOT }), n: doneCount },
  ];
  const summary =
    total === 0 ? (
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>
        {t("No active agents.")}
      </Text>
    ) : (
      <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0, overflow: "hidden" }}>
        {summaryParts.map((p, i) => (
          <Fragment key={p.key}>
            {i ? <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>{" · "}</Text> : null}
            <RollLine text={p.text} n={p.n} size={13} color={c.foregroundMuted} numberColor={p.key === "needs" && p.n ? c.foreground : c.foregroundMuted} numberWeight="500" />
          </Fragment>
        ))}
      </View>
    );

  const searchField = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 30,
        width: layout.compact ? undefined : 200,
        flex: layout.compact ? 1 : undefined,
        minWidth: 0,
        paddingLeft: 10,
        paddingRight: 5,
        borderRadius: 9,
        backgroundColor: k.well,
        ...edge(`inset 0 0 0 1px ${searchFocused ? k.line : k.line2}${searchFocused ? `, 0 0 0 3px ${alpha(c.accent, 0.16)}` : ""}`),
      }}
    >
      <Icon name="Search" size={14} color={c.foregroundMuted} />
      <TextInput
        ref={searchRef as never}
        value={search}
        onChangeText={setSearch}
        onFocus={() => setSearchFocused(true)}
        onBlur={() => setSearchFocused(false)}
        onSubmitEditing={openFirst}
        onKeyPress={(event) => {
          // Escape clears the search, then leaves the field.
          if ((event.nativeEvent as { key: string }).key !== "Escape") return;
          event.preventDefault?.();
          if (search) setSearch("");
          else searchRef.current?.blur();
        }}
        returnKeyType="search"
        placeholder={t("Search")}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={t("Search agents")}
        style={{ flex: 1, minWidth: 0, height: 30, paddingVertical: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
      />
      {search ? (
        <IconButton c={c} icon="X" label={t("Clear search")} size={20} onPress={() => setSearch("")} />
      ) : touch || searchFocused ? null : (
        <Kbd c={c}>/</Kbd>
      )}
    </View>
  );

  const tools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexGrow: layout.compact ? 1 : 0, minWidth: 0 }}>
      <Segmented
        c={c}
        stretch={false}
        label={t("Mission view")}
        value={layoutPref}
        onChange={setLayoutPref}
        options={[
          { key: "board", label: t("Board") },
          { key: "list", label: t("List") },
          { key: "tree", label: t("Tree") },
          { key: "graph", label: t("Graph") },
        ]}
      />
      {searchField}
      <Button c={c} variant="primary" size={layout.compact ? "sm" : "md"} icon="Plus" label={layout.compact ? undefined : t("New task")} accessibilityLabel={t("New task")} onPress={() => openFaro("home")} />
    </View>
  );

  // Your queue sits under the title: what you owe in answers and in review, with the oldest to review one tap away.
  const titleBlock = (
    <View style={{ gap: 5, flexShrink: 1, minWidth: 0 }}>
      {/* On a phone the counts go under the title: side by side, both were cut to "Mission Contr…". */}
      <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "flex-start" : "baseline", gap: layout.compact ? 2 : 14, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 22, fontWeight: "600", letterSpacing: -0.55, fontFamily: SANS }}>
          {t("Mission Control")}
        </Text>
        {summary}
      </View>
      <YourQueue c={c} />
    </View>
  );

  // ── Captain ──

  const status = !captain
    ? t("Your first task creates one.")
    : captainWorking || busy
      ? t("Looking across {n} agents…", { n: total })
      : t("Quiet · last active {time}", { time: t(ago(captainSeen ?? "")) });

  const [inputW, setInputW] = useState(0);
  const briefOn = layoutPref === "board" || layoutPref === "list";

  /** The Captain's quick orders, a row that wraps on a desk and scrolls sideways on a phone. */
  const quickOrders = (
    <>
            {QUICK_ORDERS.map((o) => (
              <Button
                key={o.label}
                c={c}
                size="xs"
                variant="secondary"
                icon={o.icon}
                label={t(o.label)}
                onPress={() => {
                  setDraft(o.label === "Unblock" ? unblockText(tasteGroups.map((g) => String(g.key))) : o.text);
                  openCaptain();
                }}
              />
            ))}
            <Button c={c} size="xs" variant="secondary" icon="Flag" label={t("Mission")} tip={t("Plan a long task with milestones, limits and a checker")} onPress={() => void openContract()} />
    </>
  );

  const captainCard = (
    <Enter key="captain" delay={40} style={{ marginBottom: 14, zIndex: 5 }}>
      <View style={[raised(c), { borderRadius: CARD_R }]}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12, paddingTop: 10, paddingBottom: 10, paddingLeft: 12, paddingRight: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0, flexShrink: 1 }}>
            <CaptainTile />
            <View style={{ gap: 1, minWidth: 0, flexShrink: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Captain")}</Text>
                {touch ? null : <Kbd c={c}>{captainKeys}</Kbd>}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}>
                <StateDot c={c} state={captainWorking || busy ? "work" : "idle"} size={6} />
                <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
                  {status}
                </Text>
              </View>
            </View>
          </View>
          {layout.compact ? (
            // On a phone the orders scroll sideways, their edges fading where there is more.
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              ref={edgeFade()}
              style={{ flexBasis: "100%", flexGrow: 1, marginLeft: -12, marginRight: -10 }}
              contentContainerStyle={{ gap: 4, paddingLeft: 12, paddingRight: 10 }}
            >
              {quickOrders}
            </ScrollView>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginLeft: 6 }}>{quickOrders}</View>
          )}
          <View onLayout={(e) => setInputW(e.nativeEvent.layout.width)} style={{ flexDirection: "row", alignItems: "center", gap: 6, flexGrow: 1, flexBasis: 220, minWidth: 0, position: "relative" }}>
            <View
              style={{
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                minHeight: 32,
                paddingLeft: 11,
                paddingRight: 4,
                borderRadius: 10,
                backgroundColor: k.well,
                ...edge(`inset 0 0 0 1px ${k.line2}`),
              }}
            >
              <Icon name="Sparkles" size={14} color={c.accent} />
              <TextInput
                ref={inputRef as never}
                value={draft}
                onChangeText={orders.onChange}
                onFocus={orders.onFocus}
                onBlur={orders.onBlur}
                multiline
                // One line to start, as the prototype's field (a web textarea would open at two).
                numberOfLines={1}
                placeholder={t("Tell the captain: “merge #15”, “wait till Monday”…")}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel={t("Task for the captain")}
                accessibilityHint={orders.open ? t("Orders are suggested below. Arrow keys choose, Tab fills, Enter runs.") : undefined}
                style={{ flex: 1, minWidth: 0, minHeight: 30, maxHeight: 120, paddingVertical: 6, color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
                onKeyPress={(event) => {
                  const native = event.nativeEvent as { key: string; shiftKey?: boolean };
                  // The suggestions take the arrows, Tab and Esc while they are open; Enter on one runs it.
                  if (orders.onKey(native)) {
                    event.preventDefault?.();
                    return;
                  }
                  // Same rule as Home: Enter sends on web, a hardware Enter on iPad, never mid-IME.
                  if (enterSends(native, Platform.OS)) {
                    event.preventDefault?.();
                    void submit();
                  }
                }}
              />
              {draft.trim() ? (
                <>
                  {captain ? <Button c={c} size="xs" variant={fresh ? "accent" : "ghost"} label={t("New")} accessibilityLabel={t("Start a new captain")} onPress={() => setFresh((v) => !v)} /> : null}
                  <IconButton c={c} icon="ArrowUp" busy={busy} label={t("Send to captain")} filled size={24} disabled={busy} onPress={() => void submit()} />
                </>
              ) : touch ? null : (
                <Kbd c={c}>Enter</Kbd>
              )}
            </View>
            {captain ? <IconButton c={c} icon="ArrowUpRight" label={t("Open captain")} size={28} onPress={() => navigation?.openAgent({ agentId: captain.id, serverId: captain.hostId })} /> : null}
            <OrderSuggestions c={c} orders={orders} width={Math.max(300, Math.min(460, inputW))} />
          </View>
        </View>
        <OrderLog
          c={c}
          orders={orders}
          onAdd={(rule) => {
            setCrewLine(rule);
            setCrewOpen(true);
          }}
        />
        {briefOn ? (
          <BriefSection
            c={c}
            compact={layout.compact}
            open={prefs.brief}
            onToggle={() => setPrefs({ brief: !prefs.brief })}
            skip={skip}
            resolved={resolved}
            crew={crewCount}
            onHover={setHoverId}
            onOpenCard={(ref, anchor) => peeks.api.openFor({ key: `brief:${ref.key}`, ref, kind: "ask", anchor })}
            onResolved={() => setResolvedOpen(true)}
            onCrew={() => {
              setCrewLine(null);
              setCrewOpen(true);
            }}
            resolvedRef={resolvedRef}
            crewRef={crewRef}
          />
        ) : null}
        {captain ? <CaptainReply agentRef={captain} c={c} inset={layout.compact ? 12 : 56} /> : null}
      </View>
    </Enter>
  );

  // ── Needs you ──

  const cols = gridColumns(contentW);
  const cell = contentW > 0 ? gridCell(contentW, cols) : 0;
  const inboxSection =
    needs.length > 0 ? (
      <Enter key="inbox" delay={80} style={{ marginBottom: 18 }}>
        <View style={{ marginTop: 2, marginBottom: 6, marginHorizontal: 2 }}>
          <SectionLabel c={c} lead={<Icon name="Hand" size={14} color={c.statusWarning} />} label={t("Needs you")} count={needs.length} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: NEED_GAP }}>
          {needs.map((ref, i) => (
            <NeedCell key={ref.key} agentRef={ref} c={c} cell={cell} delay={Math.min(i, 6) * 30} touch={touch} compact={layout.compact} onOpen={actions.open} first={i === 0} />
          ))}
        </View>
      </Enter>
    ) : null;

  // ── Board ──

  const laneEmpty = (key: "running" | "rest") =>
    q || (key === "rest" && filtering) ? (
      <EmptyState c={c} compact art="compass" title={t("No matches.")} action={q ? { label: t("Clear search"), icon: "X", onPress: () => setSearch("") } : undefined} />
    ) : key === "running" ? (
      <EmptyState c={c} compact art="radar" title={t("Nothing running.")} action={{ label: t("New task"), icon: "Plus", onPress: () => openFaro("home") }} />
    ) : (
      <EmptyState c={c} compact art="lighthouse" title={t("Nothing finished yet.")} />
    );

  // The Done lane's tools: one filter at a time, the project, then the two sweeps.
  const doneTools =
    doneCount > 0 ? (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 1, minWidth: 0 }}>
        <FilterTab c={c} label={t("All")} on={doneFilter === "all"} onPress={() => setDoneFilter("all")} />
        <FilterTab c={c} label={t("Unread")} on={doneFilter === "unread"} onPress={() => setDoneFilter("unread")} accessibilityLabel={t("Unread only")} />
        <FilterTab c={c} label={t("Changes")} on={doneFilter === "changes"} onPress={() => setDoneFilter("changes")} accessibilityLabel={t("Has changes")} />
        {doneProjects.length > 1 ? (
          <FilterTab
            c={c}
            label={project ?? t("All projects")}
            trailing="ChevronDown"
            on={!!project}
            onPress={() => setProjectsOpen((v) => !v)}
            accessibilityLabel={t("Project: {project}. Change", { project: project ?? t("All projects") })}
          />
        ) : null}
        {marked ? (
          <IconButton c={c} icon="Check" tone={c.statusSuccess} label={t("Marked {n} read", { n: markedCount.current })} size={24} onPress={() => undefined} />
        ) : unreadCount > 0 ? (
          <IconButton c={c} icon="CheckCheck" label={t("Mark all read")} size={24} onPress={markAllRead} />
        ) : null}
        {oldDone.length > 0 ? (
          archiveArm.armed ? (
            <Button
              c={c}
              size="xs"
              armed
              icon="Archive"
              label={t("Archive {n}? Tap again", { n: oldDone.length })}
              accessibilityLabel={t("Archive {n} finished, read agents idle for over a day", { n: oldDone.length })}
              onPress={archiveOld}
            />
          ) : (
            <IconButton c={c} icon="Archive" label={t("Archive old done")} size={24} onPress={archiveOld} />
          )
        ) : null}
      </View>
    ) : undefined;
  // The Working lane's tools: blocked threads first, and the threads that share files.
  const workTools = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
      <ToggleChip c={c} icon="ArrowUpNarrowWide" label={t("Blocked first")} on={prefs.blockedFirst} onPress={() => setPrefs({ blockedFirst: !prefs.blockedFirst })} accessibilityLabel={t("Blocked first: failures and stopped threads go to the top")} />
      {livePairs.length ? <ToggleChip c={c} icon="Files" label={t("Same files")} count={livePairs.length} on={prefs.sameFiles} onPress={() => setPrefs({ sameFiles: !prefs.sameFiles })} accessibilityLabel={t("Same files: threads that edit the same files")} /> : null}
      {/* 1.13: branches that will conflict when merged, measured with git on the host. */}
      <RadarChip c={c} hostId={host.id} />
    </View>
  );
  // A lane too narrow for its tools gets them on a line of their own.
  const toolsBelow = contentW > 0 && (wide ? contentW / 2 : contentW) < 470;

  const projectRow = (
    <Collapse open={projectsOpen && doneProjects.length > 1}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2, paddingHorizontal: 4, paddingBottom: 2 }}>
        <FilterTab
          c={c}
          label={t("All projects")}
          on={!project}
          onPress={() => {
            setDoneProject(null);
            setProjectsOpen(false);
          }}
        />
        {doneProjects.map((g) => (
          <FilterTab
            key={String(g.key)}
            c={c}
            label={`${String(g.key)} ${g.items.length}`}
            on={project === g.key}
            onPress={() => {
              setDoneProject((p) => (p === g.key ? null : String(g.key)));
              setProjectsOpen(false);
            }}
            accessibilityLabel={t("Only {project}", { project: String(g.key) })}
          />
        ))}
      </View>
    </Collapse>
  );

  const queued = (link: (typeof visibleLinks)[number]) => (
    <Enter key={`link:${link.id}`}>
      <QueuedCard c={c} link={link} afterTitle={byRunId.has(link.after) ? nameOf(link.after) : null} busy={linkBusy === link.id} onStart={() => void startLink(link.id)} onUnlink={() => unlink(link)} />
    </Enter>
  );
  // A link whose thread isn't working any more still shows, at the top of the lane, so it can start or go.
  const orphanLinks = visibleLinks.filter((l) => !byRunId.has(l.after));
  const workEmpty = running.length === 0 && orphanLinks.length === 0;

  const board = (
    <Enter delay={120} style={{ flexDirection: wide ? "row" : "column", gap: 14, alignItems: wide ? "flex-start" : "stretch" }}>
      <Lane
        c={c}
        wide={wide}
        state="work"
        title={t("Working")}
        count={running.length}
        tools={toolsBelow ? undefined : workTools}
        below={toolsBelow ? <View style={{ paddingHorizontal: 4 }}>{workTools}</View> : undefined}
      >
        {workEmpty
          ? laneEmpty("running")
          : [
              ...orphanLinks.map(queued),
              ...running.flatMap((ref, i) => [
                // Keyed per agent: a card that changes lane fades and lifts into its new place.
                <Enter key={ref.key} delay={Math.min(i, 6) * 25}>
                  <BoardCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} touch={touch} />
                </Enter>,
                ...visibleLinks.filter((l) => l.after === ref.id).map(queued),
              ]),
            ]}
      </Lane>
      <Lane
        c={c}
        wide={wide}
        state="done"
        title={t("Done")}
        count={rest.length}
        tools={toolsBelow ? undefined : doneTools}
        below={
          <>
            {toolsBelow && doneTools ? <View style={{ paddingHorizontal: 4 }}>{doneTools}</View> : null}
            {projectRow}
          </>
        }
      >
        {restShown.length === 0
          ? laneEmpty("rest")
          : restShown.map((ref, i) => (
              <Enter key={ref.key} delay={Math.min(i, 8) * 18}>
                <BoardCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} touch={touch} />
              </Enter>
            ))}
        {rest.length > REST_LIMIT && !search && !filtering ? moreLink(rest.length - REST_LIMIT) : null}
      </Lane>
    </Enter>
  );

  // ── List ──

  const list = (
    <Enter delay={100}>
      <View style={[raised(c), { borderRadius: CARD_R, overflow: "hidden" }]}>
        {wide ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, height: 32, paddingHorizontal: 14, backgroundColor: k.well, borderBottomWidth: 1, borderBottomColor: k.line2 }}>
            <View style={{ width: 18 }} />
            <Head c={c} flex={2.2}>{t("Thread")}</Head>
            <Head c={c} flex={1}>{t("Project")}</Head>
            <Head c={c} flex={1.6}>{t("Now")}</Head>
            <Head c={c} width={90}>{t("Model")}</Head>
            <Head c={c} width={60} right>{t("When")}</Head>
          </View>
        ) : null}
        {listRefs.length === 0 ? (
          <EmptyState c={c} compact art={q ? "compass" : "radar"} title={q ? t("No matches.") : t("No agents.")} action={q ? { label: t("Clear search"), icon: "X", onPress: () => setSearch("") } : undefined} />
        ) : (
          listRefs.map((ref, i) => (
            <Enter key={ref.key} delay={Math.min(i, 10) * 12}>
              <ListRow agentRef={ref} c={c} actions={actions} wide={wide} touch={touch} last={i === listRefs.length - 1 && items("rest").length <= REST_LIMIT} />
            </Enter>
          ))
        )}
        {items("rest").length > REST_LIMIT && !search ? moreLink(items("rest").length - REST_LIMIT) : null}
      </View>
    </Enter>
  );

  const nothingMatches = q && shown === 0 && total > 0;
  const ctx: MissionCtxValue = useMemo(
    () => ({ peek: peeks.api, kbId, hoverId, register, prs, pairs: livePairs, line: prefs.line, onPairs: () => setPrefsRef.current({ sameFiles: true }), onLink: null, nameOf, hold: holdLane }),
    [peeks.api, kbId, hoverId, register, prs, livePairs, prefs.line, nameOf, holdLane],
  );

  return (
    <MissionCtx.Provider value={ctx}>
      <View ref={rootRef} testID="faro-mission" style={{ flex: 1, backgroundColor: "transparent" }}>
        {/* The header stays put while the board scrolls under it, so search and views are always a key away. */}
        <View style={{ paddingTop: layout.compact ? 14 : 20, paddingBottom: 14, paddingHorizontal: pad, alignItems: "center" }}>
          {/* As the prototype: the views, search and New task sit on the title's line, Your queue under it. */}
          <Enter style={{ width: "100%", maxWidth: MAX_W, ...(layout.compact ? { gap: 10 } : { flexDirection: "row", alignItems: "flex-start", gap: 8 }) }}>
            {titleBlock}
            {layout.compact ? null : <View style={{ flex: 1 }} />}
            {layout.compact ? tools : <View style={{ marginTop: -2 }}>{tools}</View>}
          </Enter>
        </View>
        <ScrollView
          ref={scrollRef}
          onScroll={(e) => {
            scrollY.current = e.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={32}
          contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 96, alignItems: "center" }}
          keyboardShouldPersistTaps="handled"
        >
          <View style={{ width: "100%", maxWidth: MAX_W }} onLayout={(e) => setContentW(Math.round(e.nativeEvent.layout.width))}>
            {captainCard}
            {layoutPref === "board" ? inboxSection : null}
            {layoutPref === "board" && prefs.sameFiles ? (
              <Enter>
                <PairsStrip c={c} pairs={livePairs} nameOf={nameOf} busy={pairBusy} onCoordinate={(p) => void coordinate(p)} />
              </Enter>
            ) : null}
            {/* 1.13: tasks for spare capacity, run when a plan's quota would expire unused (or now, from a tap). */}
            <SomedaySection c={c} hostId={host.id} touch={touch} open={params.someday === "1"} draft={params.draft} cwd={params.cwd} />
            {layoutPref === "board" ? <RadarStrip c={c} hostId={host.id} /> : null}
            {layoutPref === "tree" ? (
              <Enter delay={120}>
                <AgentTree c={c} q={q} count={total} touch={touch} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
              </Enter>
            ) : layoutPref === "graph" ? (
              <Enter delay={120}>
                <MessageGraph c={c} hostId={host.id} touch={touch} onOpen={(agentId) => navigation?.openAgent({ agentId, serverId: host.id })} isShown={() => boxShows(anchorRect(searchRef.current), live.current.view.width, live.current.view.height)} />
              </Enter>
            ) : nothingMatches ? (
              <View style={{ borderRadius: CARD_R, backgroundColor: k.well }}>
                <EmptyState
                  c={c}
                  art="compass"
                  title={t("No matching agents")}
                  hint={t("Nothing matches “{q}” by title, project or provider.", { q: search.trim() })}
                  action={{ label: t("Clear search"), icon: "X", onPress: () => setSearch("") }}
                />
              </View>
            ) : layoutPref === "list" ? (
              list
            ) : (
              board
            )}
            {profiles.isLoading ? <Loading c={c} /> : null}
          </View>
        </ScrollView>
        {kbId && !touch ? <KeyHint c={c} board={layoutPref === "board"} bottom={undoable.label ? 76 : 20} /> : null}
        {undoable.label ? <UndoBar c={c} label={undoable.label} due={undoable.due} onUndo={undoable.undo} /> : null}
        <UndoToast c={c} bottom={undoable.label ? 76 : 20} />
        <MissionPeekOverlay peeks={peeks} c={c} rootRef={rootRef} touch={touch} compact={layout.compact} hostId={host.id} prs={prs} onOpen={actions.open} onArchive={actions.archive} />
        <CrewSheet c={c} open={crewOpen} onClose={() => setCrewOpen(false)} anchor={crewRef} compact={layout.compact} hostId={host.id} projects={crewProjects} start={crewStart} prefill={crewLine} />
        <ResolvedSheet c={c} open={resolvedOpen} onClose={() => setResolvedOpen(false)} anchor={resolvedRef} compact={layout.compact} hostId={host.id} />
        <LinkPopover c={c} agent={linkFor} anchor={linkAnchor} compact={layout.compact} onClose={() => setLinkFor(null)} onLinked={() => void refreshLinks()} />
      </View>
    </MissionCtx.Provider>
  );
}
