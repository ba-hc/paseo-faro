/**
 * Questions that don't block: a card in the chat with up to five questions of four kinds (pick one,
 * pick any, put in order, edit a draft), the same questions as a paged mini card pinned by the
 * composer, and the small tag a thread wears in the sidebar while it asks.
 *
 * Each question has a default, so the agent keeps working; "Defaults in 1:52" counts down to the
 * moment they stand, and "Keep the defaults" takes them now. A taste call has no default: it
 * says "Your call", each option argues its case, and the agent's lean stays hidden until you ask.
 */
import { useAgent, useComposer, useRpc, type PluginComposerItemProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Action, Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { z } from "zod";
import { ASK_DECIDED_META, ASK_META, ASK_TIMER_META, changed, openCount, changedCount, clock, readSet, readTimer, secondsLeft, tasteOpen, toggle, reorder, valueOf, type SoftQuestion, type SoftSet, type SoftValue } from "../shared/contract-ask";
import { askAction, type askCard } from "../shared/contract-rpc";
import { useT } from "./i18n";
import { useSelf } from "./self";
import { SANS, T, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Card, CardFoot, CardHeader, IconButton, Resolved, Tag, ring, useEase, useNow } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The agent's current set of questions, its clock and how a taste call was decided; live from metadata. */
export function useSoftSet(agentId: string) {
  const raw = useAgent(agentId, (a) => ({ s: (a.metadata as Record<string, unknown>)[ASK_META] ?? null, t: (a.metadata as Record<string, unknown>)[ASK_TIMER_META] ?? null, d: (a.metadata as Record<string, unknown>)[ASK_DECIDED_META] ?? null }), same);
  const meta = { [ASK_META]: raw?.s, [ASK_TIMER_META]: raw?.t } as Record<string, unknown>;
  const decided = raw?.d && typeof raw.d === "object" ? (raw.d as { at?: unknown; before?: unknown }) : null;
  return { set: readSet(meta), timer: readTimer(meta), decided: decided && typeof decided.at === "string" ? { at: decided.at, before: decided.before !== false } : null };
}

/** How many questions an agent has open without waiting: for the sidebar's tag. */
export const openQuestions = openCount;

// ── One question ──────────────────────────────────────────────────────────────────────────────

function Radio({ c, on }: { c: Colors; on: boolean }) {
  return (
    <View style={{ width: 14, height: 14, marginTop: 2, borderRadius: 7, alignItems: "center", justifyContent: "center", ...ring(on ? c.accent : alpha(c.foreground, 0.3), 1.5) }}>
      {on ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} /> : null}
    </View>
  );
}

function CheckBox({ c, on }: { c: Colors; on: boolean }) {
  return (
    <View style={{ width: 16, height: 16, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.accent : "transparent", ...(on ? null : ring(alpha(c.foreground, 0.3), 1.5)) }}>
      {on ? <Icon name="Check" size={10} color={c.accentForeground} /> : null}
    </View>
  );
}

const KIND_LABEL = { one: "Pick one", many: "Pick any", rank: "Order them", draft: "Edit in place" } as const;

function Option({ c, selected, locked, onPress, children, multi }: { c: Colors; selected: boolean; locked: boolean; onPress: () => void; children: ReactNode; multi?: boolean }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, box-shadow, transform", 150);
  return (
    <Pressable accessibilityRole={multi ? "checkbox" : "radio"} accessibilityState={{ checked: selected, disabled: locked }} aria-checked={selected} aria-disabled={locked} disabled={locked} onPress={onPress}>
      {(s) => {
        const hovered = !!(s as Hover).hovered && !locked;
        return (
          <View style={[{ flexDirection: "row", alignItems: multi ? "center" : "flex-start", gap: 8, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 10, backgroundColor: selected ? alpha(c.accent, 0.1) : hovered ? k.hover : "transparent", opacity: locked && !selected ? 0.55 : 1, transform: [{ scale: (s as Hover).pressed && !locked ? 0.985 : 1 }], ...ring(selected ? c.accent : hovered ? alpha(c.foreground, 0.24) : k.line, selected ? 1.5 : 1) } as never, ease]}>
            {children}
          </View>
        );
      }}
    </Pressable>
  );
}

/**
 * One question. `val` is what stands now (your answer, else the default). A draft is typed in
 * place; an order moves with the arrows; a taste call shows each option's cost and keeps the
 * agent's lean behind "What would you pick?".
 */
