/**
 * Swarms on the client (1.12): Home's size control and its how-it-works fold, and the live card at
 * the top of the swarm's Overview. The card is a honeycomb, one cell per step: a cell pings while a
 * cheap model builds it, pops green when Faro merges it, and opens the step's chat on a tap.
 *
 * The runner is `server/hive.ts`; this file only reads it (every 2 s while it runs) and asks it to stop.
 */
import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { HIVE_SIZES, hiveLine, hiveRead, hiveRetry, hiveStepDiff, hiveStop, type HiveStep, type HiveView } from "../shared/hive";
import { HiveDagView, RateSummary, StepDiffDrawer, type StepDiffPayload } from "./hive-dag-view";
import { HOME_GLASS } from "./home/constants";
import { homeGlass } from "./home/Hero";
import { useT } from "./i18n";
import { tokenText, usdText } from "../shared/turns";
import { clockOf } from "./logic";
import { Fold, useTooltip } from "./motion";
import { ModelStack, PopIcon, RollNumber, Shake, SwapIn } from "./flair";
import { ModelMark } from "./picker";
import { MONO, SANS, T, alpha, channels, isLight, modelLabel, neutral, type Colors, type Hover } from "./tokens";
import { Button, Card, CardFoot, Segmented, Tag, cssMotion, useNow, useReducedMotion, useStillLoops } from "./ui";

const WEB = Platform.OS === "web";
const NATIVE = !WEB;
const ROOT3 = Math.sqrt(3);
const LIVE: ReadonlySet<HiveView["state"]> = new Set(["planning", "building", "checking"]);
/** Rows the step list shows before "Show all". */
const FIRST_ROWS = 5;

type Navigation = PluginWorkspacePanelProps["navigation"];

// ── Shapes and motion ─────────────────────────────────────────────────────────────────────────

/**
 * A flat-topped hexagon `w` wide, as three bars turned 0°, 60° and 120° about the centre: each bar's
 * corners are four of the hexagon's six, so together they fill it. No SVG, so it draws on native.
 */
function HexShape({ w, color, opacity = 1 }: { w: number; color: string; opacity?: number }) {
  const h = (w * ROOT3) / 2;
  const bar: ViewStyle = { position: "absolute", left: w / 4, top: 0, width: w / 2, height: h, backgroundColor: color, borderRadius: Math.max(1, w * 0.05) };
  return (
    // A see-through hexagon takes its opacity as a whole, so the bars' overlaps don't show.
    <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: w, height: h, opacity }}>
      <View style={bar} />
      <View style={[bar, { transform: [{ rotate: "60deg" }] }]} />
      <View style={[bar, { transform: [{ rotate: "120deg" }] }]} />
    </View>
  );
}

/**
 * One value that runs 0 → 1 again and again while `on`; still under reduced motion or Calm. Native
 * only: on the web the same loops are CSS animations (cssMotion), with no work per frame.
 */
function useLoop(on: boolean, ms: number, linear = false): Animated.Value {
  const still = useStillLoops();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!on || still || WEB) {
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: ms, easing: linear ? Easing.linear : Easing.out(Easing.quad), useNativeDriver: NATIVE }));
    loop.start();
    return () => loop.stop();
  }, [on, still, ms, linear, v]);
  return v;
}

/** Where in the loop cell `i` of `n` starts to brighten. */
const waveAt = (i: number, n: number): number => 0.02 + (i / Math.max(1, n)) * 0.66;

/** The same wave in CSS: the delay puts the cell's brightening at its place in the loop. */
const waveVars = (p: number, ms: number) => ({ "--faro-delay": `${Math.round((p - 1) * ms)}ms`, "--faro-dur": `${ms}ms` });

/** A soft wave across ghost cells: cell `i` of `n` brightens as the wave passes. */
function waveOpacity(loop: Animated.Value, i: number, n: number): Animated.AnimatedInterpolation<number> {
  const p = waveAt(i, n);
  return loop.interpolate({ inputRange: [0, p, p + 0.14, p + 0.3, 1], outputRange: [0.35, 0.35, 1, 0.35, 0.35] });
}

// ── The honeycomb ─────────────────────────────────────────────────────────────────────────────

type CellLook = {
  key: string;
  /** An opaque colour, and how much of it shows. */
  fill: string;
  fillOpacity?: number;
  ink: string;
  /** The colour of the ring that pings out while it works. */
  ping: string | null;
  icon?: string;
  text?: string;
  dim?: boolean;
  /** Changes when the cell should pop (it finished, it failed). */
  pop: string;
  tip: string;
  ghost?: boolean;
  onPress?: () => void;
};

