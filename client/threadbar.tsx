import type { PluginButtonIconProps, PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Text, View } from "react-native";
import { openSide } from "./btw";
import { DensityContent, useDensityFeed } from "./density";
import { StateGlyph, useMotionLook } from "./glyphs";
import { useT } from "./i18n";
import { useSoleOwner } from "./owner";
import { askPanelTab } from "./panel-tab";
import { SANS, isListed } from "./tokens";
import { useNow } from "./ui";
import { clockOf, compact, rowTitle } from "./logic";
import { applyHeaderLook, setCrumbTitles } from "./web";

/**
 * The prototype's thread header: the status pill ("Working 4:20"), then Transcript (Everything,
 * Hide passing steps, Zen), Side chat, and the diff pill ("+206 −322", Review changes) that opens
 * the Overview on Changes. One set per workspace, as the status island does; Paseo draws only the
 * open workspace's. Each icon is a component with a `faro-hb-*` mark, so the web styles can give
 * Faro's buttons the prototype's quiet look without touching anyone else's.
 */

type Host = Pick<PluginClientContext, "addHeaderButton" | "openPanel">;
let host: Host | null = null;
const listeners = new Set<() => void>();

export function setThreadBarHost(client: Host | null): () => void {
  host = client;
  for (const l of Array.from(listeners)) l();
  return () => {
    if (host === client) host = null;
    for (const l of Array.from(listeners)) l();
  };
}

// Stable subscribe/read functions: inline arrows would resubscribe on every render.
const subscribeHost = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const readHost = (): Host | null => host;
const readNoHost = (): Host | null => null;
const useHost = (): Host | null => useSyncExternalStore(subscribeHost, readHost, readNoHost);

const MAX = 60;
const safeId = (id: string) => id.toLowerCase().replace(/[^a-z0-9-]/g, "-");

// ── What each workspace's header shows, kept by the host and read by the icons ──

type WorkState = { kind: "run" | "wait" | "bad"; since: number | null };
type Bar = { add: number; del: number; state: WorkState | null };
const EMPTY: Bar = { add: 0, del: 0, state: null };
const bars = new Map<string, Bar>();
const barListeners = new Set<() => void>();

function sameBar(a: Bar | undefined, b: Bar): boolean {
  return !!a && a.add === b.add && a.del === b.del && a.state?.kind === b.state?.kind && a.state?.since === b.state?.since;
}
function setBars(next: Map<string, Bar>): void {
  let changed = next.size !== bars.size;
  for (const [id, b] of next) if (!sameBar(bars.get(id), b)) changed = true;
  if (!changed) return;
  bars.clear();
  for (const [id, b] of next) bars.set(id, b);
  for (const l of Array.from(barListeners)) l();
}
const subscribeBars = (fn: () => void): (() => void) => {
  barListeners.add(fn);
  return () => {
    barListeners.delete(fn);
  };
};
const readNoBar = (): Bar => EMPTY;
function useBar(id: string): Bar {
  const read = useCallback(() => bars.get(id) ?? EMPTY, [id]);
  return useSyncExternalStore(subscribeBars, read, readNoBar);
}

const GREEN = "#4CC27A";
const RED = "#F0616D";
const AMBER = "#E8A23B";

