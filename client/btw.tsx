/**
 * The side chat (/btw) and "Is this right?", in a panel beside the chat. A cheap read-only helper
 * reads the thread and answers; the agent you asked about keeps working and is never touched.
 * Answers stay here until you close the panel; "Add to chat" attaches one to your next message,
 * and "Is this right?" asks another vendor about one sentence of the last answer.
 *
 * The conversation lives in this module, not in the panel, so a question from /btw or the Tools
 * sheet starts at once and the panel finds it when it opens.
 */
import { useComposers, useRpc, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { btwAsk, btwCheck, btwClaims, btwClose, steerSend } from "../shared/contracts";
import { fixPrompt, type Verdict } from "../shared/btw";
import { NOTES_SOURCE, freshNotes, noteItem } from "../shared/notes";
import { useT } from "./i18n";
import { rowFill } from "./popover";
import { composerHost } from "./self";
import { R, SANS, T, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Button, IconButton, PixelLoader, Segmented, Tag } from "./ui";

type Ask = { id: number; kind: "ask"; q: string; a: string | null; by: string | null; error: string | null; added: boolean };
type Check = { id: number; kind: "check"; claim: string; verdict: Verdict | null; evidence: string; by: string | null; other: boolean; working: boolean; error: string | null; sent: boolean };
type Item = Ask | Check;
type Mode = "ask" | "check";
type Session = { items: readonly Item[]; mode: Mode; claims: readonly string[] | null };

const EMPTY: Session = { items: [], mode: "ask", claims: null };
const sessions = new Map<string, Session>();
const listeners = new Set<() => void>();
const leaving = new Map<string, ReturnType<typeof setTimeout>>();
let seq = 0;

const emit = () => listeners.forEach((l) => l());
const read = (agentId: string): Session => sessions.get(agentId) ?? EMPTY;
const write = (agentId: string, next: Session) => {
  sessions.set(agentId, next);
  emit();
};
const patch = (agentId: string, id: number, change: Partial<Ask> | Partial<Check>) =>
  write(agentId, { ...read(agentId), items: read(agentId).items.map((i) => (i.id === id ? ({ ...i, ...change } as Item) : i)) });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Asks the helper. The question shows at once; the answer fills in when it comes. */
export function askSide(agentId: string, question: string): void {
  const q = question.trim();
  const host = composerHost();
  if (!q || !host) return;
  const id = ++seq;
  write(agentId, { ...read(agentId), mode: "ask", items: [...read(agentId).items, { id, kind: "ask", q, a: null, by: null, error: null, added: false }] });
  host
    .rpc(btwAsk, { agentId, question: q })
    .then((r) => patch(agentId, id, { a: r.answer, by: r.by }))
    .catch((e) => patch(agentId, id, { error: message(e) }));
}

/** Asks another vendor whether one claim is right. */
export function checkClaim(agentId: string, claim: string): void {
  const text = claim.trim();
  const host = composerHost();
  if (!text || !host) return;
  const id = ++seq;
  write(agentId, {
    ...read(agentId),
    mode: "check",
    items: [...read(agentId).items, { id, kind: "check", claim: text, verdict: null, evidence: "", by: null, other: false, working: true, error: null, sent: false }],
  });
  host
    .rpc(btwCheck, { agentId, claim: text })
    .then((r) => patch(agentId, id, { verdict: r.verdict, evidence: r.evidence, by: r.by, other: r.otherVendor, working: false }))
    .catch((e) => patch(agentId, id, { working: false, error: message(e) }));
}

/** Opens the panel beside the chat, on a mode, with a question already asked when given. */
export function openSide(target: { agentId: string; workspaceId: string }, mode: Mode = "ask", question?: string): void {
  const host = composerHost();
  if (!host) return;
  const was = read(target.agentId);
  if (was.mode !== mode) write(target.agentId, { ...was, mode });
  host.openPanel("btw", { workspaceId: target.workspaceId, agentId: target.agentId, location: "explorer" });
  if (question?.trim()) askSide(target.agentId, question);
}

/** The panel is gone: after a short grace (a tab switch isn't a close) the helper is archived and the answers go. */
function leave(agentId: string): void {
  clearTimeout(leaving.get(agentId));
  leaving.set(
    agentId,
    setTimeout(() => {
      leaving.delete(agentId);
      sessions.delete(agentId);
      emit();
      void composerHost()?.rpc(btwClose, { agentId }).catch(() => undefined);
    }, 60_000),
  );
}

function useSession(agentId: string): Session {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => read(agentId),
    () => read(agentId),
  );
}

function Bubble({ c, children }: { c: Colors; children: string }) {
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "88%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: R.card, backgroundColor: alpha(c.accent, 0.12) }}>
      <Text selectable style={{ color: c.foreground, fontSize: T.body, lineHeight: 20, fontFamily: SANS }}>
        {children}
      </Text>
    </View>
  );
}