const HexCell = memo(function HexCell({ c, look, w, x, y, pulse, wave, waveP }: { c: Colors; look: CellLook; w: number; x: number; y: number; pulse: Animated.Value; wave: Animated.AnimatedInterpolation<number> | null; waveP: number | null }) {
  const h = (w * ROOT3) / 2;
  const reduce = useReducedMotion();
  const still = useStillLoops();
  const tip = useTooltip(c, look.tip);
  const pop = useRef(new Animated.Value(1)).current;
  const shake = useRef(new Animated.Value(0)).current;
  const seen = useRef(look.pop);
  useEffect(() => {
    if (seen.current === look.pop) return;
    seen.current = look.pop;
    if (reduce) return;
    if (look.pop === "failed") {
      // transitions.dev's error shake: a short cubic-bezier wobble, then still.
      const ease = Easing.bezier(0.36, 0.07, 0.19, 0.97);
      const shakeIt = Animated.sequence([-6, 5, -4, 3, -1.5, 0].map((to) => Animated.timing(shake, { toValue: to, duration: 60, easing: ease, useNativeDriver: NATIVE })));
      shakeIt.start();
      return () => shakeIt.stop();
    }
    pop.setValue(0.62);
    const popIt = Animated.spring(pop, { toValue: 1, stiffness: 360, damping: 13, mass: 1, useNativeDriver: NATIVE });
    popIt.start();
    return () => popIt.stop();
  }, [look.pop, reduce, pop, shake]);
  const ease: ViewStyle | null = WEB && !reduce ? ({ transitionProperty: "transform", transitionDuration: "160ms" } as unknown as ViewStyle) : null;
  return (
    <Animated.View
      ref={WEB && waveP !== null ? cssMotion("data-faro-wave", !still, waveVars(waveP, 1900)) : undefined}
      style={{ position: "absolute", left: x, top: y, width: w, height: h, opacity: WEB ? (waveP !== null ? 0.35 : look.dim ? 0.5 : 1) : wave ?? (look.dim ? 0.5 : 1), transform: [{ translateX: shake }, { scale: pop }] }}
    >
      {look.ping && WEB ? (
        <View pointerEvents="none" ref={cssMotion("data-faro-ping", !still)} style={{ position: "absolute", left: 0, top: 0, width: w, height: h, opacity: still ? 0.5 : 0 }}>
          <HexShape w={w} color={look.ping} />
        </View>
      ) : look.ping ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: w,
            height: h,
            opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] }),
            transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.55] }) }],
          }}
        >
          <HexShape w={w} color={look.ping} />
        </Animated.View>
      ) : null}
      <Pressable
        {...tip}
        hitSlop={look.onPress ? Math.max(0, Math.ceil((44 - h) / 2)) : undefined}
        accessibilityRole={look.onPress ? "button" : undefined}
        accessibilityLabel={look.tip}
        disabled={!look.onPress}
        onPress={look.onPress}
        style={(st) => [{ width: w, height: h, alignItems: "center", justifyContent: "center", transform: [{ scale: (st as Hover).pressed ? 0.94 : (st as Hover).hovered && look.onPress ? 1.08 : 1 }] } as ViewStyle, ease]}
      >
        <HexShape w={w} color={look.fill} opacity={look.fillOpacity} />
        {/* Above the bars: on web a turned bar paints over a plain sibling. */}
        <View style={{ zIndex: 1, alignItems: "center", justifyContent: "center" }}>
          {look.icon ? (
            <PopIcon name={look.icon} size={Math.round(w * 0.36)} color={look.ink} k={look.pop} />
          ) : look.text ? (
            <Text style={{ color: look.ink, fontSize: Math.round(w * 0.31), fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{look.text}</Text>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
});

/** Cells in a honeycomb as wide as the card: columns 3/4 of a cell apart, odd ones half a cell down. */
function Honeycomb({ c, cells, live }: { c: Colors; cells: CellLook[]; live: boolean }) {
  const [width, setWidth] = useState(0);
  const pulse = useLoop(live, 1500);
  const shimmer = useLoop(cells.some((x) => x.ghost), 1900, true);
  const w = width && width < 300 ? 32 : 38;
  const gap = 3;
  const h = (w * ROOT3) / 2;
  const dx = w * 0.75 + gap;
  const cols = width ? Math.max(2, Math.min(cells.length, Math.floor((width - w) / dx) + 1)) : 1;
  const rows = Math.ceil(cells.length / cols);
  const gridW = (cols - 1) * dx + w;
  const gridH = rows * (h + gap) - gap + (cols > 1 ? h / 2 + gap / 2 : 0);
  const ghosts = cells.filter((x) => x.ghost).length;
  let g = 0;
  return (
    <View onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ alignItems: "center", paddingVertical: 4 }}>
      {width ? (
        <View style={{ width: gridW, height: gridH }}>
          {cells.map((look, i) => {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const gi = look.ghost ? g++ : -1;
            const wave = gi >= 0 && !WEB ? waveOpacity(shimmer, gi, ghosts) : null;
            return (
              <HexCell key={look.key} c={c} look={look} w={w} x={col * dx} y={row * (h + gap) + (col % 2) * (h / 2 + gap / 2)} pulse={pulse} wave={wave} waveP={gi >= 0 ? waveAt(gi, ghosts) : null} />
            );
          })}
        </View>
      ) : (
        <View style={{ height: h * 1.5 }} />
      )}
    </View>
  );
}

// ── Colour ────────────────────────────────────────────────────────────────────────────────────

/** A colour's hue in degrees, or null for a grey. */
function hueOf(color: string): number | null {
  const rgb = channels(color);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d < 0.08) return null;
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h * 60;
}

/**
 * The card's colours: work in progress takes the theme's accent, unless the accent is a red a
 * failure would be mistaken for (Silk, Sakura, Ember). Then it takes the neutral ink Faro already
 * uses for "working", so a red cell on the card only ever means it failed.
 */
