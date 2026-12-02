import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  useWorkspaces,
  type PluginSidebarItemProps,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, LayoutAnimation, Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { autoSweep, faroDevice, faroSettings, readScenery, readWallpaper, reportPresence, routeTask, wallpaperKey, type RoutePickOut } from "../shared/contracts";
import { MONO, R, SANS, agentBucket, alpha, byActivity, hairline, isLight, isListed, isStepped, markFor, neutral, workspaceBucket, workspaceUnread, type Colors, type Hover } from "./tokens";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { DRIFT_LABEL, readDrift } from "../shared/contract";
import { openCount, readSet } from "../shared/contract-ask";
import { SoftBadge } from "./contract-ask";
import { readFailed, readSnooze, readWaiting } from "../shared/waiting";
import { Enter, PixelLoader, Segmented, StatusSquare, edge, morph, morphMark, useArm, useEase, useFlip, useLiteEffects, useNow, useReducedMotion } from "./ui";
import { FleetDock } from "./fleet";
import {
  TIME_SECTIONS,
  bootDelay,
  bubbledPress,
  cutRows,
  inTimeOrder,
  lastActive,
  monogram,
  nextInList,
  rowBucket,
  rowGlyph,
  rowLines,
  rowMeta,
  rowPreview,
  rowSince,
  rowTitle,
  shortAge,
  showsRow,
  timeSection,
  type Age,
  type RowGlyph,
  type RowMeta,
  type ShowFilter,
} from "./logic";
import { quickStart, type ProjectTarget, type QuickWhere } from "./launch";
import { useT, type Translate } from "./i18n";
import { fuzzy, splitByRanges, type Matcher, type Range } from "./fuzzy";
import { ChimeWatcher } from "./chime";
import { AttentionWatcher } from "./notice";
import { openFaro, openHomeOnProject, setCardsEnabled, setRefOpener, setThisHost, useCoarsePointer, useThisHost } from "./nav";
import { BOOT_IN_MS, SIDE_MARK, ensureMotionCss, activeFaroTheme, applyAtmosphere, applyChrome, applySideChrome, applyScenery, narrowSideOnce, stickyHead, rememberIntro, rememberedIntro, setAppQueryClient, setTitleBadge, syncLook, watchBusy, watchPresence } from "./web";
import { useStageHeld } from "./stage";
import { FaroIntro } from "./intro";
import { useQueryClient } from "@tanstack/react-query";
import { useInbox } from "./inbox";
import { levelRank } from "../shared/interrupt";
import { Chevron, Collapse, useTooltip } from "./motion";
import { usePendingArchives } from "./pending";
import { EmptyState, FaroLogo, VendorMark } from "./art";
import { Braille } from "./braille";
import { Popover } from "./popover";
import { faroAttention } from "../shared/attention";
import { isSettled } from "./attention";
import { StateGlyph, glyphFor, useMotionLook } from "./glyphs";
import type { MotionLook } from "./glyph-state";
import { setHere } from "./here";
import { LEAVE_MS, RELEASE_MS, holdView, holdsNow, shapeOf } from "./hold-list";
import { PeekOverlay, useNudge, usePeeks, type PeekApi, type PeekTarget } from "./peek";
import { peekKind } from "./peek-state";
import { usePulse } from "./pulse";
import { isRovingKey, rovingMove, tabStop, type RovingKey } from "./roving";
import { mmss, stallOf } from "./stall";
import { readOutage } from "../shared/turns";
import { outageText } from "./outage";
import { useDensityFeed } from "./density";
import { NewThreadRow, SideBrand, SideFoot, useSideChrome } from "./sidechrome";

const WEB = Platform.OS === "web";
const byRecency = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => lastActive(b).localeCompare(lastActive(a));
const PROJECT_LIMIT = 5;
/** This week and Earlier can run long: the first few, then "n older". */
const TIME_LIMIT = 8;

// ── Header items: Home and Mission Control ───────────────────────────────────────────────────

/**
 * "Home" in the sidebar. It stays mounted while the app is open, so it also owns the
 * background effects: the painting under glass, chat styling, grain and the auto-archive sweep.
 */
export function HomeItem({ currentScreen, openScreen, theme, host }: PluginSidebarItemProps) {
  const t = useT();
  useEffect(() => setThisHost(host.id), [host.id]);
  const queryClient = useAppQueryClient();
  useEffect(() => setAppQueryClient(queryClient), [queryClient]);
  const sweep = useRpc(autoSweep);
  const fetchScenery = useRpc(readScenery);
  const fetchCustom = useRpc(readWallpaper);
  const fingerprint = useRpc(wallpaperKey);
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? settings.values : null;
  const revision = settings.status === "ready" ? settings.revision : null;
  const polish = values?.chromePolish ?? true;
  const backdrop = values?.backdrop ?? "dots";
  const glass = values?.glass ?? "medium";
  const grain = values?.grain ?? true;
  const dim = values?.dim ?? 0.08;
  const fineScreen = values?.fineScreen ?? true;
  const effects = values?.effects ?? "auto";
  const lite = useLiteEffects(effects);
  // Dots and Painting both start from the painting; Colour fields and Plain need none.
  const pictured = backdrop === "dots" || backdrop === "painting";
  const cards = values?.chatCards ?? true;
  // Timeline transformers read this synchronously; set it after render, not during it.
  useEffect(() => setCardsEnabled(cards), [cards]);

  const faroTheme = activeFaroTheme(theme.colors.surface0);
  syncLook(theme.colors);
  const [customKey, setCustomKey] = useState<string | null | undefined>(undefined);
  const [image, setImage] = useState<string | null>(null);

  useEffect(() => {
    void sweep({}).catch(() => undefined);
  }, [sweep]);

  // Where you are decides how a notice reaches you: focused here, busy typing or reviewing, or
  // away (the phone). The daemon hears it from every open window; a phone never reports, so a
  // daemon nobody's watching counts you as away.
  const presence = useRpc(reportPresence);
  useEffect(() => {
    const client = `w-${Math.random().toString(36).slice(2, 10)}`;
    let focused = false;
    let busy = false;
    let started = false;
    const send = () => void presence({ client, focused, busy }).catch(() => undefined);
    const stopFocus = watchPresence((f) => {
      focused = f;
      started = true;
      send();
    });
    const stopBusy = watchBusy((b) => {
      if (b === busy) return;
      busy = b;
      if (started) send();
    });
    return () => {
      stopFocus();
      stopBusy();
    };
  }, [presence]);

  // 1.12: the old default backdrop (the painting) becomes the new one (the painting as dots), once.
  // A backdrop you picked yourself (fields, plain) stays.
  useEffect(() => {
    if (settings.status !== "ready" || settings.values.lookVersion >= 2) return;
    const v = settings.values;
    void settings.save({ ...v, backdrop: v.backdrop === "painting" ? "dots" : v.backdrop, lookVersion: 2 }, settings.revision).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.status, revision]);

  // The digest keeps quiet at night in the user's zone, so the first device that opens Faro tells it.
  useEffect(() => {
    if (settings.status !== "ready" || settings.values.timeZone) return;
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return;
    }
    if (zone) void settings.save({ ...settings.values, timeZone: zone }, settings.revision).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.status, revision]);

  // A custom image from settings replaces the theme's painting. Only polled while one can show:
  // a painting backdrop (dots or the painting) is on and a custom path is set.
  const wantsCustom = pictured && !!values?.wallpaperPath?.trim();
  useEffect(() => {
    if (revision === null) return;
    if (!wantsCustom) {
      setCustomKey(null);
      return;
    }
    let cancelled = false;
    const check = () =>
      fingerprint({})
        .then((r) => !cancelled && setCustomKey(r.key))
        .catch(() => undefined);
    void check();
    const timer = setInterval(check, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [revision, fingerprint, wantsCustom]);

  useEffect(() => {
    if (!pictured) {
      setImage(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const load = (): Promise<string | null> =>
      customKey
        ? fetchCustom({}).then((r) => r.dataUrl)
        : faroTheme?.scenery
          ? fetchScenery({ key: faroTheme.scenery }).then((r) => r.dataUrl)
          : Promise.resolve(null);
    // The daemon may be restarting the plugin (a reload, an update): try again a few times before
    // settling on no painting, so the backdrop doesn't stay off until the next theme change.
    const run = () =>
      load()
        .then((url) => !cancelled && setImage(url))
        .catch(() => {
          if (cancelled) return;
          const wait = PAINTING_RETRY_MS[tries++];
          if (wait === undefined) setImage(null);
          else timer = setTimeout(run, wait);
        });
    run();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pictured, customKey, faroTheme?.scenery, fetchCustom, fetchScenery]);

  // Glass over a backdrop: the painting (as dots or as it is) once it loaded, or the colour fields.
  // Plain keeps the theme's own solid surfaces, the panes floating on a shade of them.
  const glassy = backdrop === "fields" || (pictured && !!image);
  const light = faroTheme ? faroTheme.appearance === "light" : isLight(theme.colors.surface0);

  useEffect(() => {
    applyChrome(polish ? theme.colors : null, glassy, lite);
  }, [polish, theme.colors, glassy, lite]);

  useEffect(() => {
    if (!glassy) {
      applyScenery(null);
      return;
    }
    const canvas = backdrop === "fields" ? (light ? "#F3EFE9" : "#0D0D12") : (faroTheme?.colors.background ?? theme.colors.surface0);
    // Your own image is shown as it is; a theme painting made for the other appearance gets its veil.
    applyScenery({ image: backdrop === "fields" ? null : image, canvas, light, level: glass, shade: customKey ? null : (faroTheme?.shade ?? null), lite });
  }, [glassy, backdrop, image, faroTheme, glass, light, theme.colors.surface0, customKey, lite]);

  const accent = theme.colors.accent;
  const surface = theme.colors.surface0;
  useEffect(() => {
    if (!glassy) {
      applyAtmosphere(null);
      return;
    }
    const art = faroTheme?.atmosphere ?? null;
    applyAtmosphere({
      kind: backdrop === "fields" ? "fields" : backdrop === "dots" ? "dots" : "painting",
      light,
      swatch: faroTheme?.swatch ?? [surface, accent, accent],
      dim,
      fineScreen,
      grain,
      lite,
      dither: art?.dither ?? null,
      scanlines: !!art?.scanlines,
      image: backdrop === "dots" ? image : null,
      accent,
    });
  }, [glassy, backdrop, image, faroTheme, light, dim, fineScreen, grain, lite, accent, surface]);

  // The intro decides in its first frame, before the settings arrive: the value last seen.
  const introSetting = values ? (values.intro ?? true) : null;
  useEffect(() => {
    if (introSetting !== null) rememberIntro(introSetting);
  }, [introSetting]);
  const introOn = introSetting ?? rememberedIntro() ?? false;

  // The transcript density (Everything / Hide passing steps / Zen) applies from launch, not first composer.
  useDensityFeed();

  // The logo's lamp pulses while any agent works.
  const working = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" });
  const busy = working.length > 0;

  // Home's row is always mounted, so it also carries the chime, the in-app notices and the intro.
  return (
    <>
      <ChimeWatcher />
      <AttentionWatcher />
      <FaroIntro c={theme.colors} enabled={introOn} />
      <BusyContext.Provider value={busy}>
        <SidebarRow icon={HomeLogo} label={t("Home")} active={currentScreen?.screenId === "home"} onPress={() => openScreen({ screenId: "home" })} />
      </BusyContext.Provider>
    </>
  );
}

const BusyContext = createContext(false);

/** Home's icon: the Faro logo, its lamp pulsing while agents work. */
function HomeLogo({ size }: { size: number; color: string }) {
  const busy = useContext(BusyContext);
  return <FaroLogo size={size + 2} busy={busy} />;
}

/** The app's query client where there is one (the app provides it; a test renderer may not). */
function useAppQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

/** Waits before asking for the painting again after a failed read. */
const PAINTING_RETRY_MS = [1_500, 4_000, 10_000, 30_000];

/** Light effects (Settings → Appearance) hold looping motion still: the spinners stop turning. */
function useLite(): boolean {
  const settings = useSettings(faroSettings);
  const effects = settings.status === "ready" ? settings.values.effects : "auto";
  return useLiteEffects(effects);
}

/**
 * What needs you, by workspace: Paseo's own "needs" state, plus workspaces whose agent ended its
 * turn on a question. The sidebar's "Needs you", the tab title and Home's chip all count this.
 * `snoozed` holds the workspaces whose waits are all snoozed: the sidebar's "Snoozed".
 */
export function useNeedsYou(): {
  refs: readonly WorkspaceRef[];
  waiting: (ws: PluginWorkspaceSnapshot) => boolean;
  snoozed: ReadonlySet<string>;
} {
  const askingGroups = useAgents({ where: (a) => isListed(a) && !a.parentAgent && waitsOnAnswer(a), groupBy: (a) => a.workspace.key });
  const asking = useMemo(() => new Set(askingGroups.map((g) => g.key)), [askingGroups]);
  // A workspace whose agents were all just archived in Mission Control (Undo still open) stops
  // counting now, not when the archive lands five seconds later.
  const pendingIds = usePendingArchives();
  const leadGroups = useAgents({ where: (a) => isListed(a) && !a.parentAgent, groupBy: (a) => a.workspace.key });
  const archiving = useMemo(
    () => (pendingIds.size ? new Set(leadGroups.filter((g) => g.items.length > 0 && g.items.every((ref) => pendingIds.has(ref.id))).map((g) => g.key)) : null),
    [pendingIds, leadGroups],
  );
  // Snoozed threads wait under "Coming up"; one just answered waits out its Undo. A workspace whose
  // waiting threads are all one or the other doesn't need you now.
  const needGroups = useAgents({
    where: (a) => isListed(a) && !a.parentAgent && (agentBucket(a) === "needs" || waitsOnAnswer(a)),
    groupBy: (a) => `${a.workspace.key}\u0000${readSnooze(a.metadata) ? "z" : isSettled(a) ? "i" : "o"}`,
  });
  const { resting, snoozed } = useMemo(() => {
    const open = new Set<string>();
    const rest = new Set<string>();
    const dozing = new Set<string>();
    for (const g of needGroups) {
      const cut = g.key.lastIndexOf("\u0000");
      const ws = g.key.slice(0, cut);
      const tag = g.key.slice(cut + 1);
      const asleep = tag === "z";
      // Settled or ignored: it waits on nothing new, so it rests in the list, not under Snoozed.
      const live = tag === "o" && g.items.some((ref) => !pendingIds.has(ref.id));
      if (asleep) dozing.add(ws);
      if (live) open.add(ws);
      else rest.add(ws);
    }
    for (const ws of open) {
      rest.delete(ws);
      dozing.delete(ws);
    }
    return { resting: rest, snoozed: dozing as ReadonlySet<string> };
  }, [needGroups, pendingIds]);
  const hiddenNow = (key: string) => !!archiving?.has(key) || resting.has(key);
  const waiting = (ws: PluginWorkspaceSnapshot) => !hiddenNow(ws.ref.key) && (workspaceBucket(ws) === "needs" || asking.has(ws.ref.key));
  const all = useWorkspaces({ where: (ws) => !ws.background && (workspaceBucket(ws) === "needs" || asking.has(ws.ref.key)), orderBy: byRecency });
  const refs = useMemo(() => (archiving || resting.size ? all.filter((ref) => !hiddenNow(ref.key)) : all), [all, archiving, resting]);
  return { refs, waiting, snoozed };
}

/** "Inbox" in the sidebar: how many need you (red when one is urgent), and a moon while Quiet is on. */
export function InboxItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const t = useT();
  const { open } = useInbox();
  const settings = useSettings(faroSettings);
  const quiet = settings.status === "ready" && settings.values.quiet;
  const count = open.length;
  const loud = open.some((i) => levelRank(i.level) >= 2);
  useEffect(() => setTitleBadge(count), [count]);
  const screen = currentScreen?.screenId ?? null;
  useEffect(() => setHere({ screen }), [screen]);
  const c = theme.colors;
  return (
    <SidebarRow
      icon="Inbox"
      label={t("Inbox")}
      active={currentScreen?.screenId === "inbox"}
      onPress={() => openScreen({ screenId: "inbox" })}
      trailing={
        count > 0 || quiet ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 10 }}>
            {quiet ? <Icon name="Moon" size={12} color={c.foregroundMuted} /> : null}
            {count > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusSquare color={loud ? c.statusDanger : c.statusWarning} size={6} />
                <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: MONO }}>{count}</Text>
              </View>
            ) : null}
          </View>
        ) : undefined
      }
    />
  );
}

