import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { COUNCIL_META, COUNCIL_RETRY_META, councilAction, type councilCard, type councilStep } from "../shared/contracts";
import { readCouncil, shifted, type CouncilMember, type CouncilRound, type CouncilStage, type CouncilState } from "../shared/council";
import { readRecap } from "../shared/recap";
import { vendorColor } from "./fleet";
import { useT, type Translate } from "./i18n";
import { Chevron, Collapse, useFlash } from "./motion";
import { openAgent, openAgentRef } from "./nav";
import { R, SANS, T, agentBucket, alpha, hairline, type Colors, type Hover } from "./tokens";
import { Chip, Dot, Elapsed, Enter, PixelLoader, Sheen, Sigil, glideFill, listGlass, useEase, useGlide } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const STEPS: ReadonlyArray<{ key: CouncilStage; label: string }> = [
  { key: "positions", label: "Positions" },
  { key: "rebuttals", label: "Rebuttals" },
  { key: "synthesis", label: "Synthesis" },
  { key: "done", label: "Decided" },
];

/** Narrower than this, the stepper keeps only the current label: four squeezed labels read as none. */
const STEPPER_FULL = 380;

function stepIndex(stage: CouncilStage): number {
  return stage === "failed" ? 2 : Math.max(0, STEPS.findIndex((s) => s.key === stage));
}

