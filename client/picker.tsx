import { useComposer, useRpc, useSettings, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type GestureResponderEvent, type ViewStyle } from "react-native";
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
import { effortBars, modelStem, snapStop, vendorsOf } from "./logic";
import { useFleet, vendorColor } from "./fleet";
import { useT } from "./i18n";
import { Chevron, useTooltip } from "./motion";
import { MONO, R, SANS, alpha, hairline, isLight, isStepped, modelLabel, type Colors, type Hover } from "./tokens";
import { Chip, PixelLoader, useEase } from "./ui";
import { holdNativePicker } from "./web";

/**
 * The model picker in the Home composer: Auto, your Paseo profiles, or any current model with
 * its effort. In an arena it picks two to four.
 *
 * Models sit one to a 34px line: the vendor's mark, the name, how it's paid for and what's left of
 * its quota. The effort lives in a dock under the list, so choosing one never moves a row.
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
  const [refreshing, setRefreshing] = useState(false);
  /** Reads the providers and their quotas again, past the daemon's one-minute cache. */
  const refresh = async () => {
    setRefreshing(true);
    try {
      await fetchFleet({ force: true });
      await fleet.refetch();
    } finally {
      setRefreshing(false);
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
        name: lane.modelLabel ?? modelLabel(lane.key),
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

const pickName = (p: RoutePickOut) => p.modelLabel ?? p.label;

function profileVendor(p: FaroProfile): string {
  const [provider, ...model] = p.provider.split("/");
  return vendorOf(provider ?? p.provider, model.join("/") || null);
}

// ── Pieces ────────────────────────────────────────────────────────────────────────────────────

/** Below this a mark's detail blurs into a blot; the letter reads better. */
const MARK_MIN = 24;

/** An app-icon-like tile: the vendor's mark (or initial, when small) on its colour, or a sparkle for Auto. */
export function ModelTile({ c, vendor, size = 28, auto }: { c: Colors; vendor?: string; size?: number; auto?: boolean }) {
  const radius = Math.round(size * 0.28);
  if (auto || !vendor) {
    return (
      <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: alpha(c.accent, 0.14), alignItems: "center", justifyContent: "center" }}>
        <Icon name="Sparkles" size={Math.round(size * 0.52)} color={c.accent} />
      </View>
    );
  }
  const color = vendorColor(vendor);
  const ink = isLight(color) ? "rgba(20, 20, 24, 0.86)" : "#FFFFFF";
  // The vendor's mark where it stays crisp; small tiles (the composer's trigger) keep the letter.
  const mark = size >= MARK_MIN && hasVendorMark(vendor);
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
      {mark ? (
        <VendorMark vendor={vendor} size={Math.round(size * 0.62)} color={ink} />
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
  return (
    <View style={{ width: size, height: size, borderRadius: Math.round(size * 0.28), backgroundColor: alpha(c.accent, 0.13), alignItems: "center", justifyContent: "center" }}>
      <Icon name={icon} size={Math.round(size * 0.5)} color={c.accent} />
    </View>
  );
}

export function Quota({ c, left }: { c: Colors; left: number | null }) {
  if (left == null) return null;
  const tone = left < 0.15 ? c.statusDanger : left < 0.35 ? c.statusWarning : c.foregroundMuted;
  return <Text style={{ color: tone, fontSize: 12, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${Math.round(left * 100)}%`}</Text>;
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
 * A model's vendor as its mark in the vendor's colour, with no tile behind it, so the name leads.
 * Auto is a sparkle; `icon` draws any other glyph (an arena of several models).
 */
export function ModelMark({ c, vendor, size = 15, auto, icon }: { c: Colors; vendor?: string | null; size?: number; auto?: boolean; icon?: string }) {
  const box: ViewStyle = { width: size + 3, height: size + 3, alignItems: "center", justifyContent: "center" };
  if (icon) return <View style={box}><Icon name={icon} size={size} color={c.foregroundMuted} /></View>;
  if (auto || !vendor) return <View style={box}><Icon name="Sparkles" size={size} color={c.accent} /></View>;
  const color = markInk(vendorColor(vendor), isLight(c.surface0));
  return (
    <View style={box}>
      {hasVendorMark(vendor) ? (
        <VendorMark vendor={vendor} size={size} color={color} />
      ) : (
        <Text style={{ color, fontSize: Math.round(size * 0.92), lineHeight: size + 3, fontWeight: "800", fontFamily: SANS }}>
          {(VENDOR_LABEL[vendor] ?? vendor).charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

/**
 * How a model is paid for, in a word: Plan, Go, Per use, Extra or Free. The ones that cost money
 * on top are amber, Free is green, the rest stay quiet. Hover (and screen readers) get the sentence.
 * A tap on it is a tap on its row.
 */
export function BillingBadge({ c, billing, onPress }: { c: Colors; billing: Billing | null; onPress?: () => void }) {
  const t = useT();
  const tip = useTooltip(c, billing ? t(BILLING_HINT[billing]) : null);
  if (!billing) return null;
  const loud = costsExtra(billing) || billing === "free";
  const tone = costsExtra(billing) ? c.statusWarning : billing === "free" ? c.statusSuccess : c.foregroundMuted;
  return (
    <Pressable
      {...tip}
      accessible={false}
      focusable={false}
      onPress={onPress}
      style={{ height: 17, paddingHorizontal: 5, borderRadius: R.badge, justifyContent: "center", backgroundColor: alpha(tone, loud ? 0.14 : 0.09) }}
    >
      <Text numberOfLines={1} style={{ color: tone, fontSize: 10.5, lineHeight: 13, fontWeight: "600", letterSpacing: 0.2, fontFamily: MONO }}>
        {t(BILLING_BADGE[billing])}
      </Text>
    </Pressable>
  );
}

/** Width of a quota bar and its share, so rows without one keep the column. */
const QUOTA_W = 53;

/** What's left of a model's tightest window: an 18×3 bar and the share, amber then red as it runs low. */
export function QuotaBar({ c, left, reserve = false }: { c: Colors; left: number | null; reserve?: boolean }) {
  if (left == null) return reserve ? <View style={{ width: QUOTA_W }} /> : null;
  const pct = Math.round(Math.max(0, Math.min(1, left)) * 100);
  const tone = left < 0.15 ? c.statusDanger : left < 0.35 ? c.statusWarning : null;
  return (
    <View style={{ width: QUOTA_W, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 5 }}>
      <View style={{ width: 18, height: 3, borderRadius: isStepped() ? 0 : 2, backgroundColor: alpha(c.foreground, 0.12), overflow: "hidden" }}>
        <View style={{ width: `${pct}%`, minWidth: pct > 0 ? 2 : 0, height: 3, backgroundColor: tone ?? alpha(c.foreground, 0.5) }} />
      </View>
      <Text style={{ width: 30, textAlign: "right", color: tone ?? c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${pct}%`}</Text>
    </View>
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
          style={{ width: 2.5, height: Math.round(4 + (i * 7) / Math.max(1, bars - 1)), borderRadius: square ? 0 : 1, backgroundColor: i < lit ? alpha(c.foreground, 0.78) : alpha(c.foreground, 0.18) }}
        />
      ))}
    </View>
  );
}

