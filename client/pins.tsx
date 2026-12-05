/**
 * Pins on the before/after card (1.12 G): tap a screenshot to drop a numbered pin, drag to frame an
 * area, write what should change there. Pins live on the agent, so a phone and the desktop show the
 * same ones; they go to the agent with the marked frames, and the frames stay in the thread as a card.
 *
 * Everything here is React Native: a pin is a View placed in percent of the picture (never of the box
 * the picture sits in), moved with the responder system, and nudged with the arrow keys on the web.
 */
import { useAgent, useComposers, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Image, Modal, Platform, Pressable, Text, TextInput, View, useWindowDimensions, type GestureResponderEvent, type ViewStyle } from "react-native";
import type { z } from "zod";
import { readShot } from "../shared/contracts";
import { NOTES_SOURCE, NOTES_URL, noteHash } from "../shared/notes";
import { PINS_KIND, VISUAL_PINS_META, pinsCard, visualPinsSend, visualPinsSet } from "../shared/pin-contracts";
import {
  FRAME_NAME,
  MAX_PINS,
  NOTE_MAX,
  cardPins,
  clamp01,
  fitRect,
  framesOf,
  isArea,
  moveTo,
  newPinId,
  nudge,
  numbered,
  pinsLabel,
  pinsText,
  pngSize,
  removePins,
  restorePins,
  shapeOf,
  withText,
  type Frame,
  type Pin,
} from "../shared/pins";
import { guarded } from "./boundary";
import { useT } from "./i18n";
import { Collapse } from "./motion";
import { MONO, R, SANS, alpha, isLight, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Enter, Kbd, edge, useReducedMotion } from "./ui";
import { hostOverlayOpen, installKeys, watchHostOverlay } from "./web";

const WEB = Platform.OS === "web";
const RATIO = 16 / 10;

export type NumberedPin = Pin & { n: number };
/** A pin being written: placed, but not saved until it has a note. */
export type Draft = Pick<Pin, "x" | "y" | "w" | "h" | "frame"> & { text: string };

// ── Screenshots ───────────────────────────────────────────────────────────────────────────────

/** A screenshot of the host's `.faro/shots`, by its file name. `version` makes a retaken one a new picture. */
export function useShot(cwd: string, file: string | null, host: string, version = 0) {
  const read = useRpc(readShot);
  return useQuery({ queryKey: ["faro-shot", host, cwd, file, version], queryFn: () => read({ cwd, file: file! }), enabled: !!file, staleTime: Infinity, retry: 1 });
}

/** The pixel size of a screenshot read as a data URL, from its PNG header (no image decoding). */
export const naturalSize = (dataUrl: string | null | undefined): { w: number; h: number } | null => pngSize(dataUrl);

// ── Which card is being marked ────────────────────────────────────────────────────────────────

const marking = { id: null as string | null, listeners: new Set<() => void>() };
const subscribeMarking = (l: () => void) => {
  marking.listeners.add(l);
  return () => {
    marking.listeners.delete(l);
  };
};
const setMarking = (id: string | null) => {
  if (marking.id === id) return;
  marking.id = id;
  for (const l of marking.listeners) l();
};

/** Whether this card is in mark-up mode. Only one card is at a time: the keys belong to it. */
function useMarking(id: string): [boolean, (on: boolean) => void] {
  const current = useSyncExternalStore(subscribeMarking, () => marking.id, () => null);
  const set = useCallback((on: boolean) => setMarking(on ? id : marking.id === id ? null : marking.id), [id]);
  useEffect(
    () => () => {
      if (marking.id === id) setMarking(null);
    },
    [id],
  );
  return [current === id, set];
}

// ── The state of one card's pins ──────────────────────────────────────────────────────────────

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const NO_PINS: Pin[] = [];
/** How long a removed pin can be taken back. */
const UNDO_MS = 5_500;

export type PinEditor = ReturnType<typeof usePinEditor>;

/**
 * Everything the card needs to mark up its screenshots: the pins (kept on the agent, shown at once
 * from here while they save), the one being written, the selected one, and the verbs. Removing a pin
 * leaves a line with Undo for a few seconds, since a stray tap shouldn't cost a note.
 */
