import { useAgent, useComposers, usePaseo, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { restartAgent, type choicesCard } from "../shared/contracts";
import { RECAP_META, answerFor, readRecap, type Choice } from "../shared/recap";
import { SANS, T, alpha, type Colors, type Hover } from "./tokens";
import { Enter, Kbd, glass, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const WEB = Platform.OS === "web";


/**
 * One button per lettered option. A tap answers; the recommended option carries the accent.
 * `onNote` (the pencil, a long press, or the last chip) puts the answer in the composer to add a
 * line first. `keys` shows each option's keyboard shortcut.
 */
export function ChoiceChips({
  c,
  choices,
  onPick,
  onNote,
  disabled,
  compact,
  keys,
}: {
  c: Colors;
  choices: readonly Choice[];
  onPick: (choice: Choice) => void;
  onNote?: (choice: Choice | null) => void;
  disabled?: boolean;
  compact?: boolean;
  keys?: boolean;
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
                  {keys && WEB && hovered ? <Kbd c={c}>{choice.letter}</Kbd> : null}
                  {onNote && (hovered || !WEB) ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Answer ${choice.letter} with a note`}
                      disabled={disabled}
                      hitSlop={6}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        onNote(choice);
                      }}
                    >
                      {(s) => <Icon name="Pencil" size={13} color={(s as Hover).hovered ? c.foreground : c.foregroundMuted} />}
                    </Pressable>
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

/**
 * Questions already answered from this client, by `${agentId}:${recap.at}`. The agent's status
 * turns "running" a moment after the send resolves; until then the card stays hidden instead of
 * flashing its buttons back on, which could send a second answer.
 */
const answered = new Set<string>();

/**
 * Sends a choice to an agent and puts a note draft in its composer. "Done" belongs to one question
 * (`at`): when the agent ends a later turn on a new one, the same mounted card is live again.
 */
export function useAnswer(agentId: string, at?: string | null) {
  const paseo = usePaseo();
  const toast = useToast();
  const composer = useComposers({ agentId })[0] ?? null;
  const [sending, setSending] = useState(false);
  const key = at ? `${agentId}:${at}` : null;
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  const done = !!key && (answeredKey === key || answered.has(key));
  const pick = async (choice: Choice) => {
    // Claimed before the send: the same question shown in the chat and in Mission Control can't be answered twice.
    if (sending || done || (key && answered.has(key))) return;
    if (key) answered.add(key);
    setSending(true);
    try {
      await paseo.agents.ref(agentId).send(answerFor(choice));
      setAnsweredKey(key);
    } catch (e) {
      if (key) answered.delete(key);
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
  return { pick, note, sending, done };
}

/** The parts of a DOM keydown event the shortcuts read (no DOM types in this build). */
type KeyEv = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; preventDefault(): void };

type ShortcutDoc = {
  activeElement?: { tagName?: string; isContentEditable?: boolean } | null;
  querySelectorAll?: (selector: string) => ArrayLike<{ getClientRects?: () => ArrayLike<unknown> }>;
};

/**
 * Is the user busy elsewhere? Shortcuts stay out of the way while they type, and while a dialog,
 * sheet or the command palette is open: a letter typed there is not an answer.
 */
function busyElsewhere(): boolean {
  const doc = (globalThis as { document?: ShortcutDoc }).document;
  const el = doc?.activeElement;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return true;
  // Only dialogs on screen count: an app may keep a closed drawer mounted with role="dialog".
  const open = doc?.querySelectorAll?.('[role="dialog"], [aria-modal="true"], [data-testid="command-center-panel"]');
  return !!open && Array.from(open).some((el) => (el.getClientRects?.().length ?? 0) > 0);
}

/** The options under a question in the chat, live only while it is still the open question. */
export function ChoicesCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof choicesCard>>) {
  const c = theme.colors;
  const live = useAgent(agentId, (a) => {
    const raw = a.metadata[RECAP_META] as { at?: unknown } | undefined;
    return a.status !== "running" && a.status !== "initializing" && raw?.at === item.data.at;
  });
  const { pick, note, sending, done } = useAnswer(agentId, item.data.at);
  const active = !!live && !done;
  // The latest handlers, so the key listener never answers through a stale closure.
  const handlers = useRef({ pick, note, choices: item.data.choices, sending });
  handlers.current = { pick, note, choices: item.data.choices, sending };
  // Shortcuts belong to one question only: with two chats open on questions, a letter would
  // otherwise answer both. While more than one is live, the keys stay off and the buttons work.
  const sole = useSoleLive(active ? `${agentId}:${item.data.at}` : null);

  // A–H answers while nothing has focus; Shift+letter answers with a note.
  useEffect(() => {
    const doc = (globalThis as { document?: { addEventListener: (t: string, f: (e: KeyEv) => void) => void; removeEventListener: (t: string, f: (e: KeyEv) => void) => void } }).document;
    if (!WEB || !active || !sole || !doc) return;
    const onKey = (e: KeyEv) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || busyElsewhere()) return;
      const h = handlers.current;
      if (h.sending) return;
      const choice = h.choices.find((x) => x.letter.toLowerCase() === e.key.toLowerCase());
      if (!choice) return;
      e.preventDefault();
      if (e.shiftKey && h.note) h.note(choice);
      else void h.pick(choice);
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [active, sole]);

  if (!active) return null;
  return (
    <View style={[COLUMN, { paddingTop: 2, paddingBottom: 8 }]}>
      <ChoiceChips c={c} choices={item.data.choices} onPick={(x) => void pick(x)} onNote={note} disabled={sending} keys={sole} />
    </View>
  );
}

/** Questions with live option buttons on screen right now, so shortcuts know if they're alone. */
const liveCards = new Set<string>();
const liveListeners = new Set<() => void>();
const announce = () => {
  for (const fn of liveListeners) fn();
};

/** Registers `key` while it is non-null; true while it is the only live question. */
function useSoleLive(key: string | null): boolean {
  const [count, setCount] = useState(liveCards.size);
  useEffect(() => {
    const sync = () => setCount(liveCards.size);
    liveListeners.add(sync);
    if (key) {
      liveCards.add(key);
      announce();
    } else sync();
    return () => {
      liveListeners.delete(sync);
      if (key && liveCards.delete(key)) announce();
    };
  }, [key]);
  return !!key && count === 1 && liveCards.has(key);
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

/**
 * How full the context is, shown once it passes half: amber past 75 %. With `agentId`, past 75 %
 * it also offers "Restart fresh": the agent writes its progress, then a clean agent continues.
 */
export function ContextMeter({ c, metadata, agentId, idle }: { c: Colors; metadata: Readonly<Record<string, unknown>>; agentId?: string; idle?: boolean }) {
  const share = readRecap(metadata)?.context ?? null;
  const restart = useRpc(restartAgent);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (share === null || share < 0.5) return null;
  const tone = share >= 0.75 ? c.statusWarning : c.foregroundMuted;
  const offer = !!agentId && share >= 0.75 && idle !== false;
  return (
    <View accessibilityLabel={`Context ${Math.round(share * 100)}%`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 22, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
        <View style={{ width: `${Math.round(share * 100)}%`, height: 4, backgroundColor: tone }} />
      </View>
      <Text style={{ color: tone, fontSize: T.micro, fontVariant: ["tabular-nums"] }}>{`${Math.round(share * 100)}%`}</Text>
      {offer ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Restart fresh: write progress, then continue in a clean agent"
          disabled={busy}
          onPress={async () => {
            setBusy(true);
            try {
              toast.show((await restart({ agentId: agentId! })).message);
            } catch (e) {
              toast.error(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
          style={(s) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            height: 18,
            paddingHorizontal: 6,
            marginLeft: 2,
            borderRadius: 9,
            backgroundColor: alpha(c.statusWarning, (s as Hover).hovered ? 0.22 : 0.12),
            opacity: busy ? 0.6 : 1,
          })}
        >
          <Icon name="RotateCcw" size={10} color={c.statusWarning} />
          <Text style={{ color: c.statusWarning, fontSize: 10.5, fontWeight: "600" }}>Restart fresh</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