/** Half the thumb: the first and last stops sit this far inside the track's ends. */
const THUMB = 7;

/**
 * The effort as a slider with one stop per option. Drag or tap and it snaps; it commits on
 * release, so a chat sets its effort once rather than at every stop the thumb crosses. Arrow keys
 * (and screen readers' increment/decrement) step it. Off (dimmed) when there's nothing to pick.
 */
export function EffortSlider({
  c,
  options,
  value,
  onChange,
  disabled = false,
  label,
}: {
  c: Colors;
  options: string[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  label: string;
}) {
  const t = useT();
  const [w, setW] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  /** The track's left edge in page coordinates, taken when a drag starts. */
  const left = useRef(0);
  const ease = useEase("left, width", 140);
  const n = options.length;
  const at = value ? options.indexOf(value) : -1;
  const shown = drag ?? (at >= 0 ? at : null);
  const live = n >= 2 && !disabled;
  const span = Math.max(0, w - THUMB * 2);
  const stopAt = (x: number) => snapStop(span > 0 ? (x - THUMB) / span : 0, n);
  const xOf = (i: number) => THUMB + (n > 1 ? (span * i) / (n - 1) : 0);
  const commit = (i: number) => {
    setDrag(null);
    const id = options[i];
    if (id && id !== value) onChange(id);
  };
  const step = (d: 1 | -1) => {
    if (live) commit(Math.max(0, Math.min(n - 1, (at < 0 ? 0 : at) + d)));
  };
  const keys = WEB
    ? {
        onKeyDown: (e: { key: string; preventDefault: () => void }) => {
          const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          step(d);
        },
      }
    : {};
  const web = WEB ? ({ cursor: live ? "pointer" : "default", userSelect: "none", touchAction: "pan-y" } as unknown as ViewStyle) : null;
  const fill = shown != null && w > 0 ? xOf(shown) : 0;
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessible
      focusable={live}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !live }}
      accessibilityValue={shown != null && options[shown] ? { text: t(effortLabel(options[shown]!)) } : undefined}
      accessibilityActions={live ? [{ name: "increment" }, { name: "decrement" }] : undefined}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === "increment" ? 1 : -1)}
      {...(keys as object)}
      onStartShouldSetResponder={() => live}
      onMoveShouldSetResponder={() => live}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e: GestureResponderEvent) => {
        // The track's parts ignore the pointer, so the press lands here and locationX is ours.
        left.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
        setDrag(stopAt(e.nativeEvent.locationX));
      }}
      onResponderMove={(e: GestureResponderEvent) => setDrag(stopAt(e.nativeEvent.pageX - left.current))}
      onResponderRelease={(e: GestureResponderEvent) => commit(stopAt(e.nativeEvent.pageX - left.current))}
      onResponderTerminate={() => setDrag(null)}
      style={[{ flex: 1, minWidth: 90, height: 28, justifyContent: "center", opacity: live ? 1 : 0.4 }, web]}
    >
      <View pointerEvents="none" style={{ position: "absolute", left: THUMB, right: THUMB, top: 12, height: 4, borderRadius: isStepped() ? 0 : 2, backgroundColor: alpha(c.foreground, 0.12) }} />
      {w > 0 && shown != null ? (
        <View pointerEvents="none" style={[{ position: "absolute", left: THUMB, top: 12, height: 4, width: Math.max(0, fill - THUMB), borderRadius: isStepped() ? 0 : 2, backgroundColor: c.accent }, drag === null ? ease : null]} />
      ) : null}
      {w > 0 && n > 1
        ? options.map((id, i) => (
            <View
              key={id}
              pointerEvents="none"
              style={{ position: "absolute", left: xOf(i) - 1, top: 10, width: 2, height: 8, borderRadius: 1, backgroundColor: shown != null && i <= shown ? c.accent : alpha(c.foreground, 0.28) }}
            />
          ))
        : null}
      {w > 0 && shown != null ? (
        <View
          pointerEvents="none"
          style={[
            {
              position: "absolute",
              top: 7,
              left: fill - THUMB,
              width: THUMB * 2,
              height: THUMB * 2,
              borderRadius: isStepped() ? 2 : THUMB,
              backgroundColor: c.accent,
              borderWidth: 2,
              borderColor: c.accentForeground,
            },
            drag === null ? ease : null,
          ]}
        />
      ) : null}
    </View>
  );
}

