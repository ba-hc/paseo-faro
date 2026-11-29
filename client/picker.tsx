import { useComposer, useRpc, useSettings, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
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
import { modelStem } from "./logic";
import { useFleet, vendorColor } from "./fleet";
import { useT } from "./i18n";
import { Chevron, Collapse, Fold } from "./motion";
import { R, SANS, alpha, hairline, isLight, modelLabel, type Colors, type Hover } from "./tokens";
import { Chip, PixelLoader, Segmented, useEase } from "./ui";
import { holdNativePicker } from "./web";

/**
 * The model picker in the Home composer: Auto, your Paseo profiles, or any current model with
 * its effort. In an arena it picks two to four.
 */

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
  /** Fable and friends bill extra credits. */
  extra: boolean;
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
        extra: lane.tier === "ultra",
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
          const ev = e as unknown as { preventDefault?: () => void; stopPropagation?: () => void };
          // Escape clears the query first; a second Escape reaches the sheet and closes it.
          if (key === "Escape" && value) {
            ev.stopPropagation?.();
            onChange("");
          } else if (onMove && (key === "ArrowDown" || key === "ArrowUp")) {
            ev.preventDefault?.();
            onMove(key === "ArrowDown" ? 1 : -1);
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

/** The pill in the composer toolbar: what will run, and a chevron. */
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
}) {
  const light = isLight(c.surface0);
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      ref={focusRef as never}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 30,
        maxWidth: "100%",
        paddingLeft: 6,
        paddingRight: 10,
        borderRadius: R.chip,
        backgroundColor: alpha(c.foreground, open || (st as Hover).hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07),
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      {tile}
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS, maxWidth: titleMax, flexShrink: titleMax ? 1 : 0 }}>
        {title}
      </Text>
      {detail ? (
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 13, fontFamily: SANS, flexShrink: 1 }}>
          {detail}
        </Text>
      ) : null}
      <Chevron open={open} color={c.foregroundMuted} size={13} />
    </Pressable>
  );
}

/** Tile, title and detail for the trigger, from the current choice. */
export function triggerFor(
  choice: ModelChoice,
  route: RouteState,
  options: ModelOption[],
  profiles: FaroProfile[],
): { vendor: string | null; title: string; detail: string | null } {
  if (choice.kind === "profile") {
    const p = profiles.find((x) => x.id === choice.id);
    return { vendor: p ? profileVendor(p) : null, title: p?.name ?? "Profile", detail: null };
  }
  if (choice.kind === "lane") {
    const o = options.find((x) => x.lane.key === choice.key);
    return { vendor: o?.lane.vendor ?? null, title: o?.name ?? "Model", detail: choice.effort ? effortLabel(choice.effort) : null };
  }
  if (route.loading && !route.pick) return { vendor: null, title: "Auto", detail: null };
  return { vendor: null, title: "Auto", detail: route.pick ? pickName(route.pick) : "nothing free" };
}

// ── Panels ────────────────────────────────────────────────────────────────────────────────────

function List({ bare, children }: { bare: boolean; children: ReactNode }) {
  if (bare) return <View style={{ paddingBottom: 2 }}>{children}</View>;
  return (
    <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">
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

/** One model for a turn: Auto, a profile, or a model with its effort. */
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
  /** In a modal, which scrolls and sizes itself: no divider, no inner scroll. */
  bare?: boolean;
  note?: string | null;
  /** The models section's title. */
  title?: string;
  /** Reads the providers and quotas again; offered when nothing is free or no model shows. */
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shownProfiles = profiles.filter((p) => matches(q, p.name, p.provider));
  const shownModels = models.loading ? [] : models.options.filter((o) => matches(q, o.name, o.maker, o.lane.key));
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
  // The keyboard's rows, in the order they show: Auto, profiles, models.
  const nav: Array<{ key: string; pick: () => void }> = [
    ...(showAuto ? [{ key: "auto", pick: () => onChoose({ kind: "auto" }, true) }] : []),
    ...shownProfiles.map((p) => ({ key: `profile:${p.id}`, pick: () => onChoose({ kind: "profile", id: p.id }, true) })),
    ...shownModels.map((o) => ({ key: `lane:${o.lane.key}`, pick: () => onChoose({ kind: "lane", key: o.lane.key, effort: o.effort }, true) })),
  ];
  // Typing lands on the first profile or model, as Enter always did; Auto only when nothing else matches.
  const { hi, move } = useHighlight(nav.length, q, showAuto && nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi]?.key ?? null);
  return (
    <View style={bare ? { paddingTop: 2 } : panelStyle(c)}>
      {profiles.length + models.options.length > 7 ? (
        <Search
          c={c}
          value={query}
          onChange={setQuery}
          onMove={move}
          onSubmit={() => {
            if (hi !== null) nav[hi]?.pick();
          }}
        />
      ) : null}
      <List bare={bare}>
        {showAuto ? (
          <Row
            c={c}
            tile={<ModelTile c={c} auto />}
            title={t("Auto")}
            detail={autoDetail}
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
          <Section c={c} title="Profiles">
            {shownProfiles.map((p) => (
              <Row
                key={p.id}
                c={c}
                tile={<ModelTile c={c} vendor={profileVendor(p)} />}
                title={p.name}
                detail={[modelLabel(p.provider), p.thinkingOptionId ? t(effortLabel(p.thinkingOptionId)) : null].filter(Boolean).join(" · ")}
                selected={choice.kind === "profile" && choice.id === p.id}
                highlighted={lit === `profile:${p.id}`}
                label={t("Use profile {name}", { name: p.name })}
                onPress={() => onChoose({ kind: "profile", id: p.id }, true)}
              />
            ))}
          </Section>
        ) : null}
        <Section c={c} title={title ?? "Models"}>
          {models.loading ? (
            <View style={{ padding: 12 }}>
              <PixelLoader color={c.foregroundMuted} size={2.5} />
            </View>
          ) : shownModels.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8, fontFamily: SANS }}>{q ? t("No match.") : t("No models on this host.")}</Text>
          ) : (
            shownModels.map((o) => {
              const on = choice.kind === "lane" && choice.key === o.lane.key;
              const effort = on && choice.kind === "lane" ? choice.effort : o.effort;
              const efforts = o.lane.thinkingOptions;
              const left = o.left != null ? t(", {pct}% left", { pct: Math.round(o.left * 100) }) : "";
              return (
                <View key={o.lane.key}>
                  <Row
                    c={c}
                    tile={<ModelTile c={c} vendor={o.lane.vendor} />}
                    title={o.name}
                    detail={[o.maker, o.horse ? t("Workhorse") : null, o.extra ? t("Extra credits") : null].filter(Boolean).join(" · ")}
                    trailing={<Quota c={c} left={o.left} />}
                    selected={on}
                    highlighted={lit === `lane:${o.lane.key}`}
                    label={`${t("Use {model} on {maker}", { model: o.name, maker: o.maker })}${left}${o.extra ? t(", bills extra credits") : ""}`}
                    onPress={() => onChoose({ kind: "lane", key: o.lane.key, effort }, efforts.length < 2)}
                  />
                  <Collapse open={on && efforts.length >= 2}>
                    <View style={{ paddingHorizontal: 8, paddingBottom: 8, paddingTop: 2 }}>
                      <Segmented
                        c={c}
                        label={t("{model} effort", { model: o.name })}
                        options={efforts.map((id) => ({ key: id, label: t(effortShort(id)) }))}
                        value={effort}
                        onChange={(id) => onChoose({ kind: "lane", key: o.lane.key, effort: id }, true)}
                      />
                    </View>
                  </Collapse>
                </View>
              );
            })
          )}
        </Section>
      </List>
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
        tile={<ModelTile c={c} vendor={vendor ?? undefined} size={20} />}
        title={title}
        titleMax={116}
        detail={a.thinking ? t(effortShort(a.thinking)) : null}
        label={t("Model: {model}. Change", { model: a.thinking ? `${title}, ${t(effortLabel(a.thinking))}` : title })}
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