/**
 * "Mission Control": a spinner while agents work, and the amber square when a card on its board
 * waits on you, so the board is worth a look without opening it.
 */
export function MissionItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const t = useT();
  const liteEffectsOn = useLite();
  const looping = useMotionLook().loops;
  const lite = liteEffectsOn || !looping;
  const screen = currentScreen?.screenId ?? null;
  useEffect(() => setHere({ screen }), [screen]);
  const running = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length;
  // A snoozed card rests in its lane; only one still waiting lights the square.
  const waits = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "needs" && !readSnooze(a.metadata) }).length > 0;
  const c = theme.colors;
  return (
    <SidebarRow
      icon="LayoutGrid"
      label={t("Mission Control")}
      active={currentScreen?.screenId === "mission"}
      onPress={() => openScreen({ screenId: "mission" })}
      trailing={
        running > 0 || waits ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingRight: 10 }}>
            {running > 0 ? <Braille color={c.accent} size={11} still={lite} /> : null}
            {waits ? <StatusSquare color={c.statusWarning} size={6} /> : null}
          </View>
        ) : undefined
      }
    />
  );
}

// ── Buttons inside pressable rows ─────────────────────────────────────────────────────────────

/**
 * When a button inside a row or a group header was last pressed. The row's own press that comes
 * with that same click is ignored, so "+" never also folds its project and Pin never also opens
 * the thread, whether or not the platform lets the press bubble. It is ignored once and only
 * within the same click: the next click is yours, even on the row just below.
 */
let innerPressAt = 0;
type PressEvent = { stopPropagation?: () => void } | undefined;
function inner(fn: () => void) {
  return (e?: PressEvent) => {
    e?.stopPropagation?.();
    innerPressAt = Date.now();
    fn();
  };
}
function outer(fn: () => void) {
  return () => {
    const bubbled = bubbledPress(Date.now(), innerPressAt);
    innerPressAt = 0;
    if (bubbled) return;
    fn();
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The prototype's corners (10 a row, 8 a header, 7 a small line), or the theme's own control
 * radius when Pixel steps every corner down.
 */
const corner = (px: number) => (isStepped() ? Math.min(px, R.control) : px);

/** The quietest ink: times, counts, carets and the project on a row's meta line. */
const faint = (c: Colors) => alpha(c.foreground, isLight(c.surface0) ? 0.56 : 0.46);

/** A small icon button for a row or a header, with a tooltip. */
function RowButton({
  c,
  icon,
  label,
  onPress,
  tone,
  ink,
  shortcut,
  size = 22,
  busy = false,
  dim = false,
  disabled = false,
}: {
  c: Colors;
  icon: string;
  label: string;
  onPress: () => void;
  /** A colour for the icon and a soft fill of it behind: armed, or on. */
  tone?: string;
  /** The icon's colour when there is no tone. */
  ink?: string;
  shortcut?: string;
  size?: number;
  busy?: boolean;
  dim?: boolean;
  disabled?: boolean;
}) {
  const tip = useTooltip(c, label, shortcut);
  const ease = useEase("background-color, opacity", 120);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={4}
      disabled={busy || disabled}
      onPress={inner(onPress)}
      style={(s) => [
        {
          width: size,
          height: size,
          borderRadius: R.badge,
          alignItems: "center" as const,
          justifyContent: "center" as const,
          opacity: disabled ? 0.35 : dim && !(s as Hover).hovered ? 0.45 : 1,
          backgroundColor: tone ? alpha(tone, 0.14) : (s as Hover).hovered && !disabled ? alpha(c.foreground, 0.1) : "transparent",
        },
        ease,
      ]}
    >
      {busy ? <PixelLoader color={c.foregroundMuted} size={1.5} /> : <Icon name={icon} size={size >= 24 ? 14 : 13} color={tone ?? ink ?? c.foreground} />}
    </Pressable>
  );
}

/**
 * A project's mark: its initial on the project's own colour, a small flat squircle like an app's
 * icon in a Finder sidebar. The same colour on every device.
 */
function Monogram({ name, size = 16 }: { name: string; size?: number }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size <= 16 ? R.mark : isStepped() ? R.badge : Math.round(size * 0.28),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        ...(m.ring ? edge(`inset 0 0 0 0.5px ${m.ring}`) : null),
      }}
    >
      <Text style={{ color: m.fg, fontSize: Math.round(size * 0.6 * 2) / 2, lineHeight: size, fontWeight: "700", fontFamily: SANS }}>{monogram(name).charAt(0)}</Text>
    </View>
  );
}

