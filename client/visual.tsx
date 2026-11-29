/** The before/after card a UI turn leaves in the chat, with Approve and Reject. */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, Modal, Platform, Pressable, Text, View, type GestureResponderEvent, type ViewStyle } from "react-native";
import type { z } from "zod";
import { VISUAL_META, readShot, visualAction, visualCard } from "../shared/contracts";
import { useT } from "./i18n";
import { useTooltip } from "./motion";
import { R, SANS, T, alpha, type Colors, type Hover } from "./tokens";
import { Chip, Enter, InlineInput, PixelLoader, Segmented, Sheen, edge, listGlass, useEase } from "./ui";

/** The reading column the other chat cards sit in. */
const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const WEB = Platform.OS === "web";
const RATIO = 16 / 10;

type Mode = "side" | "slider" | "after";
type Shown = { url: string; label: string };

function useShot(cwd: string, file: string | null, host: string) {
  const read = useRpc(readShot);
  return useQuery({ queryKey: ["faro-shot", host, cwd, file], queryFn: () => read({ cwd, file: file! }), enabled: !!file, staleTime: Infinity, retry: 1 });
}
type ShotQuery = ReturnType<typeof useShot>;

/** Where a screenshot would be: a loader while it reads, else why there is none. */
function Placeholder({ c, q, file }: { c: Colors; q: ShotQuery; file: string | null }) {
  const t = useT();
  // Loading only while a read is in flight: a missing file or a failed read says so instead.
  const empty = !file ? t("No image") : q.isError ? t("Couldn't load it") : q.data && !q.data.dataUrl ? t("Image gone (cleaned up)") : null;
  return (
    <View style={{ aspectRatio: RATIO, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05), alignItems: "center", justifyContent: "center", gap: 6 }}>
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
  );
}

/** One screenshot under its label; a click opens it full size. */
function Shot({ c, q, file, label, onOpen }: { c: Colors; q: ShotQuery; file: string | null; label: string; onOpen: (shot: Shown) => void }) {
  const t = useT();
  const url = q.data?.dataUrl ?? null;
  const tip = useTooltip(c, url ? t("Open full size") : null);
  const ease = useEase("transform, opacity", 140);
  return (
    <View style={{ flex: 1, minWidth: 160, gap: 5 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
      {url ? (
        <Pressable
          {...tip}
          accessibilityRole="imagebutton"
          accessibilityLabel={t("{label} screenshot. Open full size", { label })}
          onPress={() => onOpen({ url, label })}
          style={(st) => [{ borderRadius: R.control, opacity: (st as Hover).hovered ? 0.9 : 1, transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }] }, ease]}
        >
          <Image source={{ uri: url }} accessibilityLabel={t("{label} screenshot", { label })} style={{ width: "100%", aspectRatio: RATIO, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }} resizeMode="contain" />
        </Pressable>
      ) : (
        <Placeholder c={c} q={q} file={file} />
      )}
    </View>
  );
}

/** A label pinned to a corner of the slider. */
function Corner({ text, side }: { text: string; side: "left" | "right" }) {
  return (
    <View style={{ position: "absolute", top: 8, ...(side === "left" ? { left: 8 } : { right: 8 }), paddingHorizontal: 7, height: 20, justifyContent: "center", borderRadius: R.badge, backgroundColor: "rgba(10, 11, 14, 0.55)" }}>
      <Text style={{ color: "#FFFFFF", fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>{text}</Text>
    </View>
  );
}

/**
 * Before under After, the After cut at a divider you drag (or tap) across: left of it is Before,
 * right of it After. Both images share one box and one fit, so their pixels line up.
 */
function Slider({ c, before, after }: { c: Colors; before: string; after: string }) {
  const t = useT();
  const [w, setW] = useState(0);
  const [pct, setPct] = useState(0.5);
  /** The box's left edge in page coordinates, taken when a drag starts. */
  const left = useRef(0);
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const to = (x: number) => {
    if (w > 0) setPct(clamp(x / w));
  };
  const x = Math.round(w * pct);
  const web = WEB ? ({ cursor: "ew-resize", userSelect: "none", touchAction: "pan-y" } as unknown as ViewStyle) : null;
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t("Divider between before and after")}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct * 100) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => setPct((p) => clamp(p + (e.nativeEvent.actionName === "increment" ? 0.1 : -0.1)))}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e: GestureResponderEvent) => {
        // The children ignore the pointer, so the press lands on this box: locationX is ours.
        left.current = e.nativeEvent.pageX - e.nativeEvent.locationX;
        to(e.nativeEvent.locationX);
      }}
      onResponderMove={(e: GestureResponderEvent) => to(e.nativeEvent.pageX - left.current)}
      style={[{ width: "100%", aspectRatio: RATIO, borderRadius: R.control, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.04) }, web]}
    >
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
        <Image source={{ uri: before }} accessibilityLabel={t("{label} screenshot", { label: t("Before") })} resizeMode="contain" style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: w || "100%" }} />
        {w > 0 ? (
          <>
            <View style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: w - x, overflow: "hidden" }}>
              <Image source={{ uri: after }} accessibilityLabel={t("{label} screenshot", { label: t("After") })} resizeMode="contain" style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: w }} />
            </View>
            <View style={{ position: "absolute", top: 0, bottom: 0, left: x - 1, width: 2, backgroundColor: "#FFFFFF", ...edge("0 0 0 0.5px rgba(0, 0, 0, 0.2), 0 0 8px rgba(0, 0, 0, 0.35)") }} />
            <View
              style={{
                position: "absolute",
                top: "50%",
                left: x - 13,
                marginTop: -13,
                width: 26,
                height: 26,
                borderRadius: 13,
                backgroundColor: "#FFFFFF",
                alignItems: "center",
                justifyContent: "center",
                ...edge("0 1px 4px rgba(0, 0, 0, 0.35)"),
              }}
            >
              <Icon name="ChevronsLeftRight" size={14} color="#16181D" />
            </View>
          </>
        ) : null}
        <Corner text={t("Before")} side="left" />
        <Corner text={t("After")} side="right" />
      </View>
    </View>
  );
}

