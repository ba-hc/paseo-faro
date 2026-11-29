/**
 * The composer's Queue: park up to three follow-ups while the agent works. The daemon sends the
 * first when a turn ends without a question or a failure; otherwise the queue pauses here.
 */
import { useComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Action, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { QUEUE_META } from "../shared/contracts";
import { QUEUE_MAX, queueValue, readQueue, type QueueState } from "../shared/queue";
import { GlyphTile, Row, SHEET, Section } from "./picker";

export function QueueItem({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  if (composer.context !== "agent") return null;
  const q = readQueue(composer.agent.metadata as Record<string, unknown>);
  const draft = composer.prompt.trim();
  const save = async (next: QueueState, done?: string) => {
    try {
      await composer.setMetadata({ [QUEUE_META]: queueValue(next) });
      if (done) toast.show(done);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  const add = async () => {
    if (!draft || q.items.length >= QUEUE_MAX) return;
    await save({ ...q, items: [...q.items, draft] }, `Queued (${q.items.length + 1}/${QUEUE_MAX}). It goes when this turn ends well.`);
    composer.setPrompt("");
    setOpen(false);
  };
  const title = q.paused ? "Queue paused" : q.items.length ? `Queue · ${q.items.length}` : "Queue";
  return (
    <>
      <Action title={title} icon={q.paused ? "CirclePause" : "ListPlus"} onPress={() => setOpen(true)} />
      <Modal title="Follow-up queue" open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={SHEET}>
          <View style={{ paddingBottom: 2 }}>
            <Section c={c} title="Add">
              <Row
                c={c}
                check={false}
                dim={!draft || q.items.length >= QUEUE_MAX}
                tile={<GlyphTile c={c} icon="ListPlus" />}
                title="Queue this draft"
                detail={!draft ? "Write the follow-up first" : q.items.length >= QUEUE_MAX ? `The queue holds ${QUEUE_MAX}` : "Sent after the current turn, if it ends well"}
                selected={false}
                label="Queue this draft"
                onPress={() => void add()}
              />
            </Section>
            {q.items.length ? (
              <Section c={c} title={q.paused ? `Paused: ${q.paused}` : "Waiting"}>
                {q.items.map((text, i) => (
                  <Row
                    key={i}
                    c={c}
                    check={false}
                    tile={<GlyphTile c={c} icon="X" />}
                    title={text.split("\n")[0]!.slice(0, 80)}
                    detail={i === 0 ? "Next · tap to remove" : "Tap to remove"}
                    selected={false}
                    label={`Remove queued message ${i + 1}`}
                    onPress={() => void save({ ...q, items: q.items.filter((_, j) => j !== i) })}
                  />
                ))}
                {q.paused ? (
                  <Row
                    c={c}
                    check={false}
                    tile={<GlyphTile c={c} icon="Play" />}
                    title="Resume"
                    detail="The next one goes when a turn ends well"
                    selected={false}
                    label="Resume the queue"
                    onPress={() => void save({ ...q, paused: null }, "Resumed")}
                  />
                ) : null}
                <Row
                  c={c}
                  check={false}
                  tile={<GlyphTile c={c} icon="CornerDownLeft" />}
                  title="Put the next one in the composer"
                  detail="Send it yourself now"
                  selected={false}
                  label="Move the next queued message into the composer"
                  onPress={() => {
                    const [first, ...rest] = q.items;
                    composer.setPrompt(first ?? "");
                    void save({ items: rest, paused: null });
                    setOpen(false);
                  }}
                />
                <Row c={c} check={false} tile={<GlyphTile c={c} icon="Trash2" />} title="Clear the queue" detail="" selected={false} label="Clear the queue" onPress={() => void save({ items: [], paused: null }, "Queue cleared")} />
              </Section>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 10 }}>
                Nothing queued. Write the next step while the agent works and queue it here.
              </Text>
            )}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}