export function swarmColors(c: Colors): Colors {
  const a = hueOf(c.accent);
  const d = hueOf(c.statusDanger);
  if (a === null || d === null) return c;
  const gap = Math.min(Math.abs(a - d), 360 - Math.abs(a - d));
  return gap < 30 ? { ...c, accent: c.foreground } : c;
}

// ── Looks ─────────────────────────────────────────────────────────────────────────────────────

/** "Haiku 5.5", "DeepSeek V4.1 Flash": the daemon keeps the id, the card says the name. */
const named = (model: string | null): string | null => (model ? modelLabel(model.split("/")[0] ?? model, model) : null);

function stepLook(c: Colors, s: HiveStep, i: number, t: ReturnType<typeof useT>, open: ((agentId: string) => void) | null): CellLook {
  const n = String(i + 1);
  const name = s.model ? ` · ${named(s.model)}` : "";
  const tip = `${n}. ${s.text}${name}${s.note ? ` · ${s.note}` : ""}`;
  const onPress = s.agentId && open ? () => open(s.agentId!) : undefined;
  switch (s.state) {
    case "run":
      return { key: `s${i}`, fill: c.accent, fillOpacity: 0.2, ink: c.accent, ping: c.accent, text: n, pop: "run", tip, onPress };
    case "check":
      return { key: `s${i}`, fill: c.statusWarning, fillOpacity: 0.22, ink: c.statusWarning, ping: c.statusWarning, icon: "FlaskConical", pop: "check", tip: `${tip} · ${t("checking")}`, onPress };
    case "ok":
      return { key: `s${i}`, fill: c.statusSuccess, ink: "#FFFFFF", ping: null, icon: "Check", pop: "ok", tip: `${tip} · ${t("merged")}`, onPress };
    case "failed":
      return { key: `s${i}`, fill: c.statusDanger, ink: "#FFFFFF", ping: null, icon: "X", pop: "failed", tip, onPress };
    case "skipped":
      return { key: `s${i}`, fill: c.foreground, fillOpacity: 0.07, ink: c.foregroundMuted, ping: null, icon: "Minus", dim: true, pop: "skipped", tip: `${tip} · ${t("skipped")}` };
    default:
      return { key: `s${i}`, fill: c.foreground, fillOpacity: 0.075, ink: c.foregroundMuted, ping: null, text: n, pop: "wait", tip: `${tip} · ${t("waiting")}` };
  }
}

function plannerLook(c: Colors, h: HiveView, t: ReturnType<typeof useT>, open: ((agentId: string) => void) | null): CellLook {
  const who = h.planner.model ? ` · ${named(h.planner.model)}` : "";
  const onPress = h.planner.agentId && open ? () => open(h.planner.agentId!) : undefined;
  if (h.planner.state === "run") return { key: "plan", fill: c.accent, fillOpacity: 0.22, ink: c.accent, ping: c.accent, icon: "Map", pop: "run", tip: `${t("The planner is splitting the task")}${who}`, onPress };
  if (h.planner.state === "failed") return { key: "plan", fill: c.statusDanger, ink: "#FFFFFF", ping: null, icon: "Map", pop: "failed", tip: `${t("The plan didn't come")}${who}`, onPress };
  return { key: "plan", fill: c.accent, ink: isLight(c.accent) ? "#14161A" : "#FFFFFF", ping: null, icon: "Map", pop: "ok", tip: `${t("The plan")}${who}`, onPress };
}

const STATE_TAG: Record<HiveView["state"], { label: string; tone: (c: Colors) => string | undefined; icon?: string }> = {
  planning: { label: "Planning", tone: (c) => c.accent },
  building: { label: "Building", tone: (c) => c.accent },
  checking: { label: "Checking", tone: (c) => c.statusWarning, icon: "FlaskConical" },
  done: { label: "Done", tone: (c) => c.statusSuccess, icon: "Check" },
  partial: { label: "With gaps", tone: (c) => c.statusWarning },
  failed: { label: "Failed", tone: (c) => c.statusDanger },
  stopped: { label: "Stopped", tone: () => undefined },
};

/** The steps' share as a bar: merged in green, building behind it in the accent. Slides on change. */
function Progress({ c, done, running, total }: { c: Colors; done: number; running: number; total: number }) {
  const reduce = useReducedMotion();
  const a = useRef(new Animated.Value(0)).current;
  const b = useRef(new Animated.Value(0)).current;
  const share = total ? done / total : 0;
  const reach = total ? Math.min(1, (done + running) / total) : 0;
  useEffect(() => {
    if (reduce) {
      a.setValue(share);
      b.setValue(reach);
      return;
    }
    const go = Animated.parallel([
      Animated.timing(a, { toValue: share, duration: 520, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
      Animated.timing(b, { toValue: reach, duration: 520, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
    ]);
    go.start();
    return () => go.stop();
  }, [share, reach, reduce, a, b]);
  const pct = (v: Animated.Value) => v.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });
  return (
    <View style={{ height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.07) }}>
      <Animated.View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: pct(b), backgroundColor: alpha(c.accent, 0.45), borderRadius: 2 }} />
      <Animated.View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: pct(a), backgroundColor: c.statusSuccess, borderRadius: 2 }} />
    </View>
  );
}