/** A square filter button: All, or one vendor's mark. */
function FilterChip({ c, on, label, onPress, children }: { c: Colors; on: boolean; label: string; onPress: () => void; children: ReactNode }) {
  const tip = useTooltip(c, label);
  const ease = useEase("background-color, border-color", 120);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={(st) => [{
        minWidth: 26,
        height: 26,
        paddingHorizontal: 5,
        borderRadius: Math.min(R.control, 8),
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: on ? alpha(c.accent, 0.55) : "transparent",
        backgroundColor: on ? alpha(c.accent, 0.12) : (st as Hover).hovered ? alpha(c.foreground, 0.06) : "transparent",
      } as ViewStyle, ease]}
    >
      {children}
    </Pressable>
  );
}

/** One button per vendor in the list, and All. Hidden when the list has a single vendor. */
export function VendorFilter({ c, vendors, value, onChange }: { c: Colors; vendors: string[]; value: string | null; onChange: (v: string | null) => void }) {
  const t = useT();
  if (vendors.length < 2) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <FilterChip c={c} on={value === null} label={t("All vendors")} onPress={() => onChange(null)}>
        <Text style={{ color: value === null ? c.accent : c.foregroundMuted, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("All")}</Text>
      </FilterChip>
      {vendors.map((v) => (
        <FilterChip key={v} c={c} on={value === v} label={t("Only {vendor}", { vendor: VENDOR_LABEL[v] ?? v })} onPress={() => onChange(value === v ? null : v)}>
          <ModelMark c={c} vendor={v} size={13} />
        </FilterChip>
      ))}
    </View>
  );
}

/** Search, with the vendor filter beside it (it wraps under the field on a narrow screen). */
function Finder({
  c,
  query,
  onQuery,
  vendors,
  vendor,
  onVendor,
  onMove,
  onSubmit,
  onEffort,
}: {
  c: Colors;
  query: string;
  onQuery: (q: string) => void;
  vendors: string[];
  vendor: string | null;
  onVendor: (v: string | null) => void;
  onMove: (d: 1 | -1) => void;
  onSubmit: () => void;
  onEffort?: (d: 1 | -1) => void;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 4, marginBottom: 2 }}>
      <View style={{ flexGrow: 1, flexBasis: 160 }}>
        <Search c={c} value={query} onChange={onQuery} onMove={onMove} onSubmit={onSubmit} onEffort={onEffort} />
      </View>
      <VendorFilter c={c} vendors={vendors} value={vendor} onChange={onVendor} />
    </View>
  );
}

/**
 * A 34px line in the picker: a mark, a title and a muted note after it, whatever goes on the right,
 * and the check. Model rows and Auto share it, so the list reads as one column.
 */
