/**
 * Named undo for what you answer from a card: the answer waits a few seconds before it goes out,
 * the card leaves at once, and "Undo allow" (or ⌘Z / Ctrl+Z) takes it back. The clocks stop while
 * you hover, touch or focus the toasts. They keep running in a hidden window: an agent you answered
 * shouldn't wait for you to come back to that tab.
 *
 * Up to three wait at once, as a stack of frosted cards: the newest in front, the others tucked in
 * behind it, a little smaller, their edges peeking out. Point at the stack (tap it on a phone) and
 * it fans out so each has its own Undo; ⌘Z takes back the newest. A fourth answer sends the oldest
 * now, so working through the inbox never piles up more than three.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { undoVerb } from "../shared/interrupt";
import { useT } from "./i18n";
import { TOAST_GAP, TOAST_WIDTH, admit, stackSlots, timeLeft, type Slot } from "./overlays";
import { setPendingArchives } from "./pending";
import { popSurface } from "./popover";
import { R, SANS, T, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Kbd, useReducedMotion } from "./ui";
import { installKeys, isMacKeys } from "./web";

export const UNDO_MS = 5_000;
const WEB = Platform.OS === "web";
const NATIVE_DRIVER = !WEB;
/** The fluid curve cards come in and settle on; the quick one they leave on. */
const FLUID = Easing.bezier(0.32, 0.72, 0, 1);
const LET_GO = Easing.bezier(0.4, 0, 1, 1);
/** The same two curves for the browser, which runs the toasts with no JavaScript per frame. */
const FLUID_CSS = "cubic-bezier(0.32, 0.72, 0, 1)";
const LET_GO_CSS = "cubic-bezier(0.4, 0, 1, 1)";

type WebAnimation = { onfinish: (() => void) | null };
type Animatable = { animate?: (frames: Array<Record<string, string>>, opts: { duration: number; easing: string; fill?: string }) => WebAnimation };
/** A card's height until it has been measured (a one-line toast). */
const CARD_GUESS = 84;

export type UndoJob = {
  /** What happened, in English (translated when drawn): "Allowed once", "Snoozed". */
  label: string;
  /** What it was about, drawn after the label as is (an agent's title, a command). */
  detail?: string | null;
  icon?: string;
  /** Agents whose cards hide while it waits. */
  hide?: readonly string[];
  /** Sends it. Runs once the window is over (or at once when it falls off the stack). */
  run?: () => Promise<void>;
  /** Already done (a snooze, a rule): Undo reverses it instead. */
  revert?: () => Promise<void>;
  /** Shown if `run` or `revert` fails. */
  onError?: (message: string) => void;
  /** The window, when it isn't the usual 5 s (a restore gets 7 s). */
  ms?: number;
};

type Live = UndoJob & { id: number; left: number; resumedAt: number | null };
type Store = {
  /** Newest first. Replaced, never mutated, so a snapshot can tell it changed. */
  jobs: readonly Live[];
  timers: Map<number, ReturnType<typeof setTimeout>>;
  releaseTimers: Set<ReturnType<typeof setTimeout>>;
  holds: Set<string>;
  listeners: Set<() => void>;
  hidden: Set<string>;
  seq: number;
};

const store: Store = { jobs: [], timers: new Map(), releaseTimers: new Set(), holds: new Set(), listeners: new Set(), hidden: new Set(), seq: 0 };
const OWNER = `undo:${Math.random().toString(36).slice(2)}`;

