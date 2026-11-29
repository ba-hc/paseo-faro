import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Image, Pressable, Text, View, type ViewStyle } from "react-native";
import { readScenery } from "../../shared/contracts";
import { useT } from "../i18n";
import { Chevron, Collapse } from "../motion";
import { FARO_THEMES, type FaroTheme, type FaroThemeKey } from "../themes";
import { R, SANS, alpha, isLight, type Colors, type Hover } from "../tokens";
import { Enter, Segmented, edge, glass, liquid, useEase } from "../ui";
import { toggledTheme } from "../web";

/** Paintings already read this session, so reopening the strip doesn't fetch them again. */
const thumbCache = new Map<string, string | null>();
const inFlight = new Set<string>();
/** Mounted galleries, told when a painting arrives, whichever open started the read. */
const thumbListeners = new Set<() => void>();

/** The small painting for the strip (240 × 120, a couple of KB); an older install falls back to the full one. */
const thumbKey = (scenery: string) => `${scenery}-thumb`;

/** A painting that fades in once it has decoded, instead of popping in line by line. */
function Thumb({ uri }: { uri: string }) {
  const [loaded, setLoaded] = useState(false);
  const fade = useEase("opacity", 260);
  return (
    <Image
      source={{ uri }}
      accessibilityIgnoresInvertColors
      onLoad={() => setLoaded(true)}
      resizeMode="cover"
      style={[{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: loaded ? 1 : 0 }, fade as object]}
    />
  );
}

/** "Aa" in the theme's own display face and ink, on its surface, with a dot of its accent. */
function Sample({ theme }: { theme: FaroTheme }) {
  const tc = theme.colors;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 18, paddingHorizontal: 6, borderRadius: R.badge + 2, backgroundColor: alpha(tc.raised ?? tc.background, 0.88) }}>
      <Text
        style={{
          color: tc.foreground,
          fontSize: 11.5,
          lineHeight: 14,
          fontFamily: theme.display.family,
          fontWeight: theme.display.weight,
          fontStyle: theme.display.italic ? "italic" : "normal",
          // The heading's tracking is set for 36–56 px; scaled to the sample's size so the letters don't touch.
          letterSpacing: (theme.display.tracking * 11.5) / 48,
        }}
      >
        Aa
      </Text>
      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: tc.accent }} />
    </View>
  );
}

/** Two of the theme's swatches split in one circle (a circle on every theme, Pixel too). */
function Swatch({ theme, size }: { theme: FaroTheme; size: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden", flexDirection: "row", transform: [{ rotate: "-45deg" }] }}>
      <View style={{ flex: 1, backgroundColor: theme.swatch[0] }} />
      <View style={{ flex: 1, backgroundColor: theme.swatch[1] }} />
    </View>
  );
}

/**
 * Home's theme picker, one line by default: "Theme · <name>", a circle per theme and a light or
 * dark switch. Expanding it shows each theme's painting as a small thumbnail (read only then, from
 * the daemon).
 */
