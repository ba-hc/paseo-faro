import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useAgents,
  useRpc,
  useSettings,
  useWorkspaces,
  type PluginSidebarItemProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { autoSweep, faroSettings, readScenery, readWallpaper, reportPresence, wallpaperKey } from "../../shared/contracts";
import { MONO, agentBucket, byActivity, isLight, isListed, workspaceBucket } from "../tokens";
import { waitsOnAnswer } from "../../shared/recap";
import { readSnooze } from "../../shared/waiting";
import { StatusSquare } from "../ui";
import { useT } from "../i18n";
import { ChimeWatcher } from "../chime";
import { AttentionWatcher } from "../notice";
import { setCardsEnabled, setThisHost } from "../nav";
import { activeFaroTheme, applyAtmosphere, applyChrome, applyScenery, rememberIntro, rememberedIntro, setAppQueryClient, setTitleBadge, syncLook, watchBusy, watchPresence } from "../web";
import { FaroIntro } from "../intro";
import { FaroFeeds, useInbox } from "../inbox";
import { levelRank } from "../../shared/interrupt";
import { usePendingArchives } from "../pending";
import { FaroLogo } from "../art";
import { Braille } from "../braille";
import { isSettled } from "../attention";
import { useMotionLook } from "../glyphs";
import { setHere } from "../here";
import { useDensityFeed } from "../density";
import { byRecency, useLite } from "./roster";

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
  const lite = useLite();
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

  // Two one-time fixes in one save: two saves on the same revision raced, and the second lost.
  // 1.12: the old default backdrop (the painting) becomes the new one (the painting as dots), once.
  // A backdrop you picked yourself (fields, plain) stays.
  // The digest keeps quiet at night in the user's zone, so the first device that opens Faro tells it.
  useEffect(() => {
    if (settings.status !== "ready") return;
    const v = settings.values;
    let patch: Partial<typeof v> = {};
    if (v.lookVersion < 2) patch = { backdrop: v.backdrop === "painting" ? "dots" : v.backdrop, lookVersion: 2 };
    if (!v.timeZone) {
      let zone = "";
      try {
        zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
      } catch {
        zone = "";
      }
      if (zone) patch = { ...patch, timeZone: zone };
    }
    if (Object.keys(patch).length === 0) return;
    void settings.save({ ...v, ...patch }, settings.revision).catch(() => undefined);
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
        // No fingerprint: fall back to the theme's painting rather than waiting on it forever.
        .catch(() => !cancelled && setCustomKey((k) => (k === undefined ? null : k)));
    void check();
    const timer = setInterval(check, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [revision, fingerprint, wantsCustom]);

  // Nothing loads before settings are ready and the custom image is known (null = none): a
  // default painting fetched on the defaults was thrown away a moment later for the real one.
  const lookReady = settings.status === "ready";
  useEffect(() => {
    if (!pictured) {
      setImage(null);
      return;
    }
    if (!lookReady || customKey === undefined) return;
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
  }, [pictured, lookReady, customKey, faroTheme?.scenery, fetchCustom, fetchScenery]);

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
  void effects;

  // Home's row is always mounted, so it also carries the chime, the in-app notices and the intro.
  return (
    <>
      <FaroFeeds />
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
