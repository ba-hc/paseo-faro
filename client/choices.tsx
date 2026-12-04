import { useAgent, useComposers, usePaseo, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import type { z } from "zod";
import { restartAgent, type choicesCard } from "../shared/contracts";
import { ASK_DECIDED_META, clock, readTimer, secondsLeft } from "../shared/contract-ask";
import { askAction } from "../shared/contract-rpc";
import { RECAP_META, answerFor, answerForMany, answerForRank, readRecap, type Choice, type Recap } from "../shared/recap";
import { useT } from "./i18n";
import { useTooltip } from "./motion";
import { SANS, T, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Badge, Button, Enter, IconButton, Kbd, PixelLoader, Tag, ring, soft, useEase, useNow } from "./ui";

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
  taste,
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
  /** A taste call: each option argues its case under its text, and none is recommended. */
  taste?: boolean;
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
            accessibilityState={{ disabled: !!disabled, busy: sending === choice.letter }} aria-disabled={!!disabled} aria-busy={sending === choice.letter}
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
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text numberOfLines={compact ? 1 : 2} style={{ color: c.foreground, fontSize: compact ? 12.5 : 13, lineHeight: compact ? 17 : 19, fontFamily: SANS }}>
                      {choice.text}
                    </Text>
                    {taste && choice.case ? (
                      <Text numberOfLines={compact ? 1 : 2} style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>
                        {choice.case}
                      </Text>
                    ) : null}
                  </View>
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
/** A long-lived app answers many questions; keep the memory bounded without forgetting recent ones. */
const MAX_ANSWERED = 1000;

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
  /** `before`: a taste call, chosen before (true) or after (false) seeing the agent's lean; kept on the agent. */
  const send = async (text: string, before?: boolean) => {
    // Claimed before the send: the same question shown in the chat and in Mission Control can't be answered twice.
    if (sending || done || (key && answered.has(key))) return;
    if (key) {
      answered.add(key);
      if (answered.size > MAX_ANSWERED) answered.delete(answered.values().next().value!);
    }
    setSending(true);
    try {
      if (before !== undefined && at) void paseo.agents.ref(agentId).setMetadata({ [ASK_DECIDED_META]: { at, before } }).catch(() => undefined);
      await paseo.agents.ref(agentId).send(text);
      setAnsweredKey(key);
    } catch (e) {
      if (key) answered.delete(key);
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const pick = (choice: Choice, before?: boolean) => send(answerFor(choice), before);
  const note = composer
    ? (choice: Choice | null) => {
        composer.setPrompt(choice ? `${answerFor(choice)}. ` : "");
        void composer.focus().catch(() => undefined);
      }
    : undefined;
  return { pick, send, note, sending, done };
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
  // The recap on the agent is the full one (kind, taste, the agent's lean); the card's own data is a copy of the plain parts.
  const state = useAgent(
    agentId,
    (a) => {
      const raw = a.metadata[RECAP_META] as { at?: unknown } | undefined;
      const open = a.status !== "running" && a.status !== "initializing" && raw?.at === item.data.at;
      const recap = open ? readRecap(a.metadata) : null;
      const timer = readTimer(a.metadata);
      return { open, recap, until: recap && timer && timer.at === recap.at ? timer.until : null };
    },
    (x, y) => x === y || JSON.stringify(x) === JSON.stringify(y),
  );
  const live = !!state?.open;
  const recap = state?.recap ?? null;
  const taste = !!recap?.taste;
  const kind = recap?.kind === "many" || recap?.kind === "rank" ? recap.kind : "one";
  const options = recap?.choices ?? item.data.choices;
  const { pick, send, note, sending, done } = useAnswer(agentId, item.data.at);
  const active = !!live && !done;
  /** The option being sent, by tap or by key, so its box can show the loader at once. */
  const [picked, setPicked] = useState<string | null>(null);
  /** A taste call: has the agent's lean been looked at? It decides what the answer is recorded as. */
  const [revealed, setRevealed] = useState(false);
  const [decided, setDecided] = useState<boolean | null>(null);
  const choose = (choice: Choice) => {
    setPicked(choice.letter);
    if (taste) setDecided(!revealed);
    void pick(choice, taste ? !revealed : undefined);
  };
  // The latest handlers, so the key listener never answers through a stale closure.
  const handlers = useRef({ choose, note, choices: options, sending, kind });
  handlers.current = { choose, note, choices: options, sending, kind };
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
      // A letter answers only a pick-one question; "pick any" and "order them" are answered with their button.
      if (h.sending || h.kind !== "one") return;
      const choice = h.choices.find((x) => x.letter.toLowerCase() === e.key.toLowerCase());
      if (!choice) return;
      e.preventDefault();
      if (e.shiftKey && h.note) h.note(choice);
      else h.choose(choice);
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, [active, sole]);

  if (!active) {
    // A taste call you just settled says how: before or after seeing the agent's lean.
    return decided !== null && taste ? (
      <View style={[COLUMN, { paddingBottom: 8 }]}>
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, paddingHorizontal: 10, fontFamily: SANS }}>{decided ? t("You decided before seeing its pick.") : t("You decided after seeing its pick.")}</Text>
      </View>
    ) : null;
  }
  const letters = options.map((x) => x.letter);
  const range = letters.length > 1 ? `${letters[0]}–${letters[letters.length - 1]}` : (letters[0] ?? "");
  if (kind === "many" || kind === "rank") {
    return (
      <View style={[COLUMN, { paddingTop: 2, paddingBottom: 8, gap: 8 }]}>
        <PickMany c={c} kind={kind} choices={options} busy={sending} onSend={(text) => void send(text)} onNote={note} />
        {state?.until ? <DefaultsLine c={c} agentId={agentId} at={item.data.at} until={state.until} /> : null}
      </View>
    );
  }
  return (
    <View style={[COLUMN, { paddingTop: 2, paddingBottom: 8, gap: 6 }]}>
      {taste ? <YourCall c={c} recap={recap} revealed={revealed} onReveal={() => setRevealed(true)} /> : null}
      <ChoiceChips c={c} choices={options} onPick={choose} onNote={note} disabled={sending} keys={sole} pending={sending ? picked : null} taste={taste} />
      {state?.until ? <DefaultsLine c={c} agentId={agentId} at={item.data.at} until={state.until} /> : null}
      {/* Shortcuts only show on hover otherwise: one quiet line says they exist. */}
      {WEB && sole && range ? (
        <Text style={{ color: c.foregroundMuted, opacity: 0.75, fontSize: T.micro, fontFamily: SANS, paddingHorizontal: 10 }}>
          {note ? t("Press {range} · Shift+key to add a note", { range }) : t("Press {range}", { range })}
        </Text>
      ) : null}
    </View>
  );
}

