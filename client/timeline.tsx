import { guarded } from "./boundary";
import { useAgent, useAgents, usePaseo, useRpc, useSettings, useWorkspace, type AgentRef, type PluginClientContext, type PluginTimelineItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { VisualCard } from "./visual";
import { VISUAL_KIND, faroSettings, visualCard } from "../shared/contracts";
import {
  ARENA_KIND,
  SWARM_META,
  arenaCard,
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
import { GuardCard } from "./guard";
import { CouncilCard, CouncilStepLine, Effort, effortText } from "./council";
import { councilStepOf } from "../shared/council";
import { untilLabel, vendorColor } from "./fleet";
import { useT, type Translate } from "./i18n";
import { editorUrl } from "./logic";
import { Chevron, Collapse, useFlash } from "./motion";
import { cardsEnabled, openAgent, openAgentRef } from "./nav";
import { R, SANS, agentBucket, ago, alpha, bucketTone, hairline, inkOn, modelLabel, roleLabel, type Colors, type Hover } from "./tokens";
import { DiffStat, Dot, Glyph, PixelLoader, Progress, Sheen, StatusSquare, edge, glass, haloGlass, listGlass, useArm, useEase, useNow } from "./ui";
import { openExternal } from "./web";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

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
  const g = glass(c);

  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Thread {title}. {status}", { title, status: t(tone.label) })}
        onPress={() => agent && openAgentRef(agent.ref)}
        style={(s) => [
          listGlass(c),
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 11,
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderRadius: R.card,
            ...((s as Hover).hovered ? { backgroundColor: g.fill } : {}),
          },
        ]}
      >
        {done && !failed ? (
          <View style={{ width: 22, height: 22, borderRadius: R.badge, backgroundColor: c.statusSuccess, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Check" size={13} color={inkOn(c.statusSuccess)} />
          </View>
        ) : (
          <Glyph seed={d.childId} size={22} />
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
      </Pressable>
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
  const [auto, setAuto] = useState(d.autoResume);
  const [details, setDetails] = useState(false);
  const g = glass(c);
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
  const run = async (action: "handoff" | "resume" | "cancel") => {
    setBusy(action);
    try {
      const result = await act({ agentId: d.agentId, action });
      if (action === "cancel") setAuto(false);
      toast.show(result.message);
      if (action === "handoff" && result.agentId) openAgent(result.agentId, host.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const button = (key: "handoff" | "resume" | "cancel", label: string, icon: string, primary = false) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!!busy}
      onPress={() => void run(key)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 28,
        paddingHorizontal: 11,
        borderRadius: R.chip,
        backgroundColor: primary ? c.accent : (s as Hover).hovered ? g.fill : "transparent",
        ...edge(primary ? null : g.edge),
        opacity: busy && busy !== key ? 0.5 : 1,
      })}
    >
      {busy === key ? <PixelLoader color={primary ? c.accentForeground : c.foregroundMuted} size={2} /> : <Icon name={icon} size={13} color={primary ? c.accentForeground : c.foreground} />}
      <Text style={{ color: primary ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
  const model = modelLabel(d.provider);
  if (resolved) {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, opacity: 0.75 }}>
          <Icon name="Hourglass" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {state?.handedTo ? t("{model} ran out of quota · handed off", { model }) : t("{model} ran out of quota · resolved", { model })}
          </Text>
          {state?.handedTo ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t("Open the agent that took over")} hitSlop={6} onPress={() => openAgent(state.handedTo!, host.id)}>
              {(s) => (
                <Text style={{ color: (s as Hover).hovered ? c.foreground : c.accent, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>{t("Open")}</Text>
              )}
            </Pressable>
          ) : null}
        </View>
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
      <View style={[haloGlass(c, c.statusWarning), { gap: 10, padding: 14, borderRadius: R.card, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ width: 22, height: 22, borderRadius: R.badge, backgroundColor: c.statusWarning, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Hourglass" size={13} color={inkOn(c.statusWarning)} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("{model} is out of quota", { model })}</Text>
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
              {when}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {d.alternative ? button("handoff", t("Continue on {model}", { model: d.alternative }), "ArrowRightLeft", true) : null}
          {button("resume", t("Resume now"), "Play")}
          {auto ? button("cancel", t("Don't auto-resume"), "BellOff") : null}
        </View>
        {/* The provider's own words tell a session limit from exhausted credits; folded, they don't shout. */}
        {d.message.trim() ? (
          <View>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} accessibilityLabel={details ? t("Hide details") : t("Details")} hitSlop={6} onPress={() => setDetails((v) => !v)} style={{ alignSelf: "flex-start" }}>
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
              </View>
            </Collapse>
          </View>
        ) : null}
      </View>
    </View>
  );
}

// ── Plan ──────────────────────────────────────────────────────────────────────────────────────

function PlanCard({ item, theme }: PluginTimelineItemProps<z.output<typeof planCard>>) {
  const c = theme.colors;
  const t = useT();
  const items = item.data.items;
  const done = items.filter((i) => i.status === "completed").length;
  const finished = items.length > 0 && done === items.length;
  // A finished plan folds to its header: ten struck-through steps push the answer off screen.
  const [open, setOpen] = useState(false);
  const ease = useEase("background-color", 120);
  const header = (hovered: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name={finished ? "CircleCheck" : "ListChecks"} size={14} color={finished ? c.statusSuccess : c.foregroundMuted} />
      <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", flex: 1, fontFamily: SANS }}>{t("Plan")}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${done}/${items.length}`}</Text>
      {finished ? <Chevron open={open} color={hovered ? c.foreground : c.foregroundMuted} size={13} /> : null}
    </View>
  );
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden" }]}>
        <Sheen c={c} />
        {finished ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? t("Hide steps") : t("Plan, all {total} steps done. Show steps", { total: items.length })}
            onPress={() => setOpen((v) => !v)}
            style={(s) => [{ padding: 12, backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.03) : "transparent" }, ease]}
          >
            {(s) => header(!!(s as Hover).hovered)}
          </Pressable>
        ) : (
          <View style={{ padding: 12 }}>{header(false)}</View>
        )}
        <Collapse open={!finished || open}>
          <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 10 }}>
            <Progress c={c} value={items.length ? done / items.length : 0} color={finished ? c.statusSuccess : c.accent} />
            <View style={{ gap: 6 }}>
              {items.map((entry, i) => {
                const isDone = entry.status === "completed";
                const active = entry.status === "in_progress";
                return (
                  <View key={`${i}:${entry.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
                    <View style={{ width: 16, height: 18, alignItems: "center", justifyContent: "center" }}>
                      {isDone ? (
                        <Icon name="CircleCheck" size={14} color={c.statusSuccess} />
                      ) : active ? (
                        <Dot color={c.accent} live size={6} />
                      ) : (
                        <View style={{ width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: c.border }} />
                      )}
                    </View>
                    <Text
                      style={{
                        flex: 1,
                        color: isDone ? c.foregroundMuted : c.foreground,
                        fontSize: 13,
                        lineHeight: 18,
                        fontWeight: active ? "600" : "400",
                        fontFamily: SANS,
                        textDecorationLine: isDone ? "line-through" : "none",
                      }}
                    >
                      {entry.text}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        </Collapse>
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
          backgroundColor: (s as Hover).hovered ? glass(c).fill : "transparent",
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

/** Every model that took the arena, with its diff and state; a tap opens its worktree chat. */
function ArenaCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof arenaCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const paseo = usePaseo();
  const settings = useSettings(faroSettings);
  const editor = settings.status === "ready" ? settings.values.editor : "vscode";
  const { swarmId, title } = item.data;
  const candidates = useAgents({ where: (a) => a.metadata[SWARM_META.id] === swarmId, orderBy: ["createdAt", "asc"] });
  // The card sits in the judge's chat: its last word is the verdict, when it has one.
  const verdict = useAgent(agentId, (a) => {
    const r = readRecap(a.metadata);
    return r?.next ?? r?.gist ?? null;
  });
  const [copied, flashCopied] = useFlash();
  const [facts, setFacts] = useState<Record<string, ArenaFacts | null>>({});
  const onFacts = useCallback((id: string, f: ArenaFacts | null) => setFacts((m) => (JSON.stringify(m[id]) === JSON.stringify(f) ? m : { ...m, [id]: f })), []);
  /** "Keep" archives the rest, so it asks twice, like Rewind; the timer disarms it after 5 s. */
  const { armed, arm, disarm } = useArm();
  const [armedId, setArmedId] = useState<string | null>(null);
  const [keeping, setKeeping] = useState<string | null>(null);
  const keep = async (winner: AgentRef, model: string) => {
    if (!armed || armedId !== winner.id) {
      setArmedId(winner.id);
      arm();
      return;
    }
    disarm();
    setArmedId(null);
    setKeeping(winner.id);
    // Archiving the agents, not their worktrees: a loser's branch stays on disk until Sweep checks it.
    const others = candidates.filter((r) => r.id !== winner.id);
    const results = await Promise.allSettled(others.map((r) => paseo.agents.ref(r).archive()));
    const failed = results.filter((r) => r.status === "rejected").length;
    setKeeping(null);
    if (failed) toast.error(t("Kept {model}. {n} couldn't be archived.", { model, n: failed }));
    else toast.show(t("Kept {model}. Archived {n}.", { model, n: others.length }));
  };
  const rows = candidates.map((r) => facts[r.id]).filter((f): f is ArenaFacts => !!f);
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 11, paddingBottom: 8 }}>
          <Icon name="Swords" size={14} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Arena · {title}", { title })}</Text>
          {candidates.length ? <Effort c={c} ids={candidates.map((r) => r.id)} models={candidates.length} /> : null}
        </View>
        {candidates.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 12, paddingBottom: 11, fontFamily: SANS }}>{t("The candidates were archived.")}</Text>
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
        {rows.length ? (
          <View style={{ flexDirection: "row", paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: 1, borderTopColor: hairline(c) }}>
            <ArenaLink
              c={c}
              icon={copied ? "Check" : "Copy"}
              label={copied ? t("Copied") : t("Copy summary")}
              tone={copied ? c.statusSuccess : undefined}
              accessibilityLabel={copied ? t("Copied") : t("Copy the arena result as Markdown")}
              onPress={() =>
                void copyText(arenaSummary(t, title, rows, verdict ?? null))
                  .then(flashCopied)
                  .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
              }
            />
          </View>
        ) : null}
      </View>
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
    client.addTimelineRenderer({ kind: DELEGATION_KIND, version: 1, schema: delegationCard, Component: guarded("thread card", ThreadCard) }),
    client.addTimelineRenderer({ kind: PLAN_KIND, version: 1, schema: planCard, Component: guarded("plan card", PlanCard) }),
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
