import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { RollNumber } from "./flair";
import { Animated, Platform, Pressable, ScrollView, Text, useWindowDimensions, View, type ViewStyle } from "react-native";
import type { z } from "zod";
import { faroSettings, readFleet, type providerInfo, type quotaInfo } from "../shared/contracts";
import { VENDOR_LABEL, subscriptionOf, vendorOf, windowPace } from "../shared/router";
import type { AccountOut } from "../shared/account-contracts";
import { useT } from "./i18n";
import { MONO, R, SANS, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Enter, PixelLoader, StatusSquare, glideFill, useGlide, useNow } from "./ui";
import { hasVendorMark, VendorMark } from "./art";
import { quotaPill } from "./logic";
import { Chevron, Collapse } from "./motion";
import { AccountLines, useAccounts } from "./accounts";
import { POP_PAD, PopDivider, PopRow, Popover } from "./popover";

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
  /** The subscription's provider, whose own mark (Codex, OpenCode) heads the row. */
  provider: string;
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
      provider,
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
      provider: p.provider,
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
        <Animated.View
          style={[
            glideFill(fill),
            { height: 4, borderRadius: R.chip, backgroundColor: tone },
            // Evil Charts' gradient bars: the fill deepens toward what is left.
            Platform.OS === "web" ? ({ backgroundImage: `linear-gradient(90deg, ${alpha(tone, 0.5)}, ${tone})` } as unknown as ViewStyle) : null,
          ]}
        />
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

