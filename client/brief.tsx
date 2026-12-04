/**
 * The Captain's brief and its one-line orders (4.5, 4.8), inside the Captain's card.
 *
 * The brief is what waits on you, typed: Block (it failed, stopped, or went off the plan), Approval
 * (a permission or a plan) and Decision (a question), most blocking first, five at a time. Each
 * line has the thread's name, what it asks in a few words and one button; the button opens the
 * very same answer card as the grid and the sidebar (nothing is answered from here that a card
 * wouldn't answer). Resting on a line lights its card in the grid. A taste call says "Your call"
 * and is never settled for you.
 *
 * Orders: the Captain's box understands "merge #15" (merges it now when it is ready, otherwise
 * when it turns green), "wait till Monday" (holds a thread in the inbox) and "approve" (allows the
 * first permission that isn't destructive); suggestions narrow as you type, Tab takes one, Enter
 * runs what is in the box. Anything else goes to the Captain as it always did, and a line that
 * reads like a standing rule offers to become a CREW.md rule (you review it first).
 */
import { useAgent, useAgents, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { answerWait, snoozeAgent } from "../shared/contracts";
import { readDrift } from "../shared/contract";
import { BRIEF_SHOWN, briefButton, briefCounts, briefKind, briefSummary, briefWhat, looksLikeRule, parseOrder, suggestions, type BriefKind, type NeedType, type Order, type OrderCtx, type Piece, type PrTone, type Suggestion } from "../shared/mission";
import { readRecap, isTaste } from "../shared/recap";
import { mergePrHeld, careAction } from "../shared/review-contracts";
import { readFailed, readSnooze, readWaiting } from "../shared/waiting";
import { isSettled, itemType } from "./attention";
import { useLang, useT, type Translate } from "./i18n";
import { needTypeOf, needsOrder } from "./mission-state";
import type { CardPr } from "./mission-data";
import { Chevron, Collapse } from "./motion";
import { popSurface } from "./popover";
import { MONO, R, SANS, agentBucket, alpha, isCaptain, isLight, isListed, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Enter, edge, useEase } from "./ui";

const WEB = Platform.OS === "web";

const KIND_ICON: Record<BriefKind, string> = { block: "Ban", approval: "BadgeCheck", decision: "Signpost" };
const KIND_LABEL: Record<BriefKind, string> = { block: "Block", approval: "Approval", decision: "Decision" };

// ── The brief ─────────────────────────────────────────────────────────────────────────────────

/** A sentence made of Faro's words, code and the agent's own text, in one wrapped line of text. */
function Sentence({ c, title, pieces, lines }: { c: Colors; title: string; pieces: readonly Piece[]; lines: number }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  return (
    <Text numberOfLines={lines} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
      <Text style={{ color: c.foreground, fontWeight: "600" }}>{title}</Text>
      {pieces.map((p, i) =>
        p.t === "say" ? (
          <Text key={i}>{` ${t(p.label.text, p.label.vars)}`}</Text>
        ) : p.t === "code" ? (
          <Text key={i} style={{ fontFamily: MONO, fontSize: 11.5, color: c.foreground, backgroundColor: k.well, borderRadius: 4 }}>
            {` ${p.text} `}
          </Text>
        ) : (
          <Text key={i}>{` ${p.text}`}</Text>
        ),
      )}
    </Text>
  );
}

function BriefRow({ agentRef, c, first, compact, onHover, onOpenCard }: { agentRef: AgentRef; c: Colors; first: boolean; compact: boolean; onHover: (id: string | null) => void; onOpenCard: (ref: AgentRef, anchor: RefObject<unknown>) => void }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const anchor = useRef<View>(null);
  const ease = useEase("background-color", 120);
  const [hover, setHover] = useState(false);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const waiting = readWaiting(agent.metadata);
  const type: NeedType = needTypeOf(agent);
  const kind = briefKind(type);
  const recap = readRecap(agent.metadata);
  const taste = isTaste(recap);
  const drift = readDrift(agent.metadata);
  const pieces = briefWhat({
    type,
    failed: readFailed(agent.metadata)?.message ?? null,
    command: waiting?.command ?? null,
    file: waiting?.file ?? null,
    question: recap?.question ?? null,
    gist: recap?.gist ?? null,
    drift: drift?.state === "open" ? drift.did : null,
  });
  const title = agent.title?.trim() || t("Untitled");
  const tone = kind === "block" ? c.statusWarning : c.foregroundMuted;
  const label = t(briefButton(type, taste));
  return (
    <Pressable
      accessible={false}
      onHoverIn={() => {
        setHover(true);
        onHover(agent.id);
      }}
      onHoverOut={() => {
        setHover(false);
        onHover(null);
      }}
      style={[{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36, paddingVertical: 4, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: R.control, backgroundColor: hover ? k.hover : "transparent" }, ease]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, width: compact ? 18 : 92 }} accessibilityLabel={t(KIND_LABEL[kind])}>
        <Icon name={KIND_ICON[kind]} size={13} color={tone} />
        {compact ? null : (
          <Text numberOfLines={1} style={{ color: tone, fontSize: 12, fontWeight: kind === "block" ? "600" : "500", fontFamily: SANS }}>
            {t(KIND_LABEL[kind])}
          </Text>
        )}
      </View>
      <Sentence c={c} title={title} pieces={pieces} lines={compact ? 2 : 1} />
      <View ref={anchor}>
        <Button c={c} size="xs" variant={first ? "primary" : "secondary"} label={label} accessibilityLabel={`${label}: ${title}`} onPress={() => onOpenCard(agentRef, anchor)} />
      </View>
    </Pressable>
  );
}