function Line({
  c,
  mark,
  title,
  note,
  after,
  trailing,
  selected,
  highlighted,
  multi = false,
  dim = false,
  label,
  onPress,
}: {
  c: Colors;
  mark: ReactNode;
  title: string;
  note?: string | null;
  /** Right after the title and note: the workhorse bolt. */
  after?: ReactNode;
  trailing?: ReactNode;
  selected: boolean;
  highlighted: boolean;
  multi?: boolean;
  dim?: boolean;
  label: string;
  onPress: () => void;
}) {
  const ease = useEase("background-color", 110);
  const ref = useRef<unknown>(null);
  // Arrowing through a list that scrolls keeps the highlighted line in view.
  useEffect(() => {
    if (highlighted && WEB) (ref.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted]);
  return (
    <Pressable
      ref={ref as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        height: 34,
        paddingHorizontal: 8,
        borderRadius: R.control,
        opacity: dim ? 0.45 : 1,
        backgroundColor: (st as Hover).pressed
          ? alpha(c.foreground, 0.08)
          : highlighted
            ? alpha(c.accent, 0.13)
            : (st as Hover).hovered
              ? alpha(c.foreground, 0.05)
              : "transparent",
      } as ViewStyle, ease]}
    >
      {mark}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 13, fontWeight: selected ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>
        {title}
      </Text>
      {note ? (
        <Text numberOfLines={1} style={{ flexShrink: 2, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {note}
        </Text>
      ) : null}
      {after}
      <View style={{ flex: 1, minWidth: 4 }} />
      {trailing}
      <Check c={c} on={selected} multi={multi} />
    </Pressable>
  );
}

/**
 * One model on one line: mark, name (and who serves it, when the same name comes from more than
 * one place), a bolt for a workhorse; how it's paid for and what's left of its quota on the right.
 */
function ModelRow({
  c,
  o,
  maker,
  reserve,
  onPress,
  ...rest
}: {
  c: Colors;
  o: ModelOption;
  maker: string | null;
  selected: boolean;
  highlighted: boolean;
  multi?: boolean;
  dim?: boolean;
  /** Keep the quota column when this row has none, so the badges line up. */
  reserve: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Line
      c={c}
      {...rest}
      onPress={onPress}
      mark={<ModelMark c={c} vendor={o.lane.vendor} />}
      title={o.name}
      note={maker}
      after={o.horse ? <Icon name="Zap" size={11} color={c.foregroundMuted} /> : null}
      trailing={
        <>
          <BillingBadge c={c} billing={o.billing} onPress={onPress} />
          <QuotaBar c={c} left={o.left} reserve={reserve} />
        </>
      }
    />
  );
}

/**
 * The effort for the chosen model, under the list: a slider, its value, and Done. It stays put
 * whatever is chosen (dimmed for Auto, a profile or a one-effort model) so the list never moves.
 */
function EffortDock({
  c,
  efforts,
  value,
  live,
  why,
  name,
  onChange,
  onDone,
}: {
  c: Colors;
  efforts: string[];
  value: string | null;
  live: boolean;
  /** English: why it's dimmed, on hover and for screen readers. */
  why: string | null;
  name: string | null;
  onChange: (id: string) => void;
  onDone: () => void;
}) {
  const t = useT();
  const tip = useTooltip(c, live || !why ? null : t(why));
  return (
    <Pressable
      {...tip}
      accessible={false}
      focusable={false}
      style={{ flexDirection: "row", alignItems: "center", gap: 10, height: 42, paddingHorizontal: 10, marginTop: 4, borderTopWidth: 1, borderTopColor: hairline(c) }}
    >
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Effort")}</Text>
      <EffortSlider
        c={c}
        options={efforts}
        value={value}
        onChange={onChange}
        disabled={!live}
        label={name ? t("{model} effort", { model: name }) : t("Effort")}
      />
      <Text numberOfLines={1} style={{ minWidth: 48, textAlign: "right", color: live ? c.foreground : c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>
        {value ? t(effortLabel(value)) : "—"}
      </Text>
      {live ? <Chip c={c} flat label={t("Done")} onPress={onDone} /> : null}
    </Pressable>
  );
}

/** Names that come from more than one provider (two Claude accounts, a model on Go and on Zen). */
function sharedNames(options: ModelOption[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const o of options) (seen.has(o.name) ? twice : seen).add(o.name);
  return twice;
}

/** What a screen reader hears for a model row, after the action ("Use Opus 5.5 on Claude"). */
function modelSpoken(t: ReturnType<typeof useT>, o: ModelOption): string {
  return [
    o.left != null ? t(", {pct}% left", { pct: Math.round(o.left * 100) }) : "",
    o.horse ? t(", workhorse") : "",
    o.billing ? `, ${t(BILLING_HINT[o.billing])}` : "",
  ].join("");
}

/** A profile as a chip: its vendor's mark and name; the model and effort show on hover. */
function ProfileChip({
  c,
  p,
  on,
  highlighted,
  multi = false,
  dim = false,
  label,
  onPress,
}: {
  c: Colors;
  p: FaroProfile;
  on: boolean;
  highlighted: boolean;
  multi?: boolean;
  dim?: boolean;
  label: string;
  onPress: () => void;
}) {
  const t = useT();
  const tip = useTooltip(c, [modelLabel(p.provider), p.thinkingOptionId ? t(effortLabel(p.thinkingOptionId)) : null].filter(Boolean).join(" · "));
  const ease = useEase("background-color, border-color", 120);
  const own = useRef<unknown>(null);
  useEffect(() => {
    if (highlighted && WEB) (own.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [highlighted]);
  const setRef = (node: unknown) => {
    own.current = node;
    if ("ref" in tip) tip.ref(node);
  };
  return (
    <Pressable
      {...tip}
      ref={setRef as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 28,
        paddingLeft: 6,
        paddingRight: 10,
        borderRadius: R.chip,
        borderWidth: 1,
        opacity: dim ? 0.45 : 1,
        borderColor: on || highlighted ? alpha(c.accent, 0.6) : hairline(c),
        backgroundColor: highlighted
          ? alpha(c.accent, 0.16)
          : on
            ? alpha(c.accent, 0.1)
            : (st as Hover).hovered
              ? alpha(c.foreground, 0.05)
              : "transparent",
      } as ViewStyle, ease]}
    >
      <ModelMark c={c} vendor={profileVendor(p)} size={12} />
      <Text numberOfLines={1} style={{ maxWidth: 160, color: on ? c.accent : c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
        {p.name}
      </Text>
      {multi && on ? <Icon name="Check" size={11} color={c.accent} /> : null}
    </Pressable>
  );
}

/** Profiles as a row of chips that scrolls sideways, under a small heading. */
function ProfileChips({ c, children }: { c: Colors; children: ReactNode }) {
  return (
    <Section c={c} title="Profiles">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6, paddingHorizontal: 8, paddingTop: 3, paddingBottom: 4 }}>
        {children}
      </ScrollView>
    </Section>
  );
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

function Check({ c, on, multi }: { c: Colors; on: boolean; multi: boolean }) {
  if (!multi) return <View style={{ width: 18, alignItems: "flex-end" }}>{on ? <Icon name="Check" size={16} color={c.accent} /> : null}</View>;
  return (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: R.chip,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: on ? c.accent : "transparent",
        borderWidth: on ? 0 : 1.5,
        borderColor: alpha(c.foreground, 0.22),
      }}
    >
      {on ? <Icon name="Check" size={12} color={c.accentForeground} /> : null}
    </View>
  );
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
  const ease = useEase("background-color, transform", 120);
  const ref = useRef<unknown>(null);
  // Arrowing through a list that scrolls keeps the highlighted row in view.
  useEffect(() => {
    if (highlighted && Platform.OS === "web") (ref.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted]);
  return (
    <Pressable
      ref={ref as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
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
        backgroundColor: (st as Hover).pressed
          ? alpha(c.foreground, 0.08)
          : highlighted
            ? alpha(c.accent, 0.13)
            : (st as Hover).hovered
              ? alpha(c.foreground, 0.05)
              : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      {tile}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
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
}: {
  c: Colors;
  value: string;
  onChange: (v: string) => void;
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
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 10, borderRadius: R.control, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.05 : 0.08), marginHorizontal: 2, marginBottom: 2 }}>
      <Icon name="Search" size={14} color={c.foregroundMuted} />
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
          // Escape clears the query first; a second Escape reaches the sheet and closes it.
          if (key === "Escape" && value) {
            ev.stopPropagation?.();
            onChange("");
          } else if (onMove && (key === "ArrowDown" || key === "ArrowUp")) {
            ev.preventDefault?.();
            onMove(key === "ArrowDown" ? 1 : -1);
          } else if (onEffort && alt && (key === "ArrowLeft" || key === "ArrowRight")) {
            ev.preventDefault?.();
            onEffort(key === "ArrowRight" ? 1 : -1);
          }
        }}
        style={{ flex: 1, color: c.foreground, fontSize: 13, fontFamily: SANS, outlineWidth: 0, borderWidth: 0, paddingVertical: 0 }}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t("Clear search")} hitSlop={8} onPress={() => onChange("")}>
          {(s) => <Icon name="X" size={13} color={(s as Hover).hovered ? c.foreground : c.foregroundMuted} />}
        </Pressable>
      ) : null}
    </View>
  );
}

