/**
 * The sidebar peek (1.12): rest on a row that needs you and its card opens beside the list with the
 * ask, the answers and a reply box; rest on a working row and it shows the "now" line, the last three
 * steps and a box to steer it; a finished one shows what it said. On touch an explicit button opens
 * the same card. The card floats over the list (nothing in the list moves) and its working view is
 * fed live by `faro.peek` while it is open. Also: the stall line and its Nudge (3.8).
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, usePaseo, useSettings, useSubscription, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import { faroSettings } from "../shared/contracts";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { watchPeek, type PeekState } from "../shared/attention";
import { readRecap } from "../shared/recap";
import { readFailed } from "../shared/waiting";
import { AnswerCard } from "./answer";
import { VendorMark } from "./art";
import { StateGlyph, useMotionLook } from "./glyphs";
import { glyphKind, type MotionLook } from "./glyph-state";
import { useT } from "./i18n";
import { STEP_ICON, nowWords, onLeave, onRowHover, type Intent } from "./peek-state";
import { placePopover, type Rect } from "./overlays";
import { popSurface } from "./popover";
import { NUDGE_TEXT, canNudge, mmss, stallOf, type Stall } from "./stall";
import { MONO, R, SANS, alpha, ago, folderName, modelLabel, neutral, isLight, type Colors, type Hover } from "./tokens";
import { Enter, useNow } from "./ui";
import { usePulse } from "./pulse";

// ── Nudge ─────────────────────────────────────────────────────────────────────────────────────

/** When each thread was last nudged, so a second tap within a minute doesn't pile on. */
const nudged = new Map<string, number>();

/** Sends the Nudge as a steer: it joins at the next step instead of interrupting. */
export function useNudge(agentRef: AgentRef | null) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  return useCallback(() => {
    if (!agentRef) return;
    if (!canNudge(nudged.get(agentRef.id) ?? 0, Date.now())) {
      toast.show(t("Nudged a moment ago. Give it a minute."));
      return;
    }
    nudged.set(agentRef.id, Date.now());
    paseo.agents
      .ref(agentRef)
      .send(NUDGE_TEXT, { activeTurnBehavior: "steer" })
      .then(() => toast.show(t("Nudged. It answers in the thread.")))
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
  }, [agentRef, paseo, t, toast]);
}

// ── What a thread says it is doing ────────────────────────────────────────────────────────────

/** The peek's live state for one thread: null until the first message arrives. */
export function usePeekState(agentId: string): PeekState | null {
  const [state, setState] = useState<PeekState | null>(null);
  useEffect(() => setState(null), [agentId]);
  useSubscription(watchPeek, { agentId }, setState);
  return state;
}

function Code({ c, children }: { c: Colors; children: string }) {
  const k = neutral(isLight(c.surface0));
  return <Text style={{ fontFamily: MONO, fontSize: 11.5, color: c.foreground, backgroundColor: k.well, borderRadius: 4 }}>{` ${children} `}</Text>;
}

/** "Running `npm test`" with the thing it acts on set in code. */
function NowLine({ c, state, look, seed, working }: { c: Colors; state: PeekState | null; look: MotionLook; seed: string; working: boolean }) {
  const t = useT();
  const words = nowWords(state?.now ?? null);
  const kind = glyphKind(working ? "working" : "mark", state?.phase);
  const x = words?.vars?.x;
  const template = words ? t(words.text, words.vars) : t("Working");
  const [before, after] = x && words ? splitAround(template, x) : [template, ""];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 20 }}>
      <View style={{ width: 14, alignItems: "center" }}>{kind !== "mark" ? <StateGlyph kind={kind} c={c} seed={seed} look={look} /> : null}</View>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
        {before}
        {x ? <Code c={c}>{x}</Code> : null}
        {after}
      </Text>
    </View>
  );
}

/** `template` around the first place `x` stands in it. */
function splitAround(template: string, x: string): [string, string] {
  const at = template.indexOf(x);
  return at < 0 ? [template, ""] : [template.slice(0, at), template.slice(at + x.length)];
}