/** What the brief can say without being mounted per row: the sorted threads that need you, and how they split. */
export function useBriefList(skip: ReadonlySet<string>): { refs: readonly AgentRef[]; counts: Record<BriefKind, number> } {
  const refs = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs" && !skip.has(a.id) && !readSnooze(a.metadata) && !isSettled(a), orderBy: needsOrder });
  const groups = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs" && !skip.has(a.id) && !readSnooze(a.metadata) && !isSettled(a), groupBy: (a) => briefKind(needTypeOf(a)) });
  const counts = briefCounts(groups.flatMap((g) => Array.from({ length: g.items.length }, () => g.key as BriefKind)));
  return { refs, counts };
}

/** A pill with an icon, a label and a count, for "Resolved without you" and CREW.md in the brief's head. */
function HeadChip({ c, icon, tone, label, count, onPress, anchorRef, accessibilityLabel }: { c: Colors; icon: string; tone?: string; label: string; count: number | null; onPress: () => void; anchorRef?: RefObject<View | null>; accessibilityLabel: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color", 120);
  return (
    <Pressable ref={anchorRef as never} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={(s) => [{ flexDirection: "row", alignItems: "center", gap: 6, height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: (s as Hover).hovered ? k.hover : k.well, ...edge(`inset 0 0 0 1px ${k.line2}`) } as ViewStyle, ease]}>
      <Icon name={icon} size={13} color={tone ?? c.foregroundMuted} />
      <Text style={{ color: c.foreground, fontSize: 12, fontFamily: SANS }}>{label}</Text>
      {count !== null ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text> : null}
    </Pressable>
  );
}

export function BriefSection({
  c,
  compact,
  open,
  onToggle,
  skip,
  resolved,
  crew,
  onHover,
  onOpenCard,
  onResolved,
  onCrew,
  resolvedRef,
  crewRef,
}: {
  c: Colors;
  compact: boolean;
  open: boolean;
  onToggle: () => void;
  /** Threads hidden for now (just answered, archived): they are not on the brief. */
  skip: ReadonlySet<string>;
  resolved: number;
  crew: number | null;
  onHover: (id: string | null) => void;
  onOpenCard: (ref: AgentRef, anchor: RefObject<unknown>) => void;
  onResolved: () => void;
  onCrew: () => void;
  resolvedRef: RefObject<View | null>;
  crewRef: RefObject<View | null>;
}) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const { refs, counts } = useBriefList(skip);
  const [all, setAll] = useState(false);
  const shown = all ? refs : refs.slice(0, BRIEF_SHOWN);
  const summary = briefSummary(counts)
    .map((l) => t(l.text, l.vars))
    .join(" · ");
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: k.line2, paddingTop: 6, paddingBottom: 8, paddingHorizontal: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 32 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} accessibilityLabel={t("Brief")} onPress={onToggle} style={(s) => ({ flexDirection: "row", alignItems: "center", gap: 4, height: 28, paddingRight: 6, borderRadius: 8, opacity: (s as Hover).hovered ? 0.75 : 1 })}>
          <Chevron open={open} size={14} color={c.foregroundMuted} from={-90} to={0} />
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Brief")}</Text>
        </Pressable>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
          {refs.length ? summary : t("Nothing waits on you.")}
        </Text>
        <View style={{ flex: 1 }} />
        <HeadChip c={c} icon="CircleCheck" tone={c.statusSuccess} label={t("Resolved without you")} count={resolved} onPress={onResolved} anchorRef={resolvedRef} accessibilityLabel={t("Resolved without you: {n} today", { n: resolved })} />
        <HeadChip c={c} icon="ScrollText" label="CREW.md" count={crew} onPress={onCrew} anchorRef={crewRef} accessibilityLabel={t("Open CREW.md")} />
      </View>
      <Collapse open={open}>
        <View style={{ paddingTop: 2 }}>
          {shown.length ? (
            shown.map((ref, i) => (
              <Enter key={ref.key} delay={Math.min(i, 5) * 20}>
                <BriefRow agentRef={ref} c={c} first={i === 0} compact={compact} onHover={onHover} onOpenCard={onOpenCard} />
              </Enter>
            ))
          ) : (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 }}>
              <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{t("All clear. The captain will say when something needs you.")}</Text>
            </View>
          )}
          {refs.length > BRIEF_SHOWN ? (
            <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} style={(s) => ({ alignSelf: "flex-start", paddingVertical: 6, opacity: (s as Hover).hovered ? 0.7 : 1 })}>
              <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{all ? t("Show fewer") : t("Show {n} more", { n: refs.length - BRIEF_SHOWN })}</Text>
            </Pressable>
          ) : null}
        </View>
      </Collapse>
    </View>
  );
}