export const matches = (q: string, ...parts: Array<string | null | undefined>) => !q || parts.join(" ").toLowerCase().includes(q);

// ── Trigger ───────────────────────────────────────────────────────────────────────────────────

/**
 * The pill in the composer toolbar: the vendor's mark, what will run, its effort as rising bars,
 * an amber badge when it costs money on top, and a chevron. The effort's name shows on hover.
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
  /** Gets the button, so closing its panel with Escape can put focus back on it. */
  focusRef?: { current: { focus?: () => void } | null };
  /** The effort and the model's options, for the bars. */
  effort?: string | null;
  efforts?: string[];
  billing?: Billing | null;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const ease = useEase("background-color, transform", 140);
  const lit = effortBars(efforts, effort);
  const extra = costsExtra(billing) && billing ? billing : null;
  const tip = useTooltip(c, [lit > 0 && effort ? t("Effort: {effort}", { effort: t(effortLabel(effort)) }) : null, extra ? t(BILLING_HINT[extra]) : null].filter(Boolean).join(" · "));
  const setRef = (node: unknown) => {
    if (focusRef) focusRef.current = node as { focus?: () => void } | null;
    if ("ref" in tip) tip.ref(node);
  };
  return (
    <Pressable
      {...tip}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      ref={setRef as never}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 28,
        maxWidth: "100%",
        paddingLeft: 7,
        paddingRight: 9,
        borderRadius: R.chip,
        backgroundColor: alpha(c.foreground, open || (st as Hover).hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07),
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      {tile}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS, maxWidth: titleMax, flexShrink: titleMax ? 1 : 0 }}>
        {title}
      </Text>
      {detail ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS, flexShrink: 1 }}>
          {detail}
        </Text>
      ) : null}
      {lit > 0 ? <EffortBars c={c} lit={lit} /> : null}
      {extra ? <BillingBadge c={c} billing={extra} onPress={onPress} /> : null}
      <Chevron open={open} color={c.foregroundMuted} size={12} />
    </Pressable>
  );
}

