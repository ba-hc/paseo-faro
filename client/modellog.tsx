/**
 * The line in the chat when the model or account behind a thread changed: "Opus 5.5 → Sonnet 5.5
 * · you switched", and what the new one reads again with a cold cache. One quiet row, no card.
 */
import { useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { switchLog, tokenText, type switchCard } from "../shared/turns";
import { useT } from "./i18n";
import { SANS, alpha, isLight, neutral } from "./tokens";

/**
 * For the composer's model control: after `setModel` succeeds on a running thread, call it with the
 * labels you showed ("Opus 5.5", "Sonnet 5.5"). The daemon adds the line unless the setting is off.
 */
export function useSwitchLog(): (agentId: string, from: string, to: string, why?: string) => void {
  const log = useRpc(switchLog);
  return useCallback(
    (agentId, from, to, why) => {
      void log({ agentId, from, to, ...(why ? { why } : {}) }).catch(() => undefined);
    },
    [log],
  );
}

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

export function SwitchLine({ item, theme }: PluginTimelineItemProps<z.output<typeof switchCard>>) {
  const c = theme.colors;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const d = item.data;
  const reread = d.reread
    ? d.reread.share !== null
      ? t("{tokens} tokens read again · about {pct}% of the window", { tokens: tokenText(d.reread.tokens), pct: Math.max(1, Math.round(d.reread.share * 100)) })
      : t("{tokens} tokens read again", { tokens: tokenText(d.reread.tokens) })
    : null;
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View accessible accessibilityLabel={`${d.from} → ${d.to}, ${t(d.why)}${reread ? `. ${reread}` : ""}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, backgroundColor: k.well }}>
        <Icon name="ArrowLeftRight" size={13} color={c.foregroundMuted} />
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>
          {d.from}
          <Text style={{ color: c.foregroundMuted }}>{"  →  "}</Text>
          {d.to}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t(d.why)}</Text>
        {reread ? (
          <>
            <View style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: alpha(c.foregroundMuted, 0.55) }} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{reread}</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}
