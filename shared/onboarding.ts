/**
 * 1.26 onboarding: the four-step setup wizard's model, kept pure so the screen, Home's first-run
 * banner and the tests read one table. No `node:*`, server or client imports: the screen turns the
 * patch this builds into saves on its own stores (host settings, this device, attention, theme).
 *
 * Every choice maps onto settings that already exist; the wizard adds no behaviour of its own. The
 * one thing with no stored setting is the default Home mode, which the launch opens Home in.
 */
import type { FaroValues } from "./contracts";

// ── Steps ─────────────────────────────────────────────────────────────────────────────────────

export const ONBOARDING_STEPS = ["look", "router", "workflow", "ready"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const STEP_TITLE: Readonly<Record<OnboardingStep, string>> = {
  look: "Look & feel",
  router: "Models & router",
  workflow: "Workflow",
  ready: "Ready",
};

/** The step after (or before) this one, clamped to the ends. */
export function stepAt(step: OnboardingStep, delta: number): OnboardingStep {
  const i = ONBOARDING_STEPS.indexOf(step);
  const next = Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, i + delta));
  return ONBOARDING_STEPS[next]!;
}

export const stepIndex = (step: OnboardingStep): number => ONBOARDING_STEPS.indexOf(step);

export function isStep(value: unknown): value is OnboardingStep {
  return typeof value === "string" && (ONBOARDING_STEPS as readonly string[]).includes(value);
}

// ── Choices ───────────────────────────────────────────────────────────────────────────────────

export const ROUTING_PRESETS = ["balanced", "neon", "saver", "free", "frontier"] as const;
export type RoutingPreset = (typeof ROUTING_PRESETS)[number];
export type Appearance = "light" | "dark" | "auto";
/** Smooth plays every effect (the "full" Motion setting); Reduced keeps fades only. */
export type MotionChoice = "smooth" | "reduced";
export type Language = "en" | "es";
/** How Home starts a task: one agent, a lead with a crew (3 layers), or Faro decides per task. */
export type CrewChoice = "solo" | "orchestrator" | "auto";
export type Approval = "approve" | "manual";
/** Which notices reach you: every finish, only what needs you, or only the urgent ones. */
export type AttentionLevel = "everything" | "needs-you" | "quiet";
/** Which rung of the cascade a preset leans on first. */
export type CascadePosture = "fast-first" | "balanced" | "frontier-first";
export type SpendCap = FaroValues["routeSpend"];
export type Density = FaroValues["density"];

export const PRESET_COPY: Readonly<Record<RoutingPreset, { label: string; hint: string; icon: string }>> = {
  balanced: { label: "Balanced", hint: "Cheap models build, frontier models plan and review.", icon: "Scale" },
  neon: { label: "Neon + Opus", hint: "Antigravity Neon leads; Opus 5.5 & Fable take hard jobs; DeepSeek & $0 swarms.", icon: "Cpu" },
  saver: { label: "Saver", hint: "Flash models first, a wider quota reserve, hand-offs on.", icon: "Coins" },
  free: { label: "All-Free", hint: "Only $0 OpenCode models; plans you pay for stay as they are.", icon: "Sparkle" },
  frontier: { label: "Frontier", hint: "The strongest model for every task, a thin reserve.", icon: "Rocket" },
};

/** The routing settings a preset writes, plus the crew and cascade it suggests. */
export type PresetRouting = {
  routeStrategy: FaroValues["routeStrategy"];
  routeReserve: number;
  routeOpencode: FaroValues["routeOpencode"];
  routeSpend: SpendCap;
  autoHandoff: FaroValues["autoHandoff"];
  /** 5-hour session burn guard: a push when a window is on course to run dry. */
  notifyPace: boolean;
  crew: CrewChoice;
  cascade: CascadePosture;
  /** Workhorse globs the preset writes; absent leaves the user's own. */
  routeWorkhorses?: string[];
  /** Per-kind pins the preset writes; absent leaves the user's own. */
  routeOverrides?: FaroValues["routeOverrides"];
};

/**
 * 1.26.1 "Neon + Opus": a Claude Team plan, Gemini AI Pro (Antigravity) and OpenCode Go/Free side by
 * side. Gemini Neon plans and designs, Fable reviews, Opus at xhigh takes hard bugs; Opus/Sonnet,
 * DeepSeek Flash (and its $0 twin) and Gemini Hydrogen carry builds. A pin whose CLI is missing
 * (no `agy`) falls back to normal routing.
 */
