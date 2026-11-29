import { useComposer, useSettings, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { faroSettings, type FaroProfile, type RoutePickOut } from "../shared/contracts";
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
import { useFleet, vendorColor } from "./fleet";
import { SANS, alpha, isLight, modelLabel, type Colors, type Hover } from "./tokens";
import { Enter, PixelLoader, Segmented, useEase } from "./ui";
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

/** Current models the host can run, with quota and workhorse marks. */
export function useModels(): { loading: boolean; options: ModelOption[] } {
  const fleet = useFleet();
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? settings.values : null;
  const scope = values?.routeOpencode ?? "deepseek-go";
  const horses = values?.routeWorkhorses;
  const data = fleet.data;
  const options = useMemo(() => {
    if (!data) return [];
    const health = healthByProvider(data.quotas as QuotaInfo[], Date.now());
    return currentLanes(usableLanes(data.providers as ProviderInfo[], { opencode: scope })).map((lane): ModelOption => {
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
    });
  }, [data, scope, horses]);
  return { loading: fleet.isLoading, options };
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

/** An app-icon-like tile: the vendor's initial on its colour, or a sparkle for Auto. */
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
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: isLight(color) ? "rgba(20, 20, 24, 0.86)" : "#FFFFFF", fontSize: Math.round(size * 0.5), fontWeight: "700", fontFamily: SANS, lineHeight: Math.round(size * 0.62) }}>
        {(VENDOR_LABEL[vendor] ?? vendor).charAt(0).toUpperCase()}
      </Text>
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

function Quota({ c, left }: { c: Colors; left: number | null }) {
  if (left == null) return null;
  const tone = left < 0.15 ? c.statusDanger : left < 0.35 ? c.statusWarning : c.foregroundMuted;
  return <Text style={{ color: tone, fontSize: 12, fontVariant: ["tabular-nums"] }}>{`${Math.round(left * 100)}%`}</Text>;
}

