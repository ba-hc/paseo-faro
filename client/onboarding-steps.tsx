/**
 * 1.26 onboarding: the wizard's pieces. A step indicator, choice cards, toggle rows and the four
 * steps themselves, on frosted glass in the Setup Assistant manner. Every text sits on an opaque
 * enough sheet that its ink holds WCAG AA in light and dark; colour only ever marks, never carries,
 * meaning (a dot beside a word). Motion is CSS on web through `micro` and `Enter`, and both stop
 * under Motion: Reduced and the system's reduce-motion.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import type { FaroValues } from "../shared/contracts";
import { blendedCostPerM } from "../shared/prices";
import { prefsFromValues } from "../shared/route-presets";
import { cascadeLadder, routeSimulate } from "../shared/route-sim";
import { laneLabel, type Pick as RoutePick, type ProviderInfo, type QuotaInfo } from "../shared/router";
import {
  KEY_COMMANDS,
  ONBOARDING_STEPS,
  PRESET_COPY,
  ROUTING_PRESETS,
  STEP_TITLE,
  presetRoutingValues,
  rungPrice,
  type OnboardingDraft,
  type OnboardingStep,
  type ReadyChip,
  type RoutingPreset,
} from "../shared/onboarding";
import { useT } from "./i18n";
import { FARO_FAMILIES, type FaroFamily } from "./themes";
import { R, SANS, alpha, isLight, type Colors, type Hover } from "./tokens";
import { Enter, Segmented, Switch, edge, micro, useEase, useReducedMotion } from "./ui";

const WEB = Platform.OS === "web";
const TABULAR = { fontVariant: ["tabular-nums"] as ["tabular-nums"] };

// ── Ink and glass ─────────────────────────────────────────────────────────────────────────────

/**
 * The wizard's ink on its glass. The sheets are at least 78 % opaque, so the contrast is measured
 * against white (light) and #1E1E24 (dark): ink ≥ 15:1, sub ≥ 7:1, both well past AA's 4.5:1.
 */
export type Ink = { light: boolean; ink: string; sub: string; line: string; sheet: string; card: string; cardOn: string; edge: string };

export function inkOf(c: Colors): Ink {
  const light = isLight(c.surface0);
  return light
    ? { light, ink: "#1B1B1D", sub: "#4A4A52", line: "rgba(0, 0, 0, 0.1)", sheet: "rgba(255, 255, 255, 0.86)", card: "rgba(255, 255, 255, 0.78)", cardOn: "#FFFFFF", edge: "rgba(255, 255, 255, 0.9)" }
    : { light, ink: "#F4F4F6", sub: "#C4C4CC", line: "rgba(255, 255, 255, 0.12)", sheet: "rgba(30, 30, 36, 0.88)", card: "rgba(40, 40, 48, 0.8)", cardOn: "rgba(52, 52, 62, 0.96)", edge: "rgba(255, 255, 255, 0.14)" };
}

/** Liquid Glass 2.0: a frosted sheet with a 1 px specular top edge and a soft drop. */
export function sheetGlass(k: Ink, fill = k.sheet): ViewStyle {
  const filter = "blur(28px) saturate(1.7)";
  return {
    backgroundColor: fill,
    ...edge(`inset 0 1px 0 ${k.edge}, inset 0 0 0 0.5px ${k.line}, 0 18px 48px ${k.light ? "rgba(0, 0, 0, 0.12)" : "rgba(0, 0, 0, 0.42)"}`),
    ...(WEB ? ({ backdropFilter: filter, WebkitBackdropFilter: filter } as unknown as ViewStyle) : null),
  };
}

const LIFT_PRESS = micro({ lift: true, press: true });
const PRESS = micro({ press: true });

// ── Small pieces ──────────────────────────────────────────────────────────────────────────────

