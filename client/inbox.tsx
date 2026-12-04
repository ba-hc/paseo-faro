/**
 * The inbox: everything that needs you, grouped by the decision it asks for, loudest and oldest
 * first. Process mode takes them one at a time with the keyboard or a swipe. Snoozed items wait
 * under "Coming up"; when nothing is left, "All caught up".
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspaces, type AgentRef, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { faroDevice, faroSettings, snoozeAgent } from "../shared/contracts";
import { INBOX_GROUP_LABEL, levelRank, wakeLabel, type InboxGroup } from "../shared/interrupt";
import { AnswerCard } from "./answer";
import { GROUP_ORDER, SETTLED_META, nextIndex, settledValue, toItems, unpack, pack, type InboxItem, type Packed, type Project } from "./attention";
import { useT } from "./i18n";
import { DoneReviewing, reviewLoadFeed, useDigits, useReviewLoad, useReviewTime, type ReviewLoad } from "./load";
import { isMarkedRead, markAgentsRead, openFaroSettings, shareNavigation, useCoarsePointer, useReadMarks } from "./nav";
import { usePendingArchives } from "./pending";
import { useHostPatch, useRules } from "./rules";
import { say } from "./sheets";
import { R, SANS, T, ago, agentBucket, alpha, folderName, hairline, isCaptain, isListed, isUnread, type Colors, type Hover } from "./tokens";
import { Button, Enter, Kbd, Label, Progress, Sheen, liquid, raised, useReducedMotion } from "./ui";
import { UndoToast, offerUndo, useAnswered } from "./undo";
import { installKeys, setReviewing } from "./web";
import { createFeed } from "./ui/shared-feed";

const WEB = Platform.OS === "web";

/** Each workspace's project (by workspace key), which level rules are kept per. The live query behind the shared feed. */
function useProjectsSource(): ReadonlyMap<string, Project> {
  const wsGroups = useWorkspaces({ groupBy: (ws) => JSON.stringify([ws.projectId, ws.projectDisplayName]) });
  return useMemo(() => {
    const map = new Map<string, Project>();
    for (const g of wsGroups) {
      try {
        const [id, name] = JSON.parse(g.key) as [string, string];
        for (const ref of g.items) map.set(ref.key, { id, name });
      } catch {
        // A key this build didn't write.
      }
    }
    return map;
  }, [wsGroups]);
}

export type InboxFeed = { open: InboxItem[]; snoozed: InboxItem[]; refs: ReadonlyMap<string, AgentRef> };

const NO_PROJECTS: ReadonlyMap<string, Project> = new Map();
const EMPTY_INBOX: InboxFeed = { open: [], snoozed: [], refs: new Map() };

const projectsFeed = createFeed("projects", useProjectsSource, NO_PROJECTS);

/** Each workspace's project (by workspace key), from the one shared query (see FaroFeeds). */
export const useProjects: () => ReadonlyMap<string, Project> = projectsFeed.use;

/** Everything the inbox lists, from one query: open items in order, and the snoozed ones. The live query behind the shared feed. */
function useInboxSource(): InboxFeed {
  const hidden = usePendingArchives();
  const groups = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs", groupBy: (a) => pack(a, a.workspace.key) });
  const rules = useRules();
  const projects = useProjects();
  return useMemo(() => {
    const refs = new Map<string, AgentRef>();
    const packed: Packed[] = [];
    for (const g of groups) {
      const p = unpack(g.key);
      const ref = g.items[0];
      if (!p || !ref || hidden.has(p.id)) continue;
      refs.set(p.id, ref);
      packed.push(p);
    }
    const { open, snoozed } = toItems(packed, projects, rules.levelRules, rules.levelDefaults);
    return { open, snoozed, refs };
  }, [groups, projects, rules.levelRules, rules.levelDefaults, hidden]);
}

const inboxFeed = createFeed("inbox", useInboxSource, EMPTY_INBOX);

