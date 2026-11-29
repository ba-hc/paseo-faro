import { Pressable, Text, View } from "react-native";
import { FARO_THEMES, type FaroThemeKey } from "../themes";
import { R, type Colors, type Hover } from "../tokens";
import { Enter, Label, edge } from "../ui";

/** Home's theme picker: one tile per Faro theme, with its swatches and tagline. */
export function ThemeGallery({
  c,
  narrow,
  themeKey,
  onPick,
  glassFill,
  glassSoft,
}: {
  c: Colors;
  narrow: boolean;
  themeKey: FaroThemeKey | null;
  onPick: (key: FaroThemeKey) => void;
  /** Tile fills, hovered and resting, matching Home's glass. */
  glassFill: string;
  glassSoft: string;
}) {
  return (
    <Enter delay={200} style={{ gap: 8, marginTop: 8 }}>
      <Label c={c}>Theme</Label>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {FARO_THEMES.map((t) => {
          const active = themeKey === t.key;
          return (
            <Pressable
              key={t.key}
              accessibilityRole="button"
              accessibilityLabel={`${t.name} theme`}
              accessibilityState={{ selected: active }}
              onPress={() => onPick(t.key)}
              style={(st) => ({
                flexGrow: 1,
                flexBasis: narrow ? "46%" : "22%",
                gap: 8,
                padding: 10,
                borderRadius: R.card,
                ...edge(active ? `0 0 0 2px ${c.accent}` : "none"),
                backgroundColor: (st as Hover).hovered ? glassFill : glassSoft,
              })}
            >
              <View
                style={{
                  height: 46,
                  borderRadius: 10,
                  backgroundColor: t.colors.background,
                  overflow: "hidden",
                  flexDirection: "row",
                  alignItems: "flex-end",
                  padding: 7,
                  gap: 4,
                }}
              >
                {t.swatch.map((color, i) => (
                  <View
                    key={color}
                    style={{
                      width: 16 + i * 2,
                      height: 16 + i * 2,
                      borderRadius: 999,
                      backgroundColor: color,
                      marginLeft: i === 0 ? 0 : -8,
                      borderWidth: 2,
                      borderColor: t.colors.background,
                    }}
                  />
                ))}
                <View style={{ flex: 1 }} />
                <View style={{ width: 18, height: 6, borderRadius: 3, backgroundColor: t.colors.accent ?? t.colors.foreground }} />
              </View>
              <View>
                <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{t.name}</Text>
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                  {t.tagline}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </Enter>
  );
}