export type TriggerInfo = {
  vendor: string | null;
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
    return { vendor: p ? profileVendor(p) : null, title: p?.name ?? "Profile", detail: null, effort: p?.thinkingOptionId ?? null, efforts: o?.lane.thinkingOptions ?? [], billing: o?.billing ?? null };
  }
  if (choice.kind === "lane") {
    const o = lane(choice.key);
    // A model with one effort (or one Faro no longer lists) names it in words, as before.
    const bars = !!o && o.lane.thinkingOptions.length >= 2;
    return {
      vendor: o?.lane.vendor ?? null,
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

// ── Panels ────────────────────────────────────────────────────────────────────────────────────

/** The list scrolls on its own, so the effort dock under it stays in place, in a modal too. */
function List({ bare, children }: { bare: boolean; children: ReactNode }) {
  return (
    <ScrollView style={{ maxHeight: bare ? 360 : 380 }} contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export const panelStyle = (c: Colors): ViewStyle => ({
  borderTopWidth: 1,
  borderTopColor: hairline(c),
  marginHorizontal: -6,
  paddingTop: 8,
});

/** Search and the vendor filter show once the list is long enough to need them. */
const FINDER_AT = 8;

/** The vendor filter and the query, shared by both panels. */
function useFinder(options: ModelOption[]) {
  const [query, setQuery] = useState("");
  const [vendor, setVendor] = useState<string | null>(null);
  const vendors = useMemo(() => vendorsOf(options.map((o) => o.lane.vendor)), [options]);
  // A filter for a vendor that left the list (a refresh, a provider switched off) lets go.
  const shown = vendor && vendors.includes(vendor) ? vendor : null;
  const q = query.trim().toLowerCase();
  const twice = useMemo(() => sharedNames(options), [options]);
  return {
    query,
    setQuery,
    q,
    vendor: shown,
    setVendor,
    vendors,
    /** The maker after a model's name, only where two rows share the name. */
    makerOf: (o: ModelOption) => (twice.has(o.name) ? o.maker : null),
    profileShows: (p: FaroProfile) => (!shown || profileVendor(p) === shown) && matches(q, p.name, p.provider),
    modelShows: (o: ModelOption) => (!shown || o.lane.vendor === shown) && matches(q, o.name, o.maker, o.lane.key),
  };
}

/** One model for a turn: Auto, a profile, or a model, with its effort in a dock under the list. */
export function ModelPanel({
  c,
  choice,
  onChoose,
  profiles = [],
  models,
  route,
  bare = false,
  note,
  title,
  onRefresh,
  refreshing = false,
}: {
  c: Colors;
  choice: ModelChoice;
  /** `done` closes the panel. */
  onChoose: (choice: ModelChoice, done: boolean) => void;
  profiles?: FaroProfile[];
  models: { loading: boolean; options: ModelOption[] };
  /** Without a route there is no Auto row: a running chat already has its model. */
  route?: RouteState;
  /** In a modal: no divider above it. */
  bare?: boolean;
  note?: string | null;
  /** The models section's title. */
  title?: string;
  /** Reads the providers and quotas again; offered when nothing is free or no model shows. */
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const t = useT();
  const find = useFinder(models.options);
  const { q } = find;
  const shownProfiles = profiles.filter(find.profileShows);
  const shownModels = models.loading ? [] : models.options.filter(find.modelShows);
  const reserve = shownModels.some((o) => o.left != null);
  const pick = route?.pick ?? null;
  const autoDetail = !route
    ? null
    : route.loading && !pick
      ? t("Picking…")
      : pick
        ? [pickName(pick), pick.thinking ? t(effortLabel(pick.thinking)) : null, pick.reasons[0]].filter(Boolean).join(" · ")
        : (route.blocked[0] ?? t("Nothing available"));
  const showAuto = !!route && matches(q, "auto");
  // Nothing free, or no model at all: a quota may have reset since the last read.
  const dry = !!onRefresh && ((!!route && !route.loading && !pick) || (!models.loading && models.options.length === 0));

  // The dock follows the choice: a model's own efforts; for Auto or a profile, the effort it will
  // run at, dimmed, since that isn't picked here.
  const laneOf = (key: string | null | undefined) => (key ? models.options.find((o) => o.lane.key === key) : undefined);
  const chosen = choice.kind === "lane" ? laneOf(choice.key) : undefined;
  const profile = choice.kind === "profile" ? profiles.find((p) => p.id === choice.id) : undefined;
  const dockLane = chosen ?? laneOf(profile?.provider) ?? (choice.kind === "auto" ? laneOf(pick?.key) : undefined);
  const efforts = dockLane?.lane.thinkingOptions ?? [];
  const effortNow = choice.kind === "lane" ? choice.effort : choice.kind === "profile" ? (profile?.thinkingOptionId ?? null) : (pick?.thinking ?? null);
  const live = !!chosen && efforts.length >= 2;
  const why = choice.kind === "auto" ? (route ? "Auto picks the effort" : null) : choice.kind === "profile" ? "The profile sets the effort" : chosen ? "This model has one effort" : null;
  const dock = !models.loading && models.options.some((o) => o.lane.thinkingOptions.length >= 2);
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
    ...shownModels.map((o) => ({ key: `lane:${o.lane.key}`, pick: () => onChoose({ kind: "lane", key: o.lane.key, effort: effortFor(o) }, true) })),
  ];
  // Typing lands on the first profile or model, as Enter always did; Auto only when nothing else matches.
  const { hi, move } = useHighlight(nav.length, q, showAuto && nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi]?.key ?? null);
  return (
    <View style={bare ? { paddingTop: 2 } : panelStyle(c)}>
      {profiles.length + models.options.length >= FINDER_AT ? (
        <Finder
          c={c}
          query={find.query}
          onQuery={find.setQuery}
          vendors={find.vendors}
          vendor={find.vendor}
          onVendor={find.setVendor}
          onMove={move}
          onSubmit={() => {
            if (hi !== null) nav[hi]?.pick();
            // Nothing highlighted while the dock is live: Enter is Done.
            else if (live) onChoose(choice, true);
          }}
          onEffort={live ? stepEffort : undefined}
        />
      ) : null}
      <List bare={bare}>
        {showAuto ? (
          <Line
            c={c}
            mark={<ModelMark c={c} auto />}
            title={t("Auto")}
            note={autoDetail}
            trailing={pick && costsExtra(billingOf(pick)) ? <BillingBadge c={c} billing={billingOf(pick)} onPress={() => onChoose({ kind: "auto" }, true)} /> : null}
            selected={choice.kind === "auto"}
            highlighted={lit === "auto"}
            label={pick ? t("Auto: Faro picks by task and quota, now {model}", { model: pickName(pick) }) : t("Auto: Faro picks by task and quota")}
            onPress={() => onChoose({ kind: "auto" }, true)}
          />
        ) : null}
        {dry && onRefresh ? (
          <View style={{ flexDirection: "row", paddingHorizontal: 8, paddingTop: 2, paddingBottom: 6 }}>
            <Chip
              c={c}
              flat
              icon="RefreshCw"
              label={t("Refresh models")}
              busy={refreshing}
              accessibilityLabel={t("Read the providers and their quotas again")}
              onPress={onRefresh}
            />
          </View>
        ) : null}
        {shownProfiles.length > 0 ? (
          <ProfileChips c={c}>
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
          </ProfileChips>
        ) : null}
        <Section c={c} title={title ?? "Models"}>
          {models.loading ? (
            <View style={{ padding: 12 }}>
              <PixelLoader color={c.foregroundMuted} size={2.5} />
            </View>
          ) : shownModels.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8, fontFamily: SANS }}>{q || find.vendor ? t("No match.") : t("No models on this host.")}</Text>
          ) : (
            shownModels.map((o) => {
              const on = choice.kind === "lane" && choice.key === o.lane.key;
              return (
                <ModelRow
                  key={o.lane.key}
                  c={c}
                  o={o}
                  maker={find.makerOf(o)}
                  reserve={reserve}
                  selected={on}
                  highlighted={lit === `lane:${o.lane.key}`}
                  label={`${t("Use {model} on {maker}", { model: o.name, maker: o.maker })}${modelSpoken(t, o)}`}
                  // A model with efforts stays open for the dock; a second tap on it, or one
                  // without efforts, is the whole choice.
                  onPress={() => onChoose({ kind: "lane", key: o.lane.key, effort: effortFor(o) }, on || o.lane.thinkingOptions.length < 2)}
                />
              );
            })
          )}
        </Section>
      </List>
      {dock ? (
        <EffortDock
          c={c}
          efforts={efforts}
          value={effortNow}
          live={live}
          why={why}
          name={chosen?.name ?? null}
          onChange={setEffort}
          onDone={() => onChoose(choice, true)}
        />
      ) : null}
      {note ? <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 10, paddingTop: 8, fontFamily: SANS }}>{t(note)}</Text> : null}
    </View>
  );
}