/** Everything the inbox lists, read from the one shared query every surface uses (see FaroFeeds). */
export const useInbox: () => InboxFeed = inboxFeed.use;

/**
 * The slots behind useInbox, useProjects and useReviewLoad. Mount it wherever a reader may be on
 * screen without Home's sidebar row (which always carries one); only the first slot of each feed
 * runs its query, so extra copies cost a registration, not a subscription.
 */
export function FaroFeeds(): ReactElement {
  return createElement(Fragment, null, createElement(projectsFeed.Slot), createElement(inboxFeed.Slot), createElement(reviewLoadFeed.Slot));
}

/** For tests: how many slots wait on each feed and how often each published. */
export const feedStats = () => ({ inbox: inboxFeed.peek(), projects: projectsFeed.peek(), reviewLoad: reviewLoadFeed.peek() });

function CaughtUp({ c, working, onDone }: { c: Colors; working: number; onDone?: () => void }) {
  const t = useT();
  return (
    <Enter style={{ alignItems: "center", gap: 10, paddingVertical: 48 }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.statusSuccess, 0.14) }}>
        <Icon name="Check" size={26} color={c.statusSuccess} />
      </View>
      <Text style={{ color: c.foreground, fontSize: 19, fontWeight: "600", letterSpacing: -0.3, fontFamily: SANS }}>{t("All caught up")}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: T.body, textAlign: "center", fontFamily: SANS }}>
        {working === 1 ? t("Nothing needs you. 1 thread is working.") : working > 1 ? t("Nothing needs you. {n} threads are working.", { n: working }) : t("Nothing needs you.")}
      </Text>
      {onDone ? (
        <Pressable accessibilityRole="button" onPress={onDone} style={(s) => ({ marginTop: 6, height: 36, paddingHorizontal: 18, borderRadius: R.chip, justifyContent: "center", backgroundColor: alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.06) })}>
          <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{t("Done")}</Text>
        </Pressable>
      ) : null}
    </Enter>
  );
}

/** A finished thread you haven't read: one line with the lines it owes, opens on tap; Done reviewing takes it off. */
function ReviewLine({ agentRef, c, onOpen, load }: { agentRef: AgentRef; c: Colors; onOpen: (a: PluginAgentSnapshot) => void; load: ReviewLoad }) {
  const t = useT();
  const digits = useDigits();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const owed = load.threads.find((x) => x.id === agentRef.id)?.lines ?? 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: owed ? 6 : 0 }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(agent)}
        style={(s) => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent" })}
      >
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
        <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: T.body, fontFamily: SANS }}>
          {agent.title?.trim() || t("Untitled")}
          <Text style={{ color: c.foregroundMuted }}>{`  ${folderName(agent.cwd)}`}</Text>
        </Text>
        {owed ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("{n} lines", { n: digits(owed) })}</Text> : null}
        <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t(ago(agent.lastActivityAt))}</Text>
      </Pressable>
      {owed ? <DoneReviewing c={c} load={load} id={agentRef.id} title={agent.title} compact /> : null}
    </View>
  );
}

/**
 * Under a card: "Settle" (dealt with elsewhere: off the list, counted as read) and "Ignore until it
 * changes" (stop telling me; it comes back when it asks again, fails or starts something new). Both
 * wait out the same five seconds as an answer, with an Undo.
 */