// ── Orders ────────────────────────────────────────────────────────────────────────────────────

type Pack = { id: string; cwd?: string; title: string; request?: string };

const pack = (p: Pack): string => JSON.stringify(p);
const unpack = (key: unknown): Pack | null => {
  try {
    return JSON.parse(String(key)) as Pack;
  } catch {
    return null;
  }
};

/** What the orders act on, read from the board: open PRs by number, the first approval, the thread "wait" would hold. */
export function useOrderEnv(prs: Readonly<Record<string, CardPr | null>>, skip: ReadonlySet<string>, hoverId: string | null): { ctx: OrderCtx; prOf: (n: number) => { cwd: string; agentId: string; title: string; chip: CardPr } | null; approve: Pack | null; focus: Pack | null } {
  const withPr = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && !!prs[a.cwd], groupBy: (a) => pack({ id: a.id, cwd: a.cwd, title: a.title?.trim() || "Untitled" }) });
  const approvable = useAgents({
    where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs" && !skip.has(a.id) && !readSnooze(a.metadata) && itemType(a, readWaiting(a.metadata)) === "permission" && !!readWaiting(a.metadata)?.id,
    groupBy: (a) => pack({ id: a.id, title: a.title?.trim() || "Untitled", request: readWaiting(a.metadata)?.id }),
    orderBy: needsOrder,
  });
  const needing = useAgents({ where: (a) => isListed(a) && !isCaptain(a) && agentBucket(a) === "needs" && !skip.has(a.id) && !readSnooze(a.metadata), groupBy: (a) => pack({ id: a.id, title: a.title?.trim() || "Untitled" }), orderBy: needsOrder });
  return useMemo(() => {
    const byNumber = new Map<number, { cwd: string; agentId: string; title: string; chip: CardPr }>();
    for (const g of withPr) {
      const p = unpack(g.key);
      const chip = p?.cwd ? prs[p.cwd] : null;
      if (p && p.cwd && chip && !byNumber.has(chip.n)) byNumber.set(chip.n, { cwd: p.cwd, agentId: p.id, title: p.title, chip });
    }
    const approve = unpack(approvable[0]?.key);
    const packed = needing.map((g) => unpack(g.key)).filter((p): p is Pack => !!p);
    const focus = packed.find((p) => p.id === hoverId) ?? packed[0] ?? null;
    const ctx: OrderCtx = {
      prs: [...byNumber.entries()].map(([n, v]) => ({ n, tone: v.chip.tone as PrTone, auto: v.chip.auto, title: v.title })),
      approve: approve ? { title: approve.title } : null,
      focus: focus ? { title: focus.title } : null,
    };
    return { ctx, prOf: (n: number) => byNumber.get(n) ?? null, approve, focus };
  }, [withPr, approvable, needing, prs, hoverId]);
}