export const NEON_OVERRIDES: Readonly<Record<string, string>> = {
  plan: "antigravity*/*neon*",
  ui: "antigravity*/*neon*",
  review: "claude/claude-fable-*",
  debug: "claude/claude-opus-*@xhigh",
};
export const NEON_WORKHORSES: readonly string[] = [
  "claude/claude-opus-*@medium",
  "claude/claude-sonnet-*@xhigh",
  "opencode/opencode-go/deepseek-*-flash@max",
  "opencode/opencode/deepseek-*-flash-free@max",
  "antigravity*/*hydrogen*",
];

/**
 * What each preset means in settings. OpenCode spend never goes above "cheap" from a preset, even on
 * Frontier: frontier models come from your subscriptions; "any" is a choice you make by hand.
 */
export function presetRoutingValues(preset: RoutingPreset): PresetRouting {
  switch (preset) {
    case "neon":
      return {
        routeStrategy: "balanced",
        routeReserve: 10,
        routeOpencode: "go",
        routeSpend: "cheap",
        autoHandoff: "all",
        notifyPace: true,
        crew: "orchestrator",
        cascade: "balanced",
        routeOverrides: { ...NEON_OVERRIDES },
        routeWorkhorses: [...NEON_WORKHORSES],
      };
    case "saver":
      return { routeStrategy: "saver", routeReserve: 20, routeOpencode: "go", routeSpend: "cheap", autoHandoff: "all", notifyPace: true, crew: "orchestrator", cascade: "fast-first" };
    case "free":
      return { routeStrategy: "saver", routeReserve: 20, routeOpencode: "all", routeSpend: "free", autoHandoff: "all", notifyPace: true, crew: "orchestrator", cascade: "fast-first" };
    case "frontier":
      return { routeStrategy: "quality", routeReserve: 5, routeOpencode: "deepseek-go", routeSpend: "cheap", autoHandoff: "subagents", notifyPace: true, crew: "auto", cascade: "frontier-first" };
    case "balanced":
    default:
      return { routeStrategy: "balanced", routeReserve: 10, routeOpencode: "go", routeSpend: "cheap", autoHandoff: "subagents", notifyPace: true, crew: "orchestrator", cascade: "balanced" };
  }
}

/** The preset today's settings look most like, so the wizard opens on what you already have. */
export function presetFromValues(values: Pick<FaroValues, "routeStrategy" | "routeSpend"> & { routeOverrides?: FaroValues["routeOverrides"] }): RoutingPreset {
  if (values.routeSpend === "free") return "free";
  // Neon pins planning on Gemini Neon; nothing else writes that.
  if (values.routeStrategy !== "quality" && values.routeSpend !== "any" && values.routeOverrides?.plan === NEON_OVERRIDES.plan) return "neon";
  if (values.routeStrategy === "quality") return "frontier";
  if (values.routeStrategy === "saver") return "saver";
  return "balanced";
}

export function attentionFromValues(values: Pick<FaroValues, "quiet" | "notifyDone">): AttentionLevel {
  if (values.quiet) return "quiet";
  return values.notifyDone ? "everything" : "needs-you";
}

// ── The draft ─────────────────────────────────────────────────────────────────────────────────

export type OnboardingDraft = {
  // Step 1
  /** A painting family key (client/themes.ts), or null to keep the current theme. */
  themeFamily: string | null;
  appearance: Appearance;
  chatCompact: boolean;
  genUi: boolean;
  motion: MotionChoice;
  language: Language;
  // Step 2
  preset: RoutingPreset;
  routeSpend: SpendCap;
  burnGuard: boolean;
  // Step 3
  crew: CrewChoice;
  autoChecks: boolean;
  density: Density;
  approval: Approval;
  attention: AttentionLevel;
  /** No digest pushes from 22:00 to 08:00. */
  quietNights: boolean;
  /** 24/7 watchdog: resume after a quota reset and retry a vendor outage. */
  watchdog: boolean;
};

/** The values the wizard reads to start from: today's settings, so a re-run changes nothing until you do. */
export type OnboardingValues = Pick<
  FaroValues,
  | "chatCompact"
  | "genUi"
  | "routeStrategy"
  | "routeSpend"
  | "routeOverrides"
  | "notifyPace"
  | "autoChecks"
  | "density"
  | "approveForMe"
  | "quiet"
  | "notifyDone"
  | "digestQuiet"
  | "autoResume"
  | "outage"
>;

export type OnboardingDevice = {
  language?: Language;
  motion?: "full" | "calm" | "reduced";
  themeFamily?: string | null;
  appearance?: "light" | "dark" | null;
};