/** Two to four models for an arena, or Auto. */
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
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const full = ids.length >= ARENA_MAX;
  const toggle = (id: string) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : full ? ids : [...ids, id]);
  const autoDetail = route.loading && route.picks.length === 0 ? t("Picking…") : route.picks.map(pickName).join(", ") || (route.blocked[0] ?? t("Nothing available"));
  const shownProfiles = profiles.filter((p) => matches(q, p.name, p.provider));
  const shownModels = models.loading ? [] : models.options.filter((o) => matches(q, o.name, o.maker, o.lane.key));
  // The keyboard's rows, in the order they show. Auto always shows; typing lands on the first match after it.
  const nav = ["auto", ...shownProfiles.map((p) => `profile:${p.id}`), ...shownModels.map((o) => `lane:${o.lane.key}`)];
  const { hi, move } = useHighlight(nav.length, q, nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi] ?? null);
  return (
    <View style={panelStyle(c)}>
      {profiles.length + models.options.length > 7 ? (
        <Search
          c={c}
          value={query}
          onChange={setQuery}
          onMove={move}
          onSubmit={() => {
            const id = hi === null ? null : nav[hi];
            if (id === "auto") onChange([]);
            else if (id) toggle(id);
            // A typed search starts over after each pick; arrowing through the full list keeps its place.
            if (q) setQuery("");
          }}
        />
      ) : null}
      <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">
        <Row
          c={c}
          tile={<ModelTile c={c} auto />}
          title={t("Auto")}
          detail={autoDetail}
          selected={ids.length === 0}
          highlighted={lit === "auto"}
          multi
          label={t("Auto: Faro picks {count} models from different vendors", { count: route.picks.length })}
          onPress={() => onChange([])}
        />
        {shownProfiles.length > 0 ? (
          <Section c={c} title="Profiles">
            {shownProfiles.map((p) => {
              const id = `profile:${p.id}`;
              const on = ids.includes(id);
              return (
                <Row
                  key={id}
                  c={c}
                  tile={<ModelTile c={c} vendor={profileVendor(p)} />}
                  title={p.name}
                  detail={modelLabel(p.provider)}
                  selected={on}
                  highlighted={lit === id}
                  multi
                  dim={full && !on}
                  label={on ? t("Remove profile {name}", { name: p.name }) : t("Add profile {name}", { name: p.name })}
                  onPress={() => toggle(id)}
                />
              );
            })}
          </Section>
        ) : null}
        <Section c={c} title="Models">
          {models.loading ? (
            <View style={{ padding: 12 }}>
              <PixelLoader color={c.foregroundMuted} size={2.5} />
            </View>
          ) : (
            shownModels.map((o) => {
              const id = `lane:${o.lane.key}`;
              const on = ids.includes(id);
              return (
                <Row
                  key={id}
                  c={c}
                  tile={<ModelTile c={c} vendor={o.lane.vendor} />}
                  title={o.name}
                  detail={[o.maker, o.effort ? t(effortLabel(o.effort)) : null, o.extra ? t("Extra credits") : null].filter(Boolean).join(" · ")}
                  trailing={<Quota c={c} left={o.left} />}
                  selected={on}
                  highlighted={lit === id}
                  multi
                  dim={full && !on}
                  label={on ? t("Remove {model} on {maker}", { model: o.name, maker: o.maker }) : t("Add {model} on {maker}", { model: o.name, maker: o.maker })}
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
