/**
 * What you owe in review (8.1): the lines waiting in finished threads and the time they take, a
 * "Done reviewing" that takes a thread off the load until it changes again, the "Your queue" line
 * Mission shows, and the soft brake Home offers when you already owe a lot. Lines come from each
 * workspace's own diff stat, so nothing here runs git.
 */
import { useAgents, usePaseo, useSettings, useWorkspaces, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { faroAttention } from "../shared/attention";
import { isSettled } from "./attention";
import { useLang, useT } from "./i18n";
import {
  REVIEWED_META,
  answerMinutes,
  braking,
  caughtUp,
  dropTask,
  enqueueTask,
  groupDigits,
  linesOwed,
  loadOf,
  readReviewed,
  reviewTime,
  statKey,
  type DiffStat,
  type Load,
  type LoadThread,
  type QueuedTask,
} from "./load-state";
import { openAgentRef } from "./nav";
import { SANS, T, agentBucket, alpha, byActivity, isCaptain, isListed, type Colors, type Hover, accentInk } from "./tokens";
import { readSnooze } from "../shared/waiting";
import { offerUndo } from "./undo";
import { createFeed } from "./ui/shared-feed";

// ── The load ──────────────────────────────────────────────────────────────────────────────────

export type ReviewLoad = Load & {
  /** Each owed thread's lead agent, diff stat and workspace id, by agent id. */
  refs: ReadonlyMap<string, AgentRef>;
  stats: ReadonlyMap<string, DiffStat>;
  workspaceIds: ReadonlyMap<string, string>;
};

const NONE: ReviewLoad = { lines: 0, threads: [], refs: new Map(), stats: new Map(), workspaceIds: new Map() };

/**
 * The review queue: finished or waiting threads with changes you haven't marked reviewed. Two
 * queries read it (workspaces' diff stats, and each lead's title, time and reviewed mark, packed
 * into a key as the inbox does), so a change anywhere recomputes it once, not per row. The live
 * query behind the shared feed; readers go through useReviewLoad.
 */
function useReviewLoadSource(): ReviewLoad {
  const stats = useWorkspaces({
    where: (ws) => !ws.background && !!ws.diffStat && ws.diffStat.additions + ws.diffStat.deletions > 0,
    groupBy: (ws) => JSON.stringify([ws.ref.key, ws.diffStat!.additions, ws.diffStat!.deletions]),
  });
  const leads = useAgents({
    where: (a) => isListed(a) && !isCaptain(a) && !a.parentAgent && a.status !== "running" && a.status !== "initializing",
    orderBy: byActivity,
    groupBy: (a) => JSON.stringify([a.workspace.key, a.id, a.title, a.lastActivityAt, readReviewed(a.metadata)?.key ?? "", a.workspaceId]),
  });
  return useMemo(() => {
    const stat = new Map<string, DiffStat>();
    for (const g of stats) {
      try {
        const [key, additions, deletions] = JSON.parse(String(g.key)) as [string, number, number];
        stat.set(key, { additions, deletions });
      } catch {
        // A key this build didn't write.
      }
    }
    if (!stat.size) return NONE;
    // The latest lead of each workspace speaks for it.
    const latest = new Map<string, { id: string; title: string | null; at: string; reviewed: string; ref: AgentRef; workspaceId: string }>();
    for (const g of leads) {
      try {
        const [ws, id, title, at, reviewed, workspaceId] = JSON.parse(String(g.key)) as [string, string, string | null, string, string, string];
        const ref = g.items[0];
        const was = latest.get(ws);
        if (ref && stat.has(ws) && (!was || at > was.at)) latest.set(ws, { id, title, at, reviewed, ref, workspaceId });
      } catch {
        // A key this build didn't write.
      }
    }
    const threads: LoadThread[] = [];
    const refs = new Map<string, AgentRef>();
    const diff = new Map<string, DiffStat>();
    const wsIds = new Map<string, string>();
    for (const [ws, lead] of latest) {
      const s = stat.get(ws)!;
      const lines = linesOwed(s, lead.reviewed ? { key: lead.reviewed, at: "" } : null);
      if (lines <= 0) continue;
      threads.push({ id: lead.id, workspaceKey: ws, title: lead.title?.trim() || "", lines, since: lead.at });
      refs.set(lead.id, lead.ref);
      diff.set(lead.id, s);
      wsIds.set(lead.id, lead.workspaceId);
    }
    return { ...loadOf(threads), refs, stats: diff, workspaceIds: wsIds };
  }, [stats, leads]);
}

/** The one review-load query every surface shares; its slot is in FaroFeeds (inbox.tsx). */
export const reviewLoadFeed = createFeed("reviewLoad", useReviewLoadSource, NONE);

/** The review queue, read from the shared feed: one live query however many surfaces show it. */
export const useReviewLoad: () => ReviewLoad = reviewLoadFeed.use;

/** "~3 h" / "~25 min" as a translated line. */
export function useReviewTime(): (lines: number) => string {
  const t = useT();
  const lang = useLang();
  return useCallback(
    (lines: number) => {
      const r = reviewTime(lines);
      return t(r.text, { n: groupDigits(r.n, lang) });
    },
    [t, lang],
  );
}

/** "1,240" in the interface language. */
export function useDigits(): (n: number) => string {
  const lang = useLang();
  return useCallback((n: number) => groupDigits(n, lang), [lang]);
}

// ── Done reviewing ────────────────────────────────────────────────────────────────────────────

/**
 * "Done reviewing": takes the thread off your load at its current size. New changes change the
 * size and put it back. Undo restores it.
 */
export function useDoneReviewing() {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  return useCallback(
    (ref: AgentRef, stat: DiffStat, title: string | null) => {
      const handle = paseo.agents.ref(ref);
      handle
        .setMetadata({ [REVIEWED_META]: { key: statKey(stat), at: new Date().toISOString(), v: 1 } })
        .then(() =>
          offerUndo({
            label: "Reviewed",
            detail: title?.trim() || null,
            icon: "CircleCheck",
            revert: () => handle.setMetadata({ [REVIEWED_META]: null }),
            onError: (m) => toast.error(m),
          }),
        )
        .catch((e) => toast.error(e instanceof Error ? e.message : t("Couldn't mark it reviewed.")));
    },
    [paseo, t, toast],
  );
}

/** The "Done reviewing" button for one thread of the load. */
export function DoneReviewing({ c, load, id, title, compact = false }: { c: Colors; load: ReviewLoad; id: string; title: string | null; compact?: boolean }) {
  const t = useT();
  const done = useDoneReviewing();
  const ref = load.refs.get(id);
  const stat = load.stats.get(id);
  if (!ref || !stat) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Done reviewing")}
      onPress={() => done(ref, stat, title)}
      hitSlop={6}
      style={(s) => ({ height: compact ? 26 : 28, paddingHorizontal: 10, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.06) })}
    >
      <Icon name="Check" size={12} color={c.foreground} />
      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Done reviewing")}</Text>
    </Pressable>
  );
}

