/**
 * Two sounds when an agent newly needs you or newly finishes unread (Settings → Agents & Alerts →
 * Chime): one for "needs you", another for "finished", so you know without looking. On the web they
 * are synthesised with Web Audio; on a phone the same recipes are rendered to a WAV and played
 * through the app's `playAudio`. It follows the levels (a passive item never sounds, Quiet lets only
 * urgent and critical through), plays at most one per 12 s, and stays quiet while Paseo has focus
 * unless you ask, for the thread you are in, at night, and while a timed mute runs.
 */
import { useAgents, useSettings, type AgentRef } from "@getpaseo/plugin/client";
import { createElement, useEffect, useRef, type ReactElement } from "react";
import { Platform } from "react-native";
import { faroAttention, type DoneSound, type NeedsSound } from "../shared/attention";
import { faroDevice, faroSettings } from "../shared/contracts";
import { deliver, levelFor } from "../shared/interrupt";
import { useHere } from "./here";
import { useInbox, useProjects } from "./inbox";
import { SOUNDS, newKeys, soundVerdict, wavBase64, type SoundName } from "./sound";
import { isListed, isUnread } from "./tokens";
import { AttentionHost } from "./watchers";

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

// ── Playing ───────────────────────────────────────────────────────────────────────────────────

type Player = (source: { base64: string; mimeType: string }) => Promise<void>;
let player: Player | null = null;

/** The app's `playAudio`, handed over once the plugin loads. Phones have no Web Audio; this is their sound. */
export function setAudioPlayer(fn: Player | null): () => void {
  player = fn;
  return () => {
    if (player === fn) player = null;
  };
}

/** Whether a sound can play on this device at all. */
export const canSound = (): boolean => !!Ctor || !!player;

/** The recipe on Web Audio: soft attack, an exponential let-go, an optional glide of pitch. */
function synth(ac: FaroAudio, sound: SoundName): void {
  const go = () => {
    const t0 = ac.currentTime + 0.01;
    for (const tone of SOUNDS[sound]) {
      const at = t0 + tone.at;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = tone.wave ?? "sine";
      osc.frequency.setValueAtTime(tone.f, at);
      if (tone.glide) osc.frequency.exponentialRampToValueAtTime(tone.glide, at + tone.dur * 0.6);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(tone.gain, at + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + tone.dur);
      osc.connect(gain);
      gain.connect(ac.destination);
      // Let go of both nodes once the note has played.
      osc.onended = () => {
        osc.onended = null;
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(at);
      osc.stop(at + tone.dur + 0.03);
    }
  };
  if (ac.state === "suspended") ac.resume().then(go, () => undefined);
  else go();
}

/**
 * Plays one sound now, with none of the quiet rules. Web Audio where there is one, else the app's
 * `playAudio` (a phone). Rejects when the app can't play it, so the Play button in Settings can say so.
 */
export function playSound(sound: SoundName): Promise<void> {
  const ac = audio();
  if (ac) {
    synth(ac, sound);
    return Promise.resolve();
  }
  return player ? player({ base64: wavBase64(sound), mimeType: "audio/wav" }) : Promise.reject(new Error("No audio here."));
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

/** Plays the sounds; draws nothing of its own, but carries the other always-on pieces. Mount once per client. */
export function ChimeWatcher(): ReactElement {
  const device = useSettings(faroDevice);
  const attention = useSettings(faroAttention);
  const host = useSettings(faroSettings);
  const on = canSound() && device.status === "ready" && device.values.chime;
  const values = host.status === "ready" ? host.values : null;
  const quiet = values?.quiet ?? false;
  const choice = attention.status === "ready" ? attention.values : null;
  const here = useHere();
  // Away from the window, so nothing is held for a pause: what isn't passive (or held by Quiet) sounds.
  const { open } = useInbox();
  const needs: string[] = [];
  /** Which workspace each key belongs to, to tell the thread you are in. */
  const home = new Map<string, string>();
  for (const i of open) {
    if (deliver(i.level, { quiet, busy: false, away: true }, "never").ping === "inbox") continue;
    const key = `${i.id}:${i.since}`;
    needs.push(key);
    home.set(key, i.workspaceKey);
  }
  // A finish sounds at its project's level: "Finished threads in acme-web: Passive" keeps it silent.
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
      home.set(ref.key, group.key);
      if (loud) doneLoud.add(ref.key);
    }
  }
  const seenNeeds = useRef(new Set<string>());
  const seenDone = useRef(new Set<string>());
  const settleUntil = useRef(0);
  const latest = useRef({ choice, here, home, values });
  latest.current = { choice, here, home, values };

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
    const asked = newKeys(seenNeeds.current, needs);
    const done = newKeys(seenDone.current, unread, (k) => doneLoud.has(k));
    seenNeeds.current = asked.next;
    seenDone.current = done.next;
    if (!on || (!asked.added.length && !done.added.length)) return;
    const now = Date.now();
    const s = shared();
    const { choice: picks, here: at, home: homes, values: v } = latest.current;
    const kind = asked.added.length ? "needs" : "done";
    const keys = kind === "needs" ? asked.added : done.added;
    // The thread you are in only counts as "here" when every new thing is from it.
    const inHere = !!at.workspaceKey && keys.every((k) => homes.get(k) === at.workspaceKey);
    const sound = kind === "needs" ? (picks?.soundNeeds ?? "chime") : (picks?.soundDone ?? "bell");
    const verdict = soundVerdict({
      choice: sound as NeedsSound | DoneSound,
      now,
      settleUntil: settleUntil.current,
      muteUntil: picks?.muteUntil ?? 0,
      // Without a window to blur (a phone), the app on screen is the app with focus.
      focused: g.document?.hasFocus?.() ?? true,
      soundFocused: picks?.soundFocused ?? false,
      soundHere: picks?.soundHere ?? true,
      here: inHere,
      night: !!v?.digestQuiet && isNight(v.timeZone),
      lastTone: s.lastTone,
      spacingMs: (v?.calmPush ?? true) ? CALM_MS : SAME_MOMENT_MS,
    });
    if (verdict !== "play" || sound === "off") return;
    s.lastTone = now;
    void playSound(sound).catch(() => undefined);
    // Both lists are rebuilt each render; their joined keys say when they really changed.
  }, [needs.join("|"), unread.join("|"), [...doneLoud].join("|"), on, values]);

  // The other always-on pieces ride along, so Home's header item (which mounts this) stays as it is.
  return createElement(AttentionHost);
}
