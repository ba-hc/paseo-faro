/**
 * 1.25 Swimlane pieces (client/mission/Swimlane.tsx composes them): the tints, a labelled track, an absolutely
 * placed bar, the main session's lane with its one wake-up, the orchestrator's phase-split turn, a worker row
 * and the legend. React Native primitives only.
 */
import type { ReactNode } from "react";
import { Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import type { SwimlaneSpan } from "../../shared/swimlane";
import type { Translate } from "../i18n";
import { MONO, R, SANS, alpha, isLight, legible, neutral, type Colors } from "../tokens";
import { ring } from "../ui";
import { fmtDur, pct, workerRole, type OrchSegment } from "./swimlane-math";

/** 10.5 px uppercase micro-label with +0.07em tracking. */
export const MICRO = { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.07 * 10.5, textTransform: "uppercase", fontFamily: SANS } as const;
export const NUM: TextStyle = { fontVariant: ["tabular-nums"] };
export const LANE_H = 22;
export const BAR_H = 12;
export const WORKER_H = 18;

type Frac = { left: number; width: number };

/** The orchestrator's tints: brief solid ink, wait a hairline outline, check/review tinted glass, fix amber. */
export function phaseLook(c: Colors, phase: OrchSegment["phase"]): ViewStyle {
  const k = neutral(isLight(c.surface0));
  switch (phase) {
    case "brief":
      return { backgroundColor: alpha(c.foreground, 0.78) };
    case "wait":
      return { backgroundColor: "transparent", ...ring(k.line) };
    case "fix":
      return { backgroundColor: alpha(c.statusWarning, 0.24), ...ring(alpha(c.statusWarning, 0.55)) };
    default:
      return { backgroundColor: alpha(c.accent, phase === "review" ? 0.24 : 0.16), ...ring(alpha(c.accent, 0.38)) };
  }
}

function workerLook(c: Colors, span: SwimlaneSpan): ViewStyle {
  const k = neutral(isLight(c.surface0));
  if (span.status === "error") return { backgroundColor: alpha(c.statusDanger, 0.2), ...ring(alpha(c.statusDanger, 0.55)) };
  if (span.status === "running") return workerRole(span) === "fix" ? phaseLook(c, "fix") : { backgroundColor: alpha(c.accent, 0.2), ...ring(alpha(c.accent, 0.45)) };
  return { backgroundColor: alpha(c.foreground, 0.1), ...ring(k.line) };
}

export const PHASE_LABEL: Readonly<Record<OrchSegment["phase"], string>> = { brief: "Briefing", wait: "Waiting", check: "Checks", review: "Review", fix: "Fix" };
const ROLE_LABEL: Readonly<Record<ReturnType<typeof workerRole>, string>> = { build: "Build", check: "Checks", review: "Review", fix: "Fix" };

/** A worker in one line: label · role · model · duration · state · files. Its tooltip and accessibility label. */
export function spanSummary(t: Translate, s: SwimlaneSpan, now: number): string {
  const dur = fmtDur((s.endMs ?? now) - s.startMs);
  const state = s.status === "running" ? t("Running") : s.status === "error" ? t("Failed") : t("Done");
  const files = s.files?.length ? ` · ${s.files.length === 1 ? t("1 file") : t("{n} files", { n: s.files.length })}` : "";
  return [s.label, t(ROLE_LABEL[workerRole(s)]), s.model, dur, state].filter(Boolean).join(" · ") + files;
}

/** One labelled track: a fixed label column, then the time track the bars sit in. */
export function Track({ c, label, labelW, height, children }: { c: Colors; label: string; labelW: number; height: number; children?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: height }}>
      <Text numberOfLines={1} style={{ width: labelW, paddingRight: 10, color: c.foregroundMuted, ...MICRO }}>
        {label}
      </Text>
      <View style={{ flex: 1, height, position: "relative" }}>{children}</View>
    </View>
  );
}

/** An absolutely placed bar inside a track. */
export function Bar({ left, width, height, top, style, children }: Frac & { height: number; top: number; style: ViewStyle; children?: ReactNode }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: pct(left), width: pct(width), top, height, borderRadius: Math.min(R.badge, height / 2), overflow: "hidden", justifyContent: "center", ...style }}>
      {children}
    </View>
  );
}

