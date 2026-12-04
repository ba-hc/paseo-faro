/**
 * Looking at a card without opening it (4.3): rest on a card in Mission, or press Space on the one
 * the keyboard is on, and a floating card shows what it is up to. A working thread: its summary
 * line, the last steps it took with their times, and a box to steer it. One that needs you: the
 * same answer card as everywhere else. A finished one: what it said, what changed, its PR and what
 * its checks showed, with Open and Archive. It reads through the daemon (one read every two
 * seconds while it is open, nothing when it is closed) and never changes anything on its own. On a
 * phone, a long press opens it. Timing, placement and holding it open are the sidebar peek's.
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, usePaseo, useRpc, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { readRecap } from "../shared/recap";
import { readFailed } from "../shared/waiting";
import { missionNote as missionNoteRpc, missionTail, type tailLineSchema } from "../shared/mission-rpc";
import type { z } from "zod";
import { VendorMark } from "./art";
import { StateGlyph, useMotionLook } from "./glyphs";
import { glyphKind } from "./glyph-state";
import { useT } from "./i18n";
import { statusLine, type MissionPeekKind } from "./mission-state";
import { PrBadge, StatusLineView } from "./mission-chips";
import type { CardPr, Pair } from "./mission-data";
import { placePopover, type Rect } from "./overlays";
import { PeekCard, StallLine, useNudge, usePeekState, type PeekApi, type PeekTarget, type Peeks } from "./peek";
import { STEP_ICON, nowWords } from "./peek-state";
import { popSurface } from "./popover";
import { usePulse } from "./pulse";
import { stallOf } from "./stall";
import { MONO, R, SANS, agentBucket, alpha, ago, folderName, isLight, modelLabel, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, DiffStat, Elapsed, Enter, useNow } from "./ui";
import { EtaLine } from "./eta";

// ── What every card on the board shares ───────────────────────────────────────────────────────

/** Read by cards and rows: the peek, the keyboard's card, the thread the brief points at, and the daemon's reads. */
export type MissionCtxValue = {
  /** Null while "Look on hover" is off: cards then open nothing on rest. */
  peek: PeekApi | null;
  /**
   * The thread the keyboard is on and the one the Captain's brief points at, kept in a store of their
   * own: the context value stays the same while they move, and only the card whose own highlight
   * changed re-renders (`useFocusOf`).
   */
  focus: MissionFocusStore;
  /** A card says where it is, so Space and the brief can open its peek or scroll to it. */
  register: (id: string, target: PeekTarget | null) => void;
  /** The PR of each folder, by folder; the pairs sharing files; and whether those are marked on cards. */
  prs: Readonly<Record<string, CardPr | null>>;
  pairs: readonly Pair[];
  /** "A line on each card": what it does now, or nothing. */
  line: "off" | "live";
  /** Opens the "Same files" strip. */
  onPairs: () => void;
  /** "Then…": opens the link popover for a working thread, anchored on its card. */
  onLink: ((agent: PluginAgentSnapshot) => void) | null;
  /** Name of a thread, for the other side of a pair. */
  nameOf: (id: string) => string;
  /** The pointer is on a card of the Working lane: its order holds until it leaves. */
  hold: (on: boolean) => void;
};

// ── The keyboard's card and the brief's pointer ───────────────────────────────────────────────

export type MissionFocus = { kbId: string | null; hoverId: string | null };
export type MissionFocusStore = { get(): MissionFocus; set(next: MissionFocus): void; subscribe(fn: () => void): () => void };

