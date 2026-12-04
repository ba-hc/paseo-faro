/**
 * 1.26 onboarding: the setup wizard (Command Center → Set up Faro, `/onboarding`, Home's first-run
 * banner, Settings → Run Onboarding Wizard). Four steps on frosted glass, Back / Next / Skip, a live
 * preview on each, and one launch that saves every choice with `onboarded: true` and opens Home.
 *
 * What the wizard means in settings lives in shared/onboarding.ts; this screen only reads the
 * stores, keeps the draft, previews the look and motion live, and saves once at the end.
 */
import { useRpc, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View, useColorScheme } from "react-native";
import { faroAttention } from "../shared/attention";
import { faroDevice, faroSettings, readFleet, runDoctor } from "../shared/contracts";
import {
  ONBOARDING_STEPS,
  STEP_TITLE,
  applyPreset,
  defaultOnboardingDraft,
  isStep,
  languagePatch,
  motionPatch,
  onboardingPatch,
  readinessSummary,
  stepAt,
  themePatch,
  type OnboardingDraft,
  type OnboardingStep,
} from "../shared/onboarding";
import { getMotionSetting, setMotionSetting } from "./motion-mode";
import { openFaro, shareNavigation } from "./nav";
import { useT } from "./i18n";
import { LookStep, ReadyStep, RouterStep, StepIndicator, WorkflowStep, inkOf, sheetGlass } from "./onboarding-steps";
import { FARO_FAMILIES, themeByKey } from "./themes";
import { DISPLAY, R, SANS } from "./tokens";
import { Button, Enter } from "./ui";
import { currentThemeKey, switchTheme } from "./web";

/** Opens the wizard. nav.ts types its screen ids narrowly; the screen is registered in main.tsx. */
export function openOnboarding(params?: Record<string, string>): void {
  openFaro("onboarding" as Parameters<typeof openFaro>[0], params);
}

const STEP_LEAD: Readonly<Record<OnboardingStep, { title: string; subtitle: string }>> = {
  look: { title: "Make Faro yours", subtitle: "A painting, light or dark, and how the chat reads." },
  router: { title: "Models and price", subtitle: "Which models do the work, and what they may cost." },
  workflow: { title: "How agents work", subtitle: "One agent or a crew, what you see, and when Faro asks." },
  ready: { title: "Ready when you are", subtitle: "A last check of this host, then Home." },
};

function useAppQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