function FleetRow({ c, row, now, lowest, label }: { c: Colors; row: Row; now: number; lowest: number | null; label?: string }) {
  const t = useT();
  const color = vendorColor(row.vendor);
  // The provider's own mark, else its vendor's; one-colour marks take the text colour. A row with a
  // problem, or without a mark, keeps the square.
  const mark = row.problem ? null : hasVendorMark(row.provider) ? row.provider : hasVendorMark(row.vendor) ? row.vendor : null;
  return (
    <View style={{ gap: 4, paddingVertical: 5, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        {mark ? <VendorMark vendor={mark} size={12} color={c.foreground} /> : <StatusSquare color={row.problem ? c.statusWarning : color} size={7} />}
        <Text numberOfLines={1} style={{ color: row.problem ? c.foregroundMuted : c.foreground, fontSize: 12, fontWeight: "500", flexShrink: 1, fontFamily: SANS }}>
          {label ?? row.label}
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

/**
 * Sidebar footer: one quiet 28px pill, opening to each subscription's windows. With a single
 * subscription the pill is that subscription ("Claude 62% · resets in 3h"); with several it sums
 * them up ("Quotas", and the lowest share once it runs low).
 */
export function FleetDock({ c, hostId }: { c: Colors; hostId: string }) {
  const t = useT();
  const fleet = useFleet(hostId);
  const [open, setOpen] = useState(false);
  const [legend, setLegend] = useState(false);
  // "Resets in 2h" and the pace tick move on their own: every 30 s while the panel is open, every
  // minute for the closed pill.
  const now = useNow(open ? 30_000 : 60_000);
  // The open panel scrolls inside the sidebar instead of running over the footer rows below it.
  const { height: windowHeight } = useWindowDimensions();
  const rows = fleet.data ? rowsOf(fleet.data.providers, fleet.data.quotas) : [];
  // The logins you named, one quiet line each under their vendor's last row (none named: nothing changes).
  const settings = useSettings(faroSettings);
  const accounts = useAccounts(hostId, settings.status === "ready" && settings.values.accounts.length > 0);
  const byFamily = new Map<string, AccountOut[]>();
  for (const a of accounts.data?.accounts ?? []) byFamily.set(a.family, [...(byFamily.get(a.family) ?? []), a]);
  const lastOfFamily = new Map<string, number>();
  rows.forEach((r, i) => lastOfFamily.set(subscriptionOf(r.provider), i));
  const orphans = [...byFamily].filter(([family]) => !lastOfFamily.has(family));
  const updated = fleet.dataUpdatedAt ? Math.max(0, Math.round((now - fleet.dataUpdatedAt) / 60_000)) : null;
  const healthy = rows.filter((r) => !r.problem).length;
  // Below 35 % the header says how low, so a tight window shows without opening the dock.
  const low = lowestLeft(rows);
  const lowPct = low != null && low < 0.35 ? Math.round(low * 100) : null;
  const lowTone = lowPct != null && lowPct < 15 ? c.statusDanger : c.statusWarning;
  // A window that will run out before it resets tints the gauge, so the closed line still warns.
  const dry = rows.some((r) => !r.problem && r.windows.some((w) => runsDry(w, now)));
  const pill = quotaPill(rows);
  const pillUntil = pill ? untilLabel(pill.resetsAt, now) : null;
  const pillTone = pill?.pct != null && pill.pct < 35 ? (pill.pct < 15 ? c.statusDanger : c.statusWarning) : null;
  if (fleet.isLoading) {
    return (
      <View style={{ paddingHorizontal: 14, paddingVertical: 10 }}>
        <PixelLoader color={c.foregroundMuted} size={2} />
      </View>
    );
  }
  if (rows.length === 0) return null;
  return (
    <View style={{ flexShrink: 1, minHeight: 0, borderTopWidth: 1, borderTopColor: hairline(c), paddingHorizontal: 8, paddingTop: 10, paddingBottom: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          pill
            ? [pill.label, pill.pct != null ? t("{pct}% left", { pct: pill.pct }) : null, pillUntil ? t("resets in {time}", { time: pillUntil === "now" ? t("now") : pillUntil }) : null]
                .filter(Boolean)
                .join(", ") + "."
            : t("Quotas: {healthy} of {total} available.", { healthy, total: rows.length }),
          !pill && lowPct != null ? t("Lowest {pct}% left.", { pct: lowPct }) : null,
          open ? t("Hide") : t("Show"),
        ]
          .filter(Boolean)
          .join(" ")}
        onPress={() => setOpen((v) => !v)}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 28,
          paddingHorizontal: 9,
          borderRadius: R.badge + 2,
          backgroundColor: (s as Hover).hovered || open ? alpha(c.foreground, 0.06) : "transparent",
        })}
      >
        {(s) => {
          const lit = !!(s as Hover).hovered || open;
          const ink = lit ? c.foreground : c.foregroundMuted;
          return (
            <>
              <Icon name="Gauge" size={14} color={pill ? (pillTone ?? (dry ? c.statusWarning : ink)) : lowPct != null ? lowTone : dry ? c.statusWarning : ink} />
              {pill ? (
                <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11.5, fontFamily: SANS }}>
                  {pill.label}
                  {pill.pct != null ? (
                    <Text style={{ color: pillTone ?? ink, fontWeight: "500", fontVariant: ["tabular-nums"] }}>{` ${pill.pct}%`}</Text>
                  ) : null}
                  {pillUntil ? <Text style={{ opacity: 0.72 }}>{` · ${t("resets in {time}", { time: pillUntil === "now" ? t("now") : pillUntil })}`}</Text> : null}
                </Text>
              ) : (
                <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
                  {t("Quotas")}
                  {lowPct != null ? <Text style={{ color: lowTone, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{` · ${lowPct}%`}</Text> : null}
                </Text>
              )}
              <View style={{ flex: 1 }} />
              <Chevron open={open} from={180} to={0} size={12} color={c.foregroundMuted} />
            </>
          );
        }}
      </Pressable>
      <Collapse open={open} style={{ flexShrink: 1, minHeight: 0 }}>
        <ScrollView style={{ flexShrink: 1, maxHeight: Math.max(160, Math.round(windowHeight * 0.45)) }} contentContainerStyle={{ paddingTop: 2 }}>
          {rows.map((r, i) => (
            <Enter key={r.key} delay={i * 30}>
              <FleetRow c={c} row={r} now={now} lowest={low == null ? null : Math.round(low * 100)} />
              {lastOfFamily.get(subscriptionOf(r.provider)) === i ? <AccountLines c={c} accounts={byFamily.get(subscriptionOf(r.provider)) ?? []} now={now} /> : null}
            </Enter>
          ))}
          {orphans.map(([family, list]) => (
            <Enter key={`accounts:${family}`}>
              <View style={{ gap: 4, paddingVertical: 5, paddingHorizontal: 8 }}>
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>
                  {VENDOR_LABEL[vendorOf(family, null)] ?? family}
                </Text>
                <AccountLines c={c} accounts={list} now={now} />
              </View>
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

/**
 * The prototype's foot pill: "Claude 62% · resets 3h", 28px, 11.5. It names the subscription
 * that runs out first, and opens a 310px popover with every subscription's windows.
 */
export function QuotaPill({ c, hostId, onRouting }: { c: Colors; hostId: string; onRouting: () => void }) {
  const t = useT();
  const fleet = useFleet(hostId);
  const [open, setOpen] = useState(false);
  const [legend, setLegend] = useState(false);
  const anchor = useRef<View>(null);
  const now = useNow(open ? 30_000 : 60_000);
  // A provider whose CLI isn't installed has nothing to spend: the pill's popover leaves it out.
  const rows = fleet.data ? rowsOf(fleet.data.providers, fleet.data.quotas).filter((r) => r.problem !== "CLI not found") : [];
  // "Claude (you@example.com)" reads "Claude", unless two rows would then read the same.
  const shortOf = (label: string) => label.replace(/\s*\([^)]*\)\s*$/, "").trim() || label;
  const shortCount = new Map<string, number>();
  for (const r of rows) shortCount.set(shortOf(r.label), (shortCount.get(shortOf(r.label)) ?? 0) + 1);
  const nameOf = (r: Row) => (shortCount.get(shortOf(r.label)) === 1 ? shortOf(r.label) : r.label);
  const settings = useSettings(faroSettings);
  const reserve = settings.status === "ready" ? settings.values.routeReserve : 10;
  const accounts = useAccounts(hostId, settings.status === "ready" && settings.values.accounts.length > 0);
  const byFamily = new Map<string, AccountOut[]>();
  for (const a of accounts.data?.accounts ?? []) byFamily.set(a.family, [...(byFamily.get(a.family) ?? []), a]);
  const lastOfFamily = new Map<string, number>();
  rows.forEach((r, i) => lastOfFamily.set(subscriptionOf(r.provider), i));
  const low = lowestLeft(rows);
  const updated = fleet.dataUpdatedAt ? Math.max(0, Math.round((now - fleet.dataUpdatedAt) / 60_000)) : null;
  const dry = rows.some((r) => !r.problem && r.windows.some((w) => runsDry(w, now)));
  const pill = quotaPill(rows);
  const until = pill ? untilLabel(pill.resetsAt, now) : null;
  const tone = pill?.pct != null && pill.pct < 35 ? (pill.pct < 15 ? c.statusDanger : c.statusWarning) : dry ? c.statusWarning : null;
  if (!fleet.isLoading && rows.length === 0) return null;
  return (
    <>
      <View ref={anchor} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            pill
              ? [pill.label, pill.pct != null ? t("{pct}% left", { pct: pill.pct }) : null, until ? t("resets in {time}", { time: until === "now" ? t("now") : until }) : null]
                  .filter(Boolean)
                  .join(", ")
              : t("Quotas")
          }
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((v) => !v)}
          style={(s) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            height: 28,
            paddingHorizontal: 9,
            borderRadius: 8,
            backgroundColor: (s as Hover).hovered || open ? alpha(c.foreground, 0.07) : "transparent",
          })}
        >
          {(s) => {
            const ink = (s as Hover).hovered || open ? c.foreground : c.foregroundMuted;
            return (
              <>
                <Icon name="Gauge" size={14} color={tone ?? ink} />
                {fleet.isLoading ? (
                  <PixelLoader color={c.foregroundMuted} size={1.5} />
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11.5, fontFamily: SANS }}>
                      {pill?.label ?? t("Quotas")}
                    </Text>
                    {pill?.pct != null ? (
                      // The share rolls to its new value as the quota moves (transitions.dev's number pop-in).
                      <View style={{ marginLeft: 5 }}>
                        <RollNumber value={`${pill.pct}%`} size={11.5} color={tone ?? c.foreground} />
                      </View>
                    ) : null}
                    {until ? (
                      <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, opacity: 0.62, fontSize: 11.5, fontFamily: SANS }}>
                        {` · ${t("resets {time}", { time: until === "now" ? t("now") : until })}`}
                      </Text>
                    ) : null}
                  </View>
                )}
              </>
            );
          }}
        </Pressable>
      </View>
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} width={310} maxHeight={520} label={t("Quotas")}>
        <ScrollView contentContainerStyle={{ padding: POP_PAD }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6, height: 28, paddingHorizontal: 8, paddingBottom: 5 }}>
            <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{t("Quotas")}</Text>
            <Text style={{ color: alpha(c.foregroundMuted, 0.8), fontSize: 11, fontFamily: SANS }}>
              {fleet.isFetching ? t("Updating…") : updated == null ? "" : updated < 1 ? t("Updated just now") : t("Updated {n}m ago", { n: updated })}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={legend ? t("Hide what the tick means") : t("What does the tick mean?")}
              hitSlop={6}
              onPress={() => setLegend((v) => !v)}
              style={(s) => ({ width: 18, height: 18, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: legend || (s as Hover).hovered ? alpha(c.foreground, 0.08) : "transparent" })}
            >
              <Icon name="CircleHelp" size={12} color={c.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Refresh quotas")}
              disabled={fleet.isFetching}
              hitSlop={6}
              onPress={() => void fleet.refetch()}
              style={(s) => ({ width: 18, height: 18, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.08) : "transparent" })}
            >
              {fleet.isFetching ? <PixelLoader color={c.foregroundMuted} size={1.5} /> : <Icon name="RefreshCw" size={11} color={c.foregroundMuted} />}
            </Pressable>
          </View>
          <Collapse open={legend}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8, paddingBottom: 6 }}>
              <View style={{ width: 2, height: 8, borderRadius: 1, backgroundColor: alpha(c.foreground, 0.55) }} />
              <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontFamily: SANS }}>
                {t("Even pace. A bar short of its tick is spending faster than the window allows.")}
              </Text>
            </View>
          </Collapse>
          {rows.map((r, i) => (
            <Enter key={r.key} delay={i * 30}>
              <FleetRow c={c} row={r} now={now} lowest={low == null ? null : Math.round(low * 100)} label={nameOf(r)} />
              {lastOfFamily.get(subscriptionOf(r.provider)) === i ? <AccountLines c={c} accounts={byFamily.get(subscriptionOf(r.provider)) ?? []} now={now} /> : null}
            </Enter>
          ))}
          <PopDivider c={c} />
          <PopRow
            c={c}
            check={false}
            label={t("Routing keeps a {n}% reserve", { n: reserve })}
            onPress={() => {
              setOpen(false);
              onRouting();
            }}
          >
            <Icon name="Route" size={14} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
              {t("Routing keeps a {n}% reserve", { n: reserve })}
            </Text>
            <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />
          </PopRow>
        </ScrollView>
      </Popover>
    </>
  );
}