/** One exchange in the Captain's box: what you typed and what Faro answered. */
export type OrderLine = { id: number; you: string; state: "pending" | "done"; body: Piece[]; add: string | null };

const LOG_MAX = 3;
let lineSeq = 0;

const say = (text: string, vars?: Record<string, string | number>): Piece => ({ t: "say", label: { text, ...(vars ? { vars } : {}) } });

/**
 * The Captain's box as a command line: suggestions while you type, the orders it runs itself, and
 * a short log of what it did. Free text is the screen's: it goes to the Captain as it always did.
 */
export function useOrders({ env, draft, setDraft }: { env: ReturnType<typeof useOrderEnv>; draft: string; setDraft: (v: string) => void }) {
  const t = useT();
  const lang = useLang();
  const merge = useRpc(mergePrHeld);
  const care = useRpc(careAction);
  const snooze = useRpc(snoozeAgent);
  const answer = useRpc(answerWait);
  const [focused, setFocused] = useState(false);
  const [sel, setSel] = useState(0);
  const [nav, setNav] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [log, setLog] = useState<OrderLine[]>([]);
  const list = useMemo(() => suggestions(draft, env.ctx, lang), [draft, env.ctx, lang]);
  const open = focused && !quiet && list.length > 0;
  const at = Math.min(sel, Math.max(0, list.length - 1));

  const push = useCallback((you: string): number => {
    const id = ++lineSeq;
    setLog((l) => [...l, { id, you, state: "pending" as const, body: [], add: null }].slice(-LOG_MAX));
    return id;
  }, []);
  const settle = useCallback((id: number, body: Piece[], add: string | null = null) => setLog((l) => l.map((x) => (x.id === id ? { ...x, state: "done" as const, body, add } : x))), []);

  /** Runs an order that isn't free text. Returns false for free text, which the Captain gets. */
  const run = useCallback(
    async (text: string): Promise<boolean> => {
      const order: Order | null = parseOrder(text, new Date());
      if (!order || order.kind === "note") return false;
      setDraft("");
      setQuiet(true);
      const id = push(text.trim());
      try {
        if (order.kind === "merge") {
          const pr = env.prOf(order.n);
          if (!pr) return settle(id, [say("I can't find an open pull request #{n} on the board.", { n: order.n })]), true;
          if (pr.chip.tone === "merged") return settle(id, [say("#{n} is already merged.", { n: order.n })]), true;
          if (pr.chip.tone === "ready") {
            const r = await merge({ cwd: pr.cwd, agentId: pr.agentId });
            settle(id, [{ t: "plain", text: r.message }]);
            return true;
          }
          // Not ready: Faro's own "Merge when ready" takes it from here, and merges only when everything is green.
          // A PR already looked after only gets its merge switch turned on; turning the care on
          // afresh would put its other settings back to the defaults.
          try {
            await care({ cwd: pr.cwd, agentId: pr.agentId, action: "set", autoMerge: true });
          } catch {
            await care({ cwd: pr.cwd, agentId: pr.agentId, action: "on", autoMerge: true });
          }
          settle(id, [say("#{n} isn't ready: {why}. I'll merge it the moment it turns green.", { n: order.n, why: t(pr.chip.why.text, pr.chip.why.vars).toLowerCase() })]);
          return true;
        }
        if (order.kind === "wait") {
          const focus = env.focus;
          if (!focus) return settle(id, [say("Nothing is waiting on you right now.")]), true;
          await snooze({ agentId: focus.id, wake: order.wake });
          settle(id, [say("On hold:"), { t: "plain", text: `“${focus.title}”` }, say("{when}. It wakes early if anything changes.", { when: t(order.label.text, order.label.vars).toLowerCase() })]);
          return true;
        }
        // approve
        const approve = env.approve;
        if (!approve?.request) return settle(id, [say("Nothing here can be approved from here. Open it to review.")]), true;
        const r = await answer({ agentId: approve.id, requestId: approve.request, action: "allow" });
        settle(id, r.ok ? [say("Approved:"), { t: "plain", text: `“${approve.title}”` }] : [{ t: "plain", text: r.message }]);
        return true;
      } catch (e) {
        settle(id, [{ t: "plain", text: e instanceof Error ? e.message : String(e) }]);
        return true;
      }
    },
    [env, merge, care, snooze, answer, push, settle, setDraft, t],
  );

  /** Free text went to the Captain; a line that reads like a standing rule offers to become one. */
  const noted = useCallback(
    (text: string) => {
      if (!looksLikeRule(text)) return;
      const id = push(text.trim());
      settle(id, [say("Noted. Should every thread follow that from now on?")], text.trim());
    },
    [push, settle],
  );

  const accept = useCallback(
    (i: number) => {
      const s = list[i];
      if (!s) return;
      setDraft(s.command);
      setNav(false);
      setSel(0);
    },
    [list, setDraft],
  );

  /** Keys in the box. Returns true when it used the key. */
  const onKey = useCallback(
    (native: { key: string; shiftKey?: boolean }): boolean => {
      if (open) {
        if (native.key === "ArrowDown" || native.key === "ArrowUp") {
          setNav(true);
          setSel((cur) => (list.length ? (Math.min(cur, list.length - 1) + (native.key === "ArrowDown" ? 1 : list.length - 1)) % list.length : 0));
          return true;
        }
        // Home and End are a menu's keys only once you are in it; before that they move the caret.
        if (nav && (native.key === "Home" || native.key === "End")) {
          setSel(native.key === "Home" ? 0 : list.length - 1);
          return true;
        }
        if (native.key === "Tab" && !native.shiftKey) {
          accept(at);
          return true;
        }
        if (native.key === "Escape") {
          setQuiet(true);
          return true;
        }
        if (native.key === "Enter" && !native.shiftKey && nav) {
          const s = list[at];
          if (s) {
            setNav(false);
            void run(s.command);
            return true;
          }
        }
      }
      return false;
    },
    [open, list, nav, at, accept, run],
  );

  return {
    list,
    open,
    sel: at,
    log,
    dismiss: (id: number) => setLog((l) => l.filter((x) => x.id !== id)),
    onFocus: () => {
      setFocused(true);
      setQuiet(false);
    },
    onBlur: () => setFocused(false),
    onChange: (v: string) => {
      setDraft(v);
      setQuiet(false);
      setNav(false);
      setSel(0);
    },
    onKey,
    accept,
    run,
    noted,
  };
}

