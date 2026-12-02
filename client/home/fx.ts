/**
 * Home's motion, as plain numbers: the headline's decode, the theme bar's magnify and the boot
 * rise. No React here, so the tests can drive them frame by frame.
 */

/** The glyphs a headline decodes through when the mode changes. */
export const SCRAMBLE_GLYPHS = "#%&*+=-:/\\<>~";
/** How long the decode runs. */
export const SCRAMBLE_MS = 560;

/**
 * One frame of the decode at `progress` (0 to 1): letters settle from left to right, a little ahead
 * of the clock so the last ones land before the end; spaces never scramble, so the words keep
 * their shape. `rand` is Math.random in the app and a fixed sequence in tests.
 */
export function scrambleFrame(text: string, progress: number, rand: () => number = Math.random): string {
  const p = Math.max(0, Math.min(1, progress));
  if (p >= 1) return text;
  const settled = p * 1.25 - 0.2;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    out += ch === " " || i / text.length < settled ? ch : SCRAMBLE_GLYPHS[Math.floor(rand() * SCRAMBLE_GLYPHS.length) % SCRAMBLE_GLYPHS.length]!;
  }
  return out;
}

/** How far the Dock-style magnify reaches from the pointer, in px, and how big a dot gets under it. */
export const MAGNIFY_RADIUS = 64;
export const MAGNIFY_MAX = 1.62;
const MAGNIFY_MARGIN = 3.2;

/**
 * A theme dot `distance` px from the pointer: its scale and the room it takes from its neighbours
 * on each side. A smoothstep, so the swell has no edge where it starts.
 */
export function magnify(distance: number): { scale: number; margin: number } {
  const f = Math.max(0, 1 - Math.abs(distance) / MAGNIFY_RADIUS);
  const k = f * f * (3 - 2 * f);
  return { scale: 1 + k * (MAGNIFY_MAX - 1), margin: k * MAGNIFY_MARGIN };
}

/**
 * Where Home's column starts: a quarter of the way down a tall window, never closer than 120 px
 * to the top; a phone or a narrow pane starts higher so the composer clears the keyboard.
 */
export function homeTop(windowHeight: number, narrow: boolean): number {
  if (narrow) return Math.round(Math.max(40, windowHeight * 0.1));
  return Math.round(Math.max(120, windowHeight * 0.24));
}

/**
 * The boot rise of Home's pieces: the first Home of a session settles slowly from below and out of
 * focus, one piece after another; coming back to Home later is a quick, small lift.
 */
export function riseOf(first: boolean, index: number): { delay: number; duration: number; distance: number; blur: number } {
  return first
    ? { delay: 60 + index * 70, duration: 900, distance: 12, blur: 8 }
    : { delay: index * 30, duration: 420, distance: 6, blur: 4 };
}

/** The display face's size on a narrow pane: the same headline, about three quarters as big. */
export const narrowSize = (size: number): number => Math.round(size * 0.72);

/** True when `cwd` is `root` or a folder inside it, whatever the slashes: an agent in this checkout. */
export function insideRoot(cwd: string, root: string): boolean {
  const norm = (p: string) => p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const a = norm(cwd);
  const b = norm(root);
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}/`);
}

/** The backdrop's dim in five steps, as Settings has it; a value set elsewhere shows on its nearest step. */
export const DIM_STEPS = [0, 0.08, 0.2, 0.4, 0.6] as const;
export function nearestDim(dim: number): number {
  let best: number = DIM_STEPS[1];
  for (const step of DIM_STEPS) if (Math.abs(step - dim) < Math.abs(best - dim)) best = step;
  return best;
}
