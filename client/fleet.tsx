import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { readFleet, type RoutePickOut, type providerInfo, type quotaInfo } from "../shared/contracts";
import { KIND_LABEL, vendorOf, windowPace, type TaskKind } from "../shared/router";
import { alpha, type Colors, type Hover } from "./tokens";
import { Enter, PixelLoader, StatusSquare, useGlide } from "./ui";

type Provider = z.output<typeof providerInfo>;
type Quota = z.output<typeof quotaInfo>;

/** Colours per vendor, used on meters and route chips. */
export function vendorColor(vendor: string): string {
  switch (vendor) {
    case "anthropic":
      return "#D97757";
    case "openai":
      return "#10A37F";
    case "google":
      return "#4C8DF6";
    case "opencode":
      return "#F6C951";
    default:
      return "#9B8AFB";
  }
}

export function untilLabel(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return "now";
  const h = ms / 3600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}

export function useFleet() {
  const fetchFleet = useRpc(readFleet);
  return useQuery({
    queryKey: ["faro-fleet"],
    queryFn: () => fetchFleet({}),
    refetchInterval: 90_000,
    staleTime: 30_000,
  });
}

/** One row per subscription the host reports, plus providers it can't run. */
type Row = {
  key: string;
  label: string;
  vendor: string;
  plan: string | null;
  problem: string | null;
  windows: Quota["windows"];
};

function rowsOf(providers: Provider[], quotas: Quota[]): Row[] {
  const rows: Row[] = [];
  const covered = new Set<string>();
  for (const q of quotas) {
    const provider = q.sourceId.split(":")[0]!.startsWith("codex") ? "codex" : q.sourceId.split(":")[0]!;
    covered.add(provider);
    const p = providers.find((x) => x.provider === provider);
    const missing = p && p.enabled && p.status === "unavailable";
    rows.push({
      key: q.sourceId,
      label: q.label,
      vendor: vendorOf(provider, null),
      plan: q.plan,
      problem: missing ? "CLI not found" : q.problem,
      windows: q.windows.filter((w) => w.remainingPct != null).slice(0, 2),
    });
  }
  for (const p of providers) {
    if (!p.enabled || covered.has(p.provider)) continue;
    rows.push({
      key: p.provider,
      label: p.label,
      vendor: vendorOf(p.provider, null),
      plan: null,
      problem: p.status === "unavailable" ? "CLI not found" : p.status === "error" ? "Error" : null,
      windows: [],
    });
  }
  return rows;
}

/** True when a window will empty before it resets at the rate it is being spent. */
function runsDry(w: Quota["windows"][number], now = Date.now()): boolean {
  return !!windowPace(w, now)?.runsOutAt;
}

/**
 * Remaining share as a bar. The tick marks where an even spend would be by now: a bar shorter
 * than its tick is burning faster than the window allows.
 */
function Meter({ c, remaining, color, onPace }: { c: Colors; remaining: number; color: string; onPace: number | null }) {
  const used = Math.max(0, Math.min(1, 1 - remaining));
  const behind = onPace != null && remaining < onPace - 0.03;
  const tone = remaining < 0.15 ? c.statusDanger : remaining < 0.35 || behind ? c.statusWarning : color;
  const fill = useGlide(1 - used, 520);
  return (
    <View style={{ flex: 1, height: 8, justifyContent: "center" }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.08), overflow: "hidden" }}>
        <Animated.View style={{ width: fill.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }), height: 4, borderRadius: 2, backgroundColor: tone }} />
      </View>
      {onPace != null ? (
        <View
          style={{
            position: "absolute",
            left: `${Math.max(0, Math.min(1, onPace)) * 100}%`,
            marginLeft: -1,
            width: 2,
            height: 8,
            borderRadius: 1,
            backgroundColor: alpha(c.foreground, 0.55),
          }}
        />
      ) : null}
    </View>
  );
}