function Check({ c, on, multi }: { c: Colors; on: boolean; multi: boolean }) {
  if (!multi) return <View style={{ width: 18, alignItems: "flex-end" }}>{on ? <Icon name="Check" size={16} color={c.accent} /> : null}</View>;
  return (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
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
}) {
  const ease = useEase("background-color", 120);
  return (
    <Pressable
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
        borderRadius: 12,
        opacity: dim ? 0.45 : 1,
        backgroundColor: (st as Hover).pressed ? alpha(c.foreground, 0.08) : (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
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

export function Section({ c, title, children }: { c: Colors; title: string; children: ReactNode }) {
  return (
    <View>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", paddingHorizontal: 10, paddingTop: 10, paddingBottom: 3, fontFamily: SANS }}>{title}</Text>
      {children}
    </View>
  );
}

export function Search({ c, value, onChange, placeholder = "Search models" }: { c: Colors; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 34, paddingHorizontal: 10, borderRadius: 10, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.05 : 0.08), marginHorizontal: 2, marginBottom: 2 }}>
      <Icon name="Search" size={14} color={c.foregroundMuted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={placeholder}
        style={{ flex: 1, color: c.foreground, fontSize: 13, fontFamily: SANS, outlineWidth: 0, borderWidth: 0, paddingVertical: 0 }}
      />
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
}) {
  const light = isLight(c.surface0);
  const ease = useEase("background-color", 140);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 30,
        maxWidth: "100%",
        paddingLeft: 6,
        paddingRight: 10,
        borderRadius: 999,
        backgroundColor: alpha(c.foreground, open || (st as Hover).hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07),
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
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={c.foregroundMuted} />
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

const panelStyle = (c: Colors): ViewStyle => ({
  borderTopWidth: 1,
  borderTopColor: alpha(c.foreground, 0.07),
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
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shownProfiles = profiles.filter((p) => matches(q, p.name, p.provider));
  const shownModels = models.options.filter((o) => matches(q, o.name, o.maker, o.lane.key));
  const pick = route?.pick ?? null;
  const autoDetail = !route
    ? null
    : route.loading && !pick
      ? "Picking…"
      : pick
        ? [pickName(pick), pick.thinking ? effortLabel(pick.thinking) : null, pick.reasons[0]].filter(Boolean).join(" · ")
        : (route.blocked[0] ?? "Nothing available");
  return (
    <Enter style={bare ? { paddingTop: 2 } : panelStyle(c)}>
      {profiles.length + models.options.length > 7 ? <Search c={c} value={query} onChange={setQuery} /> : null}
      <List bare={bare}>
        {route && matches(q, "auto") ? (
          <Row
            c={c}
            tile={<ModelTile c={c} auto />}
            title="Auto"
            detail={autoDetail}
            selected={choice.kind === "auto"}
            label={`Auto: Faro picks by task and quota${pick ? `, now ${pickName(pick)}` : ""}`}
            onPress={() => onChoose({ kind: "auto" }, true)}
          />
        ) : null}
        {shownProfiles.length > 0 ? (
          <Section c={c} title="Profiles">
            {shownProfiles.map((p) => (
              <Row
                key={p.id}
                c={c}
                tile={<ModelTile c={c} vendor={profileVendor(p)} />}
                title={p.name}
                detail={[modelLabel(p.provider), p.thinkingOptionId ? effortLabel(p.thinkingOptionId) : null].filter(Boolean).join(" · ")}
                selected={choice.kind === "profile" && choice.id === p.id}
                label={`Use profile ${p.name}`}
                onPress={() => onChoose({ kind: "profile", id: p.id }, true)}
              />
            ))}
          </Section>
        ) : null}
        <Section c={c} title={route || shownProfiles.length > 0 ? "Models" : (models.options[0]?.maker ?? "Models")}>
          {models.loading ? (
            <View style={{ padding: 12 }}>
              <PixelLoader color={c.foregroundMuted} size={2.5} />
            </View>
          ) : shownModels.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8 }}>{q ? "No match." : "No models on this host."}</Text>
          ) : (
            shownModels.map((o) => {
              const on = choice.kind === "lane" && choice.key === o.lane.key;
              const effort = on && choice.kind === "lane" ? choice.effort : o.effort;
              const efforts = o.lane.thinkingOptions;
              return (
                <View key={o.lane.key}>
                  <Row
                    c={c}
                    tile={<ModelTile c={c} vendor={o.lane.vendor} />}
                    title={o.name}
                    detail={[o.maker, o.horse ? "Workhorse" : null, o.extra ? "Extra credits" : null].filter(Boolean).join(" · ")}
                    trailing={<Quota c={c} left={o.left} />}
                    selected={on}
                    label={`Use ${o.name} on ${o.maker}${o.left != null ? `, ${Math.round(o.left * 100)}% left` : ""}${o.extra ? ", bills extra credits" : ""}`}
                    onPress={() => onChoose({ kind: "lane", key: o.lane.key, effort }, efforts.length < 2)}
                  />
                  {on && efforts.length >= 2 ? (
                    <Enter style={{ paddingHorizontal: 8, paddingBottom: 8, paddingTop: 2 }}>
                      <Segmented
                        c={c}
                        label={`${o.name} effort`}
                        options={efforts.map((id) => ({ key: id, label: effortShort(id) }))}
                        value={effort}
                        onChange={(id) => onChoose({ kind: "lane", key: o.lane.key, effort: id }, true)}
                      />
                    </Enter>
                  ) : null}
                </View>
              );
            })
          )}
        </Section>
      </List>
      {note ? <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 10, paddingTop: 8, fontFamily: SANS }}>{note}</Text> : null}
    </Enter>
  );
}

/** Padding for Faro's lists in a Paseo modal, which fits its content and scrolls past 85%. */
export const SHEET: ViewStyle = { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14, gap: 0 };

// ── In a chat ─────────────────────────────────────────────────────────────────────────────────

/**
 * The model control in a chat's composer, in place of Paseo's (on web, where Faro can hide it).
 * A running chat keeps its provider, so it offers that provider's models; a new chat offers all.
 */
