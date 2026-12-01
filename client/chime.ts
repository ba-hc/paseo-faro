/**
 * A soft two-note tone when an agent newly needs you or newly finishes unread, while Paseo isn't
 * focused (Settings → Agents & Alerts → Chime). Synthesised with Web Audio: no files, web only.
 * It follows the levels: a passive item never chimes, and Quiet lets only urgent and critical
 * through.
 */
import { useAgents, useSettings, type AgentRef } from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { faroDevice, faroSettings } from "../shared/contracts";
import { deliver, levelFor } from "../shared/interrupt";
import { useInbox, useProjects } from "./inbox";
import { isListed, isUnread } from "./tokens";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface FaroParam {
  value: number;
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
}
interface FaroNode {
  connect(to: FaroNode): void;
  disconnect(): void;
}
interface FaroOsc extends FaroNode {
  type: string;
  frequency: FaroParam;
  start(t: number): void;
  stop(t: number): void;
  onended: (() => void) | null;
}
interface FaroGain extends FaroNode {
  gain: FaroParam;
}
interface FaroAudio {
  state: string;
  currentTime: number;
  destination: FaroNode;
  resume(): Promise<void>;
  createOscillator(): FaroOsc;
  createGain(): FaroGain;
}
type AudioCtor = new () => FaroAudio;
type ChimeGlobal = {
  AudioContext?: AudioCtor;
  webkitAudioContext?: AudioCtor;
  document?: { hasFocus?: () => boolean };
  addEventListener?: (type: string, fn: () => void, opts?: { once?: boolean; capture?: boolean }) => void;
  removeEventListener?: (type: string, fn: () => void, opts?: { capture?: boolean }) => void;
};

const g = globalThis as unknown as ChimeGlobal;
const Ctor: AudioCtor | undefined = Platform.OS === "web" ? (g.AudioContext ?? g.webkitAudioContext) : undefined;

/** Calm pushes: at most one tone per this long, like the pushes it mirrors. */
const CALM_MS = 12_000;
/** State settling after mount (the store fills in): absorbed silently, never chimed. */
const SETTLE_MS = 3_000;

/**
 * The app loads one copy of Faro per connected host, all in one window. They share one audio
 * context and one clock for the last tone, so two hosts never chime twice for the same moment.
 */
type ChimeShared = { ctx: FaroAudio | null; lastTone: number };
const shared = (): ChimeShared => {
  const store = globalThis as unknown as { __faroChime?: ChimeShared };
  return (store.__faroChime ??= { ctx: null, lastTone: 0 });
};
/** Two copies reacting to the same change land within this of each other: one tone. */
const SAME_MOMENT_MS = 1_500;

function audio(): FaroAudio | null {
  if (!Ctor) return null;
  const s = shared();
  try {
    s.ctx ??= new Ctor();
  } catch {
    return null;
  }
  return s.ctx;
}

/** Rising for "needs you", falling for "done": two short sines with a soft attack, low gain. */
function play(kind: "needs" | "done"): void {
  const ac = audio();
  if (!ac) return;
  const notes = kind === "needs" ? [659.25, 880] : [880, 659.25];
  const go = () => {
    const t0 = ac.currentTime + 0.01;
    notes.forEach((freq, i) => {
      const at = t0 + i * 0.13;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(0.05, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
      osc.connect(gain);
      gain.connect(ac.destination);
      // Let go of both nodes once the note has played.
      osc.onended = () => {
        osc.onended = null;
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(at);
      osc.stop(at + 0.16);
    });
  };
  if (ac.state === "suspended") ac.resume().then(go, () => undefined);
  else go();
}

/** 22:00 to 08:00 in the user's zone (the host's `timeZone` setting), else this device's. */
function isNight(timeZone: string): boolean {
  let hour = new Date().getHours();
  try {
    if (timeZone) hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone }).format(new Date()));
  } catch {
    // An unknown zone falls back to the device clock.
  }
  return hour >= 22 || hour < 8;
}

/** Keys that just appeared in `now` but weren't in `seen` (and pass `counts`); `seen` becomes `now`. */
function fresh(seen: { current: Set<string> }, now: readonly string[], counts: (key: string) => boolean = () => true): number {
  const next = new Set(now);
  let added = 0;
  for (const k of next) if (!seen.current.has(k) && counts(k)) added++;
  seen.current = next;
  return added;
}

/** Plays the chime; renders nothing. Mount once per client. */
export function ChimeWatcher(): null {
  const device = useSettings(faroDevice);
  const host = useSettings(faroSettings);
  const on = !!Ctor && device.status === "ready" && device.values.chime;
  const values = host.status === "ready" ? host.values : null;
  const quiet = values?.quiet ?? false;
  // Away from the window, so nothing is held for a pause: what isn't passive (or held by Quiet) chimes.
  const { open } = useInbox();
  const needs = open.filter((i) => deliver(i.level, { quiet, busy: false, away: true }, "never").ping !== "inbox").map((i) => `${i.id}:${i.since}`);
  // A finish chimes at its project's level: "Finished threads in acme-web: Passive" keeps it silent.
  const projects = useProjects();
  const unreadGroups = useAgents({ where: (a) => isListed(a) && isUnread(a), groupBy: (a) => a.workspace.key });
  const unread: string[] = [];
  const doneLoud = new Set<string>();
  for (const group of unreadGroups) {
    const project = projects.get(group.key);
    const level = levelFor("finished", project?.id, values?.levelRules ?? [], values?.levelDefaults ?? {}).level;
    const loud = deliver(level, { quiet, busy: false, away: true }, "never").ping !== "inbox";
    for (const ref of group.items as readonly AgentRef[]) {
      unread.push(ref.key);
      if (loud) doneLoud.add(ref.key);
    }
  }
  const seenNeeds = useRef(new Set<string>());
  const seenDone = useRef(new Set<string>());
  const settleUntil = useRef(0);

  // Turning it on (or mounting) starts from what is already there: nothing old chimes.
  useEffect(() => {
    if (on) settleUntil.current = Date.now() + SETTLE_MS;
  }, [on]);

  // Browsers keep audio locked until a gesture: open the context on the first click or key.
  useEffect(() => {
    if (!on || !g.addEventListener) return;
    const unlock = () => {
      const ac = audio();
      if (ac?.state === "suspended") void ac.resume().catch(() => undefined);
    };
    const opts = { capture: true };
    g.addEventListener("pointerdown", unlock, opts);
    g.addEventListener("keydown", unlock, opts);
    return () => {
      g.removeEventListener?.("pointerdown", unlock, opts);
      g.removeEventListener?.("keydown", unlock, opts);
    };
  }, [on]);

  useEffect(() => {
    const asked = fresh(seenNeeds, needs);
    const done = fresh(seenDone, unread, (k) => doneLoud.has(k));
    if (!on || (!asked && !done)) return;
    const now = Date.now();
    if (now < settleUntil.current) return;
    if (g.document?.hasFocus?.() ?? true) return;
    if (values?.digestQuiet && isNight(values.timeZone)) return;
    const s = shared();
    if (now - s.lastTone < ((values?.calmPush ?? true) ? CALM_MS : SAME_MOMENT_MS)) return;
    s.lastTone = now;
    play(asked ? "needs" : "done");
    // Both lists are rebuilt each render; their joined keys say when they really changed.
  }, [needs.join("|"), unread.join("|"), [...doneLoud].join("|"), on, values]);

  return null;
}