function Triage({ c, agentRef, touch, onAnswered }: { c: Colors; agentRef: AgentRef; touch: boolean; onAnswered?: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const answered = useAnswered();
  const agent = useAgent(agentRef);
  if (!agent || answered.has(agent.id)) return null;
  const title = agent.title?.trim() || t("Untitled");
  const act = (kind: "settle" | "ignore") => {
    const mark = settledValue(kind, agent);
    const handle = paseo.agents.ref(agentRef);
    offerUndo({
      label: kind === "settle" ? "Settled" : "Ignoring until it changes",
      detail: title.length > 40 ? `${title.slice(0, 39)}…` : title,
      icon: kind === "settle" ? "CircleCheck" : "EyeOff",
      hide: [agent.id],
      run: async () => {
        await handle.setMetadata({ [SETTLED_META]: mark });
        if (kind === "settle") markAgentsRead([{ id: agent.id, lastActivityAt: agent.lastActivityAt }]);
      },
      onError: (m) => toast.error(m),
    });
    // Settle and Ignore take the card out of Process like an answer does: count it as handled.
    onAnswered?.();
  };
  const button = (kind: "settle" | "ignore", icon: string, label: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => act(kind)}
      hitSlop={6}
      style={(s) => ({ height: touch ? 36 : 26, paddingHorizontal: 9, borderRadius: R.chip, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent" })}
    >
      <Icon name={icon} size={13} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2, marginTop: -2 }}>
      {button("settle", "CircleCheck", t("Settle"))}
      {button("ignore", "EyeOff", t("Ignore until it changes"))}
    </View>
  );
}

/** A snoozed item under "Coming up": when it comes back, and a way to bring it back now. */
function ComingUpLine({ item, c, touch }: { item: InboxItem; c: Colors; touch: boolean }) {
  const t = useT();
  const toast = useToast();
  const snooze = useRpc(snoozeAgent);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: touch ? 46 : 40, paddingHorizontal: 10 }}>
      <Icon name="Clock" size={14} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.body, fontFamily: SANS }}>
          {item.title?.trim() || t("Untitled")}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>
          {[item.project?.name, item.snooze ? say(t, wakeLabel(item.snooze)) : null].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Bring it back now")}
        onPress={() => void snooze({ agentId: item.id, wake: null }).catch((e) => toast.error(e instanceof Error ? e.message : String(e)))}
        hitSlop={6}
        style={(s) => ({ height: touch ? 40 : 28, paddingHorizontal: 10, borderRadius: R.chip, justifyContent: "center", backgroundColor: alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.05) })}
      >
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{t("Now")}</Text>
      </Pressable>
    </View>
  );
}