/** The last three steps, quiet: an icon, what it acted on, and a mark when it failed or still runs. */
function Steps({ c, steps }: { c: Colors; steps: PeekState["steps"] }) {
  const t = useT();
  if (!steps.length) return null;
  return (
    <View style={{ gap: 4, paddingLeft: 4 }}>
      {steps.map((s, i) => (
        <View key={`${i}:${s.kind}:${s.text}`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={STEP_ICON[s.kind]} size={12} color={s.state === "failed" ? c.statusDanger : c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: s.state === "failed" ? c.statusDanger : c.foregroundMuted, fontSize: 11.5, fontFamily: s.kind === "run" || s.kind === "read" || s.kind === "edit" ? MONO : SANS }}>
            {s.text}
          </Text>
          {s.state === "failed" ? <Text style={{ color: c.statusDanger, fontSize: 11, fontFamily: SANS }}>{t("failed")}</Text> : s.state === "running" ? <Icon name="Loader" size={11} color={c.accent} /> : null}
        </View>
      ))}
    </View>
  );
}

/** The step clock, or the amber "No output for 1:05" with Nudge; a background wait says so. */
export function StallLine({ c, stall, onNudge }: { c: Colors; stall: Stall; onNudge?: () => void }) {
  const t = useT();
  if (stall.kind === "background") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 22 }}>
        <Icon name="Hourglass" size={12} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{stall.n === 1 ? t("Waiting on 1 background task") : t("Waiting on {n} background tasks", { n: stall.n })}</Text>
      </View>
    );
  }
  const stuck = stall.kind === "stuck";
  const tone = stuck ? c.statusWarning : c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 22, alignSelf: "flex-start", paddingLeft: 8, paddingRight: stuck ? 3 : 8, borderRadius: 11, backgroundColor: stuck ? alpha(c.statusWarning, 0.14) : alpha(c.foreground, 0.06) }}>
      <Icon name={stuck ? "Hourglass" : "Timer"} size={12} color={tone} />
      <Text style={{ color: tone, fontSize: 11.5, fontWeight: stuck ? "500" : "400", fontVariant: ["tabular-nums"], fontFamily: SANS }}>
        {stuck ? t("No output for {time}", { time: mmss(stall.secs) }) : mmss(stall.secs)}
      </Text>
      {stuck && onNudge ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Nudge")}
          onPress={onNudge}
          hitSlop={6}
          style={(s) => ({ height: 18, paddingHorizontal: 8, borderRadius: 9, justifyContent: "center", backgroundColor: alpha(c.statusWarning, (s as Hover).hovered ? 0.24 : 0.16) })}
        >
          <Text style={{ color: c.statusWarning, fontSize: 11, fontWeight: "600", fontFamily: SANS }}>{t("Nudge")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ── The card ──────────────────────────────────────────────────────────────────────────────────

export type PeekCardProps = {
  agentRef: AgentRef;
  c: Colors;
  touch: boolean;
  compact: boolean;
  /** Which of the three it shows, decided by the row it opened from. */
  kind: "ask" | "work" | "done";
  onOpen: (agent: PluginAgentSnapshot) => void;
  onClose: () => void;
};

/** The head of a card: its glyph or mark, its title, and a way to open the thread. */
function Head({ c, agent, glyph, onOpen }: { c: Colors; agent: PluginAgentSnapshot; glyph: ReactNode; onOpen: () => void }) {
  const t = useT();
  const project = useWorkspace(agent.workspace, (ws) => ws.projectDisplayName);
  const title = agent.title?.trim() || t("Untitled");
  const meta = [modelLabel(agent.provider, agent.model), project ?? folderName(agent.cwd)].filter(Boolean).join(" · ");
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}>
        <View style={{ width: 14, alignItems: "center" }}>{glyph}</View>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
          {title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Open")}
          onPress={onOpen}
          hitSlop={6}
          style={(s) => ({ width: 24, height: 24, borderRadius: R.badge, alignItems: "center", justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.1) : "transparent" })}
        >
          <Icon name="ArrowUpRight" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: 22 }}>
        {agent.provider ? <VendorMark vendor={agent.provider} model={agent.model} size={13} color={c.foregroundMuted} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {meta}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{`· ${t(ago(agent.lastActivityAt))}`}</Text>
      </View>
    </View>
  );
}

/** A one-line box with a send button: steer a working thread, or say something to a finished one. */
function Say({ c, placeholder, label, touch, onSend, onEscape }: { c: Colors; placeholder: string; label: string; touch: boolean; onSend: (text: string) => void; onEscape: () => void }) {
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
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={label}
        onSubmitEditing={send}
        returnKeyType="send"
        onKeyPress={(e) => {
          if ((e.nativeEvent as { key: string }).key === "Escape") onEscape();
        }}
        style={{ flex: 1, minWidth: 0, height: touch ? 40 : 32, paddingHorizontal: 11, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05), color: c.foreground, fontSize: touch ? 16 : 12.5, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={!text.trim()}
        onPress={send}
        style={(s) => ({ width: touch ? 40 : 32, height: touch ? 40 : 32, borderRadius: R.control, alignItems: "center", justifyContent: "center", opacity: text.trim() ? 1 : 0.4, backgroundColor: (s as Hover).hovered && text.trim() ? alpha(c.accent, 0.9) : c.accent })}
      >
        <Icon name="ArrowUp" size={15} color={c.accentForeground} />
      </Pressable>
    </View>
  );
}

