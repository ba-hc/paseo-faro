import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { Fold } from "../motion";
import { openFaro, openFaroSettings } from "../nav";
import { SANS, type Colors, type Hover } from "../tokens";
import { edge, micro, useEase, useReducedMotion } from "../ui";
import { PRESS_SCALE, specularTop } from "../ui/depth";
import { FeatureGlyph, type FeatureGlyphKind } from "../ui/glyphs";
import { HOME_GLASS, type Mode } from "./constants";
import { homeGlass } from "./Hero";

const WEB = Platform.OS === "web";

/**
 * What a capability does when pressed. Home's own modes and the contract change the composer in
 * place; the rest open a Faro screen (Mission Control, Inbox, Recall, Why) or Faro's settings.
 */
export type CapabilityAction =
  | "solo"
  | "project"
  | "hive"
  | "swarm"
  | "council"
  | "contract"
  | "routing"
  | "someday"
  | "mission"
  | "inbox"
  | "recall"
  | "why"
  | "settings"
  | "themes"
  | "capabilities";

export type Capability = { id: string; label: string; hint: string; icon: string; glyph?: FeatureGlyphKind; action: CapabilityAction };
export type CapabilityPillar = { id: "orchestrate" | "route" | "verify" | "explore"; title: string; icon: string; glyph?: FeatureGlyphKind; items: readonly Capability[] };

/**
 * Every Faro capability, in four pillars: how work runs, what it costs, how it's checked, what Faro
 * remembers and runs on. 1.25 adds the 3-layer orchestrator (one wake-up), the batch wait with its
 * Swimlane Gantt, Adversarial Interrogate, Blast Radius L1–L5 proof, E2E Verify Setup, the Native/WASM
 * engine and the 24/7 watchdog. `glyph` names a crisp vector FeatureGlyph drawn instead of `icon` on web.
 */
export const CAPABILITY_PILLARS: readonly CapabilityPillar[] = [
  {
    id: "orchestrate",
    title: "Orchestrate",
    icon: "Workflow",
    glyph: "orchestrate",
    items: [
      { id: "solo", label: "Single agent", hint: "One agent, no subagents.", icon: "User", action: "solo" },
      { id: "orchestrator", label: "Orchestrator", hint: "A lead plans, cheap models build.", icon: "Workflow", action: "project" },
      { id: "three-layer", label: "3-layer orchestrator", hint: "Sub-leads run whole jobs: 1 wake-up.", icon: "Network", glyph: "orchestrate", action: "project" },
      { id: "swimlane", label: "Batch wait & Swimlane", hint: "Wait on many agents, see the Gantt.", icon: "ChartGantt", glyph: "swimlane", action: "mission" },
      { id: "swarm", label: "Swarm (DAG)", hint: "Parts built at once, then merged.", icon: "Hexagon", action: "hive" },
      { id: "arena", label: "Arena", hint: "Models race, one worktree each.", icon: "Scale", action: "swarm" },
      { id: "council", label: "Council", hint: "Models debate, a chair decides.", icon: "Users", action: "council" },
      { id: "contract", label: "Mission contract", hint: "Agree on scope and budget first.", icon: "Handshake", action: "contract" },
    ],
  },
  {
    id: "route",
    title: "Route & Save",
    icon: "Route",
    glyph: "router",
    items: [
      { id: "router", label: "Auto model router", hint: "The right model for each task.", icon: "Route", glyph: "router", action: "routing" },
      { id: "cascade", label: "3-rung cascade", hint: "Quality/price: fast first, frontier last.", icon: "Layers", action: "routing" },
      { id: "session-guard", label: "5-hour session guard", hint: "Paces work to your 5-hour quota.", icon: "Timer", action: "routing" },
      { id: "simulator", label: "Routing simulator", hint: "Preview picks before you save.", icon: "Gauge", action: "routing" },
      { id: "someday", label: "Someday queue", hint: "Runs when quota is spare.", icon: "CalendarClock", action: "someday" },
    ],
  },
  {
    id: "verify",
    title: "Verify & Guard",
    icon: "ShieldCheck",
    glyph: "blast",
    items: [
      { id: "interrogate", label: "Adversarial interrogate", hint: "Two vendors try to break the diff.", icon: "ScanSearch", glyph: "interrogate", action: "mission" },
      { id: "blast-radius", label: "Blast radius L1–L5", hint: "Boundaries touched, proof per level.", icon: "ShieldCheck", glyph: "blast", action: "mission" },
      { id: "verify-setup", label: "E2E verify setup", hint: "Launch, drive, evidence: verify.md.", icon: "MonitorCheck", glyph: "verify", action: "mission" },
      { id: "checks", label: "Auto checks track", hint: "Tests gate every change.", icon: "ListChecks", action: "settings" },
      { id: "review", label: "Cross-vendor review", hint: "Another lab reviews the diff.", icon: "GitCompareArrows", action: "settings" },
      { id: "proofs", label: "Proof lab", hint: "Evidence for every claim.", icon: "FlaskConical", action: "mission" },
      { id: "rewind", label: "Rewind checkpoints", hint: "Step back to any turn.", icon: "RotateCcw", action: "mission" },
      { id: "rule-of-two", label: "Rule of Two guard", hint: "Risky actions need a second yes.", icon: "ShieldAlert", action: "settings" },
    ],
  },
  {
    id: "explore",
    title: "Explore & Memory",
    icon: "Compass",
    items: [
      { id: "recall", label: "Recall memory", hint: "Search everything agents did.", icon: "History", action: "recall" },
      { id: "why", label: "Why line provenance", hint: "Which agent wrote this line.", icon: "GitCommitHorizontal", action: "why" },
      { id: "capsule", label: "Context capsule", hint: "Hand a task over, context intact.", icon: "Package", action: "mission" },
      { id: "native", label: "Native/WASM engine", hint: "Rust core for diffs and token math.", icon: "Cpu", action: "settings" },
      { id: "watchdog", label: "24/7 watchdog", hint: "Revives stalled runs, day and night.", icon: "Activity", action: "mission" },
      { id: "themes", label: "Themes & Glass", hint: "Paintings, palettes, Liquid Glass.", icon: "Images", action: "themes" },
    ],
  },
];