/** A tiny hex with the step's number, for the list. */
function MiniHex({ c, look }: { c: Colors; look: CellLook }) {
  const w = 20;
  return (
    <View style={{ width: w, height: (w * ROOT3) / 2, alignItems: "center", justifyContent: "center", opacity: look.dim ? 0.55 : 1 }}>
      <HexShape w={w} color={look.fill} opacity={look.fillOpacity} />
      <View style={{ zIndex: 1 }}>
        {look.icon ? <Icon name={look.icon} size={10} color={look.ink} /> : <Text style={{ color: look.ink, fontSize: 10, fontWeight: "600", fontFamily: SANS }}>{look.text}</Text>}
      </View>
    </View>
  );
}

/** Where a piece of work sits on the swarm's clock, as shares of it; null before it started. */
type Span = { from: number; to: number; live: boolean } | null;

function spanOf(startMs: number, endMs: number, at: string | null, secs: number | null, live: boolean): Span {
  const t0 = at ? Date.parse(at) : Number.NaN;
  const total = endMs - startMs;
  if (!Number.isFinite(t0) || !(total > 0)) return null;
  const t1 = secs != null ? t0 + secs * 1000 : live ? endMs : t0;
  const from = Math.max(0, Math.min(1, (t0 - startMs) / total));
  return { from, to: Math.max(from, Math.min(1, (t1 - startMs) / total)), live: live && secs == null };
}

/**
 * One lane of the swarm's waterfall (Kobra's trace): a hairline track as long as the swarm has run,
 * with the step's bar where it ran. A bar still running grows with the clock and breathes.
 */
function Lane({ c, span, tone, breathe }: { c: Colors; span: Span; tone: string; breathe: Animated.Value }) {
  const still = useStillLoops();
  if (!span) return null;
  const width = `${Math.max(1.5, (span.to - span.from) * 100)}%`;
  const grow: ViewStyle | null = WEB ? ({ transitionProperty: "left, width", transitionDuration: "950ms", transitionTimingFunction: "linear" } as unknown as ViewStyle) : null;
  const bar = { position: "absolute", top: 0, bottom: 0, left: `${span.from * 100}%`, width, borderRadius: 2, backgroundColor: tone } as ViewStyle;
  return (
    <View style={{ height: 4, marginTop: 3, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.06) }}>
      {WEB ? (
        <View ref={cssMotion("data-faro-lane", span.live && !still)} style={[bar, grow]} />
      ) : (
        <Animated.View style={[bar, span.live && !still ? { opacity: breathe.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.55, 1, 0.55] }) } : null]} />
      )}
    </View>
  );
}

const laneTone = (c: Colors, state: HiveStep["state"] | "plan"): string =>
  state === "ok" || state === "plan" ? (state === "plan" ? c.accent : c.statusSuccess) : state === "failed" ? c.statusDanger : state === "check" ? c.statusWarning : c.accent;

/** The plan's lane, ticking on its own while the planner works. */
function PlanLane({ c, from, to, live, planner, breathe }: { c: Colors; from: string; to: string | null; live: boolean; planner: HiveView["planner"]; breathe: Animated.Value }) {
  const now = useNow(1_000, live && planner.state === "run");
  const startMs = Date.parse(from);
  const endMs = to ? Date.parse(to) : now;
  const span: Span =
    Number.isFinite(startMs) && endMs > startMs
      ? { from: 0, to: Math.min(1, planner.secs != null ? (planner.secs * 1000) / (endMs - startMs) : planner.state === "run" ? 1 : 0), live: planner.state === "run" }
      : null;
  return <Lane c={c} span={span} tone={planner.state === "failed" ? c.statusDanger : c.accent} breathe={breathe} />;
}

/** A step's lane: it ticks alone while the swarm runs, so the rest of the card stays still. */
function StepLane({ c, from, to, live, at, secs, running, tone, breathe }: { c: Colors; from: string; to: string | null; live: boolean; at: string | null; secs: number | null; running: boolean; tone: string; breathe: Animated.Value }) {
  const now = useNow(1_000, live);
  const startMs = Date.parse(from);
  const endMs = to ? Date.parse(to) : now;
  return <Lane c={c} span={spanOf(startMs, endMs, at, secs, live && running)} tone={tone} breathe={breathe} />;
}

function StepRow({ c, step, index, look, onOpen, from, to, live, breathe }: { c: Colors; step: HiveStep; index: number; look: CellLook; onOpen: (() => void) | null; from: string; to: string | null; live: boolean; breathe: Animated.Value }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const time = step.secs != null ? clockOf(step.secs * 1000) : null;
  // What its models spent on it (1.21): dollars when they report a price, else tokens.
  const cost = step.spend ? (step.spend.usd !== null ? usdText(step.spend.usd) : t("{n} tokens", { n: tokenText(step.spend.tokens) })) : null;
  const files = step.files.length ? step.files.slice(0, 2).join(", ") + (step.files.length > 2 ? ` +${step.files.length - 2}` : "") : null;
  const after = step.needs.length && step.state === "wait" ? t("after {steps}", { steps: step.needs.map((n) => n + 1).join(", ") }) : null;
  const body = (hovered: boolean) => (
    <View style={{ flexDirection: "row", gap: 10, paddingVertical: 7, paddingHorizontal: 8, borderRadius: 10, backgroundColor: hovered ? k.hover : "transparent" }}>
      <View style={{ paddingTop: 1 }}>
        <MiniHex c={c} look={look} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={2} style={{ color: step.state === "skipped" ? c.foregroundMuted : c.foreground, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>
          {step.text}
        </Text>
        {step.model || time || cost || after ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {step.model ? <ModelMark c={c} vendor={step.vendor} model={step.model} size={11} /> : null}
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
              {[named(step.model), time, cost, after].filter(Boolean).join(" · ")}
            </Text>
          </View>
        ) : null}
        {files ? (
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, opacity: 0.8, fontSize: 11, fontFamily: MONO }}>
            {files}
          </Text>
        ) : null}
        {step.note ? (
          <Text numberOfLines={2} style={{ color: step.state === "failed" ? c.statusDanger : c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {step.note}
          </Text>
        ) : null}
        <StepLane c={c} from={from} to={to} live={live} at={step.at} secs={step.secs} running={step.state === "run" || step.state === "check"} tone={laneTone(c, step.state)} breathe={breathe} />
      </View>
      {onOpen ? <Icon name="ChevronRight" size={14} color={hovered ? c.foreground : c.foregroundMuted} /> : null}
    </View>
  );
  if (!onOpen) return <View accessibilityLabel={`${index + 1}. ${step.text}`}>{body(false)}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t("Open step {n}: {text}", { n: index + 1, text: step.text })} onPress={onOpen}>
      {(st) => body(!!(st as Hover).hovered)}
    </Pressable>
  );
}

