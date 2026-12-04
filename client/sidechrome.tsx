import { findSvgIconProblem } from "@getpaseo/plugin";
import { useAgents, useHosts, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { faroDevice } from "../shared/contracts";
import { FARO_VERSION } from "../shared/version";
import { readSnooze } from "../shared/waiting";
import { FaroLogo } from "./art";
import { QuotaPill } from "./fleet";
import { useHere } from "./here";
import { useT } from "./i18n";
import { useTooltip } from "./motion";
import { openFaro, openFaroSettings, useThisHost } from "./nav";
import { POP_PAD, PopDivider, PopHeader, PopRow, Popover } from "./popover";
import { SANS, agentBucket, alpha, isLight, isListed, neutral, type Colors, type Hover } from "./tokens";
import { useEase } from "./ui";
import { openExternal, pickSurfaceHost, routeOnScreen, pluginSideRows, pressPaseo, showPaseoShortcuts, toggleSidebar, type SideRow } from "./web";

/**
 * The prototype's sidebar top and foot (web): the Faro menu with Search, Mission Control and Hide
 * sidebar beside it, "New thread" with the view menu, and Settings with the quota pill at the
 * foot. Paseo's own rows above and below Faro's view step out of sight (web.ts applySideChrome);
 * everything they did stays one press away in the Faro menu. On phones Paseo's rows stay.
 */

const WEB = Platform.OS === "web";
const CHANGELOG = "https://github.com/ba-hc/paseo-faro/blob/main/CHANGELOG.md";

/** Faro draws the sidebar's top and foot: web, unless switched off in Settings. */
export function useSideChrome(): boolean {
  const device = useSettings(faroDevice);
  const on = device.status === "ready" ? device.values.sideChrome !== false : true;
  return WEB && on;
}

const faint = (c: Colors) => alpha(c.foreground, isLight(c.surface0) ? 0.56 : 0.46);

/** The prototype's `.ib`: 28px, radius 8, a 16px icon in the second ink; it dips to .92 while pressed. */
export function SideIconButton({
  c,
  icon,
  label,
  shortcut,
  onPress,
  on = false,
  tone,
  dot = null,
  anchor,
}: {
  c: Colors;
  icon: string;
  label: string;
  shortcut?: string;
  onPress: () => void;
  /** Its place is open (Mission Control), or its menu is. */
  on?: boolean;
  /** The icon's colour when the view it opens isn't the default one. */
  tone?: string;
  /** A small dot at the top right: something waits there. */
  dot?: string | null;
  anchor?: RefObject<View | null>;
}) {
  const tip = useTooltip(c, label, shortcut);
  const ease = useEase("background-color, transform", 160);
  const n = neutral(isLight(c.surface0));
  return (
    <View ref={anchor} collapsable={false}>
      <Pressable
        {...tip}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }} aria-selected={on}
        hitSlop={2}
        onPress={onPress}
        style={(s) => [
          {
            width: 28,
            height: 28,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: on ? n.sel : (s as Hover).hovered ? n.hover : "transparent",
            transform: [{ scale: s.pressed ? 0.92 : 1 }],
          } as ViewStyle,
          ease,
        ]}
      >
        {(s) => (
          <>
            <Icon name={icon} size={16} color={tone ?? (on || (s as Hover).hovered ? c.foreground : c.foregroundMuted)} />
            {dot ? (
              <View
                style={{
                  position: "absolute",
                  top: 4,
                  right: 4,
                  width: 7,
                  height: 7,
                  borderRadius: 3.5,
                  backgroundColor: dot,
                  borderWidth: 1.5,
                  borderColor: isLight(c.surface0) ? "rgba(246, 245, 243, 0.95)" : "rgba(24, 24, 28, 0.95)",
                }}
              />
            ) : null}
          </>
        )}
      </Pressable>
    </View>
  );
}