export function usePinEditor(agentId: string, id: string) {
  const t = useT();
  const toast = useToast();
  const save = useRpc(visualPinsSet);
  const send = useRpc(visualPinsSend);
  const [composer] = useComposers({ agentId });
  const [mark, setMark] = useMarking(id);
  const remote = useAgent(agentId, (a) => cardPins((a.metadata as Record<string, unknown>)[VISUAL_PINS_META], id), sameJson) ?? NO_PINS;
  // What was just changed shows at once; the agent's own copy takes over when it matches (or after a few seconds).
  const [local, setLocal] = useState<Pin[] | null>(null);
  useEffect(() => {
    if (local && sameJson(local, remote)) setLocal(null);
  }, [local, remote]);
  useEffect(() => {
    if (!local) return;
    const timer = setTimeout(() => setLocal(null), 5_000);
    return () => clearTimeout(timer);
  }, [local]);
  const pins = local ?? remote;
  const latest = useRef(pins);
  latest.current = pins;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ text: string; restore: () => void } | null>(null);
  const [sending, setSending] = useState(false);
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));

  // Saves go one after another, so a quick run of drags can't land out of order, and Send now waits for the last one.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const persist = useCallback(
    (next: Pin[]) => {
      latest.current = next;
      setLocal(next);
      saving.current = saving.current
        .then(() => save({ agentId, id, pins: next }))
        .catch((e: unknown) => {
          setLocal(null);
          toast.error(e instanceof Error ? e.message : String(e));
        });
    },
    [agentId, id, save, toast],
  );

  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  const list = useMemo(() => numbered(pins), [pins]);

  const api = {
    pins: list,
    mark,
    draft,
    selected,
    hot,
    editing,
    undo,
    sending,
    canAttach: !!composer,
    setMark: (on: boolean) => {
      setMark(on);
      if (!on) {
        setDraft(null);
        setSelected(null);
        setEditing(null);
      }
    },
    setHot,
    select: (pinId: string | null) => {
      setSelected(pinId);
      setHot(pinId);
    },
    /** A tap or a drag on a frame: places a pin there and waits for its note. */
    place: (frame: Frame, shape: Pick<Pin, "x" | "y" | "w" | "h">) => {
      if (latest.current.length >= MAX_PINS) {
        toast.show(t("That's enough pins for one card. Send these first."));
        return;
      }
      setSelected(null);
      setDraft({ frame, ...shape, text: "" });
    },
    setDraftText: (text: string) => setDraft((d) => (d ? { ...d, text } : d)),
    discardDraft: () => setDraft(null),
    commitDraft: () => {
      const d = draft;
      const text = d?.text.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
      if (!d || !text) return;
      const pin: Pin = { id: newPinId(latest.current), frame: d.frame, x: d.x, y: d.y, ...(d.w != null && d.h != null ? { w: d.w, h: d.h } : {}), text };
      persist([...latest.current, pin]);
      setDraft(null);
      setSelected(pin.id);
    },
    move: (pinId: string, x: number, y: number) => persist(latest.current.map((p) => (p.id === pinId ? moveTo(p, x, y) : p))),
    nudge: (pinId: string, dx: -1 | 0 | 1, dy: -1 | 0 | 1, big = false) => persist(latest.current.map((p) => (p.id === pinId ? nudge(p, dx, dy, big) : p))),
    startEdit: (pinId: string) => setEditing(pinId),
    stopEdit: (text?: string) => {
      const pinId = editing;
      setEditing(null);
      if (pinId && text != null && text.trim()) persist(withText(latest.current, pinId, text));
    },
    remove: (ids: readonly string[]) => {
      const { pins: left, removed } = removePins(latest.current, ids);
      if (!removed.length) return;
      persist(left);
      setSelected((s) => (s && ids.includes(s) ? null : s));
      setEditing((e) => (e && ids.includes(e) ? null : e));
      const nums = removed.map((r) => r.index + 1);
      setUndo({
        text: removed.length === 1 ? t("Pin {n} removed", { n: nums[0]! }) : t("{count} pins removed", { count: removed.length }),
        restore: () => {
          persist(restorePins(latest.current, removed));
          setUndo(null);
        },
      });
    },
    dropUndo: () => setUndo(null),
    /** Sends the pins to the agent now, with the marked frames. */
    sendNow: async (note?: string) => {
      setSending(true);
      try {
        await saving.current;
        const r = await send({ agentId, id, ...(note?.trim() ? { note: note.trim() } : {}) });
        toast.show(r.sent === 1 ? t("Sent 1 pin.") : t("Sent {count} pins.", { count: r.sent }));
        setLocal([]);
        setMark(false);
        setDraft(null);
        setSelected(null);
      } catch (e) {
        fail(e);
      } finally {
        setSending(false);
      }
    },
    /** Puts the pins on the composer as one chip, so they go with whatever you write next. */
    attach: () => {
      if (!composer || !latest.current.length) return;
      const text = pinsText(latest.current, { id });
      composer.addAttachment({
        sourceId: NOTES_SOURCE,
        item: { id: `pins-${id}-${noteHash(text)}`, identifier: "Pins", title: pinsLabel(latest.current), url: NOTES_URL, text, resourceType: "note-pins" },
      });
      toast.show(t("Added to your next message."));
    },
  };

  // Keys while marking (web): Escape steps back one level, arrows nudge the selected pin, Delete removes it.
  const keys = useRef(api);
  keys.current = api;
  useEffect(() => {
    if (!mark) return;
    return installKeys((k) => {
      if (k.typing || k.dialog || k.mod || k.alt) return false;
      const a = keys.current;
      if (k.key === "Escape") {
        if (a.draft) a.discardDraft();
        else if (a.selected) a.select(null);
        else a.setMark(false);
        return true;
      }
      const sel = a.selected;
      if (!sel) return false;
      if (k.key === "Delete" || k.key === "Backspace") {
        a.remove([sel]);
        return true;
      }
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k.key] as [-1 | 0 | 1, -1 | 0 | 1] | undefined;
      if (!step) return false;
      a.nudge(sel, step[0], step[1], k.shift);
      return true;
    });
  }, [mark]);
  return api;
}

