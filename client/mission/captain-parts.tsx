import { useAgent, usePaseo, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { FoldButton, useFluid } from "../graph";
import { useT } from "../i18n";
import { Chevron, useFlash } from "../motion";
import { SANS, ago, isLight, neutral, type Colors, type Hover, accentInk } from "../tokens";
import { IconButton } from "../ui";
import { EXCERPT_FADE, EXCERPT_H } from "./helpers";

const WEB = Platform.OS === "web";

export function CaptainTile() {
  const look = WEB
    ? ({ backgroundImage: "linear-gradient(145deg, #2C2C33, #0F0F12)", boxShadow: "inset 0 0 0 0.5px rgba(255, 255, 255, 0.15)" } as unknown as ViewStyle)
    : { backgroundColor: "#1C1C21" };
  return (
    <View style={[{ width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" }, look]}>
      <Icon name="ShipWheel" size={17} color="#FFFFFF" />
    </View>
  );
}

export function CaptainReply({ agentRef, c, inset }: { agentRef: AgentRef; c: Colors; inset: number }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const [reply, setReply] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [full, setFull] = useState(0);
  const [copied, flashCopied] = useFlash();
  const glide = useFluid("max-height", 300);
  const tall = full > EXCERPT_H + 4;
  const working = agent?.status === "running" || agent?.status === "initializing";
  const stamp = agent?.lastActivityAt ?? "";
  const k = neutral(isLight(c.surface0));

  useEffect(() => {
    if (working) return;
    let cancelled = false;
    paseo.agents
      .ref(agentRef)
      .timeline.refetch({ direction: "tail", limit: 40 })
      .then((page) => {
        if (cancelled) return;
        const entries = (page as { entries?: ReadonlyArray<{ item?: { type?: string; text?: string } }> }).entries ?? [];
        const last = [...entries].reverse().find((e) => e.item?.type === "assistant_message" && e.item.text?.trim());
        setReply(last?.item?.text?.trim().slice(0, 8000) ?? null);
        setExpanded(false);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [paseo, agentRef, working, stamp]);

  if (working || !reply) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: k.line2, paddingTop: 10, paddingBottom: 12, paddingLeft: inset, paddingRight: 12, gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1, fontFamily: SANS }}>{t("Last reply · {time}", { time: t(ago(stamp)) })}</Text>
        <IconButton
          c={c}
          icon={copied ? "Check" : "Copy"}
          tone={copied ? c.statusSuccess : undefined}
          label={copied ? t("Copied") : t("Copy reply")}
          size={24}
          onPress={() => {
            void copyText(reply)
              .then(flashCopied)
              .catch(() => toast.error(t("Copy failed")));
          }}
        />
        {tall ? <FoldButton c={c} open={expanded} size={24} label={expanded ? t("Collapse") : t("Expand")} onPress={() => setExpanded((v) => !v)} /> : null}
      </View>
      <View style={[{ maxHeight: expanded && full ? full : EXCERPT_H, overflow: "hidden" }, glide, tall && !expanded ? EXCERPT_FADE : null]}>
        <View onLayout={(e) => setFull(e.nativeEvent.layout.height)}>
          <Markdown>{reply}</Markdown>
        </View>
      </View>
      {tall ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }} aria-expanded={expanded}
          hitSlop={10}
          onPress={() => setExpanded((v) => !v)}
          style={(s) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 2, opacity: (s as Hover).hovered ? 0.7 : 1 })}
        >
          <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{expanded ? t("Collapse") : t("Expand")}</Text>
          <Chevron open={expanded} size={13} color={c.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}
