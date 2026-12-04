/**
 * Hand a thread to a fresh one with a note you checked. The sheet opens with what Faro can read
 * without a model (the first request, what is done, what is next, the files it changed), every
 * line is yours to edit, you pick the model, and only "Hand off" starts the new thread. The old
 * one stays for reference. The new thread opens with a card showing the same note.
 */
import { useRpc, type PluginScreenProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { z } from "zod";
import { handoffPrepare, handoffStart, handoffTokens, tokenText, type handoffCard } from "../shared/turns";
import { useT } from "./i18n";
import { openAgent } from "./nav";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors, type Hover } from "./tokens";
import { Button, Card, CardHeader, Enter, IconButton, PixelLoader, ring, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

type Prepared = z.output<typeof handoffPrepare.output>;

/** A line of text you edit in place: a quiet well that gains a ring when it has the cursor. */
function Field({ c, value, onChange, placeholder, label, size = 12.5 }: { c: Colors; value: string; onChange: (text: string) => void; placeholder?: string; label: string; size?: number }) {
  const light = isLight(c.surface0);
  const [focus, setFocus] = useState(false);
  const ease = useEase("background-color, box-shadow", 140);
  return (
    <TextInput
      accessibilityLabel={label}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c.foregroundMuted}
      multiline
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      style={[
        {
          flex: 1,
          minWidth: 0,
          color: c.foreground,
          fontSize: size,
          lineHeight: Math.round(size * 1.45),
          fontFamily: SANS,
          paddingVertical: 3,
          paddingHorizontal: 6,
          marginHorizontal: -6,
          borderRadius: 7,
          borderWidth: 0,
          outlineWidth: 0,
          backgroundColor: focus ? alpha(c.foreground, light ? 0.05 : 0.08) : "transparent",
          ...(focus ? ring(alpha(c.accent, 0.5), 1.5) : null),
        } as never,
        ease,
      ]}
    />
  );
}

