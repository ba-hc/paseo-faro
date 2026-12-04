import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { computeHiveDag, DAG_BREAKPOINT, type DagStep, type RateWait } from "./hive-dag";
import { useT } from "./i18n";
import { ModelMark } from "./picker";
import { MONO, R, SANS, alpha, hairline, isLight, type Colors, type Hover } from "./tokens";
import { Button, useNow } from "./ui";

export type StepDiffPayload = {
  stepIndex: number;
  title: string;
  files: Array<{ path: string; adds: number; dels: number }>;
  patch: string;
  truncated?: boolean;
};

function stepTone(c: Colors, state: DagStep["state"], hasRate: boolean): string {
  if (hasRate) return c.statusWarning;
  if (state === "ok") return c.statusSuccess;
  if (state === "failed") return c.statusDanger;
  if (state === "run" || state === "check") return c.accent;
  return c.foregroundMuted;
}

/** Isolated 1-second rate-limit cooldown chip so timers never re-render the parent DAG. */
export function RateChip({ c, rate }: { c: Colors; rate: RateWait }) {
  const t = useT();
  const now = useNow(1_000);
  const [showErr, setShowErr] = useState(false);
  const ms = Math.max(0, Date.parse(rate.until) - now);
  const secs = Math.ceil(ms / 1000);
  const max = rate.maxAttempts ?? 6;
  return (
    <View style={{ gap: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Rate limited: attempt {a}/{m}, retry in {s}s", { a: rate.attempt, m: max, s: secs })}
        onPress={() => rate.lastError && setShowErr((v) => !v)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: R.badge,
          backgroundColor: alpha(c.statusWarning, 0.16),
        }}
      >
        <Icon name="Clock" size={10} color={c.statusWarning} />
        <Text style={{ color: c.statusWarning, fontSize: 10, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>
          {`${rate.attempt}/${max} · ${secs}s`}
        </Text>
      </Pressable>
      {showErr && rate.lastError ? (
        <Text numberOfLines={2} style={{ color: c.statusWarning, fontSize: 10, fontFamily: MONO }}>
          {rate.lastError}
        </Text>
      ) : null}
    </View>
  );
}

export function RateSummary({ c, count }: { c: Colors; count: number }) {
  const t = useT();
  if (count <= 0) return null;
  return (
    <View
      testID="faro-hive-rate-summary"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: R.control,
        backgroundColor: alpha(c.statusWarning, 0.12),
      }}
    >
      <Icon name="Timer" size={13} color={c.statusWarning} />
      <Text style={{ flex: 1, minWidth: 0, color: c.statusWarning, fontSize: 12, fontFamily: SANS }}>
        {count === 1 ? t("1 step cooling down after rate limit (auto-resuming).") : t("{n} steps cooling down after rate limit (auto-resuming).", { n: count })}
      </Text>
    </View>
  );
}

export function StepDiffDrawer({ c, diff, onClose, onOpenAgent }: { c: Colors; diff: StepDiffPayload | null; onClose: () => void; onOpenAgent?: () => void }) {
  const t = useT();
  if (!diff) return null;
  const light = isLight(c.surface0);
  return (
    <View
      testID="faro-step-diff-drawer"
      style={{
        borderRadius: R.card,
        borderWidth: 1,
        borderColor: hairline(c),
        backgroundColor: alpha(c.foreground, light ? 0.03 : 0.05),
        padding: 12,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
          {t("Step {n} diff · {title}", { n: diff.stepIndex + 1, title: diff.title })}
        </Text>
        {onOpenAgent ? <Button c={c} size="xs" variant="secondary" icon="SquareArrowOutUpRight" label={t("Open agent")} onPress={onOpenAgent} /> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Close diff")}
          onPress={onClose}
          style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="X" size={14} color={c.foregroundMuted} />
        </Pressable>
      </View>
      {diff.truncated ? (
        <Text style={{ color: c.statusWarning, fontSize: 11, fontFamily: SANS }}>
          {t("Large diff trimmed to 50 files / 120 KB preview cap.")}
        </Text>
      ) : null}
      <View style={{ gap: 3 }}>
        {diff.files.map((f) => (
          <View key={f.path} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {f.path}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>
              {`+${f.adds} −${f.dels}`}
            </Text>
          </View>
        ))}
      </View>
      {diff.patch ? (
        <ScrollView horizontal style={{ maxHeight: 160 }}>
          <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 16, fontFamily: MONO }}>
            {diff.patch}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function HiveDagView({
  c,
  steps,
  onSelectStep,
  onRetryFailed,
}: {
  c: Colors;
  steps: readonly DagStep[];
  onSelectStep?: (stepIndex: number) => void;
  onRetryFailed?: () => void;
}) {
  const t = useT();
  const [width, setWidth] = useState(0);
  const layout = computeHiveDag(steps);
  const light = isLight(c.surface0);
  const border = hairline(c);
  const failedCount = steps.filter((s) => s.state === "failed").length;
  const mobile = width > 0 && width < DAG_BREAKPOINT;

  return (
    <View testID="faro-hive-dag" onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ gap: 8 }}>
      <RateSummary c={c} count={layout.waitingRateCount} />
      {mobile ? (
        <View style={{ gap: 6 }}>
          {layout.rail.map((item) => {
            const s = item.step;
            const tone = stepTone(c, s.state, !!s.rate);
            return (
              <Pressable
                key={item.index}
                accessibilityRole="button"
                accessibilityLabel={t("Step {n}: {text}", { n: item.index + 1, text: s.text })}
                onPress={() => onSelectStep?.(item.index)}
                style={{
                  marginLeft: item.indentPx,
                  minHeight: 44,
                  minWidth: 0,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: R.control,
                  borderWidth: item.critical ? 1.5 : 1,
                  borderColor: item.critical ? c.accent : border,
                  backgroundColor: alpha(tone, light ? 0.08 : 0.14),
                  gap: 4,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <Text style={{ color: tone, fontSize: 11.5, fontWeight: "700", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>
                    {`#${item.index + 1}`}
                  </Text>
                  <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, fontFamily: SANS }}>
                    {s.text}
                  </Text>
                  {s.model ? <ModelMark c={c} vendor={s.vendor} model={s.model} size={11} /> : null}
                </View>
                {s.rate ? <RateChip c={c} rate={s.rate} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ width: Math.max(layout.width, 160), height: Math.max(layout.height, 44), position: "relative" }}>
            {layout.edges.map((e, i) => {
              const dx = Math.max(1, e.x2 - e.x1);
              const dy = e.y2 - e.y1;
              const len = Math.hypot(dx, dy);
              const angle = `${(Math.atan2(dy, dx) * 180) / Math.PI}deg`;
              return (
                <View
                  key={`${e.from}-${e.to}-${i}`}
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={{
                    position: "absolute",
                    left: e.x1,
                    top: e.y1,
                    width: len,
                    height: e.critical ? 2 : 1,
                    backgroundColor: e.critical ? c.accent : alpha(c.foregroundMuted, 0.35),
                    transformOrigin: "left center" as never,
                    transform: [{ rotate: angle }],
                  }}
                />
              );
            })}
            {layout.nodes.map((node) => {
              const s = node.step;
              const tone = stepTone(c, s.state, !!s.rate);
              return (
                <Pressable
                  key={node.index}
                  testID={`faro-dag-node-${node.index}`}
                  accessibilityRole="button"
                  accessibilityLabel={t("Step {n}: {text}", { n: node.index + 1, text: s.text })}
                  onPress={() => onSelectStep?.(node.index)}
                  style={(st) => ({
                    position: "absolute",
                    left: node.x,
                    top: node.y,
                    width: node.w,
                    minHeight: node.h,
                    paddingHorizontal: 9,
                    paddingVertical: 6,
                    borderRadius: R.control,
                    borderWidth: node.critical ? 1.5 : 1,
                    borderColor: node.critical ? c.accent : border,
                    backgroundColor: (st as Hover).hovered ? alpha(tone, light ? 0.16 : 0.22) : alpha(tone, light ? 0.08 : 0.14),
                    justifyContent: "center",
                    gap: 2,
                  })}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
                    <Text style={{ color: tone, fontSize: 11, fontWeight: "700", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>
                      {`#${node.index + 1}`}
                    </Text>
                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 11.5, fontFamily: SANS }}>
                      {s.text}
                    </Text>
                    {s.model ? <ModelMark c={c} vendor={s.vendor} model={s.model} size={10} /> : null}
                  </View>
                  {s.rate ? <RateChip c={c} rate={s.rate} /> : null}
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      )}
      {failedCount > 0 && onRetryFailed ? (
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button c={c} size="xs" variant="secondary" icon="RotateCw" label={t("Retry failed ({n})", { n: failedCount })} onPress={onRetryFailed} />
        </View>
      ) : null}
    </View>
  );
}
