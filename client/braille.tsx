/**
 * Working, said like a terminal: a braille spinner turning once every .8s. Every spinner on screen
 * reads one shared ticker, so ten working threads keep one timer. On web a frame is one write to
 * each spinner's text, with no render at all, and nothing while nobody looks; on phones the glyph
 * re-renders. It holds still with reduced motion, and where the caller asks (light effects).
 */
import { useMemo, useSyncExternalStore } from "react";
import { Platform, Text } from "react-native";
import { useStillLoops } from "./ui";
import { pageAsleep } from "./web";

export const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Ten frames in .8s, as the prototype's `steps()` animation. */
const FRAME_MS = 80;

/**
 * Cascadia Mono draws the braille block evenly on Windows; the others fall back to the system's
 * braille glyphs. Phones take one family name, not a list: they use the system's.
 */
const WEB = Platform.OS === "web";
const BRAILLE_FONT = WEB ? "'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, Menlo, monospace" : undefined;

type Source = { get: () => number; subscribe: (fn: () => void) => () => void };

const ticker: Source = (() => {
  let frame = 0;
  let id: ReturnType<typeof setInterval> | null = null;
  const subs = new Set<() => void>();
  return {
    get: () => frame,
    subscribe(fn) {
      subs.add(fn);
      if (!id) {
        id = setInterval(() => {
          frame = (frame + 1) % BRAILLE_FRAMES.length;
          for (const s of subs) s();
        }, FRAME_MS);
      }
      return () => {
        subs.delete(fn);
        if (subs.size === 0 && id) {
          clearInterval(id);
          id = null;
        }
      };
    },
  };
})();

/** The held frame: the fullest-looking one, so a still spinner still reads as "working". */
const STILL: Source = { get: () => 2, subscribe: () => () => undefined };

/** A spinner's text element on web: the ticker writes its glyph into the one text node React made. */
type GlyphEl = { firstChild: { nodeValue: string | null } | null };

/** Web: the spinners turning now, and the one timer that turns them. */
const glyphs = (() => {
  const els = new Set<GlyphEl>();
  let frame = 0;
  let id: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    // Nobody looking (web.ts): each holds the glyph it shows.
    if (pageAsleep()) return;
    frame = (frame + 1) % BRAILLE_FRAMES.length;
    const glyph = BRAILLE_FRAMES[frame]!;
    for (const el of els) if (el.firstChild) el.firstChild.nodeValue = glyph;
  };
  return {
    add(el: GlyphEl) {
      els.add(el);
      id ??= setInterval(tick, FRAME_MS);
    },
    remove(el: GlyphEl) {
      els.delete(el);
      if (els.size === 0 && id) {
        clearInterval(id);
        id = null;
      }
    },
  };
})();

/**
 * The ref that hands a web spinner's element to the ticker, and takes it back when it goes. React
 * renders the same glyph every time, so it never writes over the ticker's.
 */
function glyphRef(): (node: unknown) => void {
  let el: GlyphEl | null = null;
  return (node) => {
    if (el) glyphs.remove(el);
    el = (node as GlyphEl | null)?.firstChild !== undefined ? (node as GlyphEl | null) : null;
    if (el) glyphs.add(el);
  };
}

/** `size` 13 in a row's lead column, 11 in a header or beside a label. */
export function Braille({ color, size = 13, still = false }: { color: string; size?: number; still?: boolean }) {
  const reduce = useStillLoops();
  const turning = !reduce && !still;
  const source = turning && !WEB ? ticker : STILL;
  const frame = useSyncExternalStore(source.subscribe, source.get, source.get);
  const ref = useMemo(() => (WEB && turning ? glyphRef() : undefined), [turning]);
  return (
    <Text
      ref={ref as never}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{
        color,
        fontSize: size,
        lineHeight: size + 2,
        fontWeight: "500",
        minWidth: size <= 11 ? 10 : 12,
        textAlign: "center",
        fontFamily: BRAILLE_FONT,
        includeFontPadding: false,
      }}
    >
      {BRAILLE_FRAMES[WEB && turning ? 0 : frame]}
    </Text>
  );
}