export function ThemeGallery({ c, narrow, themeKey, onPick }: { c: Colors; narrow: boolean; themeKey: FaroThemeKey | null; onPick: (key: FaroThemeKey) => void }) {
  const t = useT();
  const fetchScenery = useRpc(readScenery);
  const [open, setOpen] = useState(false);
  /** The strip's width: tiles are sized from it so every row has the same tiles, the last one centred. */
  const [stripWidth, setStripWidth] = useState(0);
  const cols = narrow ? 4 : FARO_THEMES.length;
  // One pixel spare: onLayout rounds, and a row that needs its exact width can wrap its last tile.
  const tileWidth = stripWidth > cols * 20 ? Math.floor((stripWidth - 1 - 8 * (cols - 1)) / cols) : null;
  const [thumbs, setThumbs] = useState<Record<string, string | null>>(() => Object.fromEntries(thumbCache));
  const active = FARO_THEMES.find((x) => x.key === themeKey) ?? null;
  const ring = (on: boolean) => edge(on ? `0 0 0 2px ${c.surface0}, 0 0 0 3.5px ${c.accent}` : "none");
  const ease = useEase("background-color, transform", 140);
  const appearance = active?.appearance ?? (isLight(c.surface0) ? "light" : "dark");
  // toggledTheme() flips within the Faro family; from another app theme, go to the pair directly.
  const flip = (to: "light" | "dark") => {
    if (to !== appearance) onPick(themeKey ? toggledTheme() : to === "light" ? "atardecer" : "aurora");
  };

  useEffect(() => {
    const sync = () => setThumbs(Object.fromEntries(thumbCache));
    thumbListeners.add(sync);
    return () => {
      thumbListeners.delete(sync);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    for (const theme of FARO_THEMES) {
      if (!theme.scenery) continue;
      const key = thumbKey(theme.scenery);
      const full = theme.scenery;
      if (thumbCache.has(key) || inFlight.has(key)) continue;
      inFlight.add(key);
      fetchScenery({ key })
        .then((r) => r.dataUrl ?? fetchScenery({ key: full }).then((f) => f.dataUrl))
        .catch(() => null)
        .then((url) => {
          thumbCache.set(key, url);
          inFlight.delete(key);
          for (const notify of thumbListeners) notify();
        });
    }
  }, [open, fetchScenery]);

  return (
    <Enter delay={200} style={{ marginTop: 8, alignItems: "center" }}>
      <View
        style={[
          liquid(c, "soft", 18),
          { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap", justifyContent: "center", alignSelf: narrow ? "stretch" : "center", paddingVertical: 5, paddingLeft: 14, paddingRight: 5, borderRadius: R.chip },
        ]}
      >
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS, opacity: 0.82 }}>
          {active ? t("Theme · {name}", { name: t(active.name) }) : t("Theme")}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexGrow: narrow ? 1 : 0 }}>
          {FARO_THEMES.map((theme) => {
            const on = themeKey === theme.key;
            return (
              <Pressable
                key={theme.key}
                accessibilityRole="button"
                accessibilityLabel={t("{name} theme", { name: t(theme.name) })}
                accessibilityState={{ selected: on }}
                onPress={() => onPick(theme.key)}
                hitSlop={4}
                style={(st) => [{ borderRadius: 999, transform: [{ scale: (st as Hover).hovered && !on ? 1.12 : 1 }] }, ring(on)]}
              >
                <Swatch theme={theme} size={18} />
              </Pressable>
            );
          })}
        </View>
        <Segmented
          c={c}
          stretch={false}
          label={t("Appearance")}
          options={[
            { key: "light", label: t("Light") },
            { key: "dark", label: t("Dark") },
          ]}
          value={appearance}
          onChange={flip}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={open ? t("Hide the paintings") : t("Show the paintings")}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((v) => !v)}
          style={(st) => [{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            height: 26,
            paddingHorizontal: 9,
            borderRadius: R.chip,
            backgroundColor: (st as Hover).hovered || open ? alpha(c.foreground, 0.07) : "transparent",
            transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
          } as ViewStyle, ease]}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Paintings")}</Text>
          <Chevron open={open} color={c.foregroundMuted} size={12} />
        </Pressable>
      </View>

      <Collapse open={open} style={{ alignSelf: "stretch" }}>
        <View
          onLayout={(e) => setStripWidth(Math.round(e.nativeEvent.layout.width))}
          style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, paddingTop: 10 }}
        >
          {FARO_THEMES.map((theme) => {
            const on = themeKey === theme.key;
            const url = theme.scenery ? thumbs[thumbKey(theme.scenery)] : null;
            return (
              <Pressable
                key={theme.key}
                accessibilityRole="button"
                accessibilityLabel={t("{name} theme: {tagline}", { name: t(theme.name), tagline: t(theme.tagline) })}
                accessibilityState={{ selected: on }}
                onPress={() => onPick(theme.key)}
                style={(st) => [{
                  ...(tileWidth ? { width: tileWidth } : { flexGrow: 1, flexBasis: narrow ? "22%" : "12%" }),
                  gap: 5,
                  padding: 5,
                  borderRadius: R.control + 5,
                  backgroundColor: (st as Hover).hovered ? glass(c).fill : glass(c).soft,
                  ...edge(on ? `0 0 0 2px ${c.accent}` : "none"),
                  transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
                } as ViewStyle, ease]}
              >
                <View style={{ height: 52, borderRadius: R.control, overflow: "hidden", backgroundColor: theme.colors.background, alignItems: "flex-start", justifyContent: "flex-end", padding: 5 }}>
                  {url ? <Thumb uri={url} /> : null}
                  <Sample theme={theme} />
                </View>
                <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11.5, fontWeight: on ? "600" : "500", fontFamily: SANS, paddingHorizontal: 2 }}>
                  {t(theme.name)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Collapse>
    </Enter>
  );
}