// ── A pin ─────────────────────────────────────────────────────────────────────────────────────

const PIN_RING = "0 0 0 2px #FFFFFF, 0 6px 16px -2px rgba(0, 0, 0, 0.45)";

/** The numbered disc, centred on the point it marks. */
function Disc({ c, n, size = 24, hot, draft, selected }: { c: Colors; n: number; size?: number; hot?: boolean; draft?: boolean; selected?: boolean }) {
  const reduce = useReducedMotion();
  return (
    <View
      style={[
        {
          position: "absolute",
          left: -size / 2,
          top: -size / 2,
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: draft ? "#FFFFFF" : c.accent,
          transform: [{ scale: hot || selected ? 1.16 : 1 }],
        },
        edge(draft ? `0 0 0 2px ${c.accent}, 0 6px 16px -2px rgba(0, 0, 0, 0.45)` : selected ? `${PIN_RING}, 0 0 0 6px ${alpha(c.accent, 0.4)}` : PIN_RING),
        WEB && !reduce ? ({ transition: "transform 160ms cubic-bezier(0.32, 0.72, 0, 1)" } as unknown as ViewStyle) : null,
      ]}
    >
      <Text style={{ color: draft ? c.accent : c.accentForeground, fontSize: size > 20 ? 12 : 10, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{n}</Text>
    </View>
  );
}

/** A framed area: its outline and wash, with the disc on its corner. */
function AreaBox({ c, pin, n, hot, draft, selected }: { c: Colors; pin: Pick<Pin, "x" | "y" | "w" | "h">; n: number; hot?: boolean; draft?: boolean; selected?: boolean }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: `${pin.x * 100}%`,
        top: `${pin.y * 100}%`,
        width: `${(pin.w ?? 0) * 100}%`,
        height: `${(pin.h ?? 0) * 100}%`,
        borderRadius: 6,
        borderWidth: 2,
        borderColor: c.accent,
        borderStyle: draft ? "dashed" : "solid",
        backgroundColor: alpha(c.accent, hot || selected ? 0.2 : draft ? 0.08 : 0.1),
      }}
    >
      <View style={{ position: "absolute", left: -2, top: -2 }}>
        <Disc c={c} n={n} draft={draft} hot={hot} selected={selected} />
      </View>
    </View>
  );
}

