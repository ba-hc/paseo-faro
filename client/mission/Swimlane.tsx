/**
 * 1.25 Swimlane: one orchestrated job drawn as a calm Gantt on four tracks. You hand a job to the main
 * session, the main session briefs an orchestrator and sleeps, the orchestrator holds one turn open while
 * its workers build, check, review and fix, and the main session wakes once when the orchestrator ends.
 *
 * The layout math is pure (./swimlane-math, re-exported here); the pieces live in ./swimlane-parts.
 * Nothing renders without a snapshot, so a Mission Control with no orchestrated job gains no height.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import type { SwimlaneSnapshot, SwimlaneSpan } from "../../shared/swimlane";
import { useT } from "../i18n";
import { R, SANS, alpha, isLight, legible, neutral, type Colors, type Hover } from "../tokens";
import { Dot, dataAttr, edge, ring, useEase, useReducedMotion } from "../ui";
import { depthTokens, specularTop } from "../ui/depth";
import { SWIMLANE_WORKER_ROWS, barFrac, fmtDur, isLive, orchestratorSegments, pct, swimlaneMetric, swimlaneVisible, swimlaneWindow } from "./swimlane-math";
import { LANE_H, Legend, MICRO, MainLane, NUM, OrchLane, Track, WORKER_H, WorkerRow, spanSummary } from "./swimlane-parts";

export * from "./swimlane-math";

const WEB = Platform.OS === "web";

export function Swimlane({ c, snapshot, compact = false, now: nowProp }: { c: Colors; snapshot: SwimlaneSnapshot | null | undefined; compact?: boolean; now?: number }) {
  const t = useT();
  const reduce = useReducedMotion();
  const now = nowProp ?? snapshot?.nowMs ?? 0;
  const live = !!snapshot && isLive(snapshot);
  const [open, setOpen] = useState<boolean | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [allWorkers, setAllWorkers] = useState(false);
  const ease = useEase("transform, opacity, background-color", 200);
  if (!swimlaneVisible(snapshot, now)) return null;

  const s = snapshot;
  const expanded = open ?? live;
  const light = isLight(c.surface0);
  const k = neutral(light);
  const { t0, total } = swimlaneWindow(s);
  const at = (span: Pick<SwimlaneSpan, "startMs" | "endMs">) => barFrac(span.startMs, span.endMs, t0, total, s.nowMs);
  const labelW = compact ? 74 : 104;
  const metric = swimlaneMetric(s);
  const workerText = metric.workers === 1 ? t("1 worker") : t("{n} workers", { n: metric.workers });
  const wakeText = metric.wakeups > 0 ? t("1 wake-up") : t("No wake-up yet");
  const pill = `${metric.duration} · ${workerText} · ${wakeText}`;

  const user = s.spans.find((x) => x.layer === "user");
  const mains = s.spans.filter((x) => x.layer === "main" && !x.wakeup);
  const wake = s.spans.find((x) => x.layer === "main" && x.wakeup);
  const orch = s.spans.find((x) => x.layer === "orchestrator");
  const workers = s.spans.filter((x) => x.layer === "worker");
  const shownWorkers = allWorkers ? workers : workers.slice(0, SWIMLANE_WORKER_ROWS);
  const segs = orchestratorSegments(s);
  const trigger = user ? at({ startMs: user.startMs, endMs: user.startMs }).left : 0;
  const hotSpan = hot ? workers.find((w) => w.id === hot) : undefined;
  const pressEase: ViewStyle = reduce ? {} : ease;
  // The main session: solid while it briefs the orchestrator, then asleep until the one wake-up.
  const mainBars = mains.map((m) => {
    const briefEnd = orch ? Math.min(orch.startMs, m.endMs ?? s.nowMs) : (m.endMs ?? s.nowMs);
    return { id: m.id, ...at({ startMs: m.startMs, endMs: briefEnd }), sleep: at({ startMs: briefEnd, endMs: m.endMs }) };
  });

  const header = (
    <Pressable
      ref={WEB ? (dataAttr("data-faro-press", "") as never) : undefined}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={`${expanded ? t("Hide orchestration") : t("Show orchestration")}: ${s.title}. ${pill}`}
      onPress={() => setOpen(!expanded)}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: (st as Hover).hovered ? k.hover : "transparent" } as ViewStyle, pressEase]}
    >
      <Dot color={live ? c.accent : c.foregroundMuted} live={live && !reduce} size={6} />
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, ...MICRO }}>
        {t("Orchestration")}
      </Text>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
        {s.title}
      </Text>
      <View style={{ height: 22, paddingHorizontal: 9, borderRadius: R.chip, justifyContent: "center", backgroundColor: k.well, ...ring(k.line2) }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11.5, fontWeight: "500", fontFamily: SANS, ...NUM }}>
          {pill}
        </Text>
      </View>
      <View style={[{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }, pressEase]}>
        <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
      </View>
    </Pressable>
  );

  return (
    <View
      testID="faro-mission-swimlane"
      ref={WEB ? (dataAttr("data-faro-depth", "surface") as never) : undefined}
      accessibilityLabel={`${t("Orchestration")}: ${s.title}. ${pill}`}
      style={{ marginBottom: 16, borderRadius: 12, backgroundColor: k.raised, overflow: "hidden", ...edge(`${specularTop(light)}, ${depthTokens(c.surface0, c.accent).surface.shadow}`) }}
    >
      {header}
      {expanded ? (
        <View style={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12, gap: 6, borderTopWidth: 1, borderTopColor: k.line2 }}>
          {/* Time axis: 0, the midpoint, the total. */}
          <View style={{ flexDirection: "row", alignItems: "center", height: 18 }}>
            <View style={{ width: labelW }} />
            <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between" }}>
              {["0", fmtDur(total / 2), fmtDur(total)].map((label, i) => (
                <Text key={`axis-${i}`} style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS, ...NUM }}>
                  {label}
                </Text>
              ))}
            </View>
          </View>

          <View style={{ position: "relative", gap: 4 }}>
            {/* The trigger: a hairline from your request down through every track. */}
            <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: labelW, right: 0 }}>
              <View style={{ position: "absolute", top: 0, bottom: 0, left: pct(trigger), width: 1, backgroundColor: k.line }} />
              {wake ? <View style={{ position: "absolute", top: LANE_H, bottom: 0, left: pct(at(wake).left), width: 1, backgroundColor: alpha(c.accent, 0.55) }} /> : null}
            </View>

            <Track c={c} label={t("You")} labelW={labelW} height={LANE_H}>
              {user ? (
                <View pointerEvents="none" style={{ position: "absolute", left: pct(trigger), top: LANE_H / 2 - 4, marginLeft: -4, width: 8, height: 8, borderRadius: 4, backgroundColor: c.foreground }} accessibilityLabel={t("Request")} />
              ) : null}
            </Track>

            <Track c={c} label={t("Main session")} labelW={labelW} height={LANE_H}>
              <MainLane c={c} t={t} brief={mainBars} wake={wake ? at(wake) : null} />
            </Track>

            <Track c={c} label={t("Orchestrator")} labelW={labelW} height={LANE_H}>
              <OrchLane c={c} t={t} segs={segs.map((seg) => ({ ...seg, ...at(seg) }))} />
            </Track>

            <View style={{ flexDirection: "row" }}>
              <Text numberOfLines={1} style={{ width: labelW, paddingRight: 10, paddingTop: 3, color: c.foregroundMuted, ...MICRO }}>
                {t("Workers")}
              </Text>
              <View style={{ flex: 1, gap: 3 }}>
                {shownWorkers.length === 0 ? (
                  <Text style={{ height: WORKER_H, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("No workers yet")}</Text>
                ) : (
                  shownWorkers.map((w) => (
                    <WorkerRow
                      key={w.id}
                      c={c}
                      span={w}
                      at={at(w)}
                      label={spanSummary(t, w, s.nowMs)}
                      dim={!!hot && hot !== w.id}
                      compact={compact}
                      now={s.nowMs}
                      ease={pressEase}
                      onHot={(on) => setHot((cur) => (on === "toggle" ? (cur === w.id ? null : w.id) : on ? w.id : cur === w.id ? null : cur))}
                    />
                  ))
                )}
              </View>
            </View>
          </View>

          {/* One fixed-height detail line: hovering a worker fills it, so nothing below ever moves. */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 20 }}>
            <View style={{ width: labelW }} />
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: hotSpan ? c.foreground : c.foregroundMuted, fontSize: 11, fontFamily: SANS, ...NUM }}>
              {hotSpan ? spanSummary(t, hotSpan, s.nowMs) : t("Hover or focus a worker for details")}
            </Text>
            {workers.length > SWIMLANE_WORKER_ROWS ? (
              <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setAllWorkers((v) => !v)}>
                <Text style={{ color: legible(c.accent, c), fontSize: 11.5, fontWeight: "500", fontFamily: SANS, ...NUM }}>
                  {allWorkers ? t("Show less") : t("{n} more", { n: workers.length - SWIMLANE_WORKER_ROWS })}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <Legend c={c} t={t} inset={labelW} />
        </View>
      ) : null}
    </View>
  );
}
