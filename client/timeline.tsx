import { guarded } from "./boundary";
import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspace, type AgentRef, type PluginClientContext, type PluginTimelineItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { VisualCard } from "./visual";
import { addGenUi } from "./genui";
import { VISUAL_KIND, faroSettings, visualCard } from "../shared/contracts";
import {
  ARENA_KIND,
  SWARM_META,
  arenaCard,
  arenaJudge,
  type ArenaWhy,
  CHOICES_KIND,
  COMPACTION_KIND,
  COUNCIL_KIND,
  COUNCIL_STEP_KIND,
  DELEGATION_KIND,
  GUARD_KIND,
  guardCard,
  HANDOFF_TO_META,
  LIMIT_KIND,
  LIMIT_OPEN_META,
  readHandoff,
  PLAN_KIND,
  choicesCard,
  compactionCard,
  councilCard,
  councilStep,
  delegationCard,
  limitAction,
  limitCard,
  planCard,
} from "../shared/contracts";
import { readRecap } from "../shared/recap";
import { vendorOf } from "../shared/router";
import { ChoicesCard, RecapLine } from "./choices";
import { PlanCardV2 } from "./contract-plan";
import { LimitAccountsRow, LimitLanes } from "./accounts";
import { GuardCard } from "./guard";
import { CouncilCard, CouncilStepLine, Effort, effortText } from "./council";
import { councilStepOf } from "../shared/council";
import { untilLabel, vendorColor } from "./fleet";
import { PopIcon } from "./flair";
import { useT, type Translate } from "./i18n";
import { editorUrl } from "./logic";
import { Chevron, Collapse, useFlash } from "./motion";
import { cardsEnabled, openAgent, openAgentRef } from "./nav";
import { R, SANS, T, agentBucket, ago, alpha, bucketTone, hairline, inkOn, isLight, modelLabel, neutral, roleLabel, type Colors, type Hover } from "./tokens";
import { Button, Card, CardFoot, CardHeader, DiffStat, Dot, PixelLoader, Progress, PulseDot, Resolved, Sigil, StatusSquare, Tag, dataAttr, dataMark, edge, ring, useArm, useEase, useNow, useReducedMotion } from "./ui";
import { openExternal } from "./web";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const WEB = Platform.OS === "web";

// ── Plan state ────────────────────────────────────────────────────────────────────────────────
// Pure, to the end marker: tests/controls-port.test.mjs strips the types from this block and runs it.

type PlanStep = { status: "pending" | "in_progress" | "completed" };

/** Steps done, how many there are, whether all are, and the one under way (-1 when none is). */
export function planState(items: readonly PlanStep[]): { done: number; total: number; finished: boolean; now: number } {
  const done = items.filter((i) => i.status === "completed").length;
  return { done, total: items.length, finished: items.length > 0 && done === items.length, now: items.findIndex((i) => i.status === "in_progress") };
}

// ── End of plan state ─────────────────────────────────────────────────────────────────────────

// ── Delegated thread ──────────────────────────────────────────────────────────────────────────

function ChildDiff({ c, wsRef, onDiff }: { c: Colors; wsRef: WorkspaceRef; onDiff?: (add: number, del: number) => void }) {
  const diff = useWorkspace(wsRef, (ws) => ws.diffStat);
  const add = diff?.additions ?? 0;
  const del = diff?.deletions ?? 0;
  useEffect(() => onDiff?.(add, del), [add, del, onDiff]);
  return diff ? <DiffStat c={c} add={diff.additions} del={diff.deletions} size={11.5} /> : null;
}