/** One saved pin on a layer: a disc you can press (select) or drag (move), or an area with its disc. */
function PinMark({ c, pin, rect, mark, hot, selected, onSelect, onMove }: { c: Colors; pin: NumberedPin; rect: { width: number; height: number }; mark: boolean; hot: boolean; selected: boolean; onSelect: (id: string) => void; onMove: (id: string, x: number, y: number) => void }) {
  const t = useT();
  const drag = useRef<{ px: number; py: number; x: number; y: number; moved: boolean; to: { x: number; y: number } | null } | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const area = isArea(pin);
  const x = at?.x ?? pin.x;
  const y = at?.y ?? pin.y;
  const label = t("Pin {n}: {note}", { n: pin.n, note: pin.text });
  const grab = {
    accessible: true,
    accessibilityRole: "button" as const,
    accessibilityLabel: label,
    accessibilityActions: [{ name: "left" }, { name: "right" }, { name: "up" }, { name: "down" }],
    onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
      const step = { left: [-0.02, 0], right: [0.02, 0], up: [0, -0.02], down: [0, 0.02] }[e.nativeEvent.actionName];
      if (step) onMove(pin.id, pin.x + step[0]!, pin.y + step[1]!);
    },
    onStartShouldSetResponder: () => mark,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (e: GestureResponderEvent) => {
      drag.current = { px: e.nativeEvent.pageX, py: e.nativeEvent.pageY, x: pin.x, y: pin.y, moved: false, to: null };
    },
    onResponderMove: (e: GestureResponderEvent) => {
      const d = drag.current;
      if (!d || !rect.width || !rect.height) return;
      const dx = e.nativeEvent.pageX - d.px;
      const dy = e.nativeEvent.pageY - d.py;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      const moved = moveTo(pin, d.x + dx / rect.width, d.y + dy / rect.height);
      // Keep the last point here as well as in state: a release can arrive before React paints it.
      d.to = { x: moved.x, y: moved.y };
      setAt({ x: moved.x, y: moved.y });
    },
    onResponderRelease: () => {
      const d = drag.current;
      drag.current = null;
      if (d?.moved && d.to) onMove(pin.id, d.to.x, d.to.y);
      else onSelect(pin.id);
      setAt(null);
    },
    onResponderTerminate: () => {
      drag.current = null;
      setAt(null);
    },
  };
  const webCursor = WEB && mark ? ({ cursor: at ? "grabbing" : "grab", userSelect: "none" } as unknown as ViewStyle) : null;
  // The touch target is a real 28 px View around the 24 px disc (a finger finds it, and native hit-tests
  // inside a view's bounds); the area's outline never takes a tap meant for the picture.
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
      {area ? <AreaBox c={c} pin={{ ...pin, x, y }} n={pin.n} hot={hot} selected={selected} /> : null}
      <View pointerEvents="box-none" style={{ position: "absolute", left: `${x * 100}%`, top: `${y * 100}%`, width: 0, height: 0, zIndex: at ? 4 : 1 }}>
        <View {...grab} style={[{ position: "absolute", left: -14, top: -14, width: 28, height: 28 }, webCursor]}>
          {area ? null : (
            <View pointerEvents="none" style={{ position: "absolute", left: 14, top: 14 }}>
              <Disc c={c} n={pin.n} hot={hot} selected={selected} />
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

/**
 * The pins over one picture. `natural` is the picture's pixel size: a `contain`-fitted picture sits
 * inside its box with bars at the sides or the top, and the pins are placed in the picture, not the
 * box. In mark mode a tap places a pin and a drag frames an area; otherwise it only shows them.
 */
export function PinLayer({
  c,
  frame,
  pins,
  natural,
  mark,
  draft,
  hot,
  selected,
  onSelect,
  onShape,
  onMove,
}: {
  c: Colors;
  frame: Frame;
  pins: readonly NumberedPin[];
  natural: { w: number; h: number } | null;
  mark: boolean;
  draft: (Draft & { n: number }) | null;
  hot: string | null;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onShape: (frame: Frame, shape: Pick<Pin, "x" | "y" | "w" | "h">) => void;
  onMove: (id: string, x: number, y: number) => void;
}) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const rect = natural ? fitRect(box.w, box.h, natural.w, natural.h) : { left: 0, top: 0, width: box.w, height: box.h };
  const gesture = useRef<{ x0: number; y0: number; px: number; py: number } | null>(null);
  const [ghost, setGhost] = useState<Pick<Pin, "x" | "y" | "w" | "h"> | null>(null);
  const shapeAt = (e: GestureResponderEvent) => {
    const g = gesture.current!;
    return shapeOf(g.x0, g.y0, g.x0 + (e.nativeEvent.pageX - g.px) / rect.width, g.y0 + (e.nativeEvent.pageY - g.py) / rect.height, rect.width, rect.height);
  };
  const press = mark && rect.width > 0
    ? {
        onStartShouldSetResponder: () => true,
        onResponderTerminationRequest: () => false,
        onResponderGrant: (e: GestureResponderEvent) => {
          gesture.current = { x0: clamp01(e.nativeEvent.locationX / rect.width), y0: clamp01(e.nativeEvent.locationY / rect.height), px: e.nativeEvent.pageX, py: e.nativeEvent.pageY };
        },
        onResponderMove: (e: GestureResponderEvent) => {
          if (!gesture.current) return;
          const s = shapeAt(e);
          setGhost(s.w != null ? s : null);
        },
        onResponderRelease: (e: GestureResponderEvent) => {
          if (!gesture.current) return;
          const s = shapeAt(e);
          gesture.current = null;
          setGhost(null);
          onSelect(null);
          onShape(frame, s);
        },
        onResponderTerminate: () => {
          gesture.current = null;
          setGhost(null);
        },
      }
    : null;
  const cursor = WEB && mark ? ({ cursor: "crosshair", userSelect: "none", touchAction: "none" } as unknown as ViewStyle) : null;
  return (
    <View
      pointerEvents={mark ? "auto" : "none"}
      onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
    >
      <View {...(press ?? {})} style={[{ position: "absolute", left: rect.left, top: rect.top, width: rect.width, height: rect.height }, cursor]}>
        {pins.map((p) => (
          <PinMark key={p.id} c={c} pin={p} rect={rect} mark={mark} hot={hot === p.id} selected={selected === p.id} onSelect={onSelect} onMove={onMove} />
        ))}
        {ghost ? <AreaBox c={c} pin={ghost} n={(draft?.n ?? pins.length + 1)} draft /> : null}
        {draft && draft.frame === frame ? (
          <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}>
            {isArea(draft) ? (
              <AreaBox c={c} pin={draft} n={draft.n} draft />
            ) : (
              <View style={{ position: "absolute", left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: 0, height: 0 }}>
                <Disc c={c} n={draft.n} draft />
              </View>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

// ── Under the picture: the hint, the note, the pins, the verbs ───────────────────────────────

const well = (c: Colors) => alpha(c.foreground, isLight(c.surface0) ? 0.05 : 0.08);

/** The number in a small disc, the same one the picture shows. */
function Num({ c, n, inverse }: { c: Colors; n: number; inverse?: boolean }) {
  return (
    <View
      style={[
        { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: inverse ? "#FFFFFF" : c.accent },
        inverse ? edge(`0 0 0 1.5px ${c.accent}`) : null,
      ]}
    >
      <Text style={{ color: inverse ? c.accent : c.accentForeground, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{n}</Text>
    </View>
  );
}

function Tiny({ c, icon, label, onPress, dim = true }: { c: Colors; icon: string; label: string; onPress: () => void; dim?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} onPress={onPress}>
      {(s) => (
        <View style={{ width: 26, height: 26, borderRadius: R.chip, alignItems: "center", justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.08) : "transparent", opacity: dim && !(s as Hover).hovered ? 0.6 : 1 }}>
          <Icon name={icon} size={14} color={c.foregroundMuted} />
        </View>
      )}
    </Pressable>
  );
}

/** The note for a pin being placed: Enter saves it, Escape drops the pin. */
function DraftRow({ c, n, ed }: { c: Colors; n: number; ed: PinEditor }) {
  const t = useT();
  const d = ed.draft!;
  return (
    <Enter>
      <View style={[{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 38, paddingLeft: 8, paddingRight: 6, borderRadius: 11, backgroundColor: well(c) }, edge(`inset 0 0 0 1.5px ${c.accent}`)]}>
        <Num c={c} n={n} inverse />
        <TextInput
          autoFocus
          value={d.text}
          onChangeText={ed.setDraftText}
          onSubmitEditing={ed.commitDraft}
          onKeyPress={(e) => {
            if (e.nativeEvent.key !== "Escape") return;
            (e as unknown as { stopPropagation?: () => void }).stopPropagation?.();
            ed.discardDraft();
          }}
          maxLength={NOTE_MAX}
          returnKeyType="done"
          placeholder={t("What should change here?")}
          placeholderTextColor={c.foregroundMuted}
          accessibilityLabel={t("Note for pin {n}", { n })}
          style={[{ flex: 1, minWidth: 0, height: 36, color: c.foreground, fontSize: 13.5, fontFamily: SANS, paddingVertical: 0, paddingHorizontal: 0, borderWidth: 0, backgroundColor: "transparent" } as object, WEB ? ({ outlineStyle: "none" } as object) : null]}
        />
        {WEB ? <Kbd c={c}>Enter</Kbd> : null}
        {d.text.trim() ? <Button c={c} size="xs" variant="accent" label={t("Add")} onPress={ed.commitDraft} /> : null}
        <Tiny c={c} icon="X" label={t("Discard")} onPress={ed.discardDraft} dim={false} />
      </View>
    </Enter>
  );
}

/** One pin: its number, where it is, its note (a tap edits it where it stands) and a remove button. */
function Row({ c, p, ed }: { c: Colors; p: NumberedPin; ed: PinEditor }) {
  const t = useT();
  const [text, setText] = useState(p.text);
  const editing = ed.editing === p.id;
  useEffect(() => {
    if (editing) setText(p.text);
  }, [editing, p.text]);
  const lit = ed.hot === p.id || ed.selected === p.id;
  return (
    <Pressable
      accessible={false}
      focusable={false}
      onHoverIn={() => ed.setHot(p.id)}
      onHoverOut={() => ed.setHot(ed.selected)}
      onPress={() => (editing ? undefined : ed.select(ed.selected === p.id ? null : p.id))}
      style={{ borderRadius: 9, backgroundColor: lit ? alpha(c.accent, 0.12) : "transparent" }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30, paddingLeft: 8, paddingRight: 2 }}>
        <Num c={c} n={p.n} />
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{`${t(FRAME_NAME[p.frame])}${isArea(p) ? ` · ${t("area")}` : ""}`}</Text>
        {editing ? (
          <TextInput
            autoFocus
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => ed.stopEdit(text)}
            onBlur={() => ed.stopEdit(text)}
            onKeyPress={(e) => {
              if (e.nativeEvent.key !== "Escape") return;
              (e as unknown as { stopPropagation?: () => void }).stopPropagation?.();
              ed.stopEdit();
            }}
            maxLength={NOTE_MAX}
            accessibilityLabel={t("Edit the note for pin {n}", { n: p.n })}
            style={[{ flex: 1, minWidth: 0, height: 26, paddingHorizontal: 8, borderRadius: 7, color: c.foreground, fontSize: 13, fontFamily: SANS, backgroundColor: well(c) } as object, WEB ? ({ outlineStyle: "none", boxShadow: `inset 0 0 0 1.5px ${c.accent}` } as object) : { borderWidth: 1.5, borderColor: c.accent }]}
          />
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel={t("Edit the note")} onPress={() => ed.startEdit(p.id)} style={{ flex: 1, minWidth: 0, justifyContent: "center", minHeight: 30 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontFamily: SANS }}>
              {p.text}
            </Text>
          </Pressable>
        )}
        <Tiny c={c} icon="X" label={t("Remove")} onPress={() => ed.remove([p.id])} />
      </View>
    </Pressable>
  );
}

/** "Pin 2 removed · Undo", for a few seconds. */
function UndoLine({ c, ed }: { c: Colors; ed: PinEditor }) {
  const t = useT();
  if (!ed.undo) return null;
  return (
    <Enter>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30, paddingHorizontal: 10, borderRadius: 9, backgroundColor: well(c) }}>
        <Icon name="Undo2" size={13} color={c.foregroundMuted} />
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{ed.undo.text}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("Undo")} hitSlop={8} onPress={ed.undo.restore}>
          {(s) => <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "600", fontFamily: SANS, textDecorationLine: (s as Hover).hovered ? "underline" : "none" }}>{t("Undo")}</Text>}
        </Pressable>
      </View>
    </Enter>
  );
}