/** The dock's quick pills, in order; the last one opens the sheet above. */
export const DOCK_ITEMS: ReadonlyArray<{ id: string; label: string; icon: string; action: CapabilityAction }> = [
  { id: "mission", label: "Mission Control", icon: "LayoutGrid", action: "mission" },
  { id: "inbox", label: "Inbox", icon: "Inbox", action: "inbox" },
  { id: "recall", label: "Recall", icon: "History", action: "recall" },
  { id: "why", label: "Why", icon: "GitCommitHorizontal", action: "why" },
  { id: "routing", label: "Routing", icon: "SlidersHorizontal", action: "routing" },
  { id: "capabilities", label: "Capabilities", icon: "Sparkles", action: "capabilities" },
];

/** The actions Home handles itself (a mode, the contract); everything else is a screen to open. */
export const HOME_ACTIONS: ReadonlySet<CapabilityAction> = new Set(["solo", "project", "hive", "swarm", "council", "contract"]);

/** Recall and Why are Faro screens (main.tsx) that nav.ts's `openFaro` doesn't name in its type. */
const openScreen = openFaro as unknown as (screenId: string, params?: Record<string, string>) => void;

/** Opens the screen behind a navigating action; false for the ones Home handles in place. */
export function openCapability(action: CapabilityAction): boolean {
  switch (action) {
    case "mission":
      openFaro("mission");
      return true;
    case "inbox":
      openFaro("inbox");
      return true;
    case "someday":
      openFaro("mission", { someday: "1", n: String(Date.now()) });
      return true;
    case "recall":
      openScreen("recall", { n: String(Date.now()) });
      return true;
    case "why":
      openScreen("why", { n: String(Date.now()) });
      return true;
    case "routing":
    case "settings":
    case "themes":
      openFaroSettings();
      return true;
    default:
      return false;
  }
}

// ── Dock ──────────────────────────────────────────────────────────────────────────────────────

/** One glass pill: an icon and a short label, lifting a hair under the pointer, giving under a press. */
function DockPill({
  light,
  label,
  icon,
  dot,
  expanded,
  testID,
  onPress,
}: {
  light: boolean;
  label: string;
  icon: string;
  dot?: string | null;
  expanded?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const reduce = useReducedMotion();
  const ease = useEase("opacity, transform, background-color", 180);
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const on = expanded === true;
  const tactile = useMemo(() => micro({ press: true }), []);
  return (
    <Pressable
      ref={tactile as never}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      aria-expanded={expanded}
      onPress={onPress}
      hitSlop={6}
      style={(st) => {
        const hovered = (st as Hover).hovered;
        const pressed = (st as Hover).pressed;
        const lift = reduce ? 0 : hovered && !pressed ? -1 : 0;
        // Web takes the press from `[data-faro-press]` (scale 0.985 on the spring); native keeps it here.
        const scale = reduce || WEB ? 1 : pressed ? PRESS_SCALE : 1;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            height: 28,
            paddingHorizontal: 10,
            borderRadius: 999,
            ...homeGlass(light, on || hovered ? 0.9 : 0.56, 16, 1.4, specularTop(light)),
            opacity: on || hovered ? 1 : 0.88,
            transform: [{ translateY: lift }, { scale }],
          } as ViewStyle,
          ease,
        ];
      }}
    >
      <Icon name={icon} size={12} color={g.ink} />
      <Text numberOfLines={1} style={{ color: g.ink, fontSize: 12, fontWeight: "500", letterSpacing: -0.05, fontFamily: SANS }}>
        {label}
      </Text>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot, marginLeft: -1 }} /> : null}
    </Pressable>
  );
}

