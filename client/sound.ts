/**
 * The two sounds (1.17) and when they stay quiet (1.18), without React or the audio API, so the
 * tests can run them: four short recipes (Chime and Knock for "needs you", Bell and Drop for
 * "finished"), a renderer that turns a recipe into a WAV for phones (`playAudio` takes a file),
 * a timed mute, and the one place that decides whether a sound plays.
 */
import type { DoneSound, MuteChoice, NeedsSound } from "../shared/attention";

// ── Recipes ───────────────────────────────────────────────────────────────────────────────────

export type SoundName = Exclude<NeedsSound | DoneSound, "off">;

/** One note: a pitch, when it starts and how long it rings, a gain, a wave, and where its pitch glides to. */
export type Tone = { f: number; at: number; dur: number; gain: number; wave?: "sine" | "triangle"; glide?: number };

/** The prototype's four sounds: Chime and Knock say "needs you", Bell and Drop say "finished". */
export const SOUNDS: Readonly<Record<SoundName, readonly Tone[]>> = {
  chime: [
    { f: 659.25, at: 0, dur: 0.5, gain: 0.06 },
    { f: 1318.5, at: 0, dur: 0.3, gain: 0.012 },
    { f: 987.77, at: 0.12, dur: 0.75, gain: 0.06 },
    { f: 1975.5, at: 0.12, dur: 0.4, gain: 0.01 },
  ],
  knock: [
    { f: 210, at: 0, dur: 0.14, gain: 0.13, wave: "triangle", glide: 150 },
    { f: 210, at: 0.15, dur: 0.14, gain: 0.11, wave: "triangle", glide: 150 },
  ],
  bell: [
    { f: 783.99, at: 0, dur: 1.3, gain: 0.055 },
    { f: 1567.98, at: 0, dur: 0.8, gain: 0.016 },
    { f: 2351.6, at: 0, dur: 0.45, gain: 0.007 },
  ],
  drop: [{ f: 880, at: 0, dur: 0.34, gain: 0.07, glide: 440 }],
};

export const SOUND_LABEL: Readonly<Record<SoundName, string>> = { chime: "Chime", knock: "Knock", bell: "Bell", drop: "Drop" };

/** How long a sound rings, a little past its last note. */
export const lengthOf = (sound: SoundName): number => Math.max(...SOUNDS[sound].map((t) => t.at + t.dur)) + 0.03;

// ── A WAV for phones ──────────────────────────────────────────────────────────────────────────

const RATE = 22_050;
/** The loudest sample of a rendered sound, out of 1: a phone plays it at the media volume. */
const PEAK = 0.4;
const ATTACK_S = 0.008;
const FLOOR = 0.0001;

/** A sound's samples, mono, floating point: the same envelope and glide the Web Audio version draws. */
export function renderSamples(sound: SoundName): Float32Array {
  const tones = SOUNDS[sound];
  const out = new Float32Array(Math.ceil(lengthOf(sound) * RATE));
  for (const tone of tones) {
    const first = Math.floor(tone.at * RATE);
    const last = Math.min(out.length, Math.ceil((tone.at + tone.dur + 0.03) * RATE));
    let phase = 0;
    for (let i = first; i < last; i++) {
      const t = i / RATE - tone.at;
      if (t >= tone.dur) break;
      const env = t < ATTACK_S ? tone.gain * (t / ATTACK_S) : tone.gain * Math.pow(FLOOR / tone.gain, (t - ATTACK_S) / (tone.dur - ATTACK_S));
      const f = tone.glide ? (t < tone.dur * 0.6 ? tone.f * Math.pow(tone.glide / tone.f, t / (tone.dur * 0.6)) : tone.glide) : tone.f;
      phase += (2 * Math.PI * f) / RATE;
      const wave = tone.wave === "triangle" ? (2 / Math.PI) * Math.asin(Math.sin(phase)) : Math.sin(phase);
      out[i] = (out[i] ?? 0) + env * wave;
    }
  }
  let peak = 0;
  for (const s of out) peak = Math.max(peak, Math.abs(s));
  const scale = peak > 0 ? PEAK / peak : 0;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * scale;
  return out;
}

