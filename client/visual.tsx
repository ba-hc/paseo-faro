/**
 * The before/after card a UI turn leaves in the chat, with Approve and Reject. Mark up (1.12) lets you
 * pin notes on any frame, take a fresh shot of the running page to pin on, and send the pins, marked
 * on the pictures, to the agent.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Image, Modal, Platform, Pressable, Text, View, type GestureResponderEvent, type ViewStyle } from "react-native";
import type { z } from "zod";
import { VISUAL_META, visualAction, visualCard } from "../shared/contracts";
import { VISUAL_LIVE_META, visualFresh } from "../shared/pin-contracts";
import { readLive, type Frame } from "../shared/pins";
import { useT } from "./i18n";
import { useTooltip } from "./motion";
import { PinLayer, PinPanel, naturalSize, useShot, usePinEditor, type NumberedPin, type PinEditor } from "./pins";
import { R, SANS, T, alpha, type Colors, type Hover } from "./tokens";
import { Chip, Enter, InlineInput, PixelLoader, Segmented, Sheen, edge, listGlass, useEase } from "./ui";
import { hostOverlayOpen, watchHostOverlay } from "./web";

/** The reading column the other chat cards sit in. */
const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const WEB = Platform.OS === "web";
const RATIO = 16 / 10;

type Mode = "side" | "slider" | "after" | "live";
type Shown = { url: string; label: string };
type ShotQuery = ReturnType<typeof useShot>;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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

