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
import { Animated, Easing, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type TextStyle, type ViewStyle } from "react-native";
import { LABEL_ROLE, ROLE_CAPTAIN, ROLE_CRITIC, ROUTE_META, captainHome, faroDevice, listProfiles, restartAgent, routeTask } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import { WAITING_LABEL, readSnooze, readWaiting } from "../shared/waiting";
import { readRecap, waitsOnAnswer } from "../shared/recap";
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
import { Button, Enter, IconButton, Kbd, Loading, PixelLoader, Segmented, Sheen, backdrop, dataAttr, edge, liquid, raised, useArm, useEase, useReducedMotion, DiffStat, Elapsed } from "./ui";
import { AgentGlyph, AgentTree, FoldButton, SectionLabel, StateDot, agentMatches, dotState, useFluid } from "./graph";
import { useDraft } from "./draft";
import { Chevron, Collapse, useFlash } from "./motion";
import { anchorRect, installCaptainShortcut, installKeys, isMacKeys } from "./web";
import { setPendingArchives, usePendingArchives } from "./pending";
import { AnswerCard } from "./answer";
import { UndoToast } from "./undo";
import { EmptyState } from "./art";

const WEB = Platform.OS === "web";

const QUICK_ORDERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  { label: "Status", icon: "Activity", text: "Give me the status of every agent: what's running, what waits on me, what needs review." },
  { label: "Review done", icon: "Eye", text: "Review what the agents in Review delivered: read each diff, run its check, tell me what you'd approve." },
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
 */
