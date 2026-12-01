/**
 * Working, said like a terminal: a braille spinner turning once every .8s. Every spinner on screen
 * reads one shared ticker, so ten working threads keep one timer, and each frame redraws only the
 * glyphs. It holds still with reduced motion, and where the caller asks (light effects).
 */
import { useSyncExternalStore } from "react";
import { Platform, Text } from "react-native";
import { useReducedMotion } from "./ui";

export const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Ten frames in .8s, as the prototype's `steps()` animation. */
const FRAME_MS = 80;

/**
 * Cascadia Mono draws the braille block evenly on Windows; the others fall back to the system's
 * braille glyphs. Phones take one family name, not a list: they use the system's.
 */
const BRAILLE_FONT = Platform.OS === "web" ? "'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, Menlo, monospace" : undefined;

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

/** `size` 13 in a row's lead column, 11 in a header or beside a label. */
export function Braille({ color, size = 13, still = false }: { color: string; size?: number; still?: boolean }) {
  const reduce = useReducedMotion();
  const source = reduce || still ? STILL : ticker;
  const frame = useSyncExternalStore(source.subscribe, source.get, source.get);
  return (
    <Text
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
      {BRAILLE_FRAMES[frame]}
    </Text>
  );
}