function FleetRow({ c, row }: { c: Colors; row: Row }) {
  const color = vendorColor(row.vendor);
  return (
    <View style={{ gap: 4, paddingVertical: 5, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <StatusSquare color={row.problem ? c.statusWarning : color} size={7} />
        <Text numberOfLines={1} style={{ color: row.problem ? c.foregroundMuted : c.foreground, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>
          {row.label}
        </Text>
        {row.plan ? (
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10.5, textTransform: "uppercase", letterSpacing: 0.4 }}>
            {row.plan}
          </Text>
        ) : null}
      </View>
      {row.problem ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, paddingLeft: 14 }}>
          {row.problem}
        </Text>
      ) : (
        row.windows.map((w) => {
          const remaining = (w.remainingPct ?? 0) / 100;
          const until = untilLabel(w.resetsAt);
          const pace = windowPace(w);
          const dry = pace?.runsOutAt ? untilLabel(pace.runsOutAt) : null;
          return (
            <View key={w.id} style={{ gap: 2, paddingLeft: 14 }}>
              <View
                accessible
                accessibilityLabel={`${w.label}: ${Math.round(remaining * 100)}% left${until ? `, resets in ${until}` : ""}${pace ? `, even pace ${Math.round((1 - pace.elapsed) * 100)}%` : ""}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
              >
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5, width: 46 }} numberOfLines={1}>
                  {w.label}
                </Text>
                <Meter c={c} remaining={remaining} color={color} onPace={pace ? 1 - pace.elapsed : null} />
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"], minWidth: 62, textAlign: "right" }}>
                  {`${Math.round(remaining * 100)}%${until ? ` · ${until}` : ""}`}
                </Text>
              </View>
              {dry ? (
                <Text numberOfLines={1} style={{ color: c.statusWarning, fontSize: 10.5, paddingLeft: 53 }}>
                  {`Runs out in ${dry}, before reset`}
                </Text>
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}

/** Sidebar footer: one square per subscription, opening to its windows. */
export function FleetDock({ c }: { c: Colors }) {
  const fleet = useFleet();
  const [open, setOpen] = useState(false);
  const rows = fleet.data ? rowsOf(fleet.data.providers, fleet.data.quotas) : [];
  const healthy = rows.filter((r) => !r.problem).length;
  if (fleet.isLoading) {
    return (
      <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
        <PixelLoader color={c.foregroundMuted} size={2} />
      </View>
    );
  }
  if (rows.length === 0) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: alpha(c.foreground, 0.06), paddingHorizontal: 6, paddingTop: 4, paddingBottom: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Quotas: ${healthy} of ${rows.length} available. ${open ? "Hide" : "Show"}`}
        onPress={() => setOpen((v) => !v)}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          height: 30,
          paddingHorizontal: 8,
          borderRadius: 8,
          backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent",
        })}
      >
        <Icon name="Gauge" size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>Quotas</Text>
        <View style={{ flexDirection: "row", gap: 4, flex: 1 }}>
          {rows.slice(0, 6).map((r) => {
            const tight = r.windows.reduce((m, w) => Math.min(m, (w.remainingPct ?? 100) / 100), 1);
            const dry = r.windows.some((w) => runsDry(w));
            return (
              <StatusSquare
                key={r.key}
                color={r.problem ? alpha(c.foregroundMuted, 0.5) : tight < 0.15 ? c.statusDanger : tight < 0.35 || dry ? c.statusWarning : vendorColor(r.vendor)}
                size={7}
              />
            );
          })}
        </View>
        <Icon name={open ? "ChevronDown" : "ChevronUp"} size={13} color={c.foregroundMuted} />
      </Pressable>
      {open ? (
        <View style={{ paddingTop: 2 }}>
          {rows.map((r, i) => (
            <Enter key={r.key} delay={i * 30}>
              <FleetRow c={c} row={r} />
            </Enter>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** "→ Codex · gpt-6.1 · high" with the reason underneath, for the launcher. */
export function RouteChip({
  c,
  kind,
  pick,
  blocked,
  loading,
}: {
  c: Colors;
  kind: TaskKind | null;
  pick: RoutePickOut | null;
  blocked: string[];
  loading: boolean;
}) {
  if (loading && !pick) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        <PixelLoader color={c.foregroundMuted} size={2} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>Picking a model…</Text>
      </View>
    );
  }
  if (!pick) {
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, paddingHorizontal: 4 }}>
        <Icon name="TriangleAlert" size={13} color={c.statusWarning} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, flex: 1 }}>
          {blocked.length ? `No provider available. ${blocked.slice(0, 3).join(" · ")}` : "No provider available."}
        </Text>
      </View>
    );
  }
  const color = vendorColor(pick.vendor);
  const why = pick.reasons.slice(0, 2).join(" · ");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, flexWrap: "wrap" }}>
      <StatusSquare color={color} size={7} />
      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{pick.label}</Text>
      {kind ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{KIND_LABEL[kind]}</Text> : null}
      {pick.quota ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"] }}>{`${Math.round(pick.quota.remaining * 100)}% left`}</Text>
      ) : null}
      {why ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
          {why}
        </Text>
      ) : null}
    </View>
  );
}