/** Four dots joined by lines that fill as the council moves on. */
function Stepper({ c, stage, unanimous }: { c: Colors; stage: CouncilStage; unanimous?: boolean }) {
  const t = useT();
  const [width, setWidth] = useState(0);
  const compact = width > 0 && width < STEPPER_FULL;
  const at = stepIndex(stage);
  const failed = stage === "failed";
  const label = (s: (typeof STEPS)[number]) => (unanimous && s.key === "rebuttals" ? t("No rebuttal") : t(s.label));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={t("Stage: {stage}", { stage: failed ? t("unfinished") : label(STEPS[at]!) })}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
    >
      {STEPS.map((s, i) => {
        const done = i < at || stage === "done";
        const current = i === at && stage !== "done";
        const tone = failed && current ? c.statusDanger : done ? c.accent : current ? c.foreground : alpha(c.foreground, 0.25);
        // Compact: the step you are on keeps its word ("Decided" once done), the rest are dots.
        const named = !compact || i === at;
        return (
          <View key={s.key} style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
            {i > 0 ? <View style={{ width: compact ? 8 : 14, height: 1.5, borderRadius: 1, backgroundColor: i <= at ? alpha(c.accent, 0.6) : alpha(c.foreground, 0.12) }} /> : null}
            {current && !failed ? <Dot color={c.accent} live size={6} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone, margin: 3 }} />}
            {named ? (
              <Text numberOfLines={1} style={{ color: current || done ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: current ? "600" : "500", fontFamily: SANS }}>
                {label(s)}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function Confidence({ c, value }: { c: Colors; value: number }) {
  const t = useT();
  const fill = useGlide(value / 100);
  return (
    <View accessibilityLabel={t("Confidence {pct}%", { pct: value })} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 34, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
        <Animated.View style={[glideFill(fill), { height: 4, borderRadius: 2, backgroundColor: c.foreground, opacity: 0.75 }]} />
      </View>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], minWidth: 26, fontFamily: SANS }}>{`${value}%`}</Text>
    </View>
  );
}

/** A seat's lens name ("Skeptic"), in the interface language; the part after the colon is its brief. */
function lensName(lens: string, t: Translate): string {
  return t(lens.split(":")[0]!.trim());
}

/** "B · stance" when the round carries a lettered vote, else the stance alone. */
/** The daemon's answer to a council button, in the interface's language (some carry a path or a model). */
function actionMessage(message: string, t: Translate): string {
  let m = /^Already saved as (.+)\.$/.exec(message);
  if (m) return t("Already saved as {path}.", { path: m[1]! });
  m = /^Saved (.+)\.$/.exec(message);
  if (m) return t("Saved {path}.", { path: m[1]! });
  m = /^Building on (.+)\.$/.exec(message);
  if (m) return t("Building on {lane}.", { lane: m[1]! });
  if (message === "The chair decides without one member.") return t(message);
  m = /^The chair decides without (\d+) members\.$/.exec(message);
  if (m) return t("The chair decides without {n} members.", { n: m[1]! });
  return t(message);
}

function sideText(r: CouncilRound): string {
  const stance = r.stance?.trim() ?? "";
  return r.vote && /^[A-H]$/.test(r.vote) ? `${r.vote} · ${stance}` : stance;
}

function MemberRow({ c, member, stage, first }: { c: Colors; member: CouncilMember; stage: CouncilStage; first: boolean }) {
  const t = useT();
  const agent = useAgent(member.id);
  const ease = useEase("background-color, transform");
  const running = !!agent && agentBucket(agent) === "running";
  const latest = member.rounds[1] ?? member.rounds[0] ?? null;
  const failed = !!latest?.failed && !running;
  const lens = lensName(member.lens, t);
  const why = member.lens.split(":")[1];
  const moved = shifted(member);
  // What it held before it moved: the badge alone says it changed, not from what.
  const before = moved ? member.rounds[0] : undefined;
  const doing = stage === "rebuttals" ? t("rebutting") : t("thinking");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${lens}. ${member.lane}. ${latest?.stance ?? (running ? doing : t("no stance yet"))}`}
      accessibilityHint={why?.trim()}
      disabled={!agent}
      onPress={() => agent && openAgentRef(agent.ref)}
    >
      {(st) => (
        <View
          style={[
            {
              flexDirection: "row",
              gap: 11,
              paddingVertical: 10,
              paddingHorizontal: 12,
              borderTopWidth: first ? 0 : 1,
              borderTopColor: hairline(c),
              backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.035) : "transparent",
              transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
            },
            ease,
          ]}
        >
          <View style={{ paddingTop: 1 }}>
            <Sigil seed={member.id} size={24} role="council" dim={failed} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS, flexShrink: 1 }}>
                {lens}
              </Text>
              <View style={{ width: 6, height: 6, borderRadius: 1.5, backgroundColor: vendorColor(member.vendor) }} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flexShrink: 1, fontFamily: SANS }}>
                {member.lane}
              </Text>
              <View style={{ flex: 1 }} />
              {running ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <PixelLoader color={c.accent} size={2} />
                  <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{doing}</Text>
                </View>
              ) : latest?.confidence != null ? (
                <Confidence c={c} value={latest.confidence} />
              ) : null}
            </View>
            {latest?.stance ? (
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                {latest.vote && /^[A-H]$/.test(latest.vote) ? (
                  <View accessibilityLabel={t("Votes {vote}", { vote: latest.vote })} style={{ marginTop: 1, width: 18, height: 18, borderRadius: R.badge, backgroundColor: alpha(c.foreground, 0.08), alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "700", fontFamily: SANS }}>{latest.vote}</Text>
                  </View>
                ) : null}
                <Text numberOfLines={2} style={{ flex: 1, color: c.foreground, opacity: 0.86, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
                  {latest.stance}
                </Text>
              </View>
            ) : failed ? (
              <Text style={{ color: c.statusDanger, fontSize: 12, fontFamily: SANS }}>{t("No answer this round")}</Text>
            ) : !running ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Waiting")}</Text>
            ) : null}
            {moved ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, height: 18, borderRadius: R.chip, backgroundColor: alpha(c.accent, 0.14) }}>
                  <Icon name="RefreshCw" size={10} color={c.accent} />
                  <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{t("changed mind")}</Text>
                </View>
                {before?.stance ? (
                  <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, opacity: 0.8, fontSize: 11.5, fontFamily: SANS }}>
                    {before.confidence != null
                      ? t("Was: {stance} ({pct}%)", { stance: sideText(before), pct: before.confidence })
                      : t("Was: {stance}", { stance: sideText(before) })}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {/* Says the row opens that member's chat; kept (transparent) when it can't, so rows line up. */}
          <View style={{ alignSelf: "center" }}>
            <Icon name="ChevronRight" size={13} color={agent ? alpha(c.foregroundMuted, (st as Hover).hovered ? 1 : 0.7) : "transparent"} />
          </View>
        </View>
      )}
    </Pressable>
  );
}

function footer(state: CouncilState, t: Translate): string {
  switch (state.stage) {
    case "positions":
      return t("Members answer alone. Chair: {chair}.", { chair: state.chair });
    case "rebuttals":
      return t("Each reads the others, unsigned, and holds or changes.");
    case "synthesis":
      return state.unanimous ? t("Unanimous, so no rebuttal. {chair} is writing the decision…", { chair: state.chair }) : t("{chair} is writing the decision…", { chair: state.chair });
    case "done":
      return t("Decision below.");
    case "failed":
      return t("No decision. Open a member to see why.");
  }
}

/** Some members answered this round and some haven't: the user may stop waiting on the rest. */
export function canForce(state: CouncilState): boolean {
  const round = state.stage === "positions" ? 0 : state.stage === "rebuttals" ? 1 : -1;
  if (round < 0) return false;
  const pending = state.members.some((m) => !m.rounds[round]);
  const heard = state.members.some((m) => (m.rounds[round] && !m.rounds[round]!.failed) || (round === 1 && m.rounds[0] && !m.rounds[0].failed));
  return pending && heard;
}

// ── Summary and effort ────────────────────────────────────────────────────────────────────────

/** Each member's last answer that says something: round two if it gave one, else round one. */
function finalRound(m: CouncilMember): CouncilRound | null {
  const r = m.rounds[1] && !m.rounds[1].failed ? m.rounds[1] : m.rounds[0];
  return r && !r.failed && r.stance ? r : null;
}

const sideKey = (r: CouncilRound) => (r.vote && /^[A-H]$/.test(r.vote) ? r.vote : (r.stance ?? "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim());

/**
 * The council as Markdown for a doc or a PR: the question, every vote, the side with the most
 * members (ties go to the higher summed confidence) and who dissented. The chair's decision text
 * lives in its reply, not in this state, so the count is Faro's own, like the tally it sends.
 */
export function councilSummary(state: CouncilState, t: Translate): string {
  const seat = (m: CouncilMember) => `${lensName(m.lens, t)} (${m.lane})`;
  const conf = (r: CouncilRound) => (r.confidence != null ? ` (${r.confidence}%)` : "");
  const voters = state.members.flatMap((m) => {
    const r = finalRound(m);
    return r ? [{ m, r }] : [];
  });
  const lines = [`## ${t("Council")}: ${state.question.trim()}`, ""];
  if (!voters.length) return [...lines, t("No positions yet.")].join("\n");
  lines.push(`**${t("Votes")}**`, "");
  for (const { m, r } of voters) lines.push(`- ${seat(m)}: ${sideText(r)}${conf(r)}${shifted(m) ? ` · ${t("changed mind")}` : ""}`);
  const sides = new Map<string, typeof voters>();
  for (const v of voters) sides.set(sideKey(v.r), [...(sides.get(sideKey(v.r)) ?? []), v]);
  const weight = (vs: typeof voters) => vs.reduce((n, v) => n + (v.r.confidence ?? 0), 0);
  const [winKey, win] = [...sides.entries()].sort((a, b) => b[1].length - a[1].length || weight(b[1]) - weight(a[1]))[0]!;
  const lead = [...win].sort((a, b) => (b.r.confidence ?? 0) - (a.r.confidence ?? 0))[0]!;
  const heading = state.stage === "done" ? t("Winning stance") : t("Leading stance");
  lines.push("", `**${heading}** (${t("{n} of {total}", { n: win.length, total: voters.length })}): ${sideText(lead.r)}`, "");
  const dissent = voters.filter((v) => sideKey(v.r) !== winKey);
  lines.push(`**${t("Dissent")}**`, "");
  if (!dissent.length) lines.push(`- ${t("None: unanimous.")}`);
  for (const { m, r } of dissent) lines.push(`- ${seat(m)}: ${sideText(r)}${conf(r)}`);
  return lines.join("\n");
}

/** One agent's context share (0–1) reported up, so a card can show the fullest without a hook per id. */
function ContextProbe({ id, onValue }: { id: string; onValue: (id: string, v: number | null) => void }) {
  const v = useAgent(id, (a) => readRecap(a.metadata)?.context ?? null);
  useEffect(() => onValue(id, v ?? null), [id, v, onValue]);
  return null;
}

/**
 * What an answer cost at a glance: rounds (when there are any), how many models, and the fullest
 * context among the agents once a provider reports it. Shared by the council and the arena.
 */
export function Effort({ c, ids, rounds, models }: { c: Colors; ids: readonly string[]; rounds?: number; models: number }) {
  const t = useT();
  const [shares, setShares] = useState<Record<string, number | null>>({});
  const report = useCallback((id: string, v: number | null) => setShares((m) => (m[id] === v ? m : { ...m, [id]: v })), []);
  const known = ids.map((id) => shares[id]).filter((v): v is number => typeof v === "number");
  const peak = known.length ? Math.max(...known) : null;
  const text = effortText(t, { rounds, models, peak });
  return (
    <>
      {ids.map((id) => (
        <ContextProbe key={id} id={id} onValue={report} />
      ))}
      <Text numberOfLines={1} accessibilityLabel={t("Effort: {text}", { text })} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
        {text}
      </Text>
    </>
  );
}

export function effortText(t: Translate, { rounds, models, peak }: { rounds?: number; models: number; peak?: number | null }): string {
  return [
    rounds == null ? null : rounds === 1 ? t("1 round") : t("{n} rounds", { n: rounds }),
    models === 1 ? t("1 model") : t("{n} models", { n: models }),
    peak == null ? null : t("ctx {pct}%", { pct: Math.round(peak * 100) }),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The debate round the council is on, or the rounds it held once past them. */
function roundsOf(state: CouncilState): number {
  if (state.stage === "positions") return 1;
  if (state.stage === "rebuttals") return 2;
  return Math.max(1, ...state.members.map((m) => m.rounds.length));
}

type CouncilVerb = "force" | "implement" | "captain" | "adr" | "retry";

/** Where a copy button was, for a moment after it worked: a green check instead of a toast. */
function CopiedPill({ c }: { c: Colors }) {
  const t = useT();
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel={t("Copied")}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 12, borderRadius: R.chip, backgroundColor: alpha(c.statusSuccess, 0.14) }}
    >
      <Icon name="Check" size={13} color={c.statusSuccess} />
      <Text style={{ color: c.statusSuccess, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>{t("Copied")}</Text>
    </View>
  );
}

/** The card's buttons: stop waiting while it debates, or carry the decision on once it's made. */
function CouncilActions({ c, state, convened, hostId, retried }: { c: Colors; state: CouncilState; convened: boolean; hostId: string; retried: string | null }) {
  const t = useT();
  const act = useRpc(councilAction);
  const toast = useToast();
  const [busy, setBusy] = useState<CouncilVerb | null>(null);
  const [copied, flashCopied] = useFlash();
  // Each follow-up runs once: a second Implement would start a second build of the same decision.
  // The daemon records them on the council, so a reload or another device sees them too; the local
  // copy covers the moment before that metadata arrives.
  const [local, setLocal] = useState<{ saved?: boolean; built?: string; sent?: boolean; again?: string }>({});
  const saved = local.saved || !!state.followUps?.adr;
  const built = local.built ?? state.followUps?.built ?? null;
  const sent = local.sent || !!state.followUps?.captain;
  const again = local.again ?? retried;
  const run = async (action: CouncilVerb) => {
    setBusy(action);
    try {
      const result = await act({ chairId: state.chairId, action });
      toast.show(actionMessage(result.message, t));
      if (action === "adr") setLocal((l) => ({ ...l, saved: true }));
      if (action === "captain") setLocal((l) => ({ ...l, sent: true }));
      if ((action === "implement" || action === "retry") && result.agentId) {
        const id = result.agentId;
        setLocal((l) => (action === "implement" ? { ...l, built: id } : { ...l, again: id }));
        openAgent(id, hostId);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const copy = !state.members.some((m) => finalRound(m)) ? null : copied ? (
    <CopiedPill c={c} />
  ) : (
    <Chip
      c={c}
      icon="Copy"
      label={t("Copy summary")}
      accessibilityLabel={t("Copy the question, votes and dissent as Markdown")}
      onPress={() =>
        void copyText(councilSummary(state, t))
          .then(flashCopied)
          .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)))
      }
    />
  );
  if (state.stage === "failed") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14, paddingBottom: 12 }}>
        {again ? (
          <Chip c={c} icon="ArrowUpRight" label={t("Open new council")} accessibilityLabel={t("Open the council convened again")} onPress={() => openAgent(again, hostId)} />
        ) : (
          <Chip
            c={c}
            icon="RotateCcw"
            label={t("Retry")}
            accessibilityLabel={t("Convene the council again: same question, models and lenses")}
            busy={busy === "retry"}
            disabled={!!busy}
            onPress={() => void run("retry")}
          />
        )}
        {copy}
      </View>
    );
  }
  if (state.stage === "done") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14, paddingBottom: 12 }}>
        {built ? (
          <Chip c={c} icon="ArrowUpRight" label={t("Open build")} accessibilityLabel={t("Open the agent building the decision")} onPress={() => openAgent(built, hostId)} />
        ) : (
          <Chip c={c} icon="Hammer" label={t("Implement")} accessibilityLabel={t("Implement the decision in a new agent")} busy={busy === "implement"} disabled={!!busy} onPress={() => void run("implement")} />
        )}
        {convened ? (
          <Chip
            c={c}
            icon={sent ? "Check" : "Send"}
            label={sent ? t("Sent to captain") : t("Send to captain")}
            busy={busy === "captain"}
            disabled={!!busy || sent}
            onPress={() => void run("captain")}
          />
        ) : null}
        <Chip
          c={c}
          icon={saved ? "Check" : "FileText"}
          label={saved ? t("Saved as ADR") : t("Save as ADR")}
          accessibilityLabel={t("Save the decision to docs/adr")}
          busy={busy === "adr"}
          disabled={!!busy || saved}
          onPress={() => void run("adr")}
        />
        {copy}
      </View>
    );
  }
  const force = canForce(state);
  if (!force && !copy) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14, paddingBottom: 12 }}>
      {force ? (
        <Chip
          c={c}
          icon="FastForward"
          label={t("Decide without the rest")}
          accessibilityLabel={t("Force the synthesis now: members still thinking count as silent")}
          busy={busy === "force"}
          disabled={!!busy}
          onPress={() => void run("force")}
        />
      ) : null}
      {copy}
    </View>
  );
}

