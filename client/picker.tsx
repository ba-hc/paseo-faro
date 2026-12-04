import { useComposer, useRpc, useSettings, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { BILLING_BADGE, BILLING_HINT, billingOf, costsExtra, type Billing } from "../shared/billing";
import { faroSettings, readFleet, type FaroProfile, type RoutePickOut } from "../shared/contracts";
import {
  VENDOR_LABEL,
  currentLanes,
  healthByProvider,
  horseEffort,
  isWorkhorse,
  subscriptionOf,
  usableLanes,
  vendorOf,
  type Lane,
  type ProviderInfo,
  type QuotaInfo,
} from "../shared/router";
import { hasVendorMark, VendorMark } from "./art";
import { effortBars, modelStem, tidyName } from "./logic";
import { fuzzyHas } from "./fuzzy";
import { useFleet, vendorColor } from "./fleet";
import { useQueryClient } from "@tanstack/react-query";
import { useLang, useT } from "./i18n";
import { Chevron, useTooltip } from "./motion";
import { POP_PAD, PopDivider, PopHeader, PopRow, Popover, rowFill, swallowEscape, useKeepInView } from "./popover";
import { MONO, R, SANS, T, alpha, hairline, isLight, isStepped, modelLabel, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Chip, PixelLoader, Segmented, edge, quotaTone, useEase } from "./ui";
import { holdNativePicker } from "./web";
import { useSwitchLog } from "./modellog";
import { useSelf } from "./self";

/**
 * The model picker: a frosted popover that springs out of its button. Search sits on top; under
 * it Auto, your profiles, and every current model grouped by who serves it (the provider's mark
 * and what's left of its quota on the heading), one to a 34px line with the maker's mark. The
 * effort is a segmented control in the footer, so choosing one never moves a row; with Auto the
 * footer says why Faro picks what it picks. In an arena it picks two to four, numbered in the
 * order you chose them.
 */

const WEB = Platform.OS === "web";

export type ModelChoice = { kind: "auto" } | { kind: "profile"; id: string } | { kind: "lane"; key: string; effort: string | null };
export type Launch = { name: string; config: { provider: string; thinkingOptionId?: string; modeId?: string } };

export type ModelOption = {
  lane: Lane;
  name: string;
  maker: string;
  /** Share of the tightest quota window left, when the host reports one. */
  left: number | null;
  horse: boolean;
  /** The effort a hand pick starts at: the workhorse pin, else the model's default. */
  effort: string | null;
  /** How it's paid for: in a plan you already have, or money on top (Fable's extra credits, Zen). */
  billing: Billing | null;
};

export type RouteState = { pick: RoutePickOut | null; picks: RoutePickOut[]; blocked: string[]; loading: boolean };

const EFFORT_LABEL: Record<string, string> = { none: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "X-High", max: "Max" };
const EFFORT_SHORT: Record<string, string> = { minimal: "Min", medium: "Med", xhigh: "XHigh" };
export const effortLabel = (id: string) => EFFORT_LABEL[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
/** For segments, where five have to fit a phone. */
const effortShort = (id: string) => EFFORT_SHORT[id] ?? effortLabel(id);

function startEffort(lane: Lane, horses: string[] | undefined): string | null {
  const opts = lane.thinkingOptions;
  return horseEffort(lane, horses) ?? lane.defaultThinking ?? (opts.includes("medium") ? "medium" : (opts[0] ?? null));
}

/**
 * Current models the host can run, with quota and workhorse marks. `all` adds older, long-context
 * and out-of-scope models, so a chat already on one of them still finds its row.
 */
export function useModels(hostId: string): { loading: boolean; options: ModelOption[]; all: ModelOption[]; refresh: () => Promise<void>; refreshing: boolean } {
  const fleet = useFleet(hostId);
  const fetchFleet = useRpc(readFleet);
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  /** Reads the providers and their quotas again, past the daemon's one-minute cache. */
  const refresh = async () => {
    // Two quick taps read the providers once; the first request owns the busy state.
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      // The forced read is the fresh answer: put it in the cache rather than reading the fleet again.
      const fresh = await fetchFleet({ force: true });
      queryClient.setQueryData(["faro-fleet", hostId], fresh);
    } finally {
      refreshingRef.current = false;
      if (alive.current) setRefreshing(false);
    }
  };
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? settings.values : null;
  const scope = values?.routeOpencode ?? "deepseek-go";
  const horses = values?.routeWorkhorses;
  const data = fleet.data;
  const { options, all } = useMemo(() => {
    if (!data) return { options: [], all: [] };
    const health = healthByProvider(data.quotas as QuotaInfo[], Date.now());
    const option = (lane: Lane): ModelOption => {
      const h = health.get(subscriptionOf(lane.provider));
      const scoped = (h?.models ?? []).filter((m) => lane.key.toLowerCase().includes(m.hint)).map((m) => m.remaining);
      return {
        lane,
        name: tidyName(lane.modelLabel ?? modelLabel(lane.key)),
        maker: lane.providerLabel,
        left: h && !h.problem ? Math.min(h.remaining, ...scoped) : null,
        horse: isWorkhorse(lane, horses),
        effort: startEffort(lane, horses),
        billing: billingOf(lane),
      };
    };
    const providers = data.providers as ProviderInfo[];
    return {
      options: currentLanes(usableLanes(providers, { opencode: scope })).map(option),
      all: usableLanes(providers, { opencode: "all" }).map(option),
    };
  }, [data, scope, horses]);
  return { loading: fleet.isLoading, options, all, refresh, refreshing };
}

export function profileLaunch(p: FaroProfile): Launch {
  return {
    name: p.name,
    config: {
      provider: p.provider,
      ...(p.thinkingOptionId ? { thinkingOptionId: p.thinkingOptionId } : {}),
      ...(p.modeId ? { modeId: p.modeId } : {}),
    },
  };
}

export function optionLaunch(o: ModelOption, effort: string | null): Launch {
  return { name: o.name, config: { provider: o.lane.key, ...(effort ? { thinkingOptionId: effort } : {}) } };
}

/** Arena picks are "lane:<key>" or "profile:<id>". */
export function launchOf(id: string, options: ModelOption[], profiles: FaroProfile[]): Launch | null {
  if (id.startsWith("lane:")) {
    const o = options.find((x) => x.lane.key === id.slice(5));
    return o ? optionLaunch(o, o.effort) : null;
  }
  const p = profiles.find((x) => x.id === id.slice(8));
  return p ? profileLaunch(p) : null;
}

const pickName = (p: RoutePickOut) => tidyName(p.modelLabel ?? p.label);

function profileVendor(p: FaroProfile): string {
  const [provider, ...model] = p.provider.split("/");
  return vendorOf(provider ?? p.provider, model.join("/") || null);
}

/** The model part of a profile's "provider/model", which names the maker on a gateway. */
function profileModel(p: FaroProfile): string | null {
  const slash = p.provider.indexOf("/");
  return slash >= 0 ? p.provider.slice(slash + 1) : null;
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────────

/** Below this a mark's detail blurs into a blot; the letter reads better. */
const MARK_MIN = 24;

/** A tile's light: a soft highlight from the top-left and a lit rim, on web. */
function tileLight(radius: number): ViewStyle {
  if (!WEB) return { borderRadius: radius };
  return {
    borderRadius: radius,
    backgroundImage: "linear-gradient(160deg, rgba(255, 255, 255, 0.28) 0%, rgba(255, 255, 255, 0) 55%)",
    boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.3), inset 0 0 0 0.5px rgba(255, 255, 255, 0.16), 0 1px 2px rgba(0, 0, 0, 0.12)",
  } as unknown as ViewStyle;
}

/** An app-icon-like tile: the vendor's mark (or initial, when small) on its colour, or a sparkle for Auto. */
export function ModelTile({ c, vendor, model, size = 28, auto }: { c: Colors; vendor?: string; model?: string | null; size?: number; auto?: boolean }) {
  const radius = Math.round(size * 0.3);
  if (auto || !vendor) {
    return (
      <View style={[{ width: size, height: size, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }, tileLight(radius)]}>
        <Icon name="Sparkles" size={Math.round(size * 0.52)} color={c.accentForeground} />
      </View>
    );
  }
  const color = vendorColor(vendor);
  const ink = isLight(color) ? "rgba(20, 20, 24, 0.86)" : "#FFFFFF";
  // The vendor's mark where it stays crisp; small tiles keep the letter. On the vendor's colour the
  // mark is knocked out in one ink, as app icons do: its own colours would sink into the tile.
  const mark = size >= MARK_MIN && hasVendorMark(vendor, model);
  return (
    <View style={[{ width: size, height: size, backgroundColor: color, alignItems: "center", justifyContent: "center" }, tileLight(radius)]}>
      {mark ? (
        <VendorMark vendor={vendor} model={model} size={Math.round(size * 0.62)} color={ink} solid />
      ) : (
        <Text style={{ color: ink, fontSize: Math.round(size * 0.5), fontWeight: "700", fontFamily: SANS, lineHeight: Math.round(size * 0.62) }}>
          {(VENDOR_LABEL[vendor] ?? vendor).charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

/** The same tile with an icon, for rows that aren't models. */
export function GlyphTile({ c, icon, size = 28 }: { c: Colors; icon: string; size?: number }) {
  const light = isLight(c.surface0);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        backgroundColor: alpha(c.accent, light ? 0.12 : 0.2),
        alignItems: "center",
        justifyContent: "center",
        ...edge(`inset 0 0 0 0.5px ${alpha(c.accent, light ? 0.18 : 0.28)}`),
      }}
    >
      <Icon name={icon} size={Math.round(size * 0.5)} color={c.accent} />
    </View>
  );
}

export function Quota({ c, left }: { c: Colors; left: number | null }) {
  if (left == null) return null;
  return <Text style={{ color: quotaTone(c, left, c.foregroundMuted), fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${Math.round(left * 100)}%`}</Text>;
}

/**
 * Vendor colours are chosen for dark glass. On a light surface the pale ones (OpenCode's amber)
 * deepen so the mark still reads; the rest are mid-tones that read on both.
 */
function markInk(color: string, lightSurface: boolean): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!lightSurface || !m) return color;
  const n = parseInt(m[1]!, 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
  if ((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 < 0.66) return color;
  return `#${rgb.map((v) => Math.round(v * 0.62).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A model's vendor as its own mark, with no tile behind it, so the name leads: colour marks in
 * their colours, one-colour marks in the text colour. `model` names the maker behind a gateway
 * (Kimi on OpenCode). A vendor without a mark shows its initial in the vendor's colour. Auto is a
 * sparkle; `icon` draws any other glyph (an arena of several models).
 */
export function ModelMark({
  c,
  vendor,
  model,
  size = 15,
  auto,
  icon,
}: {
  c: Colors;
  vendor?: string | null;
  model?: string | null;
  size?: number;
  auto?: boolean;
  icon?: string;
}) {
  const box: ViewStyle = { width: size + 3, height: size + 3, alignItems: "center", justifyContent: "center" };
  if (icon) return <View style={box}><Icon name={icon} size={size} color={c.foregroundMuted} /></View>;
  if (auto || !vendor) return <View style={box}><Icon name="Sparkles" size={size} color={c.accent} /></View>;
  if (hasVendorMark(vendor, model)) return <View style={box}><VendorMark vendor={vendor} model={model} size={size} color={c.foreground} /></View>;
  const color = markInk(vendorColor(vendor), isLight(c.surface0));
  return (
    <View style={box}>
      <Text style={{ color, fontSize: Math.round(size * 0.92), lineHeight: size + 3, fontWeight: "800", fontFamily: SANS }}>
        {(VENDOR_LABEL[vendor] ?? vendor).charAt(0).toUpperCase()}
      </Text>
    </View>
  );
}

/**
 * How a model is paid for, in a word: Plan, Go, Per use, Extra or Free. One quiet outlined badge;
 * only what costs money on top gets weight (full ink, semibold). Hover (and screen readers) get
 * the sentence. A tap on it is a tap on its row.
 */
export function BillingBadge({ c, billing, onPress }: { c: Colors; billing: Billing | null; onPress?: () => void }) {
  const t = useT();
  const tip = useTooltip(c, billing ? t(BILLING_HINT[billing]) : null);
  if (!billing) return null;
  const paid = costsExtra(billing);
  const line = neutral(isLight(c.surface0)).line;
  // An inset ring on web; native draws no inset shadows, so a hairline border there.
  const ring: ViewStyle = Platform.OS === "web" ? ({ boxShadow: `inset 0 0 0 1px ${line}` } as ViewStyle) : { borderWidth: 1, borderColor: line };
  return (
    <Pressable
      {...tip}
      accessible={false}
      focusable={false}
      onPress={onPress}
      style={[{ height: 18, paddingHorizontal: 6, borderRadius: R.badge, justifyContent: "center" }, ring]}
    >
      <Text numberOfLines={1} style={{ color: paid ? c.foreground : c.foregroundMuted, fontSize: 10.5, lineHeight: 13, fontWeight: paid ? "600" : "500", fontFamily: SANS }}>
        {t(BILLING_BADGE[billing])}
      </Text>
    </Pressable>
  );
}

/** The effort at a glance, for a trigger: rising bars lit up to the pick (logic.effortBars). */
export function EffortBars({ c, lit, bars = 4 }: { c: Colors; lit: number; bars?: number }) {
  const square = isStepped();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 1.5, height: 11 }}>
      {Array.from({ length: bars }, (_, i) => (
        <View
          key={i}
          style={{ width: 2.5, height: Math.round(4 + (i * 7) / Math.max(1, bars - 1)), borderRadius: square ? 0 : 1, backgroundColor: i < lit ? c.accent : alpha(c.foreground, 0.18) }}
        />
      ))}
    </View>
  );
}

/** What's left of a quota, as quiet text: grey, then amber and red as it runs low. */
function QuotaText({ c, left }: { c: Colors; left: number }) {
  return <Text style={{ color: quotaTone(c, left, c.foregroundMuted), fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${Math.round(left * 100)}%`}</Text>;
}

/** What a screen reader hears for a model row, after the action ("Use Opus 5.5 on Claude"). */
function modelSpoken(t: ReturnType<typeof useT>, o: ModelOption): string {
  return [
    o.left != null ? t(", {pct}% left", { pct: Math.round(o.left * 100) }) : "",
    o.horse ? t(", workhorse") : "",
    o.billing ? `, ${t(BILLING_HINT[o.billing])}` : "",
  ].join("");
}

// ── Groups ────────────────────────────────────────────────────────────────────────────────────

/**
 * The models one provider serves, with that provider's quota and how it usually bills. `provider`
 * picks the heading's mark: Codex's own, where its rows wear OpenAI's.
 */
type Group = { key: string; maker: string; vendor: string; provider: string; options: ModelOption[]; left: number | null; billing: Billing | null };

function groupsOf(options: ModelOption[]): Group[] {
  const by = new Map<string, Group>();
  for (const o of options) {
    let g = by.get(o.maker);
    if (!g) {
      g = { key: o.maker, maker: o.maker, vendor: vendorOf(o.lane.provider, null), provider: subscriptionOf(o.lane.provider), options: [], left: null, billing: null };
      by.set(o.maker, g);
    }
    g.options.push(o);
  }
  for (const g of by.values()) {
    // The provider's own window is the loosest a row reports; a row under it has a tighter, model-only one.
    const lefts = g.options.map((o) => o.left).filter((x): x is number => x != null);
    g.left = lefts.length ? Math.max(...lefts) : null;
    const counts = new Map<Billing, number>();
    for (const o of g.options) if (o.billing) counts.set(o.billing, (counts.get(o.billing) ?? 0) + 1);
    g.billing = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  return [...by.values()];
}

/** Search and the provider filter show once the list is long enough to need them. */
const FINDER_AT = 8;

/** The query and the provider filter, shared by every picker. */
function useFinder(options: ModelOption[]) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const groups = useMemo(() => groupsOf(options), [options]);
  // A filter for a provider that left the list (a refresh, a provider switched off) lets go.
  const shown = group && groups.some((g) => g.key === group) ? group : null;
  const q = query.trim().toLowerCase();
  return {
    query,
    setQuery,
    q,
    group: shown,
    setGroup,
    groups,
    profileShows: (p: FaroProfile) => (!shown || groups.find((g) => g.key === shown)?.vendor === vendorOf(p.provider.split("/")[0] ?? p.provider, null)) && matches(q, p.name, p.provider),
    modelShows: (o: ModelOption) => (!shown || o.maker === shown) && matches(q, o.name, o.maker, o.lane.key),
  };
}

/**
 * A provider's heading in the list: its mark and name in small grey letters, and what's left of
 * its quota in words ("62% left"), amber then red as it runs low.
 */
function GroupHeader({ c, g }: { c: Colors; g: Group }) {
  const t = useT();
  // The provider's own mark (Codex, OpenCode), else its vendor's; none leaves the name alone.
  const mark = hasVendorMark(g.provider) ? g.provider : hasVendorMark(g.vendor) ? g.vendor : null;
  const left = g.left != null ? t("{pct}% left", { pct: Math.round(g.left * 100) }) : null;
  const quiet = alpha(c.foregroundMuted, 0.8);
  return (
    <PopHeader
      c={c}
      title={g.maker}
      mark={mark ? <VendorMark vendor={mark} size={12} color={c.foreground} /> : null}
      right={left}
      rightColor={g.left != null ? quotaTone(c, g.left, quiet) : quiet}
    />
  );
}

// ── Lines ─────────────────────────────────────────────────────────────────────────────────────

/** The check for one pick, or the order of a pick among several (1 to 4). */
function Check({ c, on, multi, order }: { c: Colors; on: boolean; multi: boolean; order?: number }) {
  if (!multi) return <View style={{ width: 16, alignItems: "flex-end" }}>{on ? <Icon name="Check" size={14} color={c.accent} /> : null}</View>;
  return (
    <View
      style={{
        width: 18,
        height: 18,
        borderRadius: isStepped() ? 4 : 9,
        alignItems: "center",
        justifyContent: "center",
        ...(on ? { backgroundColor: c.accent } : { borderWidth: 1.25, borderColor: alpha(c.foreground, 0.2) }),
      }}
    >
      {on ? (
        order ? (
          <Text style={{ color: c.accentForeground, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{order}</Text>
        ) : (
          <Icon name="Check" size={12} color={c.accentForeground} />
        )
      ) : null}
    </View>
  );
}

/** A model's name, a profile's or Auto's, in a list line: bolder once chosen. */
function lineName(c: Colors, selected: boolean, shrink = true) {
  return { flexShrink: shrink ? 1 : 0, color: c.foreground, fontSize: T.body, fontWeight: selected ? "600" : "400", letterSpacing: -0.1, fontFamily: SANS } as const;
}

/** The grey words after a name: what Auto runs now, what a profile runs. */
function lineDetail(c: Colors) {
  return { flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS } as const;
}

/**
 * One model on one 34px line: its mark and name; on the right how it's paid for when that costs
 * extra or is free, a tighter quota of its own, its effort once chosen, and the tick.
 */
function ModelLine({
  c,
  o,
  group,
  selected,
  highlighted,
  multi = false,
  order,
  dim = false,
  effort,
  label,
  onPress,
}: {
  c: Colors;
  o: ModelOption;
  group: Group;
  selected: boolean;
  highlighted: boolean;
  multi?: boolean;
  order?: number;
  dim?: boolean;
  /** The chosen row shows its effort in words. */
  effort?: string | null;
  label: string;
  onPress: () => void;
}) {
  const t = useT();
  const badge = o.billing && (costsExtra(o.billing) || o.billing === "free") ? o.billing : null;
  const own = o.left != null && (group.left == null || o.left < group.left - 0.05) ? o.left : null;
  return (
    <PopRow c={c} label={label} selected={selected} highlighted={highlighted} dim={dim} check={false} onPress={onPress}>
      <ModelMark c={c} vendor={o.lane.vendor} model={o.lane.model} size={15} />
      <Text numberOfLines={1} style={lineName(c, selected)}>
        {o.name}
      </Text>
      <View style={{ flex: 1, minWidth: 8 }} />
      {badge ? <BillingBadge c={c} billing={badge} onPress={onPress} /> : null}
      {own != null ? <QuotaText c={c} left={own} /> : null}
      {selected && effort && o.lane.thinkingOptions.length >= 2 ? (
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t(effortLabel(effort))}</Text>
      ) : null}
      <Check c={c} on={selected} multi={multi} order={order} />
    </PopRow>
  );
}

/** Auto as the list's first line: Faro's own pick, by task and quota, with what it would run now in grey. */
function AutoCard({
  c,
  detail,
  selected,
  highlighted,
  multi = false,
  trailing,
  label,
  onPress,
}: {
  c: Colors;
  detail: string;
  selected: boolean;
  highlighted: boolean;
  multi?: boolean;
  trailing?: ReactNode;
  label: string;
  onPress: () => void;
}) {
  const t = useT();
  return (
    <PopRow c={c} label={label} selected={selected} highlighted={highlighted} check={false} onPress={onPress}>
      <ModelMark c={c} auto size={15} />
      <Text style={lineName(c, selected, false)}>{t("Auto")}</Text>
      <Text numberOfLines={1} style={lineDetail(c)}>
        {detail}
      </Text>
      {trailing}
      <Check c={c} on={selected} multi={multi} />
    </PopRow>
  );
}

/** A profile as a line: its vendor's mark and name, the model and effort it runs in grey. */
function ProfileChip({
  c,
  p,
  on,
  highlighted,
  multi = false,
  order,
  dim = false,
  label,
  onPress,
}: {
  c: Colors;
  p: FaroProfile;
  on: boolean;
  highlighted: boolean;
  multi?: boolean;
  order?: number;
  dim?: boolean;
  label: string;
  onPress: () => void;
}) {
  const t = useT();
  const runs = [tidyName(modelLabel(p.provider)), p.thinkingOptionId ? t(effortLabel(p.thinkingOptionId)) : null].filter(Boolean).join(" · ");
  return (
    <PopRow c={c} label={label} selected={on} highlighted={highlighted} dim={dim} check={false} onPress={onPress}>
      <ModelMark c={c} vendor={profileVendor(p)} model={profileModel(p)} size={15} />
      <Text numberOfLines={1} style={lineName(c, on)}>
        {p.name}
      </Text>
      <Text numberOfLines={1} style={lineDetail(c)}>
        {runs}
      </Text>
      <Check c={c} on={on} multi={multi} order={order} />
    </PopRow>
  );
}

/** The profiles' heading in the list, with what a profile fixes on the right. */
function ProfilesHeading({ c }: { c: Colors }) {
  const t = useT();
  return <PopHeader c={c} title={t("Profiles")} right={t("model and effort")} />;
}

/**
 * ArrowUp/ArrowDown move a highlight through `count` rows. Each time the filter `q` changes it
 * lands on row `first` (nothing while the query is empty), so Enter picks what the highlight shows.
 */
export function useHighlight(count: number, q: string, first = 0): { hi: number | null; move: (d: 1 | -1) => void } {
  const [hi, setHi] = useState<number | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setHi(q ? first : null), [q]);
  const move = (d: 1 | -1) => {
    if (!count) return;
    setHi((h) => {
      const at = h === null ? (d > 0 ? -1 : count) : Math.min(h, count - 1);
      return (at + d + count) % count;
    });
  };
  return { hi: hi === null || count === 0 ? null : Math.min(hi, count - 1), move };
}

/** A soft confirm for removing one of many: the first tap arms a key for a few seconds, a second tap confirms. */
export function useArmedKey(ms = 4_000): { armed: string | null; arm: (key: string | null) => void } {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(null), ms);
    return () => clearTimeout(id);
  }, [armed, ms]);
  return { armed, arm: setArmed };
}

export function Row({
  c,
  tile,
  title,
  detail,
  trailing,
  selected,
  multi = false,
  dim = false,
  check = true,
  label,
  onPress,
  highlighted = false,
}: {
  c: Colors;
  tile: ReactNode;
  title: string;
  detail?: string | null;
  trailing?: ReactNode;
  selected: boolean;
  multi?: boolean;
  dim?: boolean;
  /** Rows that act rather than choose have no check column. */
  check?: boolean;
  label: string;
  onPress: () => void;
  /** The keyboard highlight (useHighlight): what Enter picks. */
  highlighted?: boolean;
}) {
  const ease = useEase("background-color, box-shadow, transform", 120);
  const ref = useKeepInView(highlighted);
  return (
    <Pressable
      ref={ref as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }} aria-selected={selected}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        minHeight: 48,
        paddingVertical: 7,
        paddingHorizontal: 8,
        borderRadius: R.control,
        opacity: dim ? 0.45 : 1,
        backgroundColor: rowFill(c, st as Hover, highlighted),
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      {tile}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13.5, fontWeight: "500", letterSpacing: -0.15, fontFamily: SANS }}>
          {title}
        </Text>
        {detail ? (
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, marginTop: 1, fontFamily: SANS }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {trailing}
      {check ? <Check c={c} on={selected} multi={multi} /> : null}
    </Pressable>
  );
}

/** `title` is English (or a name) and is translated here. */
export function Section({ c, title, children }: { c: Colors; title: string; children: ReactNode }) {
  const t = useT();
  return (
    <View>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", paddingHorizontal: 10, paddingTop: 10, paddingBottom: 3, fontFamily: SANS }}>{t(title)}</Text>
      {children}
    </View>
  );
}

export function Search({
  c,
  value,
  onChange,
  placeholder = "Search models",
  onSubmit,
  onMove,
  onEffort,
  bare = false,
}: {
  c: Colors;
  value: string;
  onChange: (v: string) => void;
  /** No field of its own: the 34px top row of a menu, over a hairline. */
  bare?: boolean;
  /** English; translated here. */
  placeholder?: string;
  /** Enter: picks the highlighted row (the first match while typing). */
  onSubmit?: () => void;
  /** ArrowUp/ArrowDown move the list's highlight; with it, Enter also works on an empty query. */
  onMove?: (d: 1 | -1) => void;
  /** Alt+ArrowLeft/Right step the chosen model's effort (plain arrows still move the caret). */
  onEffort?: (d: 1 | -1) => void;
}) {
  const t = useT();
  const hint = t(placeholder);
  const light = isLight(c.surface0);
  return (
    <View
      style={
        bare
          ? { flexDirection: "row", alignItems: "center", gap: 8, height: 34, paddingHorizontal: 8 }
          : {
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              height: 36,
              paddingHorizontal: 11,
              borderRadius: R.control,
              backgroundColor: alpha(c.foreground, light ? 0.045 : 0.08),
              ...edge(light ? "inset 0 1px 2px rgba(20, 24, 36, 0.05), inset 0 0 0 0.5px rgba(20, 24, 36, 0.06)" : "inset 0 1px 2px rgba(0, 0, 0, 0.25), inset 0 0 0 0.5px rgba(255, 255, 255, 0.06)"),
            }
      }
    >
      <Icon name="Search" size={15} color={c.foregroundMuted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={hint}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={hint}
        autoFocus={Platform.OS === "web"}
        returnKeyType={onSubmit ? "go" : "search"}
        onSubmitEditing={onSubmit && (value.trim() || onMove) ? onSubmit : undefined}
        // Picking in a multi-select list keeps the field focused, so the arrows keep working.
        blurOnSubmit={onMove ? false : undefined}
        submitBehavior={onMove ? "submit" : undefined}
        onKeyPress={(e) => {
          const key = e.nativeEvent.key;
          const alt = !!(e.nativeEvent as { altKey?: boolean }).altKey;
          const ev = e as unknown as { preventDefault?: () => void; stopPropagation?: () => void };
          // Escape clears the query first; a second Escape reaches the panel and closes it.
          if (key === "Escape" && value) {
            ev.stopPropagation?.();
            swallowEscape();
            onChange("");
          } else if (onMove && (key === "ArrowDown" || key === "ArrowUp")) {
            ev.preventDefault?.();
            onMove(key === "ArrowDown" ? 1 : -1);
          } else if (onEffort && alt && (key === "ArrowLeft" || key === "ArrowRight")) {
            ev.preventDefault?.();
            onEffort(key === "ArrowRight" ? 1 : -1);
          }
        }}
        style={{ flex: 1, color: c.foreground, fontSize: bare ? T.body : 13.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0, paddingVertical: 0 }}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("Clear search")} hitSlop={8} onPress={() => onChange("")}>
          {(s) => <Icon name="CircleX" size={15} color={(s as Hover).hovered ? c.foreground : c.foregroundMuted} />}
        </Pressable>
      ) : null}
    </View>
  );
}

/** A search over a few fields, fuzzy (words in any order, a slip in a longer word, accents ignored). */
export const matches = (q: string, ...parts: Array<string | null | undefined>) => !q || fuzzyHas(q, parts.filter(Boolean).join(" "));

// ── Trigger ───────────────────────────────────────────────────────────────────────────────────

/**
 * The model control in the composer toolbar: the vendor's mark, what will run, an amber badge when
 * it costs money on top, and a chevron. Plain text at rest, a soft wash on hover and while open.
 * The effort shows on hover.
 */
export function ModelTrigger({
  c,
  open,
  onPress,
  tile,
  title,
  detail,
  label,
  testID,
  titleMax,
  focusRef,
  effort = null,
  efforts = [],
  billing = null,
}: {
  c: Colors;
  open: boolean;
  onPress: () => void;
  tile: ReactNode;
  title: string;
  detail?: string | null;
  label: string;
  testID?: string;
  titleMax?: number;
  /** Gets the button: its picker anchors to it, and closing puts focus back on it. */
  focusRef?: { current: unknown };
  /** The effort and the model's options, for the bars. */
  effort?: string | null;
  efforts?: string[];
  billing?: Billing | null;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const ease = useEase("background-color, box-shadow, transform", 150);
  const lit = effortBars(efforts, effort);
  const extra = costsExtra(billing) && billing ? billing : null;
  const tip = useTooltip(c, open ? null : [lit > 0 && effort ? t("Effort: {effort}", { effort: t(effortLabel(effort)) }) : null, extra ? t(BILLING_HINT[extra]) : null].filter(Boolean).join(" · "));
  const setRef = (node: unknown) => {
    if (focusRef) focusRef.current = node;
    if ("ref" in tip) tip.ref(node);
  };
  return (
    <Pressable
      {...tip}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }} aria-expanded={open}
      ref={setRef as never}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        maxWidth: "100%",
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.chip,
        backgroundColor: open ? alpha(c.foreground, light ? 0.08 : 0.12) : (st as Hover).hovered ? alpha(c.foreground, light ? 0.05 : 0.08) : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.97 : 1 }],
      } as ViewStyle, ease]}
    >
      {tile}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", letterSpacing: -0.15, fontFamily: SANS, maxWidth: titleMax, flexShrink: titleMax ? 1 : 0 }}>
        {title}
      </Text>
      {detail ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS, flexShrink: 1 }}>
          {detail}
        </Text>
      ) : null}
      {extra ? <BillingBadge c={c} billing={extra} onPress={onPress} /> : null}
      <Chevron open={open} color={c.foregroundMuted} size={11} />
    </Pressable>
  );
}

export type TriggerInfo = {
  vendor: string | null;
  /** The model id, for the mark of a maker behind a gateway (ModelMark's `model`). */
  model?: string | null;
  title: string;
  detail: string | null;
  /** The effort that will run, and the options it's one of (for the trigger's bars). */
  effort: string | null;
  efforts: string[];
  billing: Billing | null;
};

/** What the trigger shows for the current choice: who, what, at which effort, and how it's paid. */
export function triggerFor(choice: ModelChoice, route: RouteState, options: ModelOption[], profiles: FaroProfile[]): TriggerInfo {
  const lane = (key: string | undefined) => (key ? options.find((x) => x.lane.key === key) : undefined);
  if (choice.kind === "profile") {
    const p = profiles.find((x) => x.id === choice.id);
    const o = lane(p?.provider);
    return { vendor: p ? profileVendor(p) : null, model: p ? profileModel(p) : null, title: p?.name ?? "Profile", detail: null, effort: p?.thinkingOptionId ?? null, efforts: o?.lane.thinkingOptions ?? [], billing: o?.billing ?? null };
  }
  if (choice.kind === "lane") {
    const o = lane(choice.key);
    // A model with one effort (or one Faro no longer lists) names it in words, as before.
    const bars = !!o && o.lane.thinkingOptions.length >= 2;
    return {
      vendor: o?.lane.vendor ?? null,
      model: o?.lane.model ?? null,
      title: o?.name ?? "Model",
      detail: !bars && choice.effort ? effortLabel(choice.effort) : null,
      effort: choice.effort,
      efforts: o?.lane.thinkingOptions ?? [],
      billing: o?.billing ?? null,
    };
  }
  const none = { vendor: null, title: "Auto", effort: null, efforts: [], billing: null };
  if (route.loading && !route.pick) return { ...none, detail: null };
  if (!route.pick) return { ...none, detail: "nothing free" };
  const pick = route.pick;
  return { ...none, detail: pickName(pick), effort: pick.thinking, efforts: lane(pick.key)?.lane.thinkingOptions ?? [], billing: billingOf(pick) };
}

/** The trigger's spoken label: "Opus 5.5, High, bills extra credits". English parts are translated. */
export function triggerSpoken(t: ReturnType<typeof useT>, info: TriggerInfo): string {
  return [
    t(info.title),
    info.detail ? t(info.detail) : null,
    info.effort && !info.detail?.includes(effortLabel(info.effort)) ? t(effortLabel(info.effort)) : null,
    info.billing && costsExtra(info.billing) ? t(BILLING_HINT[info.billing]) : null,
  ]
    .filter(Boolean)
    .join(", ");
}

// ── The picker ────────────────────────────────────────────────────────────────────────────────

export const panelStyle = (c: Colors): ViewStyle => ({
  borderTopWidth: 1,
  borderTopColor: hairline(c),
  marginHorizontal: -6,
  paddingTop: 8,
});

/** Padding for Faro's lists in a Paseo modal, which fits its content and scrolls past 85%. */
export const SHEET: ViewStyle = { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14, gap: 0 };

/** The panel's closing word, in the accent. */
function DoneButton({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={(st) => ({ height: 26, paddingHorizontal: 8, borderRadius: R.badge, justifyContent: "center", backgroundColor: (st as Hover).hovered ? alpha(c.accent, 0.1) : "transparent" })}>
      <Text style={{ color: accentInk(c), fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

/**
 * The fixed parts of a picker inside the popover's padding: the search row, the list that scrolls
 * (it shrinks first when the window is short, so the panel never leaves it), and a footer when
 * there is one, each part over a hairline.
 */
function Shell({ c, top, footer, children }: { c: Colors; top: ReactNode; footer: ReactNode; children: ReactNode }) {
  return (
    <View style={{ flexShrink: 1, minHeight: 0, padding: POP_PAD }}>
      {top ? (
        <>
          {top}
          <PopDivider c={c} />
        </>
      ) : null}
      <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {children}
      </ScrollView>
      {footer ? (
        <>
          <PopDivider c={c} />
          <View style={{ gap: 6, padding: 2 }}>{footer}</View>
        </>
      ) : null}
    </View>
  );
}

function Empty({ c, text }: { c: Colors; text: string }) {
  return <Text style={{ color: c.foregroundMuted, fontSize: T.small, paddingHorizontal: 8, paddingVertical: 10, fontFamily: SANS }}>{text}</Text>;
}

/** A quiet line in a picker's footer (why a chat keeps its provider). `text` is English. */
function FootNote({ c, text }: { c: Colors; text: string }) {
  const t = useT();
  return <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16.5, paddingHorizontal: 6, paddingVertical: 2, fontFamily: SANS }}>{t(text)}</Text>;
}

/** The router's reasons are English fragments ("workhorse"); the first word starts the sentence. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Why Auto picks what it picks, under the list while Auto is the choice: the router's top reasons
 * and what Auto weighs, on the accent's soft wash. The reasons are built in English; in another
 * language only the ones it has words for show, so a line never mixes the two.
 */
function AutoWhy({ c, pick }: { c: Colors; pick: RoutePickOut }) {
  const t = useT();
  const lang = useLang();
  const reasons = pick.reasons
    .map((r) => t(r))
    .filter((r, i) => lang === "en" || r !== pick.reasons[i])
    .slice(0, 2);
  const lead = reasons.length ? `${sentence(reasons.join(", "))}. ` : "";
  return (
    <View style={{ flexDirection: "row", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: R.control - 3, backgroundColor: alpha(c.accent, 0.12) }}>
      <View style={{ marginTop: 1 }}>
        <Icon name="Sparkles" size={14} color={c.accent} />
      </View>
      <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 17.4, fontFamily: SANS }}>
        {lead}
        {t("Auto weighs the task, your quotas and who is already busy.")}
      </Text>
    </View>
  );
}

/** The effort under the list: its name, then the segments. */
function EffortRow({ c, children }: { c: Colors; children: ReactNode }) {
  const t = useT();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 6, paddingTop: 2 }}>
      <Text numberOfLines={1} style={{ minWidth: 44, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
        {t("Effort")}
      </Text>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </View>
  );
}

/** One model for a turn: Auto, a profile, or a model, with its effort in the footer. */
export function ModelPanel({
  c,
  choice,
  onChoose,
  profiles = [],
  models,
  route,
  note,
  onRefresh,
  refreshing = false,
  compact = false,
}: {
  c: Colors;
  choice: ModelChoice;
  /** `done` closes the panel. */
  onChoose: (choice: ModelChoice, done: boolean) => void;
  profiles?: FaroProfile[];
  models: { loading: boolean; options: ModelOption[] };
  /** Without a route there is no Auto row: a running chat already has its model. */
  route?: RouteState;
  note?: string | null;
  /** Reads the providers and quotas again; offered when nothing is free or no model shows. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** A phone: no key hints. */
  compact?: boolean;
}) {
  const t = useT();
  const find = useFinder(models.options);
  const { q } = find;
  const shownProfiles = profiles.filter(find.profileShows);
  const shownModels = models.loading ? [] : models.options.filter(find.modelShows);
  const shownGroups = find.groups.map((g) => ({ g, rows: g.options.filter((o) => shownModels.includes(o)) })).filter((x) => x.rows.length > 0);
  const pick = route?.pick ?? null;
  const autoDetail = !route
    ? ""
    : route.loading && !pick
      ? t("Picking…")
      : pick
        ? pickName(pick)
        : (route.blocked[0] ?? t("Nothing available"));
  const showAuto = !!route && matches(q, "auto") && !find.group;
  // Nothing free, or no model at all: a quota may have reset since the last read.
  const dry = !!onRefresh && ((!!route && !route.loading && !pick) || (!models.loading && models.options.length === 0));

  // The footer follows the choice: a model's own efforts; for Auto or a profile, the effort it will
  // run at, in words, since that isn't picked here.
  const laneOf = (key: string | null | undefined) => (key ? models.options.find((o) => o.lane.key === key) : undefined);
  const chosen = choice.kind === "lane" ? laneOf(choice.key) : undefined;
  const profile = choice.kind === "profile" ? profiles.find((p) => p.id === choice.id) : undefined;
  const efforts = chosen?.lane.thinkingOptions ?? [];
  const live = !!chosen && efforts.length >= 2;
  const setEffort = (id: string) => {
    if (choice.kind === "lane") onChoose({ kind: "lane", key: choice.key, effort: id }, false);
  };
  const stepEffort = (d: 1 | -1) => {
    if (!live || choice.kind !== "lane") return;
    const at = choice.effort ? efforts.indexOf(choice.effort) : -1;
    const next = efforts[Math.max(0, Math.min(efforts.length - 1, (at < 0 ? 0 : at) + d))];
    if (next && next !== choice.effort) setEffort(next);
  };
  /** The chosen model keeps its effort; another starts at its own. */
  const effortFor = (o: ModelOption) => (choice.kind === "lane" && choice.key === o.lane.key ? choice.effort : o.effort);

  // The keyboard's rows, in the order they show: Auto, profiles, models.
  const nav: Array<{ key: string; pick: () => void }> = [
    ...(showAuto ? [{ key: "auto", pick: () => onChoose({ kind: "auto" }, true) }] : []),
    ...shownProfiles.map((p) => ({ key: `profile:${p.id}`, pick: () => onChoose({ kind: "profile", id: p.id }, true) })),
    ...shownGroups.flatMap(({ rows }) => rows.map((o) => ({ key: `lane:${o.lane.key}`, pick: () => onChoose({ kind: "lane", key: o.lane.key, effort: effortFor(o) }, true) }))),
  ];
  // Typing lands on the first profile or model; Auto only when nothing else matches.
  const { hi, move } = useHighlight(nav.length, q, showAuto && nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi]?.key ?? null);
  const finder = profiles.length + models.options.length >= FINDER_AT;
  const submit = () => {
    if (hi !== null) nav[hi]?.pick();
    else onChoose(choice, true);
  };

  const top = finder ? <Search c={c} bare value={find.query} onChange={find.setQuery} onMove={move} onSubmit={submit} onEffort={live ? stepEffort : undefined} /> : null;
  const why = choice.kind === "auto" && pick ? <AutoWhy c={c} pick={pick} /> : null;
  const footer =
    live && chosen ? (
      <>
        <EffortRow c={c}>
          <Segmented c={c} label={t("{model} effort", { model: chosen.name })} options={efforts.map((id) => ({ key: id, label: t(effortShort(id)) }))} value={choice.kind === "lane" ? choice.effort : null} onChange={setEffort} />
        </EffortRow>
        {note ? <FootNote c={c} text={note} /> : null}
      </>
    ) : why || note ? (
      <>
        {why}
        {note ? <FootNote c={c} text={note} /> : null}
      </>
    ) : null;

  return (
    <Shell c={c} top={top} footer={footer}>
      {showAuto ? (
        <AutoCard
          c={c}
          detail={autoDetail}
          trailing={pick && costsExtra(billingOf(pick)) ? <BillingBadge c={c} billing={billingOf(pick)} onPress={() => onChoose({ kind: "auto" }, true)} /> : null}
          selected={choice.kind === "auto"}
          highlighted={lit === "auto"}
          label={pick ? t("Auto: Faro picks by task and quota, now {model}", { model: pickName(pick) }) : t("Auto: Faro picks by task and quota")}
          onPress={() => onChoose({ kind: "auto" }, true)}
        />
      ) : null}
      {dry && onRefresh ? (
        <View style={{ flexDirection: "row", paddingHorizontal: 4, paddingTop: 6 }}>
          <Chip c={c} flat icon="RefreshCw" label={t("Refresh models")} busy={refreshing} accessibilityLabel={t("Read the providers and their quotas again")} onPress={onRefresh} />
        </View>
      ) : null}
      {shownProfiles.length > 0 ? (
        <View>
          <ProfilesHeading c={c} />
          <View>
            {shownProfiles.map((p) => (
              <ProfileChip
                key={p.id}
                c={c}
                p={p}
                on={choice.kind === "profile" && choice.id === p.id}
                highlighted={lit === `profile:${p.id}`}
                label={t("Use profile {name}", { name: p.name })}
                onPress={() => onChoose({ kind: "profile", id: p.id }, true)}
              />
            ))}
          </View>
        </View>
      ) : null}
      {models.loading ? (
        <View style={{ padding: 16, alignItems: "center" }}>
          <PixelLoader color={c.foregroundMuted} size={2.5} />
        </View>
      ) : shownGroups.length === 0 ? (
        <Empty c={c} text={q || find.group ? t("No match.") : t("No models on this host.")} />
      ) : (
        shownGroups.map(({ g, rows }) => (
          <View key={g.key}>
            <GroupHeader c={c} g={g} />
            {rows.map((o) => {
              const on = choice.kind === "lane" && choice.key === o.lane.key;
              return (
                <ModelLine
                  key={o.lane.key}
                  c={c}
                  o={o}
                  group={g}
                  selected={on}
                  effort={on && choice.kind === "lane" ? choice.effort : null}
                  highlighted={lit === `lane:${o.lane.key}`}
                  label={`${t("Use {model} on {maker}", { model: o.name, maker: o.maker })}${modelSpoken(t, o)}`}
                  // A model with efforts stays open for the footer; a second tap on it, or one
                  // without efforts, is the whole choice.
                  onPress={() => onChoose({ kind: "lane", key: o.lane.key, effort: effortFor(o) }, on || o.lane.thinkingOptions.length < 2)}
                />
              );
            })}
          </View>
        ))
      )}
    </Shell>
  );
}

/** "haiku" or "opus" against "claude-haiku-5-5": the alias is one of the id's words. */
function isAlias(alias: string, model: string | null): boolean {
  if (!model || alias.includes("/") || alias.includes("-")) return false;
  return model.toLowerCase().split(/[-/.]/).includes(alias.toLowerCase());
}

// ── In a chat ─────────────────────────────────────────────────────────────────────────────────

/**
 * The model control in a chat's composer, in place of Paseo's (on web, where Faro can hide it).
 * A running chat keeps its provider, so it offers that provider's models; a new chat offers all.
 */
export function ChatModel({ theme, host, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const logSwitch = useSwitchLog();
  const self = useSelf();
  const toast = useToast();
  const t = useT();
  const c = theme.colors;
  const models = useModels(host.id);
  const [open, setOpen] = useState(false);
  const anchor = useRef<unknown>(null);
  const busy = useRef(false);
  const web = Platform.OS === "web";
  const a = composer.agent;
  const locked = composer.context === "agent";
  const exact = a.provider && a.model ? `${a.provider}/${a.model}` : null;
  // An agent may run on an alias such as "haiku": it stands for that provider's current model of the name.
  const alias = (list: ModelOption[]) =>
    a.provider && a.model ? list.find((o) => o.lane.provider === a.provider && isAlias(a.model!, o.lane.model)) : undefined;
  // Or on a dated build of one ("deepseek-v4.1-flash-1017" is "deepseek-v4.1-flash").
  const stem = a.model ? modelStem(a.model) : "";
  const build = (list: ModelOption[]) => (a.provider && stem ? list.find((o) => o.lane.provider === a.provider && !!o.lane.model && modelStem(o.lane.model) === stem) : undefined);
  const current = models.all.find((o) => o.lane.key === exact) ?? alias(models.options) ?? alias(models.all) ?? build(models.options) ?? build(models.all) ?? null;
  const base = locked && a.provider ? models.options.filter((o) => o.lane.provider === a.provider) : models.options;
  // An older model the chat already runs on keeps its row at the top.
  const options = current && !base.some((o) => o.lane.key === current.lane.key) ? [current, ...base] : base;
  // Paseo's own picker stays until Faro has something to offer. A model Faro doesn't list still
  // shows (by its own name) with its provider's models to switch to; only a chat with nothing to
  // pick keeps Paseo's, so a failed fleet read never leaves it with no picker at all.
  const ready = web && !models.loading && models.all.length > 0 && (!!current || options.length > 0);
  useEffect(() => (ready ? holdNativePicker() : undefined), [ready]);
  if (!ready) return null;
  const key = current?.lane.key ?? exact;
  const vendor = current?.lane.vendor ?? (a.provider ? vendorOf(a.provider, a.model) : null);
  const title = current?.name ?? (a.model ? tidyName(modelLabel(a.provider ?? "", a.model)) : t("Default model"));
  const others = locked && models.options.some((o) => o.lane.provider !== a.provider);
  const efforts = current?.lane.thinkingOptions ?? [];
  const bars = effortBars(efforts, a.thinking) > 0;

  const choose = async (next: ModelChoice, done: boolean) => {
    if (next.kind !== "lane" || busy.current) {
      if (done) setOpen(false);
      return;
    }
    const o = options.find((x) => x.lane.key === next.key);
    if (!o?.lane.model) return;
    busy.current = true;
    try {
      const switching = o.lane.provider !== a.provider;
      const changing = switching || o.lane.key !== current?.lane.key;
      if (switching) await composer.setProvider(o.lane.provider);
      if (changing) await composer.setModel(o.lane.model);
      // A running thread notes the switch in its chat (modellog.tsx; off with the setting).
      if (changing && self) logSwitch(self.agentId, title, o.name ?? o.lane.model);
      // A new provider or model resets the effort, so set it again even when the name matches.
      if (next.effort && (changing || next.effort !== a.thinking)) await composer.setThinking(next.effort);
      if (done) setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      busy.current = false;
    }
  };

  return (
    <>
      <ModelTrigger
        c={c}
        testID="faro-chat-model"
        open={open}
        focusRef={anchor}
        onPress={() => setOpen((v) => !v)}
        tile={<ModelMark c={c} vendor={vendor} model={current?.lane.model ?? a.model} size={14} />}
        title={title}
        titleMax={116}
        // Bars where the model's efforts are known; its name in words where they aren't.
        detail={a.thinking && !bars ? t(effortShort(a.thinking)) : null}
        effort={a.thinking}
        efforts={efforts}
        billing={current?.billing ?? null}
        label={t("Model: {model}. Change", {
          model: [title, a.thinking ? t(effortLabel(a.thinking)) : null, current?.billing && costsExtra(current.billing) ? t(BILLING_HINT[current.billing]) : null].filter(Boolean).join(", "),
        })}
      />
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} compact={layout.compact} label={t("Model")} width={420}>
        <ModelPanel
          c={c}
          compact={layout.compact}
          choice={key ? { kind: "lane", key, effort: a.thinking } : { kind: "auto" }}
          onChoose={(next, done) => void choose(next, done)}
          models={{ loading: models.loading, options }}
          note={others ? "A running chat keeps its provider. Start a new one for another." : null}
        />
      </Popover>
    </>
  );
}

export const ARENA_MAX = 4;

/** Two to four models for an arena, or Auto. Each runs at its own starting effort. */
export function ArenaPanel({
  c,
  ids,
  onChange,
  profiles,
  models,
  route,
  onDone,
  compact = false,
}: {
  c: Colors;
  ids: string[];
  onChange: (ids: string[]) => void;
  profiles: FaroProfile[];
  models: { loading: boolean; options: ModelOption[] };
  route: RouteState;
  onDone: () => void;
  compact?: boolean;
}) {
  const t = useT();
  const find = useFinder(models.options);
  const { q } = find;
  const full = ids.length >= ARENA_MAX;
  const toggle = (id: string) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : full ? ids : [...ids, id]);
  const orderOf = (id: string) => (ids.includes(id) ? ids.indexOf(id) + 1 : undefined);
  const autoDetail = route.loading && route.picks.length === 0 ? t("Picking…") : route.picks.map(pickName).join(", ") || (route.blocked[0] ?? t("Nothing available"));
  const shownProfiles = profiles.filter(find.profileShows);
  const shownModels = models.loading ? [] : models.options.filter(find.modelShows);
  const shownGroups = find.groups.map((g) => ({ g, rows: g.options.filter((o) => shownModels.includes(o)) })).filter((x) => x.rows.length > 0);
  // The keyboard's rows, in the order they show. Auto always shows; typing lands on the first match after it.
  const nav = ["auto", ...shownProfiles.map((p) => `profile:${p.id}`), ...shownGroups.flatMap(({ rows }) => rows.map((o) => `lane:${o.lane.key}`))];
  const { hi, move } = useHighlight(nav.length, q, nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi] ?? null);
  const finder = profiles.length + models.options.length >= FINDER_AT;
  const top = (
    <>
      {finder ? (
        <Search
          c={c}
          bare
          value={find.query}
          onChange={find.setQuery}
          onMove={move}
          onSubmit={() => {
            const id = hi === null ? null : nav[hi];
            if (id === "auto") onChange([]);
            else if (id) toggle(id);
            else onDone();
            // A typed search starts over after each pick; arrowing through the full list keeps its place.
            if (q) find.setQuery("");
          }}
        />
      ) : null}
    </>
  );
  const footer = (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 6, paddingTop: 2 }}>
        <View style={{ flexDirection: "row", gap: 4 }}>
          {Array.from({ length: ARENA_MAX }, (_, i) => (
            <View key={i} style={{ width: 16, height: 4, borderRadius: isStepped() ? 0 : 2, backgroundColor: i < ids.length ? c.accent : alpha(c.foreground, 0.14) }} />
          ))}
        </View>
        <Text numberOfLines={1} style={{ flex: 1, color: ids.length === 1 ? c.statusWarning : c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {ids.length === 0 ? t("Or pick 2 to 4 yourself.") : ids.length === 1 ? t("Pick at least one more.") : t("{count} of {max} picked.", { count: ids.length, max: ARENA_MAX })}
        </Text>
        <DoneButton c={c} label={t("Done")} onPress={onDone} />
      </View>
    </>
  );
  return (
    <Shell c={c} top={finder ? top : null} footer={footer}>
      {!find.group && matches(q, "auto") ? (
        <AutoCard
          c={c}
          detail={autoDetail}
          selected={ids.length === 0}
          highlighted={lit === "auto"}
          multi
          label={t("Auto: Faro picks {count} models from different vendors", { count: route.picks.length })}
          onPress={() => onChange([])}
        />
      ) : null}
      {shownProfiles.length > 0 ? (
        <View>
          <ProfilesHeading c={c} />
          <View>
            {shownProfiles.map((p) => {
              const id = `profile:${p.id}`;
              const on = ids.includes(id);
              return (
                <ProfileChip
                  key={id}
                  c={c}
                  p={p}
                  on={on}
                  multi
                  order={orderOf(id)}
                  dim={full && !on}
                  highlighted={lit === id}
                  label={on ? t("Remove profile {name}", { name: p.name }) : t("Add profile {name}", { name: p.name })}
                  onPress={() => toggle(id)}
                />
              );
            })}
          </View>
        </View>
      ) : null}
      {models.loading ? (
        <View style={{ padding: 16, alignItems: "center" }}>
          <PixelLoader color={c.foregroundMuted} size={2.5} />
        </View>
      ) : shownGroups.length === 0 ? (
        <Empty c={c} text={q || find.group ? t("No match.") : t("No models on this host.")} />
      ) : (
        shownGroups.map(({ g, rows }) => (
          <View key={g.key}>
            <GroupHeader c={c} g={g} />
            {rows.map((o) => {
              const id = `lane:${o.lane.key}`;
              const on = ids.includes(id);
              const spoken = `${on ? t("Remove {model} on {maker}", { model: o.name, maker: o.maker }) : t("Add {model} on {maker}", { model: o.name, maker: o.maker })}${o.effort ? `, ${t(effortLabel(o.effort))}` : ""}${modelSpoken(t, o)}`;
              return (
                <ModelLine
                  key={id}
                  c={c}
                  o={o}
                  group={g}
                  selected={on}
                  highlighted={lit === id}
                  multi
                  order={orderOf(id)}
                  dim={full && !on}
                  label={spoken}
                  onPress={() => toggle(id)}
                />
              );
            })}
          </View>
        ))
      )}
    </Shell>
  );
}