/** The main session: solid while it briefs, a quiet hairline while it sleeps, then the one accent wake-up. */
export function MainLane({ c, t, brief, wake }: { c: Colors; t: Translate; brief: readonly (Frac & { id: string; sleep: Frac })[]; wake: Frac | null }) {
  const k = neutral(isLight(c.surface0));
  return (
    <>
      {brief.map((m) => (
        <View key={m.id} pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}>
          <Bar left={m.left} width={m.width} height={BAR_H} top={(LANE_H - BAR_H) / 2} style={{ backgroundColor: alpha(c.foreground, 0.78) }} />
          <View style={{ position: "absolute", left: pct(m.sleep.left), width: pct(m.sleep.width), top: LANE_H / 2, height: 1, backgroundColor: k.line }} />
        </View>
      ))}
      {wake ? (
        <>
          <Bar left={wake.left} width={wake.width} height={BAR_H} top={(LANE_H - BAR_H) / 2} style={{ backgroundColor: alpha(c.accent, 0.28), ...ring(alpha(c.accent, 0.6)) }} />
          <View pointerEvents="none" style={{ position: "absolute", top: 1, ...(wake.left > 0.7 ? { right: pct(1 - wake.left + 0.005) } : { left: pct(wake.left + 0.005) }) }}>
            <View style={{ height: 18, paddingHorizontal: 7, borderRadius: R.chip, justifyContent: "center", backgroundColor: k.raised, ...ring(alpha(c.accent, 0.5)) }}>
              <Text numberOfLines={1} style={{ color: legible(c.accent, c), fontSize: 10.5, fontWeight: "600", fontFamily: SANS, ...NUM }}>
                {t("1 wake-up")}
              </Text>
            </View>
          </View>
        </>
      ) : null}
    </>
  );
}

/** The orchestrator's single open turn, split optically by phase. */
export function OrchLane({ c, t, segs }: { c: Colors; t: Translate; segs: readonly (OrchSegment & Frac)[] }) {
  return (
    <>
      {segs.map((seg) => (
        <Bar key={`${seg.phase}-${seg.startMs}`} left={seg.left} width={seg.width} height={BAR_H + 4} top={(LANE_H - BAR_H - 4) / 2} style={phaseLook(c, seg.phase)}>
          {seg.phase === "wait" && seg.width > 0.28 ? (
            <Text numberOfLines={1} style={{ paddingHorizontal: 6, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
              {t("waiting · turn stays open")}
            </Text>
          ) : null}
        </Bar>
      ))}
    </>
  );
}

/** One worker: a compact bar, then its label, model chip and duration beside it (never on the tint). */
export function WorkerRow({
  c,
  span,
  at,
  label,
  dim,
  compact,
  now,
  ease,
  onHot,
}: {
  c: Colors;
  span: SwimlaneSpan;
  at: Frac;
  label: string;
  dim: boolean;
  compact: boolean;
  now: number;
  ease: ViewStyle;
  onHot: (on: boolean | "toggle") => void;
}) {
  const k = neutral(isLight(c.surface0));
  const tail = at.left + at.width > 0.62;
  return (
    <Pressable
      accessibilityRole="text"
      accessibilityLabel={label}
      onHoverIn={() => onHot(true)}
      onHoverOut={() => onHot(false)}
      onFocus={() => onHot(true)}
      onBlur={() => onHot(false)}
      onPress={() => onHot("toggle")}
      style={{ height: WORKER_H, position: "relative" }}
    >
      <Bar left={at.left} width={at.width} height={WORKER_H - 4} top={2} style={{ ...workerLook(c, span), opacity: dim ? 0.55 : 1, ...ease }} />
      <View pointerEvents="none" style={{ position: "absolute", top: 0, height: WORKER_H, justifyContent: "center", ...(tail ? { right: pct(1 - at.left), paddingRight: 6 } : { left: pct(at.left + at.width), paddingLeft: 6 }) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Text numberOfLines={1} style={{ maxWidth: compact ? 110 : 200, color: c.foreground, fontSize: 11, fontFamily: SANS }}>
            {span.label}
          </Text>
          {span.model && !compact ? (
            <View style={{ height: 15, paddingHorizontal: 5, borderRadius: 4, justifyContent: "center", backgroundColor: k.well, ...ring(k.line2) }}>
              <Text numberOfLines={1} style={{ maxWidth: 120, color: c.foregroundMuted, fontSize: 10, fontFamily: MONO }}>
                {span.model}
              </Text>
            </View>
          ) : null}
          <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS, ...NUM }}>{fmtDur((span.endMs ?? now) - span.startMs)}</Text>
        </View>
      </View>
    </Pressable>
  );
}

/** What each orchestrator tint means. */
export function Legend({ c, t, inset }: { c: Colors; t: Translate; inset: number }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, paddingLeft: inset }}>
      {(["brief", "wait", "check", "review", "fix"] as const).map((p) => (
        <View key={p} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 6, borderRadius: 2, ...phaseLook(c, p) }} />
          <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>{t(PHASE_LABEL[p])}</Text>
        </View>
      ))}
    </View>
  );
}