export function defaultOnboardingDraft(values: Partial<OnboardingValues> | null | undefined, device: OnboardingDevice | null | undefined = {}): OnboardingDraft {
  const v = values ?? {};
  const d = device ?? {};
  const preset = presetFromValues({ routeStrategy: v.routeStrategy ?? "balanced", routeSpend: v.routeSpend ?? "cheap", routeOverrides: v.routeOverrides });
  return {
    themeFamily: d.themeFamily ?? null,
    appearance: d.appearance ?? "auto",
    chatCompact: v.chatCompact ?? true,
    genUi: v.genUi ?? true,
    motion: d.motion === "reduced" ? "reduced" : "smooth",
    language: d.language ?? "en",
    preset,
    routeSpend: v.routeSpend ?? presetRoutingValues(preset).routeSpend,
    burnGuard: v.notifyPace ?? true,
    crew: presetRoutingValues(preset).crew,
    autoChecks: v.autoChecks ?? false,
    density: v.density ?? "full",
    approval: v.approveForMe ? "approve" : "manual",
    attention: attentionFromValues({ quiet: v.quiet ?? false, notifyDone: v.notifyDone ?? true }),
    quietNights: v.digestQuiet ?? true,
    watchdog: !!v.autoResume || (v.outage !== undefined && v.outage !== "off"),
  };
}

/** Picking a preset moves the spend cap and crew to that preset's own; the rest of the draft stays. */
export function applyPreset(draft: OnboardingDraft, preset: RoutingPreset): OnboardingDraft {
  const p = presetRoutingValues(preset);
  return { ...draft, preset, routeSpend: p.routeSpend, crew: p.crew, burnGuard: p.notifyPace };
}

// ── The patch ─────────────────────────────────────────────────────────────────────────────────

export type SettingsPatch = Partial<
  Pick<
    FaroValues,
    | "onboarded"
    | "chatCompact"
    | "genUi"
    | "pushLanguage"
    | "routeStrategy"
    | "routeReserve"
    | "routeOpencode"
    | "routeSpend"
    | "autoHandoff"
    | "routeWorkhorses"
    | "routeOverrides"
    | "notifyPace"
    | "autoRoute"
    | "autoChecks"
    | "density"
    | "approveForMe"
    | "quiet"
    | "notifyDone"
    | "notifyNeedsYou"
    | "notifySwarmDone"
    | "digestQuiet"
    | "autoResume"
    | "outage"
  >
>;

export type OnboardingPatch = {
  /** Host settings (`faroSettings`). */
  settings: SettingsPatch;
  /** This device (`faroDevice`). */
  device: { language: Language };
  /** This device's attention store (`faroAttention`). */
  attention: { motion: "full" | "reduced" };
  /** The theme to switch to: a family and an appearance, or null to keep the current one. */
  theme: { family: string; appearance: Appearance } | null;
  /** The Home mode the launch opens on. */
  homeMode: "solo" | "project";
};

export function languagePatch(language: Language): { device: { language: Language }; settings: { pushLanguage: Language } } {
  return { device: { language }, settings: { pushLanguage: language } };
}

export function motionPatch(motion: MotionChoice): { motion: "full" | "reduced" } {
  return { motion: motion === "reduced" ? "reduced" : "full" };
}

/** Auto follows the system's colour scheme; anything else is what it says. */
export function resolveAppearance(appearance: Appearance, systemDark: boolean | null | undefined): "light" | "dark" {
  if (appearance === "auto") return systemDark ? "dark" : "light";
  return appearance;
}

/** A painting family and an appearance as the theme key to switch to. */
export function themePatch(
  families: ReadonlyArray<{ key: string; light: string; dark: string }>,
  family: string | null,
  appearance: Appearance,
  systemDark: boolean | null | undefined,
): string | null {
  const f = families.find((x) => x.key === family);
  if (!f) return null;
  return resolveAppearance(appearance, systemDark) === "dark" ? f.dark : f.light;
}

function attentionSettings(level: AttentionLevel): Pick<SettingsPatch, "quiet" | "notifyDone" | "notifyNeedsYou" | "notifySwarmDone"> {
  switch (level) {
    case "quiet":
      return { quiet: true, notifyDone: false, notifyNeedsYou: true, notifySwarmDone: false };
    case "needs-you":
      return { quiet: false, notifyDone: false, notifyNeedsYou: true, notifySwarmDone: true };
    case "everything":
    default:
      return { quiet: false, notifyDone: true, notifyNeedsYou: true, notifySwarmDone: true };
  }
}

