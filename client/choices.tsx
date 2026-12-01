import { useAgent, useComposers, usePaseo, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import type { z } from "zod";
import { restartAgent, type choicesCard } from "../shared/contracts";
import { RECAP_META, answerFor, readRecap, type Choice } from "../shared/recap";
import { useT } from "./i18n";
import { useTooltip } from "./motion";
import { SANS, T, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Badge, Button, Enter, Kbd, PixelLoader, Tag, ring, soft, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const WEB = Platform.OS === "web";


/** The pencil after an option: answer with a note. Its tooltip says so on web. */
function NoteButton({ c, letter, disabled, visible, onPress }: { c: Colors; letter: string; disabled?: boolean; visible: boolean; onPress: () => void }) {
  const t = useT();
  const label = t("Answer {letter} with a note", { letter });
  const tip = useTooltip(c, label);
  const fade = useEase("opacity", 140);
  return (
    <Pressable
      {...tip}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={6}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={[{ opacity: visible ? 1 : 0 }, fade]}
    >
      {(s) => <Icon name="Pencil" size={13} color={(s as Hover).hovered ? c.foreground : c.foregroundMuted} />}
    </Pressable>
  );
}

/**
 * One button per lettered option. A tap answers; the recommended option carries the accent.
 * `onNote` (the pencil, a long press, or the last chip) puts the answer in the composer to add a
 * line first. `keys` shows each option's keyboard shortcut. `pending` is the letter being sent: its
 * box shows a loader and the others dim; without it, the last tapped option counts while disabled.
 * `answered` is the letter already sent: its box shows a check and the others stay dimmed.
 */
export function ChoiceChips({
  c,
  choices,
  onPick,
  onNote,
  disabled,
  compact,
  keys,
  pending,
  answered,
}: {
  c: Colors;
  choices: readonly Choice[];
  onPick: (choice: Choice) => void;
  onNote?: (choice: Choice | null) => void;
  disabled?: boolean;
  compact?: boolean;
  keys?: boolean;
  pending?: string | null;
  answered?: string | null;
}) {
  const t = useT();
  const ease = useEase("background-color, box-shadow, transform, opacity");
  const fade = useEase("opacity", 140);
  const [tapped, setTapped] = useState<string | null>(null);
  const sending = answered ? null : pending !== undefined ? pending : disabled ? tapped : null;
  const settled = answered ?? null;
  const light = isLight(c.surface0);
  const k = neutral(light);
  // The prototype's ink4: the hairline a hovered option darkens to.
  const ink4 = alpha(c.foreground, light ? 0.22 : 0.26);
  return (
    <View style={{ gap: 6 }}>
      {choices.map((choice, i) => (
        <Enter key={choice.letter} delay={40 + i * 45}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={choice.recommended ? t("Option {letter}: {text}. Recommended", { letter: choice.letter, text: choice.text }) : t("Option {letter}: {text}", { letter: choice.letter, text: choice.text })}
            accessibilityHint={onNote ? t("Long press to add a note") : undefined}
            accessibilityState={{ disabled: !!disabled, busy: sending === choice.letter }}
            disabled={disabled}
            onPress={() => {
              setTapped(choice.letter);
              onPick(choice);
            }}
            onLongPress={onNote ? () => onNote(choice) : undefined}
          >
            {(state) => {
              const hovered = !!(state as Hover).hovered && !disabled;
              const pressed = !!(state as { pressed?: boolean }).pressed && !disabled;
              // The chosen option stays lit while it sends, and once sent; the rest step back.
              const chosen = sending === choice.letter;
              const sent = settled === choice.letter;
              // Sent turns the option green; the recommended one carries the accent; the rest are a
              // hairline that darkens on hover. Rings are drawn inside the edge, so nothing moves.
              const tone = sent ? c.statusSuccess : choice.recommended ? c.accent : null;
              const fill = tone ? soft(c, tone) : hovered ? k.hover : "transparent";
              const edgeTone = sent ? c.statusSuccess : choice.recommended ? alpha(c.accent, hovered ? 0.65 : 0.45) : hovered ? ink4 : k.line;
              return (
                <View
                  style={[
                    {
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      minHeight: compact ? 36 : 42,
                      paddingVertical: 8,
                      paddingLeft: 10,
                      paddingRight: 12,
                      borderRadius: 10,
                      backgroundColor: fill,
                      ...ring(edgeTone, sent ? 1.5 : 1),
                      opacity: chosen || sent ? 1 : sending || settled ? 0.42 : disabled ? 0.5 : 1,
                      transform: [{ scale: pressed ? 0.99 : 1 }],
                    } as ViewStyle,
                    ease,
                  ]}
                >
                  <View
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 7,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: sent ? "transparent" : choice.recommended ? c.accent : k.well,
                      ...(sent || choice.recommended ? null : ring(k.line2)),
                    }}
                  >
                    {sent ? (
                      <Icon name="CircleCheck" size={18} color={c.statusSuccess} />
                    ) : chosen ? (
                      <PixelLoader color={choice.recommended ? c.accentForeground : c.foreground} size={2} />
                    ) : (
                      <Text style={{ color: choice.recommended ? c.accentForeground : c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>
                        {choice.letter}
                      </Text>
                    )}
                  </View>
                  <Text numberOfLines={compact ? 1 : 2} style={{ flex: 1, color: c.foreground, fontSize: compact ? 12.5 : 13, lineHeight: compact ? 17 : 19, fontFamily: SANS }}>
                    {choice.text}
                  </Text>
                  {choice.recommended && !sent ? <Badge c={c} tone={c.accent} label={t("Recommended")} /> : null}
                  {/* Always laid out, faded in on hover: mounting them on hover shifted the row. */}
                  {keys && WEB ? (
                    <View style={[{ opacity: hovered ? 1 : 0 }, fade]}>
                      <Kbd c={c}>{choice.letter}</Kbd>
                    </View>
                  ) : null}
                  {onNote ? <NoteButton c={c} letter={choice.letter} disabled={disabled} visible={hovered || !WEB} onPress={() => onNote(choice)} /> : null}
                </View>
              );
            }}
          </Pressable>
        </Enter>
      ))}
      {onNote ? (
        <Enter delay={40 + choices.length * 45}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("Other answer")} onPress={() => onNote(null)} disabled={disabled}>
            {(state) => (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 34, paddingHorizontal: 10, borderRadius: 10, backgroundColor: (state as Hover).hovered ? k.hover : "transparent" }}>
                <View style={{ width: 22, alignItems: "center" }}>
                  <Icon name="Pencil" size={13} color={c.foregroundMuted} />
                </View>
                <Text style={{ color: (state as Hover).hovered ? c.foreground : c.foregroundMuted, fontSize: T.body, fontFamily: SANS }}>{t("Other answer…")}</Text>
              </View>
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
  const t = useT();
  const live = useAgent(agentId, (a) => {
    const raw = a.metadata[RECAP_META] as { at?: unknown } | undefined;
    return a.status !== "running" && a.status !== "initializing" && raw?.at === item.data.at;
  });
  const { pick, note, sending, done } = useAnswer(agentId, item.data.at);
  const active = !!live && !done;
  /** The option being sent, by tap or by key, so its box can show the loader at once. */
  const [picked, setPicked] = useState<string | null>(null);
  const choose = (choice: Choice) => {
    setPicked(choice.letter);
    void pick(choice);
  };
  // The latest handlers, so the key listener never answers through a stale closure.
  const handlers = useRef({ choose, note, choices: item.data.choices, sending });
  handlers.current = { choose, note, choices: item.data.choices, sending };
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
      else h.choose(choice);
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [active, sole]);

  if (!active) return null;
  const letters = item.data.choices.map((x) => x.letter);
  const range = letters.length > 1 ? `${letters[0]}–${letters[letters.length - 1]}` : (letters[0] ?? "");
  return (
    <View style={[COLUMN, { paddingTop: 2, paddingBottom: 8, gap: 6 }]}>
      <ChoiceChips c={c} choices={item.data.choices} onPick={choose} onNote={note} disabled={sending} keys={sole} pending={sending ? picked : null} />
      {/* Shortcuts only show on hover otherwise: one quiet line says they exist. */}
      {WEB && sole && range ? (
        <Text style={{ color: c.foregroundMuted, opacity: 0.75, fontSize: T.micro, fontFamily: SANS, paddingHorizontal: 10 }}>
          {note ? t("Press {range} · Shift+key to add a note", { range }) : t("Press {range}", { range })}
        </Text>
      ) : null}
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
  const t = useT();
  const recap = readRecap(metadata);
  const text = recap?.next ? t("Next: {next}", { next: recap.next }) : recap?.gist;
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
  const t = useT();
  return (
    <View accessibilityLabel={t("Claims done with no check shown")} style={{ alignSelf: "flex-start" }}>
      <Tag c={c} tone={c.statusWarning} icon="ShieldQuestion" label={t("unverified")} />
    </View>
  );
}

/**
 * How full the context is, shown once it passes half: amber past 75 %. With `agentId`, past 75 %
 * it also offers "Restart fresh": the agent writes its progress, then a clean agent continues.
 */
export function ContextMeter({ c, metadata, agentId, idle }: { c: Colors; metadata: Readonly<Record<string, unknown>>; agentId?: string; idle?: boolean }) {
  const t = useT();
  const share = readRecap(metadata)?.context ?? null;
  const restart = useRpc(restartAgent);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (share === null || share < 0.5) return null;
  const tone = share >= 0.75 ? c.statusWarning : c.foregroundMuted;
  const offer = !!agentId && share >= 0.75 && idle !== false;
  return (
    <View accessibilityLabel={t("Context {pct}%", { pct: Math.round(share * 100) })} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <View style={{ width: 22, height: 4, borderRadius: 2, backgroundColor: neutral(isLight(c.surface0)).line, overflow: "hidden" }}>
        <View style={{ width: `${Math.round(share * 100)}%`, height: 4, backgroundColor: tone }} />
      </View>
      <Text style={{ color: tone, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${Math.round(share * 100)}%`}</Text>
      {offer ? (
        <View style={{ marginLeft: 2 }}>
          <Button
            c={c}
            size="xs"
            variant="ghost"
            icon="RotateCcw"
            label={t("Restart fresh")}
            accessibilityLabel={t("Restart fresh: write progress, then continue in a clean agent")}
            busy={busy}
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
          />
        </View>
      ) : null}
    </View>
  );
}