// ── Boot: the list slides in once ─────────────────────────────────────────────────────────────

/** How long a row takes to slide in, and how long after the list first fills rows still do. */
const BOOT_MS = BOOT_IN_MS;
const BOOT_WINDOW_MS = 900;
/** The list slid in once this session; switching views and back doesn't replay it. */
let booted = false;

/**
 * True from the first render that has rows until the boot window closes, once per session. Rows
 * that mount inside the window slide in; any later row (a new thread) appears as usual.
 */
function useBoot(ready: boolean): boolean {
  const [on, setOn] = useState(() => !booted);
  useEffect(() => {
    if (!on || !ready) return;
    booted = true;
    const id = setTimeout(() => setOn(false), BOOT_WINDOW_MS);
    return () => clearTimeout(id);
  }, [on, ready]);
  return on && ready;
}

/** Each header's and row's place in the list while it boots (null after): the stagger's order. */
const BootContext = createContext<ReadonlyMap<string, number> | null>(null);

type BootNode = {
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  addEventListener?: (type: "animationend", fn: (e: { target: unknown }) => void) => void;
  style?: { setProperty?: (k: string, v: string) => void };
};

/**
 * Web: a ref that slides a row in with a CSS animation (web.ts, `faro-boot`) after `delay`: no
 * React state, no frame callbacks, nothing per row once it is in. The mark comes off when it ends.
 */
function bootRef(delay: number): (node: unknown) => void {
  let done = false;
  return (node) => {
    const el = node as BootNode | null;
    if (!el?.setAttribute || done) return;
    done = true;
    ensureMotionCss();
    el.style?.setProperty?.("--faro-delay", `${delay}ms`);
    el.setAttribute("data-faro-boot", "");
    const off = () => el.removeAttribute("data-faro-boot");
    el.addEventListener?.("animationend", (e) => {
      if (e.target === el) off();
    });
    // A row that never painted (scrolled away, hidden) loses the mark too.
    setTimeout(off, delay + BOOT_MS + 400);
  };
}

/**
 * Slides its child in from 10px left, 26ms after the one above it, the first time the list shows.
 * Decided once when it mounts, so a row never replays it. Web runs it as a CSS animation (the
 * compositor's work); phones on the native driver. Still with reduced motion.
 */