/** One at a time: "2 of 5", a progress bar, the card, Back and Skip. Keys J/K or arrows; swipe on touch. */
function Process({
  items,
  refs,
  c,
  touch,
  compact,
  working,
  onOpen,
  onExit,
}: {
  items: readonly InboxItem[];
  refs: ReadonlyMap<string, AgentRef>;
  c: Colors;
  touch: boolean;
  compact: boolean;
  working: number;
  onOpen: (a: PluginAgentSnapshot) => void;
  onExit: () => void;
}) {
  const t = useT();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [handled, setHandled] = useState(0);
  const dir = useRef<1 | -1>(1);
  const slide = useRef(new Animated.Value(0)).current;
  const at = Math.min(index, Math.max(0, items.length - 1));
  const current = items[at] ?? null;
  const total = handled + items.length;

  // Working through the inbox counts as busy: notices that can wait hold until you stop.
  useEffect(() => {
    setReviewing(true);
    return () => setReviewing(false);
  }, []);

  useEffect(() => {
    if (!current) return;
    slide.setValue(reduced ? 0 : dir.current * 28);
    Animated.timing(slide, { toValue: 0, duration: reduced ? 0 : 240, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: !WEB }).start();
  }, [current?.id, reduced, slide]);

  const step = useCallback(
    (s: 1 | -1) => {
      dir.current = s;
      setIndex((i) => nextIndex(Math.min(i, Math.max(0, items.length - 1)), items.length, s));
    },
    [items.length],
  );
  const answered = useCallback(() => {
    // The answered card leaves the list; the next one slides into the same place.
    dir.current = 1;
    setHandled((n) => n + 1);
  }, []);

  useEffect(
    () =>
      installKeys((k) => {
        if (k.typing || k.dialog || k.mod || k.alt) return false;
        if (k.key === "j" || k.key === "J" || k.key === "ArrowRight" || k.key === "ArrowDown") {
          step(1);
          return true;
        }
        if (k.key === "k" || k.key === "K" || k.key === "ArrowLeft" || k.key === "ArrowUp") {
          step(-1);
          return true;
        }
        if (k.key === "Escape") {
          onExit();
          return true;
        }
        return false;
      }),
    [step, onExit],
  );

  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => touch && Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
        onPanResponderMove: (_e, g) => slide.setValue(g.dx * 0.5),
        onPanResponderRelease: (_e, g) => {
          if (g.dx < -70) step(1);
          else if (g.dx > 70) step(-1);
          Animated.spring(slide, { toValue: 0, useNativeDriver: !WEB, speed: 18, bounciness: 4 }).start();
        },
        onPanResponderTerminate: () => Animated.spring(slide, { toValue: 0, useNativeDriver: !WEB }).start(),
      }),
    [touch, step, slide],
  );

  if (!current) return <CaughtUp c={c} working={working} onDone={onExit} />;
  const ref = refs.get(current.id);
  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>
            {t("{n} of {total}", { n: handled + at + 1, total })}
          </Text>
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t(INBOX_GROUP_LABEL[current.group])}</Text>
        </View>
        <Progress c={c} value={total ? handled / total : 0} />
      </View>
      <Animated.View {...swipe.panHandlers} style={{ transform: [{ translateX: slide }] }}>
        {ref ? (
          <View key={current.id} style={{ gap: 6 }}>
            <AnswerCard agentRef={ref} c={c} touch={touch} compact={compact} onOpen={onOpen} keys focus onAnswered={answered} />
            <Triage c={c} agentRef={ref} touch={touch} onAnswered={answered} />
          </View>
        ) : null}
      </Animated.View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Back")}
          disabled={at === 0}
          onPress={() => step(-1)}
          style={(s) => ({ height: touch ? 44 : 32, paddingHorizontal: 12, borderRadius: R.control, flexDirection: "row", alignItems: "center", gap: 6, opacity: at === 0 ? 0.35 : 1, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent" })}
        >
          <Icon name="ChevronLeft" size={15} color={c.foreground} />
          <Text style={{ color: c.foreground, fontSize: T.body, fontFamily: SANS }}>{t("Back")}</Text>
          {WEB && !touch ? <Kbd c={c}>K</Kbd> : null}
        </Pressable>
        <View style={{ flex: 1 }} />
        {WEB && !touch ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("⏎ answer · D deny · S snooze · R reply · O open · Esc done")}</Text>
        ) : null}
        <View style={{ flex: 1 }} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Skip")}
          disabled={at >= items.length - 1}
          onPress={() => step(1)}
          style={(s) => ({ height: touch ? 44 : 32, paddingHorizontal: 12, borderRadius: R.control, flexDirection: "row", alignItems: "center", gap: 6, opacity: at >= items.length - 1 ? 0.35 : 1, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent" })}
        >
          {WEB && !touch ? <Kbd c={c}>J</Kbd> : null}
          <Text style={{ color: c.foreground, fontSize: T.body, fontFamily: SANS }}>{t("Skip")}</Text>
          <Icon name="ChevronRight" size={15} color={c.foreground} />
        </Pressable>
      </View>
    </View>
  );
}

export function InboxScreen({ theme, layout, navigation, params, host }: PluginScreenProps) {
  const t = useT();
  const c = theme.colors;
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  useReadMarks();
  const coarse = useCoarsePointer();
  const touch = layout.compact || coarse;
  const settings = useSettings(faroSettings);
  const device = useSettings(faroDevice);
  const patch = useHostPatch();
  const toast = useToast();
  const quiet = settings.status === "ready" ? settings.values.quiet : false;
  const hold = settings.status === "ready" ? settings.values.holdWhileBusy : true;
  const { open, snoozed, refs } = useInbox();
  const load = useReviewLoad();
  const digits = useDigits();
  const reviewTime = useReviewTime();
  const review = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && isUnread(a) && !isMarkedRead(a), orderBy: ["lastActivityAt", "desc"] });
  const working = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  const [processing, setProcessing] = useState(params.process === "1");
  useEffect(() => {
    if (params.process === "1") setProcessing(true);
  }, [params.process, params.n]);

  const onOpen = useCallback(
    (a: PluginAgentSnapshot) => {
      if (navigation) navigation.openAgent({ agentId: a.id, serverId: a.hostId });
    },
    [navigation],
  );
  const toggleQuiet = () => void patch(() => ({ quiet: !quiet })).catch((e) => toast.error(e instanceof Error ? e.message : String(e)));
  const openRules = () => {
    if (device.status === "ready" && device.values.settingsTab !== "agents") void device.save({ ...device.values, settingsTab: "agents" }, device.revision).catch(() => undefined);
    openFaroSettings();
  };

  const groups = useMemo(() => {
    const by = new Map<InboxGroup, InboxItem[]>();
    for (const item of open) by.set(item.group, [...(by.get(item.group) ?? []), item]);
    return GROUP_ORDER.filter((g) => by.has(g)).map((g) => ({ group: g, items: by.get(g)! }));
  }, [open]);
  const held = open.filter((i) => levelRank(i.level) < 2).length;
  const pad = layout.compact ? 16 : 28;
  let first = true;

  // As the prototype: a sheet in the middle of the page, its header and foot fixed and the groups
  // scrolling between them. On a phone the sheet is the whole screen.
  const sheet = !layout.compact;
  const needLine = open.length === 1 ? t("1 needs you") : open.length ? t("{n} need you", { n: open.length }) : t("Nothing needs you");
  const subtitle = [
    needLine,
    snoozed.length === 1 ? t("1 snoozed") : snoozed.length ? t("{n} snoozed", { n: snoozed.length }) : null,
    load.lines ? t("{lines} lines to review", { lines: digits(load.lines) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View testID="faro-inbox" style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", paddingHorizontal: sheet ? 28 : 0, paddingTop: sheet ? 52 : 0, paddingBottom: sheet ? 40 : 0 }}>
      <FaroFeeds />
      <Enter
        style={{
          width: "100%",
          maxWidth: sheet ? 620 : undefined,
          maxHeight: "100%",
          flexShrink: 1,
          ...(sheet ? { ...raised(c), borderRadius: 18, overflow: "hidden" } : { flex: 1 }),
        }}
      >
        {/* Header: the title and what waits, then Quiet, Process. */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: sheet ? 16 : pad, paddingBottom: 10, paddingHorizontal: sheet ? 20 : pad }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: sheet ? 17 : 24, fontWeight: "600", letterSpacing: sheet ? -0.3 : -0.7, fontFamily: SANS }}>{t("Inbox")}</Text>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
              {subtitle}
            </Text>
          </View>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: quiet }} aria-checked={quiet}
            accessibilityLabel={t("Quiet")}
            onPress={toggleQuiet}
            style={(st) => ({
              width: touch ? 44 : 30,
              height: touch ? 44 : 30,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: quiet ? alpha(c.accent, 0.16) : (st as Hover).hovered ? alpha(c.foreground, 0.08) : "transparent",
            })}
          >
            <Icon name="Moon" size={16} color={quiet ? c.accent : c.foregroundMuted} />
          </Pressable>
          {open.length ? (
            <Button c={c} size="sm" variant={processing ? "secondary" : "primary"} icon={processing ? "List" : "Play"} label={processing ? t("Show all") : t("Process")} onPress={() => setProcessing((v) => !v)} />
          ) : null}
        </View>

        <ScrollView style={{ flexGrow: sheet ? 0 : 1, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: sheet ? 14 : pad, paddingTop: 2, paddingBottom: sheet ? 16 : 120, gap: 16 }} keyboardShouldPersistTaps="handled">
          {quiet ? (
            <View style={[liquid(c, "soft", 18), { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, minHeight: 34, borderRadius: R.chip, alignSelf: "flex-start" }]}>
              <Icon name="Moon" size={13} color={c.accent} />
              <Text style={{ color: c.foreground, fontSize: T.small, fontFamily: SANS }}>
                {held === 1 ? t("Quiet · 1 waits in the inbox") : held ? t("Quiet · {n} wait in the inbox", { n: held }) : t("Quiet · only urgent and critical break through")}
              </Text>
            </View>
          ) : null}

          {processing ? (
            <Process items={open} refs={refs} c={c} touch={touch} compact={layout.compact} working={working} onOpen={onOpen} onExit={() => setProcessing(false)} />
          ) : open.length === 0 ? (
            <CaughtUp c={c} working={working} />
          ) : (
            groups.map(({ group, items }) => (
              // Answer one and the cards under it glide up into its place.
              <Enter key={group} flip style={{ gap: 8 }}>
                <Label c={c} count={items.length}>
                  {t(INBOX_GROUP_LABEL[group])}
                </Label>
                {items.map((item) => {
                  const ref = refs.get(item.id);
                  if (!ref) return null;
                  // The top card takes the keyboard, so ⏎ answers what heads the list.
                  const keys = first && !touch;
                  first = false;
                  return (
                    <View key={item.id} style={{ gap: 6 }}>
                      <AnswerCard agentRef={ref} c={c} touch={touch} compact={layout.compact} onOpen={onOpen} keys={keys} />
                      <Triage c={c} agentRef={ref} touch={touch} />
                    </View>
                  );
                })}
              </Enter>
            ))
          )}

          {!processing && review.length ? (
            <Enter style={{ gap: 4 }}>
              <Label
                c={c}
                count={review.length}
                trailing={load.lines ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("{lines} lines · {time}", { lines: digits(load.lines), time: reviewTime(load.lines) })}</Text> : undefined}
              >
                {t("To review")}
              </Label>
              <View style={[liquid(c, "soft", 18), { borderRadius: R.card, paddingVertical: 4 }]}>
                <Sheen c={c} inset={R.card} />
                {review.slice(0, 6).map((ref) => (
                  <ReviewLine key={ref.key} agentRef={ref} c={c} onOpen={onOpen} load={load} />
                ))}
              </View>
            </Enter>
          ) : null}

          {!processing && snoozed.length ? (
            <Enter style={{ gap: 4 }}>
              <Label c={c} count={snoozed.length}>
                {t("Coming up")}
              </Label>
              <View style={[liquid(c, "soft", 18), { borderRadius: R.card, paddingVertical: 4 }]}>
                <Sheen c={c} inset={R.card} />
                {snoozed.map((item, i) => (
                  <View key={item.id} style={i ? { borderTopWidth: 1, borderTopColor: hairline(c) } : undefined}>
                    <ComingUpLine item={item} c={c} touch={touch} />
                  </View>
                ))}
              </View>
            </Enter>
          ) : null}
        </ScrollView>

        {/* Foot: when the rest arrives, and the rules that decide it. */}
        {!processing ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: sheet ? 20 : pad, paddingVertical: 11, borderTopWidth: 1, borderTopColor: hairline(c) }}>
            <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
              {quiet
                ? t("Quiet is on: only urgent and critical break through.")
                : hold
                  ? t("Passive notices only show up here. The rest wait for your next pause, except critical ones.")
                  : t("Passive notices only show up here.")}
            </Text>
            <Button c={c} size="xs" variant="ghost" label={t("Rules")} onPress={openRules} />
          </View>
        ) : null}
      </Enter>
      <UndoToast c={c} bottom={layout.compact ? 16 : 22} />
    </View>
  );
}