export function ChatModel({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const c = theme.colors;
  const models = useModels();
  const [open, setOpen] = useState(false);
  const web = Platform.OS === "web";
  useEffect(() => (web ? holdNativePicker() : undefined), [web]);
  if (!web) return null;
  const a = composer.agent;
  const locked = composer.context === "agent";
  const key = a.provider && a.model ? `${a.provider}/${a.model}` : null;
  const current = models.options.find((o) => o.lane.key === key) ?? null;
  const options = locked && a.provider ? models.options.filter((o) => o.lane.provider === a.provider) : models.options;
  const vendor = current?.lane.vendor ?? (a.provider ? vendorOf(a.provider, a.model) : null);
  const title = current?.name ?? (a.model ? modelLabel(a.provider ?? "", a.model) : "Default model");
  const others = locked && models.options.some((o) => o.lane.provider !== a.provider);

  const choose = async (next: ModelChoice, done: boolean) => {
    if (next.kind !== "lane") return;
    const o = models.options.find((x) => x.lane.key === next.key);
    if (!o?.lane.model) return;
    try {
      const switching = o.lane.provider !== a.provider;
      if (switching) await composer.setProvider(o.lane.provider);
      if (switching || o.lane.model !== a.model) await composer.setModel(o.lane.model);
      if (next.effort && next.effort !== a.thinking) await composer.setThinking(next.effort);
      if (done) setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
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
        detail={a.thinking ? effortShort(a.thinking) : null}
        label={`Model: ${title}${a.thinking ? `, ${effortLabel(a.thinking)}` : ""}. Change`}
      />
      <Modal title="Model" open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={SHEET}>
          <ModelPanel
            c={c}
            bare
            choice={key ? { kind: "lane", key, effort: a.thinking } : { kind: "auto" }}
            onChoose={(next, done) => void choose(next, done)}
            models={{ loading: models.loading, options }}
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
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const full = ids.length >= ARENA_MAX;
  const toggle = (id: string) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : full ? ids : [...ids, id]);
  const autoDetail = route.loading && route.picks.length === 0 ? "Picking…" : route.picks.map(pickName).join(", ") || (route.blocked[0] ?? "Nothing available");
  return (
    <Enter style={panelStyle(c)}>
      {profiles.length + models.options.length > 7 ? <Search c={c} value={query} onChange={setQuery} /> : null}
      <ScrollView style={{ maxHeight: 380 }} contentContainerStyle={{ paddingBottom: 2 }} keyboardShouldPersistTaps="handled">
        <Row
          c={c}
          tile={<ModelTile c={c} auto />}
          title="Auto"
          detail={autoDetail}
          selected={ids.length === 0}
          multi
          label={`Auto: Faro picks ${route.picks.length} models from different vendors`}
          onPress={() => onChange([])}
        />
        {profiles.filter((p) => matches(q, p.name, p.provider)).length > 0 ? (
          <Section c={c} title="Profiles">
            {profiles
              .filter((p) => matches(q, p.name, p.provider))
              .map((p) => {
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
                    multi
                    dim={full && !on}
                    label={`${on ? "Remove" : "Add"} profile ${p.name}`}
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
            models.options
              .filter((o) => matches(q, o.name, o.maker, o.lane.key))
              .map((o) => {
                const id = `lane:${o.lane.key}`;
                const on = ids.includes(id);
                return (
                  <Row
                    key={id}
                    c={c}
                    tile={<ModelTile c={c} vendor={o.lane.vendor} />}
                    title={o.name}
                    detail={[o.maker, o.effort ? effortLabel(o.effort) : null, o.extra ? "Extra credits" : null].filter(Boolean).join(" · ")}
                    trailing={<Quota c={c} left={o.left} />}
                    selected={on}
                    multi
                    dim={full && !on}
                    label={`${on ? "Remove" : "Add"} ${o.name} on ${o.maker}`}
                    onPress={() => toggle(id)}
                  />
                );
              })
          )}
        </Section>
      </ScrollView>
      <Text style={{ color: ids.length === 1 ? c.statusWarning : c.foregroundMuted, fontSize: 12, paddingHorizontal: 10, paddingTop: 6, fontFamily: SANS }}>
        {ids.length === 0 ? "Or pick 2 to 4 yourself." : ids.length === 1 ? "Pick at least one more." : `${ids.length} of ${ARENA_MAX} picked.`}
      </Text>
    </Enter>
  );
}