function Block({ c, n, q, val, mine, locked, mini, onChange, why, onWhy, revealed, onReveal }: { c: Colors; n: number; q: SoftQuestion; val: SoftValue; mine: boolean; locked: boolean; mini?: boolean; onChange: (v: SoftValue) => void; why: boolean; onWhy: () => void; revealed: boolean; onReveal: () => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const opts = q.opts ?? [];
  const lean = q.lean;
  return (
    <View style={{ paddingTop: n === 1 ? 2 : 10, paddingBottom: 12, borderTopWidth: n === 1 ? 0 : 1, borderTopColor: k.line2, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}>
        <View style={{ width: 20, height: 20, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: mine ? c.accent : k.well, ...(mine ? null : ring(k.line2)) }}>
          <Text style={{ color: mine ? c.accentForeground : c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: SANS }}>{n}</Text>
        </View>
        <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: T.body, fontWeight: "500", fontFamily: SANS }}>{q.h}</Text>
        {q.taste ? <Tag c={c} tone={c.accent} icon="Scale" label={t("Your call")} /> : <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t(KIND_LABEL[q.k])}</Text>}
        <View style={{ flex: 1 }} />
        {q.why ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: why }} aria-expanded={why} accessibilityLabel={t("Why I'm asking")} hitSlop={6} onPress={onWhy}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="Info" size={13} color={why ? c.accent : c.foregroundMuted} />
              {mini ? null : <Text style={{ color: why ? c.accent : c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("Why I'm asking")}</Text>}
            </View>
          </Pressable>
        ) : null}
      </View>
      {why && q.why ? (
        <View style={{ flexDirection: "row", gap: 7, padding: 9, borderRadius: 10, backgroundColor: alpha(c.accent, 0.1) }}>
          <Icon name="Lightbulb" size={14} color={c.accent} />
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 18, fontFamily: SANS }}>{q.why}</Text>
        </View>
      ) : null}
      {q.k === "one" ? (
        <View style={{ gap: 6 }}>
          {opts.map((o, j) => (
            <Option key={j} c={c} selected={val === j} locked={locked} onPress={() => onChange(j)}>
              <Radio c={c} on={val === j} />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{o.name}</Text>
                  {!q.taste && q.def === j ? <Tag c={c} tone={c.accent} label={t("Default")} /> : null}
                  {q.taste && revealed && lean?.index === j ? <Tag c={c} icon="Sparkles" label={t("its pick")} /> : null}
                </View>
                {o.detail && !mini ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{o.detail}</Text> : null}
                {q.taste && o.but ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{o.but}</Text> : null}
              </View>
            </Option>
          ))}
        </View>
      ) : null}
      {q.k === "many" ? (
        <View style={{ gap: 6 }}>
          {opts.map((o, j) => {
            const on = Array.isArray(val) && val.includes(j);
            return (
              <Option key={j} c={c} multi selected={on} locked={locked} onPress={() => onChange(toggle(Array.isArray(val) ? val : [], j))}>
                <CheckBox c={c} on={on} />
                <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{o.name}</Text>
              </Option>
            );
          })}
        </View>
      ) : null}
      {q.k === "rank" && Array.isArray(val) ? (
        <View style={{ gap: 4 }}>
          {val.map((j, p) => (
            <View key={j} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingLeft: 10, paddingRight: 4, borderRadius: 9, backgroundColor: k.raised, ...ring(k.line2) }}>
              <Text style={{ width: 18, color: c.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "center", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{p + 1}</Text>
              <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{opts[j]?.name}</Text>
              {p < 3 && opts.length > 3 && !mini ? <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontFamily: SANS }}>{t("above the fold")}</Text> : null}
              <IconButton c={c} icon="ChevronUp" size={24} label={t("Move up")} disabled={locked || p === 0} onPress={() => onChange(reorder(val, p, p - 1))} />
              <IconButton c={c} icon="ChevronDown" size={24} label={t("Move down")} disabled={locked || p === val.length - 1} onPress={() => onChange(reorder(val, p, p + 1))} />
            </View>
          ))}
        </View>
      ) : null}
      {q.k === "draft" ? <Draft c={c} q={q} val={typeof val === "string" ? val : null} mine={mine} locked={locked} onChange={onChange} /> : null}
      {q.taste && lean ? (
        revealed ? (
          <View style={{ flexDirection: "row", gap: 7, padding: 9, borderRadius: 10, backgroundColor: k.well }}>
            <Icon name="Sparkles" size={14} color={c.foregroundMuted} />
            <Text style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 18, fontFamily: SANS }}>
              {t("I'd pick {option}.", { option: opts[lean.index]?.name ?? "" })} {lean.why ?? ""} <Text style={{ fontWeight: "600" }}>{t("It's a taste call, so yours wins.")}</Text>
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <Icon name="Scale" size={13} color={c.foregroundMuted} />
            <Text style={{ flex: 1, flexBasis: 200, color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{t("No default here. Each option argues its case; its pick stays hidden until you ask, so it can't anchor yours.")}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t("What would you pick?")} hitSlop={6} onPress={onReveal}>
              <Text style={{ color: accentInk(c), fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{t("What would you pick?")}</Text>
            </Pressable>
          </View>
        )
      ) : null}
    </View>
  );
}

