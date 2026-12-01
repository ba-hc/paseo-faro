import { Pressable, View } from "react-native";
import { useT } from "../i18n";
import { useTooltip } from "../motion";
import { FARO_FAMILIES, themeByKey, type FaroFamily, type FaroThemeKey } from "../themes";
import { alpha, isLight, type Colors, type Hover } from "../tokens";
import { Enter, IconButton, edge, useEase } from "../ui";
import { toggledTheme } from "../web";

/** Two of the painting's swatches split in one circle (a circle on every theme, Pixel too). */
function Swatch({ theme, size }: { theme: FaroFamily; size: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden", flexDirection: "row", transform: [{ rotate: "-45deg" }] }}>
      <View style={{ flex: 1, backgroundColor: theme.swatch[0] }} />
      <View style={{ flex: 1, backgroundColor: theme.swatch[1] }} />
    </View>
  );
}

function ThemeDot({ c, theme, on, onPick }: { c: Colors; theme: FaroFamily; on: boolean; onPick: () => void }) {
  const t = useT();
  const tip = useTooltip(c, t(theme.name));
  const ease = useEase("transform, opacity", 160);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={t("{name} theme: {tagline}", { name: t(theme.name), tagline: t(theme.tagline) })}
      accessibilityState={{ selected: on }}
      onPress={onPick}
      hitSlop={5}
      style={(st) => [
        {
          borderRadius: 999,
          opacity: on || (st as Hover).hovered ? 1 : 0.72,
          transform: [{ scale: (st as Hover).pressed ? 0.92 : (st as Hover).hovered && !on ? 1.12 : 1 }],
          ...edge(on ? `0 0 0 2px ${c.surface0}, 0 0 0 3px ${alpha(c.foreground, 0.55)}` : "none"),
        },
        ease,
      ]}
    >
      <Swatch theme={theme} size={14} />
    </Pressable>
  );
}

/**
 * Home's theme picker: a quiet row of colour dots, one per painting, and a light/dark switch that
 * keeps the painting. Each dot is named on hover; Settings → Appearance holds the rest.
 */
export function ThemeGallery({ c, themeKey, onPick }: { c: Colors; narrow?: boolean; themeKey: FaroThemeKey | null; onPick: (key: FaroThemeKey) => void }) {
  const t = useT();
  const active = themeByKey(themeKey);
  const appearance = active?.appearance ?? (isLight(c.surface0) ? "light" : "dark");
  // toggledTheme() keeps the painting; from another app theme, go to Aurora or Sunset directly.
  const flip = () => onPick(active ? toggledTheme() : appearance === "light" ? "aurora" : "atardecer");
  return (
    <Enter delay={200} style={{ marginTop: 10, alignItems: "center" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {FARO_FAMILIES.map((family) => (
          <ThemeDot key={family.key} c={c} theme={family} on={active?.family === family.key} onPick={() => onPick(appearance === "dark" ? family.dark : family.light)} />
        ))}
        <View style={{ width: 1, height: 12, marginHorizontal: 2, backgroundColor: alpha(c.foreground, 0.14) }} />
        <IconButton
          c={c}
          icon={appearance === "light" ? "Moon" : "Sun"}
          label={appearance === "light" ? t("Dark") : t("Light")}
          size={24}
          onPress={flip}
        />
      </View>
    </Enter>
  );
}