function ThreadCard({ item, theme }: PluginTimelineItemProps<z.output<typeof delegationCard>>) {
  const c = theme.colors;
  const d = item.data;
  const t = useT();
  const agent = useAgent(d.childId);
  const title = agent?.title?.trim() || d.title?.trim() || t("Thread");
  const bucket = agent ? agentBucket(agent) : "rest";
  const failed = agent?.status === "error" || agent?.attentionReason === "error";
  const tone = bucketTone(bucket, c, failed);
  const done = agent && bucket !== "running" && bucket !== "needs";
  const role = d.role ?? agent?.labels["faro/role"] ?? null;
  const provider = agent?.provider ?? d.provider;
  const roleName = roleLabel(role);
  const subtitle = [modelLabel(provider, agent?.model), roleName ? t(roleName) : null, agent ? t(ago(agent.lastActivityAt)) : null]
    .filter(Boolean)
    .join("  ·  ");

  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <Card
        c={c}
        padded={false}
        accessibilityLabel={t("Thread {title}. {status}", { title, status: t(tone.label) })}
        disabled={!agent}
        onPress={() => agent && openAgentRef(agent.ref)}
        style={{ flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 10, paddingLeft: 12, paddingRight: 10 }}
      >
        {done && !failed ? (
          <View style={{ width: 22, height: 22, borderRadius: 7, backgroundColor: c.statusSuccess, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Check" size={13} color={inkOn(c.statusSuccess)} />
          </View>
        ) : (
          <Sigil seed={d.childId} size={22} />
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>
            {title}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <StatusSquare color={vendorColor(vendorOf(provider, agent?.model ?? null))} size={6} />
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flexShrink: 1, fontFamily: SANS }}>
              {subtitle}
            </Text>
          </View>
          {d.route ? (
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, opacity: 0.8, fontFamily: SANS }}>
              {t("Faro: {route}", { route: d.route })}
            </Text>
          ) : null}
          {/* The thread's last word (its gist or Next: line, and an unverified flag) so the parent chat
              shows what came back without opening it. Hidden while it works: the gist is stale then. */}
          {agent && bucket !== "running" ? (
            <View style={{ marginTop: 4 }}>
              <RecapLine c={c} metadata={agent.metadata} lines={2} />
            </View>
          ) : null}
        </View>
        {agent ? <ChildDiff c={c} wsRef={agent.workspace} /> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          {bucket === "running" ? <PixelLoader color={tone.color} size={2} /> : <Dot color={tone.color} size={6} />}
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{agent ? t(tone.label) : t("Archived")}</Text>
        </View>
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
      </Card>
    </View>
  );
}

// ── Quota limit ───────────────────────────────────────────────────────────────────────────────