function BoardCard({ agentRef, c, actions, threads, touch }: { agentRef: AgentRef; c: Colors; actions: Actions; threads: number; touch: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const reduce = useReducedMotion();
  const lift = useFluid("box-shadow, transform", 250);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const title = agent.title?.trim() || t("Untitled");
  const project = folderName(agent.cwd);
  const bucket = agentBucket(agent);
  const running = bucket === "running";
  const role = roleLabel(agent.labels["faro/role"]);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const gist = recap?.next ? t("Next: {next}", { next: recap.next }) : recap?.gist;
  // Past 60 % of its window, a fresh agent reading a progress file does better.
  const heavy = !running && (recap?.context ?? 0) >= 0.6;
  const showActions = !touch && (hover || focused || busy);
  return (
    <Pressable
      ref={WEB ? dataAttr("data-faro-glow", "") : undefined}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${t(running ? "Working" : "Done")}${unread ? `. ${t("Unread")}` : ""}`}
      onPress={() => actions.open(agent)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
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
          {/* The text shimmers on web (data-faro-shimmer, web.ts): alive without another spinner. */}
          <Text ref={WEB && !reduce ? dataAttr("data-faro-shimmer", "") : undefined} numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {gist ?? t("Working")}
          </Text>
        </View>
      ) : gist ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          {gist}
        </Text>
      ) : null}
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
}

/** A lane of the board: a soft well, its state and count on top, the cards inside. */
function Lane({ c, state, title, count, tools, below, wide, children }: { c: Colors; state: "work" | "done"; title: string; count: number; tools?: ReactNode; below?: ReactNode; wide: boolean; children: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View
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
 * project and what it is doing share a second line. Actions drop in over the right on hover.
 */
function ListRow({ agentRef, c, actions, wide, touch, last }: { agentRef: AgentRef; c: Colors; actions: Actions; wide: boolean; touch: boolean; last: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState(false);
  const ease = useEase("background-color", 120);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const bucket = agentBucket(agent);
  const state = dotState(agent, bucket);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const project = folderName(agent.cwd);
  const title = agent.title?.trim() || t("Untitled");
  const now =
    bucket === "needs"
      ? t(needLabel(agent))
      : bucket === "running"
        ? recap?.next
          ? t("Next: {next}", { next: recap.next })
          : t("Working")
        : (recap?.gist ?? (unread ? t("Unread") : ""));
  const nowColor = state === "failed" ? c.statusDanger : state === "need" ? c.statusWarning : c.foregroundMuted;
  const showActions = !touch && (hover || busy);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${now}`}
      onPress={() => actions.open(agent)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: wide ? 44 : 52,
          paddingHorizontal: 14,
          paddingVertical: wide ? 0 : 7,
          backgroundColor: hover ? k.hover : "transparent",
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
          <Text numberOfLines={1} style={{ flex: 2.2, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
            {agent.parentAgentId ? "↳ " : ""}
            {title}
          </Text>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <ProjectInitial name={project} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {project}
            </Text>
          </View>
          <Text numberOfLines={1} style={{ flex: 1.6, minWidth: 0, color: nowColor, fontSize: 12.5, fontWeight: bucket === "needs" ? "500" : "400", fontFamily: SANS }}>
            {now}
          </Text>
          <View style={{ width: 90, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AgentGlyph c={c} agent={agent} size={12} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {modelLabel(agent.provider, agent.model)}
            </Text>
          </View>
        </>
      ) : (
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
            {agent.parentAgentId ? "↳ " : ""}
            {title}
          </Text>
          <Text numberOfLines={1} style={{ color: nowColor, fontSize: 11.5, fontFamily: SANS }}>
            {[project, now].filter(Boolean).join(" · ")}
          </Text>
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
}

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

type MissionView = "board" | "list" | "tree";
type DoneFilter = "all" | "unread" | "changes";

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
  const groups = useAgents({ where: (a) => listed(a) && agentMatches(a, q), orderBy: byActivity, groupBy: agentBucket });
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
  const searchRef = useRef<{ focus(): void; blur(): void } | null>(null);
  const openCaptain = useCallback(() => inputRef.current?.focus(), []);
  // Cmd+J / Ctrl+J opens the captain from anywhere on this screen.
  useEffect(() => installCaptainShortcut(openCaptain), [openCaptain]);
  const captainKeys = isMacKeys() ? "⌘J" : "Ctrl J";
  // "/" focuses the search (web). installKeys says whether focus is in a field or under a dialog;
  // the field's own box says whether Mission is the screen you see, since Paseo keeps hidden
  // screens mounted at zero size. The header doesn't scroll, so the field is always in view.
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    if (touch) return;
    return installKeys((key) => {
      if (!slashFocuses(key)) return false;
      if (!boxShows(anchorRect(searchRef.current), viewRef.current.width, viewRef.current.height)) return false;
      searchRef.current?.focus();
      return true;
    });
  }, [touch]);

  const layoutPref: MissionView = device.status === "ready" ? device.values.missionLayout : "board";
  const setLayoutPref = (value: MissionView) => {
    if (device.status === "ready") void device.save({ ...device.values, missionLayout: value }, device.revision).catch(() => undefined);
  };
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
        const { path, profile, pinned } = await home({});
        // The captain plans and manages: Faro routes it like planning work, unless a profile on
        // the host is tagged [faro:captain] (or named "captain").
        const pinnedProfile = pinned ? profile : null;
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

  const pad = layout.compact ? 16 : 24;
  // Snoozed threads wait in the inbox's "Coming up"; one just answered waits out its Undo.
  const needs = items("needs").filter((ref) => !snoozedIds.has(ref.id) && !answered.has(ref.id));
  const running = items("running");
  const filtering = !!project || doneFilter !== "all";
  const restShown = showAllRest || search || filtering ? rest : rest.slice(0, REST_LIMIT);
  // The list keeps every finished agent the search matches; the lane's filters are the board's.
  const listRest = showAllRest || search ? items("rest") : items("rest").slice(0, REST_LIMIT);
  const doneCount = allItems("rest").length;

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

  const summary =
    total === 0
      ? t("No active agents.")
      : [t("{n} need you", { n: allItems("needs").length }), t("{n} working", { n: allItems("running").length }), t("{n} done", { n: doneCount })].join(" · ");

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
        ]}
      />
      {searchField}
      <Button c={c} variant="primary" size={layout.compact ? "sm" : "md"} icon="Plus" label={layout.compact ? undefined : t("New task")} accessibilityLabel={t("New task")} onPress={() => openFaro("home")} />
    </View>
  );

  const titleBlock = (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 14, flexShrink: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 22, fontWeight: "600", letterSpacing: -0.55, fontFamily: SANS }}>
        {t("Mission Control")}
      </Text>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 13, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
        {summary}
      </Text>
    </View>
  );

  // ── Captain ──

  const status = !captain
    ? t("Your first task creates one.")
    : captainWorking || busy
      ? t("Looking across {n} agents…", { n: total })
      : t("Quiet · last active {time}", { time: t(ago(captainSeen ?? "")) });

  const captainCard = (
    <Enter key="captain" delay={40} style={{ marginBottom: 14 }}>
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
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginLeft: layout.compact ? 0 : 6 }}>
            {QUICK_ORDERS.map((o) => (
              <Button
                key={o.label}
                c={c}
                size="xs"
                variant="secondary"
                icon={o.icon}
                label={t(o.label)}
                onPress={() => {
                  setDraft(o.text);
                  openCaptain();
                }}
              />
            ))}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexGrow: 1, flexBasis: 220, minWidth: 0 }}>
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
                onChangeText={setDraft}
                multiline
                placeholder={t("Tell the captain what to do across agents")}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel={t("Task for the captain")}
                style={{ flex: 1, minWidth: 0, minHeight: 30, maxHeight: 120, paddingVertical: 6, color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
                onKeyPress={(event) => {
                  const native = event.nativeEvent as { key: string; shiftKey?: boolean };
                  // Same rule as Home: Enter sends on web, a hardware Enter on iPad, never mid-IME.
                  if (enterSends(native, Platform.OS)) {
                    event.preventDefault?.();
                    void sendToCaptain();
                  }
                }}
              />
              {draft.trim() ? (
                <>
                  {captain ? <Button c={c} size="xs" variant={fresh ? "accent" : "ghost"} label={t("New")} accessibilityLabel={t("Start a new captain")} onPress={() => setFresh((v) => !v)} /> : null}
                  <IconButton c={c} icon="ArrowUp" busy={busy} label={t("Send to captain")} filled size={24} disabled={busy} onPress={() => void sendToCaptain()} />
                </>
              ) : touch ? null : (
                <Kbd c={c}>Enter</Kbd>
              )}
            </View>
            {captain ? <IconButton c={c} icon="ArrowUpRight" label={t("Open captain")} size={28} onPress={() => navigation?.openAgent({ agentId: captain.id, serverId: captain.hostId })} /> : null}
          </View>
        </View>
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
            <Enter key={ref.key} delay={Math.min(i, 6) * 30} style={cell ? { width: cell } : { flexGrow: 1, flexBasis: NEED_MIN, minWidth: 0 }}>
              <AnswerCard agentRef={ref} c={c} touch={touch} compact={layout.compact} onOpen={actions.open} keys={i === 0 && !touch} />
            </Enter>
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

  const board = (
    <Enter delay={120} style={{ flexDirection: wide ? "row" : "column", gap: 14, alignItems: wide ? "flex-start" : "stretch" }}>
      <Lane c={c} wide={wide} state="work" title={t("Working")} count={running.length}>
        {running.length === 0
          ? laneEmpty("running")
          : running.map((ref, i) => (
              // Keyed per agent: a card that changes lane fades and lifts into its new place.
              <Enter key={ref.key} delay={Math.min(i, 6) * 25}>
                <BoardCard agentRef={ref} c={c} actions={actions} threads={childCounts.get(ref.id) ?? 0} touch={touch} />
              </Enter>
            ))}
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

  const listRefs = [...needs, ...running, ...listRest];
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

  return (
    <View testID="faro-mission" style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* The header stays put while the board scrolls under it, so search and views are always a key away. */}
      <View style={{ paddingTop: layout.compact ? 14 : 20, paddingBottom: 14, paddingHorizontal: pad, alignItems: "center" }}>
        <Enter style={{ width: "100%", maxWidth: MAX_W, ...(layout.compact ? { gap: 10 } : { flexDirection: "row", alignItems: "center", gap: 8 }) }}>
          {titleBlock}
          {layout.compact ? null : <View style={{ flex: 1 }} />}
          {tools}
        </Enter>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: 96, alignItems: "center" }} keyboardShouldPersistTaps="handled">
        <View style={{ width: "100%", maxWidth: MAX_W }} onLayout={(e) => setContentW(Math.round(e.nativeEvent.layout.width))}>
          {captainCard}
          {layoutPref === "board" ? inboxSection : null}
          {layoutPref === "tree" ? (
            <Enter delay={120}>
              <AgentTree c={c} q={q} count={total} touch={touch} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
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
      {undoable.label ? <UndoBar c={c} label={undoable.label} due={undoable.due} onUndo={undoable.undo} /> : null}
      <UndoToast c={c} bottom={undoable.label ? 76 : 20} />
    </View>
  );
}
