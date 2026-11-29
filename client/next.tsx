import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgents, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { openFaro } from "./nav";
import { SANS, agentBucket, isListed, type Hover } from "./tokens";
import { Enter, Glyph, Loading } from "./ui";

/**
 * "Next": the shortcut, Command Center and /next open this screen. It opens the agent that has
 * waited longest; each press steps to the next one. Only screens can navigate, hence a screen.
 */

/** The agent the last jump opened; the next press goes to the one after it while it still waits. */
let cursor: string | null = null;

const waiting = (a: PluginAgentSnapshot) => isListed(a) && agentBucket(a) === "needs";

export function NextScreen({ params, navigation, host, theme, layout }: PluginScreenProps) {
  const c = theme.colors;
  const queue = useAgents({ where: waiting, orderBy: ["lastActivityAt", "asc"] });
  const opened = useRef<string | null>(null);
  // Each press passes a fresh `n`. Without one (a plain link), each mount is its own visit, so the
  // second visit still jumps instead of matching the first one's empty key.
  const mount = useRef(`m${Math.random().toString(36).slice(2)}`);
  const visit = params.n ?? mount.current;
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setSettled(false);
    // The agent list is usually there at once; this only covers a cold start.
    const t = setTimeout(() => setSettled(true), 400);
    return () => clearTimeout(t);
  }, [visit]);

  // Opened for one agent (a council that just started, say): go straight there.
  useEffect(() => {
    if (!navigation || !params.agent || opened.current === visit) return;
    opened.current = visit;
    navigation.openAgent({ agentId: params.agent, serverId: host.id });
  }, [navigation, params.agent, visit, host.id]);

  useEffect(() => {
    if (params.agent) return;
    if (!navigation || queue.length === 0 || opened.current === visit) return;
    const at = cursor ? queue.findIndex((ref) => ref.id === cursor) : -1;
    const target = queue[at + 1] ?? queue[0]!;
    opened.current = visit;
    cursor = target.id;
    // The queue spans every host: open the agent on its own.
    navigation.openAgent({ agentId: target.id, serverId: target.hostId ?? host.id });
  }, [navigation, queue, visit, params.agent, host.id]);

  if (params.agent || queue.length > 0 || !settled) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }} accessibilityLabel="Opening the next agent">
        <Loading c={c} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: layout.compact ? 16 : 24 }}>
      <Enter style={{ alignItems: "center", gap: 12, maxWidth: 360 }}>
        <Glyph seed="faro-calm" size={44} />
        <Text style={{ color: c.foreground, fontSize: 18, fontWeight: "600", fontFamily: SANS, letterSpacing: -0.3 }}>Nothing waiting</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, textAlign: "center", lineHeight: 19 }}>
          {navigation ? "This jumps to the next agent that needs you." : "Update Paseo to jump between agents."}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => openFaro("mission")}>
          {(s) => (
            <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: 13, fontWeight: "600", paddingVertical: 6 }}>Open Mission Control</Text>
          )}
        </Pressable>
      </Enter>
    </View>
  );
}