function Mark({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <View testID={`faro-hb-${kind}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {children}
    </View>
  );
}

type Icons = {
  State: ComponentType<PluginButtonIconProps>;
  Tx: ComponentType<PluginButtonIconProps>;
  Side: ComponentType<PluginButtonIconProps>;
  Diff: ComponentType<PluginButtonIconProps>;
};
const iconCache = new Map<string, Icons>();
/** What each registration was last told, per button, so an unchanged patch isn't sent again. */
const sentPatches = new WeakMap<object, Record<string, string>>();

/** Stable icon components per workspace: a new identity would rebuild the button. */
function iconsFor(id: string): Icons {
  const had = iconCache.get(id);
  if (had) return had;
  function State({ theme }: PluginButtonIconProps) {
    const t = useT();
    const bar = useBar(id);
    const look = useMotionLook();
    const live = bar.state?.kind === "run";
    const now = useNow(1000, live);
    const c = theme.colors;
    if (!bar.state) return <Mark kind="state">{null}</Mark>;
    const label = bar.state.kind === "run" ? t("Working") : bar.state.kind === "wait" ? t("Needs you") : t("Failed");
    const tone = bar.state.kind === "run" ? c.foreground : bar.state.kind === "wait" ? (c.statusWarning ?? AMBER) : (c.statusDanger ?? RED);
    return (
      <Mark kind="state">
        <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
          <StateGlyph kind={bar.state.kind} c={c} seed={id} look={look} />
        </View>
        <Text numberOfLines={1} style={{ color: tone, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
          {label}
          {live && bar.state.since ? <Text style={{ color: c.foregroundMuted, fontVariant: ["tabular-nums"] }}>{`  ${clockOf(now - bar.state.since)}`}</Text> : null}
        </Text>
      </Mark>
    );
  }
  function Tx({ size, theme }: PluginButtonIconProps) {
    const density = useDensityFeed();
    const name = density === "zen" ? "Flower2" : density === "quiet" ? "EyeOff" : "Rows3";
    return (
      <Mark kind="tx">
        <Icon name={name} size={size} color={theme.colors.foregroundMuted} />
      </Mark>
    );
  }
  function Side({ size, theme }: PluginButtonIconProps) {
    return (
      <Mark kind="side">
        <Icon name="MessageCircle" size={size} color={theme.colors.foregroundMuted} />
      </Mark>
    );
  }
  function Diff({ size, theme }: PluginButtonIconProps) {
    const bar = useBar(id);
    const c = theme.colors;
    return (
      <Mark kind="diff">
        <Icon name="GitCompareArrows" size={size - 1} color={c.foregroundMuted} />
        <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: "500", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
          <Text style={{ color: c.statusSuccess ?? GREEN }}>{`+${compact(bar.add)}`}</Text>
          <Text style={{ color: c.statusDanger ?? RED }}>{` −${compact(bar.del)}`}</Text>
        </Text>
      </Mark>
    );
  }
  const made = { State, Tx, Side, Diff };
  iconCache.set(id, made);
  return made;
}

type Set4 = { state: PluginButtonRegistration; tx: PluginButtonRegistration; side: PluginButtonRegistration; diff: PluginButtonRegistration };
const removeAll = (set: Set4) => {
  set.state.remove();
  set.tx.remove();
  set.side.remove();
  set.diff.remove();
};

/** Mounted once per client. Draws nothing; keeps the thread header's buttons current. */
export function ThreadBarHost(): null {
  const t = useT();
  // Only the first copy registers: Paseo refuses a second button with the same id.
  const owns = useSoleOwner("threadbar");
  const hostNow = useHost();
  const client = owns ? hostNow : null;
  const workspaces = useWorkspaces({ where: (ws) => !ws.background });
  const ids = useMemo(() => workspaces.slice(0, MAX).map((w) => w.id), [workspaces]);
  // Each workspace's lead agent: Side chat reads the thread it is opened from.
  const leads = useAgents({ where: (a) => isListed(a) && !a.parentAgent && !a.background, groupBy: (a) => a.workspaceId });
  const leadOf = useRef(new Map<string, string>());
  leadOf.current = new Map(leads.filter((g) => g.items[0]).map((g) => [String(g.key), g.items[0]!.id]));
  // The diff and the state of every workspace, read from Paseo's own snapshot.
  const snaps = useWorkspaces({
    where: (ws) => !ws.background,
    groupBy: (ws) => JSON.stringify([ws.id, ws.diffStat?.additions ?? 0, ws.diffStat?.deletions ?? 0, ws.status, ws.statusEnteredAt]),
  });
  useEffect(() => {
    const next = new Map<string, Bar>();
    for (const g of snaps) {
      try {
        const [id, add, del, status, at] = JSON.parse(String(g.key)) as [string, number, number, string, string | null];
        const since = at ? Date.parse(at) : NaN;
        const state: WorkState | null =
          status === "running"
            ? { kind: "run", since: Number.isFinite(since) ? since : null }
            : status === "needs_input"
              ? { kind: "wait", since: null }
              : status === "failed"
                ? { kind: "bad", since: null }
                : null;
        next.set(id, { add, del, state });
      } catch {
        // A key that isn't ours: skip it.
      }
    }
    setBars(next);
  }, [snaps]);

  useEffect(() => {
    applyHeaderLook(true);
    return () => applyHeaderLook(false);
  }, []);

  // The breadcrumb's title: the sidebar's name for the thread, where Paseo shows a branch or folder.
  const named = useWorkspaces({
    where: (ws) => !ws.background,
    groupBy: (ws) => JSON.stringify([ws.id, ws.title, ws.name, ws.branch, ws.kind, ws.directory, ws.projectDisplayName]),
  });
  const leadTitles = useAgents({ where: (a) => isListed(a) && !a.parentAgent && !a.background, groupBy: (a) => `${a.workspaceId}\u0000${a.title ?? ""}` });
  useEffect(() => {
    const leadTitle = new Map<string, string>();
    for (const g of leadTitles) {
      const key = String(g.key);
      const cut = key.indexOf("\u0000");
      const id = key.slice(0, cut);
      if (!leadTitle.has(id)) leadTitle.set(id, key.slice(cut + 1));
    }
    const next = new Map<string, string>();
    for (const g of named) {
      try {
        const [id, title, name, branch, kind, directory, projectDisplayName] = JSON.parse(String(g.key)) as [string, string | null, string, string | null, string, string, string];
        next.set(id, rowTitle({ title, name, branch, kind, directory, projectDisplayName } as Parameters<typeof rowTitle>[0], leadTitle.get(id) || null));
      } catch {
        // A key that isn't ours: skip it.
      }
    }
    setCrumbTitles(next);
  }, [named, leadTitles]);

  const regs = useRef(new Map<string, Set4>());
  const latest = useRef({ t });
  latest.current = { t };
  const idKey = ids.join("|");

  useEffect(() => {
    if (!client) return;
    const all = regs.current;
    for (const id of ids) {
      if (all.has(id)) continue;
      const l = latest.current;
      const icons = iconsFor(id);
      const bar = bars.get(id) ?? EMPTY;
      const sid = safeId(id);
      all.set(id, {
        state: client.addHeaderButton({
          id: `faro-state-${sid}`,
          workspaceId: id,
          button: {
            title: l.t("What the thread is doing"),
            icon: icons.State,
            visible: !!bar.state,
            behavior: { kind: "action", onPress: () => client.openPanel("overview", { workspaceId: id, location: "explorer" }) },
          },
        }),
        tx: client.addHeaderButton({
          id: `faro-tx-${sid}`,
          workspaceId: id,
          button: { title: l.t("Transcript"), icon: icons.Tx, behavior: { kind: "popover", Content: DensityContent } },
        }),
        side: client.addHeaderButton({
          id: `faro-side-${sid}`,
          workspaceId: id,
          button: {
            title: l.t("Side chat"),
            icon: icons.Side,
            behavior: {
              kind: "action",
              onPress: () => {
                const agentId = leadOf.current.get(id);
                if (agentId) openSide({ agentId, workspaceId: id }, "ask");
              },
            },
          },
        }),
        diff: client.addHeaderButton({
          id: `faro-diff-${sid}`,
          workspaceId: id,
          button: {
            title: l.t("Review changes"),
            icon: icons.Diff,
            visible: bar.add + bar.del > 0,
            behavior: {
              kind: "action",
              onPress: () => {
                askPanelTab(id, "changes");
                client.openPanel("overview", { workspaceId: id, location: "explorer" });
              },
            },
          },
        }),
      });
    }
    for (const [id, set] of [...all]) {
      if (ids.includes(id)) continue;
      removeAll(set);
      all.delete(id);
      // The workspace left: its icon components go too, or the cache grows with every one ever seen.
      iconCache.delete(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, idKey]);

  // Visibility follows the state and the diff; titles follow the language. The icons redraw themselves.
  useEffect(() => {
    // Each bar change notifies every workspace; only buttons whose title or visibility moved are
    // sent to the host, so one thread's diff doesn't re-render every header.
    const sync = () => {
      for (const [id, set] of regs.current) {
        const bar = bars.get(id) ?? EMPTY;
        const want = {
          state: { visible: !!bar.state, title: t("What the thread is doing") },
          diff: { visible: bar.add + bar.del > 0, title: t("Review changes") },
          tx: { title: t("Transcript") },
          side: { title: t("Side chat") },
        };
        const prev = sentPatches.get(set) ?? {};
        const next: Record<string, string> = {};
        for (const key of ["state", "diff", "tx", "side"] as const) {
          const patch = want[key];
          const sig = JSON.stringify(patch);
          next[key] = sig;
          if (prev[key] !== sig) set[key].update(patch);
        }
        sentPatches.set(set, next);
      }
    };
    sync();
    barListeners.add(sync);
    return () => {
      barListeners.delete(sync);
    };
  }, [t, client, idKey]);

  useEffect(() => {
    const all = regs.current;
    if (client) return;
    for (const [id, set] of all) {
      removeAll(set);
      iconCache.delete(id);
    }
    all.clear();
  }, [client]);
  useEffect(() => {
    const all = regs.current;
    return () => {
      for (const [id, set] of all) {
        removeAll(set);
        iconCache.delete(id);
      }
      all.clear();
    };
  }, []);
  return null;
}
