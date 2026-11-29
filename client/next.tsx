import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgents, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { isMarkedRead, openFaro, useReadMarks } from "./nav";
import { useT } from "./i18n";
import { SANS, agentBucket, isListed, isUnread, type Hover } from "./tokens";
import { Enter, Glyph, Loading } from "./ui";

/**
 * "Next": the shortcut, Command Center and /next open this screen. It opens the agent that has
 * waited longest; each press steps to the next one. Only screens can navigate, hence a screen.
 * With `params.unread` it walks finished agents you haven't read instead (Ctrl+Shift+,).
 */

/** The agent the last jump opened; the next press goes to the one after it while it still waits. */
const cursors: { needs: string | null; unread: string | null } = { needs: null, unread: null };

const waiting = (a: PluginAgentSnapshot) => isListed(a) && agentBucket(a) === "needs";
const unread = (a: PluginAgentSnapshot) => isListed(a) && isUnread(a) && !isMarkedRead(a);

export function NextScreen({ params, navigation, host, theme, layout }: PluginScreenProps) {
  const c = theme.colors;
  const t = useT();
  useReadMarks();
  const mode = params.unread ? "unread" : "needs";
  // Both run every render (hooks can't be conditional); only one is used.
  const needsQueue = useAgents({ where: waiting, orderBy: ["lastActivityAt", "asc"] });
  const unreadQueue = useAgents({ where: unread, orderBy: ["lastActivityAt", "asc"] });
  const queue = mode === "unread" ? unreadQueue : needsQueue;
  const opened = useRef<string | null>(null);
  // Each press passes a fresh `n`. Without one (a plain link), each mount is its own visit, so the
  // second visit still jumps instead of matching the first one's empty key.
  const mount = useRef(`m${Math.random().toString(36).slice(2)}`);
  const visit = `${mode}:${params.n ?? mount.current}`;
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setSettled(false);
    // The agent list is usually there at once; this only covers a cold start.
    const timer = setTimeout(() => setSettled(true), 400);
    return () => clearTimeout(timer);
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
    const cursor = cursors[mode];
    const at = cursor ? queue.findIndex((ref) => ref.id === cursor) : -1;
    const target = queue[at + 1] ?? queue[0]!;
    opened.current = visit;
    cursors[mode] = target.id;
    // The queue spans every host: open the agent on its own. Opening it is also what clears unread.
    navigation.openAgent({ agentId: target.id, serverId: target.hostId ?? host.id });
  }, [navigation, queue, visit, params.agent, host.id, mode]);

  if (params.agent || queue.length > 0 || !settled) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }} accessibilityLabel={t("Opening the next agent")}>
        <Loading c={c} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: layout.compact ? 16 : 24 }}>
      <Enter style={{ alignItems: "center", gap: 12, maxWidth: 360 }}>
        <Glyph seed="faro-calm" size={44} />
        <Text style={{ color: c.foreground, fontSize: 18, fontWeight: "600", fontFamily: SANS, letterSpacing: -0.3 }}>
          {mode === "unread" ? t("Nothing unread") : t("Nothing waiting")}
        </Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, textAlign: "center", lineHeight: 19, fontFamily: SANS }}>
          {!navigation
            ? t("Update Paseo to jump between agents.")
            : mode === "unread"
              ? t("This jumps to the next finished agent you haven't read.")
              : t("This jumps to the next agent that needs you.")}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => openFaro("mission")}>
          {(s) => (
            <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: 13, fontWeight: "600", paddingVertical: 6, fontFamily: SANS }}>
              {t("Open Mission Control")}
            </Text>
          )}
        </Pressable>
      </Enter>
    </View>
  );
}

// This module typechecks without the DOM library; declare only the keydown surface it uses.
type KeyLike = {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
};
type KeyTarget = {
  addEventListener(type: "keydown", fn: (e: KeyLike) => void, capture: boolean): void;
  removeEventListener(type: "keydown", fn: (e: KeyLike) => void, capture: boolean): void;
};

/**
 * Cmd+Shift+, on macOS, Ctrl+Shift+, elsewhere: the next finished agent you haven't read. The
 * sibling of Ctrl+Shift+. (next that needs you), installed the same way: a capturing listener.
 */
export function installUnreadShortcut(open: () => void): () => void {
  const win = (globalThis as { window?: KeyTarget }).window;
  if (Platform.OS !== "web" || !win?.addEventListener) return () => undefined;
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator;
  const mac = /Mac|iPhone|iPad/.test(nav?.platform ?? nav?.userAgent ?? "");
  const listener = (e: KeyLike) => {
    if (e.code !== "Comma" || !e.shiftKey || e.altKey || e.repeat || e.isComposing) return;
    if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    // Each host's copy of Faro listens too; one is enough.
    e.stopImmediatePropagation();
    open();
  };
  win.addEventListener("keydown", listener, true);
  return () => win.removeEventListener("keydown", listener, true);
}
