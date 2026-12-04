import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useWorkspace, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View, type TextStyle } from "react-native";
import { useT } from "../i18n";
import { monogram } from "../logic";
import { MONO, SANS, ago, isLight, markFor, neutral, type Colors, type Hover } from "../tokens";
import { DiffStat, Elapsed, edge, useEase } from "../ui";

export function WorkspaceDiff({ c, wsRef }: { c: Colors; wsRef: WorkspaceRef }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11} bar={false} /> : null;
}

export function Since({ c, agent, size = 11.5 }: { c: Colors; agent: PluginAgentSnapshot; size?: number }) {
  const t = useT();
  const since = useWorkspace(agent.workspace, (ws) => ws.statusEnteredAt);
  const style: TextStyle = { color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], fontFamily: MONO };
  if ((agent.status === "running" || agent.status === "initializing") && since) return <Elapsed since={since} style={style} />;
  return <Text style={style}>{t(ago(agent.lastActivityAt))}</Text>;
}

export function ProjectInitial({ name, size = 14 }: { name: string; size?: number }) {
  const m = markFor(`project:${name.trim().toLowerCase()}`);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        backgroundColor: m.bg,
        alignItems: "center",
        justifyContent: "center",
        ...(m.ring ? edge(`inset 0 0 0 0.5px ${m.ring}`) : null),
      }}
    >
      <Text style={{ color: m.fg, fontSize: Math.round(size * 0.6), lineHeight: size, fontWeight: "700", fontFamily: SANS }}>{monogram(name).charAt(0)}</Text>
    </View>
  );
}

export function FilterTab({ c, label, on, onPress, trailing, accessibilityLabel }: { c: Colors; label: string; on: boolean; onPress: () => void; trailing?: string; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color, box-shadow", 150);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: on }} aria-selected={on}
      hitSlop={11}
      onPress={onPress}
      style={(st) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 3,
          height: 22,
          paddingHorizontal: 8,
          borderRadius: 6,
          flexShrink: 1,
          minWidth: 0,
          backgroundColor: on ? k.raised : (st as Hover).hovered ? k.hover : "transparent",
          ...edge(on ? `0 0 0 0.5px ${k.line}` : "none"),
        } as const,
        ease,
      ]}
    >
      <Text numberOfLines={1} style={{ flexShrink: 1, color: on ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {label}
      </Text>
      {trailing ? <Icon name={trailing} size={11} color={c.foregroundMuted} /> : null}
    </Pressable>
  );
}