export type Orders = ReturnType<typeof useOrders>;

/** The suggestions under the Captain's box: an order, what it acts on, and the keys that take it. */
export function OrderSuggestions({ c, orders, width }: { c: Colors; orders: Orders; width: number }) {
  const t = useT();
  if (!orders.open) return null;
  return (
    <View style={[popSurface(c), { position: "absolute", top: "100%", left: 0, marginTop: 6, width, borderRadius: R.card, padding: 6, zIndex: 40 } as ViewStyle]} accessibilityRole="menu">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 24, paddingHorizontal: 8 }}>
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{t("Orders")}</Text>
        {WEB ? <Text style={{ color: alpha(c.foregroundMuted, 0.8), fontSize: 11, fontFamily: SANS }}>{t("↑ ↓ choose · Tab fill · Enter run")}</Text> : null}
      </View>
      {orders.list.map((s: Suggestion, i) => (
        <SuggestionRow key={s.id} c={c} s={s} on={i === orders.sel} onPress={() => orders.accept(i)} />
      ))}
    </View>
  );
}

function SuggestionRow({ c, s, on, onPress }: { c: Colors; s: Suggestion; on: boolean; onPress: () => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color", 100);
  return (
    <Pressable
      accessibilityRole="menuitem"
      accessibilityState={{ selected: on }} aria-selected={on}
      // Focus stays in the box while you pick: a press fills the order, Enter runs it.
      onPress={onPress}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 32, paddingHorizontal: 8, borderRadius: R.control, backgroundColor: on ? k.sel : (st as Hover).hovered ? k.hover : "transparent" } as ViewStyle, ease]}
    >
      <Icon name={s.icon} size={14} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: MONO }}>
        {s.command}
      </Text>
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {[t(s.hint.text, s.hint.vars), s.about].filter(Boolean).join(" · ")}
      </Text>
    </Pressable>
  );
}