function emit(): void {
  setPendingArchives(OWNER, store.hidden);
  for (const l of store.listeners) l();
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function clearTimer(id: number): void {
  const timer = store.timers.get(id);
  if (timer) clearTimeout(timer);
  store.timers.delete(id);
}

/** Runs one job's clock, or holds it with what's left while anything holds the stack. */
function arm(job: Live): void {
  clearTimer(job.id);
  if (store.holds.size) {
    job.left = timeLeft(job.left, job.resumedAt, Date.now());
    job.resumedAt = null;
    return;
  }
  job.resumedAt ??= Date.now();
  store.timers.set(
    job.id,
    setTimeout(() => void commit(job.id), timeLeft(job.left, job.resumedAt, Date.now())),
  );
}

/** Takes a job off the stack and stops its clock. */
function take(id: number): Live | null {
  const job = store.jobs.find((j) => j.id === id) ?? null;
  if (!job) return null;
  clearTimer(id);
  store.jobs = store.jobs.filter((j) => j.id !== id);
  return job;
}

/** Shows cards again, except those another waiting job still hides. */
function unhide(ids: readonly string[] | undefined): void {
  if (!ids?.length) return;
  const kept = new Set(store.jobs.flatMap((j) => j.hide ?? []));
  for (const id of ids) if (!kept.has(id)) store.hidden.delete(id);
}

/** Unhides a job's cards a moment after it lands, so they don't flash back before the mark clears. */
function release(ids: readonly string[] | undefined, delay: number): void {
  if (!ids?.length) return;
  const timer = setTimeout(() => {
    store.releaseTimers.delete(timer);
    unhide(ids);
    emit();
  }, delay);
  (timer as { unref?: () => void }).unref?.();
  store.releaseTimers.add(timer);
}

async function send(job: Live): Promise<void> {
  if (!job.run) return release(job.hide, 0);
  try {
    await job.run();
    release(job.hide, 2_000);
  } catch (e) {
    release(job.hide, 0);
    job.onError?.(message(e));
  }
}

async function commit(id: number): Promise<void> {
  const job = take(id);
  if (!job) return;
  emit();
  await send(job);
}

/** Offers an undo in front of the stack. Past three, the oldest goes out now. */
export function offerUndo(job: UndoJob): void {
  for (const id of job.hide ?? []) store.hidden.add(id);
  const live: Live = { ...job, id: ++store.seq, left: job.ms ?? UNDO_MS, resumedAt: null };
  const { stack, over } = admit(store.jobs, live);
  store.jobs = stack;
  for (const old of over) clearTimer(old.id);
  arm(live);
  emit();
  for (const old of over) void send(old);
}

/** Takes back one waiting job: unsent, or reverted. */
export function undoJob(id: number): void {
  const job = take(id);
  if (!job) return;
  unhide(job.hide);
  emit();
  if (job.revert) void job.revert().catch((e) => job.onError?.(message(e)));
}

/** Takes back the newest waiting job (⌘Z). */
export function undoNow(): void {
  const front = store.jobs[0];
  if (front) undoJob(front.id);
}

/** Sends every waiting job now (leaving a screen, say). */
export function flushUndo(): void {
  for (const job of [...store.jobs]) void commit(job.id);
}

/** Holds every clock while `reason` is on (hover, touch, focus). */
export function holdUndo(reason: string, on: boolean): void {
  const had = store.holds.size;
  if (on) store.holds.add(reason);
  else store.holds.delete(reason);
  if (!!had !== !!store.holds.size) {
    for (const job of store.jobs) arm(job);
    emit();
  }
}

const subscribe = (l: () => void) => {
  store.listeners.add(l);
  return () => {
    store.listeners.delete(l);
  };
};

type View_ = { job: Live | null; jobs: readonly Live[]; paused: boolean; hidden: ReadonlySet<string> };
let snapshot: View_ = { job: null, jobs: [], paused: false, hidden: new Set() };
const read = (): View_ => {
  const paused = store.holds.size > 0;
  if (snapshot.jobs !== store.jobs || snapshot.paused !== paused || snapshot.hidden.size !== store.hidden.size || [...store.hidden].some((id) => !snapshot.hidden.has(id))) {
    snapshot = { job: store.jobs[0] ?? null, jobs: store.jobs, paused, hidden: new Set(store.hidden) };
  }
  return snapshot;
};

/** The waiting jobs (newest first, `job` is the newest), whether their clocks are held, and the cards they hide. */
export function useUndo(): View_ {
  return useSyncExternalStore(subscribe, read, read);
}

/** Cards answered and still inside their undo window: lists leave them out. */
export function useAnswered(): ReadonlySet<string> {
  return useUndo().hidden;
}

// ── The toasts ────────────────────────────────────────────────────────────────────────────────

/** The 2px line under a toast that runs out with its window, and stops while the stack is held. */
function Drain({ c, job, paused }: { c: Colors; job: Live; paused: boolean }) {
  const v = useRef(new Animated.Value(1)).current;
  // Web: the Web Animations API runs the line out on the compositor; held, it stops where it is.
  const el = useRef<{ animate?: (frames: Array<Record<string, string>>, opts: { duration: number; easing: string; fill: string }) => { cancel(): void } } | null>(null);
  const shown = timeLeft(job.left, job.resumedAt, Date.now()) / (job.ms ?? UNDO_MS);
  useEffect(() => {
    const left = timeLeft(job.left, job.resumedAt, Date.now());
    const from = left / (job.ms ?? UNDO_MS);
    if (WEB) {
      if (paused) return;
      const a = el.current?.animate?.([{ transform: `scaleX(${from})` }, { transform: "scaleX(0)" }], { duration: left, easing: "linear", fill: "forwards" });
      return () => a?.cancel();
    }
    v.setValue(from);
    if (paused) return;
    const anim = Animated.timing(v, { toValue: 0, duration: left, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER });
    anim.start();
    return () => anim.stop();
  }, [job, paused, v]);
  const line = { height: 2, width: "100%", backgroundColor: c.foregroundMuted, transformOrigin: "left" } as ViewStyle;
  return (
    <View style={{ height: 2, marginTop: 10, borderRadius: 1, overflow: "hidden", backgroundColor: neutral(isLight(c.surface0)).line }}>
      {WEB ? <View ref={el as never} style={[line, { transform: [{ scaleX: shown }] }]} /> : <Animated.View style={[line, { transform: [{ scaleX: v }] }]} />}
    </View>
  );
}

/** What the toast is about, as a small tile: the job's icon in a sunken square. */
function LeadTile({ c, icon }: { c: Colors; icon: string }) {
  const n = neutral(isLight(c.surface0));
  const ring: ViewStyle = WEB ? ({ boxShadow: `inset 0 0 0 1px ${n.line2}` } as ViewStyle) : { borderWidth: 1, borderColor: n.line2 };
  return (
    <View style={[{ width: 28, height: 28, borderRadius: R.control - 3, backgroundColor: n.well, alignItems: "center", justifyContent: "center" }, ring]}>
      <Icon name={icon} size={15} color={c.foregroundMuted} />
    </View>
  );
}

/** "Undo allow": a small grey pill that darkens under the pointer. */
function UndoButton({ c, verb, onPress, onFocus, onBlur }: { c: Colors; verb: string; onPress: () => void; onFocus: () => void; onBlur: () => void }) {
  const light = isLight(c.surface0);
  const reduce = useReducedMotion();
  const ease = WEB && !reduce ? ({ transitionProperty: "background-color", transitionDuration: "100ms" } as unknown as ViewStyle) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={verb}
      onPress={onPress}
      onFocus={onFocus}
      onBlur={onBlur}
      hitSlop={8}
      style={(s) => [
        {
          height: 22,
          paddingHorizontal: 8,
          borderRadius: R.chip,
          justifyContent: "center",
          backgroundColor: alpha(c.foreground, (s as Hover).pressed || (s as Hover).hovered ? (light ? 0.1 : 0.13) : light ? 0.06 : 0.08),
        },
        ease,
      ]}
    >
      <Text style={{ color: c.foreground, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{verb}</Text>
    </Pressable>
  );
}

type CardProps = {
  c: Colors;
  job: Live;
  slot: Slot;
  gone: boolean;
  front: boolean;
  paused: boolean;
  onGone: (id: number) => void;
  onHeight: (id: number, h: number) => void;
  onHover: (on: boolean) => void;
  onFocus: (on: boolean) => void;
  onTap?: () => void;
};

/**
 * One toast. It comes in from just below, out of a slight blur, and settles into its slot; it
 * glides to a new slot as the stack changes or fans out; it leaves to the right, quickly.
 */
function ToastCard({ c, job, slot, gone, front, paused, onGone, onHeight, onHover, onFocus, onTap }: CardProps) {
  const t = useT();
  const reduce = useReducedMotion();
  const enter = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  const leave = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(slot.y)).current;
  const scale = useRef(new Animated.Value(slot.scale)).current;
  const fade = useRef(new Animated.Value(slot.opacity)).current;
  // The blur is on only while it comes in or goes out: a resting filter would soften the text.
  const [soft, setSoft] = useState(WEB && !reduce);
  // Web: the card's inner layer comes in and goes out by the Web Animations API (blur included,
  // which in JavaScript repainted every frame); its slot glides by a CSS transition.
  const inner = useRef<Animatable | null>(null);
  const kept = useRef(slot);
  if (!gone) kept.current = slot;
  const at = kept.current;

  useEffect(() => {
    if (reduce) return;
    if (WEB) {
      inner.current?.animate?.(
        [
          { opacity: "0", transform: "translateY(14px) scale(0.96)", filter: "blur(6px)" },
          { opacity: "1", transform: "none", filter: "blur(0px)" },
        ],
        { duration: 550, easing: FLUID_CSS, fill: "backwards" },
      );
      return;
    }
    const anim = Animated.timing(enter, { toValue: 1, duration: 550, easing: FLUID, useNativeDriver: NATIVE_DRIVER });
    anim.start(({ finished }) => {
      if (finished) setSoft(false);
    });
    return () => anim.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (gone || WEB) return;
    if (reduce) {
      y.setValue(slot.y);
      scale.setValue(slot.scale);
      fade.setValue(slot.opacity);
      return;
    }
    const anim = Animated.parallel([
      Animated.timing(y, { toValue: slot.y, duration: 450, easing: FLUID, useNativeDriver: NATIVE_DRIVER }),
      Animated.timing(scale, { toValue: slot.scale, duration: 450, easing: FLUID, useNativeDriver: NATIVE_DRIVER }),
      Animated.timing(fade, { toValue: slot.opacity, duration: 300, easing: Easing.ease, useNativeDriver: NATIVE_DRIVER }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [slot.y, slot.scale, slot.opacity, gone, reduce, y, scale, fade]);

  useEffect(() => {
    if (!gone) return;
    if (reduce) {
      onGone(job.id);
      return;
    }
    if (WEB) {
      const a = inner.current?.animate?.(
        [
          { opacity: "1", transform: "none", filter: "blur(0px)" },
          { opacity: "0", transform: "translateX(26px) scale(0.97)", filter: "blur(2px)" },
        ],
        { duration: 220, easing: LET_GO_CSS, fill: "forwards" },
      );
      if (a) a.onfinish = () => onGone(job.id);
      else onGone(job.id);
      return;
    }
    Animated.timing(leave, { toValue: 1, duration: 220, easing: LET_GO, useNativeDriver: NATIVE_DRIVER }).start(() => onGone(job.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  const motion = useMemo(
    () => ({
      opacity: Animated.multiply(Animated.multiply(fade, enter), leave.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })),
      translateX: leave.interpolate({ inputRange: [0, 1], outputRange: [0, 26] }),
      // The stack hangs from the bottom, so a new card rises into place.
      translateY: Animated.add(y, enter.interpolate({ inputRange: [0, 1], outputRange: [14, 0] })),
      scale: Animated.multiply(
        Animated.multiply(scale, enter.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] })),
        leave.interpolate({ inputRange: [0, 1], outputRange: [1, 0.97] }),
      ),
      blur: Animated.add(enter.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }), leave.interpolate({ inputRange: [0, 1], outputRange: [0, 2] })).interpolate({
        inputRange: [0, 8],
        outputRange: ["blur(0px)", "blur(8px)"],
      }),
    }),
    [enter, leave, y, scale, fade],
  );

  const verb = t(undoVerb(job.label));
  const label = t(job.label);
  // Scaled about its top edge, so the cards behind peek out above the front one.
  const place = { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: slot.z, transformOrigin: "50% 0%" } as ViewStyle;
  const body = (
      <Pressable
        accessibilityRole="alert"
        accessibilityLabel={job.detail ? `${label}: ${job.detail}` : label}
        onHoverIn={() => onHover(true)}
        onHoverOut={() => onHover(false)}
        onPressIn={() => holdUndo("touch", true)}
        onPressOut={() => holdUndo("touch", false)}
        onPress={onTap}
        style={[popSurface(c, "0 30px 60px -30px rgba(0, 0, 0, 0.5)"), { flexDirection: "row", gap: 11, paddingTop: 12, paddingRight: 12, paddingBottom: 12, paddingLeft: 14, borderRadius: R.float }]}
      >
        <LeadTile c={c} icon={job.icon ?? "Check"} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.body, lineHeight: 18, fontWeight: "600", fontFamily: SANS }}>
              {label}
            </Text>
            {front && WEB ? <Kbd c={c}>{isMacKeys() ? "⌘Z" : "Ctrl Z"}</Kbd> : null}
          </View>
          {job.detail ? (
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, marginTop: 2, fontFamily: SANS }}>
              {job.detail}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", marginTop: 9 }}>
            <UndoButton
              c={c}
              verb={verb}
              // The card leaves from under the pointer without a hover-out of its own: let go here.
              onPress={() => {
                onHover(false);
                undoJob(job.id);
              }}
              onFocus={() => onFocus(true)}
              onBlur={() => onFocus(false)}
            />
          </View>
          <Drain c={c} job={job} paused={paused} />
        </View>
      </Pressable>
  );
  if (WEB) {
    const glide = reduce
      ? null
      : ({ transitionProperty: "transform, opacity", transitionDuration: "450ms, 300ms", transitionTimingFunction: `${FLUID_CSS}, ease` } as unknown as ViewStyle);
    return (
      <View
        pointerEvents={gone ? "none" : "box-none"}
        onLayout={(e) => onHeight(job.id, e.nativeEvent.layout.height)}
        style={[place, { opacity: at.opacity, transform: [{ translateY: at.y }, { scale: at.scale }] }, glide]}
      >
        <View ref={inner as never} pointerEvents="box-none" style={{ transformOrigin: "50% 0%" } as ViewStyle}>
          {body}
        </View>
      </View>
    );
  }
  return (
    <Animated.View
      pointerEvents={gone ? "none" : "box-none"}
      onLayout={(e) => onHeight(job.id, e.nativeEvent.layout.height)}
      style={[
        place,
        { opacity: motion.opacity, transform: [{ translateX: motion.translateX }, { translateY: motion.translateY }, { scale: motion.scale }] },
        soft ? ({ filter: motion.blur } as unknown as ViewStyle) : null,
      ]}
    >
      {body}
    </Animated.View>
  );
}

