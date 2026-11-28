import { useAgent, useComposers, usePaseo, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import type { choicesCard } from "../shared/contracts";
import { RECAP_META, answerFor, readRecap, type Choice } from "../shared/recap";
import { SANS, T, alpha, type Colors, type Hover } from "./tokens";
import { Enter, glass, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

/**
 * One button per lettered option. A tap answers; the recommended option carries the accent.
 * `onNote` (long press, or the last chip) puts the answer in the composer to add a line first.
 */
export function ChoiceChips({
  c,
  choices,
  onPick,
  onNote,
  disabled,
  compact,
}: {
  c: Colors;
  choices: readonly Choice[];
  onPick: (choice: Choice) => void;
  onNote?: (choice: Choice | null) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const ease = useEase("background-color, border-color, transform, opacity");
  return (
    <View style={{ gap: 6 }}>
      {choices.map((choice, i) => (
        <Enter key={choice.letter} delay={40 + i * 45}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Option ${choice.letter}: ${choice.text}${choice.recommended ? ". Recommended" : ""}`}
            accessibilityHint={onNote ? "Long press to add a note" : undefined}
            disabled={disabled}
            onPress={() => onPick(choice)}
            onLongPress={onNote ? () => onNote(choice) : undefined}
          >
            {(state) => {
              const hovered = !!(state as Hover).hovered;
              const pressed = !!(state as { pressed?: boolean }).pressed;
              const lead = choice.recommended ? c.accent : c.foregroundMuted;
              return (
                <View
                  style={[
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      minHeight: compact ? 34 : 40,
                      paddingVertical: 7,
                      paddingLeft: 8,
                      paddingRight: 12,
                      borderRadius: 12,
                      backgroundColor: hovered ? glass(c).fill : glass(c).soft,
                      borderWidth: 1,
                      borderColor: choice.recommended ? alpha(c.accent, hovered ? 0.7 : 0.45) : hovered ? alpha(c.foreground, 0.16) : alpha(c.foreground, 0.08),
                      opacity: disabled ? 0.5 : 1,
                      transform: [{ translateY: hovered && !pressed ? -1 : 0 }, { scale: pressed ? 0.985 : 1 }],
                    },
                    ease,
                  ]}
                >
                  <View
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: choice.recommended ? c.accent : alpha(c.foreground, 0.08),
                    }}
                  >
                    <Text style={{ color: choice.recommended ? c.accentForeground : lead, fontSize: 12, fontWeight: "700", fontFamily: SANS }}>
                      {choice.letter}
                    </Text>
                  </View>
                  <Text numberOfLines={compact ? 1 : 2} style={{ flex: 1, color: c.foreground, fontSize: compact ? 12.5 : 13.5, lineHeight: compact ? 17 : 19, fontFamily: SANS }}>
                    {choice.text}
                  </Text>
                  {choice.recommended ? (
                    <Text style={{ color: c.accent, fontSize: T.micro, fontWeight: "600", letterSpacing: 0.3 }}>RECOMMENDED</Text>
                  ) : null}
                </View>
              );
            }}
          </Pressable>
        </Enter>
      ))}
      {onNote ? (
        <Enter delay={40 + choices.length * 45}>
          <Pressable accessibilityRole="button" accessibilityLabel="Other answer" onPress={() => onNote(null)} disabled={disabled}>
            {(state) => (
              <Text style={{ color: (state as Hover).hovered ? c.foreground : c.foregroundMuted, fontSize: 12, paddingHorizontal: 10, paddingVertical: 4 }}>
                Other answer…
              </Text>
            )}
          </Pressable>
        </Enter>
      ) : null}
    </View>
  );
}

/** Sends a choice to an agent and puts a note draft in its composer. */
export function useAnswer(agentId: string) {
  const paseo = usePaseo();
  const toast = useToast();
  const composer = useComposers({ agentId })[0] ?? null;
  const [sending, setSending] = useState(false);
  const pick = async (choice: Choice) => {
    if (sending) return;
    setSending(true);
    try {
      await paseo.agents.ref(agentId).send(answerFor(choice));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const note = composer
    ? (choice: Choice | null) => {
        composer.setPrompt(choice ? `${answerFor(choice)}. ` : "");
        void composer.focus().catch(() => undefined);
      }
    : undefined;
  return { pick, note, sending };
}

/** The options under a question in the chat, live only while it is still the open question. */
export function ChoicesCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof choicesCard>>) {
  const c = theme.colors;
  const live = useAgent(agentId, (a) => {
    const raw = a.metadata[RECAP_META] as { at?: unknown } | undefined;
    return a.status !== "running" && a.status !== "initializing" && raw?.at === item.data.at;
  });
  const { pick, note, sending } = useAnswer(agentId);
  if (!live) return null;
  return (
    <View style={[COLUMN, { paddingTop: 2, paddingBottom: 8 }]}>
      <ChoiceChips c={c} choices={item.data.choices} onPick={(x) => void pick(x)} onNote={note} disabled={sending} />
    </View>
  );
}

/** The agent's last word: its "Next:" line, else the gist of its answer. */
export function RecapLine({ c, metadata, lines = 2 }: { c: Colors; metadata: Readonly<Record<string, unknown>>; lines?: number }) {
  const recap = readRecap(metadata);
  const text = recap?.next ? `Next: ${recap.next}` : recap?.gist;
  if (!text) return null;
  return (
    <View style={{ gap: 5 }}>
      <Text numberOfLines={lines} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
        {text}
      </Text>
      {recap?.unverified ? <Unverified c={c} /> : null}
    </View>
  );
}

/** Says "done" without a check on record: a hint to ask for the evidence, not an error. */
function Unverified({ c }: { c: Colors }) {
  return (
    <View
      accessibilityLabel="Claims done with no check shown"
      style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingHorizontal: 7, height: 18, borderRadius: 9, backgroundColor: alpha(c.statusWarning, 0.14) }}
    >
      <Icon name="ShieldQuestion" size={10} color={c.statusWarning} />
      <Text style={{ color: c.statusWarning, fontSize: 10.5, fontWeight: "600" }}>unverified</Text>
    </View>
  );
}

/** How full the context is, shown once it passes half: amber past 75 %. */
export function ContextMeter({ c, metadata }: { c: Colors; metadata: Readonly<Record<string, unknown>> }) {
  const share = readRecap(metadata)?.context ?? null;
  if (share === null || share < 0.5) return null;
  const tone = share >= 0.75 ? c.statusWarning : c.foregroundMuted;
  return (
    <View accessibilityLabel={`Context ${Math.round(share * 100)}%`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 22, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
        <View style={{ width: `${Math.round(share * 100)}%`, height: 4, backgroundColor: tone }} />
      </View>
      <Text style={{ color: tone, fontSize: T.micro, fontVariant: ["tabular-nums"] }}>{`${Math.round(share * 100)}%`}</Text>
    </View>
  );
}