export function createFocusStore(): MissionFocusStore {
  let now: MissionFocus = { kbId: null, hoverId: null };
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set(next) {
      if (next.kbId === now.kbId && next.hoverId === now.hoverId) return;
      now = { kbId: next.kbId, hoverId: next.hoverId };
      for (const fn of Array.from(listeners)) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/** How a thread is highlighted: the keyboard is on it, the brief points at it, or neither. */
export type FocusMark = "kb" | "hover" | null;

export function focusMarkOf(focus: MissionFocus, id: string): FocusMark {
  return focus.kbId === id ? "kb" : focus.hoverId === id ? "hover" : null;
}

const NO_FOCUS = createFocusStore();

const NONE: MissionCtxValue = { peek: null, focus: NO_FOCUS, register: () => undefined, prs: {}, pairs: [], line: "live", onPairs: () => undefined, onLink: null, nameOf: (id) => id.slice(0, 7), hold: () => undefined };

export const MissionCtx = createContext<MissionCtxValue>(NONE);
export const useMission = (): MissionCtxValue => useContext(MissionCtx);

/** This thread's highlight; re-renders only when it changes, not when another card's does. */
export function useFocusOf(id: string): FocusMark {
  const { focus } = useContext(MissionCtx);
  const read = useCallback(() => focusMarkOf(focus.get(), id), [focus, id]);
  return useSyncExternalStore(focus.subscribe, read, read);
}

// ── The live steps ────────────────────────────────────────────────────────────────────────────

type TailLine = z.output<typeof tailLineSchema>;

/** The thread's last steps and what you asked, read every two seconds while its card is open. */
function useTail(agentId: string, hostId: string): { ask: string | null; lines: readonly TailLine[]; ready: boolean } {
  const read = useRpc(missionTail);
  const q = useQuery({ queryKey: ["faro-tail", hostId, agentId], queryFn: () => read({ agentId, max: 8 }), refetchInterval: 2_000, staleTime: 1_000, placeholderData: keepPreviousData });
  return { ask: q.data?.ask ?? null, lines: q.data?.lines ?? [], ready: !!q.data };
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** "14:32:07" in the machine's own zone; a line with no time shows none. */
function clockAt(at: string | null): string {
  const d = at ? new Date(at) : null;
  return d && Number.isFinite(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` : "";
}

/** "Live transcript": what it was asked, then its steps with the time of each. */
function Transcript({ c, tail, state }: { c: Colors; tail: ReturnType<typeof useTail>; state: ReturnType<typeof usePeekState> }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const words = nowWords(state?.now ?? null);
  const x = words?.vars?.x;
  const now = words ? t(words.text, words.vars) : null;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.statusSuccess }} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{t("Live transcript")}</Text>
      </View>
      {/* A fixed floor under the box: the lines arriving don't make the card jump. */}
      <View style={{ minHeight: 132, borderRadius: R.control, backgroundColor: k.well, paddingVertical: 8, paddingHorizontal: 10, gap: 5 }}>
        {tail.ask ? (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <Icon name="User" size={12} color={c.foregroundMuted} />
            <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
              {tail.ask}
            </Text>
          </View>
        ) : null}
        {tail.lines.map((l, i) => {
          const failed = l.state === "failed";
          return (
            <View key={`${i}:${l.at}:${l.text}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ width: 52, color: alpha(c.foregroundMuted, 0.8), fontSize: 10.5, fontVariant: ["tabular-nums"], fontFamily: MONO }}>{clockAt(l.at)}</Text>
              <Icon name={STEP_ICON[l.kind]} size={12} color={failed ? c.statusDanger : c.foregroundMuted} />
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: failed ? c.statusDanger : c.foreground, fontSize: 11.5, fontFamily: l.kind === "run" || l.kind === "read" || l.kind === "edit" ? MONO : SANS }}>
                {l.text}
              </Text>
              {failed ? <Text style={{ color: c.statusDanger, fontSize: 11, fontFamily: SANS }}>{t("failed")}</Text> : l.state === "running" ? <Icon name="Loader" size={11} color={c.accent} /> : null}
            </View>
          );
        })}
        {!tail.ready && !tail.lines.length ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("Reading its steps…")}</Text> : null}
        {tail.ready && !tail.lines.length ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("No steps yet this turn.")}</Text> : null}
        {now ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 }}>
            <View style={{ width: 52 }} />
            <Icon name="CornerDownRight" size={12} color={c.accent} />
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: accentInk(c), fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
              {x ? now.replace(x, "").trim() || now : now}
              {x ? <Text style={{ fontFamily: MONO, fontWeight: "400" }}>{` ${x}`}</Text> : null}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

// ── The two cards ─────────────────────────────────────────────────────────────────────────────

type CardProps = { agentRef: AgentRef; c: Colors; touch: boolean; hostId: string; prs: Readonly<Record<string, CardPr | null>>; onOpen: (agent: PluginAgentSnapshot) => void; onArchive: (agent: PluginAgentSnapshot) => void; onClose: () => void };

function Head({ c, agent, glyph, onOpen }: { c: Colors; agent: PluginAgentSnapshot; glyph: ReactNode; onOpen: () => void }) {
  const t = useT();
  const project = useWorkspace(agent.workspace, (ws) => ws.projectDisplayName);
  const since = useWorkspace(agent.workspace, (ws) => ws.statusEnteredAt);
  const working = agent.status === "running" || agent.status === "initializing";
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}>
        <View style={{ width: 14, alignItems: "center" }}>{glyph}</View>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
          {agent.title?.trim() || t("Untitled")}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("Open")} onPress={onOpen} hitSlop={6} style={(s) => ({ width: 24, height: 24, borderRadius: R.badge, alignItems: "center", justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.1) : "transparent" })}>
          <Icon name="ArrowUpRight" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: 22 }}>
        {agent.provider ? <VendorMark vendor={agent.provider} model={agent.model} size={13} color={c.foregroundMuted} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {[modelLabel(agent.provider, agent.model), project ?? folderName(agent.cwd)].filter(Boolean).join(" · ")}
        </Text>
        {working && since ? <Elapsed since={since} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }} /> : <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{`· ${t(ago(agent.lastActivityAt))}`}</Text>}
      </View>
    </View>
  );
}