// ── Your queue (Mission's header) ─────────────────────────────────────────────────────────────

/**
 * "Your queue · 3 to answer ~5 min · 1,240 lines to review ~3 h". The review part opens the oldest
 * thread first. Drop it under Mission's header.
 */
export function YourQueue({ c }: { c: Colors }) {
  const t = useT();
  const asking = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs" && !readSnooze(a.metadata) && !isSettled(a) }).length;
  const load = useReviewLoad();
  const digits = useDigits();
  const time = useReviewTime();
  const first = load.threads[0];
  const ink = c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
      <Icon name="Inbox" size={13} color={ink} />
      <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Your queue")}</Text>
      <Text style={{ color: ink, fontSize: 12.5, fontFamily: SANS }}>
        {asking ? t("{n} to answer ~{m} min", { n: asking, m: answerMinutes(asking) }) : t("nothing to answer")}
      </Text>
      <Text style={{ color: ink, fontSize: 12.5, fontFamily: SANS }}>·</Text>
      {first ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={t("Open the oldest thread to review")}
          onPress={() => {
            const ref = load.refs.get(first.id);
            if (ref) openAgentRef(ref);
          }}
        >
          <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{t("{lines} lines to review {time}", { lines: digits(load.lines), time: time(load.lines) })}</Text>
        </Pressable>
      ) : (
        <Text style={{ color: c.statusSuccess, fontSize: 12.5, fontFamily: SANS }}>{t("Nothing to review")}</Text>
      )}
    </View>
  );
}

// ── The soft brake on Home (8.1b) ─────────────────────────────────────────────────────────────

export type ReviewBrake = {
  load: ReviewLoad;
  threshold: number;
  /** "Queue this one" is on. */
  queueOn: boolean;
  setQueueOn(on: boolean): void;
  /** Holds back the task being sent: true when it was queued instead of started. Home asks this before it sends. */
  shouldQueue(): boolean;
  queue: readonly QueuedTask[];
  enqueue(task: { text: string; setup?: Record<string, unknown> }): void;
  drop(id: string): void;
};

/**
 * The brake's state for Home: how many lines you owe, whether "Queue this one" is on, and the tasks
 * waiting (kept on this device with Home's setup, so an Arena or a Council starts as it was set).
 */