/** The sidebar's top line: Faro ⌄, then Search, Mission Control (amber dot when a card waits) and Hide sidebar. */
export function SideBrand({ c, compact }: { c: Colors; compact: boolean }) {
  const t = useT();
  const here = useHere();
  const [menu, setMenu] = useState(false);
  const anchor = useRef<View>(null);
  const ease = useEase("background-color", 180);
  const n = neutral(isLight(c.surface0));
  // The logo's lamp pulses while any agent works; the dot says a card on the board waits on you.
  const running = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "running" }).length > 0;
  const waits = useAgents({ where: (a) => isListed(a) && agentBucket(a) === "needs" && !readSnooze(a.metadata) }).length > 0;
  return (
    <View style={{ height: 44, flexDirection: "row", alignItems: "center", gap: 1, paddingHorizontal: 8 }}>
      <View ref={anchor} collapsable={false}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Faro menu")}
          accessibilityState={{ expanded: menu }} aria-expanded={menu}
          onPress={() => setMenu((v) => !v)}
          style={(s) => [
            {
              height: 32,
              flexDirection: "row",
              alignItems: "center",
              gap: 9,
              paddingLeft: 5,
              paddingRight: 7,
              borderRadius: 9,
              backgroundColor: menu || (s as Hover).hovered ? n.hover : "transparent",
            } as ViewStyle,
            ease,
          ]}
        >
          <FaroLogo size={22} busy={running} />
          <Text style={{ color: c.foreground, fontSize: 14.5, fontWeight: "600", letterSpacing: -0.29, fontFamily: SANS }}>Faro</Text>
          <View style={{ marginLeft: -4, transform: [{ rotate: menu ? "180deg" : "0deg" }] }}>
            <Icon name="ChevronDown" size={11} color={faint(c)} />
          </View>
        </Pressable>
      </View>
      <View style={{ flex: 1 }} />
      <SideIconButton c={c} icon="Search" label={t("Search")} shortcut="Ctrl K" onPress={() => void pressPaseo("sidebar-search")} />
      <SideIconButton
        c={c}
        icon="LayoutGrid"
        label={t("Mission Control")}
        shortcut="Ctrl M"
        on={here.screen === "mission"}
        dot={waits ? c.statusWarning : null}
        onPress={() => openFaro("mission")}
      />
      <SideIconButton c={c} icon="PanelLeft" label={t("Hide sidebar")} shortcut="Ctrl B" onPress={() => void toggleSidebar()} />
      <Popover c={c} open={menu} onClose={() => setMenu(false)} anchor={anchor} width={270} maxHeight={600} compact={compact} label={t("Faro menu")}>
        <BrandMenu c={c} close={() => setMenu(false)} />
      </Popover>
    </View>
  );
}

const HOST_STATUS: Readonly<Record<string, string>> = { connecting: "connecting", offline: "offline", error: "error", idle: "asleep" };

/** A plugin row's own icon, recoloured to the menu's ink; Lucide's puzzle piece when it won't render. */
function rowIcon(svg: string | null, color: string): string | { svg: string } {
  if (!svg) return "Puzzle";
  let s = svg
    .replace(/\s(class|style|focusable|tabindex|aria-[\w-]+|data-[\w-]+)="[^"]*"/g, "")
    .replace(/\s(stroke)="(?!none)[^"]*"/g, ` $1="${color}"`)
    .replace(/\s(fill)="(?!none|transparent)[^"]*"/g, ` $1="${color}"`);
  if (!/xmlns=/.test(s)) s = s.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  return findSvgIconProblem(s) ? "Puzzle" : { svg: s };
}

function MenuLine({ c, icon, label, right, onPress }: { c: Colors; icon: string | { svg: string }; label: string; right?: string | null; onPress: () => void }) {
  return (
    <PopRow c={c} label={label} check={false} height={32} onPress={onPress}>
      {typeof icon === "string" ? <Icon name={icon} size={15} color={c.foregroundMuted} /> : <Icon icon={icon} size={15} color={c.foregroundMuted} />}
      <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, fontFamily: SANS }}>
        {label}
      </Text>
      {right ? <Text style={{ color: faint(c), fontSize: 11.5, fontFamily: SANS }}>{right}</Text> : null}
    </PopRow>
  );
}

/**
 * The Faro menu: your hosts, Paseo's own places (New workspace, History, Schedules, Add project),
 * the rows other plugins put in the sidebar, then What's new, Keyboard shortcuts, Language, Help.
 * Each runs once the menu has closed, so a menu it opens isn't closed with it.
 */
