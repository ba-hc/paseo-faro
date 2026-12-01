/**
 * The pure half of Faro's two lighthouse moments: the wordmark intro's clock, the keys that skip
 * it and the rule that it plays once a session, and the frames of the ASCII lighthouse. The
 * drawing lives in intro.tsx and art.tsx; this lives apart so the tests can load it in Node.
 */
import { channels } from "./tokens";

// ── The intro's clock ─────────────────────────────────────────────────────────────────────────

/**
 * The prototype's timings. Moments are in units of one 920ms beat, as in its rAF loop: the letters
 * rise from .06, .11 apart, each over .62; the tagline's words from .70, .08 apart, over .45; the
 * word lights up at 1.05 and the intro leaves on its own at 2.05 (1.9s in).
 */
export const INTRO = {
  beatMs: 920,
  letters: { from: 0.06, stagger: 0.11, span: 0.62, blur: 16, lift: 34, tilt: -5 },
  words: { from: 0.7, stagger: 0.08, span: 0.45, blur: 6, lift: 8 },
  lit: 1.05,
  end: 2.05,
  /** The sweep of light across the lit word. */
  sweepMs: 1400,
  /** Leaving on its own: the veil fades as the word grows to 1.08 and blurs by 8px. */
  exitMs: 750,
  exitScale: 1.08,
  exitBlur: 8,
  /** Leaving because you pressed something: quicker, so the app is yours at once. */
  skipExitMs: 320,
  /** The lamp behind the word: one turn every 5.5s, starting just above the horizontal. */
  beamTurnMs: 5500,
  beamFromDeg: -38,
  /** Reduced motion: one still frame, held this long, then a plain fade. */
  stillMs: 1000,
  stillExitMs: 400,
} as const;

export const WORD = "faro";

/** The intro's whole run, in ms, before it starts to leave on its own. */
export const introRunMs = (): number => Math.round(INTRO.end * INTRO.beatMs);

/** The moment the word lights up, in ms. */
export const introLitMs = (): number => Math.round(INTRO.lit * INTRO.beatMs);

/** The prototype's ease-out-expo, held at 0 before and at 1 after. */
export const easeOutExpo = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

export type Span = readonly [from: number, to: number];

/** When letter `i` of the word rises, in beats. */
export const letterSpan = (i: number): Span => {
  const from = INTRO.letters.from + i * INTRO.letters.stagger;
  return [from, from + INTRO.letters.span];
};

/** When word `i` of the tagline rises, in beats. */
export const wordSpan = (i: number): Span => {
  const from = INTRO.words.from + i * INTRO.words.stagger;
  return [from, from + INTRO.words.span];
};

/**
 * An Animated interpolation of the clock (in beats) to 0..1 over `span`, on ease-out-expo. The
 * curve is sampled into points because the native driver can't run an easing function; 20 of them
 * keep each straight piece under two frames.
 */
export function easedRange(span: Span, steps = 20): { inputRange: number[]; outputRange: number[] } {
  const [from, to] = span;
  const inputRange: number[] = [];
  const outputRange: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    inputRange.push(from + (to - from) * t);
    outputRange.push(k === steps ? 1 : easeOutExpo(t));
  }
  return { inputRange, outputRange };
}

// ── Skipping ──────────────────────────────────────────────────────────────────────────────────