/** "Your call": a taste question has no default, and the agent's lean stays hidden until you ask for it. */
export function YourCall({ c, recap, revealed, onReveal }: { c: Colors; recap: Recap | null; revealed: boolean; onReveal: () => void }) {
  const t = useT();
  const lean = recap?.pick ? recap.choices?.find((x) => x.letter === recap.pick) : null;
  return (
    <View style={{ gap: 6, paddingHorizontal: 2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Tag c={c} tone={c.accent} icon="Scale" label={t("Your call")} />
        <Text style={{ flex: 1, flexBasis: 220, color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>
          {revealed ? "" : t("No default here. Each option argues its case; its pick stays hidden until you ask, so it can't anchor yours.")}
        </Text>
        {!revealed && lean ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("What would you pick?")} hitSlop={6} onPress={onReveal}>
            <Text style={{ color: accentInk(c), fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("What would you pick?")}</Text>
          </Pressable>
        ) : null}
      </View>
      {revealed && lean ? (
        <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 18, fontFamily: SANS }}>
          {t("I'd pick {letter}.", { letter: lean.letter })} {recap?.why ?? ""} <Text style={{ fontWeight: "600" }}>{t("It's a taste call, so yours wins.")}</Text>
        </Text>
      ) : null}
    </View>
  );
}

/** "Defaults in 1:52 · Keep the defaults now": the default is sent when the clock runs out, unless you answer first. */
export function DefaultsLine({ c, agentId, at, until }: { c: Colors; agentId: string; at: string; until: string }) {
  const t = useT();
  const toast = useToast();
  const act = useRpc(askAction);
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const left = secondsLeft(until, now) ?? 0;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingHorizontal: 10 }}>
      <Icon name="Timer" size={13} color={c.foregroundMuted} />
      <Text accessibilityLabel={t("Defaults in {time}", { time: clock(left) })} style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
        {t("Defaults in")} <Text style={{ color: c.foreground, fontWeight: "600" }}>{clock(left)}</Text>
      </Text>
      <Button
        c={c}
        size="xs"
        variant="ghost"
        label={t("Keep the defaults now")}
        busy={busy}
        onPress={async () => {
          setBusy(true);
          try {
            const r = await act({ agentId, at, action: "keep" });
            if (!r.ok) toast.error(r.message);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
    </View>
  );
}

/**
 * "Pick any" and "Order them": tick the options or move them into order, then send once. The
 * agent hears them as one line. A phone has no drag, so each row has its arrows.
 */
function PickMany({ c, kind, choices, busy, onSend, onNote }: { c: Colors; kind: "many" | "rank"; choices: readonly Choice[]; busy: boolean; onSend: (text: string) => void; onNote?: (choice: Choice | null) => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const [ticked, setTicked] = useState<string[]>([]);
  const [order, setOrder] = useState<string[]>(() => choices.map((x) => x.letter));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x!);
    setOrder(next);
  };
  const byLetter = new Map(choices.map((x) => [x.letter, x]));
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, paddingHorizontal: 10, fontFamily: SANS }}>{kind === "many" ? t("Pick any") : t("Order them")}</Text>
      {kind === "many"
        ? choices.map((x) => {
            const on = ticked.includes(x.letter);
            return (
              <Pressable key={x.letter} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: busy }} aria-checked={on} aria-disabled={busy} disabled={busy} onPress={() => setTicked(on ? ticked.filter((l) => l !== x.letter) : [...ticked, x.letter])}>
                {(s) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 38, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 10, backgroundColor: on ? alpha(c.accent, 0.1) : (s as Hover).hovered ? k.hover : "transparent", ...ring(on ? c.accent : (s as Hover).hovered ? alpha(c.foreground, 0.24) : k.line, on ? 1.5 : 1) }}>
                    <View style={{ width: 16, height: 16, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.accent : "transparent", ...(on ? null : ring(alpha(c.foreground, 0.3), 1.5)) }}>
                      {on ? <Icon name="Check" size={10} color={c.accentForeground} /> : null}
                    </View>
                    <Text style={{ flex: 1, color: c.foreground, fontSize: 13, lineHeight: 19, fontFamily: SANS }}>{x.text}</Text>
                  </View>
                )}
              </Pressable>
            );
          })
        : order.map((letter, p) => (
            <View key={letter} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 38, paddingLeft: 10, paddingRight: 4, borderRadius: 10, backgroundColor: k.raised, ...ring(k.line2) }}>
              <Text style={{ width: 18, color: c.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "center", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{p + 1}</Text>
              <Text numberOfLines={2} style={{ flex: 1, color: c.foreground, fontSize: 13, lineHeight: 19, fontFamily: SANS }}>{byLetter.get(letter)?.text}</Text>
              <IconButton c={c} icon="ChevronUp" size={26} label={t("Move up")} disabled={busy || p === 0} onPress={() => move(p, p - 1)} />
              <IconButton c={c} icon="ChevronDown" size={26} label={t("Move down")} disabled={busy || p === order.length - 1} onPress={() => move(p, p + 1)} />
            </View>
          ))}
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, paddingHorizontal: 2 }}>
        <Button
          c={c}
          size="sm"
          variant="primary"
          busy={busy}
          label={kind === "many" ? (ticked.length ? t("Send {n} chosen", { n: ticked.length }) : t("Send none")) : t("Send order")}
          onPress={() => onSend(kind === "many" ? answerForMany(choices, ticked) : answerForRank(choices, order))}
        />
        {onNote ? <Button c={c} size="sm" variant="ghost" icon="Pencil" label={t("Other answer…")} disabled={busy} onPress={() => onNote(null)} /> : null}
      </View>
    </View>
  );
}

/** Questions with live option buttons on screen right now, so shortcuts know if they're alone. */
const liveCards = new Map<string, number>();
const liveListeners = new Set<() => void>();
const liveTotal = () => {
  let n = 0;
  for (const count of liveCards.values()) n += count;
  return n;
};
const announce = () => {
  for (const fn of liveListeners) fn();
};

/** Registers one live question while `key` is non-null; true while it is the only one on screen. */
function useSoleLive(key: string | null): boolean {
  const [count, setCount] = useState(liveTotal);
  useEffect(() => {
    const sync = () => setCount(liveTotal());
    liveListeners.add(sync);
    if (key) {
      liveCards.set(key, (liveCards.get(key) ?? 0) + 1);
      announce();
    } else sync();
    return () => {
      liveListeners.delete(sync);
      if (key) {
        // The same question can be shown twice (the chat and Mission Control): count instances,
        // so closing one leaves the other live.
        const left = (liveCards.get(key) ?? 1) - 1;
        if (left > 0) liveCards.set(key, left);
        else liveCards.delete(key);
        announce();
      }
    };
  }, [key]);
  return !!key && count === 1;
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