function BrandMenu({ c, close }: { c: Colors; close: () => void }) {
  const t = useT();
  const hosts = useHosts();
  const mine = useThisHost();
  // The host on screen, read as the menu opens; else the one this copy of Faro serves.
  const me = useMemo(() => routeOnScreen()?.host ?? mine, [mine]);
  const device = useSettings(faroDevice);
  const lang = device.status === "ready" ? device.values.language : "en";
  // Read when the menu opens: what other plugins show changes rarely, and the rows are hidden.
  const rows = useMemo<SideRow[]>(() => pluginSideRows(), []);
  const later = (fn: () => void) => {
    close();
    setTimeout(fn, 170);
  };
  const press = (id: string) => later(() => void pressPaseo(id));
  const setLanguage = () => {
    if (device.status !== "ready") return;
    void device.save({ ...device.values, language: lang === "es" ? "en" : "es" }, device.revision).catch(() => undefined);
  };
  return (
    <ScrollView contentContainerStyle={{ padding: POP_PAD }}>
      {hosts.length > 0 ? <PopHeader c={c} title={t("Hosts")} /> : null}
      {hosts.map((h) => (
        <PopRow
          key={h.serverId}
          c={c}
          label={h.label}
          height={32}
          selected={h.serverId === me}
          onPress={() =>
            h.serverId === me
              ? close()
              : later(() => {
                  if (!pickSurfaceHost(h.label)) void pressPaseo("sidebar-hosts-trigger");
                })
          }
        >
          <View style={{ width: 15, alignItems: "center" }}>
            <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: h.status === "online" ? c.statusSuccess : h.status === "connecting" ? c.statusWarning : faint(c) }} />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, fontFamily: SANS }}>
            {h.label}
          </Text>
          {h.status !== "online" && HOST_STATUS[h.status] ? <Text style={{ color: faint(c), fontSize: 11.5, fontFamily: SANS }}>{t(HOST_STATUS[h.status]!)}</Text> : null}
        </PopRow>
      ))}
      {hosts.length > 0 ? <PopDivider c={c} /> : null}
      <MenuLine c={c} icon="Plus" label={t("New workspace")} right="Ctrl N" onPress={() => press("sidebar-global-new-workspace")} />
      <MenuLine c={c} icon="History" label={t("History")} onPress={() => press("sidebar-sessions")} />
      <MenuLine c={c} icon="CalendarClock" label={t("Schedules")} onPress={() => press("sidebar-schedules")} />
      <MenuLine c={c} icon="FolderPlus" label={t("Add project")} onPress={() => press("sidebar-add-project")} />
      {rows.length > 0 ? (
        <>
          <PopDivider c={c} />
          <PopHeader c={c} title={t("Plugins")} />
          {rows.map((r) => (
            <MenuLine key={r.id} c={c} icon={rowIcon(r.svg, c.foregroundMuted)} label={r.label} onPress={() => press(r.id)} />
          ))}
        </>
      ) : null}
      <PopDivider c={c} />
      <MenuLine c={c} icon="Sparkles" label={t("What's new in {v}", { v: FARO_VERSION.split(".").slice(0, 2).join(".") })} onPress={() => later(() => void openExternal(CHANGELOG))} />
      <MenuLine c={c} icon="Keyboard" label={t("Keyboard shortcuts")} right="?" onPress={() => later(showPaseoShortcuts)} />
      <MenuLine c={c} icon="Languages" label={t("Language")} right={lang === "es" ? "Español" : "English"} onPress={setLanguage} />
      <MenuLine c={c} icon="SlidersHorizontal" label={t("Faro settings")} onPress={() => later(openFaroSettings)} />
      <MenuLine c={c} icon="LifeBuoy" label={t("Help")} onPress={() => press("sidebar-help")} />
      <PopDivider c={c} />
      <Text style={{ paddingHorizontal: 8, paddingTop: 3, paddingBottom: 5, color: faint(c), fontSize: 11, fontFamily: SANS }}>{`Faro ${FARO_VERSION}`}</Text>
    </ScrollView>
  );
}

/** "New thread" (Faro's Home) and the view menu, under the top line. */
export function NewThreadRow({ c, compact, tuned, menu }: { c: Colors; compact: boolean; tuned: boolean; menu: (close: () => void) => ReactNode }) {
  const t = useT();
  const here = useHere();
  const [open, setOpen] = useState(false);
  const anchor = useRef<View>(null);
  const ease = useEase("background-color, transform", 180);
  const n = neutral(isLight(c.surface0));
  const on = here.screen === "home";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("New thread")}
        accessibilityState={{ selected: on }} aria-selected={on}
        onPress={() => openFaro("home")}
        style={(s) => [
          {
            flex: 1,
            height: 30,
            flexDirection: "row",
            alignItems: "center",
            gap: 9,
            paddingHorizontal: 8,
            borderRadius: 8,
            backgroundColor: on ? n.sel : (s as Hover).hovered ? n.hover : "transparent",
            transform: [{ scale: s.pressed ? 0.985 : 1 }],
          } as ViewStyle,
          ease,
        ]}
      >
        <Icon name="SquarePen" size={16} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, letterSpacing: -0.08, fontFamily: SANS }}>
          {t("New thread")}
        </Text>
      </Pressable>
      {/* Lit while the list is tuned (dense, filtered, a Show or a Group), as the prototype's view button. */}
      <SideIconButton c={c} icon="ListFilter" label={t("Filter and view")} on={open || tuned} anchor={anchor} onPress={() => setOpen((v) => !v)} />
      <Popover c={c} open={open} onClose={() => setOpen(false)} anchor={anchor} width={288} maxHeight={360} align="end" compact={compact} label={t("Filter and view")}>
        {menu(() => setOpen(false))}
      </Popover>
    </View>
  );
}

/** The foot: Settings, then the quota pill. A hairline above, as the prototype's inset shadow. */
export function SideFoot({ c, hostId }: { c: Colors; hostId: string | null }) {
  const t = useT();
  const device = useSettings(faroDevice);
  const openRouting = () => {
    if (device.status === "ready" && device.values.settingsTab !== "routing") void device.save({ ...device.values, settingsTab: "routing" }, device.revision).catch(() => undefined);
    openFaroSettings();
  };
  return (
    <View
      style={{
        height: 48,
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        paddingHorizontal: 8,
        borderTopWidth: 0.5,
        borderTopColor: neutral(isLight(c.surface0)).line2,
      }}
    >
      <SideIconButton c={c} icon="Settings" label={t("Settings")} shortcut="Ctrl ," onPress={() => (pressPaseo("sidebar-settings") ? undefined : openFaroSettings())} />
      {hostId ? <QuotaPill c={c} hostId={hostId} onRouting={openRouting} /> : null}
    </View>
  );
}
