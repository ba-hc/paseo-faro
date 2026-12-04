/**
 * Linked cards (4.11): "Then…" on a working card starts another task when that thread finishes.
 * The popover takes the task; the queued card waits under its thread in the Working lane, says what
 * it waits for, and can start now or be unlinked (with an undo, like an archive). Nothing starts
 * before the thread finishes cleanly or you press Start now, and a failed thread blocks the link
 * instead of starting it (the daemon says so once).
 */
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, type RefObject } from "react";
import { Platform, Text, View } from "react-native";
import { LINK_PROMPT_MAX, titleFrom } from "../shared/mission";
import { linkAdd } from "../shared/mission-rpc";
import { useT } from "./i18n";
import type { LinkRow } from "./mission-data";
import { PopHeader, Popover } from "./popover";
import { R, SANS, alpha, folderName, isLight, neutral, type Colors, accentInk } from "./tokens";
import { Button, IconButton } from "./ui";

const WEB = Platform.OS === "web";
const CARD_R = 16;

/** The "Then…" popover: what to start when this thread finishes. */
export function LinkPopover({ c, agent, anchor, compact, onClose, onLinked }: { c: Colors; agent: PluginAgentSnapshot | null; anchor: RefObject<unknown>; compact: boolean; onClose: () => void; onLinked: () => void }) {
  const t = useT();
  const toast = useToast();
  const add = useRpc(linkAdd);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (agent) setText("");
  }, [agent?.id]);
  const go = async () => {
    const prompt = text.trim();
    if (!agent || !prompt || busy) return;
    setBusy(true);
    try {
      await add({ after: agent.id, prompt, cwd: agent.cwd, workspaceId: agent.workspaceId });
      toast.show(t("Linked. It starts when “{title}” finishes.", { title: agent.title?.trim() || t("Untitled") }));
      onLinked();
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover c={c} open={!!agent} onClose={onClose} anchor={anchor} compact={compact} width={340} maxHeight={360} align="end" label={t("Then…")}>
      <PopHeader c={c} title={t("When it finishes")} right={agent?.title?.trim() ?? null} />
      <View style={{ paddingHorizontal: 8, paddingBottom: 8, gap: 8 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t("Then start…")}
          placeholderTextColor={c.foregroundMuted}
          accessibilityLabel={t("The task to start next")}
          autoFocus
          multiline
          maxLength={LINK_PROMPT_MAX}
          onKeyPress={(e) => {
            const k = e.nativeEvent as { key: string; shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
            // Enter links; Shift+Enter is a new line.
            if (k.key === "Enter" && !k.shiftKey && WEB) {
              e.preventDefault?.();
              void go();
            }
          }}
          style={{ minHeight: 60, maxHeight: 140, paddingHorizontal: 10, paddingVertical: 8, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.06), color: c.foreground, fontSize: 13, lineHeight: 18, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("It waits under this card and starts on its own when this one finishes. A failure holds it back.")}</Text>
          <Button c={c} size="sm" variant="primary" icon="Link" label={t("Link")} busy={busy} disabled={!text.trim() || busy} onPress={() => void go()} />
        </View>
      </View>
    </Popover>
  );
}

/**
 * A task waiting for a thread: a dashed card under it, its title, what it waits for, and two ways
 * out: Start now, or unlink. Its place in the lane never moves while it waits.
 */
export function QueuedCard({ c, link, afterTitle, onStart, onUnlink, busy }: { c: Colors; link: LinkRow; afterTitle: string | null; onStart: () => void; onUnlink: () => void; busy: boolean }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const title = titleFrom(link.prompt);
  return (
    <View
      accessibilityLabel={t("Queued: {title}", { title })}
      style={{ borderStyle: "dashed", borderWidth: 1, borderColor: k.line, borderRadius: CARD_R, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 8, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.025 : 0.04) }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}>
        <Icon name="Link" size={13} color={c.accent} />
        <Text style={{ color: accentInk(c), fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{t("Queued")}</Text>
        <View style={{ flex: 1 }} />
      </View>
      <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "500", letterSpacing: -0.1, fontFamily: SANS, marginBottom: 6 }}>
        {title}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <Icon name="CornerDownRight" size={12} color={c.foregroundMuted} />
        <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {afterTitle ? t("Starts when “{title}” finishes", { title: afterTitle }) : t("The thread it waited for isn't working. Start it now or unlink it.")}
        </Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8, minHeight: 28 }}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {folderName(link.cwd)}
        </Text>
        <Button c={c} size="xs" variant="ghost" label={t("Start now")} busy={busy} disabled={busy} onPress={onStart} />
        <IconButton c={c} icon="Unlink" size={24} label={t("Unlink")} disabled={busy} onPress={onUnlink} />
      </View>
    </View>
  );
}
