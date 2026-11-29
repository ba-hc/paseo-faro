/** The before/after card a UI turn leaves in the chat, with Approve and Reject. */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, Text, View } from "react-native";
import type { z } from "zod";
import { VISUAL_META, readShot, visualAction, visualCard } from "../shared/contracts";
import { useT } from "./i18n";
import { R, SANS, T, alpha, type Colors } from "./tokens";
import { Chip, Enter, InlineInput, PixelLoader, Sheen, listGlass } from "./ui";

/** The reading column the other chat cards sit in. */
const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

function Shot({ cwd, file, label, host, c }: { cwd: string; file: string | null; label: string; host: string; c: Colors }) {
  const t = useT();
  const read = useRpc(readShot);
  const q = useQuery({ queryKey: ["faro-shot", host, cwd, file], queryFn: () => read({ cwd, file: file! }), enabled: !!file, staleTime: Infinity, retry: 1 });
  const url = q.data?.dataUrl ?? null;
  // Loading only while a read is in flight: a missing file or a failed read says so instead.
  const empty = !file ? t("No image") : q.isError ? t("Couldn't load it") : q.data && !url ? t("Image gone (cleaned up)") : null;
  return (
    <View style={{ flex: 1, minWidth: 160, gap: 5 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
      {url ? (
        <Image source={{ uri: url }} accessibilityLabel={t("{label} screenshot", { label })} style={{ width: "100%", aspectRatio: 16 / 10, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }} resizeMode="contain" />
      ) : (
        <View style={{ aspectRatio: 16 / 10, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05), alignItems: "center", justifyContent: "center", gap: 6 }}>
          {empty ? (
            <>
              <Icon name={q.isError ? "ImageOff" : "Image"} size={16} color={alpha(c.foregroundMuted, 0.7)} />
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{empty}</Text>
              {q.isError ? <Chip c={c} flat icon="RotateCcw" label={t("Retry")} onPress={() => void q.refetch()} /> : null}
            </>
          ) : (
            <PixelLoader color={c.foregroundMuted} size={3} />
          )}
        </View>
      )}
    </View>
  );
}

export function VisualCard({ item, theme, agentId, host }: PluginTimelineItemProps<z.output<typeof visualCard>>) {
  const c = theme.colors;
  const d = item.data;
  const t = useT();
  const act = useRpc(visualAction);
  const toast = useToast();
  const verdict = useAgent(agentId, (a) => {
    const v = (a.metadata as Record<string, unknown>)[VISUAL_META] as Record<string, string> | undefined;
    return v?.[d.id] ?? null;
  });
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const send = async (v: "approve" | "reject") => {
    setBusy(v);
    try {
      const r = await act({ agentId, id: d.id, verdict: v, ...(note.trim() ? { note: note.trim() } : {}) });
      toast.show(t(r.message));
      setRejecting(false);
      setNote("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Enter style={{ ...COLUMN, paddingVertical: 6 }}>
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ padding: 14, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
            <View style={{ width: 24, height: 24, borderRadius: R.mark, backgroundColor: alpha(c.accent, 0.16), alignItems: "center", justifyContent: "center" }}>
              <Icon name="Images" size={14} color={c.accent} />
            </View>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>{t("Before / after")}</Text>
            <View style={{ flex: 1 }} />
            <Text selectable numberOfLines={1} style={{ flexShrink: 1, maxWidth: 260, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
              {d.url}
            </Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <Shot cwd={d.cwd} file={d.before} label={t("Before")} host={host.id} c={c} />
            <Shot cwd={d.cwd} file={d.after} label={t("After")} host={host.id} c={c} />
          </View>
          {d.error ? (
            <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
              <Icon name="TriangleAlert" size={13} color={c.statusWarning} />
              <Text selectable style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {d.error}
              </Text>
            </View>
          ) : null}
          {verdict ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name={verdict === "approve" ? "CircleCheck" : "Undo2"} size={14} color={verdict === "approve" ? c.statusSuccess : c.statusDanger} />
              <Text style={{ color: verdict === "approve" ? c.statusSuccess : c.statusDanger, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
                {verdict === "approve" ? t("Approved") : t("Rejected: sent back")}
              </Text>
            </View>
          ) : rejecting ? (
            <InlineInput
              c={c}
              value={note}
              onChange={setNote}
              onSubmit={() => void send("reject")}
              onCancel={() => {
                setRejecting(false);
                setNote("");
              }}
              placeholder={t("What looks wrong? (optional)")}
              optional
              submitLabel={t("Send back")}
              busy={busy === "reject"}
            />
          ) : (
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Chip c={c} icon="Check" label={t("Approve")} busy={busy === "approve"} disabled={!!busy} onPress={() => void send("approve")} />
              <Chip c={c} icon="X" label={t("Reject")} disabled={!!busy} onPress={() => setRejecting(true)} />
            </View>
          )}
        </View>
      </View>
    </Enter>
  );
}
