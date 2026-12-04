import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { UNBLOCK_BASE, faroMission, type MissionValues } from "../../shared/mission";
import { waitsOnAnswer } from "../../shared/recap";
import { WAITING_LABEL, readWaiting } from "../../shared/waiting";
import { useT, type Translate } from "../i18n";
import { isMarkedRead } from "../nav";
import { setPendingArchives } from "../pending";
import { pulseOf } from "../pulse";
import { stallOf } from "../stall";
import { R, SANS, agentBucket, alpha, isCaptain, isListed, isUnread, type Colors, type Hover, accentInk } from "../tokens";
import { Enter, Sheen, liquid } from "../ui";

const WEB = Platform.OS === "web";

export const QUICK_ORDERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  { label: "Status", icon: "Activity", text: "Give me the status of every agent: what's running, what waits on me, what needs review." },
  { label: "Review done", icon: "Eye", text: "Review what the agents in Review delivered: read each diff, run its check, tell me what you'd approve." },
  { label: "Unblock", icon: "Unlock", text: UNBLOCK_BASE },
  { label: "Plan today", icon: "CalendarCheck", text: "Propose today's plan from what's open: priorities, what to delegate, in what order." },
];

export const REST_LIMIT = 12;
export const UNDO_MS = 5_000;
export const OLD_MS = 24 * 3600_000;
export const EXCERPT_H = 104;
export const MAX_W = 1400;
export const CARD_R = 16;
export const EXCERPT_FADE = WEB
  ? ({ maskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 36px), transparent)" } as unknown as ViewStyle)
  : null;

export type MissionView = "board" | "list" | "tree" | "graph";
export type DoneFilter = "all" | "unread" | "changes";
export const DEFAULT_PREFS: MissionValues = faroMission.schema.parse({});

export const unreadNow = (a: PluginAgentSnapshot) => isUnread(a) && !isMarkedRead(a);
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a waiting agent asks of you, in one or two words. */
export function needLabel(agent: PluginAgentSnapshot): string {
  if (agent.status === "error" || agent.attentionReason === "error") return "Failed";
  const waiting = readWaiting(agent.metadata);
  if (waiting) return WAITING_LABEL[waiting.kind];
  if (agent.attentionReason === "permission") return "Permission";
  if (waitsOnAnswer(agent)) return "Question";
  return "Needs you";
}

export type MissionActions = {
  open: (agent: PluginAgentSnapshot) => void;
  workspace?: (agent: PluginAgentSnapshot) => void;
  archive: (agent: PluginAgentSnapshot) => void;
  mention: (agent: PluginAgentSnapshot) => void;
  link?: (agent: PluginAgentSnapshot) => void;
  critic: (agent: PluginAgentSnapshot) => Promise<void>;
  restart: (agent: PluginAgentSnapshot) => Promise<void>;
  reply: (agent: PluginAgentSnapshot, text: string) => Promise<void>;
};

type PendingArchive = { ref: AgentRef; title: string | null; sending: boolean; due: number };

/** Hides cards optimistically and sends archive calls after UNDO_MS unless undone. */
export function useUndoableArchive(t: Translate) {
  const paseo = usePaseo();
  const toast = useToast();
  const entries = useRef(new Map<string, PendingArchive>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [version, setVersion] = useState(0);
  const alive = useRef(true);
  const owner = useRef(`mission:${Math.random().toString(36).slice(2)}`).current;
  const bump = useCallback(() => {
    setPendingArchives(owner, entries.current.keys());
    if (alive.current) setVersion((v) => v + 1);
  }, [owner]);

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
    [paseo, toast, bump],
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
    [send, bump],
  );

  const undo = useCallback(() => {
    for (const [id, entry] of entries.current) {
      if (entry.sending) continue;
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      entries.current.delete(id);
    }
    bump();
  }, [bump]);

  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const id of [...timers.current.keys()]) {
        clearTimeout(timers.current.get(id));
        sendRef.current(id);
      }
    };
  }, [owner]);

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
  const due = waiting.reduce((m, e) => Math.max(m, e.due), 0);
  return { hidden, archive, undo, label, due };
}

function Countdown({ c, due }: { c: Colors; due: number }) {
  const [run, setRun] = useState({ from: 1, ms: 0, go: false });
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const ms = Math.max(0, due - Date.now());
    const from = Math.min(1, ms / UNDO_MS);
    if (WEB) {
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
export function UndoBar({ c, label, due, onUndo }: { c: Colors; label: string; due: number; onUndo: () => void }) {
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
            hitSlop={6}
            onPress={onUndo}
            style={(s) => ({ height: 32, paddingHorizontal: 12, borderRadius: R.chip, justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.accent, 0.14) : "transparent" })}
          >
            <Text style={{ color: accentInk(c), fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Undo")}</Text>
          </Pressable>
          <Countdown c={c} due={due} />
        </View>
      </Enter>
    </View>
  );
}

export { FilterTab, ProjectInitial, Since, WorkspaceDiff } from "./bits";

const NONE_STALLED: ReadonlySet<string> = new Set();

/** Threads that have gone quiet while they work, five seconds apart. */
export function useStalled(enabled: boolean): ReadonlySet<string> {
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
    (timer as { unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }, [enabled, working]);
  return stalled;
}
