/**
 * Named undo for what you answer from a card: the answer waits a few seconds before it goes out,
 * the card leaves at once, and "Undo allow" (or ⌘Z / Ctrl+Z) takes it back. The clock stops while
 * you hover, touch or focus the toast. It keeps running in a hidden window: an agent you answered
 * shouldn't wait for you to come back to that tab. One at a time: answering
 * the next card sends the one before, so working through the inbox never stacks up.
 */
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { undoVerb } from "../shared/interrupt";
import { useT } from "./i18n";
import { setPendingArchives } from "./pending";
import { R, SANS, T, alpha, type Colors, type Hover } from "./tokens";
import { Kbd, Sheen, liquid } from "./ui";
import { installKeys, isMacKeys } from "./web";

export const UNDO_MS = 5_000;
const WEB = Platform.OS === "web";

export type UndoJob = {
  /** What happened, in English (translated when drawn): "Allowed once", "Snoozed". */
  label: string;
  /** What it was about, drawn after the label as is (an agent's title, a command). */
  detail?: string | null;
  icon?: string;
  /** Agents whose cards hide while it waits. */
  hide?: readonly string[];
  /** Sends it. Runs once the window is over (or at once when the next answer comes). */
  run?: () => Promise<void>;
  /** Already done (a snooze, a rule): Undo reverses it instead. */
  revert?: () => Promise<void>;
  /** Shown if `run` or `revert` fails. */
  onError?: (message: string) => void;
};

type Live = UndoJob & { id: number; left: number; resumedAt: number | null };
type Store = { job: Live | null; timer: ReturnType<typeof setTimeout> | null; holds: Set<string>; listeners: Set<() => void>; hidden: Set<string>; seq: number };

const store: Store = { job: null, timer: null, holds: new Set(), listeners: new Set(), hidden: new Set(), seq: 0 };
const OWNER = `undo:${Math.random().toString(36).slice(2)}`;

function emit(): void {
  setPendingArchives(OWNER, store.hidden);
  for (const l of store.listeners) l();
}

function clearTimer(): void {
  if (store.timer) clearTimeout(store.timer);
  store.timer = null;
}

function arm(): void {
  clearTimer();
  const job = store.job;
  if (!job) return;
  if (store.holds.size) {
    if (job.resumedAt !== null) job.left = Math.max(0, job.left - (Date.now() - job.resumedAt));
    job.resumedAt = null;
    return;
  }
  job.resumedAt ??= Date.now();
  const due = job.left - (Date.now() - job.resumedAt);
  store.timer = setTimeout(() => void commit(job.id), Math.max(0, due));
}

/** Unhides a job's cards a moment after it lands, so they don't flash back before the mark clears. */
function release(ids: readonly string[] | undefined, delay: number): void {
  if (!ids?.length) return;
  setTimeout(() => {
    for (const id of ids) store.hidden.delete(id);
    emit();
  }, delay);
}

async function commit(id: number): Promise<void> {
  const job = store.job;
  if (!job || job.id !== id) return;
  clearTimer();
  store.job = null;
  emit();
  if (!job.run) return release(job.hide, 0);
  try {
    await job.run();
    release(job.hide, 2_000);
  } catch (e) {
    release(job.hide, 0);
    job.onError?.(e instanceof Error ? e.message : String(e));
  }
}

/** Offers an undo. The one before it goes out now. */
export function offerUndo(job: UndoJob): void {
  if (store.job) void commit(store.job.id);
  for (const id of job.hide ?? []) store.hidden.add(id);
  store.job = { ...job, id: ++store.seq, left: UNDO_MS, resumedAt: null };
  arm();
  emit();
}

/** Takes back the waiting job: unsent, or reverted. */
export function undoNow(): void {
  const job = store.job;
  if (!job) return;
  clearTimer();
  store.job = null;
  for (const id of job.hide ?? []) store.hidden.delete(id);
  emit();
  if (job.revert) void job.revert().catch((e) => job.onError?.(e instanceof Error ? e.message : String(e)));
}

/** Sends the waiting job now (leaving a screen, say). */
export function flushUndo(): void {
  if (store.job) void commit(store.job.id);
}

/** Holds the clock while `reason` is on (hover, touch, focus). */
export function holdUndo(reason: string, on: boolean): void {
  const had = store.holds.size;
  if (on) store.holds.add(reason);
  else store.holds.delete(reason);
  if (!!had !== !!store.holds.size) {
    arm();
    emit();
  }
}