export function SectionLabel({ k, children }: { k: Ink; children: string }) {
  return (
    <Text accessibilityRole="header" style={{ color: k.sub, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", fontFamily: SANS, marginTop: 6 }}>
      {children}
    </Text>
  );
}

/** The four steps as one segmented strip: the current one filled, the ones before it ticked. */
export function StepIndicator({ c, step, onPick }: { c: Colors; step: OnboardingStep; onPick: (step: OnboardingStep) => void }) {
  const t = useT();
  const k = inkOf(c);
  const ease = useEase("background-color, opacity", 220);
  const at = ONBOARDING_STEPS.indexOf(step);
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 6, padding: 4, borderRadius: R.chip + 4, ...sheetGlass(k, k.card) }}>
      {ONBOARDING_STEPS.map((s, i) => {
        const on = s === step;
        const done = i < at;
        return (
          <Pressable
            key={s}
            ref={PRESS as never}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            aria-selected={on}
            accessibilityLabel={t("Step {n} of {total}: {title}", { n: i + 1, total: ONBOARDING_STEPS.length, title: t(STEP_TITLE[s]) })}
            onPress={() => onPick(s)}
            style={(st) => [
              {
                flex: 1,
                minHeight: 34,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                paddingHorizontal: 8,
                borderRadius: R.chip,
                backgroundColor: on ? k.cardOn : (st as Hover).hovered ? alpha(k.ink, 0.06) : "transparent",
                ...edge(on ? `0 1px 3px ${k.light ? "rgba(0, 0, 0, 0.12)" : "rgba(0, 0, 0, 0.4)"}, inset 0 0 0 0.5px ${k.line}` : "none"),
              } as ViewStyle,
              ease,
            ]}
          >
            <View style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: on || done ? c.accent : "transparent", borderWidth: on || done ? 0 : 1, borderColor: k.sub }}>
              {done ? (
                <Icon name="Check" size={11} color={isLight(c.accent) ? "#1B1B1D" : "#FFFFFF"} />
              ) : (
                <Text style={{ color: on ? (isLight(c.accent) ? "#1B1B1D" : "#FFFFFF") : k.sub, fontSize: 10.5, fontWeight: "700", fontFamily: SANS, ...TABULAR }}>{i + 1}</Text>
              )}
            </View>
            <Text numberOfLines={1} style={{ color: on ? k.ink : k.sub, fontSize: 12.5, fontWeight: on ? "600" : "500", fontFamily: SANS }}>
              {t(STEP_TITLE[s])}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A choice on its own glass card: an icon, a label and a line; the chosen one wears an accent ring. */
export function ChoiceCard({
  c,
  icon,
  label,
  hint,
  on,
  onPress,
  trailing,
  minWidth = 150,
}: {
  c: Colors;
  icon?: string;
  label: string;
  hint?: string;
  on: boolean;
  onPress: () => void;
  trailing?: ReactNode;
  minWidth?: number;
}) {
  const k = inkOf(c);
  const ease = useEase("background-color, box-shadow, transform", 200);
  return (
    <Pressable
      ref={LIFT_PRESS as never}
      accessibilityRole="radio"
      accessibilityState={{ checked: on, selected: on }}
      aria-checked={on}
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      onPress={onPress}
      style={(st) => {
        const hovered = !!(st as Hover).hovered;
        return [
          {
            flexGrow: 1,
            flexBasis: minWidth,
            minWidth,
            gap: 6,
            padding: 12,
            borderRadius: R.card,
            backgroundColor: on ? k.cardOn : hovered ? alpha(k.cardOn, 0.9) : k.card,
            ...edge(on ? `0 0 0 2px ${c.accent}, inset 0 1px 0 ${k.edge}` : `inset 0 0 0 0.5px ${k.line}, inset 0 1px 0 ${k.edge}`),
          } as ViewStyle,
          ease,
        ];
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {icon ? <Icon name={icon} size={16} color={on ? c.accent : k.sub} /> : null}
        <Text numberOfLines={1} style={{ flex: 1, color: k.ink, fontSize: 13.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
          {label}
        </Text>
        {on ? <Icon name="CircleCheck" size={15} color={c.accent} /> : null}
      </View>
      {hint ? <Text style={{ color: k.sub, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{hint}</Text> : null}
      {trailing}
    </Pressable>
  );
}

/** A setting with a switch: the label, a line under it, the switch on the right. */
export function ToggleRow({ c, label, hint, value, onChange }: { c: Colors; label: string; hint?: string; value: boolean; onChange: (next: boolean) => void }) {
  const k = inkOf(c);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, paddingVertical: 8 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: k.ink, fontSize: 13.5, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
        {hint ? <Text style={{ color: k.sub, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{hint}</Text> : null}
      </View>
      <Switch c={c} value={value} onChange={onChange} label={label} />
    </View>
  );
}

/** A setting with a segmented control under its label. */
export function SegmentRow<K extends string>({
  c,
  label,
  hint,
  value,
  options,
  onChange,
}: {
  c: Colors;
  label: string;
  hint?: string;
  value: K;
  options: ReadonlyArray<{ key: K; label: string }>;
  onChange: (next: K) => void;
}) {
  const k = inkOf(c);
  return (
    <View style={{ gap: 6, paddingVertical: 6 }}>
      <Text style={{ color: k.ink, fontSize: 13.5, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
      <Segmented c={c} label={label} options={options} value={value} onChange={onChange} />
      {hint ? <Text style={{ color: k.sub, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{hint}</Text> : null}
    </View>
  );
}

/** A group of rows on one card, hairlines between them. */
export function Group({ c, children }: { c: Colors; children: ReactNode }) {
  const k = inkOf(c);
  return <View style={{ borderRadius: R.card, paddingHorizontal: 14, paddingVertical: 4, ...sheetGlass(k, k.card) }}>{children}</View>;
}

function Divider({ k }: { k: Ink }) {
  return <View style={{ height: 1, backgroundColor: k.line }} />;
}

// ── Step 1: look, chat and motion ─────────────────────────────────────────────────────────────

/** A painting's three swatches in bands at 135°, as the theme bar draws them. */
function Painting({ family, size }: { family: FaroFamily; size: number }) {
  const [a, b, c] = family.swatch;
  if (WEB) {
    return <View style={{ width: "100%", height: size, borderRadius: R.chip, backgroundImage: `linear-gradient(135deg, ${a} 0 45%, ${b} 45% 75%, ${c} 75%)` } as unknown as ViewStyle} />;
  }
  return (
    <View style={{ width: "100%", height: size, borderRadius: R.chip, overflow: "hidden", flexDirection: "row" }}>
      <View style={{ flex: 45, backgroundColor: a }} />
      <View style={{ flex: 30, backgroundColor: b }} />
      <View style={{ flex: 25, backgroundColor: c }} />
    </View>
  );
}

function ThemeTile({ c, family, on, onPick }: { c: Colors; family: FaroFamily; on: boolean; onPick: () => void }) {
  const t = useT();
  const k = inkOf(c);
  const ease = useEase("box-shadow, transform, background-color", 200);
  return (
    <Pressable
      ref={LIFT_PRESS as never}
      accessibilityRole="radio"
      accessibilityState={{ checked: on, selected: on }}
      aria-checked={on}
      accessibilityLabel={t("{name} theme: {tagline}", { name: t(family.name), tagline: t(family.tagline) })}
      onPress={onPick}
      style={(st) => [
        {
          width: 112,
          gap: 6,
          padding: 6,
          borderRadius: R.card,
          backgroundColor: on ? k.cardOn : (st as Hover).hovered ? alpha(k.cardOn, 0.9) : k.card,
          ...edge(on ? `0 0 0 2px ${c.accent}` : `inset 0 0 0 0.5px ${k.line}`),
        } as ViewStyle,
        ease,
      ]}
    >
      <Painting family={family} size={58} />
      <Text numberOfLines={1} style={{ color: k.ink, fontSize: 12, fontWeight: "600", fontFamily: SANS, paddingHorizontal: 2 }}>
        {t(family.name)}
      </Text>
    </Pressable>
  );
}

/** A small live picture of the chat with today's choices: compact or roomy, with or without a card. */
function ChatPreview({ c, draft }: { c: Colors; draft: OnboardingDraft }) {
  const t = useT();
  const k = inkOf(c);
  const reduce = useReducedMotion();
  const ease = useEase("padding, gap, opacity", 260);
  const pad = draft.chatCompact ? 8 : 12;
  return (
    <View accessibilityLabel={t("Preview")} style={[{ gap: draft.chatCompact ? 6 : 10, padding: 12, borderRadius: R.card, ...sheetGlass(k, k.card) } as ViewStyle, ease]}>
      <Text style={{ color: k.sub, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", fontFamily: SANS }}>{t("Preview")}</Text>
      <View style={{ alignSelf: "flex-end", maxWidth: "80%", paddingHorizontal: pad + 2, paddingVertical: pad - 2, borderRadius: 14, backgroundColor: alpha(c.accent, k.light ? 0.16 : 0.28) }}>
        <Text style={{ color: k.ink, fontSize: draft.chatCompact ? 12.5 : 13.5, fontFamily: SANS }}>{t("Make the login page faster.")}</Text>
      </View>
      <Text style={{ color: k.ink, fontSize: draft.chatCompact ? 12.5 : 13.5, lineHeight: draft.chatCompact ? 17 : 20, fontFamily: SANS }}>
        {t("Done. The bundle is 38 % smaller and the page paints in 0.6 s.")}
      </Text>
      {draft.genUi ? (
        <Enter>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: pad, borderRadius: R.chip + 2, backgroundColor: k.cardOn, ...edge(`inset 0 0 0 0.5px ${k.line}`) }}>
            <Icon name="Gauge" size={15} color={c.accent} />
            <Text style={{ flex: 1, color: k.ink, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{t("Load time")}</Text>
            <Text style={{ color: k.ink, fontSize: 12.5, fontWeight: "600", fontFamily: SANS, ...TABULAR }}>1.4 s → 0.6 s</Text>
          </View>
        </Enter>
      ) : null}
      <Text style={{ color: k.sub, fontSize: 11.5, fontFamily: SANS }}>{draft.motion === "reduced" || reduce ? t("Motion: fades only") : t("Motion: smooth, up to 180 Hz")}</Text>
    </View>
  );
}

export function LookStep({
  c,
  draft,
  set,
  onTheme,
  onLanguage,
  onMotion,
}: {
  c: Colors;
  draft: OnboardingDraft;
  set: (next: Partial<OnboardingDraft>) => void;
  onTheme: (family: string | null, appearance: OnboardingDraft["appearance"]) => void;
  onLanguage: (language: OnboardingDraft["language"]) => void;
  onMotion: (motion: OnboardingDraft["motion"]) => void;
}) {
  const t = useT();
  const k = inkOf(c);
  return (
    <View style={{ gap: 14 }}>
      <SectionLabel k={k}>{t("Theme")}</SectionLabel>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {FARO_FAMILIES.map((f) => (
          <ThemeTile key={f.key} c={c} family={f} on={draft.themeFamily === f.key} onPick={() => onTheme(f.key, draft.appearance)} />
        ))}
      </View>
      <Group c={c}>
        <SegmentRow
          c={c}
          label={t("Appearance")}
          hint={draft.appearance === "auto" ? t("Follows your system's light or dark setting.") : undefined}
          value={draft.appearance}
          options={[
            { key: "light", label: t("Light") },
            { key: "dark", label: t("Dark") },
            { key: "auto", label: t("Auto") },
          ]}
          onChange={(appearance) => onTheme(draft.themeFamily, appearance)}
        />
        <Divider k={k} />
        <ToggleRow c={c} label={t("Compact Chat")} hint={t("A narrower column and tighter turns, like ChatGPT on the web.")} value={draft.chatCompact} onChange={(chatCompact) => set({ chatCompact })} />
        <Divider k={k} />
        <ToggleRow c={c} label={t("Inline Generative UI")} hint={t("Answers can carry small interactive cards: charts, tables, choices.")} value={draft.genUi} onChange={(genUi) => set({ genUi })} />
        <Divider k={k} />
        <SegmentRow
          c={c}
          label={t("Motion")}
          value={draft.motion}
          options={[
            { key: "smooth", label: t("180Hz Smooth Motion") },
            { key: "reduced", label: t("Reduced") },
          ]}
          onChange={onMotion}
        />
        <Divider k={k} />
        <SegmentRow
          c={c}
          label={t("Language")}
          value={draft.language}
          options={[
            { key: "es", label: "ES" },
            { key: "en", label: "EN" },
          ]}
          onChange={onLanguage}
        />
      </Group>
      <ChatPreview c={c} draft={draft} />
    </View>
  );
}

// ── Step 2: models and the quality/price router ───────────────────────────────────────────────

export type FleetData = { providers: ProviderInfo[]; quotas: QuotaInfo[] } | null | undefined;
export type RouteBase = Pick<FaroValues, "routeOverrides" | "routeWorkhorses" | "routeBlocked">;

const RUNGS = [
  { key: "fast", label: "Fast" },
  { key: "balanced", label: "Balanced" },
  { key: "frontier", label: "Frontier" },
] as const;

function Rung({ c, label, pick, lead }: { c: Colors; label: string; pick: RoutePick | null; lead: boolean }) {
  const t = useT();
  const k = inkOf(c);
  const price = pick ? rungPrice(blendedCostPerM(pick.lane.provider, pick.lane.model)) : null;
  const priceText = price === "$0 Free" ? t("$0 Free") : price === "Plan" ? t("Plan") : price;
  return (
    <View
      ref={micro({ lift: true, rise: true }) as never}
      style={{ flexGrow: 1, flexBasis: 150, minWidth: 150, gap: 4, padding: 12, borderRadius: R.card, backgroundColor: lead ? k.cardOn : k.card, ...edge(lead ? `0 0 0 2px ${c.accent}` : `inset 0 0 0 0.5px ${k.line}`) }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ flex: 1, color: k.sub, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", fontFamily: SANS }}>{label}</Text>
        {priceText ? <Text style={{ color: k.ink, fontSize: 12, fontWeight: "600", fontFamily: SANS, ...TABULAR }}>{priceText}</Text> : null}
      </View>
      <Text numberOfLines={2} style={{ color: k.ink, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>
        {pick ? laneLabel(pick) : t("No model on this rung")}
      </Text>
    </View>
  );
}

export function RouterStep({
  c,
  draft,
  set,
  onPreset,
  fleet,
  loading,
  base,
}: {
  c: Colors;
  draft: OnboardingDraft;
  set: (next: Partial<OnboardingDraft>) => void;
  onPreset: (preset: RoutingPreset) => void;
  fleet: FleetData;
  loading: boolean;
  base: RouteBase;
}) {
  const t = useT();
  const k = inkOf(c);
  const posture = presetRoutingValues(draft.preset);
  const sim = useMemo(() => {
    if (!fleet) return null;
    const prefs = prefsFromValues({
      routeStrategy: posture.routeStrategy,
      routeReserve: posture.routeReserve,
      routeOpencode: posture.routeOpencode,
      routeSpend: draft.routeSpend,
      // 1.26.1: a preset with its own pins (Neon) previews them, not the saved ones.
      routeOverrides: posture.routeOverrides ?? base.routeOverrides,
      routeWorkhorses: posture.routeWorkhorses ?? base.routeWorkhorses,
      routeBlocked: base.routeBlocked,
    });
    return {
      ladder: cascadeLadder(fleet.providers, fleet.quotas, prefs, "build"),
      pick: routeSimulate(fleet.providers, fleet.quotas, prefs, "build", { cheap: posture.cascade === "fast-first" }),
    };
  }, [fleet, posture, draft.routeSpend, base]);
  const ready = fleet ? fleet.providers.filter((p) => p.enabled && (p.status === "ready" || p.status === "loading")).length : 0;
  const lead = posture.cascade === "fast-first" ? "fast" : posture.cascade === "frontier-first" ? "frontier" : "balanced";
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Server" size={14} color={k.sub} />
        <Text accessibilityLiveRegion="polite" style={{ color: k.sub, fontSize: 12.5, fontFamily: SANS, ...TABULAR }}>
          {loading ? t("Reading your models…") : fleet ? t("{n} providers ready on this host", { n: ready }) : t("Couldn't read the models on this host.")}
        </Text>
      </View>
      <SectionLabel k={k}>{t("Routing preset")}</SectionLabel>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {ROUTING_PRESETS.map((p) => (
          <ChoiceCard key={p} c={c} icon={PRESET_COPY[p].icon} label={t(PRESET_COPY[p].label)} hint={t(PRESET_COPY[p].hint)} on={draft.preset === p} onPress={() => onPreset(p)} minWidth={200} />
        ))}
      </View>
      <Group c={c}>
        <SegmentRow
          c={c}
          label={t("OpenCode spend cap")}
          hint={t("A hard rule: Faro never routes OpenCode work above it. Your subscriptions are not affected.")}
          value={draft.routeSpend}
          options={[
            { key: "free", label: t("Free") },
            { key: "cheap", label: t("Cheap") },
            { key: "any", label: t("Any") },
          ]}
          onChange={(routeSpend) => set({ routeSpend })}
        />
        <Divider k={k} />
        <ToggleRow
          c={c}
          label={t("5-hour session burn guard")}
          hint={t("One push when a plan's window is on course to run dry before it resets.")}
          value={draft.burnGuard}
          onChange={(burnGuard) => set({ burnGuard })}
        />
      </Group>
      <SectionLabel k={k}>{t("3-rung cascade for a build")}</SectionLabel>
      {sim ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {RUNGS.map((r) => (
              <Rung key={r.key} c={c} label={t(r.label)} pick={sim.ladder[r.key]} lead={lead === r.key} />
            ))}
          </View>
          <Text style={{ color: k.sub, fontSize: 12, fontFamily: SANS, ...TABULAR }}>
            {[
              sim.pick.picked ? t("Auto would start: {model}", { model: sim.pick.picked.label }) : null,
              sim.ladder.estimatedSavingsPct != null ? t("Fast rung saves {pct} % against frontier", { pct: sim.ladder.estimatedSavingsPct }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
      ) : (
        <Text style={{ color: k.sub, fontSize: 12.5, fontFamily: SANS }}>{loading ? t("Reading your models…") : t("The preview shows once the models load.")}</Text>
      )}
    </View>
  );
}

// ── Step 3: workflow and autonomy ─────────────────────────────────────────────────────────────

const CREWS = [
  { key: "solo", icon: "User", label: "Single agent", hint: "One agent does the task, start to finish." },
  { key: "orchestrator", icon: "Workflow", label: "Orchestrator 3-Layer", hint: "A lead plans, an orchestrator fans out, cheap workers build." },
  { key: "auto", icon: "Sparkles", label: "Auto", hint: "Faro picks per task, by its size and kind." },
] as const;

export function WorkflowStep({ c, draft, set }: { c: Colors; draft: OnboardingDraft; set: (next: Partial<OnboardingDraft>) => void }) {
  const t = useT();
  const k = inkOf(c);
  return (
    <View style={{ gap: 14 }}>
      <SectionLabel k={k}>{t("Default mode")}</SectionLabel>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {CREWS.map((m) => (
          <ChoiceCard key={m.key} c={c} icon={m.icon} label={t(m.label)} hint={t(m.hint)} on={draft.crew === m.key} onPress={() => set({ crew: m.key })} />
        ))}
      </View>
      <Group c={c}>
        <ToggleRow c={c} label={t("Auto checks track")} hint={t("Faro starts the checks itself when a build turn begins, on another vendor when one is free.")} value={draft.autoChecks} onChange={(autoChecks) => set({ autoChecks })} />
        <Divider k={k} />
        <SegmentRow
          c={c}
          label={t("Transcript")}
          value={draft.density}
          options={[
            { key: "full", label: t("Everything") },
            { key: "quiet", label: t("Hide passing steps") },
            { key: "zen", label: t("Zen") },
          ]}
          onChange={(density) => set({ density })}
        />
        <Divider k={k} />
        <SegmentRow
          c={c}
          label={t("Approvals")}
          hint={draft.approval === "approve" ? t("A decision model answers routine requests and leaves risky ones to you. Needs the decision model in Routing.") : undefined}
          value={draft.approval}
          options={[
            { key: "approve", label: t("Approve for me") },
            { key: "manual", label: t("Manual") },
          ]}
          onChange={(approval) => set({ approval })}
        />
        <Divider k={k} />
        <SegmentRow
          c={c}
          label={t("Notifications")}
          value={draft.attention}
          options={[
            { key: "everything", label: t("Everything") },
            { key: "needs-you", label: t("Needs you") },
            { key: "quiet", label: t("Urgent only") },
          ]}
          onChange={(attention) => set({ attention })}
        />
        <Divider k={k} />
        <ToggleRow c={c} label={t("Quiet nights")} hint={t("No digest from 22:00 to 08:00.")} value={draft.quietNights} onChange={(quietNights) => set({ quietNights })} />
        <Divider k={k} />
        <ToggleRow
          c={c}
          label={t("24/7 watchdog")}
          hint={t("Continues after a quota reset and retries when a vendor is down.")}
          value={draft.watchdog}
          onChange={(watchdog) => set({ watchdog })}
        />
      </Group>
    </View>
  );
}

// ── Step 4: live doctor and launch ────────────────────────────────────────────────────────────

const STATE_LOOK: Readonly<Record<ReadyChip["state"], { icon: string; word: string }>> = {
  ok: { icon: "CircleCheck", word: "Ready" },
  warn: { icon: "CircleAlert", word: "Check" },
  off: { icon: "CircleX", word: "Missing" },
  unknown: { icon: "CircleDashed", word: "Not reported" },
};

function stateColor(c: Colors, state: ReadyChip["state"], k: Ink): string {
  if (state === "ok") return c.statusSuccess;
  if (state === "warn") return c.statusWarning;
  if (state === "off") return c.statusDanger;
  return k.sub;
}

function ReadyChipView({ c, chip, index }: { c: Colors; chip: ReadyChip; index: number }) {
  const t = useT();
  const k = inkOf(c);
  const look = STATE_LOOK[chip.state];
  return (
    <View
      ref={micro({ rise: true, delayMs: index * 50 }) as never}
      accessibilityLabel={`${t(chip.label)}: ${t(look.word)}. ${chip.detail}`}
      style={{ flexGrow: 1, flexBasis: 180, minWidth: 180, flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: R.card, backgroundColor: k.card, ...edge(`inset 0 0 0 0.5px ${k.line}`) }}
    >
      <Icon name={look.icon} size={18} color={stateColor(c, chip.state, k)} />
      <View style={{ flex: 1, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: k.ink, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>
          {t(chip.label)}
        </Text>
        <Text numberOfLines={2} style={{ color: k.sub, fontSize: 11.5, fontFamily: SANS, ...TABULAR }}>
          {chip.id === "commands" ? chip.detail : `${t(look.word)} · ${chip.id === "native" || chip.id === "wasm" ? t(chip.detail) : chip.detail}`}
        </Text>
      </View>
    </View>
  );
}

export function ReadyStep({ c, chips, loading, draft }: { c: Colors; chips: ReadyChip[]; loading: boolean; draft: OnboardingDraft }) {
  const t = useT();
  const k = inkOf(c);
  const summary = [
    t(PRESET_COPY[draft.preset].label),
    t(CREWS.find((m) => m.key === draft.crew)?.label ?? "Auto"),
    draft.chatCompact ? t("Compact Chat") : null,
    draft.genUi ? t("Inline Generative UI") : null,
    draft.motion === "reduced" ? t("Reduced") : t("180Hz Smooth Motion"),
    draft.language === "es" ? "Español" : "English",
  ].filter(Boolean) as string[];
  return (
    <View style={{ gap: 14 }}>
      <SectionLabel k={k}>{t("Live doctor")}</SectionLabel>
      <Text accessibilityLiveRegion="polite" style={{ color: k.sub, fontSize: 12.5, fontFamily: SANS }}>
        {loading ? t("Checking your setup…") : t("A one-second audit, no model call.")}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {chips.map((chip, i) => (
          <ReadyChipView key={chip.id} c={c} chip={chip} index={i} />
        ))}
      </View>
      <SectionLabel k={k}>{t("Your setup")}</SectionLabel>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {summary.map((s) => (
          <View key={s} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: k.card, ...edge(`inset 0 0 0 0.5px ${k.line}`) }}>
            <Text style={{ color: k.ink, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{s}</Text>
          </View>
        ))}
      </View>
      <Text style={{ color: k.sub, fontSize: 12, fontFamily: SANS }}>{t("Try {commands} in any thread.", { commands: KEY_COMMANDS.join("  ") })}</Text>
    </View>
  );
}
