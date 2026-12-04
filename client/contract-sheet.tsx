/**
 * The contract sheet: where you agree the goal, the milestones and who does each, what "done"
 * means and how it is checked, the budget and the limits, before anything runs. Every line is
 * editable. "Confirm and start" writes `.faro/mission.md` and starts the lead; nothing runs before.
 *
 * It is a screen (`/contract`, Command Center, the Captain bar): on a wide window a centred sheet,
 * on a phone the whole screen.
 */
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { DONE_BY, DONE_BY_LABEL, budgetText, type DoneBy } from "../shared/contract";
import type { z } from "zod";
import { contractInput, draftContract, startContract } from "../shared/contract-rpc";
import { ByTag, LimitChip, ModelTag, OkBox, SectionLabel } from "./contract";
import { useT } from "./i18n";
import { MONO, R, SANS, T, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Card, Enter, IconButton, Kbd, PixelLoader, Segmented, Switch, ring, useEase } from "./ui";

type Draft = z.output<typeof contractInput>;
type Checker = { label: string; lane: string; vendor: string };

/** A line of text you edit in place: a quiet well that gains a ring when it has the cursor. */
function Field({ c, value, onChange, placeholder, size = 12.5, weight = "400", onConfirm, multiline = true, accessibilityLabel }: { c: Colors; value: string; onChange: (text: string) => void; placeholder?: string; size?: number; weight?: "400" | "500"; onConfirm?: () => void; multiline?: boolean; accessibilityLabel: string }) {
  const light = isLight(c.surface0);
  const [focus, setFocus] = useState(false);
  const ease = useEase("background-color, box-shadow", 140);
  return (
    <TextInput
      accessibilityLabel={accessibilityLabel}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c.foregroundMuted}
      multiline={multiline}
      blurOnSubmit={!multiline}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      onKeyPress={(e) => {
        const n = e.nativeEvent as unknown as { key?: string; ctrlKey?: boolean; metaKey?: boolean };
        if (n.key === "Enter" && (n.ctrlKey || n.metaKey) && onConfirm) onConfirm();
      }}
      style={[
        {
          flex: 1,
          minWidth: 0,
          color: c.foreground,
          fontSize: size,
          fontWeight: weight,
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

function Num({ c, n }: { c: Colors; n: number }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ width: 20, height: 20, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: k.well, ...ring(k.line2) }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: SANS }}>{n}</Text>
    </View>
  );
}