/** One screenshot under its label; a click opens it full size, and while marking up it takes pins instead. */
function Shot({ c, q, file, label, onOpen, marking, overlay }: { c: Colors; q: ShotQuery; file: string | null; label: string; onOpen: (shot: Shown) => void; marking: boolean; overlay?: ReactNode }) {
  const t = useT();
  const url = q.data?.dataUrl ?? null;
  const tip = useTooltip(c, url && !marking ? t("Open full size") : null);
  const ease = useEase("transform, opacity", 140);
  const picture = url ? (
    <View style={{ width: "100%", aspectRatio: RATIO }}>
      <Image source={{ uri: url }} accessibilityLabel={t("{label} screenshot", { label })} style={{ width: "100%", height: "100%", borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }} resizeMode="contain" />
      {overlay}
    </View>
  ) : null;
  return (
    <View style={{ flex: 1, minWidth: 160, gap: 5 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
      {picture ? (
        marking ? (
          picture
        ) : (
          <Pressable
            {...tip}
            accessibilityRole="imagebutton"
            accessibilityLabel={t("{label} screenshot. Open full size", { label })}
            onPress={() => onOpen({ url: url!, label })}
            style={(st) => [{ borderRadius: R.control, opacity: (st as Hover).hovered ? 0.9 : 1, transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }] }, ease]}
          >
            {picture}
          </Pressable>
        )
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
function Slider({ c, before, after, pinsBefore, pinsAfter }: { c: Colors; before: string; after: string; pinsBefore?: (box: number) => ReactNode; pinsAfter?: (box: number) => ReactNode }) {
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
        {/* Each frame's pins sit on that frame's side of the divider, so a pin never marks a picture that is hidden. */}
        {w > 0 && pinsBefore ? (
          <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: x, overflow: "hidden" }}>
            <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: w }}>{pinsBefore(w)}</View>
          </View>
        ) : null}
        {w > 0 && pinsAfter ? (
          <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: w - x, overflow: "hidden" }}>
            <View style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: w }}>{pinsAfter(w)}</View>
          </View>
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
  // Paseo 0.19.1's own overlays (#overlay-root) trap focus too; with this Modal's trap they would
  // bounce focus forever and freeze the window. So it yields to one at once, and never opens over one.
  useLayoutEffect(() => {
    if (!shot) return;
    return watchHostOverlay(onClose);
  }, [shot, onClose]);
  if (hostOverlayOpen()) return null;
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
  const fresh = useRpc(visualFresh);
  const toast = useToast();
  const verdict = useAgent(agentId, (a) => {
    const v = (a.metadata as Record<string, unknown>)[VISUAL_META] as Record<string, string> | undefined;
    return v?.[d.id] ?? null;
  });
  // The fresh shot of the running page, when one was taken: a third frame to pin on.
  const live = useAgent(agentId, (a) => readLive((a.metadata as Record<string, unknown>)[VISUAL_LIVE_META], d.id), sameJson);
  const ed = usePinEditor(agentId, d.id);
  // A verdict (from here or another device) ends the marking: the keys and the crosshair let go.
  useEffect(() => {
    if (verdict && ed.mark) ed.setMark(false);
  }, [verdict, ed]);
  const before = useShot(d.cwd, d.before, host.id);
  const after = useShot(d.cwd, d.after, host.id);
  const liveShot = useShot(d.cwd, live?.file ?? null, host.id, live?.at ?? 0);
  // Comparing needs two pictures; with one there is nothing to switch.
  const both = !!d.before && !!d.after;
  const [mode, setMode] = useState<Mode>("side");
  const [shown, setShown] = useState<Shown | null>(null);
  const close = useCallback(() => setShown(null), []);
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [shooting, setShooting] = useState(false);
  const [shotError, setShotError] = useState<string | null>(null);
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
  /** Takes a screenshot of the page as it runs now, and shows it. */
  const retake = async () => {
    setShooting(true);
    setShotError(null);
    try {
      const r = await fresh({ agentId, id: d.id });
      if (r.error || !r.file) setShotError(r.error ?? t("The capture command wrote no image."));
      else setMode("live");
    } catch (e) {
      setShotError(e instanceof Error ? e.message : String(e));
    } finally {
      setShooting(false);
    }
  };
  const beforeUrl = before.data?.dataUrl ?? null;
  const afterUrl = after.data?.dataUrl ?? null;
  const hasLive = !!live;
  const chosen: Mode = mode === "live" && !hasLive ? "side" : both || mode === "live" ? mode : "side";
  // While marking, the slider rests: you pin what you see, on After.
  const view: Mode = ed.mark && chosen === "slider" ? "after" : chosen;
  const draft = ed.draft ? { ...ed.draft, n: ed.pins.length + 1 } : null;
  /** The pins of one frame over its picture: the layer takes taps while marking, and only shows them otherwise. */
  const layer = (frame: Frame, q: ShotQuery, showOnly = false): ReactNode =>
    q.data?.dataUrl ? (
      <PinLayer
        c={c}
        frame={frame}
        pins={ed.pins.filter((p: NumberedPin) => p.frame === frame)}
        natural={naturalSize(q.data.dataUrl)}
        mark={ed.mark && !showOnly}
        draft={draft}
        hot={ed.hot}
        selected={ed.selected}
        onSelect={ed.select}
        onShape={ed.place}
        onMove={ed.move}
      />
    ) : null;
  const shot = (frame: Frame, q: ShotQuery, file: string | null, label: string) => <Shot c={c} q={q} file={file} label={label} onOpen={setShown} marking={ed.mark} overlay={layer(frame, q)} />;
  const options: Array<{ key: Mode; label: string }> = [
    { key: "side", label: t("Side by side") },
    { key: "slider", label: t("Slider") },
    { key: "after", label: t("After only") },
    ...(hasLive ? [{ key: "live" as const, label: t("Live page") }] : []),
  ];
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
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {both || hasLive ? <Segmented c={c} label={t("Compare")} stretch={false} value={chosen} onChange={setMode} options={options} /> : null}
            <View style={{ flex: 1 }} />
            {verdict ? null : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Chip c={c} icon="Camera" label={hasLive ? t("Retake live page") : t("Live page")} busy={shooting} disabled={shooting} onPress={() => void retake()} accessibilityLabel={t("Take a screenshot of the running page")} />
                <Chip c={c} icon="Pin" label={t("Mark up")} active={ed.mark} count={ed.pins.length || undefined} onPress={() => ed.setMark(!ed.mark)} accessibilityLabel={ed.mark ? t("Stop marking up") : t("Mark up the screenshots")} />
              </View>
            )}
          </View>
          {view === "slider" ? (
            beforeUrl && afterUrl ? (
              <Slider c={c} before={beforeUrl} after={afterUrl} pinsBefore={() => layer("before", before, true)} pinsAfter={() => layer("after", after, true)} />
            ) : (
              <Placeholder c={c} q={beforeUrl ? after : before} file={beforeUrl ? d.after : d.before} />
            )
          ) : view === "live" ? (
            <View style={{ flexDirection: "row" }}>{shot("live", liveShot, live?.file ?? null, t("Live page"))}</View>
          ) : view === "after" ? (
            <View style={{ flexDirection: "row" }}>{shot("after", after, d.after, t("After"))}</View>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {shot("before", before, d.before, t("Before"))}
              {shot("after", after, d.after, t("After"))}
            </View>
          )}
          <PinPanel c={c} ed={ed as PinEditor} onMiddle={() => ed.place(view === "live" ? "live" : "after", { x: 0.5, y: 0.5 })} />
          {shotError ? (
            <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
              <Icon name="TriangleAlert" size={13} color={c.statusWarning} />
              <Text selectable style={{ flex: 1, color: c.statusWarning, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
                {shotError}
              </Text>
            </View>
          ) : null}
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
            <View style={{ gap: 6 }}>
              {ed.pins.length ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
                  {ed.pins.length === 1 ? t("Your pin goes back with it, on the marked frame.") : t("Your {count} pins go back with it, on the marked frames.", { count: ed.pins.length })}
                </Text>
              ) : null}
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
            </View>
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