function BootIn({ id, children }: { id: string | null; children: ReactNode }) {
  const order = useContext(BootContext);
  const reduce = useReducedMotion();
  const [delay] = useState(() => (reduce || !order || id === null ? null : bootDelay(order.get(id) ?? -1)));
  const v = useRef(new Animated.Value(delay === null ? 1 : 0)).current;
  const webRef = useMemo(() => (WEB && delay !== null ? bootRef(delay) : undefined), [delay]);
  useEffect(() => {
    if (delay === null || WEB) return;
    const anim = Animated.timing(v, { toValue: 1, duration: BOOT_MS, delay, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [delay, v]);
  if (id === null) return <>{children}</>;
  if (!WEB) {
    return (
      <Animated.View style={delay === null ? undefined : { opacity: v, transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }] }}>{children}</Animated.View>
    );
  }
  return <View ref={webRef as never}>{children}</View>;
}

/** Rows that change places glide there on phones (web has no layout animation without measuring). */
const REORDER = LayoutAnimation.create(320, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity);

// ── Sidebar view: the thread list ─────────────────────────────────────────────────────────────

type Fills = { selected: string; hover: string };

/** The prototype's neutral washes: the open thread a shade deeper than a hovered one. */
function fillsFor(c: Colors): Fills {
  const n = neutral(isLight(c.surface0));
  return { selected: n.sel, hover: n.hover };
}

/** What a row shows from its workspace's latest top-level agent. */
type Lead = {
  id: string | null;
  title: string | null;
  reason: string | null;
  asks: boolean;
  /** Who made the model, for the mark a resting row leads with. */
  provider: string | null;
  model: string | null;
  /** The two-line preview, when previews are on. */
  preview: string | null;
  /** When a snoozed lead wakes, for a timed snooze. */
  wakeAt: string | null;
  /** Shells and monitors it left running: a turn waiting on them isn't stuck. */
  bg: number;
  /** When its last activity was, for "it just finished". */
  lastAt: string | null;
  /** Questions it asked and goes on with the defaults meanwhile (contract-ask), and whether it waits on them. */
  soft: number;
  softWaits: boolean;
};
const NO_LEAD: Lead = { id: null, title: null, reason: null, asks: false, provider: null, model: null, preview: null, wakeAt: null, bg: 0, lastAt: null, soft: 0, softWaits: false };
const sameLead = (a: Lead | null, b: Lead | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.title === b.title &&
    a.reason === b.reason &&
    a.asks === b.asks &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.preview === b.preview &&
    a.wakeAt === b.wakeAt &&
    a.bg === b.bg &&
    a.lastAt === b.lastAt &&
    a.soft === b.soft &&
    a.softWaits === b.softWaits);

type RouteFn = (input: { text: string }) => Promise<{ kind: string; picks: RoutePickOut[]; blocked: string[] }>;

/**
 * What every row needs from the collections, read once by the view instead of once per row: the
 * latest top-level agent of each workspace and the children of each workspace.
 */
type Roster = {
  leads: ReadonlyMap<string, AgentRef>;
  children: ReadonlyMap<string, readonly WorkspaceRef[]>;
  filter: string;
  /** The filter as a fuzzy matcher, for the letters each row's title matched. */
  match: Matcher | null;
  /** While filtering: the workspaces that match themselves (not through a child). */
  hits: ReadonlySet<string> | null;
  /** Groups with a thread working, by group id, for the spinner a folded group shows. */
  busy: ReadonlySet<string>;
  /** Workspaces whose waits are all snoozed. */
  snoozed: ReadonlySet<string>;
  /** One line per thread (no preview). */
  dense: boolean;
  /** Light effects: spinners hold still. */
  lite: boolean;
  /** No reliable hover (touch, native): hover-only controls stay visible. */
  touch: boolean;
  /** Opens a workspace Faro just created, once it shows up in the window's state. */
  openWhenReady: (workspaceId: string) => void;
  /** Faro's router, for a thread started from the sidebar. */
  route: RouteFn;
  /** How much of the state glyphs' motion plays: Full, Calm or Reduced. */
  look: MotionLook;
  /** "No output for m:ss" on a working row that went quiet (Settings, stallClock). */
  stallClock: boolean;
  /** The list holds while the pointer rests on it (1.16). */
  hold: { enter(): void; leave(): void; pressed(): void };
  /** The peek cards (1.12): stable, so a card opening redraws no row. */
  peeks: PeekApi;
};
const RosterContext = createContext<Roster>({
  leads: new Map(),
  children: new Map(),
  filter: "",
  match: null,
  hits: null,
  busy: new Set(),
  snoozed: new Set(),
  dense: true,
  lite: false,
  touch: false,
  openWhenReady: () => undefined,
  route: () => Promise.reject(new Error("No router.")),
  look: { mode: "full", loops: true, moves: true },
  stallClock: true,
  hold: { enter: () => undefined, leave: () => undefined, pressed: () => undefined },
  peeks: {
    hoverRow: () => undefined,
    leaveRow: () => undefined,
    hoverCard: () => undefined,
    leaveCard: () => undefined,
    openFor: () => undefined,
    engage: () => undefined,
    close: () => undefined,
  },
});

// ── Roving focus (4.15): the list is one Tab stop ─────────────────────────────────────────────

type Rove = {
  /** The stop Tab lands on; every other stop is tabIndex -1. */
  stop: string | null;
  /** A stop took focus (Tab, a click or an arrow). */
  focused(key: string): void;
  register(key: string, node: unknown): void;
  /** A section says which rows it shows now (null when it goes). */
  publish(id: string, keys: readonly string[] | null): void;
};
const RovingContext = createContext<Rove>({ stop: null, focused: () => undefined, register: () => undefined, publish: () => undefined });

/** What a row or a header spreads on its Pressable to be a stop: web only (a phone has no Tab). */
function useStop(key: string): Record<string, unknown> {
  const rove = useContext(RovingContext);
  const ref = useCallback((node: unknown) => rove.register(key, node), [rove, key]);
  if (!WEB) return {};
  return { ref, tabIndex: rove.stop === key ? 0 : -1, onFocus: () => rove.focused(key) };
}

/** Tells the list which rows a section shows (folded: none), so the arrows know their way. */
function usePublishKeys(id: string, keys: readonly string[]): void {
  const { publish } = useContext(RovingContext);
  const joined = keys.join("");
  useEffect(() => {
    publish(id, keys);
    return () => publish(id, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, joined, publish]);
}

/**
 * The 14px lead mark: one glyph per state on one clock (thinking, running, waiting, compacting,
 * to review, snoozed, failed), each starting at its own phase; a thread that has said nothing for
 * a minute shows an amber hourglass; a resting thread shows its maker's mark.
 */
function LeadMark({ glyph, lead, c, look, phase, stuck, fresh, seed }: { glyph: RowGlyph; lead: Lead; c: Colors; look: MotionLook; phase: "think" | "run" | "compact" | "idle" | null; stuck: boolean; fresh: boolean; seed: string }) {
  if (glyph === "mark") return lead.provider ? <VendorMark vendor={lead.provider} model={lead.model} size={14} color={c.foreground} /> : null;
  if (glyph === "working" && stuck) return <Icon name="Hourglass" size={12} color={c.statusWarning} />;
  const kind = glyphFor(glyph, phase);
  return kind ? <StateGlyph kind={kind} c={c} seed={seed} look={look} fresh={fresh} /> : null;
}

const ageText = (t: Translate, age: Age): string => (age.unit === "now" ? t("now") : age.unit === "w" ? t("{n}w", { n: age.n }) : `${age.n}${age.unit}`);

/** The time at a row's right edge. One shared minute clock for every row. */
function RowClock({ since, c }: { since: string; c: Colors }) {
  const t = useT();
  const now = useNow(60_000);
  const age = shortAge(since, now);
  if (!age) return null;
  return <Text style={{ color: faint(c), fontSize: 11.5, lineHeight: 18, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{ageText(t, age)}</Text>;
}

/** A stuck row's right edge: how long it has been silent, ticking, in amber. */
function StuckClock({ secs, c }: { secs: number; c: Colors }) {
  return <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 18, fontWeight: "500", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{mmss(secs)}</Text>;
}

/** A snoozed row's right edge: a moon, and when it wakes if it is a time ("16:00", "3/12"). */
function WakeTime({ at, c }: { at: string | null; c: Colors }) {
  const color = faint(c);
  const d = at ? new Date(at) : null;
  const ok = !!d && Number.isFinite(d.getTime());
  const today = ok && d!.toDateString() === new Date().toDateString();
  const when = !ok ? null : today ? `${d!.getHours()}:${String(d!.getMinutes()).padStart(2, "0")}` : `${d!.getDate()}/${d!.getMonth() + 1}`;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="Moon" size={11} color={color} />
      {when ? <Text style={{ color, fontSize: 11.5, lineHeight: 18, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{when}</Text> : null}
    </View>
  );
}

/** Under the title: what it waits on (amber, red when failed), then its project. */
function MetaLine({ meta, gap, c, glide }: { meta: RowMeta; gap: number; c: Colors; glide: ViewStyle }) {
  const t = useT();
  const ink = faint(c);
  const loud = meta.tone === "wait" || meta.tone === "bad";
  const tone = meta.tone === "bad" ? c.statusDanger : meta.tone === "wait" ? c.statusWarning : ink;
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", height: 16, marginTop: gap, marginLeft: 23, overflow: "hidden" }, glide]}>
      {meta.label ? (
        <Text numberOfLines={1} style={{ flexShrink: 0, color: tone, fontSize: 11.5, lineHeight: 16, fontWeight: loud ? "500" : "400", fontFamily: SANS }}>
          {t(meta.label)}
        </Text>
      ) : null}
      {meta.label && meta.project ? <View style={{ width: 5 }} /> : null}
      {meta.project ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {meta.project}
        </Text>
      ) : null}
    </View>
  );
}

/** On hover (or the selected row on touch): Nudge when it went quiet, pin, a new worktree off this checkout, archive (two taps). */
function RowActions({ ws, c, nudge }: { ws: PluginWorkspaceSnapshot; c: Colors; nudge?: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const arm = useArm(4_000);
  const [busy, setBusy] = useState<null | "pin" | "worktree" | "archive">(null);
  const run = (what: "pin" | "worktree" | "archive", job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    void job()
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const pinned = !!ws.pinnedAt;
  const ink = faint(c);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 0, marginVertical: -3, marginRight: -4 }}>
      {nudge ? <RowButton c={c} tone={c.statusWarning} icon="Hand" label={t("Nudge")} onPress={nudge} /> : null}
      <RowButton c={c} ink={ink} icon={pinned ? "PinOff" : "Pin"} label={pinned ? t("Unpin") : t("Pin")} busy={busy === "pin"} onPress={() => run("pin", () => paseo.workspaces.ref(ws.ref).setPinned(!pinned))} />
      {ws.projectKind === "git" ? (
        <RowButton
          c={c}
          ink={ink}
          icon="GitBranch"
          label={t("New worktree from here")}
          busy={busy === "worktree"}
          onPress={() =>
            run("worktree", async () => openWhenReady(await quickStart(paseo, route, { project: ws.project, projectId: ws.projectId, root: ws.directory, git: true }, "worktree", "")))
          }
        />
      ) : null}
      <RowButton
        c={c}
        ink={ink}
        icon="Archive"
        label={arm.armed ? t("Archive? Tap again") : t("Archive")}
        tone={arm.armed ? c.statusDanger : undefined}
        busy={busy === "archive"}
        onPress={() => {
          if (!arm.armed) return arm.arm();
          arm.disarm();
          run("archive", () => paseo.workspaces.ref(ws.ref).archive());
        }}
      />
    </View>
  );
}

type RowProps = {
  reference: WorkspaceRef;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  depth?: number;
  /** In "Needs you" and "Snoozed": no worktrees under it and no hover actions; its clock stays. */
  inbox?: boolean;
  /** Inside its project's own group: the project goes without saying, and rows sit a step in. */
  inProject?: boolean;
};

/** A row reads the workspace's latest top-level agent for its title, mark, preview and what it waits on. */
const WorkspaceRow = memo(function WorkspaceRow(props: RowProps) {
  const lead = useContext(RosterContext).leads.get(props.reference.key);
  // The slide wraps the lead switch, so a row whose agent arrives a beat later doesn't slide twice.
  return <BootIn id={props.depth ? null : props.reference.key}>{lead ? <LeadRow {...props} agent={lead} /> : <RowView {...props} lead={NO_LEAD} />}</BootIn>;
});

/** One subscription per row; it redraws only when one of these fields changes. */
function LeadRow({ agent, ...props }: RowProps & { agent: AgentRef }) {
  const t = useT();
  const lead =
    useAgent(
      agent,
      (a): Lead => {
        const recap = readRecap(a.metadata);
        const waiting = readWaiting(a.metadata);
        const wake = readSnooze(a.metadata)?.wake;
        // Off the plan: what it did instead, in place of the question it would have asked.
        const drift = readDrift(a.metadata);
        const off = drift && drift.state === "open" ? `${t(DRIFT_LABEL)}: ${drift.did}` : null;
        const asked = readSet(a.metadata);
        // A vendor down or overloaded: "Anthropic overloaded · try 3 of 6" in place of the preview.
        const outage = readOutage(a.metadata);
        return {
          id: a.id,
          title: a.title?.trim() || null,
          reason: a.status === "error" ? "error" : waiting?.kind ?? a.attentionReason ?? null,
          asks: waitsOnAnswer(a),
          provider: a.provider || null,
          model: a.model,
          preview: rowPreview({ failed: readFailed(a.metadata)?.message ?? (outage ? outageText(t, outage) : null), question: off ?? recap?.question, gist: recap?.gist, waiting: waiting?.title }),
          wakeAt: wake?.kind === "time" ? wake.at : null,
          bg: a.backgroundWork?.count ?? 0,
          lastAt: a.lastActivityAt,
          soft: openCount(a.metadata),
          softWaits: !!asked?.waits,
        };
      },
      sameLead,
    ) ?? NO_LEAD;
  return <RowView {...props} lead={lead} leadRef={agent} />;
}

/**
 * A thread: its mark, title and time on the first line; with previews on, two lines of what it
 * last said; then what it waits on and its project. Dense folds the preview away. Resting on one
 * that needs you, works or finished opens its peek; the list holds still while the pointer is on it.
 */
function RowView({ reference, c, fills, active, open, depth = 0, inbox = false, inProject = false, lead, leadRef = null }: RowProps & { lead: Lead; leadRef?: AgentRef | null }) {
  const t = useT();
  const ws = useWorkspace(reference);
  const roster = useContext(RosterContext);
  const stop = useStop(reference.key);
  const anchor = useRef<View>(null);
  // The row is one thing across a regrouping, so it glides to its new place (morph).
  const mark = useMemo(() => morphMark(`s-${reference.key}`), [reference.key]);
  const place = useCallback(
    (node: View | null) => {
      (anchor as { current: View | null }).current = node;
      mark(node);
    },
    [mark],
  );
  const pulse = usePulse(lead.id);
  const nudge = useNudge(leadRef);
  const children = roster.children.get(reference.key) ?? [];
  const ease = useEase("background-color", 140);
  // The meta line follows the preview as it folds, as the prototype's .45s collapse.
  const glide = useEase("margin-top", 450);
  const bucket = ws ? rowBucket(ws, lead.asks) : "rest";
  const working = bucket === "running";
  // Only a thread Faro watches, thinking or waiting with nothing running, can go quiet: the clock
  // ticks each second for those alone.
  const watched = working && !!pulse && !pulse.tool && lead.bg === 0;
  const now = useNow(1_000, watched);
  if (!ws) return null;
  // Top-level rows are filtered by the view. A child shows when it matches or its parent does, so
  // a matching worktree keeps its parent row (as context) without dragging in its siblings.
  if (roster.hits && depth > 0 && !roster.hits.has(reference.key) && !(ws.parentWorkspace && roster.hits.has(ws.parentWorkspace.key))) return null;
  // The same rule from the parent's side.
  const kids = roster.hits && !roster.hits.has(reference.key) ? children.filter((k) => roster.hits!.has(k.key)) : children;
  const selected = active?.key === reference.key;
  const title = rowTitle(ws, lead.title);
  const unread = workspaceUnread(ws);
  const failed = ws.indicator === "failed" || lead.reason === "error";
  const glyph = rowGlyph({ bucket, failed, unread, snoozed: roster.snoozed.has(reference.key) });
  const meta = rowMeta({ glyph, reason: lead.reason, asks: lead.asks, project: ws.projectDisplayName, inProject: inProject || depth > 0 });
  const lines = rowLines(roster.dense, lead.preview);
  const stall = !roster.stallClock ? null : stallOf({ working, known: !!pulse, lastOutputAt: pulse?.lastOutputAt ?? null, tool: pulse?.tool ?? null, toolSince: pulse?.toolSince ?? null, backgroundWork: lead.bg, now });
  const stuck = stall?.kind === "stuck";
  const fresh = glyph === "unread" && !!lead.lastAt && Date.now() - Date.parse(lead.lastAt) < 3_000;
  const kind = peekKind({ glyph });
  const target: PeekTarget | null = kind && leadRef ? { key: reference.key, ref: leadRef, kind, anchor } : null;
  const state =
    glyph === "working"
      ? stuck
        ? t("no output for a minute")
        : t("working")
      : glyph === "failed"
        ? t("failed")
        : glyph === "needs"
          ? t("needs you")
          : glyph === "snoozed"
            ? t("snoozed")
            : unread
              ? t("unread")
              : t("idle");
  return (
    <View>
      {/* The peek sits by this line alone, not by the worktrees under it. */}
      <View ref={place} collapsable={false}>
      <Pressable
        {...stop}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${state}`}
        accessibilityState={{ selected }}
        onPress={outer(() => {
          roster.hold.pressed();
          roster.peeks.close();
          open(reference);
        })}
        onHoverIn={() => {
          roster.hold.enter();
          roster.peeks.hoverRow(target, reference.key);
        }}
        onHoverOut={() => {
          roster.hold.leave();
          roster.peeks.leaveRow();
        }}
        style={(s) => [
          {
            paddingTop: 7,
            paddingBottom: 8,
            paddingLeft: (inProject ? 16 : 9) + depth * 14,
            paddingRight: 9,
            marginHorizontal: 8,
            borderRadius: corner(10),
            backgroundColor: selected ? fills.selected : (s as Hover).hovered ? fills.hover : "transparent",
          },
          ease,
        ]}
      >
        {(s) => {
          const hovered = !!(s as Hover).hovered;
          const actions = !inbox && (hovered || (roster.touch && selected));
          return (
            <>
              <View style={{ flexDirection: "row", alignItems: "center", height: 18, gap: 9 }}>
                <View style={{ width: 14, height: 18, alignItems: "center", justifyContent: "center" }}>
                  <LeadMark glyph={glyph} lead={lead} c={c} look={roster.look} phase={pulse?.phase ?? null} stuck={stuck} fresh={fresh} seed={lead.id ?? reference.key} />
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: c.foreground,
                    fontSize: depth > 0 ? 12.5 : 13,
                    lineHeight: 18,
                    fontWeight: unread ? "600" : "500",
                    letterSpacing: -0.08,
                    fontFamily: SANS,
                  }}
                >
                  <Marked text={title} ranges={roster.match?.ranges(title)} c={c} weight={unread ? "600" : "500"} />
                </Text>
                {actions ? (
                  <RowActions ws={ws} c={c} nudge={stuck ? nudge : undefined} />
                ) : glyph === "snoozed" ? (
                  <WakeTime at={lead.wakeAt} c={c} />
                ) : stall?.kind === "stuck" ? (
                  <StuckClock secs={stall.secs} c={c} />
                ) : (
                  <>
                    {lead.soft ? <SoftBadge c={c} n={lead.soft} waits={lead.softWaits} /> : null}
                    <RowClock since={rowSince(ws)} c={c} />
                  </>
                )}
                {/* A phone has no hover: the same peek opens from a button, present from the first frame. */}
                {roster.touch && target ? <RowButton c={c} size={22} ink={faint(c)} icon="Eye" label={t("Peek")} onPress={() => roster.peeks.openFor(target)} /> : null}
              </View>
              {lead.preview ? (
                <Collapse open={lines.preview} duration={450}>
                  <Text numberOfLines={2} style={{ marginTop: 2, marginLeft: 23, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
                    {lead.preview}
                  </Text>
                </Collapse>
              ) : null}
              {meta ? <MetaLine meta={meta} gap={lines.metaGap} c={c} glide={glide} /> : null}
            </>
          );
        }}
      </Pressable>
      </View>
      {inbox ? null : kids.map((child) => <WorkspaceRow key={child.key} reference={child} c={c} fills={fills} active={active} open={open} depth={depth + 1} />)}
    </View>
  );
}

/**
 * A title with the letters the filter matched marked, as Linear and Raycast mark them, so a row
 * says why it is there. A nested Text names its font: on the web it would take the system's.
 */
function Marked({ text, ranges, c, weight }: { text: string; ranges: readonly Range[] | null | undefined; c: Colors; weight: "500" | "600" }) {
  if (!ranges?.length) return <>{text}</>;
  const mark = { fontFamily: SANS, fontWeight: weight, color: c.foreground, backgroundColor: alpha(c.accent, isLight(c.surface0) ? 0.2 : 0.32), borderRadius: 3 } as const;
  return (
    <>
      {splitByRanges(text, ranges).map((p, i) =>
        p.hit ? (
          <Text key={i} style={mark}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/** "n older" under a long section, and "Show less" once it is open. */
function MoreRow({ c, fills, label, onPress, inProject = false }: { c: Colors; fills: Fills; label: string; onPress: () => void; inProject?: boolean }) {
  const ease = useEase("background-color", 140);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        {
          height: 26,
          justifyContent: "center",
          marginHorizontal: 8,
          paddingLeft: (inProject ? 16 : 9) + 23,
          borderRadius: corner(7),
          backgroundColor: (s as Hover).hovered ? fills.hover : "transparent",
        },
        ease,
      ]}
    >
      {(s) => <Text style={{ color: (s as Hover).hovered ? c.foregroundMuted : faint(c), fontSize: 11.5, fontFamily: SANS }}>{label}</Text>}
    </Pressable>
  );
}

/**
 * A section: Needs you, Snoozed, Pinned, Today… A 34px header, caret then name, the count in
 * amber for what needs you (or quietly while folded), and buttons at the right. A project's
 * group has its own header: its mark, its name in ink, its count, and "+" on hover.
 */
function Group({
  id,
  title,
  count,
  c,
  fills,
  collapsed,
  toggle,
  tone,
  busy = false,
  trailing,
  project = false,
  onAdd,
  addLabel,
  adding = false,
  above,
  children,
}: {
  id: string;
  title: string;
  count: number;
  c: Colors;
  fills: Fills;
  collapsed: boolean;
  toggle: (id: string) => void;
  /** The count's colour, always shown: amber for "Needs you". */
  tone?: string;
  /** Something inside is working: a spinner shows while the group is folded. */
  busy?: boolean;
  /** Buttons at the right of a section header. */
  trailing?: ReactNode;
  /** A project's group: its mark and "+" instead of a caret. */
  project?: boolean;
  onAdd?: () => void;
  addLabel?: string;
  /** The "+" composer is open: the button shows it. */
  adding?: boolean;
  /** Between the header and the rows, shown even while folded (the "+" composer). */
  above?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const fade = useEase("opacity", 120);
  const ease = useEase("background-color", 140);
  // A thread that moves up the group glides there instead of jumping.
  const flip = useFlip();
  const { touch, lite: liteEffectsOn, look, hold } = useContext(RosterContext);
  // The header is one thing across a regrouping (morph), and it sticks to the top of the list while
  // its rows pass under it, frosted once stuck; Lite keeps that glass solid.
  const headRef = useCallback(
    (node: View | null) => {
      morphMark(`g-${id}`)(node);
      stickyHead(node, alpha(c.surface0, liteEffectsOn ? 0.97 : 0.92), hairline(c), !liteEffectsOn);
    },
    [id, c, liteEffectsOn],
  );
  // Light effects and Calm both hold the spinner still.
  const lite = liteEffectsOn || !look.loops;
  const stop = useStop(`s:${id}`);
  const ink = faint(c);
  const label = `${title}, ${count}. ${collapsed ? t("Expand") : t("Collapse")}`;
  const spinner = busy && collapsed ? <Braille color={c.accent} size={11} still={lite} /> : null;
  const header = project ? (
    <Pressable
      {...stop}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !collapsed }}
      onPress={outer(() => toggle(id))}
      onHoverIn={hold.enter}
      onHoverOut={hold.leave}
      style={(s) => [
        {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 9,
          height: 32,
          marginTop: 4,
          marginHorizontal: 8,
          paddingLeft: 9,
          paddingRight: 6,
          borderRadius: corner(8),
          backgroundColor: (s as Hover).hovered ? fills.hover : "transparent",
        },
        ease,
      ]}
    >
      {(s) => {
        const hovered = !!(s as Hover).hovered;
        return (
          <>
            {/* A folded project dims its mark, the way the prototype says "closed". */}
            <View style={[{ marginLeft: -1, opacity: collapsed ? 0.6 : 1 }, fade]}>
              <Monogram name={title} size={16} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS }}>
              {title}
            </Text>
            <Text style={{ color: ink, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text>
            <View style={{ flex: 1 }} />
            {spinner}
            {onAdd ? (
              <View style={[{ opacity: adding || hovered || touch ? 1 : 0 }, fade]}>
                <RowButton c={c} size={24} ink={ink} icon={adding ? "X" : "Plus"} label={adding ? t("Close") : (addLabel ?? t("New chat"))} onPress={onAdd} tone={adding ? c.accent : undefined} />
              </View>
            ) : null}
          </>
        );
      }}
    </Pressable>
  ) : (
    <Pressable
      {...stop}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !collapsed }}
      onPress={outer(() => toggle(id))}
      onHoverIn={hold.enter}
      onHoverOut={hold.leave}
      style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, height: 34, marginHorizontal: 8, paddingLeft: 8, paddingRight: 4, paddingBottom: 7 }}
    >
      <View style={{ height: 16, justifyContent: "center" }}>
        <Chevron open={!collapsed} from={-90} to={0} size={10} color={ink} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "500", fontFamily: SANS }}>
        {title}
      </Text>
      {tone || collapsed ? (
        <Text style={{ color: tone ?? ink, fontSize: 12, lineHeight: 16, fontWeight: tone ? "500" : "400", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {spinner ? <View style={{ height: 16, justifyContent: "center", marginRight: 4 }}>{spinner}</View> : null}
      {trailing ? <View style={{ flexDirection: "row", alignItems: "center", marginBottom: -5 }}>{trailing}</View> : null}
    </Pressable>
  );
  return (
    <View>
      <View ref={headRef}>
        <BootIn id={`s:${id}`}>{header}</BootIn>
      </View>
      {above}
      <Collapse open={!collapsed} duration={260}>
        <View ref={flip}>{children}</View>
      </Collapse>
    </View>
  );
}

const sameTarget = (a: ProjectTarget | null, b: ProjectTarget | null) =>
  a === b || (!!a && !!b && a.projectId === b.projectId && a.root === b.root && a.git === b.git && a.project?.key === b.project?.key);

/**
 * The "+" on a project: one line, right under its header. Enter starts it in the project's folder,
 * routed by Faro; empty, it opens a blank chat there. A worktree, or Home's Arena, from the icons.
 */
function QuickComposer({ c, target, title, onClose }: { c: Colors; target: ProjectTarget; title: string; onClose: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<QuickWhere | null>(null);
  const start = (where: QuickWhere) => {
    if (busy) return;
    setBusy(where);
    quickStart(paseo, route, target, where, text)
      .then((id) => {
        openWhenReady(id);
        setText("");
        onClose();
      })
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const arena = () => {
    openHomeOnProject(target.projectId, { mode: "swarm", prompt: text.trim() || undefined });
    onClose();
  };
  const typed = !!text.trim();
  return (
    <Enter>
      <View
        style={{
          marginHorizontal: 10,
          marginTop: 4,
          marginBottom: 4,
          paddingLeft: 10,
          paddingRight: 4,
          paddingTop: 5,
          paddingBottom: 4,
          gap: 3,
          borderRadius: R.control,
          backgroundColor: alpha(c.foreground, 0.05),
          ...edge(`inset 0 0 0 1px ${alpha(c.accent, 0.4)}`),
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            autoFocus
            value={text}
            editable={!busy}
            onChangeText={setText}
            placeholder={t("New thread in {project}…", { project: title })}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("New thread in {project}…", { project: title })}
            onSubmitEditing={() => start("chat")}
            onKeyPress={(e) => {
              if ((e.nativeEvent as { key: string }).key === "Escape") onClose();
            }}
            style={{ flex: 1, color: c.foreground, fontSize: 12.5, paddingVertical: 3, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
          />
          {busy ? <PixelLoader color={c.accent} size={2} /> : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 1 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>
            {typed ? t("Enter starts it, routed by Faro") : t("Enter opens an empty chat")}
          </Text>
          <RowButton c={c} icon="MessageSquarePlus" label={t("Chat in the repo")} busy={busy === "chat"} onPress={() => start("chat")} />
          {target.git ? <RowButton c={c} icon="GitBranch" label={t("On a new worktree")} busy={busy === "worktree"} onPress={() => start("worktree")} /> : null}
          {target.git && target.projectId ? <RowButton c={c} icon="Swords" label={t("Arena, in Home")} onPress={arena} /> : null}
        </View>
      </View>
    </Enter>
  );
}

type ListGroup = { key: string; title?: string | null; items: readonly WorkspaceRef[] };

function ProjectGroup({
  group,
  c,
  fills,
  active,
  open,
  collapsed,
  toggle,
}: {
  group: ListGroup;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  collapsed: boolean;
  toggle: (id: string) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const [composing, setComposing] = useState(false);
  const roster = useContext(RosterContext);
  const { filter, busy: busyGroups } = roster;
  const id = `p:${group.key}`;
  // Two checkouts of one repo share a group; "+" starts in the most recent one's project. A plain
  // folder with no project record still has a root to start in.
  const target = useWorkspace(
    group.items[0] ?? "",
    (ws): ProjectTarget => ({ project: ws.project ?? null, projectId: ws.projectId ?? "", root: ws.projectRootPath || ws.directory, git: ws.projectKind === "git" }),
    sameTarget,
  );
  // The open workspace always shows, even past the fold; a filter searches the whole project.
  const { shown, hidden } = cutRows(group.items, PROJECT_LIMIT, { all: all || !!filter, keyOf: (r) => r.key, active: active?.key ?? null });
  const title = group.title ?? t("No project");
  usePublishKeys(id, collapsed && !filter ? [] : shown.flatMap((ref) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)]));
  return (
    <Group
      id={id}
      title={title}
      project
      count={group.items.length}
      c={c}
      fills={fills}
      collapsed={collapsed}
      toggle={toggle}
      busy={busyGroups.has(id)}
      onAdd={target?.root ? () => setComposing((v) => !v) : undefined}
      adding={composing}
      addLabel={t("New thread in {project}", { project: title })}
      above={
        <Collapse open={composing && !!target}>
          {composing && target ? <QuickComposer c={c} target={target} title={title} onClose={() => setComposing(false)} /> : null}
        </Collapse>
      }
    >
      {shown.map((ref) => (
        <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} inProject />
      ))}
      {hidden > 0 || (all && group.items.length > PROJECT_LIMIT) ? (
        <MoreRow c={c} fills={fills} inProject label={all ? t("Show less") : t("{n} older", { n: hidden })} onPress={() => setAll((v) => !v)} />
      ) : null}
    </Group>
  );
}

/** Today, Yesterday, This week, Earlier. The last two show their first few, then "n older". */
function TimeGroup({
  group,
  c,
  fills,
  active,
  open,
  collapsed,
  toggle,
}: {
  group: ListGroup;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  collapsed: boolean;
  toggle: (id: string) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const roster = useContext(RosterContext);
  const { filter, busy: busyGroups } = roster;
  const id = `t:${group.key}`;
  const limit = group.key === "week" || group.key === "earlier" ? TIME_LIMIT : Infinity;
  const { shown, hidden } = cutRows(group.items, limit, { all: all || !!filter, keyOf: (r) => r.key, active: active?.key ?? null });
  const title = TIME_SECTIONS.find((s) => s.key === group.key)?.title ?? "Earlier";
  usePublishKeys(id, collapsed && !filter ? [] : shown.flatMap((ref) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)]));
  return (
    <Group id={id} title={t(title)} count={group.items.length} c={c} fills={fills} collapsed={collapsed} toggle={toggle} busy={busyGroups.has(id)}>
      {shown.map((ref) => (
        <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active} open={open} />
      ))}
      {hidden > 0 || (all && group.items.length > limit) ? (
        <MoreRow c={c} fills={fills} label={all ? t("Show less") : t("{n} older", { n: hidden })} onPress={() => setAll((v) => !v)} />
      ) : null}
    </Group>
  );
}

/** An on/off switch, 40 by 20, its thumb sliding 14px. */
function Toggle({ c, on }: { c: Colors; on: boolean }) {
  const fill = useEase("background-color", 300);
  const slide = useEase("transform", 300);
  return (
    <View
      style={[
        { width: 40, height: 20, borderRadius: 10, padding: 2, backgroundColor: on ? c.accent : alpha(c.foreground, isLight(c.surface0) ? 0.13 : 0.17) },
        fill,
      ]}
    >
      <View
        style={[
          { width: 22, height: 16, borderRadius: 8, backgroundColor: "#FFFFFF", transform: [{ translateX: on ? 14 : 0 }], ...edge("0 1px 2px rgba(0, 0, 0, 0.22)") },
          slide,
        ]}
      />
    </View>
  );
}

function OptionLine({ c, label, children }: { c: Colors; label: string; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text numberOfLines={1} style={{ width: 54, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
        {label}
      </Text>
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** The view menu: group by time or project, show all, unread or working, previews on or off. */
function ViewOptions({
  c,
  listBy,
  dense,
  show,
  onListBy,
  onDense,
  onShow,
}: {
  c: Colors;
  listBy: "time" | "project";
  dense: boolean;
  show: ShowFilter;
  onListBy: (v: "time" | "project") => void;
  onDense: () => void;
  onShow: (v: ShowFilter) => void;
}) {
  const t = useT();
  return (
    <View style={{ padding: 8, gap: 8 }}>
      <OptionLine c={c} label={t("Group")}>
        <Segmented
          c={c}
          label={t("Group")}
          value={listBy}
          onChange={onListBy}
          options={[
            { key: "time", label: t("Time") },
            { key: "project", label: t("Project") },
          ]}
        />
      </OptionLine>
      <OptionLine c={c} label={t("Show")}>
        <Segmented
          c={c}
          label={t("Show")}
          value={show}
          onChange={onShow}
          options={[
            { key: "all", label: t("All") },
            { key: "unread", label: t("Unread") },
            { key: "working", label: t("Working") },
          ]}
        />
      </OptionLine>
      <View style={{ height: 1, marginHorizontal: -8, backgroundColor: hairline(c) }} />
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={t("Previews")}
        accessibilityState={{ checked: !dense }}
        onPress={onDense}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 28 }}
      >
        <Icon name="AlignLeft" size={14} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>{t("Previews")}</Text>
        <Toggle c={c} on={!dense} />
      </Pressable>
    </View>
  );
}

/**
 * The top of the list: the filter, always there, and the view menu at its right end. A tinted
 * icon says the view isn't the default one.
 */
function ListBar({
  c,
  query,
  setQuery,
  compact,
  options,
  tuned,
}: {
  c: Colors;
  query: string;
  setQuery: (q: string) => void;
  compact: boolean;
  options: ReactNode;
  tuned: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchor = useRef<View>(null);
  const light = isLight(c.surface0);
  const ink = faint(c);
  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 4 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          height: 30,
          paddingLeft: 9,
          paddingRight: 3,
          borderRadius: corner(9),
          backgroundColor: light ? "rgba(255, 255, 255, 0.34)" : "rgba(255, 255, 255, 0.05)",
        }}
      >
        <Icon name="Search" size={13} color={ink} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t("Filter")}
          placeholderTextColor={ink}
          accessibilityLabel={t("Filter threads")}
          onKeyPress={(e) => {
            if ((e.nativeEvent as { key: string }).key === "Escape") setQuery("");
          }}
          style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, paddingVertical: 0, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
        />
        {query ? <RowButton c={c} ink={ink} icon="X" label={t("Clear filter")} onPress={() => setQuery("")} /> : null}
        <View ref={anchor} collapsable={false}>
          <RowButton c={c} size={24} ink={ink} icon="SlidersHorizontal" label={t("View options")} tone={tuned || open ? c.accent : undefined} onPress={() => setOpen((v) => !v)} />
        </View>
      </View>
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} compact={compact} width={280} maxHeight={300} align="end" label={t("View options")}>
        {options}
      </Popover>
    </View>
  );
}

/** The view menu under the funnel (Faro's own sidebar top): the filter, then the view options. */
function ViewMenu({ c, query, setQuery, options, close }: { c: Colors; query: string; setQuery: (q: string) => void; options: ReactNode; close: () => void }) {
  const t = useT();
  const ink = faint(c);
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 38, paddingLeft: 14, paddingRight: 8 }}>
        <Icon name="ListFilter" size={14} color={ink} />
        <TextInput
          autoFocus
          value={query}
          onChangeText={setQuery}
          placeholder={t("Filter threads")}
          placeholderTextColor={ink}
          accessibilityLabel={t("Filter threads")}
          onSubmitEditing={close}
          onKeyPress={(e) => {
            if ((e.nativeEvent as { key: string }).key === "Escape" && query) setQuery("");
          }}
          style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 13, paddingVertical: 0, borderWidth: 0, outlineWidth: 0, fontFamily: SANS }}
        />
        {query ? <RowButton c={c} ink={ink} icon="X" label={t("Clear filter")} onPress={() => setQuery("")} /> : null}
      </View>
      <View style={{ height: 1, backgroundColor: hairline(c) }} />
      {options}
    </View>
  );
}

/** What the list draws: the structure the hold keeps still while the pointer rests on it. */
type ListSnapshot = {
  listBy: "time" | "project";
  filter: string;
  show: ShowFilter;
  needs: readonly WorkspaceRef[];
  dozing: readonly WorkspaceRef[];
  pinned: readonly WorkspaceRef[];
  groups: readonly ListGroup[];
};

const shapeOfList = (v: ListSnapshot): string =>
  shapeOf([
    ["needs", v.needs.map((r) => r.key)],
    ["snoozed", v.dozing.map((r) => r.key)],
    ["pinned", v.pinned.map((r) => r.key)],
    ...v.groups.map((g): [string, string[]] => [g.key, g.items.map((r) => r.key)]),
  ]);

/** "New order waits while you read": floats under the filter, so the list never moves to fit it. */
function OrderPill({ c, onShow, top = 42 }: { c: Colors; onShow: () => void; top?: number }) {
  const t = useT();
  return (
    <Enter style={{ position: "absolute", top, left: 12, right: 12, zIndex: 5 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Show the new order")}
        onPress={onShow}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          height: 28,
          paddingHorizontal: 10,
          borderRadius: 14,
          backgroundColor: alpha(c.accent, (s as Hover).hovered ? 0.2 : 0.14),
        })}
      >
        <Icon name="ArrowDownUp" size={13} color={c.accent} />
        <Text numberOfLines={1} style={{ flex: 1, color: c.accent, fontSize: 11.5, fontFamily: SANS }}>
          {t("New order waits while you read")}
        </Text>
        <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Show")}</Text>
      </Pressable>
    </Enter>
  );
}

export function FaroSidebarView({ theme, active, navigation, layout }: PluginSidebarViewProps) {
  const t = useT();
  const c = theme.colors;
  const touch = useCoarsePointer();
  const reduce = useReducedMotion();
  const motionLook = useMotionLook();
  const attention = useSettings(faroAttention);
  const fills = fillsFor(c);
  useEffect(() => setRefOpener(navigation.openAgent), [navigation.openAgent]);
  // Where you are, for the quiet sounds and the island: the workspace and thread open here.
  const openWorkspaceKey = active.workspace?.key ?? null;
  const openAgentId = active.agent?.id ?? null;
  useEffect(() => {
    setHere({ workspaceKey: openWorkspaceKey, agentId: openAgentId });
    return () => setHere({ workspaceKey: null, agentId: null });
  }, [openWorkspaceKey, openAgentId]);
  const dockHost = useThisHost();
  // Faro's own sidebar top and foot (web); Paseo's rows above and below step out of sight.
  const chrome = useSideChrome();
  useEffect(() => {
    applySideChrome(chrome);
    if (chrome) narrowSideOnce();
    return () => applySideChrome(false);
  }, [chrome]);
  const device = useSettings(faroDevice);
  const look = useSettings(faroSettings);
  const listBy = look.status === "ready" ? look.values.listBy : "time";
  const dense = look.status === "ready" ? look.values.dense : true;
  const stallClock = look.status === "ready" ? look.values.stallClock !== false : true;
  const effects = look.status === "ready" ? look.values.effects : "auto";
  const lite = useLiteEffects(effects);
  const saveLook = (patch: { listBy?: "time" | "project"; dense?: boolean }) => {
    if (look.status !== "ready") return;
    void look.save({ ...look.values, ...patch }, look.revision).catch(() => undefined);
  };
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<ShowFilter>("all");
  const filter = query.trim().toLowerCase();
  // Fuzzy, as Linear and Raycast filter: words in any order, a slip in a longer word, accents ignored.
  const match = useMemo(() => fuzzy(filter), [filter]);
  // Time sections count from local midnight; a slow tick carries a thread into Yesterday overnight.
  const now = useNow(5 * 60_000);
  const collapsedList = device.status === "ready" ? device.values.collapsed : [];
  const toggle = (id: string) => {
    if (device.status !== "ready") return;
    const set = new Set(device.values.collapsed);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    void device.save({ ...device.values, collapsed: [...set] }, device.revision).catch(() => undefined);
  };

  const topLevel = (ws: PluginWorkspaceSnapshot) => !ws.background && !ws.parentWorkspace;
  // Workspaces whose agent ended on a question count too; Paseo shows them as merely unread.
  // What needs you rises to the top; snoozed waits rest under it; the rest go by time or project.
  const { waiting, snoozed } = useNeedsYou();

  // The filter matches a workspace's title, name or project, or its lead agent's title. It runs
  // here, before grouping, so groups with no match disappear and their counts are what is shown.
  const agentHits = useAgents({ where: (a) => !!match && !a.background && !a.parentAgent && match.test(a.title ?? ""), groupBy: (a) => a.workspace.key });
  const agentHitKeys = useMemo(() => new Set(agentHits.map((g) => String(g.key))), [agentHits]);
  const selfMatch = (ws: PluginWorkspaceSnapshot) =>
    agentHitKeys.has(ws.ref.key) || !!match?.test(`${ws.title ?? ""} ${ws.name} ${ws.projectDisplayName}`);
  const hitRefs = useWorkspaces({ where: (ws) => !!filter && !ws.background && selfMatch(ws) });
  const hits = useMemo(() => (filter ? new Set(hitRefs.map((r) => r.key)) : null), [filter, hitRefs]);
  // Parents of matching children stay, so the child has a row to hang from.
  const childHits = useWorkspaces({ where: (ws) => !!filter && !ws.background && !!ws.parentWorkspace && selfMatch(ws), groupBy: (ws) => ws.parentWorkspace!.key });
  const parentKeys = useMemo(() => new Set(childHits.map((g) => String(g.key))), [childHits]);
  const shows = (ws: PluginWorkspaceSnapshot) => (!hits || hits.has(ws.ref.key) || parentKeys.has(ws.ref.key)) && showsRow(show, ws);
  const listed = (ws: PluginWorkspaceSnapshot) => topLevel(ws) && !waiting(ws) && !snoozed.has(ws.ref.key) && shows(ws);

  const liveNeeds = useWorkspaces({ where: (ws) => !ws.background && waiting(ws) && shows(ws), orderBy: byRecency });
  const liveDozing = useWorkspaces({ where: (ws) => !ws.background && snoozed.has(ws.ref.key) && !waiting(ws) && shows(ws), orderBy: byRecency });
  const livePinned = useWorkspaces({ where: (ws) => listed(ws) && !!ws.pinnedAt, orderBy: byRecency });
  // Two checkouts of one repo read as one project.
  const projectOf = (ws: PluginWorkspaceSnapshot) => ({ key: `${ws.hostId}:${ws.projectDisplayName.trim().toLowerCase()}`, title: ws.projectDisplayName });
  // Both groupings are asked for every render (hooks can't be skipped); the one not shown matches nothing.
  const byTime = useWorkspaces({ where: (ws) => listBy === "time" && listed(ws) && !ws.pinnedAt, orderBy: byRecency, groupBy: (ws) => timeSection(lastActive(ws), now) });
  const liveProjects = useWorkspaces({ where: (ws) => listBy === "project" && listed(ws) && !ws.pinnedAt, orderBy: byRecency, groupBy: projectOf });
  const timeGroups = useMemo(() => inTimeOrder(byTime), [byTime]);

  // ── Hold the list while you read (1.16) ──
  // While the pointer rests on the list, the order it had on arrival stays on screen and a pill says
  // the new one waits; a press, or leaving, lets it in. Rows still update their own content.
  const holdOn = (attention.status === "ready" ? attention.values.holdList : true) && !touch;
  const [hovering, setHovering] = useState(false);
  const pressedAt = useRef(0);
  const [, redraw] = useState(0);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldList = useRef<ListSnapshot | null>(null);
  const listHold = useMemo(
    () => ({
      enter() {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = null;
        setHovering(true);
      },
      leave() {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = setTimeout(() => setHovering(false), LEAVE_MS);
      },
      pressed() {
        pressedAt.current = Date.now();
        heldList.current = null;
        redraw((n) => n + 1);
        setTimeout(() => redraw((n) => n + 1), RELEASE_MS + 30);
      },
    }),
    [],
  );
  useEffect(
    () => () => {
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
    },
    [],
  );
  const liveList: ListSnapshot = { listBy, filter, show, needs: liveNeeds, dozing: liveDozing, pinned: livePinned, groups: listBy === "time" ? timeGroups : liveProjects };
  // A change you made yourself (grouping, the filter) applies at once.
  const hs = heldList.current;
  if (hs && (hs.listBy !== listBy || hs.filter !== filter || hs.show !== show)) heldList.current = null;
  const heldView = holdView({ holding: holdsNow({ enabled: holdOn, hovering, pressedAt: pressedAt.current, now: Date.now() }), held: heldList.current, live: liveList, shape: shapeOfList });
  heldList.current = heldView.held;
  const { needs, dozing, pinned, groups } = heldView.view;
  // One subscription for every group's "working" spinner, keyed by group id, not one per group.
  const busyGroups = useWorkspaces({
    where: (ws) => topLevel(ws) && !ws.pinnedAt && !waiting(ws) && workspaceBucket(ws) === "running",
    groupBy: (ws) => (listBy === "time" ? `t:${timeSection(lastActive(ws), now)}` : `p:${projectOf(ws).key}`),
  });
  const busy = useMemo(() => new Set(busyGroups.map((g) => String(g.key))), [busyGroups]);
  const open = (ref: WorkspaceRef) => navigation.openWorkspace(ref);

  // A thread started from a "+" opens once its workspace reaches this window's state.
  const route = useRpc(routeTask) as RouteFn;
  const [opening, setOpening] = useState<string | null>(null);
  const openWhenReady = useCallback((id: string) => setOpening(id), []);
  const arrived = useWorkspaces({ where: (ws) => !!opening && ws.id === opening })[0] ?? null;
  useEffect(() => {
    if (!opening || !arrived) return;
    navigation.openWorkspace(arrived);
    setOpening(null);
  }, [opening, arrived, navigation]);
  // Gives up after 15 s, counted from the request: a workspace that turns up later stays where it is.
  useEffect(() => {
    if (!opening) return;
    const id = setTimeout(() => setOpening((v) => (v === opening ? null : v)), 15_000);
    return () => clearTimeout(id);
  }, [opening]);

  // Read once here, handed to every row through context.
  const leadGroups = useAgents({ where: (a) => !a.background && !a.parentAgent, orderBy: byActivity, groupBy: (a) => a.workspace.key });
  const childGroups = useWorkspaces({ where: (w) => !w.background && !!w.parentWorkspace, orderBy: byRecency, groupBy: (w) => w.parentWorkspace!.key });
  const peek = usePeeks(!touch);
  const roster = useMemo<Roster>(
    () => ({
      leads: new Map(leadGroups.filter((g) => g.items[0]).map((g) => [g.key, g.items[0]!])),
      children: new Map(childGroups.map((g) => [g.key, g.items])),
      filter,
      match,
      hits,
      busy,
      snoozed,
      dense,
      lite,
      touch,
      openWhenReady,
      route,
      look: motionLook,
      stallClock,
      hold: listHold,
      peeks: peek.api,
    }),
    [leadGroups, childGroups, filter, match, hits, busy, snoozed, dense, lite, touch, openWhenReady, route, motionLook, stallClock, listHold, peek.api],
  );
  const total = needs.length + dozing.length + pinned.length + groups.reduce((n, g) => n + g.items.length, 0);
  // While filtering, folded groups open so their matches show; the fold itself isn't changed.
  const folded = (id: string) => !filter && collapsedList.includes(id);

  // "Next waiting" walks "Needs you" from the open thread, wrapping.
  const nextKey = nextInList(
    needs.map((r) => r.key),
    active.workspace?.key ?? null,
  );
  const nextRef = nextKey ? (needs.find((r) => r.key === nextKey) ?? null) : null;

  // The first time the list fills, headers and rows slide in, top to bottom: as the intro's veil
  // lifts when it plays, not underneath it.
  const held = useStageHeld();
  const booting = useBoot(total > 0 && !held);
  const order = useMemo(() => {
    if (!booting) return null;
    const m = new Map<string, number>();
    let i = 0;
    const section = (id: string, refs: readonly WorkspaceRef[], limit = Infinity) => {
      if (refs.length === 0) return;
      m.set(`s:${id}`, i++);
      if (folded(id)) return;
      for (const r of refs.slice(0, limit)) m.set(r.key, i++);
    };
    section("needs", needs);
    section("snoozed", dozing);
    section("pinned", pinned);
    for (const g of groups) section(listBy === "time" ? `t:${g.key}` : `p:${g.key}`, g.items, listBy === "project" ? PROJECT_LIMIT : g.key === "week" || g.key === "earlier" ? TIME_LIMIT : Infinity);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booting, needs, dozing, pinned, groups, listBy, collapsedList, filter]);

  // Phones: a thread that changes places (it needs you now, you prompted it) glides there. Web
  // would need to measure the rows (FLIP), which a React Native view can't; it moves at once.
  // Not while the list boots: the rows are sliding in already.
  const shape = `${listBy}|${[needs, dozing, pinned, ...groups.map((g) => g.items)].map((l) => l.map((r) => r.key).join(",")).join("|")}`;
  const lastShape = useRef(shape);
  if (lastShape.current !== shape) {
    lastShape.current = shape;
    if (!WEB && !reduce && !booting) LayoutAnimation.configureNext(REORDER);
  }

  // ── Roving focus (4.15): one Tab stop, arrows move, Home and End jump (web) ──
  const stopNodes = useRef(new Map<string, { focus?: () => void }>());
  const sectionKeys = useRef(new Map<string, string>());
  const [lastStop, setLastStop] = useState<string | null>(null);
  const [, bumpStops] = useState(0);
  const kidKeys = (ref: WorkspaceRef) => [ref.key, ...(roster.children.get(ref.key) ?? []).map((k) => k.key)];
  const stopOrder = (): string[] => {
    const out: string[] = [];
    const section = (id: string, rows: readonly string[]) => {
      out.push(`s:${id}`);
      if (!folded(id)) out.push(...rows);
    };
    if (needs.length) section("needs", needs.map((r) => r.key));
    if (dozing.length) section("snoozed", dozing.map((r) => r.key));
    if (pinned.length) section("pinned", pinned.flatMap(kidKeys));
    for (const g of groups) {
      const id = listBy === "time" ? `t:${g.key}` : `p:${g.key}`;
      section(id, (sectionKeys.current.get(id) ?? "").split("\u0001").filter(Boolean));
    }
    return out;
  };
  // The callbacks never change, so a row isn't re-registered on every arrow key; only `stop` moves.
  const register = useCallback((key: string, node: unknown) => {
    if (node) stopNodes.current.set(key, node as { focus?: () => void });
    else stopNodes.current.delete(key);
  }, []);
  const publish = useCallback((id: string, keys: readonly string[] | null) => {
    const joined = keys ? keys.join("") : null;
    if (joined === null) {
      if (sectionKeys.current.delete(id)) bumpStops((n) => n + 1);
    } else if (sectionKeys.current.get(id) !== joined) {
      sectionKeys.current.set(id, joined);
      bumpStops((n) => n + 1);
    }
  }, []);
  const stopKey = WEB ? tabStop(stopOrder(), lastStop, openWorkspaceKey) : null;
  const rove = useMemo<Rove>(() => ({ stop: stopKey, focused: setLastStop, register, publish }), [stopKey, register, publish]);
  const onKeys = (e: { key: string; target?: unknown; preventDefault?: () => void }) => {
    if (!isRovingKey(e.key)) return;
    // Only from a row or a header: an arrow in the filter or a project's composer is its own.
    const from = [...stopNodes.current].find(([, node]) => node === e.target)?.[0];
    if (from === undefined) return;
    e.preventDefault?.();
    const next = rovingMove(stopOrder(), from, e.key as RovingKey);
    if (!next) return;
    setLastStop(next);
    stopNodes.current.get(next)?.focus?.();
  };
  const rootRef = useRef<View>(null);

  const clearAll = () => {
    setQuery("");
    setShow("all");
  };

  // Under the intro the rows aren't mounted yet, so they slide in once it lifts.
  if (held) return <View testID={chrome ? SIDE_MARK : undefined} style={{ flex: 1 }} />;

  return (
    <RosterContext.Provider value={roster}>
      <BootContext.Provider value={order}>
        <RovingContext.Provider value={rove}>
        <View ref={rootRef} testID={chrome ? SIDE_MARK : undefined} collapsable={false} style={{ flex: 1 }}>
          {chrome ? (
            <>
              <SideBrand c={c} compact={layout.compact} />
              <NewThreadRow
                c={c}
                compact={layout.compact}
                tuned={!!filter || show !== "all" || listBy !== "time" || dense}
                menu={(close) => (
                  <ViewMenu
                    c={c}
                    query={query}
                    setQuery={setQuery}
                    close={close}
                    options={
                      <ViewOptions
                        c={c}
                        listBy={listBy}
                        dense={dense}
                        show={show}
                        onListBy={(v) => morph(() => saveLook({ listBy: v }))}
                        onDense={() => morph(() => saveLook({ dense: !dense }))}
                        onShow={(v) => morph(() => setShow(v))}
                      />
                    }
                  />
                )}
              />
            </>
          ) : (
            <ListBar
              c={c}
              query={query}
              setQuery={setQuery}
              compact={layout.compact}
              tuned={show !== "all" || listBy !== "time" || !dense}
              options={
                <ViewOptions
                  c={c}
                  listBy={listBy}
                  dense={dense}
                  show={show}
                  onListBy={(v) => morph(() => saveLook({ listBy: v }))}
                  onDense={() => morph(() => saveLook({ dense: !dense }))}
                  onShow={(v) => morph(() => setShow(v))}
                />
              }
            />
          )}
          <ScrollView
            testID="faro-side-list"
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom: 22 }}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={100}
            onScroll={() => {
              if (peek.target && !peek.engaged) peek.api.close();
            }}
          >
            {/* The keys are read here, on a plain View: it passes them through on web. */}
            <View {...(WEB ? ({ onKeyDown: onKeys } as object) : null)}>
            {(filter || show !== "all") && total === 0 ? (
              <EmptyState c={c} art="compass" compact title={t("No matching threads")} action={{ label: t("Clear filter"), icon: "X", onPress: clearAll }} />
            ) : null}
            {needs.length > 0 ? (
              <Group
                id="needs"
                title={t("Needs you")}
                tone={c.statusWarning}
                count={needs.length}
                c={c}
                fills={fills}
                collapsed={folded("needs")}
                toggle={toggle}
                trailing={
                  <>
                    <RowButton c={c} size={24} ink={faint(c)} icon="Inbox" label={t("Inbox")} onPress={() => openFaro("inbox")} />
                    <RowButton
                      c={c}
                      size={24}
                      ink={faint(c)}
                      icon="CornerDownRight"
                      label={t("Next waiting")}
                      shortcut="Ctrl Shift ."
                      disabled={!nextRef}
                      onPress={() => {
                        if (nextRef) open(nextRef);
                      }}
                    />
                  </>
                }
              >
                {needs.map((ref) => (
                  <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />
                ))}
              </Group>
            ) : null}
            {dozing.length > 0 ? (
              <Group id="snoozed" title={t("Snoozed")} count={dozing.length} c={c} fills={fills} collapsed={folded("snoozed")} toggle={toggle}>
                {dozing.map((ref) => (
                  <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} inbox />
                ))}
              </Group>
            ) : null}
            {pinned.length > 0 ? (
              <Group id="pinned" title={t("Pinned")} count={pinned.length} c={c} fills={fills} collapsed={folded("pinned")} toggle={toggle}>
                {pinned.map((ref) => (
                  <WorkspaceRow key={ref.key} reference={ref} c={c} fills={fills} active={active.workspace} open={open} />
                ))}
              </Group>
            ) : null}
            {listBy === "time"
              ? groups.map((group) => (
                  <TimeGroup key={group.key} group={group} c={c} fills={fills} active={active.workspace} open={open} collapsed={folded(`t:${group.key}`)} toggle={toggle} />
                ))
              : groups.map((group) => (
                  <ProjectGroup key={group.key} group={group} c={c} fills={fills} active={active.workspace} open={open} collapsed={folded(`p:${group.key}`)} toggle={toggle} />
                ))}
            </View>
          </ScrollView>
          {/* The new order waits behind a pill that floats over the list: nothing moves to make room. */}
          {heldView.waits ? <OrderPill c={c} onShow={listHold.pressed} top={chrome ? 86 : 42} /> : null}
          <PeekOverlay peeks={peek} c={c} rootRef={rootRef} touch={touch} compact={layout.compact} onOpen={(a) => navigation.openAgent(a.ref)} />
          {/* The sidebar spans hosts and has no host of its own; its RPCs go to the one it was loaded from. */}
          {chrome ? <SideFoot c={c} hostId={dockHost} /> : dockHost ? <FleetDock c={c} hostId={dockHost} /> : null}
        </View>
        </RovingContext.Provider>
      </BootContext.Provider>
    </RosterContext.Provider>
  );
}