/**
 * Everything under the frames while marking up or once there are pins: the hint, the note being
 * written, one row per pin and the foot with Send now. `onMiddle` drops a pin in the middle of the
 * frame on show, for anyone who can't tap or drag a picture (a screen reader, a switch, the keyboard).
 */
export function PinPanel({ c, ed, gap = 10, onMiddle }: { c: Colors; ed: PinEditor; gap?: number; onMiddle?: () => void }) {
  const t = useT();
  const has = ed.pins.length > 0;
  const open = ed.mark || has || !!ed.draft || !!ed.undo;
  const frames = framesOf(ed.pins).map((f) => t(FRAME_NAME[f]));
  return (
    // The card spaces its children by `gap`: folded away, this one takes back its own share so nothing is left between its neighbours.
    <Collapse open={open} style={{ marginTop: -gap }}>
      <View style={{ gap: 4, paddingTop: gap }}>
        {ed.mark && !ed.draft ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 7, rowGap: 2, minHeight: 32, paddingVertical: 3, paddingLeft: 10, paddingRight: 6, borderRadius: 10, backgroundColor: alpha(c.accent, 0.12) }} accessibilityRole="summary">
            <Icon name="MousePointerClick" size={14} color={c.accent} />
            <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, color: accentInk(c), fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>
              {t("Tap to drop a pin, drag to frame an area. Drag a pin to move it.")}
            </Text>
            {onMiddle ? <Button c={c} size="xs" variant="ghost" icon="Crosshair" label={t("Pin the middle")} onPress={onMiddle} /> : null}
            <Button c={c} size="xs" variant="ghost" label={t("Done")} onPress={() => ed.setMark(false)} />
            {WEB ? <Kbd c={c}>Esc</Kbd> : null}
          </View>
        ) : null}
        {ed.draft ? <DraftRow c={c} n={ed.pins.length + 1} ed={ed} /> : null}
        {ed.pins.map((p) => (
          <Row key={p.id} c={c} p={p} ed={ed} />
        ))}
        <UndoLine c={c} ed={ed} />
        {has ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingTop: 6, paddingLeft: 8 }}>
            <Text style={{ flexShrink: 1, flexGrow: 1, flexBasis: 160, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
              {ed.pins.length === 1 ? t("1 pin goes to the agent with the marked frame: {frames}.", { frames: frames.join(", ") }) : t("{count} pins go to the agent with the marked frames: {frames}.", { count: ed.pins.length, frames: frames.join(", ") })}
            </Text>
            <Button c={c} size="xs" variant="ghost" label={t("Clear")} onPress={() => ed.remove(ed.pins.map((p) => p.id))} />
            <Button c={c} size="xs" variant="secondary" icon="Paperclip" label={t("With my next message")} disabled={!ed.canAttach || ed.sending} onPress={ed.attach} />
            <Button c={c} size="xs" variant="accent" icon="Send" label={t("Send now")} busy={ed.sending} onPress={() => void ed.sendNow()} />
          </View>
        ) : null}
      </View>
    </Collapse>
  );
}