function LimitCard({ item, theme, host }: PluginTimelineItemProps<z.output<typeof limitCard>>) {
  const c = theme.colors;
  const d = item.data;
  const t = useT();
  const act = useRpc(limitAction);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  const [auto, setAuto] = useState(d.autoResume);
  const [details, setDetails] = useState(false);
  // The countdown ticks while the card is open: a "14m" frozen at render time misleads in an hour.
  const now = useNow(30_000, !!d.resetsAt);
  const until = untilLabel(d.resetsAt, now);
  // Settled once the agent works again, a later turn cleared this card's open mark, or this very
  // limit was handed off. Faro's own metadata writes never count: they move lastActivityAt too.
  const state = useAgent(
    d.agentId,
    (a) => {
      const handoff = readHandoff(a.metadata[HANDOFF_TO_META]);
      const open = a.metadata[LIMIT_OPEN_META];
      return {
        running: a.status === "running",
        // Cards from before the open mark carry no `at`: any handoff settles them.
        handedTo: handoff && (!d.at || handoff.limitAt === d.at) ? handoff.to : null,
        open: typeof open === "string" ? open : null,
      };
    },
    (x, y) => x === y || (!!x && !!y && x.running === y.running && x.handedTo === y.handedTo && x.open === y.open),
  );
  const resolved = !!state && (state.running || !!state.handedTo || (!!d.at && state.open !== d.at));
  const run = async (action: "handoff" | "resume" | "cancel", confirmed = false) => {
    // A double tap before the busy state paints must not hand the same limit off twice.
    if (busyRef.current) return;
    busyRef.current = action;
    setBusy(action);
    try {
      const result = await act({ agentId: d.agentId, action, ...(confirmed ? { confirmed: true } : {}) });
      if (action === "cancel") setAuto(false);
      toast.show(result.message);
      if (action === "handoff" && result.agentId) openAgent(result.agentId, host.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };
  const button = (key: "handoff" | "resume" | "cancel", label: string, icon: string, primary = false) => (
    <Button
      key={key}
      c={c}
      size="sm"
      variant={primary ? "primary" : key === "cancel" ? "ghost" : "secondary"}
      icon={icon}
      label={label}
      busy={busy === key}
      disabled={!!busy && busy !== key}
      onPress={() => void run(key)}
    />
  );
  const model = modelLabel(d.provider);
  if (resolved) {
    // Settled: the card folds to one row. Handed off, it opens the agent that took over.
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        {state?.handedTo ? (
          <Resolved
            c={c}
            icon="ArrowRightLeft"
            label={t("{model} ran out of quota · handed off", { model })}
            accessibilityLabel={t("Open the agent that took over")}
            onPress={() => openAgent(state.handedTo!, host.id)}
          />
        ) : (
          <Resolved c={c} icon="Hourglass" label={t("{model} ran out of quota · resolved", { model })} />
        )}
      </View>
    );
  }
  const when =
    until === "now"
      ? d.resumedBy
        ? t("{who} resumes it now.", { who: d.resumedBy })
        : t("Resetting now.")
      : d.resumedBy
        ? until
          ? t("{who} resumes it in {time}.", { who: d.resumedBy, time: until })
          : t("{who} resumes it at reset.", { who: d.resumedBy })
        : auto && until
          ? t("Resumes in {time}.", { time: until })
          : until
            ? t("Resets in {time}.", { time: until })
            : t("Reset time unknown.");
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      {/* The guard's look: an amber wash, no edge. It waits on you, so it is the one warm card in the stream. */}
      <Card c={c} tone={c.statusWarning} padded={false} style={{ flexDirection: "row", gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name="Hourglass" size={18} color={c.statusWarning} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{t("{model} is out of quota", { model })}</Text>
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 19, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
              {when}
            </Text>
          </View>
          {/* Your other account first, then another vendor, waiting, and paid credits last (accounts.tsx). */}
          <LimitLanes
            c={c}
            agentId={d.agentId}
            hostId={host.id}
            provider={d.provider}
            alternative={d.alternative}
            auto={auto}
            busy={busy}
            onAction={(a, confirmed) => void run(a, confirmed)}
            onMoved={(id) => openAgent(id, host.id)}
          />
          {/* The provider's own words tell a session limit from exhausted credits; folded, they don't shout. */}
          {d.message.trim() ? (
            <View>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} aria-expanded={details} accessibilityLabel={details ? t("Hide details") : t("Details")} hitSlop={6} onPress={() => setDetails((v) => !v)} style={{ alignSelf: "flex-start" }}>
                {(s) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: (s as Hover).hovered ? 1 : 0.8 }}>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{details ? t("Hide details") : t("Details")}</Text>
                    <Chevron open={details} color={c.foregroundMuted} size={12} />
                  </View>
                )}
              </Pressable>
              {/* The gap sits inside the fold, so closing leaves nothing behind. */}
              <Collapse open={details}>
                <View style={{ paddingTop: 6 }}>
                  <Text selectable style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS, paddingTop: 6, borderTopWidth: 1, borderTopColor: hairline(c) }}>
                    {d.message.trim()}
                  </Text>
                  <LimitAccountsRow c={c} agentId={d.agentId} hostId={host.id} />
                </View>
              </Collapse>
            </View>
          ) : null}
        </View>
      </Card>
    </View>
  );
}

// ── Plan ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The agent's plan. While it works the card is live: a beam of the accent runs round its edge
 * (web, `data-faro-beam`), the step under way pulses in its box and its words shimmer, and a 4 px
 * bar fills. Finished, it folds to its header.
 */
function PlanCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof planCard>>) {
  const c = theme.colors;
  const t = useT();
  const reduce = useReducedMotion();
  const items = item.data.items;
  const { done, total, finished, now } = planState(items);
  const running = useAgent(agentId, (a) => a.status === "running") ?? false;
  const live = running && !finished;
  const light = isLight(c.surface0);
  const k = neutral(light);
  // A finished plan folds to its header: ten struck-through steps push the answer off screen.
  const [open, setOpen] = useState(false);
  const ease = useEase("background-color", 120);
  const header = (hovered: boolean) => (
    <CardHeader
      c={c}
      icon={finished ? "CircleCheck" : "ListChecks"}
      iconColor={finished ? c.statusSuccess : live ? c.accent : c.foregroundMuted}
      title={t("Plan")}
      sub={t("{n} of {total}", { n: done, total })}
      trailing={finished ? <Chevron open={open} color={hovered ? c.foreground : c.foregroundMuted} size={13} /> : null}
    />
  );
  const steps = (
    <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
      {items.map((entry, i) => {
        const isDone = entry.status === "completed";
        const active = i === now;
        return (
          <View key={`${i}:${entry.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 4 }}>
            <View
              style={{
                width: 15,
                height: 15,
                marginTop: 2,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: isDone ? c.statusSuccess : "transparent",
                ...(isDone ? null : ring(active ? c.accent : alpha(c.foreground, light ? 0.2 : 0.26), 1.5)),
              }}
            >
              {active && !isDone ? (
                <PulseDot color={c.accent} size={5} />
              ) : (
                // Mounted before it's done, so the check pops in with a turn the moment it lands, and
                // not each time the chat scrolls an old plan back into view.
                <View style={{ opacity: isDone ? 1 : 0 }}>
                  <PopIcon name="Check" size={10} color={inkOn(c.statusSuccess)} k={isDone ? "done" : "open"} />
                </View>
              )}
            </View>
            <Text
              ref={WEB ? dataMark("data-faro-shimmer", live && active && !reduce) : undefined}
              style={{
                flex: 1,
                color: isDone ? c.foregroundMuted : active ? c.foreground : alpha(c.foreground, 0.78),
                fontSize: T.small,
                lineHeight: 19,
                fontFamily: SANS,
                textDecorationLine: isDone ? "line-through" : "none",
                textDecorationColor: k.line,
              }}
            >
              {entry.text}
            </Text>
          </View>
        );
      })}
      <View style={{ marginTop: 8 }}>
        <Progress c={c} value={total ? done / total : 0} color={finished ? c.statusSuccess : c.accent} />
      </View>
    </View>
  );
  // On the web the chrome's beam runs round the card itself. Elsewhere (and with reduced motion) a
  // still accent frame holds the card, whose own hairline would double it.
  const beam = live && WEB && !reduce;
  const flush = live && !beam ? { borderRadius: R.card - 1, ...edge("none"), borderWidth: 0, shadowOpacity: 0, elevation: 0 } : undefined;
  const card = (
    <Card c={c} padded={false} style={flush}>
      {finished ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }} aria-expanded={open}
          accessibilityLabel={open ? t("Hide steps") : t("Plan, all {total} steps done. Show steps", { total })}
          onPress={() => setOpen((v) => !v)}
          style={(s) => [{ backgroundColor: (s as Hover).hovered ? k.hover : "transparent" }, ease]}
        >
          {(s) => header(!!(s as Hover).hovered)}
        </Pressable>
      ) : (
        header(false)
      )}
      <Collapse open={!finished || open}>{steps}</Collapse>
    </Card>
  );
  if (!live) return <View style={[COLUMN, { paddingVertical: 6 }]}>{card}</View>;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      {/* Web: `data-faro-beam`, the composer's accent beam (web.ts), turning round the card's edge.
          Native and reduced motion: a still 1 px accent frame. */}
      <View
        ref={beam ? dataAttr("data-faro-beam", "") : undefined}
        style={beam ? { borderRadius: R.card } : { borderRadius: R.card, padding: 1, overflow: "hidden", backgroundColor: alpha(c.accent, 0.5) }}
      >
        {card}
      </View>
    </View>
  );
}

// ── Arena ─────────────────────────────────────────────────────────────────────────────────────

/** What a row knows about its candidate, reported up for the card's Markdown summary. */
type ArenaFacts = { model: string; status: string; add: number; del: number; context: number | null };

function ArenaLink({ c, icon, label, accessibilityLabel, onPress, tone, busy, disabled }: { c: Colors; icon: string; label: string; accessibilityLabel?: string; onPress: () => void; tone?: string; busy?: boolean; disabled?: boolean }) {
  const ink = tone ?? c.foregroundMuted;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} hitSlop={6} disabled={disabled || busy} onPress={onPress}>
      {(s) => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: disabled ? 0.45 : 1 }}>
          {busy ? <PixelLoader color={ink} size={2} /> : <Icon name={icon} size={11} color={(s as Hover).hovered ? c.foreground : ink} />}
          <Text style={{ color: (s as Hover).hovered ? c.foreground : ink, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

function ArenaRow({
  c,
  agentRef,
  first,
  editor,
  rivals,
  armed,
  busy,
  onKeep,
  onFacts,
}: {
  c: Colors;
  agentRef: AgentRef;
  first: boolean;
  editor: string;
  /** How many other candidates "Keep" would archive. */
  rivals: number;
  armed: boolean;
  busy: boolean;
  onKeep: (ref: AgentRef, model: string) => void;
  onFacts: (id: string, facts: ArenaFacts | null) => void;
}) {
  const t = useT();
  const toast = useToast();
  const agent = useAgent(agentRef);
  const [diff, setDiff] = useState<[number, number]>([0, 0]);
  const onDiff = useCallback((add: number, del: number) => setDiff((d) => (d[0] === add && d[1] === del ? d : [add, del])), []);
  const bucket = agent ? agentBucket(agent) : "rest";
  const failed = agent?.status === "error" || agent?.attentionReason === "error";
  const tone = bucketTone(bucket, c, failed);
  const model = agent ? modelLabel(agent.provider, agent.model) : "";
  const context = agent ? (readRecap(agent.metadata)?.context ?? null) : null;
  const status = t(tone.label);
  useEffect(() => {
    onFacts(agentRef.id, agent ? { model, status, add: diff[0], del: diff[1], context } : null);
  }, [agentRef.id, !!agent, model, status, diff, context, onFacts]);
  if (!agent) return null;
  const vendor = vendorOf(agent.provider, agent.model);
  const url = editorUrl(editor, agent.cwd);
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: hairline(c) }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("{model}. {status}. Open", { model, status })}
        onPress={() => openAgentRef(agent.ref)}
        style={(s) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingTop: 9,
          paddingBottom: 4,
          paddingHorizontal: 12,
          backgroundColor: (s as Hover).hovered ? neutral(isLight(c.surface0)).hover : "transparent",
        })}
      >
        <StatusSquare color={vendorColor(vendor)} size={8} />
        <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
          {model}
        </Text>
        <ChildDiff c={c} wsRef={agent.workspace} onDiff={onDiff} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 70, justifyContent: "flex-end" }}>
          {bucket === "running" ? <PixelLoader color={tone.color} size={2} /> : <Dot color={tone.color} size={6} />}
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{status}</Text>
        </View>
        <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />
      </Pressable>
      {/* Quick actions under the row, aligned with the model name: pick a winner without leaving the card. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14, paddingLeft: 30, paddingRight: 12, paddingBottom: 9 }}>
        {url ? (
          <ArenaLink
            c={c}
            icon="SquareArrowOutUpRight"
            label={t("Open worktree")}
            accessibilityLabel={t("Open {model}'s worktree in {editor}", { model, editor })}
            onPress={() => void openExternal(url).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))}
          />
        ) : null}
        {rivals > 0 ? (
          <ArenaLink
            c={c}
            icon={armed ? "TriangleAlert" : "Trophy"}
            label={armed ? t("Tap again to archive {n}", { n: rivals }) : t("Keep & archive others")}
            accessibilityLabel={armed ? t("Tap again to archive {n}", { n: rivals }) : t("Keep {model} and archive the other candidates", { model })}
            tone={armed ? c.statusDanger : undefined}
            busy={busy}
            onPress={() => onKeep(agent.ref, model)}
          />
        ) : null}
      </View>
    </View>
  );
}

function arenaSummary(t: Translate, title: string, rows: ArenaFacts[], verdict: string | null): string {
  const pct = (v: number | null) => (v == null ? "" : ` · ${t("ctx {pct}%", { pct: Math.round(v * 100) })}`);
  const peaks = rows.map((r) => r.context).filter((v): v is number => v != null);
  return [
    `## ${t("Arena")}: ${title.trim()}`,
    "",
    ...rows.map((r) => `- ${r.model} · ${r.status} · +${r.add} −${r.del}${pct(r.context)}`),
    ...(verdict ? ["", `**${t("Judge")}:** ${verdict}`] : []),
    "",
    `_${effortText(t, { models: rows.length, peak: peaks.length ? Math.max(...peaks) : null })}_`,
  ].join("\n");
}

/** Why Faro picked a candidate by the check, with no judge (1.20). */
const ARENA_PICK_LINE: Record<ArenaWhy, string> = {
  "only-pass": "Only this one passes the check: picked without a judge.",
  closest: "None passes the check: this one came closest (fewest failed tests, then the smaller diff).",
  same: "The ones that pass made the same change: either will do.",
};

/** Every model that took the arena, with its diff and state; a tap opens its worktree chat. */
function ArenaCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof arenaCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const paseo = usePaseo();
  const settings = useSettings(faroSettings);
  const editor = settings.status === "ready" ? settings.values.editor : "vscode";
  const { swarmId, title, pick } = item.data;
  const candidates = useAgents({ where: (a) => a.metadata[SWARM_META.id] === swarmId, orderBy: ["createdAt", "asc"] });
  // In the judge's chat, its last word is the verdict. With a pick, the card sits in the picked
  // candidate's chat and that agent's recap is no verdict.
  const recapLine = useAgent(agentId, (a) => {
    const r = readRecap(a.metadata);
    return r?.next ?? r?.gist ?? null;
  });
  const verdict = pick ? t(ARENA_PICK_LINE[pick.why]) : recapLine;
  // "Judge anyway": the check decided, you want a model's read too.
  const judgeRpc = useRpc(arenaJudge);
  const [judging, setJudging] = useState(false);
  const judgingRef = useRef(false);
  const judgeAnyway = () => {
    if (judgingRef.current) return;
    judgingRef.current = true;
    setJudging(true);
    void judgeRpc({ swarmId })
      .then((r) => {
        if (!r.ok) return toast.error(t(r.message));
        toast.show(t(r.message));
        if (r.agentId) openAgent(r.agentId);
      })
      .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        judgingRef.current = false;
        setJudging(false);
      });
  };
  const [copied, flashCopied] = useFlash();
  const [facts, setFacts] = useState<Record<string, ArenaFacts | null>>({});
  const onFacts = useCallback((id: string, f: ArenaFacts | null) => setFacts((m) => (JSON.stringify(m[id]) === JSON.stringify(f) ? m : { ...m, [id]: f })), []);
  /** "Keep" archives the rest, so it asks twice, like Rewind; the timer disarms it after 5 s. */
  const { armed, arm, disarm } = useArm();
  const [armedId, setArmedId] = useState<string | null>(null);
  const [keeping, setKeeping] = useState<string | null>(null);
  const keepingRef = useRef(false);
  const keep = async (winner: AgentRef, model: string) => {
    if (keepingRef.current) return;
    if (!armed || armedId !== winner.id) {
      setArmedId(winner.id);
      arm();
      return;
    }
    disarm();
    keepingRef.current = true;
    setArmedId(null);
    setKeeping(winner.id);
    try {
      // Archiving the agents, not their worktrees: a loser's branch stays on disk until Sweep checks it.
      const others = candidates.filter((r) => r.id !== winner.id);
      const results = await Promise.allSettled(others.map((r) => paseo.agents.ref(r).archive()));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed) toast.error(t("Kept {model}. {n} couldn't be archived.", { model, n: failed }));
      else toast.show(t("Kept {model}. Archived {n}.", { model, n: others.length }));
    } finally {
      keepingRef.current = false;
      setKeeping(null);
    }
  };
  const rows = candidates.map((r) => facts[r.id]).filter((f): f is ArenaFacts => !!f);
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false}>
        <CardHeader
          c={c}
          icon="Swords"
          iconColor={c.accent}
          title={t("Arena · {title}", { title })}
          trailing={candidates.length ? <Effort c={c} ids={candidates.map((r) => r.id)} models={candidates.length} /> : null}
        />
        {pick && candidates.length ? (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, paddingHorizontal: 14, paddingBottom: 8 }}>
            <Icon name="Scale" size={13} color={c.accent} />
            <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>{t(ARENA_PICK_LINE[pick.why])}</Text>
          </View>
        ) : null}
        {candidates.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 14, paddingBottom: 14, fontFamily: SANS }}>{t("The candidates were archived.")}</Text>
        ) : (
          candidates.map((ref, i) => (
            <ArenaRow
              key={ref.id}
              c={c}
              agentRef={ref}
              first={i === 0}
              editor={editor}
              rivals={candidates.length - 1}
              armed={armed && armedId === ref.id}
              busy={keeping === ref.id}
              onKeep={(r, model) => void keep(r, model)}
              onFacts={onFacts}
            />
          ))
        )}
        {rows.length || (pick && candidates.length) ? (
          <CardFoot c={c}>
            {pick && candidates.length ? (
              <Button
                c={c}
                size="sm"
                variant="secondary"
                icon="Gavel"
                label={t("Judge anyway")}
                busy={judging}
                accessibilityLabel={t("Start a judge to compare the candidates anyway")}
                onPress={judgeAnyway}
              />
            ) : null}
            {!rows.length ? null : copied ? (
              <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("Copied")} />
            ) : (
              <Button
                c={c}
                size="sm"
                variant="secondary"
                icon="Copy"
                label={t("Copy summary")}
                accessibilityLabel={t("Copy the arena result as Markdown")}
                onPress={() =>
                  void copyText(arenaSummary(t, title, rows, verdict ?? null))
                    .then(flashCopied)
                    .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
                }
              />
            )}
          </CardFoot>
        ) : null}
      </Card>
    </View>
  );
}