/** The council at a glance, in the chair's chat: the question, where the debate is, and each seat. */
export function CouncilCard({ theme, agentId, host }: PluginTimelineItemProps<z.output<typeof councilCard>>) {
  const c = theme.colors;
  const t = useT();
  const raw = useAgent(agentId, (a) => a.metadata[COUNCIL_META.state]);
  const convened = useAgent(agentId, (a) => !!(a as { parentAgentId?: string | null }).parentAgentId) ?? false;
  // The council this one was convened again as, once Retry ran (here or on another device).
  const retried = useAgent(agentId, (a) => {
    const v = a.metadata[COUNCIL_RETRY_META];
    return typeof v === "string" ? v : null;
  });
  const state = readCouncil({ [COUNCIL_META.state]: raw });
  if (!state) return null;
  const live = state.stage !== "done" && state.stage !== "failed";
  const models = new Set([...state.members.map((m) => m.lane), state.chair]).size;
  // Who has answered the round under way; members that failed it don't count.
  const round = state.stage === "positions" ? 0 : state.stage === "rebuttals" ? 1 : -1;
  const answered = round < 0 ? 0 : state.members.filter((m) => m.rounds[round] && !m.rounds[round]!.failed).length;
  return (
    <Enter style={{ ...COLUMN, paddingVertical: 8 }}>
      <View style={[listGlass(c), { borderRadius: R.card, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ padding: 14, paddingBottom: 12, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
            <View style={{ width: 24, height: 24, borderRadius: R.mark, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }}>
              <Icon name="Scale" size={14} color={c.accentForeground} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
              {t("Council · {n} members", { n: state.members.length })}
            </Text>
            <View style={{ flex: 1 }} />
            {round >= 0 ? (
              <Text numberOfLines={1} style={{ color: answered ? c.foreground : c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>
                {t("{n}/{total} answered", { n: answered, total: state.members.length })}
              </Text>
            ) : null}
            <Effort c={c} ids={[...state.members.map((m) => m.id), state.chairId]} rounds={roundsOf(state)} models={models} />
            {live ? (
              <Elapsed since={state.startedAt} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }} />
            ) : state.stage === "done" ? (
              <Icon name="CircleCheck" size={15} color={c.statusSuccess} />
            ) : (
              <Icon name="CircleAlert" size={15} color={c.statusDanger} />
            )}
          </View>
          <Text style={{ color: c.foreground, fontSize: 15.5, lineHeight: 22, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }} numberOfLines={4}>
            {state.question}
          </Text>
          <Stepper c={c} stage={state.stage} unanimous={state.unanimous} />
        </View>
        <View style={{ borderTopWidth: 1, borderTopColor: hairline(c) }}>
          {state.members.map((m, i) => (
            <MemberRow key={m.id} c={c} member={m} stage={state.stage} first={i === 0} />
          ))}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: alpha(c.foreground, 0.025) }}>
          {state.stage === "synthesis" ? <PixelLoader color={c.accent} size={2} /> : <Icon name={state.stage === "done" ? "ArrowDown" : "Info"} size={12} color={c.foregroundMuted} />}
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{footer(state, t)}</Text>
        </View>
        <View style={{ backgroundColor: alpha(c.foreground, 0.025) }}>
          <CouncilActions c={c} state={state} convened={convened} hostId={host.id} retried={retried ?? null} />
        </View>
      </View>
    </Enter>
  );
}

const STEP_TEXT: Record<z.output<typeof councilStep>["step"], { label: string; icon: string }> = {
  brief: { label: "Question and lens", icon: "Scale" },
  rebuttal: { label: "Others' positions, unsigned", icon: "Shuffle" },
  synthesis: { label: "Final positions to the chair", icon: "Gavel" },
};

/** The long message Faro sent in a round, folded to one line; a tap shows it. */
export function CouncilStepLine({ item, theme }: PluginTimelineItemProps<z.output<typeof councilStep>>) {
  const c = theme.colors;
  const t = useT();
  const [open, setOpen] = useState(false);
  const meta = STEP_TEXT[item.data.step];
  const label = t(meta.label);
  return (
    <View style={{ ...COLUMN, paddingVertical: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? t("{label}. Hide message", { label }) : t("{label}. Show message", { label })}
        onPress={() => setOpen((v) => !v)}
      >
        {(st) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, opacity: (st as Hover).hovered || open ? 1 : 0.72 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
            <Icon name={meta.icon} size={12} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{label}</Text>
            <Chevron open={open} color={c.foregroundMuted} size={12} />
            <View style={{ flex: 1, height: 1, backgroundColor: hairline(c) }} />
          </View>
        )}
      </Pressable>
      {/* The gap lives inside the fold, so closing leaves no step behind. */}
      <Collapse open={open}>
        <View style={{ paddingTop: 8 }}>
          <View style={[listGlass(c), { borderRadius: R.card, padding: 14, overflow: "hidden" }]}>
            <Sheen c={c} />
            <Markdown>{item.data.text}</Markdown>
          </View>
        </View>
      </Collapse>
    </View>
  );
}