function AddLink({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={{ alignSelf: "flex-start" }}>
      {(s) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }}>
          <Icon name="Plus" size={12} color={(s as Hover).hovered ? c.foreground : c.accent} />
          <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** Ten ticks you tap, standing in for the prototype's slider. */
function Steps({ c, value, onChange, label }: { c: Colors; value: number; onChange: (n: number) => void; label: string }) {
  return (
    <View accessibilityRole="adjustable" accessibilityLabel={label} accessibilityValue={{ min: 1, max: 10, now: value }} style={{ flexDirection: "row", gap: 3 }}>
      {Array.from({ length: 10 }, (_, i) => (
        <Pressable key={i} accessibilityRole="button" accessibilityLabel={String(i + 1)} onPress={() => onChange(i + 1)} hitSlop={{ top: 8, bottom: 8 }} style={{ flex: 1 }}>
          <View style={{ height: 8, borderRadius: 4, backgroundColor: i < value ? c.accent : alpha(c.foreground, 0.12) }} />
        </Pressable>
      ))}
    </View>
  );
}

export function ContractScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const draftRpc = useRpc(draftContract);
  const startRpc = useRpc(startContract);
  const cwd = params.cwd ?? "";
  const workspaceId = params.workspaceId ?? "";
  const [goal, setGoal] = useState(params.prompt ?? "");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [checkers, setCheckers] = useState<Checker[]>([]);
  const [enforced, setEnforced] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef<string | null>(null);
  const alive = useRef(true);
  /** Only the newest draft request may fill the sheet; an older one can land after it. */
  const draftSeq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const make = async (prompt: string) => {
    if (prompt.trim().length < 3 || !cwd) return;
    const seq = ++draftSeq.current;
    setLoading(true);
    setError(null);
    try {
      const r = await draftRpc({ prompt: prompt.trim(), cwd, ...(params.captain === "1" ? { captain: true } : {}) });
      if (!alive.current || seq !== draftSeq.current) return;
      setDraft(r.contract as Draft);
      setCheckers(r.checkerOptions);
      setEnforced(r.enforced);
      setNote(r.message);
    } catch (e) {
      if (alive.current && seq === draftSeq.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current && seq === draftSeq.current) setLoading(false);
    }
  };
  // Opened with a prompt (the slash command, the Captain bar): draft it at once.
  useEffect(() => {
    const key = `${params.prompt ?? ""}|${params.n ?? ""}`;
    if (!params.prompt || asked.current === key) return;
    asked.current = key;
    setGoal(params.prompt);
    setDraft(null);
    void make(params.prompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.prompt, params.n, cwd]);

  const patch = (next: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...next } : d));
  const setMs = (i: number, text: string) => patch({ milestones: draft!.milestones.map((m, j) => (j === i ? { ...m, text } : m)) });
  const setDone = (i: number, p: Partial<Draft["doneWhen"][number]>) => patch({ doneWhen: draft!.doneWhen.map((d, j) => (j === i ? { ...d, ...p } : d)) as Draft["doneWhen"] });
  const cycleBy = (i: number) => {
    const cur = draft!.doneWhen[i]!.by;
    setDone(i, { by: DONE_BY[(DONE_BY.indexOf(cur) + 1) % DONE_BY.length]! as DoneBy });
  };
  const cycleChecker = () => {
    if (!draft || checkers.length < 2) return;
    const at = checkers.findIndex((x) => x.label === draft.checker);
    const next = checkers[(at + 1) % checkers.length]!;
    patch({ checker: next.label, checkerLane: next.lane });
  };

  const confirm = async () => {
    if (!draft || starting) return;
    const text = goal.trim() || draft.goal;
    const cleaned: Draft = { ...draft, goal: text, milestones: draft.milestones.filter((m) => m.text.trim()), doneWhen: draft.doneWhen.filter((d) => d.text.trim()) };
    if (!cleaned.milestones.length) {
      setError(t("A contract needs at least one milestone."));
      return;
    }
    if (!cwd || !workspaceId) {
      setError(t("Open the contract from a project, so Faro knows where it runs."));
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const r = await startRpc({ contract: cleaned, cwd, workspaceId });
      toast.show(r.message);
      navigation?.openAgent({ agentId: r.agentId });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };
  const cancel = () => {
    if (workspaceId && navigation) navigation.openWorkspace({ workspaceId });
  };

  const budget = draft?.budget ?? null;
  const n = budget ? (budget.kind === "usd" ? Math.max(1, Math.min(10, Math.round(budget.amount / 5))) : Math.max(1, Math.min(10, Math.round(budget.amount)))) : 0;
  const setBudgetKind = (kind: "tokens" | "usd") => patch({ budget: { kind, amount: kind === "usd" ? Math.max(1, n) * 5 : Math.max(1, n) } });
  const setBudgetN = (v: number) => patch({ budget: { kind: budget?.kind ?? "tokens", amount: budget?.kind === "usd" ? v * 5 : v } });
  const pad = layout.compact ? 16 : 28;
  const colBasis = layout.compact ? "100%" : 330;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", paddingHorizontal: pad, paddingVertical: pad }} keyboardShouldPersistTaps="handled">
      <View style={{ width: "100%", maxWidth: 780, gap: 12 }}>
        <Enter>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
            <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: alpha(c.accent, 0.14) }}>
              <Icon name="Handshake" size={19} color={c.accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 17, fontWeight: "600", letterSpacing: -0.3, fontFamily: SANS }}>{t("Mission contract")}</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: T.small, marginTop: 2, fontFamily: SANS }}>{t("Nothing runs until you confirm. Every line can be edited.")}</Text>
            </View>
            {workspaceId ? <IconButton c={c} icon="X" size={28} label={t("Close")} onPress={cancel} /> : null}
          </View>
        </Enter>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={{ width: 52, color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Goal")}</Text>
          <View style={{ flex: 1, minWidth: 0, borderRadius: 11, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: k.well, ...ring(k.line2) }}>
            <Field c={c} accessibilityLabel={t("Goal")} value={goal} onChange={setGoal} size={14} weight="500" placeholder={t("What should it get done?")} onConfirm={draft ? () => void confirm() : () => void make(goal)} />
          </View>
          {!draft && !loading ? <Button c={c} size="sm" variant="primary" label={t("Draft the contract")} disabled={goal.trim().length < 3 || !cwd} onPress={() => void make(goal)} /> : null}
        </View>

        {loading ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 28, justifyContent: "center" }}>
            <PixelLoader color={c.accent} size={3} />
            <Text style={{ color: c.foregroundMuted, fontSize: T.body, fontFamily: SANS }}>{t("A planner is reading the project and drafting the contract…")}</Text>
          </View>
        ) : null}

        {error ? <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: T.small, fontFamily: SANS }}>{error}</Text> : null}
        {!cwd && !loading ? <Text style={{ color: c.statusWarning, fontSize: T.small, fontFamily: SANS }}>{t("Open the contract from a project, so Faro knows where it runs.")}</Text> : null}

        {draft ? (
          <Enter>
            <View style={{ gap: 12 }}>
              {note ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, marginLeft: 62, fontFamily: SANS }}>{note}</Text> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginLeft: layout.compact ? 0 : 62 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 10, borderRadius: 999, backgroundColor: k.well, ...ring(k.line2) }}>
                  <Icon name={draft.captain ? "Compass" : "Crown"} size={13} color={draft.captain ? c.accent : c.foregroundMuted} />
                  <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Lead")}</Text>
                  <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{draft.captain ? t("Captain") : draft.lead || t("The lead agent")}</Text>
                </View>
                {draft.checker ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={t("Checked by {who}. Tap to change.", { who: draft.checker })} disabled={checkers.length < 2} onPress={cycleChecker}>
                    {(s) => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 10, borderRadius: 999, backgroundColor: (s as Hover).hovered && checkers.length > 1 ? k.hover : k.well, ...ring(k.line2) }}>
                        <ModelTag c={c} label={draft.checker!} />
                        <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Checked by")}</Text>
                        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{draft.checker}</Text>
                        <Text style={{ color: accentInk(c), fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{t("another vendor")}</Text>
                        {checkers.length > 1 ? <Icon name="ChevronsUpDown" size={11} color={c.foregroundMuted} /> : null}
                      </View>
                    )}
                  </Pressable>
                ) : (
                  <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("No model from another vendor is available to check it.")}</Text>
                )}
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                <Card c={c} glow={false} style={{ flexGrow: 1, flexBasis: colBasis, minWidth: 0, padding: 12 }}>
                  <SectionLabel c={c} icon="Route" trailing={<Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("{n} milestones", { n: draft.milestones.length })}</Text>}>{t("Approach")}</SectionLabel>
                  <View style={{ gap: 4 }}>
                    {draft.milestones.map((m, i) => (
                      <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 3 }}>
                        <Num c={c} n={i + 1} />
                        <Field c={c} accessibilityLabel={t("Milestone {n}", { n: i + 1 })} value={m.text} onChange={(x) => setMs(i, x)} onConfirm={() => void confirm()} />
                        {m.owner ? (
                          <View accessibilityLabel={m.owner} style={{ paddingTop: 3 }}>
                            <ModelTag c={c} label={m.owner} />
                          </View>
                        ) : null}
                        {draft.milestones.length > 1 ? <IconButton c={c} icon="X" size={22} label={t("Remove milestone {n}", { n: i + 1 })} onPress={() => patch({ milestones: draft.milestones.filter((_, j) => j !== i).map((x) => ({ ...x, needs: x.needs.filter((d) => d !== i).map((d) => (d > i ? d - 1 : d)) })) })} /> : null}
                      </View>
                    ))}
                  </View>
                  {draft.milestones.length < 8 ? <AddLink c={c} label={t("Add a milestone")} onPress={() => patch({ milestones: [...draft.milestones, { text: "", owner: draft.lead, needs: [], files: [], minutes: null }] })} /> : null}
                </Card>

                <Card c={c} glow={false} style={{ flexGrow: 1, flexBasis: colBasis, minWidth: 0, padding: 12 }}>
                  <SectionLabel c={c} icon="Target">{t("Done when")}</SectionLabel>
                  <View style={{ gap: 4 }}>
                    {draft.doneWhen.map((d, i) => (
                      <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 3 }}>
                        <OkBox c={c} state="" />
                        <Field c={c} accessibilityLabel={t("Done when {n}", { n: i + 1 })} value={d.text} onChange={(x) => setDone(i, { text: x })} onConfirm={() => void confirm()} />
                        <Pressable accessibilityRole="button" accessibilityLabel={t("Checked by: {how}. Tap to change.", { how: t(DONE_BY_LABEL[d.by]) })} onPress={() => cycleBy(i)}>
                          <ByTag c={c} by={d.by} />
                        </Pressable>
                        <IconButton c={c} icon="X" size={22} label={t("Remove")} onPress={() => patch({ doneWhen: draft.doneWhen.filter((_, j) => j !== i) })} />
                      </View>
                    ))}
                  </View>
                  {draft.doneWhen.length < 8 ? <AddLink c={c} label={t("Add")} onPress={() => patch({ doneWhen: [...draft.doneWhen, { text: "", by: draft.checker ? "checker" : "you" }] })} /> : null}
                </Card>

                <Card c={c} glow={false} style={{ flexGrow: 1, flexBasis: colBasis, minWidth: 0, padding: 12 }}>
                  <SectionLabel c={c} icon="Coins" trailing={<Segmented c={c} stretch={false} label={t("Budget in")} value={budget?.kind ?? "tokens"} options={[{ key: "tokens" as const, label: t("Tokens") }, { key: "usd" as const, label: t("Money") }]} onChange={setBudgetKind} />}>{t("Budget")}</SectionLabel>
                  {budget ? (
                    <View style={{ gap: 8, paddingTop: 2 }}>
                      <Text style={{ color: c.foreground, fontSize: 20, fontWeight: "600", letterSpacing: -0.3, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{budgetText(budget)}</Text>
                      <Steps c={c} value={n} onChange={setBudgetN} label={t("Budget")} />
                      <View style={{ flexDirection: "row", gap: 14 }}>
                        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Asks at 80%")}</Text>
                        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Stops at 100%")}</Text>
                      </View>
                      <AddLink c={c} label={t("No budget")} onPress={() => patch({ budget: null })} />
                    </View>
                  ) : (
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("No budget: it runs until it is done.")}</Text>
                      <AddLink c={c} label={t("Set a budget")} onPress={() => setBudgetN(3)} />
                    </View>
                  )}
                </Card>

                <Card c={c} glow={false} style={{ flexGrow: 1, flexBasis: colBasis, minWidth: 0, padding: 12 }}>
                  <SectionLabel c={c} icon="Lock" trailing={<Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("tap one to lift it")}</Text>}>{t("Limits")}</SectionLabel>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {draft.limits.map((l, i) => (
                      <LimitChip key={`${i}:${l.text}`} c={c} limit={{ ...l, on: l.on !== false, kind: l.kind }} onPress={() => patch({ limits: draft.limits.map((x, j) => (j === i ? { ...x, on: !(x.on !== false) } : x)) })} />
                    ))}
                  </View>
                  {!enforced ? (
                    <Text style={{ color: c.statusWarning, fontSize: T.micro, lineHeight: 16, marginTop: 8, fontFamily: SANS }}>{t("Limits are checked after each step, not enforced: new agents run without permission prompts.")}</Text>
                  ) : null}
                </Card>
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {(
                  [
                    ["checkEach", t("Check each milestone"), draft.checker ? t("{who} reads the diff against this contract", { who: draft.checker }) : t("Needs a checker from another vendor"), !!draft.checker],
                    ["stopOnDrift", t("Stop if it drifts"), t("Off the plan or past a limit, it pauses and asks"), true],
                    ["commitEach", t("Commit at each milestone"), t("So the work can be split into PRs later. Never pushes."), true],
                  ] as const
                ).map(([key, title, sub, enabled]) => (
                  <View key={key} style={{ flexGrow: 1, flexBasis: layout.compact ? "100%" : 220, flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 10, borderRadius: R.control, ...ring(k.line2) }}>
                    <Switch c={c} label={title} disabled={!enabled} value={!!draft[key] && enabled} onChange={(v) => patch({ [key]: v } as Partial<Draft>)} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{title}</Text>
                      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{sub}</Text>
                    </View>
                  </View>
                ))}
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: k.line2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}>
                  <Icon name="FileText" size={13} color={c.foregroundMuted} />
                  <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: MONO }}>.faro/mission.md</Text>
                </View>
                <View style={{ flex: 1 }} />
                <Button c={c} size="sm" variant="ghost" label={t("Cancel")} onPress={cancel} />
                <Button c={c} size="sm" variant="primary" icon="Play" label={t("Confirm and start")} busy={starting} onPress={() => void confirm()} />
                {Platform.OS === "web" && !layout.compact ? <Kbd c={c}>Ctrl ↵</Kbd> : null}
              </View>
            </View>
          </Enter>
        ) : null}
      </View>
    </ScrollView>
  );
}