type Card = { job: Live; gone: boolean };

/**
 * The toasts: what was done, its Undo, and the line that runs out with its window, stacked at the
 * foot of the screen. Mount it once per screen that answers (the inbox, Mission Control); it also
 * takes ⌘Z / Ctrl+Z while a job waits. `bottom` lifts the stack over a bar at the screen's foot.
 */
export function UndoToast({ c, bottom = 20 }: { c: Colors; bottom?: number }) {
  const { jobs, paused } = useUndo();
  const front = jobs[0]?.id;
  // A job that left the store stays drawn until its card has played its way out.
  const [cards, setCards] = useState<Card[]>(() => jobs.map((job) => ({ job, gone: false })));
  const [heights, setHeights] = useState<Record<number, number>>({});
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const letGo = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef(new Map<number, Slot>());

  useEffect(() => {
    setCards((prev) => {
      const live = new Set(jobs.map((j) => j.id));
      const next: Card[] = jobs.map((job) => ({ job, gone: false }));
      prev.forEach((card, i) => {
        if (!live.has(card.job.id)) next.splice(Math.min(i, next.length), 0, card.gone ? card : { job: card.job, gone: true });
      });
      return next;
    });
    if (jobs.length) return;
    // Nothing waits: whatever held the stack (a pointer on a card that left) lets go with it.
    if (letGo.current) clearTimeout(letGo.current);
    letGo.current = null;
    holdUndo("hover", false);
    holdUndo("focus", false);
    setHover(false);
    setFocus(false);
    setPinned(false);
  }, [jobs]);

  useEffect(() => {
    if (front === undefined) return;
    return installKeys((k) => {
      if (!k.mod || k.shift || k.alt || k.typing || k.dialog || (k.key !== "z" && k.key !== "Z")) return false;
      undoNow();
      return true;
    });
  }, [front]);
  // Leaving the screen sends what waits rather than dropping it.
  useEffect(() => () => flushUndo(), []);
  useEffect(
    () => () => {
      if (letGo.current) clearTimeout(letGo.current);
      holdUndo("hover", false);
      holdUndo("focus", false);
    },
    [],
  );

  // Moving from one card to the next crosses the gap between them: wait a beat before folding.
  const onHover = useCallback((on: boolean) => {
    if (letGo.current) clearTimeout(letGo.current);
    letGo.current = null;
    if (on) {
      holdUndo("hover", true);
      setHover(true);
      return;
    }
    letGo.current = setTimeout(() => {
      letGo.current = null;
      holdUndo("hover", false);
      setHover(false);
    }, 80);
  }, []);
  const onFocus = useCallback((on: boolean) => {
    holdUndo("focus", on);
    setFocus(on);
  }, []);
  const onHeight = useCallback((id: number, h: number) => setHeights((was) => (was[id] === h ? was : { ...was, [id]: h })), []);
  const onGone = useCallback((id: number) => {
    setCards((prev) => prev.filter((x) => x.job.id !== id));
    setHeights((was) => {
      if (!(id in was)) return was;
      const next = { ...was };
      delete next[id];
      return next;
    });
    last.current.delete(id);
  }, []);
  const onTap = useCallback(() => setPinned((p) => !p), []);

  if (!cards.length) return null;

  const live = cards.filter((x) => !x.gone);
  const guess = live.map((x) => heights[x.job.id]).find((h) => h !== undefined) ?? CARD_GUESS;
  const sizes = live.map((x) => heights[x.job.id] ?? guess);
  const fanned = live.length > 1 && (hover || focus || pinned);
  const slots = stackSlots(sizes, fanned, "bottom");
  live.forEach((x, i) => last.current.set(x.job.id, slots[i]!));
  // Its box holds what you can reach: the front card, or the whole fan.
  const height = fanned ? sizes.reduce((sum, h) => sum + h, 0) + TOAST_GAP * (sizes.length - 1) : (sizes[0] ?? 0);

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom, alignItems: "center", paddingHorizontal: 16 }}>
      <View pointerEvents="box-none" style={{ width: TOAST_WIDTH, maxWidth: "100%", height }}>
        {cards.map(({ job, gone }) => (
          <ToastCard
            key={job.id}
            c={c}
            job={job}
            slot={last.current.get(job.id) ?? { y: 0, scale: 1, opacity: 1, z: 0 }}
            gone={gone}
            front={job.id === front}
            paused={paused}
            onGone={onGone}
            onHeight={onHeight}
            onHover={onHover}
            onFocus={onFocus}
            // A phone has no pointer to fan the stack: a tap on it does.
            onTap={!WEB && live.length > 1 ? onTap : undefined}
          />
        ))}
      </View>
    </View>
  );
}
