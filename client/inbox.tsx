/**
 * The inbox: everything that needs you, grouped by the decision it asks for, loudest and oldest
 * first. Process mode takes them one at a time with the keyboard or a swipe. Snoozed items wait
 * under "Coming up"; when nothing is left, "All caught up".
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, useRpc, useSettings, useWorkspaces, type AgentRef, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, PanResponder, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { faroDevice, faroSettings, snoozeAgent } from "../shared/contracts";
import { INBOX_GROUP_LABEL, levelRank, wakeLabel, type InboxGroup } from "../shared/interrupt";
import { AnswerCard } from "./answer";
import { GROUP_ORDER, nextIndex, toItems, unpack, pack, type InboxItem, type Packed, type Project } from "./attention";
import { useT } from "./i18n";
import { isMarkedRead, openFaroSettings, shareNavigation, useCoarsePointer, useReadMarks } from "./nav";
import { usePendingArchives } from "./pending";
import { useHostPatch, useRules } from "./rules";
import { say } from "./sheets";
import { R, SANS, T, ago, agentBucket, alpha, folderName, hairline, isCaptain, isListed, isUnread, type Colors, type Hover } from "./tokens";
import { Enter, Kbd, Label, Progress, Sheen, liquid, useReducedMotion } from "./ui";
import { UndoToast } from "./undo";
import { installKeys, setReviewing } from "./web";

const WEB = Platform.OS === "web";

/** Each workspace's project (by workspace key), which level rules are kept per. */
export function useProjects(): ReadonlyMap<string, Project> {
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

/** Everything the inbox lists, from one query: open items in order, and the snoozed ones. */
export function useInbox(): { open: InboxItem[]; snoozed: InboxItem[]; refs: ReadonlyMap<string, AgentRef> } {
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

/** A finished thread you haven't read: one line, opens on tap. */
function ReviewLine({ agentRef, c, onOpen }: { agentRef: AgentRef; c: Colors; onOpen: (a: PluginAgentSnapshot) => void }) {
  const t = useT();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(agent)}
      style={(s) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent" })}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
      <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: T.body, fontFamily: SANS }}>
        {agent.title?.trim() || t("Untitled")}
        <Text style={{ color: c.foregroundMuted }}>{`  ${folderName(agent.cwd)}`}</Text>
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t(ago(agent.lastActivityAt))}</Text>
    </Pressable>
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
        {ref ? <AnswerCard key={current.id} agentRef={ref} c={c} touch={touch} compact={compact} onOpen={onOpen} keys focus onAnswered={answered} /> : null}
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

  return (
    <View testID="faro-inbox" style={{ flex: 1, backgroundColor: "transparent" }}>
      <ScrollView contentContainerStyle={{ padding: pad, paddingBottom: 120, alignItems: "center" }} keyboardShouldPersistTaps="handled">
        <View style={{ width: "100%", maxWidth: 720, gap: 18 }}>
          {/* Header */}
          <Enter style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: layout.compact ? 24 : 28, fontWeight: "700", letterSpacing: -0.8, fontFamily: SANS }}>{t("Inbox")}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS }}>
                {open.length === 1 ? t("1 needs you") : open.length ? t("{n} need you", { n: open.length }) : t("Nothing needs you")}
                {snoozed.length === 1 ? ` · ${t("1 snoozed")}` : snoozed.length ? ` · ${t("{n} snoozed", { n: snoozed.length })}` : ""}
              </Text>
            </View>
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: quiet }}
              accessibilityLabel={t("Quiet")}
              onPress={toggleQuiet}
              style={(s) => ({
                height: touch ? 44 : 34,
                paddingHorizontal: touch && layout.compact ? 12 : 12,
                borderRadius: R.chip,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: quiet ? alpha(c.accent, 0.16) : alpha(c.foreground, (s as Hover).hovered ? 0.09 : 0.05),
              })}
            >
              <Icon name="Moon" size={15} color={quiet ? c.accent : c.foregroundMuted} />
              {layout.compact ? null : <Text style={{ color: quiet ? c.accent : c.foreground, fontSize: T.body, fontWeight: "500", fontFamily: SANS }}>{t("Quiet")}</Text>}
            </Pressable>
            {open.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={processing ? t("Show all") : t("Process")}
                onPress={() => setProcessing((v) => !v)}
                style={(s) => ({
                  height: touch ? 44 : 34,
                  paddingHorizontal: 14,
                  borderRadius: R.chip,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  backgroundColor: processing ? alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.06) : c.accent,
                })}
              >
                <Icon name={processing ? "List" : "Play"} size={14} color={processing ? c.foreground : c.accentForeground} />
                <Text style={{ color: processing ? c.foreground : c.accentForeground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{processing ? t("Show all") : t("Process")}</Text>
              </Pressable>
            ) : null}
          </Enter>

          {quiet ? (
            <View style={[liquid(c, "soft", 18), { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, minHeight: 36, borderRadius: R.chip, alignSelf: "flex-start" }]}>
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
              <Enter key={group} style={{ gap: 8 }}>
                <Label c={c} count={items.length}>
                  {t(INBOX_GROUP_LABEL[group])}
                </Label>
                {items.map((item) => {
                  const ref = refs.get(item.id);
                  if (!ref) return null;
                  // The top card takes the keyboard, so ⏎ answers what heads the list.
                  const keys = first && !touch;
                  first = false;
                  return <AnswerCard key={item.id} agentRef={ref} c={c} touch={touch} compact={layout.compact} onOpen={onOpen} keys={keys} />;
                })}
              </Enter>
            ))
          )}

          {!processing && review.length ? (
            <Enter style={{ gap: 4 }}>
              <Label c={c} count={review.length}>
                {t("To review")}
              </Label>
              <View style={[liquid(c, "soft", 18), { borderRadius: R.card, paddingVertical: 4 }]}>
                <Sheen c={c} inset={R.card} />
                {review.slice(0, 6).map((ref) => (
                  <ReviewLine key={ref.key} agentRef={ref} c={c} onOpen={onOpen} />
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

          {!processing ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", paddingHorizontal: 2 }}>
              <Text style={{ flex: 1, minWidth: 200, color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
                {hold ? t("Passive notices only show up here. The rest wait for your next pause, except critical ones.") : t("Passive notices only show up here.")}
              </Text>
              <Pressable accessibilityRole="link" onPress={openRules} hitSlop={8}>
                <Text style={{ color: c.accent, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{t("Rules")}</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </ScrollView>
      <UndoToast c={c} bottom={layout.compact ? 16 : 22} />
    </View>
  );
}