/** Padding for Faro's lists in a Paseo modal, which fits its content and scrolls past 85%. */
export const SHEET: ViewStyle = { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14, gap: 0 };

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
export function ChatModel({ theme, host }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const t = useT();
  const c = theme.colors;
  const models = useModels(host.id);
  const [open, setOpen] = useState(false);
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
  const title = current?.name ?? (a.model ? modelLabel(a.provider ?? "", a.model) : t("Default model"));
  const others = locked && models.options.some((o) => o.lane.provider !== a.provider);
  const efforts = current?.lane.thinkingOptions ?? [];
  const bars = effortBars(efforts, a.thinking) > 0;

  const choose = async (next: ModelChoice, done: boolean) => {
    if (next.kind !== "lane" || busy.current) return;
    const o = options.find((x) => x.lane.key === next.key);
    if (!o?.lane.model) return;
    busy.current = true;
    try {
      const switching = o.lane.provider !== a.provider;
      const changing = switching || o.lane.key !== current?.lane.key;
      if (switching) await composer.setProvider(o.lane.provider);
      if (changing) await composer.setModel(o.lane.model);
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
        onPress={() => setOpen(true)}
        tile={<ModelMark c={c} vendor={vendor} size={14} />}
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
      <Modal title={t("Model")} open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={SHEET}>
          <ModelPanel
            c={c}
            bare
            choice={key ? { kind: "lane", key, effort: a.thinking } : { kind: "auto" }}
            onChoose={(next, done) => void choose(next, done)}
            models={{ loading: models.loading, options }}
            title={locked ? (options[0]?.maker ?? "Models") : "Models"}
            note={others ? "A running chat keeps its provider. Start a new one for another." : null}
          />
        </Modal.Content>
      </Modal>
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
}: {
  c: Colors;
  ids: string[];
  onChange: (ids: string[]) => void;
  profiles: FaroProfile[];
  models: { loading: boolean; options: ModelOption[] };
  route: RouteState;
}) {
  const t = useT();
  const find = useFinder(models.options);
  const { q } = find;
  const full = ids.length >= ARENA_MAX;
  const toggle = (id: string) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : full ? ids : [...ids, id]);
  const autoDetail = route.loading && route.picks.length === 0 ? t("Picking…") : route.picks.map(pickName).join(", ") || (route.blocked[0] ?? t("Nothing available"));
  const shownProfiles = profiles.filter(find.profileShows);
  const shownModels = models.loading ? [] : models.options.filter(find.modelShows);
  const reserve = shownModels.some((o) => o.left != null);
  // The keyboard's rows, in the order they show. Auto always shows; typing lands on the first match after it.
  const nav = ["auto", ...shownProfiles.map((p) => `profile:${p.id}`), ...shownModels.map((o) => `lane:${o.lane.key}`)];
  const { hi, move } = useHighlight(nav.length, q, nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi] ?? null);
  return (
    <View style={panelStyle(c)}>
      {profiles.length + models.options.length >= FINDER_AT ? (
        <Finder
          c={c}
          query={find.query}
          onQuery={find.setQuery}
          vendors={find.vendors}
          vendor={find.vendor}
          onVendor={find.setVendor}
          onMove={move}
          onSubmit={() => {
            const id = hi === null ? null : nav[hi];
            if (id === "auto") onChange([]);
            else if (id) toggle(id);
            // A typed search starts over after each pick; arrowing through the full list keeps its place.
            if (q) find.setQuery("");
          }}
        />
      ) : null}
      <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">
        <Line
          c={c}
          mark={<ModelMark c={c} auto />}
          title={t("Auto")}
          note={autoDetail}
          selected={ids.length === 0}
          highlighted={lit === "auto"}
          multi
          label={t("Auto: Faro picks {count} models from different vendors", { count: route.picks.length })}
          onPress={() => onChange([])}
        />
        {shownProfiles.length > 0 ? (
          <ProfileChips c={c}>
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
                  dim={full && !on}
                  highlighted={lit === id}
                  label={on ? t("Remove profile {name}", { name: p.name }) : t("Add profile {name}", { name: p.name })}
                  onPress={() => toggle(id)}
                />
              );
            })}
          </ProfileChips>
        ) : null}
        <Section c={c} title="Models">
          {models.loading ? (
            <View style={{ padding: 12 }}>
              <PixelLoader color={c.foregroundMuted} size={2.5} />
            </View>
          ) : shownModels.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8, fontFamily: SANS }}>{q || find.vendor ? t("No match.") : t("No models on this host.")}</Text>
          ) : (
            shownModels.map((o) => {
              const id = `lane:${o.lane.key}`;
              const on = ids.includes(id);
              const spoken = `${on ? t("Remove {model} on {maker}", { model: o.name, maker: o.maker }) : t("Add {model} on {maker}", { model: o.name, maker: o.maker })}${o.effort ? `, ${t(effortLabel(o.effort))}` : ""}${modelSpoken(t, o)}`;
              return (
                <ModelRow
                  key={id}
                  c={c}
                  o={o}
                  maker={find.makerOf(o)}
                  reserve={reserve}
                  selected={on}
                  highlighted={lit === id}
                  multi
                  dim={full && !on}
                  label={spoken}
                  onPress={() => toggle(id)}
                />
              );
            })
          )}
        </Section>
      </ScrollView>
      <Text style={{ color: ids.length === 1 ? c.statusWarning : c.foregroundMuted, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, fontFamily: SANS }}>
        {ids.length === 0 ? t("Or pick 2 to 4 yourself.") : ids.length === 1 ? t("Pick at least one more.") : t("{count} of {max} picked.", { count: ids.length, max: ARENA_MAX })}
      </Text>
    </View>
  );
}