/** The working view: now line, last steps, the stall line, a steer box. */
function WorkCard({ agentRef, c, touch, onOpen, onClose }: PeekCardProps) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const look = useMotionLook();
  const state = usePeekState(agentRef.id);
  const pulse = usePulse(agentRef.id);
  const nudge = useNudge(agentRef);
  const settings = useSettings(faroSettings);
  const stallClock = settings.status !== "ready" || settings.values.stallClock !== false;
  const now = useNow(1000);
  if (!agent) return null;
  const working = agent.status === "running" || agent.status === "initializing";
  // The peek's own read is the more exact one while it is open; the pulse fills in until it arrives.
  const stall = !stallClock ? null : stallOf({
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
        onClose();
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const kind = glyphKind(working ? "working" : "mark", state?.phase ?? pulse?.phase);
  return (
    <View style={{ gap: 10 }}>
      <Head c={c} agent={agent} onOpen={() => onOpen(agent)} glyph={kind !== "mark" ? <StateGlyph kind={kind} c={c} seed={agentRef.id} look={look} /> : null} />
      {working ? (
        <>
          <NowLine c={c} state={state} look={look} seed={agentRef.id} working />
          <Steps c={c} steps={state?.steps ?? []} />
          {stall ? <StallLine c={c} stall={stall} onNudge={nudge} /> : null}
          <Say c={c} touch={touch} placeholder={t("Steer it…")} label={t("Send")} onSend={steer} onEscape={onClose} />
        </>
      ) : (
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("It isn't working now.")}</Text>
      )}
    </View>
  );
}