// ── Compaction ────────────────────────────────────────────────────────────────────────────────

function CompactionDivider({ item, theme }: PluginTimelineItemProps<z.output<typeof compactionCard>>) {
  const c = theme.colors;
  const d = item.data;
  const t = useT();
  const tokens = d.preTokens ? `  ·  ${t("{n}k tokens", { n: Math.round(d.preTokens / 1000) })}` : "";
  const label = d.status === "loading" ? t("Compacting…") : `${d.trigger === "manual" ? t("Compacted by hand") : t("Compacted")}${tokens}`;
  return (
    <View style={[COLUMN, { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 }]}>
      <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
      {d.status === "loading" ? <Dot color={c.accent} live size={5} /> : <Icon name="Minimize2" size={12} color={c.foregroundMuted} />}
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{label}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
    </View>
  );
}

// ── Registration ──────────────────────────────────────────────────────────────────────────────

export function addTimeline(client: PluginClientContext): Array<() => void> {
  return [
    ...addGenUi(client),
    client.addTimelineRenderer({ kind: DELEGATION_KIND, version: 1, schema: delegationCard, Component: guarded("thread card", ThreadCard) }),
    client.addTimelineRenderer({ kind: PLAN_KIND, version: 1, schema: planCard, Component: guarded("plan card", PlanCardV2) }),
    client.addTimelineRenderer({ kind: COMPACTION_KIND, version: 1, schema: compactionCard, Component: guarded("divider", CompactionDivider) }),
    client.addTimelineRenderer({ kind: LIMIT_KIND, version: 1, schema: limitCard, Component: guarded("quota card", LimitCard) }),
    client.addTimelineRenderer({ kind: CHOICES_KIND, version: 1, schema: choicesCard, Component: guarded("options card", ChoicesCard) }),
    client.addTimelineRenderer({ kind: COUNCIL_KIND, version: 1, schema: councilCard, Component: guarded("council card", CouncilCard) }),
    client.addTimelineRenderer({ kind: ARENA_KIND, version: 1, schema: arenaCard, Component: guarded("arena card", ArenaCard) }),
    client.addTimelineRenderer({ kind: COUNCIL_STEP_KIND, version: 1, schema: councilStep, Component: guarded("council step", CouncilStepLine) }),
    client.addTimelineRenderer({ kind: GUARD_KIND, version: 1, schema: guardCard, Component: guarded("guard card", GuardCard) }),
    client.addTimelineRenderer({ kind: VISUAL_KIND, version: 1, schema: visualCard, Component: guarded("before/after card", VisualCard) }),
    client.addTimelineTransformer({
      id: "council-step",
      query: { itemType: "user_message" },
      transform({ item }) {
        const step = councilStepOf(item.text);
        if (!cardsEnabled() || !step) return undefined;
        return { items: [{ type: "plugin", kind: COUNCIL_STEP_KIND, version: 1, data: { step, text: item.text } }] };
      },
    }),
    client.addTimelineTransformer({
      id: "plan",
      query: { itemType: "todo" },
      transform({ item, phase }) {
        if (!cardsEnabled() || item.items.length === 0) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: PLAN_KIND,
              version: 1,
              data: {
                phase,
                items: item.items.map((entry) => ({
                  text: entry.text,
                  status: entry.status ?? (entry.completed ? "completed" : "pending"),
                })),
              },
            },
          ],
        };
      },
    }),
    client.addTimelineTransformer({
      id: "compaction",
      query: { itemType: "compaction" },
      transform({ item }) {
        if (!cardsEnabled()) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: COMPACTION_KIND,
              version: 1,
              data: { status: item.status, trigger: item.trigger ?? null, preTokens: item.preTokens ?? null },
            },
          ],
        };
      },
    }),
  ];
}
