import { useSettings, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { createContext, useCallback, useContext, useEffect } from "react";
import { Platform } from "react-native";
import { faroSettings, type RoutePickOut } from "../../shared/contracts";
import { R, alpha, isLight, isStepped, neutral, type Colors } from "../tokens";
import { useLiteEffects } from "../ui";
import { bubbledPress, lastActive } from "../logic";
import type { Matcher } from "../fuzzy";
import type { MotionLook } from "../glyph-state";
import type { PeekApi } from "../peek";

export const WEB = Platform.OS === "web";
export const KEY_SEP = "\u0001";
export const byRecency = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) => lastActive(b).localeCompare(lastActive(a));
export const PROJECT_LIMIT = 5;
/** This week and Earlier can run long: the first few, then "n older". */
export const TIME_LIMIT = 8;

// ── Buttons inside pressable rows ─────────────────────────────────────────────────────────────

/**
 * When a button inside a row or a group header was last pressed. The row's own press that comes
 * with that same click is ignored, so "+" never also folds its project and Pin never also opens
 * the thread, whether or not the platform lets the press bubble. It is ignored once and only
 * within the same click: the next click is yours, even on the row just below.
 */
let innerPressAt = 0;
export type PressEvent = { stopPropagation?: () => void } | undefined;

export function inner(fn: () => void) {
  return (e?: PressEvent) => {
    e?.stopPropagation?.();
    innerPressAt = Date.now();
    fn();
  };
}

export function outer(fn: () => void) {
  return () => {
    const bubbled = bubbledPress(Date.now(), innerPressAt);
    innerPressAt = 0;
    if (bubbled) return;
    fn();
  };
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The prototype's corners (10 a row, 8 a header, 7 a small line), or the theme's own control
 * radius when Pixel steps every corner down.
 */
export const corner = (px: number) => (isStepped() ? Math.min(px, R.control) : px);

/** The quietest ink: times, counts, carets and the project on a row's meta line. */
export const faint = (c: Colors) => alpha(c.foreground, isLight(c.surface0) ? 0.56 : 0.46);

/** Light effects (Settings → Appearance) hold looping motion still: the spinners stop turning. */
export function useLite(): boolean {
  const settings = useSettings(faroSettings);
  const effects = settings.status === "ready" ? settings.values.effects : "auto";
  return useLiteEffects(effects);
}

// ── Sidebar view context: shared fills, roster subscriptions, roving focus ────────────────────

export type Fills = { selected: string; hover: string };

/** The prototype's neutral washes: the open thread a shade deeper than a hovered one. */
export function fillsFor(c: Colors): Fills {
  const n = neutral(isLight(c.surface0));
  return { selected: n.sel, hover: n.hover };
}

/** What a row shows from its workspace's latest top-level agent. */
export type Lead = {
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

export const NO_LEAD: Lead = { id: null, title: null, reason: null, asks: false, provider: null, model: null, preview: null, wakeAt: null, bg: 0, lastAt: null, soft: 0, softWaits: false };

export const sameLead = (a: Lead | null, b: Lead | null) =>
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

export type RouteFn = (input: { text: string }) => Promise<{ kind: string; picks: RoutePickOut[]; blocked: string[] }>;

/**
 * What every row needs from the collections, read once by the view instead of once per row: the
 * latest top-level agent of each workspace and the children of each workspace.
 */
export type Roster = {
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

export const RosterContext = createContext<Roster>({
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

export type Rove = {
  /** The stop Tab lands on; every other stop is tabIndex -1. */
  stop: string | null;
  /** A stop took focus (Tab, a click or an arrow). */
  focused(key: string): void;
  register(key: string, node: unknown): void;
  /** A section says which rows it shows now (null when it goes). */
  publish(id: string, keys: readonly string[] | null): void;
};

export const RovingContext = createContext<Rove>({ stop: null, focused: () => undefined, register: () => undefined, publish: () => undefined });

/** What a row or a header spreads on its Pressable to be a stop: web only (a phone has no Tab). */
export function useStop(key: string): Record<string, unknown> {
  const rove = useContext(RovingContext);
  const { register } = rove;
  // Hang on `register`, not the whole context value: the value changes with every stop move, and
  // a fresh ref callback re-registers (null, then the node) on every row each time.
  const ref = useCallback((node: unknown) => register(key, node), [register, key]);
  if (!WEB) return {};
  return { ref, tabIndex: rove.stop === key ? 0 : -1, onFocus: () => rove.focused(key) };
}

/** Tells the list which rows a section shows (folded: none), so the arrows know their way. */
export function usePublishKeys(id: string, keys: readonly string[]): void {
  const { publish } = useContext(RovingContext);
  const joined = keys.join(KEY_SEP);
  useEffect(() => {
    publish(id, keys);
    return () => publish(id, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, joined, publish]);
}