const subscribe = (l: () => void) => {
  store.listeners.add(l);
  return () => {
    store.listeners.delete(l);
  };
};

type View_ = { job: Live | null; paused: boolean; hidden: ReadonlySet<string> };
let snapshot: View_ = { job: null, paused: false, hidden: new Set() };
const read = (): View_ => {
  const paused = store.holds.size > 0;
  if (snapshot.job !== store.job || snapshot.paused !== paused || snapshot.hidden.size !== store.hidden.size || [...store.hidden].some((id) => !snapshot.hidden.has(id))) {
    snapshot = { job: store.job, paused, hidden: new Set(store.hidden) };
  }
  return snapshot;
};

export function useUndo(): View_ {
  return useSyncExternalStore(subscribe, read, read);
}

/** Cards answered and still inside their undo window: lists leave them out. */
export function useAnswered(): ReadonlySet<string> {
  return useUndo().hidden;
}

/** The line along the toast's bottom that runs out with the window, and stops while it's held. */
function Countdown({ c, job, paused }: { c: Colors; job: Live; paused: boolean }) {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const left = job.resumedAt === null ? job.left : Math.max(0, job.left - (Date.now() - job.resumedAt));
    v.setValue(left / UNDO_MS);
    if (paused) return;
    const anim = Animated.timing(v, { toValue: 0, duration: left, easing: Easing.linear, useNativeDriver: !WEB });
    anim.start();
    return () => anim.stop();
  }, [job, paused, v]);
  const line = { position: "absolute", left: R.float, right: R.float, bottom: 0, height: 2, borderRadius: 1, backgroundColor: alpha(c.accent, paused ? 0.3 : 0.6), transformOrigin: "left" } as const;
  return <Animated.View pointerEvents="none" style={[line as ViewStyle, { transform: [{ scaleX: v }] }]} />;
}

/**
 * The toast: what was done, "Undo allow", and the countdown. Mount it once per screen that answers
 * (the inbox, Mission Control); it also takes ⌘Z / Ctrl+Z while a job waits.
 */
export function UndoToast({ c, bottom = 20 }: { c: Colors; bottom?: number }) {
  const t = useT();
  const toast = useToast();
  const { job, paused } = useUndo();
  // Errors from a job that finished after its card left show here.
  const errRef = useRef(toast.error);
  errRef.current = toast.error;
  useEffect(() => {
    if (!job) return;
    return installKeys((k) => {
      if (!k.mod || k.shift || k.alt || k.typing || k.dialog || (k.key !== "z" && k.key !== "Z")) return false;
      undoNow();
      return true;
    });
  }, [job?.id]);
  // Leaving the screen sends what waits rather than dropping it.
  useEffect(() => () => flushUndo(), []);
  useEffect(() => () => holdUndo("hover", false), []);
  if (!job) return null;
  const verb = t(undoVerb(job.label));
  const label = t(job.label);
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom, alignItems: "center", paddingHorizontal: 16 }}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLabel={job.detail ? `${label}: ${job.detail}` : label}
        onHoverIn={() => holdUndo("hover", true)}
        onHoverOut={() => holdUndo("hover", false)}
        onPressIn={() => holdUndo("touch", true)}
        onPressOut={() => holdUndo("touch", false)}
        style={[liquid(c, "fill", 24), { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingLeft: 16, paddingRight: 6, borderRadius: R.float, maxWidth: 560, width: "100%" }]}
      >
        <Sheen c={c} inset={R.float} />
        <Icon name={job.icon ?? "Check"} size={14} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.body, fontFamily: SANS }}>
          {label}
          {job.detail ? <Text style={{ color: c.foregroundMuted }}>{` · ${job.detail}`}</Text> : null}
        </Text>
        {WEB ? <Kbd c={c}>{isMacKeys() ? "⌘Z" : "Ctrl Z"}</Kbd> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={verb}
          onPress={undoNow}
          onFocus={() => holdUndo("focus", true)}
          onBlur={() => holdUndo("focus", false)}
          hitSlop={6}
          style={(s) => ({ minHeight: 36, paddingHorizontal: 12, borderRadius: R.chip, justifyContent: "center", backgroundColor: (s as Hover).hovered || (s as Hover).pressed ? alpha(c.accent, 0.14) : "transparent" })}
        >
          <Text style={{ color: c.accent, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{verb}</Text>
        </Pressable>
        <Countdown c={c} job={job} paused={paused} />
      </Pressable>
    </View>
  );
}