/** The summary line: the last thing it said it would do, and how long ago. */
function Summary({ c, agent }: { c: Colors; agent: PluginAgentSnapshot }) {
  const t = useT();
  const recap = readRecap(agent.metadata);
  const text = readFailed(agent.metadata)?.message ?? recap?.question ?? (recap?.next ? t("Next: {next}", { next: recap.next }) : null) ?? recap?.gist ?? null;
  if (!text) return null;
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{recap?.at ? t("Summary · {time}", { time: t(ago(recap.at)) }) : t("Summary")}</Text>
      <Text numberOfLines={4} style={{ color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
        {text}
      </Text>
    </View>
  );
}

function SteerBox({ c, touch, onSend, onEscape }: { c: Colors; touch: boolean; onSend: (text: string) => void; onEscape: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const send = () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    onSend(v);
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={t("Steer it…")}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={t("Steer it")}
        onSubmitEditing={send}
        returnKeyType="send"
        onKeyPress={(e) => {
          if ((e.nativeEvent as { key: string }).key === "Escape") onEscape();
        }}
        style={{ flex: 1, minWidth: 0, height: touch ? 40 : 32, paddingHorizontal: 11, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05), color: c.foreground, fontSize: touch ? 16 : 12.5, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Send")}
        disabled={!text.trim()}
        onPress={send}
        style={(s) => ({ width: touch ? 40 : 32, height: touch ? 40 : 32, borderRadius: R.control, alignItems: "center", justifyContent: "center", opacity: text.trim() ? 1 : 0.4, backgroundColor: (s as Hover).hovered && text.trim() ? alpha(c.accent, 0.9) : c.accent })}
      >
        <Icon name="ArrowUp" size={15} color={c.accentForeground} />
      </Pressable>
    </View>
  );
}

function WorkCard({ agentRef, c, touch, hostId, onOpen, onClose }: CardProps) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const look = useMotionLook();
  const state = usePeekState(agentRef.id);
  const pulse = usePulse(agentRef.id);
  const tail = useTail(agentRef.id, hostId);
  const nudge = useNudge(agentRef);
  const now = useNow(1000);
  const note = useRpc(missionNoteRpc);
  if (!agent) return null;
  const working = agent.status === "running" || agent.status === "initializing";
  const stall = stallOf({
    working,
    known: !!state || !!pulse,
    lastOutputAt: state?.lastOutputAt ?? pulse?.lastOutputAt ?? null,
    tool: state?.tool ?? pulse?.tool ?? null,
    toolSince: state?.toolSince ?? pulse?.toolSince ?? null,
    backgroundWork: agent.backgroundWork?.count ?? 0,
    now,
  });
  const steer = (text: string) => {
    paseo.agents
      .ref(agentRef)
      .send(text, { activeTurnBehavior: "steer" })
      .then(() => {
        toast.show(t("Steer sent. It joins at the next step."));
        void note({ to: agentRef.id, text, tn: agent.title?.trim() || undefined }).catch(() => undefined);
        onClose();
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const kind = glyphKind(working ? "working" : "mark", state?.phase ?? pulse?.phase);
  return (
    <View style={{ gap: 10 }}>
      <Head c={c} agent={agent} onOpen={() => onOpen(agent)} glyph={kind !== "mark" ? <StateGlyph kind={kind} c={c} seed={agentRef.id} look={look} /> : null} />
      <Summary c={c} agent={agent} />
      {working ? <EtaLine c={c} metadata={agent.metadata} working size={12} /> : null}
      {working ? (
        <>
          <Transcript c={c} tail={tail} state={state} />
          {stall ? <StallLine c={c} stall={stall} onNudge={nudge} /> : null}
          <SteerBox c={c} touch={touch} onSend={steer} onEscape={onClose} />
        </>
      ) : (
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("It isn't working now.")}</Text>
      )}
    </View>
  );
}

function DoneCard({ agentRef, c, hostId, prs, onOpen, onArchive, onClose }: CardProps) {
  const t = useT();
  const agent = useAgent(agentRef);
  const stat = useWorkspace(agent?.workspace ?? "", (ws) => ws.diffStat, (a, b) => a?.additions === b?.additions && a?.deletions === b?.deletions);
  void hostId;
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const line = statusLine(agent.metadata, bucket);
  const pr = prs[agent.cwd] ?? null;
  const archivable = bucket === "rest";
  return (
    <View style={{ gap: 10 }}>
      <Head c={c} agent={agent} onOpen={() => onOpen(agent)} glyph={<StateGlyph kind="done" c={c} seed={agentRef.id} look={{ mode: "reduced", loops: false, moves: false }} />} />
      <Summary c={c} agent={agent} />
      {stat && (stat.additions || stat.deletions) ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <DiffStat c={c} add={stat.additions} del={stat.deletions} size={12} />
          {pr ? <PrBadge c={c} chip={pr} /> : null}
        </View>
      ) : pr ? (
        <View style={{ flexDirection: "row" }}>
          <PrBadge c={c} chip={pr} />
        </View>
      ) : null}
      {line ? <StatusLineView c={c} line={line} marginTop={0} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Button c={c} size="sm" variant="secondary" icon="ArrowUpRight" label={t("Open")} onPress={() => onOpen(agent)} />
        {archivable ? (
          <Button
            c={c}
            size="sm"
            variant="ghost"
            icon="Archive"
            label={t("Archive")}
            onPress={() => {
              onArchive(agent);
              onClose();
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The card for a thread, by what its row says: the same answers as the inbox, the work, or the finish. */
function MissionPeekCard(props: CardProps & { kind: MissionPeekKind; compact: boolean }) {
  if (props.kind === "ask") return <PeekCard agentRef={props.agentRef} c={props.c} touch={props.touch} compact kind="ask" onOpen={props.onOpen} onClose={props.onClose} />;
  return props.kind === "work" ? <WorkCard {...props} /> : <DoneCard {...props} />;
}

// ── Placing it ────────────────────────────────────────────────────────────────────────────────

/** The card isn't a button: no pointing hand over it (web; phones ignore it). */
const CURSOR_DEFAULT = { cursor: "default" } as unknown as ViewStyle;

function rectOf(node: unknown): Promise<Rect | null> {
  return new Promise((resolve) => {
    const n = node as { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null;
    if (!n?.measureInWindow) return resolve(null);
    n.measureInWindow((x, y, w, h) => resolve(w > 0 && h > 0 ? { x, y, w, h } : null));
  });
}

/**
 * The card on show, floating over the board beside the card it came from: below it, or above when
 * there is no room, never past the pane's edges. It opens only once it knows where it goes, so it
 * never jumps. Pressing anything in it holds it open; outside it, a press closes it.
 */
export function MissionPeekOverlay({ peeks, c, rootRef, touch, compact, hostId, prs, onOpen, onArchive }: { peeks: Peeks; c: Colors; rootRef: RefObject<unknown>; touch: boolean; compact: boolean; hostId: string; prs: Readonly<Record<string, CardPr | null>>; onOpen: (agent: PluginAgentSnapshot) => void; onArchive: (agent: PluginAgentSnapshot) => void }) {
  const t = useT();
  const { target, api } = peeks;
  const [frame, setFrame] = useState<{ key: string; left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  useEffect(() => {
    if (!target) {
      setFrame(null);
      return;
    }
    let live = true;
    void Promise.all([rectOf(target.anchor.current), rectOf(rootRef.current)]).then(([row, root]) => {
      if (!live || !row || !root) return;
      const rel: Rect = { x: row.x - root.x, y: row.y - root.y, w: row.w, h: row.h };
      const f = placePopover(rel, { width: root.w, height: root.h }, { width: Math.min(380, Math.max(0, root.w - 16)), maxHeight: 520, align: "start" });
      setFrame({ key: target.key, left: f.left, width: f.width, ...(f.top !== undefined ? { top: f.top } : { bottom: f.bottom }), maxHeight: f.maxHeight });
    });
    return () => {
      live = false;
    };
  }, [target, rootRef]);
  if (!target || !frame || frame.key !== target.key) return null;
  return (
    <>
      {peeks.engaged ? <Pressable accessibilityRole="button" accessibilityLabel={t("Close")} focusable={false} onPress={api.close} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 29 }} /> : null}
      <Enter style={{ position: "absolute", left: frame.left, width: frame.width, ...(frame.top !== undefined ? { top: frame.top } : { bottom: frame.bottom }), zIndex: 30 }}>
        <View
          // A press anywhere in the card holds it open (a steer being typed, a button pressed).
          onStartShouldSetResponderCapture={() => {
            api.engage();
            return false;
          }}
        >
          <Pressable accessible={false} focusable={false} onHoverIn={api.hoverCard} onHoverOut={api.leaveCard} style={[popSurface(c), { maxHeight: frame.maxHeight, borderRadius: R.card, overflow: "hidden", ...CURSOR_DEFAULT }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: target.kind === "ask" ? 0 : 14 }}>
              <MissionPeekCard
                agentRef={target.ref}
                c={c}
                touch={touch}
                compact={compact}
                kind={target.kind}
                hostId={hostId}
                prs={prs}
                onOpen={(a) => {
                  api.close();
                  onOpen(a);
                }}
                onArchive={onArchive}
                onClose={api.close}
              />
            </ScrollView>
          </Pressable>
        </View>
      </Enter>
    </>
  );
}