function Section({ c, icon, title, trailing, children }: { c: Colors; icon: string; title: string; trailing?: string; children: ReactNode }) {
  return (
    <Card c={c} glow={false} style={{ padding: 12, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={icon} size={14} color={c.foregroundMuted} />
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
        <View style={{ flex: 1 }} />
        {trailing ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{trailing}</Text> : null}
      </View>
      {children}
    </Card>
  );
}

export function HandoffScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const prepare = useRpc(handoffPrepare);
  const start = useRpc(handoffStart);
  const agentId = params.agentId ?? "";
  const [sheet, setSheet] = useState<Prepared | null>(null);
  const [goal, setGoal] = useState("");
  const [done, setDone] = useState<string[]>([]);
  const [next, setNext] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [lane, setLane] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const asked = useRef<string | null>(null);

  useEffect(() => {
    const key = `${agentId}|${params.n ?? ""}`;
    if (!agentId || asked.current === key) return;
    asked.current = key;
    setSheet(null);
    setError(null);
    setLoading(true);
    prepare({ agentId })
      .then((r) => {
        setSheet(r as Prepared);
        setGoal(r.goal);
        setDone(r.done);
        setNext(r.next);
        // Reads first: the files it changed, the first few ticked.
        setPicked(new Set(r.files.slice(0, 6)));
        setLane(r.lanes.find((l) => l.current)?.key ?? "");
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, params.n]);

  const files = useMemo(() => (sheet?.files ?? []).filter((f) => picked.has(f)), [sheet, picked]);
  const tokens = handoffTokens({ goal, done: done.filter((d) => d.trim()), next, files });
  const busy = !!sheet?.busy;

  const back = () => {
    if (agentId && navigation) navigation.openAgent({ agentId });
  };
  const go = async () => {
    if (!sheet || starting || !goal.trim()) return;
    setStarting(true);
    setError(null);
    try {
      const current = sheet.lanes.find((l) => l.current)?.key;
      const r = await start({ agentId, goal: goal.trim(), done: done.map((d) => d.trim()).filter(Boolean), next: next.trim(), files, ...(lane && lane !== current ? { lane } : {}) });
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast.show(r.message);
      if (r.agentId) navigation?.openAgent({ agentId: r.agentId });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  const pad = layout.compact ? 16 : 28;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", paddingHorizontal: pad, paddingVertical: pad }} keyboardShouldPersistTaps="handled">
      <View style={{ width: "100%", maxWidth: 640, gap: 12 }}>
        <Enter>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
            <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.accent, 0.14) }}>
              <Icon name="CornerUpRight" size={19} color={c.accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 17, fontWeight: "600", letterSpacing: -0.3, fontFamily: SANS }}>{t("Hand off to a fresh thread")}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: T.small, marginTop: 2, fontFamily: SANS }}>{t("A clean context carries on from this note. The old thread stays for reference.")}</Text>
            </View>
            {agentId ? <IconButton c={c} icon="X" size={28} label={t("Close")} onPress={back} /> : null}
          </View>
        </Enter>

        {loading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 28, justifyContent: "center" }}>
            <PixelLoader color={c.accent} size={3} />
            <Text style={{ color: c.foregroundMuted, fontSize: T.body, fontFamily: SANS }}>{t("Reading the thread…")}</Text>
          </View>
        ) : null}
        {!agentId ? <Text style={{ color: c.statusWarning, fontSize: T.small, fontFamily: SANS }}>{t("Open the handoff from a thread, so Faro knows which one.")}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: T.small, fontFamily: SANS }}>{error}</Text> : null}
        {busy ? <Text style={{ color: c.statusWarning, fontSize: T.small, fontFamily: SANS }}>{t("It's working. Wait for the turn to end, or stop it, then hand off.")}</Text> : null}

        {sheet ? (
          <Enter>
            <View style={{ gap: 10 }}>
              <Section c={c} icon="Target" title={t("Goal")}>
                <Field c={c} label={t("Goal")} value={goal} onChange={setGoal} placeholder={t("What is this thread for?")} size={13.5} />
              </Section>

              <Section c={c} icon="CircleCheck" title={t("Done so far")} trailing={done.length ? String(done.length) : undefined}>
                <View style={{ gap: 4 }}>
                  {done.map((d, i) => (
                    <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 2 }}>
                      <View style={{ marginTop: 7, width: 5, height: 5, borderRadius: 2.5, backgroundColor: c.statusSuccess }} />
                      <Field c={c} label={t("Done {n}", { n: i + 1 })} value={d} onChange={(x) => setDone(done.map((y, j) => (j === i ? x : y)))} />
                      <IconButton c={c} icon="X" size={22} label={t("Remove")} onPress={() => setDone(done.filter((_, j) => j !== i))} />
                    </View>
                  ))}
                  {!done.length ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Nothing recorded yet. Add what the next thread should not redo.")}</Text> : null}
                </View>
                {done.length < 12 ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={t("Add a line")} onPress={() => setDone([...done, ""])} hitSlop={6} style={{ alignSelf: "flex-start" }}>
                    {(s) => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }}>
                        <Icon name="Plus" size={12} color={(s as Hover).hovered ? c.foreground : c.accent} />
                        <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Add a line")}</Text>
                      </View>
                    )}
                  </Pressable>
                ) : null}
              </Section>

              <Section c={c} icon="ArrowRight" title={t("Next")}>
                <Field c={c} label={t("Next")} value={next} onChange={setNext} placeholder={t("What should it do first?")} />
              </Section>

              {sheet.files.length ? (
                <Section c={c} icon="FileText" title={t("Reads first")} trailing={t("{n} of {m}", { n: files.length, m: sheet.files.length })}>
                  <View style={{ gap: 2 }}>
                    {sheet.files.map((f) => {
                      const on = picked.has(f);
                      return (
                        <Pressable
                          key={f}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: on }} aria-checked={on}
                          accessibilityLabel={f}
                          onPress={() => setPicked((p) => (on ? new Set([...p].filter((x) => x !== f)) : new Set([...p, f])))}
                        >
                          {(s) => (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 4, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 7, backgroundColor: (s as Hover).hovered ? k.hover : "transparent" }}>
                              <View style={{ width: 16, height: 16, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.accent : "transparent", ...(on ? null : ring(k.line, 1.25)) }}>
                                {on ? <Icon name="Check" size={10} color="#FFFFFF" /> : null}
                              </View>
                              <Text numberOfLines={1} style={{ flex: 1, color: on ? c.foreground : c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>{f}</Text>
                            </View>
                          )}
                        </Pressable>
                      );
                    })}
                  </View>
                </Section>
              ) : null}

              <Section c={c} icon="Cpu" title={t("Continues on")}>
                <View style={{ gap: 4 }}>
                  {sheet.lanes.map((l) => {
                    const on = lane === l.key;
                    return (
                      <Pressable key={l.key} accessibilityRole="radio" accessibilityState={{ selected: on }} aria-selected={on} accessibilityLabel={l.label} onPress={() => setLane(l.key)}>
                        {(s) => (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 7, paddingHorizontal: 10, borderRadius: 10, backgroundColor: (s as Hover).hovered && !on ? k.hover : "transparent", ...ring(on ? alpha(c.accent, 0.7) : k.line2, on ? 1.5 : 1) }}>
                            <View style={{ width: 14, height: 14, borderRadius: 7, alignItems: "center", justifyContent: "center", ...ring(on ? c.accent : k.line, 1.5) }}>
                              {on ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} /> : null}
                            </View>
                            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: T.small, fontWeight: on ? "500" : "400", fontFamily: SANS }}>{l.label}</Text>
                            {l.current ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("this thread's model")}</Text> : null}
                          </View>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              </Section>

              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: k.line2 }}>
                <Icon name="Gauge" size={13} color={c.foregroundMuted} />
                <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{t("≈ {n} tokens to start", { n: tokenText(tokens) })}</Text>
                <View style={{ flex: 1 }} />
                <Button c={c} size="sm" variant="ghost" label={t("Cancel")} onPress={back} />
                <Button c={c} size="sm" variant="primary" icon="CornerUpRight" label={t("Hand off")} busy={starting} disabled={busy || !goal.trim()} onPress={() => void go()} />
              </View>
            </View>
          </Enter>
        ) : null}
      </View>
    </ScrollView>
  );
}