/** The parts of a DOM key event and window the lightbox reads (no DOM types in this build). */
type KeyEv = { key: string; preventDefault(): void; stopPropagation(): void };
type KeyTarget = { addEventListener?: (type: "keydown", fn: (e: KeyEv) => void, capture: boolean) => void; removeEventListener?: (type: "keydown", fn: (e: KeyEv) => void, capture: boolean) => void };

/** A screenshot over the whole window. Escape, Close or a click anywhere around it closes it. */
function Lightbox({ c, shot, onClose }: { c: Colors; shot: Shown | null; onClose: () => void }) {
  const t = useT();
  // Caught before the chat sees it: Escape there would also stop the agent.
  useEffect(() => {
    const win = globalThis as unknown as KeyTarget;
    if (!shot || !WEB || !win.addEventListener) return;
    const onKey = (e: KeyEv) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    win.addEventListener("keydown", onKey, true);
    return () => win.removeEventListener?.("keydown", onKey, true);
  }, [shot, onClose]);
  return (
    <Modal visible={!!shot} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Close")}
        onPress={onClose}
        style={{ flex: 1, padding: 24, paddingTop: 64, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(8, 9, 12, 0.84)" }}
      >
        {shot ? (
          <Image source={{ uri: shot.url }} accessibilityLabel={t("{label} screenshot", { label: shot.label })} resizeMode="contain" style={{ width: "100%", height: "100%" }} />
        ) : null}
      </Pressable>
      <View pointerEvents="box-none" style={{ position: "absolute", top: 16, left: 24, right: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text style={{ flex: 1, color: "#FFFFFF", fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{shot?.label ?? ""}</Text>
        <Chip c={c} icon="X" label={t("Close")} onPress={onClose} />
      </View>
    </Modal>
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
  const before = useShot(d.cwd, d.before, host.id);
  const after = useShot(d.cwd, d.after, host.id);
  // Comparing needs two pictures; with one there is nothing to switch.
  const both = !!d.before && !!d.after;
  const [mode, setMode] = useState<Mode>("side");
  const [shown, setShown] = useState<Shown | null>(null);
  const close = useCallback(() => setShown(null), []);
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
  const beforeUrl = before.data?.dataUrl ?? null;
  const afterUrl = after.data?.dataUrl ?? null;
  const view = both ? mode : "side";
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
          {both ? (
            <Segmented
              c={c}
              label={t("Compare")}
              stretch={false}
              value={mode}
              onChange={setMode}
              options={[
                { key: "side", label: t("Side by side") },
                { key: "slider", label: t("Slider") },
                { key: "after", label: t("After only") },
              ]}
            />
          ) : null}
          {view === "slider" ? (
            beforeUrl && afterUrl ? (
              <Slider c={c} before={beforeUrl} after={afterUrl} />
            ) : (
              <Placeholder c={c} q={beforeUrl ? after : before} file={beforeUrl ? d.after : d.before} />
            )
          ) : view === "after" ? (
            <View style={{ flexDirection: "row" }}>
              <Shot c={c} q={after} file={d.after} label={t("After")} onOpen={setShown} />
            </View>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              <Shot c={c} q={before} file={d.before} label={t("Before")} onOpen={setShown} />
              <Shot c={c} q={after} file={d.after} label={t("After")} onOpen={setShown} />
            </View>
          )}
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
      <Lightbox c={c} shot={shown} onClose={close} />
    </Enter>
  );
}