export function useReviewBrake(): ReviewBrake {
  const settings = useSettings(faroAttention);
  const load = useReviewLoad();
  const [queueOn, setQueueOn] = useState(false);
  const values = settings.status === "ready" ? settings.values : null;
  const threshold = values?.brake ?? 600;
  const queue = values?.queue ?? [];
  const latest = useRef({ settings, queueOn, load, threshold });
  latest.current = { settings, queueOn, load, threshold };
  const save = useCallback((next: QueuedTask[]) => {
    const s = latest.current.settings;
    if (s.status !== "ready") return;
    void s.save({ ...s.values, queue: next as never }, s.revision).catch(() => undefined);
  }, []);
  return useMemo<ReviewBrake>(
    () => ({
      load,
      threshold,
      queueOn,
      setQueueOn,
      shouldQueue: () => latest.current.queueOn && latest.current.threshold > 0 && latest.current.load.lines >= latest.current.threshold,
      queue,
      enqueue: ({ text, setup }) => {
        const task: QueuedTask = { id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text, at: new Date().toISOString(), ...(setup ? { setup } : {}) };
        save(enqueueTask(latest.current.settings.status === "ready" ? (latest.current.settings.values.queue as QueuedTask[]) : [], task));
      },
      drop: (id) => save(dropTask(latest.current.settings.status === "ready" ? (latest.current.settings.values.queue as QueuedTask[]) : [], id)),
    }),
    [load, threshold, queueOn, queue, save],
  );
}

/**
 * Under Home's composer: when you owe at least the threshold and have something typed, a gentle
 * "start now, or queue it until you've caught up?" with a "Queue this one" toggle; and the tasks
 * already waiting, each with Start now and Drop. Hidden otherwise, and it takes no room then.
 */
export function ReviewBrake({ c, brake, typed, onStart }: { c: Colors; brake: ReviewBrake; typed: boolean; onStart: (task: QueuedTask) => void }) {
  const t = useT();
  const digits = useDigits();
  const time = useReviewTime();
  const { load, threshold, queueOn, queue } = brake;
  const ask = braking({ lines: load.lines, threshold, typed, queueOn });
  if (!ask && !queue.length) return null;
  const ready = caughtUp(load.lines, threshold) || threshold === 0;
  const k = load.threads.length;
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
      {ask ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 14, backgroundColor: alpha(c.statusWarning, 0.1) }}>
          <Icon name="Layers" size={15} color={c.statusWarning} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
            {t("You have {lines} lines in {k} to review ({time}). Start this now, or queue it until you've caught up?", {
              lines: digits(load.lines),
              k: k === 1 ? t("1 thread") : t("{n} threads", { n: k }),
              time: time(load.lines),
            })}
          </Text>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: queueOn }} aria-checked={queueOn}
            accessibilityLabel={t("Queue this one")}
            onPress={() => brake.setQueueOn(!queueOn)}
            hitSlop={6}
            style={(s) => ({ height: 28, paddingHorizontal: 10, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: queueOn ? alpha(c.accent, 0.16) : alpha(c.foreground, (s as Hover).hovered ? 0.1 : 0.06) })}
          >
            <Icon name={queueOn ? "SquareCheck" : "Square"} size={13} color={queueOn ? c.accent : c.foreground} />
            <Text style={{ color: queueOn ? c.accent : c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Queue this one")}</Text>
          </Pressable>
        </View>
      ) : null}
      {queue.map((task) => (
        <View key={task.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingHorizontal: 12, borderRadius: 12, backgroundColor: alpha(c.foreground, 0.05) }}>
          <Icon name="Hourglass" size={13} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, fontFamily: SANS }}>
            {task.text.split("\n")[0]!.slice(0, 80)}
          </Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {ready ? t("ready to start") : t("waits until you're under {n} lines", { n: digits(threshold) })}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("Start now")} onPress={() => { brake.drop(task.id); onStart(task); }} hitSlop={6}>
            <Text style={{ color: accentInk(c), fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Start now")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("Drop it")} onPress={() => brake.drop(task.id)} hitSlop={6}>
            <Icon name="X" size={14} color={c.foregroundMuted} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}

/** Always mounted: once you've caught up, queued tasks get one gentle offer, not a stream of them. */
export function useCaughtUpNotice(): void {
  const t = useT();
  const toast = useToast();
  const settings = useSettings(faroAttention);
  const load = useReviewLoad();
  const asked = useRef(0);
  const n = settings.status === "ready" ? settings.values.queue.length : 0;
  const threshold = settings.status === "ready" ? settings.values.brake : 600;
  const ready = n > 0 && caughtUp(load.lines, threshold);
  useEffect(() => {
    if (!ready) {
      asked.current = 0;
      return;
    }
    if (asked.current === n) return;
    asked.current = n;
    toast.show(n === 1 ? t("You're caught up on review. 1 queued task waits in Home.") : t("You're caught up on review. {n} queued tasks wait in Home.", { n }), { durationMs: 8_000 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, n]);
}
