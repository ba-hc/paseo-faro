import { useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { useT } from "../i18n";
import { R, SANS, type Hover } from "../tokens";
import { WINDOW_SIZE, nextWindowLimit, windowRows } from "./window";

export type WindowedRows<T> = {
  rows: readonly T[];
  remaining: number;
  truncated: boolean;
  showMore: () => void;
};

/** A bounded window that grows one 50-row chunk at a time; lists of 50 or fewer pass through. */
export function useWindowedRows<T>(items: readonly T[], keyOf: (item: T) => string, activeKey: string | null): WindowedRows<T> {
  const [limit, setLimit] = useState(WINDOW_SIZE);
  useEffect(() => {
    if (items.length <= WINDOW_SIZE && limit !== WINDOW_SIZE) setLimit(WINDOW_SIZE);
  }, [items.length, limit]);
  const win = windowRows(items, limit, keyOf, activeKey);
  return { ...win, showMore: () => setLimit((n) => nextWindowLimit(n, items.length)) };
}

/** The "Show 50 more" row under a windowed Mission list. */
export function ShowMore({ remaining, onPress, color, align = "center" }: { remaining: number; onPress: () => void; color: string; align?: "center" | "flex-start" }) {
  const t = useT();
  const label = t("Show {n} more", { n: Math.min(WINDOW_SIZE, remaining) });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={(s) => ({ alignItems: align, justifyContent: "center", height: 34, paddingHorizontal: 14, borderRadius: R.control, opacity: (s as Hover).hovered ? 0.7 : 1 })}
    >
      <Text style={{ color, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}
