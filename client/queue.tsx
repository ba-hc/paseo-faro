/**
 * The composer's Queue: park up to three follow-ups while the agent works. The daemon sends the
 * first when a turn ends without a question or a failure; otherwise the queue pauses here.
 *
 * A composer can't name its agent, so the queue is written on the agent's metadata from here; when
 * a message should go now (added while the agent is free, or Resume), the write carries a one-off
 * tag and `faro.queue` kick finds the agent by it and sends.
 */
import { useComposer, useRpc, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Action, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { QUEUE_META, queueAction } from "../shared/contracts";
import { QUEUE_MAX, kickedValue, moveItem, queueValue, readQueue, type QueueState } from "../shared/queue";
import { useT } from "./i18n";
import { useCoarsePointer } from "./nav";
import { R, SANS, T, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { GlyphTile, Row, SHEET, Section } from "./picker";
import { IconButton, ring, useArm, useEase } from "./ui";

const nonce = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** One queued message: two lines of it, and its own buttons. Tapping the text does nothing. */
function QueueRow({
  c,
  text,
  index,
  count,
  canSwap,
  busy,
  onUp,
  onDown,
  onLoad,
  onRemove,
}: {
  c: Colors;
  text: string;
  index: number;
  count: number;
  canSwap: boolean;
  busy: boolean;
  onUp: () => void;
  onDown: () => void;
  onLoad: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  /** Phones have no hover: their buttons stay in sight. */
  const touch = useCoarsePointer();
  const fade = useEase("opacity", 140);
  const ease = useEase("background-color", 120);
  return (
    // Not a button: the row only gives its buttons a place to appear. Tapping the text does nothing.
    <Pressable accessible={false} focusable={false}>
      {(st) => {
        const show = touch || !!(st as Hover).hovered;
        return (
          <View
            accessibilityLabel={t("Queued message {n}", { n: index + 1 })}
            style={[{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingVertical: 5, paddingLeft: 8, paddingRight: 4, borderRadius: 9, backgroundColor: (st as Hover).hovered ? k.hover : "transparent", opacity: busy ? 0.6 : 1 } as ViewStyle, ease]}
          >
            <View style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: index === 0 ? alpha(c.accent, 0.14) : k.well, ...(index === 0 ? null : ring(k.line2)) }}>
              <Text style={{ color: index === 0 ? c.accent : c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{index + 1}</Text>
            </View>
            <Text selectable numberOfLines={2} accessibilityHint={index === 0 ? t("Goes next") : t("After {n}", { n: index })} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
              {text}
            </Text>
            {/* The order note and the buttons share one slot, both always laid out: hovering swaps
                them with a fade, so the text never reflows. */}
            <View style={{ justifyContent: "center" }}>
              <View pointerEvents={show ? "auto" : "none"} style={[{ flexDirection: "row", alignItems: "center", gap: 2, opacity: show ? 1 : 0 } as ViewStyle, fade]}>
                <IconButton c={c} icon="ArrowUp" size={24} label={t("Move up")} disabled={busy || index === 0} onPress={onUp} />
                <IconButton c={c} icon="ArrowDown" size={24} label={t("Move down")} disabled={busy || index === count - 1} onPress={onDown} />
                <IconButton c={c} icon={canSwap ? "ArrowLeftRight" : "PencilLine"} size={24} label={canSwap ? t("Swap with the draft in the composer") : t("Load into the composer to edit or send")} disabled={busy} onPress={onLoad} />
                <IconButton c={c} icon="X" size={24} label={t("Remove from the queue")} disabled={busy} onPress={onRemove} />
              </View>
              <View pointerEvents="none" style={[{ position: "absolute", right: 6, top: 0, bottom: 0, justifyContent: "center", opacity: show ? 0 : 1 } as ViewStyle, fade]}>
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
                  {index === 0 ? t("Goes next") : t("After {n}", { n: index })}
                </Text>
              </View>
            </View>
          </View>
        );
      }}
    </Pressable>
  );
}

export function QueueItem({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const t = useT();
  const act = useRpc(queueAction);
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The last message removed here, so a slip can be put back while the sheet is open. */
  const [removed, setRemoved] = useState<{ text: string; index: number } | null>(null);
  const clearArm = useArm();
  const ease = useEase("opacity", 140);
  const k = neutral(isLight(theme.colors.surface0));
  if (composer.context !== "agent") return null;
  const q = readQueue(composer.agent.metadata as Record<string, unknown>);
  const draft = composer.prompt.trim();
  const full = q.items.length >= QUEUE_MAX;

  const run = async (job: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await job();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = (next: QueueState) => composer.setMetadata({ [QUEUE_META]: queueValue(next) });
  /** Saves `next` and lets the daemon send its first message now if the agent is free. */
  const saveAndKick = async (next: QueueState): Promise<QueueState> => {
    const kick = nonce();
    await composer.setMetadata({ [QUEUE_META]: kickedValue(next, kick) });
    // The queue is saved either way; if the daemon can't send now, the next turn end does.
    return act({ action: "kick", kick }).catch(() => next);
  };

  const add = () =>
    run(async () => {
      if (!draft || full) return;
      const next = { ...q, items: [...q.items, draft] };
      const after = q.paused ? (await save(next), next) : await saveAndKick(next);
      composer.setPrompt("");
      setOpen(false);
      if (after.items.length < next.items.length) toast.show(t("Sent now: the agent was free."));
      else if (q.paused) toast.show(t("Queued ({n}/{max}). The queue is paused: resume it to send.", { n: next.items.length, max: QUEUE_MAX }));
      else toast.show(t("Queued ({n}/{max}). It goes when this turn ends well.", { n: next.items.length, max: QUEUE_MAX }));
    });
  const resume = () =>
    run(async () => {
      const after = await saveAndKick({ ...q, paused: null });
      toast.show(after.items.length < q.items.length ? t("Resumed: the next one was sent.") : t("Resumed. The next one goes when a turn ends well."));
    });
  const remove = (i: number) =>
    run(async () => {
      const text = q.items[i]!;
      await save({ ...q, items: q.items.filter((_, j) => j !== i) });
      setRemoved({ text, index: i });
    });
  const restore = () =>
    run(async () => {
      if (!removed || full) return;
      const items = [...q.items];
      items.splice(Math.min(removed.index, items.length), 0, removed.text);
      await save({ ...q, items });
      setRemoved(null);
    });
  const move = (from: number, to: number) => run(async () => save({ ...q, items: moveItem(q.items, from, to) }));
  /** Into the composer to edit or send by hand; a draft already there takes its place in the queue. */
  const load = (i: number) =>
    run(async () => {
      const text = q.items[i]!;
      const items = draft ? q.items.map((x, j) => (j === i ? draft : x)) : q.items.filter((_, j) => j !== i);
      await save({ ...q, items });
      composer.setPrompt(text);
      setOpen(false);
      if (draft) toast.show(t("Swapped: your draft is queued in its place."));
    });
  const clear = () => {
    if (!clearArm.armed) {
      clearArm.arm();
      return;
    }
    clearArm.disarm();
    void run(async () => {
      await save({ items: [], paused: null });
      setRemoved(null);
      toast.show(t("Queue cleared"));
    });
  };

  const title = q.paused ? t("Queue paused") : q.items.length ? t("Queue · {n}", { n: q.items.length }) : t("Queue");
  return (
    <>
      <Action title={title} icon={q.paused ? "CirclePause" : "ListPlus"} onPress={() => setOpen(true)} />
      <Modal
        title={t("Follow-up queue")}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setRemoved(null);
            clearArm.disarm();
          }
        }}
      >
        <Modal.Content contentContainerStyle={SHEET}>
          <View style={{ paddingBottom: 2 }}>
            <Section c={c} title="Add">
              <Row
                c={c}
                check={false}
                dim={!draft || full || busy}
                tile={<GlyphTile c={c} icon="ListPlus" />}
                title={t("Queue this draft")}
                detail={!draft ? t("Write the follow-up first") : full ? t("The queue holds {max}", { max: QUEUE_MAX }) : q.paused ? t("Kept until you resume the queue") : t("Sent after the current turn, if it ends well; now if the agent is free")}
                selected={false}
                label={t("Queue this draft")}
                onPress={() => void add()}
              />
            </Section>
            {q.items.length ? (
              <Section c={c} title={q.paused ? t("Paused: {why}", { why: t(q.paused) }) : t("Waiting")}>
                {q.paused ? (
                  <Row
                    c={c}
                    check={false}
                    dim={busy}
                    tile={<GlyphTile c={c} icon="Play" />}
                    title={t("Resume")}
                    detail={t("Sends the next one now if the agent is free")}
                    selected={false}
                    label={t("Resume the queue")}
                    onPress={() => void resume()}
                  />
                ) : null}
                {/* The prototype's queue panel: a soft well with a hairline, radius 14, rows on 9. */}
                <View style={[{ borderRadius: R.card, padding: 4, gap: 1, marginHorizontal: 2, marginVertical: 4, backgroundColor: k.well, ...ring(k.line2) } as ViewStyle, ease]}>
                  {q.items.map((text, i) => (
                    <View key={`${i}-${text.slice(0, 24)}`}>
                      <QueueRow
                        c={c}
                        text={text}
                        index={i}
                        count={q.items.length}
                        canSwap={!!draft}
                        busy={busy}
                        onUp={() => void move(i, i - 1)}
                        onDown={() => void move(i, i + 1)}
                        onLoad={() => void load(i)}
                        onRemove={() => void remove(i)}
                      />
                    </View>
                  ))}
                </View>
                <Row
                  c={c}
                  check={false}
                  dim={busy}
                  tile={<GlyphTile c={c} icon="Trash2" />}
                  title={clearArm.armed ? t("Tap again to clear all {n}", { n: q.items.length }) : t("Clear the queue")}
                  detail={clearArm.armed ? t("This can't be undone") : ""}
                  selected={false}
                  label={t("Clear the queue")}
                  onPress={clear}
                />
              </Section>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 10, fontFamily: SANS }}>
                {t("Nothing queued. Write the next step while the agent works and queue it here.")}
              </Text>
            )}
            {removed ? (
              <Row
                c={c}
                check={false}
                dim={busy || full}
                tile={<GlyphTile c={c} icon="Undo2" />}
                title={t("Restore the removed message")}
                detail={removed.text.split("\n")[0]!.slice(0, 80)}
                selected={false}
                label={t("Restore the removed message")}
                onPress={() => void restore()}
              />
            ) : null}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}