/** The first card of the new thread: where it came from and what it was told. */
export function HandoffCard({ item, theme, host }: PluginTimelineItemProps<z.output<typeof handoffCard>>) {
  const c = theme.colors;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const d = item.data;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false} glow={false}>
        <CardHeader
          c={c}
          icon="CornerUpRight"
          iconColor={c.accent}
          title={t("Handoff from {title}", { title: d.title ?? t("another thread") })}
          sub={d.done.length ? t("{n} done", { n: d.done.length }) : null}
          trailing={<Button c={c} size="xs" variant="ghost" label={t("Open the old one")} onPress={() => openAgent(d.fromId, host.id)} />}
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 6 }}>
          <Text style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
            <Text style={{ fontWeight: "600" }}>{t("Goal")}  </Text>
            {d.goal}
          </Text>
          {d.done.slice(0, 5).map((line, i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <View style={{ marginTop: 7, width: 4, height: 4, borderRadius: 2, backgroundColor: c.statusSuccess }} />
              <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{line}</Text>
            </View>
          ))}
          {d.next ? (
            <Text style={{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
              <Text style={{ fontWeight: "600" }}>{t("Next")}  </Text>
              {d.next}
            </Text>
          ) : null}
          {d.files.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, paddingTop: 2 }}>
              {d.files.slice(0, 8).map((f) => (
                <View key={f} style={{ height: 20, paddingHorizontal: 7, borderRadius: 6, justifyContent: "center", backgroundColor: k.well }}>
                  <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{f}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </Card>
    </View>
  );
}