// ── The frames you sent, in the thread ────────────────────────────────────────────────────────

type SentCard = z.output<typeof pinsCard>;
type SentFrame = SentCard["frames"][number];

/** A frame's picture with its pins drawn over it, at any size. */
function MarkedPicture({ c, url, pins, width }: { c: Colors; url: string | null; pins: SentFrame["pins"]; width: number | "100%" }) {
  const natural = naturalSize(url);
  const ratio = natural ? natural.w / natural.h : RATIO;
  return (
    <View style={{ width, aspectRatio: Math.max(0.4, Math.min(3, ratio)), borderRadius: R.control, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.05) }}>
      {url ? <Image source={{ uri: url }} resizeMode="contain" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }} /> : null}
      <PinLayer c={c} frame="after" pins={pins} natural={natural} mark={false} draft={null} hot={null} selected={null} onSelect={noop} onShape={noop} onMove={noop} />
    </View>
  );
}
const noop = () => undefined;

/** One frame of the sent card, small; a tap opens the viewer on it. */
function Thumb({ c, card, host, frame, onOpen }: { c: Colors; card: SentCard; host: string; frame: SentFrame; onOpen: () => void }) {
  const t = useT();
  const shot = useShot(card.cwd, frame.file, host);
  const url = shot.data?.dataUrl ?? null;
  const count = frame.pins.length;
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={t("Open {frame} larger, with its pins", { frame: t(FRAME_NAME[frame.frame]) })}
      onPress={onOpen}
      style={(s) => ({ width: 196, gap: 4, opacity: (s as Hover).hovered ? 0.92 : 1, transform: [{ scale: (s as Hover).pressed ? 0.985 : 1 }] })}
    >
      <MarkedPicture c={c} url={url} pins={frame.pins} width="100%" />
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
        {`${t(FRAME_NAME[frame.frame])} · ${count === 1 ? t("1 pin") : t("{count} pins", { count })}`}
      </Text>
    </Pressable>
  );
}