/**
 * The card's one line on where it stands, in the interface's language: built here from the state
 * (the daemon's English line has numbers in it), except for an error or a stop, which it words.
 */
function hiveMessage(h: HiveView, t: ReturnType<typeof useT>): string {
  const line = hiveLine(h.steps);
  // The ladder (shared/hive.ts): how many steps a second turn or a stronger model saved.
  const ok = h.steps.filter((s) => s.state === "ok");
  const fixed = ok.filter((s) => s.rung === "repair").length;
  const up = ok.filter((s) => s.rung === "escalate").length;
  const saved = [fixed ? t("{count} fixed after the check", { count: fixed }) : "", up ? t("{count} by a stronger model", { count: up }) : ""].filter(Boolean).join(", ");
  const ladder = (text: string) => (saved ? `${text.replace(/\.$/, "")} (${saved}).` : text);
  if (h.state === "failed" || h.state === "stopped" || h.message.startsWith("Stopping")) return t(h.message);
  if (h.state === "planning" && h.message.startsWith("Faro's lint")) return t(h.message);
  if (h.state === "planning" && h.planner.state === "ok" && h.check) return t("Checking your branch before the workers start: {command}", { command: h.check });
  if (h.state === "planning") return t("The planner is splitting the task.");
  if (h.state === "checking") return h.check ? t("Checking the merged work: {command}", { command: h.check }) : t("Checking the merged work.");
  if (h.state === "done") return ladder(t(h.check ? "All {total} steps merged and the check passes." : "All {total} steps merged. The repo has no check Faro may run: review it.", { total: line.total }));
  if (h.state === "partial") {
    return ladder(
      h.final && !h.final.ok
        ? t("{done} of {total} merged, but the check fails on the whole.", { done: line.done, total: line.total })
        : t("{done} of {total} merged; {failed} didn't make it.", { done: line.done, total: line.total, failed: line.failed }),
    );
  }
  return line.running
    ? t(line.running === 1 ? "1 cheap model at work, in its own worktree." : "{count} cheap models at work, each in its own worktree.", { count: line.running })
    : t("Merging each step as it passes.");
}

/**
 * What Faro's gates found before and around the steps (1.20): the plan's lint, a check that
 * already fails or flakes on your branch, a plan with nothing to run side by side.
 */
function gateLine(g: HiveView["gates"][number], t: ReturnType<typeof useT>): string {
  switch (g.k) {
    case "lint-fixed":
      return g.n === 1 ? t("The planner fixed a gap Faro's lint found.") : t("The planner fixed {count} gaps Faro's lint found.", { count: g.n });
    case "unscoped":
      return g.n === 1 ? t("1 step names no files: it runs alone.") : t("{count} steps name no files: each runs alone.", { count: g.n });
    case "cycle":
      return t("Some steps wait for each other in a circle: they run in plan order.");
    case "unknown":
      return g.n === 1 ? t("1 path in the plan isn't in the repo.") : t("{count} paths in the plan aren't in the repo.", { count: g.n });
    case "serial":
      return t("The steps touch the same files: one runs at a time, so a swarm saves little here.");
    case "base-flaky":
      return t("The check failed once on your branch, then passed: it may be flaky.");
    case "base-red":
      return t("The check fails on your branch, before any step.");
  }
}

// ── The card ──────────────────────────────────────────────────────────────────────────────────

/** The swarm whose worktree this workspace is; null for every other workspace. Polls while it runs. */
export function useHive(workspaceId: string, hostId: string): HiveView | null {
  const read = useRpc(hiveRead);
  const q = useQuery({
    queryKey: ["faro-hive", hostId, workspaceId],
    queryFn: () => read({ workspaceId }),
    refetchInterval: (query) => {
      const h = query.state.data?.hive;
      return h && LIVE.has(h.state) ? 2_000 : false;
    },
    staleTime: 1_500,
    retry: 0,
  });
  return q.data?.hive ?? null;
}