/** What the Captain's box did, newest at the foot: your line quiet, the answer under it. */
export function OrderLog({ c, orders, onAdd }: { c: Colors; orders: Orders; onAdd: (rule: string) => void }) {
  const t = useT();
  if (!orders.log.length) return null;
  return (
    <View style={{ gap: 8, paddingBottom: 8, paddingHorizontal: 12 }} accessibilityLiveRegion="polite">
      {orders.log.map((l) => (
        <Enter key={l.id}>
          <View style={{ gap: 3 }}>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{`› ${l.you}`}</Text>
            {l.state === "pending" ? (
              <Text accessibilityLabel={t("The captain is answering")} style={{ color: c.foregroundMuted, fontSize: 13, letterSpacing: 2, fontFamily: SANS }}>
                •••
              </Text>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <Answer c={c} body={l.body} t={t} />
                {l.add ? <Button c={c} size="xs" variant="secondary" icon="ScrollText" label={t("Add to CREW.md")} onPress={() => onAdd(l.add!)} /> : null}
                <Pressable accessibilityRole="button" accessibilityLabel={t("Dismiss")} onPress={() => orders.dismiss(l.id)} hitSlop={6}>
                  <Icon name="X" size={12} color={alpha(c.foregroundMuted, 0.7)} />
                </Pressable>
              </View>
            )}
          </View>
        </Enter>
      ))}
    </View>
  );
}

function Answer({ c, body, t }: { c: Colors; body: readonly Piece[]; t: Translate }) {
  return (
    <Text style={{ flexShrink: 1, color: c.foreground, fontSize: 13, lineHeight: 19, fontFamily: SANS }}>
      {body.map((p, i) => (p.t === "say" ? <Text key={i}>{`${i ? " " : ""}${t(p.label.text, p.label.vars)}`}</Text> : p.t === "code" ? <Text key={i} style={{ fontFamily: MONO }}>{` ${p.text} `}</Text> : <Text key={i}>{`${i ? " " : ""}${p.text}`}</Text>))}
    </Text>
  );
}
