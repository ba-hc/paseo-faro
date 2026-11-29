/** The before/after card a UI turn leaves in the chat, with Approve and Reject. */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, Text, TextInput, View } from "react-native";
import type { z } from "zod";
import { VISUAL_META, readShot, visualAction, visualCard } from "../shared/contracts";
import { R, alpha } from "./tokens";
import { Chip } from "./ui";

function Shot({ cwd, file, label, host, c }: { cwd: string; file: string | null; label: string; host: string; c: { foregroundMuted: string; foreground: string } }) {
  const read = useRpc(readShot);
  const q = useQuery({ queryKey: ["faro-shot", host, cwd, file], queryFn: () => read({ cwd, file: file! }), enabled: !!file, staleTime: Infinity });
  return (
    <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{label}</Text>
      {q.data?.dataUrl ? (
        <Image source={{ uri: q.data.dataUrl }} accessibilityLabel={`${label} screenshot`} style={{ width: "100%", aspectRatio: 16 / 10, borderRadius: 8 }} resizeMode="contain" />
      ) : (
        <View style={{ aspectRatio: 16 / 10, borderRadius: 8, backgroundColor: alpha(c.foreground, 0.05), alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{file ? "Loading…" : "No image"}</Text>
        </View>
      )}
    </View>
  );
}

export function VisualCard({ item, theme, agentId, host }: PluginTimelineItemProps<z.output<typeof visualCard>>) {
  const c = theme.colors;
  const d = item.data;
  const act = useRpc(visualAction);
  const toast = useToast();
  const verdict = useAgent(agentId, (a) => {
    const v = (a.metadata as Record<string, unknown>)[VISUAL_META] as Record<string, string> | undefined;
    return v?.[d.id] ?? null;
  });
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async (v: "approve" | "reject") => {
    setBusy(true);
    try {
      const r = await act({ agentId, id: d.id, verdict: v, ...(note.trim() ? { note: note.trim() } : {}) });
      toast.show(r.message);
      setRejecting(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: R.card, backgroundColor: alpha(c.foreground, 0.04), borderWidth: 1, borderColor: alpha(c.foreground, 0.08), marginVertical: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Images" size={14} color={c.accent} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>Before / after</Text>
        <Text numberOfLines={1} style={{ maxWidth: 220, color: c.foregroundMuted, fontSize: 11 }}>
          {d.url}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Shot cwd={d.cwd} file={d.before} label="Before" host={host.id} c={c} />
        <Shot cwd={d.cwd} file={d.after} label="After" host={host.id} c={c} />
      </View>
      {d.error ? <Text style={{ color: c.statusWarning, fontSize: 11.5 }}>{d.error}</Text> : null}
      {verdict ? (
        <Text style={{ color: verdict === "approve" ? c.statusSuccess : c.statusDanger, fontSize: 12, fontWeight: "600" }}>{verdict === "approve" ? "Approved" : "Rejected: sent back"}</Text>
      ) : rejecting ? (
        <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
          <TextInput
            autoFocus
            value={note}
            onChangeText={setNote}
            placeholder="What looks wrong?"
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: 12, paddingVertical: 6, paddingHorizontal: 8, borderRadius: R.control, borderWidth: 1, borderColor: c.border }}
          />
          <Chip c={c} icon="Send" label="Send back" busy={busy} disabled={busy} onPress={() => void send("reject")} />
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap: 6 }}>
          <Chip c={c} icon="Check" label="Approve" busy={busy} disabled={busy} onPress={() => void send("approve")} />
          <Chip c={c} icon="X" label="Reject" disabled={busy} onPress={() => setRejecting(true)} />
        </View>
      )}
    </View>
  );
}
