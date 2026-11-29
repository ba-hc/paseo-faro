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
import { useT } from "./i18n";
import { SANS } from "./tokens";
import { GlyphTile, Row, SHEET, Section } from "./picker";

export function QueueItem({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const t = useT();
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
    await save({ ...q, items: [...q.items, draft] }, t("Queued ({n}/{max}). It goes when this turn ends well.", { n: q.items.length + 1, max: QUEUE_MAX }));
    composer.setPrompt("");
    setOpen(false);
  };
  const title = q.paused ? t("Queue paused") : q.items.length ? t("Queue · {n}", { n: q.items.length }) : t("Queue");
  return (
    <>
      <Action title={title} icon={q.paused ? "CirclePause" : "ListPlus"} onPress={() => setOpen(true)} />
      <Modal title={t("Follow-up queue")} open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={SHEET}>
          <View style={{ paddingBottom: 2 }}>
            <Section c={c} title="Add">
              <Row
                c={c}
                check={false}
                dim={!draft || q.items.length >= QUEUE_MAX}
                tile={<GlyphTile c={c} icon="ListPlus" />}
                title={t("Queue this draft")}
                detail={!draft ? t("Write the follow-up first") : q.items.length >= QUEUE_MAX ? t("The queue holds {max}", { max: QUEUE_MAX }) : t("Sent after the current turn, if it ends well")}
                selected={false}
                label={t("Queue this draft")}
                onPress={() => void add()}
              />
            </Section>
            {q.items.length ? (
              <Section c={c} title={q.paused ? t("Paused: {why}", { why: q.paused }) : "Waiting"}>
                {q.items.map((text, i) => (
                  <Row
                    key={i}
                    c={c}
                    check={false}
                    tile={<GlyphTile c={c} icon="X" />}
                    title={text.split("\n")[0]!.slice(0, 80)}
                    detail={i === 0 ? t("Next · tap to remove") : t("Tap to remove")}
                    selected={false}
                    label={t("Remove queued message {n}", { n: i + 1 })}
                    onPress={() => void save({ ...q, items: q.items.filter((_, j) => j !== i) })}
                  />
                ))}
                {q.paused ? (
                  <Row
                    c={c}
                    check={false}
                    tile={<GlyphTile c={c} icon="Play" />}
                    title={t("Resume")}
                    detail={t("The next one goes when a turn ends well")}
                    selected={false}
                    label={t("Resume the queue")}
                    onPress={() => void save({ ...q, paused: null }, t("Resumed"))}
                  />
                ) : null}
                <Row
                  c={c}
                  check={false}
                  tile={<GlyphTile c={c} icon="CornerDownLeft" />}
                  title={t("Put the next one in the composer")}
                  detail={t("Send it yourself now")}
                  selected={false}
                  label={t("Move the next queued message into the composer")}
                  onPress={() => {
                    const [first, ...rest] = q.items;
                    composer.setPrompt(first ?? "");
                    void save({ items: rest, paused: null });
                    setOpen(false);
                  }}
                />
                <Row c={c} check={false} tile={<GlyphTile c={c} icon="Trash2" />} title={t("Clear the queue")} detail="" selected={false} label={t("Clear the queue")} onPress={() => void save({ items: [], paused: null }, t("Queue cleared"))} />
              </Section>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 10, fontFamily: SANS }}>
                {t("Nothing queued. Write the next step while the agent works and queue it here.")}
              </Text>
            )}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}