/** One capability in the sheet: icon, name, a one-line hint. A 44 px target on every platform. */
function CapabilityRow({ c, light, item, order, onPress }: { c: Colors; light: boolean; item: Capability; order: number; onPress: () => void }) {
  const t = useT();
  // Rows settle in turn (faro-rise, 6px), 24 ms apart and never more than ~a third of a second in all.
  const rise = useMemo(() => micro({ press: true, rise: true, delayMs: Math.min(order, 14) * 24 }), [order]);
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const ease = useEase("background-color", 160);
  const label = t(item.label);
  const hint = t(item.hint);
  return (
    <Pressable
      ref={rise as never}
      testID={`faro-capability-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${hint}`}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          minHeight: 44,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 10,
          backgroundColor: (st as Hover).hovered || (st as Hover).pressed ? g.hover : "transparent",
        } as ViewStyle,
        ease,
      ]}
    >
      <View style={{ width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center", ...homeGlass(light, 1, 12, 1.4, specularTop(light)) }}>
        {item.glyph && WEB ? <FeatureGlyph kind={item.glyph} size={14} color={c.accent} /> : <Icon name={item.icon} size={13} color={c.accent} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: g.ink, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.05, fontFamily: SANS }}>
          {label}
        </Text>
        <Text numberOfLines={1} style={{ color: g.ink2, fontSize: 11.5, lineHeight: 15, fontFamily: SANS }}>
          {hint}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * Home's whisper-quiet capability dock: Mission Control, Inbox, Recall, Why and Routing one tap
 * away, and Capabilities, which folds open a Bento glass sheet of everything Faro does in four
 * pillars. The sheet is closed until asked for, so Home stays one composer and one line.
 */
export function CapabilityDock({
  c,
  light,
  narrow,
  needsCount,
  open,
  onToggle,
  onAction,
}: {
  c: Colors;
  light: boolean;
  narrow: boolean;
  needsCount: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Home's own actions (a mode, the contract); the rest open their screen here. */
  onAction: (action: CapabilityAction) => void;
}) {
  const t = useT();
  const g = light ? HOME_GLASS.light : HOME_GLASS.dark;
  const pillarLift = useMemo(() => micro({ lift: true }), []);
  const run = (action: CapabilityAction) => {
    if (action === "capabilities") {
      onToggle(!open);
      return;
    }
    if (HOME_ACTIONS.has(action)) {
      onToggle(false);
      onAction(action);
      return;
    }
    openCapability(action);
  };
  return (
    <View style={{ alignItems: "center", marginTop: narrow ? 10 : 12 }}>
      <View testID="faro-capability-dock" accessibilityRole="toolbar" accessibilityLabel={t("Capabilities")} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6, maxWidth: "100%" }}>
        {DOCK_ITEMS.map((d) => (
          <DockPill
            key={d.id}
            testID={`faro-dock-${d.id}`}
            light={light}
            label={t(d.label)}
            icon={d.icon}
            dot={d.id === "inbox" && needsCount > 0 ? c.statusWarning || c.accent : null}
            expanded={d.action === "capabilities" ? open : undefined}
            onPress={() => run(d.action)}
          />
        ))}
      </View>
      <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
        <Fold open={open} gap={10}>
          <View
            testID="faro-capabilities-sheet"
            accessibilityLabel={t("Everything Faro can do")}
            style={{ borderRadius: 16, padding: 12, gap: 10, ...homeGlass(light, 0.82, 24, 1.6, specularTop(light)) } as ViewStyle}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {CAPABILITY_PILLARS.map((p, pi) => (
                <View
                  key={p.id}
                  ref={pillarLift as never}
                  testID={`faro-pillar-${p.id}`}
                  style={{
                    flexGrow: 1,
                    flexBasis: narrow ? "100%" : "45%",
                    minWidth: narrow ? 0 : 240,
                    padding: 6,
                    borderRadius: 12,
                    ...edge(`inset 0 0 0 0.5px ${g.line}`),
                  } as ViewStyle}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 22, paddingHorizontal: 8, marginBottom: 2 }}>
                    {p.glyph && WEB ? <FeatureGlyph kind={p.glyph} size={12} color={g.ink2} /> : <Icon name={p.icon} size={12} color={g.ink2} />}
                    <Text accessibilityRole="header" numberOfLines={1} style={{ color: g.ink2, fontSize: 11, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", fontFamily: SANS }}>
                      {t(p.title)}
                    </Text>
                  </View>
                  {p.items.map((item, i) => (
                    <CapabilityRow key={item.id} c={c} light={light} item={item} order={pi * 2 + i} onPress={() => run(item.action)} />
                  ))}
                </View>
              ))}
            </View>
          </View>
        </Fold>
      </View>
    </View>
  );
}
