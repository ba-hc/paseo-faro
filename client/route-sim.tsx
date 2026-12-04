import { useMemo, useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { FaroValues } from "../shared/contracts";
import { blendedCostPerM } from "../shared/prices";
import { ROUTE_PRESETS, prefsFromValues, type RoutePresetId } from "../shared/route-presets";
import { cascadeLadder, diffRouteMatrices, routeSimulate, simulateMatrix } from "../shared/route-sim";
import { KIND_LABEL, TASK_KINDS, type TaskKind } from "../shared/router";
import { useFleet, vendorColor } from "./fleet";
import { useT } from "./i18n";
import { MONO, R, SANS, alpha, hairline, isLight, type Colors, type Hover, accentInk } from "./tokens";
import { edge, micro, useEase } from "./ui";

/** Crisp, even-width digits for every price, score and percent the simulator shows. */
const NUMS = { fontFamily: MONO, fontVariant: ["tabular-nums"] as ["tabular-nums"] };

/** A candidate's blended price as a pill: `$0 Free`, `$0.49/1M`, or `Plan` for a flat subscription. */
export function costLabel(usdPerM: number | null | undefined, free = "Free", plan = "Plan"): string {
  if (usdPerM == null || !Number.isFinite(usdPerM)) return plan;
  if (usdPerM <= 0) return `$0 ${free}`;
  return `$${usdPerM.toFixed(2)}/1M`;
}

/** The cascade's three rungs, cheapest first. */
export const CASCADE_RUNGS = [
  { key: "fast", label: "Fast" },
  { key: "balanced", label: "Balanced" },
  { key: "frontier", label: "Frontier" },
] as const;

export function RoutingSimulator({
  values,
  hostId,
  c,
  onApply,
}: {
  values: FaroValues;
  hostId: string;
  c: Colors;
  onApply: (patch: FaroValues extends never ? never : Partial<FaroValues>) => void;
}) {
  const t = useT();
  const fleet = useFleet(hostId);
  const [presetId, setPresetId] = useState<RoutePresetId | null>(null);
  const [selectedKind, setSelectedKind] = useState<TaskKind>("build");
  const light = isLight(c.surface0);
  const border = hairline(c);
  const activePreset = useMemo(() => ROUTE_PRESETS.find((p) => p.id === presetId) ?? null, [presetId]);
  // 1.25: pills give under a press and ease their fill on the glass spring; rung cards lift and settle in turn.
  const press = useMemo(() => micro({ press: true }), []);
  const rungRefs = useMemo(() => CASCADE_RUNGS.map((_, i) => micro({ lift: true, rise: true, delayMs: i * 60 })), []);
  const pillEase = useEase("background-color, border-color, opacity", 180);

  const draftValues = useMemo(
    () => (activePreset ? { ...values, ...activePreset.patch } : values),
    [values, activePreset],
  );

  const livePrefs = useMemo(() => prefsFromValues(values), [values]);
  const draftPrefs = useMemo(() => prefsFromValues(draftValues), [draftValues]);

  const sim = useMemo(() => {
    if (!fleet.data) return null;
    const { providers, quotas } = fleet.data;
    const before = simulateMatrix(providers, quotas, livePrefs);
    const after = activePreset ? simulateMatrix(providers, quotas, draftPrefs) : before;
    const matrix = diffRouteMatrices(before, after);
    const detail = routeSimulate(providers, quotas, draftPrefs, selectedKind);
    const ladder = cascadeLadder(providers, quotas, draftPrefs, selectedKind);
    return { matrix, detail, ladder, changedCount: matrix.filter((m) => m.changed).length };
  }, [fleet.data, livePrefs, draftPrefs, activePreset, selectedKind]);

  if (fleet.isLoading) {
    return <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS, paddingVertical: 8 }}>{t("Loading fleet for live routing simulation…")}</Text>;
  }
  if (!fleet.data || !sim) {
    return <Text style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS, paddingVertical: 8 }}>{t("No fleet snapshot available yet.")}</Text>;
  }

  return (
    <View testID="faro-routing-simulator" style={{ gap: 12, paddingVertical: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS, flex: 1, minWidth: 180 }}>
          {t("Preview presets across all 7 task kinds without saving until you apply.")}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11, ...NUMS }}>
          {`${sim.detail.elapsedMs.toFixed(2)} ms`}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {ROUTE_PRESETS.map((p) => {
          const picked = presetId === p.id;
          return (
            <Pressable
              key={p.id}
              ref={press as never}
              testID={`faro-route-preset-${p.id}`}
              accessibilityRole="button"
              accessibilityLabel={t(p.label)}
              accessibilityState={{ selected: picked }} aria-selected={picked}
              onPress={() => setPresetId(picked ? null : p.id)}
              style={(st) => [
                {
                  minHeight: 44,
                  minWidth: 44,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: picked ? alpha(c.accent, 0.7) : border,
                  backgroundColor: picked ? alpha(c.accent, light ? 0.14 : 0.22) : (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
                  justifyContent: "center",
                },
                pillEase,
              ]}
            >
              <Text style={{ color: picked ? c.accent : c.foreground, fontSize: 12.5, fontWeight: picked ? "600" : "500", fontFamily: SANS }}>
                {t(p.label)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {activePreset ? (
        <View style={{ borderRadius: R.control, borderWidth: 1, borderColor: alpha(c.accent, 0.45), backgroundColor: alpha(c.accent, light ? 0.07 : 0.12), padding: 10, gap: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
              <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
                {t("Draft preview: {name}", { name: t(activePreset.label) })}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
                {t(activePreset.hint)}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Discard draft")}
                onPress={() => setPresetId(null)}
                style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center", borderRadius: R.control, borderWidth: 1, borderColor: border }}
              >
                <Text style={{ color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>{t("Discard")}</Text>
              </Pressable>
              <Pressable
                testID="faro-route-apply-preset"
                accessibilityRole="button"
                accessibilityLabel={t("Apply preset")}
                onPress={() => {
                  onApply(activePreset.patch);
                  setPresetId(null);
                }}
                style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: "center", borderRadius: R.control, backgroundColor: c.accent }}
              >
                <Text style={{ color: "#ffffff", fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Apply preset")}</Text>
              </Pressable>
            </View>
          </View>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {sim.changedCount > 0 ? t("{n} task kinds would change target.", { n: sim.changedCount }) : t("Matches your active routing outcomes.")}
          </Text>
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {sim.matrix.map((row) => {
          const active = selectedKind === row.kind;
          const color = row.after ? vendorColor(row.after.vendor) : c.foregroundMuted;
          return (
            <Pressable
              key={row.kind}
              ref={press as never}
              testID={`faro-sim-kind-${row.kind}`}
              accessibilityRole="button"
              accessibilityLabel={`${t(KIND_LABEL[row.kind])}: ${row.after?.label ?? t("None")}`}
              accessibilityState={{ selected: active }} aria-selected={active}
              onPress={() => setSelectedKind(row.kind)}
              style={(st) => [
                {
                  minHeight: 44,
                  minWidth: 96,
                  flexGrow: 1,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderRadius: R.control,
                  borderWidth: 1,
                  borderColor: active ? c.accent : row.changed ? alpha(c.accent, 0.5) : border,
                  backgroundColor: active ? alpha(c.accent, light ? 0.1 : 0.16) : (st as Hover).hovered ? alpha(c.foreground, 0.04) : "transparent",
                  gap: 2,
                },
                pillEase,
              ]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <Text style={{ color: active ? c.accent : c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>
                  {t(KIND_LABEL[row.kind])}
                </Text>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
              </View>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
                {row.after ? row.after.label : t("Blocked")}
              </Text>
              {row.changed && row.before ? (
                <Text numberOfLines={1} style={{ color: accentInk(c), fontSize: 10.5, fontFamily: SANS }}>
                  {`← ${row.before.label}`}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <View style={{ borderRadius: R.control, borderWidth: 1, borderColor: border, padding: 10, gap: 8 }}>
        <View testID="faro-route-cascade" accessibilityLabel={t("Quality cascade")} style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.3, fontFamily: SANS }}>{t("Quality cascade")}</Text>
            {sim.ladder.estimatedSavingsPct != null && sim.ladder.estimatedSavingsPct > 0 ? (
              <View
                accessibilityLabel={t("Estimated savings: {pct}%", { pct: sim.ladder.estimatedSavingsPct })}
                style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: alpha(c.accent, light ? 0.12 : 0.2) }}
              >
                <Text style={{ color: accentInk(c), fontSize: 11, fontWeight: "600", ...NUMS }}>{`-${sim.ladder.estimatedSavingsPct}%`}</Text>
              </View>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            {CASCADE_RUNGS.map((rung, ri) => {
              const pick = sim.ladder[rung.key];
              const price = pick ? costLabel(blendedCostPerM(pick.lane.provider, pick.lane.model ?? null), t("Free"), t("Plan")) : null;
              return (
                <View key={rung.key} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexGrow: 1, flexBasis: 120, minWidth: 0 }}>
                  {ri > 0 ? <Icon name="ChevronRight" size={12} color={c.foregroundMuted} /> : null}
                  <View
                    ref={rungRefs[ri] as never}
                    testID={`faro-route-rung-${rung.key}`}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      borderRadius: R.control,
                      backgroundColor: alpha(c.foreground, light ? 0.04 : 0.06),
                      ...edge(`inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.7 : 0.08}), inset 0 0 0 0.5px ${border}`),
                      gap: 2,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600", letterSpacing: 0.2, fontFamily: SANS }}>{t(rung.label)}</Text>
                      {price ? (
                        <Text testID={`faro-route-rung-price-${rung.key}`} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10, ...NUMS }}>
                          {price}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
                      {pick ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: vendorColor(pick.lane.vendor) }} /> : null}
                      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: pick ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
                        {pick ? (pick.lane.modelLabel ?? pick.lane.model ?? pick.lane.providerLabel) : t("None")}
                      </Text>
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
          {t("Top candidates for {kind}", { kind: t(KIND_LABEL[selectedKind]) })}
        </Text>
        {sim.detail.ranked.slice(0, 3).map((cand, idx) => (
          <View key={cand.laneKey} style={{ paddingTop: idx > 0 ? 8 : 0, borderTopWidth: idx > 0 ? 1 : 0, borderTopColor: border, gap: 5 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: vendorColor(cand.vendor) }} />
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: idx === 0 ? "600" : "500", fontFamily: SANS, flex: 1, minWidth: 0 }}>
                  {`${idx + 1}. ${cand.label}${cand.thinking ? ` · ${cand.thinking}` : ""}`}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View testID={`faro-route-cost-${idx}`} style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, borderWidth: 1, borderColor: border }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 10.5, ...NUMS }}>{costLabel(cand.blendedUsdPerM, t("Free"), t("Plan"))}</Text>
                </View>
                <Text style={{ color: idx === 0 ? c.accent : c.foregroundMuted, fontSize: 12, fontWeight: "600", ...NUMS }}>
                  {`${cand.score >= 0 ? "+" : ""}${cand.score.toFixed(2)}`}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              {cand.parts.map((part, pi) => {
                const pos = part.points >= 0;
                return (
                  <View
                    key={`${part.key}-${pi}`}
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: R.badge,
                      backgroundColor: alpha(pos ? c.accent : c.statusDanger, light ? 0.1 : 0.16),
                    }}
                  >
                    <Text style={{ color: pos ? c.foreground : c.statusDanger, fontSize: 10.5, ...NUMS }}>
                      {`${pos ? "+" : ""}${part.points.toFixed(2)} ${t(part.label)}`}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        ))}
        {!sim.detail.ranked.length ? (
          <Text style={{ color: c.statusDanger, fontSize: 12, fontFamily: SANS }}>{sim.detail.blockedNotes.join(" · ") || t("No usable lanes match current filters.")}</Text>
        ) : null}
      </View>
    </View>
  );
}