/** Every choice of the draft as clean patches for each store, with `onboarded: true`. */
export function onboardingPatch(draft: OnboardingDraft): OnboardingPatch {
  const p = presetRoutingValues(draft.preset);
  const settings: SettingsPatch = {
    onboarded: true,
    chatCompact: draft.chatCompact,
    genUi: draft.genUi,
    ...languagePatch(draft.language).settings,
    routeStrategy: p.routeStrategy,
    routeReserve: p.routeReserve,
    routeOpencode: p.routeOpencode,
    routeSpend: draft.routeSpend,
    autoHandoff: p.autoHandoff,
    notifyPace: draft.burnGuard,
    autoRoute: true,
    autoChecks: draft.autoChecks,
    density: draft.density,
    approveForMe: draft.approval === "approve",
    ...attentionSettings(draft.attention),
    digestQuiet: draft.quietNights,
    autoResume: draft.watchdog,
    outage: draft.watchdog ? "retry" : "off",
  };
  // Only Neon carries its own pins and workhorses; the other presets leave the user's as they are.
  if (draft.preset === "neon") {
    if (p.routeWorkhorses) settings.routeWorkhorses = [...p.routeWorkhorses];
    if (p.routeOverrides) settings.routeOverrides = { ...p.routeOverrides };
  }
  return {
    settings,
    device: { language: draft.language },
    attention: motionPatch(draft.motion),
    theme: draft.themeFamily ? { family: draft.themeFamily, appearance: draft.appearance } : null,
    homeMode: draft.crew === "solo" ? "solo" : "project",
  };
}

// ── Cascade preview ───────────────────────────────────────────────────────────────────────────

/** A rung's price: "$0 Free", "$0.42/1M", or "Plan" for a subscription (no per-token price). */
export function rungPrice(usdPerM: number | null | undefined): string {
  if (usdPerM === 0) return "$0 Free";
  if (usdPerM == null || !Number.isFinite(usdPerM)) return "Plan";
  return `$${usdPerM.toFixed(2)}/1M`;
}

// ── Readiness ─────────────────────────────────────────────────────────────────────────────────

export type ReadyState = "ok" | "warn" | "off" | "unknown";
export type ReadyChip = { id: "providers" | "native" | "wasm" | "memory" | "commands"; label: string; state: ReadyState; detail: string };

export type DoctorLike = { area: string; ok: boolean; warn?: boolean; detail: string };
export type FleetLike = { providers: ReadonlyArray<{ enabled: boolean; status: string }> };

export const MEMORY_TARGET_MB = 200;
export const KEY_COMMANDS = ["/onboarding", "/doctor", "/swarm", "/council", "/mission"] as const;

const itemState = (i: DoctorLike): ReadyState => (i.ok ? (i.warn ? "warn" : "ok") : i.warn ? "warn" : "off");

/** The first megabyte figure in a line ("142 MB", "142.5MB RSS"), if any. */
export function megabytesIn(text: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*MB/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * The launch step's chips from the doctor's items and the fleet. Anything the doctor doesn't report
 * stays "unknown" rather than pretending to be fine.
 */
export function readinessSummary(input: { doctor?: ReadonlyArray<DoctorLike> | null; fleet?: FleetLike | null; memoryMb?: number | null }): { chips: ReadyChip[]; ready: boolean; issues: number } {
  const doctor = input.doctor ?? [];
  const find = (re: RegExp) => doctor.find((i) => re.test(i.area));
  const chips: ReadyChip[] = [];

  const usable = input.fleet ? input.fleet.providers.filter((p) => p.enabled && (p.status === "ready" || p.status === "loading")).length : null;
  const clis = find(/agent clis|provider/i);
  chips.push({
    id: "providers",
    label: "Providers",
    state: usable === null ? (clis ? itemState(clis) : "unknown") : usable > 0 ? "ok" : "off",
    detail: usable === null ? (clis?.detail ?? "Reading…") : `${usable} ready`,
  });

  const native = find(/native|sidecar|rust/i);
  chips.push({ id: "native", label: "Native Rust Sidecar", state: native ? itemState(native) : "unknown", detail: native?.detail ?? "Not reported" });

  const wasm = find(/wasm/i);
  chips.push({ id: "wasm", label: "WASM Core", state: wasm ? itemState(wasm) : "unknown", detail: wasm?.detail ?? "Not reported" });

  const memItem = find(/memory|rss|heap/i);
  const mb = input.memoryMb ?? (memItem ? megabytesIn(memItem.detail) : null);
  chips.push({
    id: "memory",
    label: "Memory Target",
    state: mb === null ? "unknown" : mb <= MEMORY_TARGET_MB ? "ok" : "warn",
    detail: mb === null ? `≤ ${MEMORY_TARGET_MB} MB` : `${Math.round(mb)} MB / ${MEMORY_TARGET_MB} MB`,
  });

  chips.push({ id: "commands", label: "Slash commands", state: "ok", detail: KEY_COMMANDS.join(" ") });

  const issues = chips.filter((c) => c.state === "off" || c.state === "warn").length;
  return { chips, ready: !chips.some((c) => c.state === "off"), issues };
}