/** A finished thread you haven't read: what it said, and a way in. */
function DoneCard({ agentRef, c, touch, onOpen, onClose }: PeekCardProps) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const recap = readRecap(agent.metadata);
  const said = readFailed(agent.metadata)?.message ?? recap?.question ?? recap?.gist ?? (recap?.next ? `${t("Next:")} ${recap.next}` : null) ?? t("Finished.");
  const reply = (text: string) => {
    paseo.agents
      .ref(agentRef)
      .send(text)
      .then(() => {
        toast.show(t("Sent."));
        onClose();
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  return (
    <View style={{ gap: 10 }}>
      <Head c={c} agent={agent} onOpen={() => onOpen(agent)} glyph={<StateGlyph kind="done" c={c} seed={agentRef.id} look={{ mode: "reduced", loops: false, moves: false }} />} />
      <Text numberOfLines={6} style={{ color: c.foregroundMuted, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
        {said}
      </Text>
      <Say c={c} touch={touch} placeholder={t("Reply…")} label={t("Send")} onSend={reply} onEscape={onClose} />
    </View>
  );
}

/** The card for a thread, by what its row says: the same answers as the inbox, the work, or the finish. */
export function PeekCard(props: PeekCardProps) {
  if (props.kind === "ask") return <AnswerCard agentRef={props.agentRef} c={props.c} touch={props.touch} compact onOpen={props.onOpen} onAnswered={props.onClose} />;
  return props.kind === "work" ? <WorkCard {...props} /> : <DoneCard {...props} />;
}

// ── Opening and closing it ────────────────────────────────────────────────────────────────────

/** A row's claim on the peek: who, what to show, and where it sits (to place the card by it). */
export type PeekTarget = { key: string; ref: AgentRef; kind: "ask" | "work" | "done"; anchor: RefObject<unknown> };

/** What rows and the card call. Stable for the life of the view, so a card opening doesn't redraw every row. */
export type PeekApi = {
  hoverRow(target: PeekTarget | null, row: string): void;
  leaveRow(): void;
  hoverCard(): void;
  leaveCard(): void;
  /** The explicit button on touch, or a long press. */
  openFor(target: PeekTarget): void;
  /** The card is being used (pressed, typed into): it stays until closed. */
  engage(): void;
  close(): void;
};

export type Peeks = { api: PeekApi; target: PeekTarget | null; engaged: boolean };

/** When the peek opens and closes: after a rest, following the pointer, and holding while it is used. */
export function usePeeks(enabled: boolean): Peeks {
  const [target, setTarget] = useState<PeekTarget | null>(null);
  const [engaged, setEngaged] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openKey = useRef<string | null>(null);
  const engagedRef = useRef(false);
  const on = useRef(enabled);
  on.current = enabled;
  const api = useMemo<PeekApi>(() => {
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const set = (next: PeekTarget | null) => {
      openKey.current = next?.key ?? null;
      setTarget(next);
      if (!next) {
        engagedRef.current = false;
        setEngaged(false);
      }
    };
    const run = (intent: Intent, then?: () => void) => {
      if (intent.kind === "keep") return;
      clear();
      timer.current = setTimeout(() => {
        timer.current = null;
        if (intent.kind === "hide") {
          if (!engagedRef.current) set(null);
        } else then?.();
      }, intent.after);
    };
    return {
      hoverRow(t, row) {
        if (!on.current) return;
        const intent = onRowHover({ open: openKey.current, row, peekable: !!t });
        if (intent.kind === "keep") {
          if (openKey.current === row) clear();
          return;
        }
        if (engagedRef.current) return;
        run(intent, () => t && set(t));
      },
      leaveRow() {
        run(onLeave({ engaged: engagedRef.current }));
      },
      hoverCard: clear,
      leaveCard() {
        run(onLeave({ engaged: engagedRef.current }));
      },
      openFor(t) {
        clear();
        engagedRef.current = true;
        setEngaged(true);
        set(t);
      },
      engage() {
        clear();
        engagedRef.current = true;
        setEngaged(true);
      },
      close() {
        clear();
        set(null);
      },
    };
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return { api, target, engaged };
}

/**
 * The card on show, floating over the list beside the row it came from: below it, or above when
 * there is no room, never past the pane's edges. It opens only once it knows where it goes, so it
 * never jumps. Pressing anything in it holds it open; outside it, a press closes it.
 */
export function PeekOverlay({ peeks, c, rootRef, touch, compact, onOpen }: { peeks: Peeks; c: Colors; rootRef: RefObject<unknown>; touch: boolean; compact: boolean; onOpen: (agent: PluginAgentSnapshot) => void }) {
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
      const f = placePopover(rel, { width: root.w, height: root.h }, { width: Math.max(0, root.w - 16), maxHeight: 460, align: "start" });
      setFrame({ key: target.key, left: f.left, width: f.width, ...(f.top !== undefined ? { top: f.top } : { bottom: f.bottom }), maxHeight: f.maxHeight });
    });
    return () => {
      live = false;
    };
  }, [target, rootRef]);
  if (!target || !frame || frame.key !== target.key) return null;
  return (
    <>
      {peeks.engaged ? <Pressable accessibilityRole="button" accessibilityLabel={t("Close")} focusable={false} onPress={api.close} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} /> : null}
      <Enter style={{ position: "absolute", left: frame.left, width: frame.width, ...(frame.top !== undefined ? { top: frame.top } : { bottom: frame.bottom }), zIndex: 30 }}>
        <View
          // A press anywhere in the card holds it open (a reply being typed, a sheet opened).
          onStartShouldSetResponderCapture={() => {
            api.engage();
            return false;
          }}
        >
          <Pressable
            accessible={false}
            focusable={false}
            onHoverIn={api.hoverCard}
            onHoverOut={api.leaveCard}
            style={[popSurface(c), { maxHeight: frame.maxHeight, borderRadius: R.card, overflow: "hidden", ...CURSOR_DEFAULT }]}
          >
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: target.kind === "ask" ? 0 : 14 }}>
              <PeekCard
                agentRef={target.ref}
                c={c}
                touch={touch}
                compact={compact}
                kind={target.kind}
                onOpen={(a) => {
                  api.close();
                  onOpen(a);
                }}
                onClose={api.close}
              />
            </ScrollView>
          </Pressable>
        </View>
      </Enter>
    </>
  );
}

/** The card isn't a button: no pointing hand over it (web; phones ignore it). */
const CURSOR_DEFAULT = { cursor: "default" } as unknown as ViewStyle;

/** A view's place in the window, or null where it can't be measured. */
function rectOf(node: unknown): Promise<Rect | null> {
  return new Promise((resolve) => {
    const n = node as { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null;
    if (!n?.measureInWindow) return resolve(null);
    n.measureInWindow((x, y, w, h) => resolve(w > 0 && h > 0 ? { x, y, w, h } : null));
  });
}

