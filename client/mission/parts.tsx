import { Pressable, Text } from "react-native";
import { useT } from "../i18n";
import { R, SANS, type Colors, type Hover, accentInk } from "../tokens";

/** "12 more" / "Show less" under a section that pages its finished rows. */
export function MoreLink({
  c,
  count,
  expanded,
  onToggle,
  align = "center",
}: {
  c: Colors;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  align?: "center" | "flex-start";
}) {
  const t = useT();
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={6}
      onPress={onToggle}
      style={(s) => ({ alignItems: align, justifyContent: "center", height: 34, paddingHorizontal: 14, borderRadius: R.control, opacity: (s as Hover).hovered ? 0.7 : 1 })}
    >
      <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{expanded ? t("Show less") : t("{n} more", { n: count })}</Text>
    </Pressable>
  );
}