/** A sent frame, large, with every note beside it. ← and → step through the frames (web); so do the buttons. */
function Viewer({ c, card, host, at, onClose, onStep }: { c: Colors; card: SentCard; host: string; at: number | null; onClose: () => void; onStep: (to: number) => void }) {
  const t = useT();
  const { width, height } = useWindowDimensions();
  const frame = at != null ? card.frames[at] : null;
  const shot = useShot(card.cwd, frame?.file ?? null, host);
  const url = shot.data?.dataUrl ?? null;
  const many = card.frames.length > 1;
  useEffect(() => {
    if (at == null) return;
    return installKeys((k) => {
      if (k.typing) return false;
      if (k.key === "Escape") {
        onClose();
        return true;
      }
      if (k.key === "ArrowLeft" && at > 0) {
        onStep(at - 1);
        return true;
      }
      if (k.key === "ArrowRight" && at < card.frames.length - 1) {
        onStep(at + 1);
        return true;
      }
      return false;
    });
  }, [at, card.frames.length, onClose, onStep]);
  // Paseo 0.19.1's own overlays (#overlay-root) trap focus too; with this Modal's trap they would
  // bounce focus forever and freeze the window. So it yields to one at once, and never opens over one.
  useLayoutEffect(() => {
    if (at == null) return;
    return watchHostOverlay(onClose);
  }, [at, onClose]);
  if (hostOverlayOpen()) return null;
  const wide = width >= 760;
  const pictureWidth = Math.max(240, Math.min(wide ? width - 360 : width - 32, ((height - 200) * 1.6) | 0, 1000));
  const ink = "#FFFFFF";
  return (
    <Modal visible={at != null} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("Close")} onPress={onClose} style={{ flex: 1, backgroundColor: "rgba(8, 9, 12, 0.86)" }} />
      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 16 }}>
        {frame ? (
          <View style={{ maxWidth: "100%", gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Icon name="Pin" size={15} color={ink} />
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: ink, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>
                {t(FRAME_NAME[frame.frame])}
              </Text>
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: "rgba(255, 255, 255, 0.6)", fontSize: 12, fontFamily: SANS }}>
                {t("as the agent got it")}
              </Text>
              <View style={{ flex: 1 }} />
              {many ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                  <Button c={c} size="xs" variant="ghost" icon="ChevronLeft" accessibilityLabel={t("Previous frame")} disabled={at === 0} onPress={() => onStep(at! - 1)} />
                  <Text style={{ color: "rgba(255, 255, 255, 0.7)", fontSize: 12, fontVariant: ["tabular-nums"], minWidth: 44, textAlign: "center", fontFamily: SANS }}>{t("{n} of {total}", { n: at! + 1, total: card.frames.length })}</Text>
                  <Button c={c} size="xs" variant="ghost" icon="ChevronRight" accessibilityLabel={t("Next frame")} disabled={at === card.frames.length - 1} onPress={() => onStep(at! + 1)} />
                </View>
              ) : null}
              <Button c={c} size="xs" variant="secondary" icon="X" label={t("Close")} onPress={onClose} />
            </View>
            <View style={{ flexDirection: wide ? "row" : "column", gap: 16, alignItems: "flex-start" }}>
              <MarkedPicture c={c} url={url} pins={frame.pins} width={pictureWidth} />
              <View style={{ width: wide ? 280 : pictureWidth, gap: 8 }}>
                {frame.pins.map((p) => (
                  <View key={p.id} style={{ flexDirection: "row", gap: 9, alignItems: "flex-start" }}>
                    <Num c={c} n={p.n} />
                    <Text style={{ flex: 1, color: ink, fontSize: 13, lineHeight: 19, fontFamily: SANS }}>
                      {p.text}
                      {isArea(p) ? <Text style={{ color: "rgba(255, 255, 255, 0.55)" }}>{` · ${t("area")}`}</Text> : null}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

/** What a message that carried pins leaves in the thread: the marked frames, small. */
export function PinsSent({ item, theme, host }: PluginTimelineItemProps<SentCard>) {
  const c = theme.colors;
  const t = useT();
  const card = item.data;
  const [open, setOpen] = useState<number | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const total = card.frames.reduce((n, f) => n + f.pins.length, 0);
  return (
    <Enter style={{ width: "100%", maxWidth: 760, alignSelf: "center", paddingHorizontal: 8, paddingVertical: 6 }}>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="Pin" size={13} color={c.foregroundMuted} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{total === 1 ? t("Sent with 1 pin") : t("Sent with {count} pins", { count: total })}</Text>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {card.frames.map((f, i) => (
            <Thumb key={f.frame} c={c} card={card} host={host.id} frame={f} onOpen={() => setOpen(i)} />
          ))}
        </View>
      </View>
      <Viewer c={c} card={card} host={host.id} at={open} onClose={close} onStep={setOpen} />
    </Enter>
  );
}

export function addPinsTimeline(client: PluginClientContext): Array<() => void> {
  return [client.addTimelineRenderer({ kind: PINS_KIND, version: 1, schema: pinsCard, Component: guarded("pins card", PinsSent) })];
}