/** The elapsed words for a clock at `now`: the time so far, or how long it took. */
function elapsedOf(from: string, to: string | null, now: number): string {
  const start = Date.parse(from);
  const end = to ? Date.parse(to) : now;
  return Number.isFinite(start) ? clockOf(Math.max(0, end - start)) : "";
}

/**
 * A ticking elapsed line. The shared second lives here, in a leaf, so the swarm's card (the
 * honeycomb, its rows and its buttons) doesn't re-render every second while it runs.
 */
function ClockRoll({ from, to, live, size, weight, color }: { from: string; to: string | null; live: boolean; size: number; weight?: "400"; color: string }) {
  const now = useNow(1_000, live);
  const text = elapsedOf(from, to, now);
  return text ? <RollNumber value={text} size={size} weight={weight} color={color} /> : null;
}

function ClockLine({ from, to, live, prefix, style }: { from: string; to: string | null; live: boolean; prefix?: string; style: TextStyle }) {
  const now = useNow(1_000, live);
  const text = elapsedOf(from, to, now);
  return <Text style={style}>{`${prefix ?? ""}${text}`}</Text>;
}

/** Kobra's run header: a few numbers side by side, each rolling to its new value. */
function Stats({ c, items }: { c: Colors; items: ReadonlyArray<{ key: string; label: string; value: string; tone?: string }> }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ flexDirection: "row", borderRadius: 12, backgroundColor: k.well, ...({ borderWidth: 1, borderColor: k.line } as ViewStyle) }}>
      {items.map((it, i) => (
        <View key={it.key} style={{ flex: 1, minWidth: 0, paddingVertical: 8, paddingHorizontal: 10, gap: 2, borderLeftWidth: i ? 1 : 0, borderLeftColor: k.line }}>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
            {it.label}
          </Text>
          <RollNumber value={it.value} size={16} color={it.tone ?? c.foreground} />
        </View>
      ))}
    </View>
  );
}

export function SwarmCard({ c, workspaceId, hostId, navigation, onChanges }: { c: Colors; workspaceId: string; hostId: string; navigation: Navigation; onChanges: () => void }) {
  const hive = useHive(workspaceId, hostId);
  const cc = useMemo(() => swarmColors(c), [c]);
  if (!hive) return null;
  return <SwarmBody c={cc} hive={hive} hostId={hostId} navigation={navigation} onChanges={onChanges} />;
}