function Thinking({ c, label }: { c: Colors; label: string }) {
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
      <PixelLoader color={c.foregroundMuted} size={2} />
      <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{label}</Text>
    </View>
  );
}

const VERDICT: Record<Verdict, { label: string; icon: string; tone: (c: Colors) => string }> = {
  right: { label: "Right", icon: "CircleCheck", tone: (c) => c.statusSuccess },
  partly: { label: "Partly right", icon: "CircleDot", tone: (c) => c.statusWarning },
  wrong: { label: "Wrong", icon: "CircleX", tone: (c) => c.statusDanger },
};

export function BtwPanel({ theme, params, workspaceId, layout }: PluginAgentPanelProps) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const agentId = params.agentId;
  const s = useSession(agentId);
  const [composer] = useComposers({ agentId });
  const steer = useRpc(steerSend);
  const [text, setText] = useState("");
  const scroll = useRef<{ scrollToEnd?: (o?: { animated?: boolean }) => void } | null>(null);
  const inputRef = useRef<{ focus(): void } | null>(null);

  useEffect(() => {
    clearTimeout(leaving.get(agentId));
    leaving.delete(agentId);
    return () => leave(agentId);
  }, [agentId]);
  useEffect(() => {
    scroll.current?.scrollToEnd?.({ animated: true });
  }, [s.items.length, s.items.map((i) => (i.kind === "ask" ? i.a : i.verdict)).join("|")]);

  // The last answer's sentences, once, when "Is this right?" opens.
  const host = composerHost();
  useEffect(() => {
    if (s.mode !== "check" || s.claims !== null || !host) return;
    host
      .rpc(btwClaims, { agentId })
      .then((r) => write(agentId, { ...read(agentId), claims: r.claims }))
      .catch(() => write(agentId, { ...read(agentId), claims: [] }));
  }, [s.mode, s.claims, agentId, host]);

  const submit = () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    if (s.mode === "check") checkClaim(agentId, v);
    else askSide(agentId, v);
  };
  /** Esc: the answers go, the helper is archived, and you're back in the chat. */
  const clear = () => {
    clearTimeout(leaving.get(agentId));
    leaving.delete(agentId);
    sessions.delete(agentId);
    emit();
    setText("");
    void host?.rpc(btwClose, { agentId }).catch(() => undefined);
    void composer?.focus().catch(() => undefined);
  };
  const add = (item: Ask) => {
    if (!composer || !item.a) {
      void copyText(item.a ?? "").then(() => toast.show(t("The chat isn't open, so the answer was copied.")), () => undefined);
      return;
    }
    const fresh = freshNotes(composer.attachments, [{ kind: "btw", question: item.q, answer: item.a }]);
    for (const n of fresh) composer.addAttachment({ sourceId: NOTES_SOURCE, item: n });
    patch(agentId, item.id, { added: true });
    toast.show(t("Added to your next message."));
  };
  const fix = (item: Check) => {
    if (!item.verdict || item.verdict === "right") return;
    void steer({ agentId, text: fixPrompt(item.claim, item.verdict, item.evidence, item.by ?? t("another model")), mode: "steer", hold: false })
      .then(() => {
        patch(agentId, item.id, { sent: true });
        toast.show(t("Sent to the agent."));
      })
      .catch((e) => toast.error(message(e)));
  };

  const hint = (mode: Mode) =>
    mode === "check"
      ? t("Another vendor checks one claim from the last answer. The agent keeps working.")
      : t("Ask about this thread without stopping it. The agent keeps working.");
  const field = { color: c.foreground, fontSize: layout.compact ? 16 : 13.5, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 } as const;

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: hairline(c) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="MessageCircleDashed" size={16} color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>{t("Side chat")}</Text>
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
            {t("reads this thread · changes nothing")}
          </Text>
        </View>
        <Segmented
          c={c}
          label={t("Side chat mode")}
          value={s.mode}
          onChange={(m) => write(agentId, { ...read(agentId), mode: m })}
          options={[
            { key: "ask", label: t("Ask") },
            { key: "check", label: t("Is this right?") },
          ]}
        />
      </View>

      <ScrollView ref={scroll as never} style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 14, gap: 14 }} keyboardShouldPersistTaps="handled">
        {s.mode === "ask" && s.items.every((i) => i.kind !== "ask") ? (
          <View style={{ alignItems: "center", gap: 8, paddingVertical: 28, paddingHorizontal: 12 }}>
            <Icon name="MessageCircleDashed" size={22} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 19, textAlign: "center", fontFamily: SANS }}>{hint("ask")}</Text>
          </View>
        ) : null}

        {s.mode === "check" ? (
          <View style={{ gap: 6 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{hint("check")}</Text>
            {s.claims === null ? <Thinking c={c} label={t("Reading the last answer…")} /> : null}
            {s.claims?.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Nothing to pick from yet. Paste a sentence below.")}</Text>
            ) : null}
            {s.claims?.map((claim) => (
              <Pressable
                key={claim}
                accessibilityRole="button"
                accessibilityLabel={t("Check: {claim}", { claim })}
                onPress={() => checkClaim(agentId, claim)}
                style={(st) => ({ borderRadius: R.control, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: rowFill(c, st as Hover, false) || alpha(c.foreground, 0.04) } as ViewStyle)}
              >
                <Text numberOfLines={3} style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
                  {claim}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        {s.items
          .filter((i) => i.kind === s.mode)
          .map((item) =>
            item.kind === "ask" ? (
              <View key={item.id} style={{ gap: 8 }}>
                <Bubble c={c}>{item.q}</Bubble>
                {item.error ? (
                  <Text selectable style={{ color: c.statusDanger, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
                    {item.error}
                  </Text>
                ) : item.a === null ? (
                  <Thinking c={c} label={t("Reading the thread…")} />
                ) : (
                  <View style={{ gap: 6 }}>
                    <Markdown>{item.a}</Markdown>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {item.added ? (
                        <Tag c={c} label={t("Added to your next message")} icon="Check" tone={c.statusSuccess} />
                      ) : (
                        <Button c={c} size="xs" icon="Plus" label={t("Add to chat")} onPress={() => add(item)} />
                      )}
                      <Button
                        c={c}
                        size="xs"
                        variant="ghost"
                        icon="Copy"
                        label={t("Copy")}
                        onPress={() => void copyText(item.a ?? "").then(() => toast.show(t("Copied")), (e) => toast.error(message(e)))}
                      />
                      {item.by ? (
                        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
                          {t("by {model}", { model: item.by })}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                )}
              </View>
            ) : (
              <View key={item.id} style={{ gap: 8, padding: 12, borderRadius: R.card, backgroundColor: alpha(c.foreground, 0.04) }}>
                <Text numberOfLines={4} style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontStyle: "italic", fontFamily: SANS }}>
                  {`“${item.claim}”`}
                </Text>
                {item.working ? (
                  <Thinking c={c} label={t("Checking…")} />
                ) : item.error ? (
                  <Text selectable style={{ color: c.statusDanger, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
                    {item.error}
                  </Text>
                ) : (
                  <View style={{ gap: 8 }}>
                    {item.verdict ? <Tag c={c} label={t(VERDICT[item.verdict].label)} icon={VERDICT[item.verdict].icon} tone={VERDICT[item.verdict].tone(c)} /> : null}
                    <Markdown>{item.evidence}</Markdown>
                    <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
                      {item.other ? t("Checked by {model}, another vendor.", { model: item.by ?? "" }) : t("Checked by {model}, the same vendor as the agent: a weaker check.", { model: item.by ?? "" })}
                    </Text>
                    {item.verdict && item.verdict !== "right" ? (
                      item.sent ? (
                        <Tag c={c} label={t("Sent to the agent")} icon="Check" tone={c.statusSuccess} />
                      ) : (
                        <View style={{ flexDirection: "row" }}>
                          <Button c={c} size="xs" icon="CornerDownRight" label={t("Ask it to fix this")} onPress={() => fix(item)} />
                        </View>
                      )
                    ) : null}
                  </View>
                )}
              </View>
            ),
          )}
      </ScrollView>

      <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, gap: 6, borderTopWidth: 1, borderTopColor: hairline(c) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: layout.compact ? 44 : 36, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05), paddingLeft: 12, paddingRight: 4 }}>
          <TextInput
            ref={inputRef as never}
            value={text}
            onChangeText={setText}
            placeholder={s.mode === "check" ? t("Paste a sentence to check…") : t("Ask on the side…")}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={s.mode === "check" ? t("Claim to check") : t("Question for the side chat")}
            onSubmitEditing={submit}
            returnKeyType="send"
            onKeyPress={(e) => {
              if ((e as { nativeEvent?: { key?: string } }).nativeEvent?.key === "Escape") clear();
            }}
            style={{ ...field, flex: 1, minWidth: 0, height: layout.compact ? 44 : 36 }}
          />
          <IconButton c={c} icon="ArrowUp" size={28} label={t("Send")} disabled={!text.trim()} onPress={submit} />
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 15, paddingHorizontal: 4, fontFamily: SANS }}>
          {t("Answers you don't add to the chat go away when you close this. Esc clears them now.")}
        </Text>
      </View>
    </View>
  );
}
