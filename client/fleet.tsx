import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Animated, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import type { z } from "zod";
import { readFleet, type providerInfo, type quotaInfo } from "../shared/contracts";
import { vendorOf, windowPace } from "../shared/router";
import { useT } from "./i18n";
import { MONO, R, SANS, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Enter, PixelLoader, StatusSquare, glideFill, useGlide, useNow } from "./ui";
import { Chevron, Collapse, useTooltip } from "./motion";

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
    case "deepseek":
      return "#4D6BFE";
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

/** Per host: two hosts in one window (a laptop and a VPS) must not share quotas or models. */
export function useFleet(hostId: string) {
  const fetchFleet = useRpc(readFleet);
  return useQuery({
    queryKey: ["faro-fleet", hostId],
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
      // Faro's own problem labels are translated at render; the source's own text passes through.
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
      <View style={{ height: 4, borderRadius: R.chip, backgroundColor: alpha(c.foreground, 0.08), overflow: "hidden" }}>
        <Animated.View style={[glideFill(fill), { height: 4, borderRadius: R.chip, backgroundColor: tone }]} />
      </View>
      {onPace != null ? (
        <View
          style={{
            position: "absolute",
            left: `${Math.max(0, Math.min(1, onPace)) * 100}%`,
            marginLeft: -1,
            width: 2,
            height: 8,
            borderRadius: R.chip,
            backgroundColor: alpha(c.foreground, 0.55),
          }}
        />
      ) : null}
    </View>
  );
}

/** Faro's own problem labels, translated; anything else came from the usage source as is. */
const OWN_PROBLEMS = new Set(["CLI not found", "Error"]);

function FleetRow({ c, row, now, lowest }: { c: Colors; row: Row; now: number; lowest: number | null }) {
  const t = useT();
  const color = vendorColor(row.vendor);
  return (
    <View style={{ gap: 4, paddingVertical: 5, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <StatusSquare color={row.problem ? c.statusWarning : color} size={7} />
        <Text numberOfLines={1} style={{ color: row.problem ? c.foregroundMuted : c.foreground, fontSize: 12, fontWeight: "500", flexShrink: 1, fontFamily: SANS }}>
          {row.label}
        </Text>
        {row.plan ? (
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {row.plan.charAt(0).toUpperCase() + row.plan.slice(1)}
          </Text>
        ) : null}
      </View>
      {row.problem ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, paddingLeft: 14, fontFamily: SANS }}>
          {OWN_PROBLEMS.has(row.problem) ? t(row.problem) : row.problem}
        </Text>
      ) : (
        row.windows.map((w) => {
          const remaining = (w.remainingPct ?? 0) / 100;
          const until = untilLabel(w.resetsAt, now);
          const pace = windowPace(w, now);
          const dry = pace?.runsOutAt ? untilLabel(pace.runsOutAt, now) : null;
          const pct = Math.round(remaining * 100);
          return (
            <View key={w.id} style={{ gap: 2, paddingLeft: 14 }}>
              <View
                accessible
                accessibilityLabel={[
                  t("{label}: {pct}% left", { label: w.label, pct }),
                  until ? t("resets in {time}", { time: until }) : null,
                  pace ? t("even pace {pct}%", { pct: Math.round((1 - pace.elapsed) * 100) }) : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
              >
                {/* Labels like "Weekly · Fable" need more than a fixed 46: grow up to 84, then clip. */}
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5, minWidth: 46, maxWidth: 84, flexShrink: 1, fontFamily: SANS }} numberOfLines={1}>
                  {w.label}
                </Text>
                <Meter c={c} remaining={remaining} color={color} onPace={pace ? 1 - pace.elapsed : null} />
                <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontVariant: ["tabular-nums"], minWidth: 62, textAlign: "right", fontFamily: MONO }}>
                  {/* The tightest window of the whole dock stands out, so the one to watch is found without reading every row. */}
                  <Text style={lowest != null && w.remainingPct != null && Math.round(w.remainingPct) === lowest ? { color: lowest < 15 ? c.statusDanger : lowest < 35 ? c.statusWarning : c.foreground, fontWeight: "700" } : undefined}>{`${pct}%`}</Text>
                  {until ? ` · ${until}` : ""}
                </Text>
              </View>
              {dry ? (
                <Text numberOfLines={1} style={{ color: c.statusWarning, fontSize: 10.5, fontFamily: SANS }}>
                  {t("Runs out in {time}, before reset", { time: dry })}
                </Text>
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}

/** The tightest window across healthy rows, as a share left (0–1), or null when none reports one. */
function lowestLeft(rows: readonly Row[]): number | null {
  let low: number | null = null;
  for (const r of rows) {
    if (r.problem) continue;
    for (const w of r.windows) if (w.remainingPct != null) low = Math.min(low ?? 1, w.remainingPct / 100);
  }
  return low;
}

/** One letter per vendor for the dock's bars: Claude, Codex, Gemini, DeepSeek, OpenCode. */
const VENDOR_INITIAL: Readonly<Record<string, string>> = { anthropic: "C", openai: "X", google: "G", deepseek: "D", opencode: "O" };

/**
 * One subscription in the dock's closed header: its vendor's letter over a 16×4 bar that is as
 * full as its tightest window, named by a tooltip on hover. A tap opens the dock.
 */
function DockBar({ c, color, share, initial, tip, onPress }: { c: Colors; color: string; share: number | null; initial: string; tip: string; onPress: () => void }) {
  const tipProps = useTooltip(c, tip);
  const pct = share == null ? 0 : Math.max(0, Math.min(1, share));
  return (
    <Pressable {...tipProps} accessible={false} focusable={false} onPress={onPress} style={{ alignItems: "center", gap: 2, paddingVertical: 2, paddingHorizontal: 2 }}>
      <Text style={{ color, fontSize: 8, lineHeight: 9, fontWeight: "700", fontFamily: MONO }}>{initial}</Text>
      <View style={{ width: 16, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
        <View style={{ width: share == null ? "100%" : `${Math.round(pct * 100)}%`, minWidth: pct > 0 ? 2 : 0, height: 4, borderRadius: 2, backgroundColor: share == null ? alpha(color, 0.45) : color }} />
      </View>
    </Pressable>
  );
}

/** Sidebar footer: one square per subscription, opening to its windows. */
export function FleetDock({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const fleet = useFleet(hostId);
  const [open, setOpen] = useState(false);
  const [legend, setLegend] = useState(false);
  // "Resets in 2h" and the pace tick move on their own: tick while the panel is open.
  const now = useNow(30_000, open);
  // The open panel scrolls inside the sidebar instead of running over the footer rows below it.
  const { height: windowHeight } = useWindowDimensions();
  const rows = fleet.data ? rowsOf(fleet.data.providers, fleet.data.quotas) : [];
  const updated = fleet.dataUpdatedAt ? Math.max(0, Math.round((now - fleet.dataUpdatedAt) / 60_000)) : null;
  const healthy = rows.filter((r) => !r.problem).length;
  // Below 35 % the header says how low, so a tight window shows without opening the dock.
  const low = lowestLeft(rows);
  const lowPct = low != null && low < 0.35 ? Math.round(low * 100) : null;
  const lowTone = lowPct != null && lowPct < 15 ? c.statusDanger : c.statusWarning;
  if (fleet.isLoading) {
    return (
      <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
        <PixelLoader color={c.foregroundMuted} size={2} />
      </View>
    );
  }
  if (rows.length === 0) return null;
  return (
    <View style={{ flexShrink: 1, minHeight: 0, borderTopWidth: 1, borderTopColor: hairline(c), paddingHorizontal: 6, paddingTop: 4, paddingBottom: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          t("Quotas: {healthy} of {total} available.", { healthy, total: rows.length }),
          lowPct != null ? t("Lowest {pct}% left.", { pct: lowPct }) : null,
          open ? t("Hide") : t("Show"),
        ]
          .filter(Boolean)
          .join(" ")}
        onPress={() => setOpen((v) => !v)}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          height: 30,
          paddingHorizontal: 8,
          borderRadius: R.control,
          backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent",
        })}
      >
        <Icon name="Gauge" size={13} color={lowPct != null ? lowTone : c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>
          {t("Quotas")}
          {lowPct != null ? <Text style={{ color: lowTone, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{` · ${lowPct}%`}</Text> : null}
        </Text>
        <View style={{ flexDirection: "row", flex: 1, gap: 3, justifyContent: "flex-end" }}>
          {rows.slice(0, 6).map((r) => {
            const known = r.windows.filter((w) => w.remainingPct != null);
            const tight = known.reduce((m, w) => Math.min(m, (w.remainingPct ?? 100) / 100), 1);
            const dry = r.windows.some((w) => runsDry(w));
            // Hovering a square names it: provider, then each window and what is left of it.
            const tip = r.problem
              ? `${r.label} · ${OWN_PROBLEMS.has(r.problem) ? t(r.problem) : r.problem}`
              : r.windows.length
                ? [r.label, ...r.windows.map((w) => t("{label}: {pct}% left", { label: w.label, pct: Math.round(w.remainingPct ?? 0) }))].join(" · ")
                : r.label;
            return (
              <DockBar
                key={r.key}
                c={c}
                tip={tip}
                initial={VENDOR_INITIAL[r.vendor] ?? (r.label.trim()[0] ?? "?").toUpperCase()}
                share={r.problem ? 0 : known.length ? tight : null}
                onPress={() => setOpen((v) => !v)}
                color={r.problem ? alpha(c.foregroundMuted, 0.5) : tight < 0.15 ? c.statusDanger : tight < 0.35 || dry ? c.statusWarning : vendorColor(r.vendor)}
              />
            );
          })}
        </View>
        <Chevron open={open} from={180} to={0} size={13} color={c.foregroundMuted} />
      </Pressable>
      <Collapse open={open} style={{ flexShrink: 1, minHeight: 0 }}>
        <ScrollView style={{ flexShrink: 1, maxHeight: Math.max(160, Math.round(windowHeight * 0.45)) }} contentContainerStyle={{ paddingTop: 2 }}>
          {rows.map((r, i) => (
            <Enter key={r.key} delay={i * 30}>
              <FleetRow c={c} row={r} now={now} lowest={low == null ? null : Math.round(low * 100)} />
            </Enter>
          ))}
          <Collapse open={legend}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingTop: 4 }}>
              <View style={{ width: 2, height: 8, borderRadius: R.chip, backgroundColor: alpha(c.foreground, 0.55) }} />
              <Text numberOfLines={2} style={{ flex: 1, color: c.foregroundMuted, fontSize: 10.5, lineHeight: 14, fontFamily: SANS }}>
                {t("Even pace. A bar short of its tick is spending faster than the window allows.")}
              </Text>
            </View>
          </Collapse>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingTop: 4 }}>
            <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
              {fleet.isFetching ? t("Updating…") : updated == null ? "" : updated < 1 ? t("Updated just now") : t("Updated {n}m ago", { n: updated })}
            </Text>
            {/* The pace legend is two lines nobody needs twice: it waits behind a "?". */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={legend ? t("Hide what the tick means") : t("What does the tick mean?")}
              accessibilityState={{ expanded: legend }}
              hitSlop={6}
              onPress={() => setLegend((v) => !v)}
              style={(s) => ({
                width: 18,
                height: 18,
                borderRadius: R.chip,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: legend ? alpha(c.foreground, 0.1) : (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent",
              })}
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>?</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Refresh quotas")}
              disabled={fleet.isFetching}
              hitSlop={6}
              onPress={() => void fleet.refetch()}
              style={(s) => ({ padding: 3, borderRadius: R.badge, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent" })}
            >
              {fleet.isFetching ? <PixelLoader color={c.foregroundMuted} size={1.5} /> : <Icon name="RefreshCw" size={12} color={c.foregroundMuted} />}
            </Pressable>
          </View>
        </ScrollView>
      </Collapse>
    </View>
  );
}