/** A draft you edit where it stands: a quiet well, "Edited · Reset" once it differs. */
function Draft({ c, q, val, mine, locked, onChange }: { c: Colors; q: SoftQuestion; val: string | null; mine: boolean; locked: boolean; onChange: (v: SoftValue) => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const [focus, setFocus] = useState(false);
  const shown = val ?? (typeof q.def === "string" ? q.def : "");
  return (
    <View style={{ gap: 4 }}>
      <TextInput
        accessibilityLabel={q.h}
        value={shown}
        editable={!locked}
        multiline
        onChangeText={(x) => onChange(x)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={{ color: c.foreground, fontSize: 15, fontWeight: "500", lineHeight: 21, fontFamily: SANS, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10, borderWidth: 0, outlineWidth: 0, backgroundColor: k.well, ...(focus ? ring(c.accent, 1.5) : mine ? { borderLeftWidth: 2, borderLeftColor: c.accent } : ring(k.line2)) } as never}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Icon name="Pencil" size={12} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{mine ? t("Edited") : t("Tap to edit")}</Text>
        {mine ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("Reset")} hitSlop={6} disabled={locked} onPress={() => onChange(null)}>
            <Text style={{ color: accentInk(c), fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>· {t("Reset")}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

// ── The set ───────────────────────────────────────────────────────────────────────────────────

function Countdown({ c, until }: { c: Colors; until: string }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const now = useNow(1000);
  const left = secondsLeft(until, now) ?? 0;
  return (
    <View accessibilityLabel={t("Defaults in {time}", { time: clock(left) })} style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 22, paddingHorizontal: 8, borderRadius: 11, backgroundColor: k.well, ...ring(k.line2) }}>
      <Icon name="Timer" size={12} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Defaults in")}</Text>
      <Text style={{ color: c.foreground, fontSize: T.micro, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{clock(left)}</Text>
    </View>
  );
}

/**
 * The questions with their answers, shared by the chat card and the pinned mini card. Your edits
 * are kept on the agent as you make them (so both views agree) and sent with "Send answers".
 */
function Questions({ c, agentId, set, mini, page, stopNote }: { c: Colors; agentId: string; set: SoftSet; mini?: boolean; page?: number; stopNote: string }) {
  const t = useT();
  const toast = useToast();
  const act = useRpc(askAction);
  const [vals, setVals] = useState<SoftValue[]>(set.vals);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Which question the local edits belong to: a new set must not inherit the old set's answers. */
  const lastAt = useRef(set.at);
  /** Which edit's save is the latest: an older save landing late must not mark a newer edit saved. */
  const editSeq = useRef(0);
  const [why, setWhy] = useState<number | null>(null);
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState<"send" | "defaults" | null>(null);
  useEffect(() => {
    if (lastAt.current !== set.at) {
      lastAt.current = set.at;
      editSeq.current++;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      dirty.current = false;
      setWhy(null);
      setRevealed({});
    }
    if (!dirty.current) setVals(set.vals);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(set.vals), set.at]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const mirror: SoftSet = { ...set, vals };
  const edit = (i: number, v: SoftValue) => {
    const next = vals.map((x, j) => (j === i ? v : x));
    const seq = ++editSeq.current;
    setVals(next);
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    // Choices save at once; a draft waits for a pause in the typing.
    timer.current = setTimeout(
      () => {
        timer.current = null;
        void act({ agentId, at: set.at, action: "save", vals: next })
          .catch(() => undefined)
          .finally(() => {
            if (editSeq.current === seq) dirty.current = false;
          });
      },
      set.qs[i]?.k === "draft" ? 600 : 80,
    );
  };
  const run = async (key: "send" | "defaults") => {
    if (busy) return;
    setBusy(key);
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    editSeq.current++;
    try {
      const before = !Object.values(revealed).some(Boolean);
      const r = await act({ agentId, at: set.at, action: key === "send" ? "answer" : "defaults", ...(key === "send" ? { vals, before } : {}) });
      dirty.current = false;
      if (r.ok) toast.show(r.message);
      else toast.error(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const open = tasteOpen(mirror);
  const shown = mini ? [Math.min(page ?? 0, set.qs.length - 1)] : set.qs.map((_, i) => i);
  const ch = changedCount(mirror);
  return (
    <>
      <View style={{ paddingHorizontal: 14 }}>
        {shown.map((i) => (
          <Block key={i} c={c} n={i + 1} q={set.qs[i]!} val={valueOf(mirror, i)} mine={changed(mirror, i)} locked={busy !== null} mini={mini} onChange={(v) => edit(i, v)} why={why === i} onWhy={() => setWhy(why === i ? null : i)} revealed={!!revealed[i]} onReveal={() => setRevealed((r) => ({ ...r, [i]: true }))} />
        ))}
      </View>
      <CardFoot c={c}>
        <Button c={c} size="sm" variant="primary" label={t("Send answers")} busy={busy === "send"} disabled={busy === "defaults"} onPress={() => void run("send")} />
        {set.waits ? null : <Button c={c} size="sm" variant="ghost" label={open.length ? t("Keep the other defaults") : t("Keep the defaults")} busy={busy === "defaults"} disabled={busy === "send"} onPress={() => void run("defaults")} />}
        <View style={{ flex: 1 }} />
        {ch ? <Tag c={c} label={t("{n} changed", { n: ch })} /> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}>
          <Icon name="Hand" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{stopNote}</Text>
        </View>
      </CardFoot>
    </>
  );
}

function Header({ c, set, until, mini, page, onPage }: { c: Colors; set: SoftSet; until: string | null; mini?: boolean; page?: number; onPage?: (n: number) => void }) {
  const t = useT();
  const n = set.qs.length;
  const p = Math.min(page ?? 0, n - 1);
  return (
    <CardHeader
      c={c}
      icon="MessageCircleQuestion"
      iconColor={c.accent}
      title={mini ? t("Question {n} of {total}", { n: p + 1, total: n }) : n === 1 ? t("1 question") : t("{n} questions", { n })}
      sub={mini ? undefined : set.waits ? t("It waits for your answers") : t("It keeps working with the defaults")}
      trailing={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {until && !set.waits ? <Countdown c={c} until={until} /> : null}
          {mini && onPage ? (
            <>
              <IconButton c={c} icon="ChevronLeft" size={26} label={t("Previous question")} disabled={p === 0} onPress={() => onPage(p - 1)} />
              <IconButton c={c} icon="ChevronRight" size={26} label={t("Next question")} disabled={p >= n - 1} onPress={() => onPage(p + 1)} />
            </>
          ) : null}
        </View>
      }
    />
  );
}

/** What an answered or defaulted set says in one line: "Clinical · 3 sections · new order". */
function summary(t: ReturnType<typeof useT>, set: SoftSet): string {
  return set.qs
    .map((q, i) => {
      const v = valueOf(set, i);
      if (q.k === "one") return typeof v === "number" ? (q.opts?.[v]?.name ?? "") : t("no answer");
      if (q.k === "many") return Array.isArray(v) ? t("{n} chosen", { n: v.length }) : "";
      if (q.k === "rank") return changed(set, i) ? t("new order") : t("order kept");
      return changed(set, i) ? t("edited") : t("kept");
    })
    .filter(Boolean)
    .join(" · ");
}

/** The questions in the chat. Open: answerable here; closed: one line, with "Change answers". */
export function AskCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof askCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const act = useRpc(askAction);
  const { set, timer, decided } = useSoftSet(agentId);
  // An older set stays as one quiet line: only the agent's current set is live.
  if (!set || set.at !== item.data.at) {
    return (
      <View style={[COLUMN, { paddingVertical: 2 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4, opacity: 0.7 }}>
          <Icon name="MessageCircleQuestion" size={12} color={c.foregroundMuted} />
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Questions · answered")}</Text>
        </View>
      </View>
    );
  }
  const stopNote = t("It stops only before push, delete or migrate");
  if (set.st !== "open") {
    const wasTaste = set.qs.some((q) => q.taste);
    return (
      <View style={[COLUMN, { paddingVertical: 4, gap: 4 }]}>
        <Resolved
          c={c}
          icon={set.st === "ans" ? "CircleCheck" : "Timer"}
          label={set.st === "ans" ? t("You answered") : t("It went with the defaults")}
          detail={summary(t, set)}
          onPress={() =>
            void act({ agentId, at: set.at, action: "reopen" })
              .then((r) => toast.show(r.message))
              .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
          }
          accessibilityLabel={t("Change answers")}
        />
        {wasTaste && decided && decided.at === set.at ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, paddingLeft: 12, fontFamily: SANS }}>{decided.before ? t("You decided before seeing its pick.") : t("You decided after seeing its pick.")}</Text>
        ) : null}
      </View>
    );
  }
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false}>
        <Header c={c} set={set} until={timer?.until ?? set.until} />
        <Questions c={c} agentId={agentId} set={set} stopNote={stopNote} />
      </Card>
    </View>
  );
}

// ── Pinned by the composer ────────────────────────────────────────────────────────────────────

/**
 * A button in the composer while an agent has questions open: "2 questions · default in 1:52".
 * It opens the same questions as a paged mini card, so you can keep typing while it stays in reach.
 */
export function AskDock({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const self = useSelf();
  const t = useT();
  const c = theme.colors;
  const set = composer.context === "agent" ? readSet(composer.agent.metadata as Record<string, unknown>) : null;
  const timer = composer.context === "agent" ? readTimer(composer.agent.metadata as Record<string, unknown>) : null;
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const now = useNow(1000, !!(set && set.st === "open" && (timer?.until ?? set.until)));
  if (!set || set.st !== "open" || !self) return null;
  const left = secondsLeft(timer?.until ?? set.until, now);
  const n = set.qs.length;
  const title = [n === 1 ? t("1 question") : t("{n} questions", { n }), left !== null && !set.waits ? t("default in {time}", { time: clock(left) }) : null].filter(Boolean).join(" · ");
  return (
    <>
      <Action title={title} icon="MessageCircleQuestion" onPress={() => setOpen(true)} />
      <Modal title={t("Questions")} open={open} onOpenChange={setOpen}>
        <Modal.Content contentContainerStyle={{ padding: 8, gap: 0 }}>
          <Card c={c} padded={false}>
            <Header c={c} set={set} until={timer?.until ?? set.until} mini page={page} onPage={setPage} />
            <Questions c={c} agentId={self.agentId} set={set} mini page={page} stopNote={t("It stops only before push, delete or migrate")} />
          </Card>
        </Modal.Content>
      </Modal>
    </>
  );
}

// ── The sidebar's tag ─────────────────────────────────────────────────────────────────────────

/**
 * "2" with a speech bubble: this thread asks, and goes on with the defaults meanwhile. For a row
 * in the sidebar (and Mission); renders nothing while no question is open.
 */
export function SoftTag({ c, metadata }: { c: Colors; metadata: Readonly<Record<string, unknown>> | null | undefined }) {
  const n = openQuestions(metadata);
  if (!n) return null;
  return <SoftBadge c={c} n={n} waits={!!readSet(metadata)?.waits} />;
}

/** The tag itself, for a row that already read the count (the sidebar keeps it in its row state). */
export function SoftBadge({ c, n, waits }: { c: Colors; n: number; waits: boolean }) {
  const t = useT();
  if (!n) return null;
  const label = waits ? t("{n} questions · waiting for you", { n }) : t("{n} questions · going with the defaults", { n });
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 2, height: 16, paddingLeft: 4, paddingRight: 5, borderRadius: 5, backgroundColor: alpha(c.accent, 0.14) }}>
      <Icon name="MessageCircleQuestion" size={11} color={c.accent} />
      <Text style={{ color: accentInk(c), fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{n}</Text>
    </View>
  );
}

