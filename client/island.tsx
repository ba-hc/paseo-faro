/**
 * The status companion (6.1 to 6.4). Paseo gives a plugin no slot in the window's chrome, so the
 * island is a header button on each workspace: its icon is the glyph of what leads (a question, a
 * failure, work, or a quiet dot), its label says "2 need you · 1 working" or "All quiet" and the
 * review you owe, and its popover is the panel: the same answer cards as the inbox, the threads
 * working, what waits for review and, back at a thread, "Since you looked". Finishes and questions
 * arrive in the label one at a time instead of as toasts, while the island is on screen. A Faro
 * screen has no workspace header, so there it stays out of the way (Mission shows all of it already)
 * and notices fall back to toasts. Setting: Always, When needed, or Off.
 */
import type { PluginButtonContentProps, PluginButtonIconProps, PluginButtonRegistration, PluginClientContext, AgentRef } from "@getpaseo/plugin/client";
import { useAgent, useAgents, useSettings, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { faroAttention, type IslandMode } from "../shared/attention";
import { AnswerCard } from "./answer";
import { StateGlyph, useMotionLook } from "./glyphs";
import { useT, translate, useLang } from "./i18n";
import { useInbox } from "./inbox";
import { EMPTY, advance, behind, clip, dwell, enqueue, hold, islandShows, summaryGlyph, summaryParts, takesEvents, type IslandEvent, type Queue } from "./island-state";
import { useHere, getHere } from "./here";
import { DoneReviewing, useDigits, useReviewLoad, useReviewTime } from "./load";
import { awayText, type Since } from "./load-state";
import { openAgentRef, openFaro, useCoarsePointer } from "./nav";
import { useSoleOwner } from "./owner";
import { usePulse } from "./pulse";
import { SANS, T, agentBucket, alpha, byActivity, hairline, isListed, type Colors, type Hover, accentInk } from "./tokens";

// ── What the plugin handed over ───────────────────────────────────────────────────────────────

type Host = Pick<PluginClientContext, "addHeaderButton" | "openPanel">;
let host: Host | null = null;
const hostListeners = new Set<() => void>();

/** The client context, handed over when the plugin loads. Returns the cleanup. */
export function setIslandHost(client: Host | null): () => void {
  host = client;
  for (const l of Array.from(hostListeners)) l();
  return () => {
    if (host === client) host = null;
    for (const l of Array.from(hostListeners)) l();
  };
}

// Stable subscribe/read functions: inline arrows would resubscribe on every render.
const subscribeHost = (fn: () => void): (() => void) => {
  hostListeners.add(fn);
  return () => {
    hostListeners.delete(fn);
  };
};
const readHost = (): Host | null => host;
const readNoHost = (): Host | null => null;
const useHost = (): Host | null => useSyncExternalStore(subscribeHost, readHost, readNoHost);

// ── Events and the panel's state ──────────────────────────────────────────────────────────────

/** "Since you looked" for the thread you just came back to. */
export type SinceCard = { agentRef: AgentRef; workspaceId: string; title: string; cue: Since };

type State = { queue: Queue; since: SinceCard | null };
type Store = { state: State; listeners: Set<() => void> };

/** One window runs a Faro copy per host; they share one island. */
const store = (): Store => {
  const g = globalThis as unknown as { __faroIsland?: Store };
  return (g.__faroIsland ??= { state: { queue: EMPTY, since: null }, listeners: new Set() });
};

function update(fn: (s: State) => State): void {
  const s = store();
  const next = fn(s.state);
  if (next === s.state) return;
  s.state = next;
  for (const l of Array.from(s.listeners)) l();
}

const subscribe = (fn: () => void) => {
  const s = store();
  s.listeners.add(fn);
  return () => {
    s.listeners.delete(fn);
  };
};
const read = () => store().state;

export const useIslandState = (): State => useSyncExternalStore(subscribe, read, read);

/** An event arrives: it goes on show if nothing is, else it waits behind. */
export function islandEvent(event: IslandEvent): void {
  update((s) => {
    const queue = enqueue(s.queue, event);
    return queue === s.queue ? s : { ...s, queue };
  });
}

/** The event's time is up, or it was dismissed. */
export const islandAdvance = (): void => update((s) => ({ ...s, queue: advance(s.queue) }));
const islandHold = (held: boolean): void =>
  update((s) => {
    const queue = hold(s.queue, held);
    return queue === s.queue ? s : { ...s, queue };
  });
export const setSince = (since: SinceCard | null): void => update((s) => (s.since === since ? s : { ...s, since }));

/** Whether a notice would be seen in the island right now: it is on and a workspace header is on screen. */
export function islandTakes(mode: IslandMode): boolean {
  const here = getHere();
  return takesEvents({ mode, present: here.screen === null && !!here.workspaceKey && host !== null });
}

// ── The summary the icon and the label read ───────────────────────────────────────────────────

type Summary = { glyph: "wait" | "bad" | "run" | "calm"; seed: string };
let summary: Summary = { glyph: "calm", seed: "island" };
const summaryListeners = new Set<() => void>();
function setSummary(next: Summary): void {
  if (next.glyph === summary.glyph && next.seed === summary.seed) return;
  summary = next;
  for (const l of Array.from(summaryListeners)) l();
}
const subscribeSummary = (fn: () => void): (() => void) => {
  summaryListeners.add(fn);
  return () => {
    summaryListeners.delete(fn);
  };
};
const readSummary = (): Summary => summary;
const useSummary = (): Summary => useSyncExternalStore(subscribeSummary, readSummary, readSummary);

/** The header button's icon: the glyph of what leads, or a quiet green dot when all is calm. */
function IslandIcon({ theme, size }: PluginButtonIconProps) {
  const sum = useSummary();
  const look = useMotionLook();
  return (
    <View testID="faro-hb-island" style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      {sum.glyph === "calm" ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#4CC27A" }} /> : <StateGlyph kind={sum.glyph} c={theme.colors} seed={sum.seed} look={look} />}
    </View>
  );
}

// ── The host: registers the buttons and keeps them current ────────────────────────────────────

/** The most workspaces that get a button; Paseo draws only the open one's, and the rest are cheap. */
const MAX_BUTTONS = 60;

/** Mounted once per client. Draws nothing; keeps the header buttons and the event clock. */
export function IslandHost(): null {
  const t = useT();
  const lang = useLang();
  // Only the first copy registers: Paseo refuses a second button with the same id.
  const owns = useSoleOwner("island");
  const hostNow = useHost();
  const client = owns ? hostNow : null;
  const settings = useSettings(faroAttention);
  const mode: IslandMode = settings.status === "ready" ? settings.values.island : "needed";
  const here = useHere();
  const { queue } = useIslandState();
  const { open } = useInbox();
  const working = useAgents({ where: (a) => isListed(a) && !a.parentAgent && agentBucket(a) === "running" }).length;
  const load = useReviewLoad();
  const digits = useDigits();
  const win = useWindowDimensions();
  const workspaces = useWorkspaces({ where: (ws) => !ws.background });
  const ids = useMemo(() => workspaces.slice(0, MAX_BUTTONS).map((w) => w.id), [workspaces]);

  const needs = open.length;
  const failedFirst = open[0]?.group === "failures";
  useEffect(() => setSummary({ glyph: summaryGlyph({ needs, failedFirst, working }), seed: open[0]?.id ?? "island" }), [needs, failedFirst, working, open]);

  // The label: the event on show, else the summary (icon only when all is quiet or the window is narrow).
  const event = queue.current;
  const parts = summaryParts({ needs, working, reviewLines: load.lines }, digits);
  const quiet = needs === 0 && working === 0 && load.lines === 0;
  const text = event ? clip(translate(lang, event.title, event.vars)) + (behind(queue) ? ` +${behind(queue)}` : "") : quiet || win.width < 640 ? undefined : parts.map((p) => translate(lang, p.text, p.vars)).join(" · ");
  const visible = islandShows({ mode, present: here.screen === null, needs, event: !!event });

  // One button per workspace, added and removed as workspaces come and go.
  const buttons = useRef(new Map<string, PluginButtonRegistration>());
  const latest = useRef({ text, visible, title: t("Status") });
  latest.current = { text, visible, title: t("Status") };
  const idKey = ids.join("|");
  useEffect(() => {
    if (!client || mode === "off") return;
    const regs = buttons.current;
    for (const id of ids) {
      if (regs.has(id)) continue;
      const l = latest.current;
      regs.set(
        id,
        client.addHeaderButton({
          id: `faro-island-${id.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`,
          workspaceId: id,
          button: { title: l.title, icon: IslandIcon, ...(l.text ? { label: l.text } : {}), visible: l.visible, behavior: { kind: "popover", Content: IslandPanel } },
        }),
      );
    }
    for (const [id, reg] of [...regs]) {
      if (ids.includes(id)) continue;
      reg.remove();
      regs.delete(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, mode, idKey]);
  // Off, or the plugin went away: every button goes.
  useEffect(() => {
    const regs = buttons.current;
    if (client && mode !== "off") return;
    for (const reg of regs.values()) reg.remove();
    regs.clear();
  }, [client, mode]);
  useEffect(() => {
    const regs = buttons.current;
    return () => {
      for (const reg of regs.values()) reg.remove();
      regs.clear();
    };
  }, []);
  // The label and visibility move in place: the buttons are not rebuilt.
  useEffect(() => {
    for (const reg of buttons.current.values()) reg.update({ label: text, visible, title: t("Status") });
  }, [text, visible, t]);

  // An event stays its time, then the next one comes on. The panel being open holds it.
  const evId = event?.id ?? null;
  useEffect(() => {
    if (!owns || !event || queue.held) return;
    const id = setTimeout(islandAdvance, dwell(event));
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owns, evId, queue.held]);
  return null;
}

// ── The panel ─────────────────────────────────────────────────────────────────────────────────

function Section({ c, title, count, right }: { c: Colors; title: string; count?: number; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 26, paddingHorizontal: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{title}</Text>
      {count !== undefined ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

function LinkButton({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="link" onPress={onPress} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Text style={{ color: accentInk(c), fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
      <Icon name="ArrowRight" size={12} color={c.accent} />
    </Pressable>
  );
}

/** One thread working: its glyph, its title, and what it is doing. Opens the thread. */
function WorkingRow({ c, agentRef, title, onOpen }: { c: Colors; agentRef: AgentRef; title: string; onOpen: () => void }) {
  const t = useT();
  const look = useMotionLook();
  const pulse = usePulse(agentRef.id);
  const kind = pulse?.phase === "think" || pulse?.phase === "compact" ? pulse.phase : "run";
  const doing = pulse?.tool ? t("Running {x}", { x: pulse.tool }) : pulse?.phase === "compact" ? t("Compacting context") : pulse?.phase === "think" ? t("Thinking") : t("Working");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${doing}`}
      onPress={onOpen}
      style={(s) => ({ flexDirection: "row", alignItems: "center", gap: 9, minHeight: 36, paddingHorizontal: 8, borderRadius: 10, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent" })}
    >
      <View style={{ width: 14, alignItems: "center" }}>
        <StateGlyph kind={kind} c={c} seed={agentRef.id} look={look} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
        {title}
      </Text>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {doing}
      </Text>
    </Pressable>
  );
}

/** What changed, what waits, what comes next: three lines for the thread you came back to. */
function SinceYouLooked({ c, card, onDismiss, onOpen }: { c: Colors; card: SinceCard; onDismiss: () => void; onOpen: () => void }) {
  const t = useT();
  const { cue } = card;
  const away = awayText(cue.away);
  const digits = useDigits();
  const changed = cue.changed
    ? t("{plus} lines added, {minus} removed", { plus: digits(cue.changed.add), minus: digits(cue.changed.del) })
    : cue.working
      ? t("It is still working")
      : t("It finished while you were away");
  const waits = cue.failed ? cue.failed : (cue.waits ?? t("Nothing. It can carry on."));
  const row = (icon: string, label: string, value: string, press?: () => void) => (
    <Pressable key={label} disabled={!press} accessibilityRole={press ? "button" : "text"} onPress={press} style={(s) => ({ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 5, borderRadius: 8, backgroundColor: press && (s as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent" })}>
      <Icon name={icon} size={13} color={c.foregroundMuted} />
      <Text style={{ width: 74, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text>
      <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>{value}</Text>
      {press ? <Icon name="ChevronRight" size={13} color={c.foregroundMuted} /> : null}
    </Pressable>
  );
  return (
    <View style={{ borderRadius: 14, padding: 10, gap: 2, backgroundColor: alpha(c.accent, 0.08) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 24 }}>
        <Icon name="History" size={13} color={c.accent} />
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Since you looked")}</Text>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{`· ${t(away.text, { n: away.n })}`}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("Got it")} onPress={onDismiss} hitSlop={8}>
          <Icon name="X" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
      {row("GitCompare", t("What changed"), changed, onOpen)}
      {row("Hand", t("Waits on you"), waits, onOpen)}
      {cue.next ? row("ArrowRight", t("Next"), cue.next) : null}
    </View>
  );
}

/** The island's popover: what needs you (the same cards as the inbox), what works, and what waits for review. */
function IslandPanel({ theme, layout, close }: PluginButtonContentProps) {
  const t = useT();
  const c = theme.colors;
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const client = useHost();
  const { open, refs } = useInbox();
  const { since } = useIslandState();
  const working = useAgents({ where: (a) => isListed(a) && !a.parentAgent && agentBucket(a) === "running", orderBy: byActivity });
  const load = useReviewLoad();
  const digits = useDigits();
  const time = useReviewTime();
  // Looking at the panel holds the event on show; closing it lets the clock go on.
  useEffect(() => {
    islandHold(true);
    return () => islandHold(false);
  }, []);
  const go = useCallback(
    (ref: AgentRef | undefined) => {
      if (ref) openAgentRef(ref);
      close();
    },
    [close],
  );
  const top = open.slice(0, 3);
  return (
    <View style={{ width: layout.compact ? "100%" : 392, maxWidth: "100%", maxHeight: 560 }}>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 8, gap: 6 }}>
        {since ? <SinceYouLooked c={c} card={since} onDismiss={() => setSince(null)} onOpen={() => go(since.agentRef)} /> : null}
        <Section c={c} title={t("Needs you")} count={open.length} right={<LinkButton c={c} label={t("Mission Control")} onPress={() => { openFaro("mission"); close(); }} />} />
        {top.length ? (
          top.map((item) => {
            const ref = refs.get(item.id);
            return ref ? <AnswerCard key={item.id} agentRef={ref} c={c} touch={touch} compact onOpen={(a) => go(a.ref)} /> : null;
          })
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, paddingHorizontal: 8, paddingBottom: 4, fontFamily: SANS }}>{t("Nothing needs you right now.")}</Text>
        )}
        {open.length > top.length ? (
          <Pressable accessibilityRole="button" onPress={() => { openFaro("mission"); close(); }} style={(s) => ({ height: 30, justifyContent: "center", paddingHorizontal: 8, borderRadius: 8, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent" })}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("{n} more in Mission Control", { n: open.length - top.length })}</Text>
          </Pressable>
        ) : null}
        {working.length ? (
          <>
            <Section c={c} title={t("Working")} count={working.length} />
            {working.slice(0, 3).map((ref) => (
              <WorkingRowOf key={ref.key} c={c} agentRef={ref} onOpen={() => go(ref)} />
            ))}
          </>
        ) : null}
        <View style={{ height: 1, marginVertical: 2, backgroundColor: hairline(c) }} />
        <Section
          c={c}
          title={t("To review")}
          count={load.lines}
          right={load.lines ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("lines in {n} · {time}", { n: load.threads.length === 1 ? t("1 thread") : t("{n} threads", { n: load.threads.length }), time: time(load.lines) })}</Text> : undefined}
        />
        {load.threads.length ? (
          load.threads.slice(0, 3).map((thread) => {
            const ref = load.refs.get(thread.id);
            return (
              <View key={thread.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    go(ref);
                    const workspaceId = load.workspaceIds.get(thread.id);
                    if (client && workspaceId) client.openPanel("overview", { workspaceId });
                  }}
                  style={(s) => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingHorizontal: 8, borderRadius: 10, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent" })}
                >
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
                  <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
                    {thread.title || t("Untitled")}
                  </Text>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("{n} lines", { n: digits(thread.lines) })}</Text>
                </Pressable>
                <DoneReviewing c={c} load={load} id={thread.id} title={thread.title} compact />
              </View>
            );
          })
        ) : (
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, paddingHorizontal: 8, paddingBottom: 4, fontFamily: SANS }}>{t("Nothing waits for your review.")}</Text>
        )}
      </ScrollView>
    </View>
  );
}

/** A working row that reads its own thread's title. */
function WorkingRowOf({ c, agentRef, onOpen }: { c: Colors; agentRef: AgentRef; onOpen: () => void }) {
  const t = useT();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  return <WorkingRow c={c} agentRef={agentRef} title={agent.title?.trim() || t("Untitled")} onOpen={onOpen} />;
}