const ACTS_ON_PAGE = new Set(["Enter", "Escape", "Tab", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/**
 * Every key skips the intro; this says whether the key is also spent on it. It is when it would
 * have acted on a page you couldn't see yet (a letter, Enter, Escape, Tab, an arrow). A shortcut
 * with ⌘ or Ctrl, a function key (F5 reloads) or a lone modifier goes on through.
 */
export function introSwallows(k: { key: string; mod: boolean }): boolean {
  return !k.mod && (k.key.length === 1 || ACTS_ON_PAGE.has(k.key));
}

// ── Once a session ────────────────────────────────────────────────────────────────────────────

/**
 * Who played the intro this session, and when Faro first showed (the first intro rendered, enabled
 * or not). It lives on globalThis: a window loads one copy of Faro per host, and a plugin reload
 * evaluates this module again, and neither may play it twice.
 */
export type IntroLedger = { bornAt: number; owner: object | null };

/**
 * The intro belongs to the app's first moments. Enabled later than this after Faro first showed
 * (slow settings, or "Play intro" turned on mid-session) it doesn't play: it would cover an app
 * you are already using.
 */
export const LAUNCH_WINDOW_MS = 2500;

const LEDGER_KEY = "__faroIntro";

/** The window's ledger; the first call stamps the session's start. */
export function introLedger(now: number = Date.now()): IntroLedger {
  const g = globalThis as Record<string, unknown>;
  const known = g[LEDGER_KEY] as IntroLedger | undefined;
  if (known) return known;
  const fresh: IntroLedger = { bornAt: now, owner: null };
  g[LEDGER_KEY] = fresh;
  return fresh;
}

/**
 * Whether the intro identified by `token` may play: it is the one already playing (a remount keeps
 * its ref), or none has played and Faro showed moments ago.
 */
export function mayPlayIntro(ledger: IntroLedger, token: object, now: number): boolean {
  if (ledger.owner) return ledger.owner === token;
  return now - ledger.bornAt <= LAUNCH_WINDOW_MS;
}

/** Takes the session's one intro for `token`; false when another had it or the moment passed. */
export function claimIntro(ledger: IntroLedger, token: object, now: number): boolean {
  if (!mayPlayIntro(ledger, token, now)) return false;
  ledger.owner = token;
  return true;
}

// ── The sweep ─────────────────────────────────────────────────────────────────────────────────

/** `color` mixed into white: `share` of the colour (the prototype's color-mix(accent 65%, #fff)). */
export function towardWhite(color: string, share: number): string {
  const rgb = channels(color);
  if (!rgb) return "#FFFFFF";
  const mix = rgb.map((v) => Math.round(v * share + 255 * (1 - share)));
  return `rgb(${mix.join(", ")})`;
}

/** The light that crosses the lit word: white, a touch of accent at its heart, white again. */
export function sweepGradient(accent: string): string {
  const ink = "#F4F1F8";
  return `linear-gradient(100deg, ${ink} 0%, ${ink} 38%, #FFFFFF 45%, ${towardWhite(accent, 0.65)} 50%, #FFFFFF 55%, ${ink} 62%, ${ink} 100%)`;
}

// ── The ASCII lighthouse ──────────────────────────────────────────────────────────────────────

/** One frame of the ASCII lighthouse every 420ms. */
export const ASCII_FRAME_MS = 420;
/** The frames repeat every 12: four for the beam, three for the sea. */
export const ASCII_CYCLE = 12;

/** A run of characters in one colour: the beam's in accent, the rest in faint ink. */
export type AsciiRun = { text: string; beam: boolean };

const TOWER = ["           /#\\           ", "           |▓|           ", "           |░|           ", "           |▓|           ", "          /▓▓▓\\          "];

/**
 * Frame `n` of the lighthouse, 8 lines of 25 characters: the beam turns right, both ways, left and
 * off (the lamp dims to "(o)"), a star blinks over it, and the sea moves one step to the left.
 */
export function lighthouseFrame(n: number): AsciiRun[][] {
  const step = ((Math.floor(n) % ASCII_CYCLE) + ASCII_CYCLE) % ASCII_CYCLE;
  const f = step % 4;
  const lamp = f === 3 ? "(o)" : "(@)";
  const ink = (text: string): AsciiRun => ({ text, beam: false });
  const beam = (text: string): AsciiRun => ({ text, beam: true });
  const light: AsciiRun[] = [
    [ink(`           ${lamp}`), beam("======--."), ink("  ")],
    [ink("         "), beam("--"), ink(lamp), beam("--"), ink("         ")],
    [ink("  "), beam(".--======"), ink(`${lamp}           `)],
    [ink(`           ${lamp}           `)],
  ][f]!;
  const top = f === 1 ? "            *            " : "            .            ";
  const sea = Array.from({ length: 25 }, (_, i) => ((i + step) % 3 === 0 ? "~" : " ")).join("");
  return [[ink(top)], light, ...TOWER.map((t) => [ink(t)]), [ink(sea)]];
}

/** A frame as plain text, one line per row. */
export const lighthouseText = (n: number): string => lighthouseFrame(n).map((line) => line.map((r) => r.text).join("")).join("\n");
