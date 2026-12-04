/**
 * The line under an answer: tokens, price and speed. "On hover" (the default) leaves only a small
 * coin that opens into the line when you point at it or tap it; "Always" keeps the line; "Never"
 * draws nothing (and the daemon doesn't add it). The price is the provider's own figure when it
 * reports one; inside a subscription it reads "≈", since the plan covers it.
 */
import { useSettings, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { faroSettings } from "../shared/contracts";
import { tokenRate, tokenText, usdText, type usageCard } from "../shared/turns";
import { useT } from "./i18n";
import { R, SANS, alpha, isLight, neutral, type Hover } from "./tokens";
import { ring, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

export function UsageCard({ item, theme }: PluginTimelineItemProps<z.output<typeof usageCard>>) {
  const c = theme.colors;
  const t = useT();
  const d = item.data;
  const settings = useSettings(faroSettings);
  const show = settings.status === "ready" ? settings.values.costShow : "hover";
  const [open, setOpen] = useState(false);
  const ease = useEase("opacity, background-color", 180);
  if (show === "never") return null;
  const k = neutral(isLight(c.surface0));
  const rate = tokenRate(d.tokens, d.secs);
  const parts = [
    t("{n} tokens", { n: tokenText(d.tokens) }),
    d.usd !== null ? `${d.billed === "plan" ? "≈ " : ""}${usdText(d.usd)}` : null,
    rate !== null ? t("{n} tok/s", { n: rate }) : null,
  ].filter((p): p is string => !!p);
  const note = d.usd === null ? "" : d.billed === "plan" ? t("At API prices; your plan covers it.") : d.billed === "api" ? t("Billed per token.") : "";
  const label = `${t("This answer")}: ${parts.join(", ")}${note ? `. ${note}` : ""}`;
  return (
    <View style={[COLUMN, { paddingVertical: 2, minHeight: 24 }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: show === "always" || open }} aria-expanded={show === "always" || open} onPress={() => setOpen((v) => !v)} style={{ alignSelf: "flex-start" }}>
        {(s) => {
          const lit = show === "always" || open || !!(s as Hover).hovered;
          return (
            <View
              style={[
                {
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  height: 22,
                  paddingHorizontal: lit ? 8 : 5,
                  borderRadius: R.badge + 4,
                  backgroundColor: lit ? k.well : "transparent",
                  opacity: lit ? 1 : 0.4,
                  ...(lit ? ring(k.line2) : null),
                } as never,
                ease,
              ]}
            >
              <Icon name="Coins" size={12} color={c.foregroundMuted} />
              {lit
                ? parts.map((p, i) => (
                    <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      {i ? <View style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: alpha(c.foregroundMuted, 0.55) }} /> : null}
                      <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{p}</Text>
                    </View>
                  ))
                : null}
            </View>
          );
        }}
      </Pressable>
      {open && note ? <Text style={{ color: c.foregroundMuted, fontSize: 11, marginTop: 3, marginLeft: 6, fontFamily: SANS }}>{note}</Text> : null}
    </View>
  );
}