function SwarmBody({ c, hive, hostId, navigation, onChanges }: { c: Colors; hive: HiveView; hostId: string; navigation: Navigation; onChanges: () => void }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const stop = useRpc(hiveStop);
  const [stopping, setStopping] = useState(false);
  const [all, setAll] = useState(false);
  const [output, setOutput] = useState(false);
  const [graphMode, setGraphMode] = useState<"hex" | "dag">("hex");
  const stepDiff = useRpc(hiveStepDiff);
  const retry = useRpc(hiveRetry);
  // 1.23: a DAG pill opens that step's diff (review before merge); the drawer still opens its agent.
  const [diff, setDiff] = useState<(StepDiffPayload & { agentId: string | null }) | null>(null);
  const [retrying, setRetrying] = useState(false);
  const live = LIVE.has(hive.state);
  const cooling = hive.steps.filter((s) => s.rate && Date.parse(s.rate.until) > Date.now()).length;
  const line = hiveLine(hive.steps);
  const breathe = useLoop(live, 1600, true);
  const open = useMemo(() => (navigation ? (agentId: string) => navigation.openAgent({ agentId, serverId: hostId }) : null), [navigation, hostId]);

  const cells = useMemo(() => {
    const out: CellLook[] = [plannerLook(c, hive, t, open)];
    if (hive.steps.length) hive.steps.forEach((s, i) => out.push(stepLook(c, s, i, t, open)));
    else if (hive.state === "planning") {
      for (let i = 0; i < Math.max(3, hive.size); i++) out.push({ key: `g${i}`, fill: c.foreground, fillOpacity: 0.08, ink: c.foregroundMuted, ping: null, pop: "ghost", tip: t("A cheap model, waiting for the plan"), ghost: true });
    }
    return out;
  }, [c, hive, t, open]);

  const tag = STATE_TAG[hive.state];
  const rows = all ? hive.steps : hive.steps.slice(0, FIRST_ROWS);
  const people = [{ vendor: hive.planner.vendor, model: hive.planner.model }, ...hive.steps.map((s) => ({ vendor: s.vendor, model: s.model }))];
  const models = new Set(people.map((p) => p.model).filter(Boolean)).size;
  const message = hiveMessage(hive, t);
  const plannerName = named(hive.planner.model);
  const plannerTime = hive.planner.secs != null ? clockOf(hive.planner.secs * 1000) : null;
  const baseRed = hive.gates.some((g) => g.k === "base-red");

  return (
    <Card c={c} padded={false} glow={false}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 46, paddingVertical: 8, paddingLeft: 14, paddingRight: 10 }}>
        <Icon name="Hexagon" size={16} color={c.accent} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: T.body, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
          {t("Swarm")}
        </Text>
        <ClockRoll from={hive.startedAt} to={hive.endedAt} live={live} size={12} weight="400" color={c.foregroundMuted} />
        <View style={{ flex: 1 }} />
        {hive.steps.length ? (
          <Segmented
            c={c}
            stretch={false}
            label={t("Swarm view")}
            options={[
              { key: "hex", label: t("Honeycomb") },
              { key: "dag", label: t("DAG") },
            ]}
            value={graphMode}
            onChange={(v) => setGraphMode(v as "hex" | "dag")}
          />
        ) : null}
        <ModelStack c={c} models={people} size={20} max={4} />
        <SwapIn k={hive.state}>
          <Tag c={c} label={t(tag.label)} tone={tag.tone(c)} icon={tag.icon} />
        </SwapIn>
      </View>
      <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
        {hive.steps.length ? (
          <Stats
            c={c}
            items={[
              { key: "merged", label: t("Merged"), value: `${line.done}/${line.total}`, tone: line.done && line.done === line.total ? c.statusSuccess : undefined },
              { key: "work", label: t("Working"), value: String(line.running), tone: line.running ? c.accent : undefined },
              { key: "failed", label: t("Missed"), value: String(line.failed), tone: line.failed ? c.statusDanger : undefined },
              // What it cost, once a model reported a turn (1.21); the header already shows who works.
              hive.spend
                ? { key: "spent", label: hive.spend.usd !== null ? t("Spent") : t("Tokens"), value: hive.spend.usd !== null ? usdText(hive.spend.usd) : tokenText(hive.spend.tokens) }
                : { key: "models", label: t("Models"), value: String(models) },
            ]}
          />
        ) : null}
        {graphMode !== "dag" ? <RateSummary c={c} count={cooling} /> : null}
        {graphMode === "dag" && hive.steps.length ? (
          <HiveDagView
            c={c}
            steps={hive.steps}
            onSelectStep={(idx: number) => {
              if (diff?.stepIndex === idx) return setDiff(null);
              const agentId = hive.steps[idx]?.agentId ?? null;
              void stepDiff({ id: hive.id, stepIndex: idx })
                .then((r) => (r.ok && r.diff ? setDiff({ ...r.diff, agentId }) : agentId && open ? open(agentId) : toast.show(t(r.message))))
                .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
            }}
            onRetryFailed={
              live || retrying
                ? undefined
                : () => {
                    setRetrying(true);
                    void retry({ id: hive.id })
                      .then((r) => {
                        toast.show(t(r.message));
                        void queryClient.invalidateQueries({ queryKey: ["faro-hive", hostId, hive.workspaceId] });
                      })
                      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
                      .finally(() => setRetrying(false));
                  }
            }
          />
        ) : (
          <Honeycomb c={c} cells={cells} live={live} />
        )}
        {graphMode === "dag" && diff ? (
          <StepDiffDrawer c={c} diff={diff} onClose={() => setDiff(null)} onOpenAgent={diff.agentId && open ? () => open(diff.agentId!) : undefined} />
        ) : null}
        {hive.steps.length ? <Progress c={c} done={line.done} running={line.running} total={line.total} /> : null}
        <SwapIn k={message} rise={4}>
          <Text accessibilityLiveRegion="polite" style={{ color: hive.state === "failed" ? c.statusDanger : c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {message}
          </Text>
        </SwapIn>
        {hive.gates.filter((g) => g.k !== "base-red").length ? (
          <View style={{ gap: 3 }}>
            {hive.gates
              .filter((g) => g.k !== "base-red")
              .map((g) => (
                <View key={g.k} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                  <Icon name={g.k === "lint-fixed" ? "Wrench" : g.k === "serial" ? "ListOrdered" : "TriangleAlert"} size={12} color={g.k === "lint-fixed" ? c.foregroundMuted : c.statusWarning} />
                  <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{gateLine(g, t)}</Text>
                </View>
              ))}
          </View>
        ) : null}
        <Shake k={hive.final ? (hive.final.ok ? "ok" : "fail") : "none"} on={!!hive.final && !hive.final.ok}>
        {hive.final ? (
          <View style={{ gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={hive.final.ok ? t("The check passes on the whole") : baseRed ? t("The check fails on your branch. Show its output") : t("The check fails on the whole. Show its output")}
              disabled={hive.final.ok || !hive.final.output}
              onPress={() => setOutput((v) => !v)}
              style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34, paddingHorizontal: 10, borderRadius: 10, backgroundColor: alpha(hive.final.ok ? c.statusSuccess : c.statusDanger, 0.12) }}
            >
              <Icon name={hive.final.ok ? "CircleCheck" : "CircleX"} size={14} color={hive.final.ok ? c.statusSuccess : c.statusDanger} />
              <Text numberOfLines={1} style={{ flex: 1, color: hive.final.ok ? c.statusSuccess : c.statusDanger, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
                {hive.final.ok ? t("The check passes on the whole") : baseRed ? t("The check fails on your branch") : t("The check fails on the whole")}
              </Text>
              {!hive.final.ok && hive.final.output ? <Icon name="ChevronDown" size={13} color={c.statusDanger} /> : null}
            </Pressable>
            <Fold open={output && !hive.final.ok} gap={0}>
              <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 16, fontFamily: MONO, padding: 10, borderRadius: 10, backgroundColor: neutral(isLight(c.surface0)).code }}>
                {hive.check ? `$ ${hive.check}
${hive.final.output}` : hive.final.output}
              </Text>
            </Fold>
          </View>
        ) : null}
        </Shake>
        {hive.steps.length ? (
          <View style={{ marginHorizontal: -8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingBottom: 2 }}>
              <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11, fontWeight: "500", fontFamily: SANS }}>{t("Timeline")}</Text>
              <ClockLine
                from={hive.startedAt}
                to={hive.endedAt}
                live={live}
                prefix="0:00 – "
                style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}
              />
            </View>
            <View style={{ flexDirection: "row", gap: 10, paddingVertical: 7, paddingHorizontal: 8 }}>
              <View style={{ paddingTop: 1 }}>
                <MiniHex c={c} look={plannerLook(c, hive, t, null)} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>{t("The plan")}</Text>
                {plannerName || plannerTime ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {hive.planner.model ? <ModelMark c={c} vendor={hive.planner.vendor} model={hive.planner.model} size={11} /> : null}
                    <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
                      {[plannerName, plannerTime].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                ) : null}
                <PlanLane c={c} from={hive.startedAt} to={hive.endedAt} live={live} planner={hive.planner} breathe={breathe} />
              </View>
            </View>
            {rows.map((s, i) => (
              <StepRow
                key={i}
                c={c}
                step={s}
                index={i}
                look={stepLook(c, s, i, t, null)}
                onOpen={s.agentId && open ? () => open(s.agentId!) : null}
                from={hive.startedAt}
                to={hive.endedAt}
                live={live}
                breathe={breathe}
              />
            ))}
            {hive.steps.length > FIRST_ROWS ? (
              <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} style={{ paddingVertical: 6, paddingHorizontal: 8 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{all ? t("Show fewer") : t("Show all {count} steps", { count: hive.steps.length })}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
      <CardFoot c={c}>
        {hive.planner.agentId && open ? <Button c={c} size="xs" variant="secondary" icon="Map" label={t("The plan")} onPress={() => open(hive.planner.agentId!)} /> : null}
        {hive.steps.some((s) => s.state === "ok") ? <Button c={c} size="xs" variant="secondary" icon="GitCompare" label={t("Review changes")} onPress={onChanges} /> : null}
        <View style={{ flex: 1 }} />
        {live ? (
          <Button
            c={c}
            size="xs"
            variant="ghost"
            icon="Square"
            label={t("Stop")}
            busy={stopping}
            accessibilityLabel={t("Stop the swarm now: the models at work are archived")}
            onPress={() => {
              setStopping(true);
              void stop({ id: hive.id })
                .then((r) => {
                  toast.show(t(r.message));
                  void queryClient.invalidateQueries({ queryKey: ["faro-hive", hostId, hive.workspaceId] });
                })
                .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
                .finally(() => setStopping(false));
            }}
          />
        ) : null}
      </CardFoot>
    </Card>
  );
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────

/** How many cheap models build at once, in Home's chip row. */
export function HiveSize({ c, size, onSize, narrow }: { c: Colors; size: number; onSize: (n: number) => void; narrow: boolean }) {
  const t = useT();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
      {narrow ? null : <Icon name="Hexagon" size={14} color={c.accent} />}
      <Segmented
        c={c}
        stretch={false}
        label={t("Models at once")}
        options={HIVE_SIZES.map((n) => ({ key: String(n), label: String(n) }))}
        value={String(size)}
        onChange={(n) => onSize(Number(n))}
      />
      <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("at once")}</Text>
    </View>
  );
}

const HOW: ReadonlyArray<{ icon: string; title: string; text: string }> = [
  { icon: "Map", title: "Plan", text: "A planner one tier down splits the task into small steps, with their files and what each waits for." },
  { icon: "Hexagon", title: "Build", text: "Up to {count} cheap models at once, each in its own worktree, spread across your subscriptions." },
  { icon: "FlaskConical", title: "Check", text: "Each step runs the project check. A miss gets one more turn, then a model a tier up; what passes is merged into the swarm's worktree." },
  { icon: "GitMerge", title: "Land", text: "The whole gets a last check and one notification. Your branch is untouched and nothing is pushed." },
];

/** Under Home's why line in Swarm mode: the four phases, lit one after another. */
export function HiveHow({ c, light, open, size }: { c: Colors; light: boolean; open: boolean; size: number }) {
  const t = useT();
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const wave = useLoop(open, 4200, true);
  const still = useStillLoops();
  return (
    <Fold open={open} gap={10}>
      <View style={{ alignSelf: "center", width: "100%", maxWidth: 560, flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 8, borderRadius: 16, ...homeGlass(light, 1, 24, 1.6) } as ViewStyle}>
        {HOW.map((h, i) => (
          <View key={h.title} style={{ flexGrow: 1, flexBasis: 220, flexDirection: "row", gap: 10, padding: 8 }}>
            <Animated.View
              ref={WEB ? cssMotion("data-faro-wave", open && !still, waveVars(waveAt(i, HOW.length), 4200)) : undefined}
              style={{ width: 26, height: (26 * ROOT3) / 2, alignItems: "center", justifyContent: "center", opacity: still ? 1 : WEB ? 0.35 : waveOpacity(wave, i, HOW.length) }}
            >
              <HexShape w={26} color={c.accent} />
              <View style={{ zIndex: 1 }}>
                <Icon name={h.icon} size={12} color="#FFFFFF" />
              </View>
            </Animated.View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: g.ink, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{`${i + 1}. ${t(h.title)}`}</Text>
              <Text style={{ color: g.ink2, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{t(h.text, { count: size })}</Text>
            </View>
          </View>
        ))}
      </View>
    </Fold>
  );
}