export function OnboardingScreen({ theme, host, navigation, params }: PluginScreenProps) {
  const t = useT();
  const toast = useToast();
  const c = theme.colors;
  const k = inkOf(c);
  const queryClient = useAppQueryClient();
  const systemDark = useColorScheme() === "dark";
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);

  const settings = useSettings(faroSettings);
  const device = useSettings(faroDevice);
  const attention = useSettings(faroAttention);
  const fetchFleet = useRpc(readFleet);
  const doctor = useRpc(runDoctor);

  const [step, setStep] = useState<OnboardingStep>(isStep(params.step) ? params.step : "look");
  // Opened again (`/onboarding router`) while it is showing: follow the step it was asked for.
  useEffect(() => {
    if (isStep(params.step)) setStep(params.step);
  }, [params.step, params.n]);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const launched = useRef(false);
  /** The Motion setting before the wizard previewed another, put back if you leave without launching. */
  const motionBefore = useRef(getMotionSetting());

  // The draft starts from today's settings once every store has loaded, and only once.
  useEffect(() => {
    if (draft || settings.status !== "ready" || device.status !== "ready" || attention.status !== "ready") return;
    const key = currentThemeKey();
    const theme = themeByKey(key);
    setDraft(
      defaultOnboardingDraft(settings.values, {
        language: device.values.language,
        motion: attention.values.motion,
        themeFamily: theme?.family ?? null,
        appearance: theme?.appearance ?? null,
      }),
    );
  }, [draft, settings, device, attention]);

  useEffect(
    () => () => {
      if (!launched.current) setMotionSetting(motionBefore.current);
    },
    [],
  );

  // Same cache key as useFleet (fleet.tsx), so the wizard and Settings share one read.
  const fleet = useQuery({
    queryKey: ["faro-fleet", host.id],
    queryFn: () => fetchFleet({}),
    staleTime: 30_000,
  });
  const audit = useQuery({
    queryKey: ["faro-onboarding-doctor", host.id],
    queryFn: () => doctor({}),
    staleTime: 30_000,
    enabled: step === "ready",
  });
  const readiness = useMemo(() => readinessSummary({ doctor: audit.data?.items ?? null, fleet: fleet.data ?? null, memoryMb: null }), [audit.data, fleet.data]);

  const routeBase = useMemo(
    () =>
      settings.status === "ready"
        ? { routeOverrides: settings.values.routeOverrides, routeWorkhorses: settings.values.routeWorkhorses, routeBlocked: settings.values.routeBlocked }
        : { routeOverrides: {}, routeWorkhorses: [], routeBlocked: [] },
    [settings],
  );

  if (!draft || settings.status !== "ready") {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: k.sub, fontSize: 13, fontFamily: SANS }}>{t("Loading…")}</Text>
      </View>
    );
  }

  const set = (next: Partial<OnboardingDraft>) => setDraft((d) => (d ? { ...d, ...next } : d));

  /** Theme and appearance switch at once, so the whole window is the preview. */
  const onTheme = (family: string | null, appearance: OnboardingDraft["appearance"]) => {
    set({ themeFamily: family, appearance });
    const key = themePatch(FARO_FAMILIES, family, appearance, systemDark);
    if (key && key !== currentThemeKey()) switchTheme(key, queryClient);
  };
  /** Language is this device's own setting: it changes at once, so the wizard reads in it. */
  const onLanguage = (language: OnboardingDraft["language"]) => {
    set({ language });
    if (device.status === "ready") void device.save({ ...device.values, ...languagePatch(language).device }, device.revision);
  };
  /** Motion previews live through the reduced-motion store; it is saved at launch. */
  const onMotion = (motion: OnboardingDraft["motion"]) => {
    set({ motion });
    setMotionSetting(motionPatch(motion).motion);
  };

  const finish = async (withChoices: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      const patch = onboardingPatch(draft);
      const settingsNext = withChoices ? patch.settings : { onboarded: true };
      const ok = await settings.save({ ...settings.values, ...settingsNext }, settings.revision);
      if (!ok) throw new Error(t("Settings changed elsewhere. Try again."));
      if (withChoices) {
        if (attention.status === "ready") await attention.save({ ...attention.values, ...patch.attention }, attention.revision);
        if (device.status === "ready" && device.values.language !== patch.device.language) await device.save({ ...device.values, ...patch.device }, device.revision);
      }
      launched.current = withChoices;
      openFaro("home", withChoices ? { mode: patch.homeMode } : undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const index = ONBOARDING_STEPS.indexOf(step);
  const last = step === "ready";
  const lead = STEP_LEAD[step];

  return (
    <View testID="faro-onboarding" style={{ flex: 1, backgroundColor: "transparent" }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, alignItems: "center", paddingHorizontal: 20, paddingTop: 40, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ width: "100%", maxWidth: 760, gap: 18 }}>
          <StepIndicator c={c} step={step} onPick={setStep} />
          <View style={{ borderRadius: R.float, padding: 22, gap: 18, ...sheetGlass(k) }}>
            <Enter key={step}>
              <View style={{ gap: 4, marginBottom: 16 }}>
                <Text style={{ color: k.sub, fontSize: 12, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
                  {t("Step {n} of {total}", { n: index + 1, total: ONBOARDING_STEPS.length })} · {t(STEP_TITLE[step])}
                </Text>
                <Text accessibilityRole="header" style={{ color: k.ink, fontSize: 28, fontWeight: "600", letterSpacing: -0.8, fontFamily: DISPLAY }}>
                  {t(lead.title)}
                </Text>
                <Text style={{ color: k.sub, fontSize: 14, lineHeight: 20, fontFamily: SANS }}>{t(lead.subtitle)}</Text>
              </View>
              {step === "look" ? <LookStep c={c} draft={draft} set={set} onTheme={onTheme} onLanguage={onLanguage} onMotion={onMotion} /> : null}
              {step === "router" ? (
                <RouterStep
                  c={c}
                  draft={draft}
                  set={set}
                  onPreset={(preset) => setDraft((d) => (d ? applyPreset(d, preset) : d))}
                  fleet={fleet.data ?? null}
                  loading={fleet.isLoading}
                  base={routeBase}
                />
              ) : null}
              {step === "workflow" ? <WorkflowStep c={c} draft={draft} set={set} /> : null}
              {step === "ready" ? <ReadyStep c={c} chips={readiness.chips} loading={audit.isLoading} draft={draft} /> : null}
            </Enter>
            <View style={{ height: 1, backgroundColor: k.line }} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Button c={c} variant="ghost" label={t("Skip setup")} onPress={() => void finish(false)} disabled={saving} accessibilityLabel={t("Skip setup and keep the current settings")} />
              <View style={{ flex: 1 }} />
              {index > 0 ? <Button c={c} variant="secondary" icon="ChevronLeft" label={t("Back")} onPress={() => setStep(stepAt(step, -1))} disabled={saving} /> : null}
              {last ? (
                <Button c={c} variant="primary" icon="Rocket" label={t("Start using Faro")} busy={saving} onPress={() => void finish(true)} />
              ) : (
                <Button c={c} variant="primary" label={t("Next")} trailingIcon="ChevronRight" onPress={() => setStep(stepAt(step, 1))} />
              )}
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