/** A 16-bit mono PCM WAV of `sound`. */
export function renderWav(sound: SoundName): Uint8Array {
  const samples = renderSamples(sound);
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), true);
  return bytes;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of bytes, without `btoa` (a phone's JS engine may not have it). */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b === undefined ? "=" : B64[(n >> 6) & 63]!) + (c === undefined ? "=" : B64[n & 63]!);
  }
  return out;
}

const cache = new Map<SoundName, string>();

/** The sound as base64 for `playAudio`, rendered once. */
export function wavBase64(sound: SoundName): string {
  let b64 = cache.get(sound);
  if (!b64) {
    b64 = toBase64(renderWav(sound));
    cache.set(sound, b64);
  }
  return b64;
}

// ── Mute ──────────────────────────────────────────────────────────────────────────────────────

/** When a timed mute ends: an hour, two, or the next 8:00 on this device's clock. Off is 0. */
export function muteEnd(choice: MuteChoice, now: number): number {
  if (choice === "1h") return now + 3_600_000;
  if (choice === "2h") return now + 7_200_000;
  if (choice === "morning") {
    const d = new Date(now);
    d.setHours(8, 0, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return 0;
}

export const muted = (until: number, now: number): boolean => until > now;

/** The mute that is on, or "off" once it has run out. */
export function muteNow(choice: MuteChoice, until: number, now: number): MuteChoice {
  return choice !== "off" && muted(until, now) ? choice : "off";
}

/** "8:05" for the time a mute ends, on this device's clock. */
export function clockTime(at: number): string {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ── Whether one plays ─────────────────────────────────────────────────────────────────────────

/** Why a sound didn't play, or "play". The first reason that applies wins, in this order. */
export type Verdict = "play" | "off" | "settling" | "muted" | "focused" | "here" | "night" | "spaced";

export type SoundContext = {
  /** The sound chosen for this kind; "off" silences it. */
  choice: NeedsSound | DoneSound;
  now: number;
  /** The store was still filling in after mount. */
  settleUntil: number;
  muteUntil: number;
  /** Paseo has focus (always true on a phone: the app is on screen). */
  focused: boolean;
  /** Sounds also play while focused. */
  soundFocused: boolean;
  /** Stay quiet for the thread you are in. */
  soundHere: boolean;
  /** This thread is the one you are looking at. */
  here: boolean;
  /** Night in the user's zone and the night rule is on. */
  night: boolean;
  /** When the last tone played, and the least gap between two. */
  lastTone: number;
  spacingMs: number;
};

export function soundVerdict(c: SoundContext): Verdict {
  if (c.choice === "off") return "off";
  if (c.now < c.settleUntil) return "settling";
  if (muted(c.muteUntil, c.now)) return "muted";
  // Focused: only when asked to, and not for the thread you are already in.
  if (c.focused && !c.soundFocused) return "focused";
  if (c.focused && c.soundHere && c.here) return "here";
  if (c.night) return "night";
  if (c.now - c.lastTone < c.spacingMs) return "spaced";
  return "play";
}

// ── What is new ───────────────────────────────────────────────────────────────────────────────

/**
 * The keys in `now` that weren't in `seen` and pass `counts`, and the set to remember next time (all
 * of `now`, counted or not, so a key that doesn't count now isn't news when it starts to).
 */
export function newKeys(seen: ReadonlySet<string>, now: readonly string[], counts: (key: string) => boolean = () => true): { added: string[]; next: Set<string> } {
  const next = new Set(now);
  const added: string[] = [];
  for (const k of next) if (!seen.has(k) && counts(k)) added.push(k);
  return { added, next };
}
