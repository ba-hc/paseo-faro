/**
 * The mission contract in the chat and the panel: the contract card, a milestone tracker with the
 * checker's verdicts and the budget, the drift card ("Contract says / It did / Changed"), the
 * evidence report, and a section for the Overview panel. The sheet where you write and confirm it
 * is in `contract-sheet.tsx`; plans, the critic and PRs in `contract-plan.tsx`; questions in
 * `contract-ask.tsx`.
 *
 * Every card is live: it reads the contract and its progress from the lead agent's metadata, so
 * the one card the daemon appends stays right as the mission moves.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import {
  BUDGET_META,
  CONTRACT_META,
  DONE_BY_LABEL,
  DRIFT_META,
  LIMIT_ICON,
  MISSION_EVIDENCE_META,
  MISSION_META,
  budgetShare,
  budgetText,
  counts,
  evidenceCounts,
  readContract,
  readDrift,
  readProgress,
  readSpent,
  vendorFromLabel,
  type Contract,
  type Drift,
  type DoneBy,
  type EvItem,
  type Limit,
  type MsProgress,
  type Progress as MissionProgress,
} from "../shared/contract";
import { contractLimit, driftAction, missionEvidence, type contractCard, type driftCard, type milestoneCard, type missionEvidenceCard } from "../shared/contract-rpc";
import { VendorMark, hasVendorMark } from "./art";
import { useT } from "./i18n";
import { Chevron, Collapse } from "./motion";
import { MONO, SANS, T, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Button, Card, CardFoot, CardHeader, Dot, PixelLoader, Progress, Resolved, Tag, dataMark, ring, useEase } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const WEB = Platform.OS === "web";

// ── What every card reads ─────────────────────────────────────────────────────────────────────

type Checked = { ok: boolean; command: string; at: string } | null;

export type Mission = {
  contract: Contract | null;
  progress: MissionProgress | null;
  drift: Drift | null;
  spent: { tokens?: number; usd?: number } | null;
  evidence: { at: string; check: Checked; confirmed: number[] } | null;
  running: boolean;
};

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The contract and its progress, live from the lead agent's metadata. */
export function useMission(agentId: string): Mission {
  const raw = useAgent(
    agentId,
    (a) => {
      const m = a.metadata as Record<string, unknown>;
      return { c: m[CONTRACT_META] ?? null, p: m[MISSION_META] ?? null, d: m[DRIFT_META] ?? null, b: m[BUDGET_META] ?? null, e: m[MISSION_EVIDENCE_META] ?? null, running: a.status === "running" };
    },
    same,
  );
  return useMemo(() => {
    const e = raw?.e && typeof raw.e === "object" ? (raw.e as Record<string, unknown>) : null;
    return {
      contract: readContract(raw?.c),
      progress: readProgress(raw?.p),
      drift: readDrift({ [DRIFT_META]: raw?.d }),
      spent: readSpent({ [BUDGET_META]: raw?.b }),
      evidence: e && typeof e.at === "string" ? { at: e.at, check: (e.check as Checked) ?? null, confirmed: Array.isArray(e.confirmed) ? (e.confirmed as number[]) : [] } : null,
      running: !!raw?.running,
    };
  }, [raw]);
}

// ── Small pieces ──────────────────────────────────────────────────────────────────────────────

/** A model's mark and name, in a quiet chip: "Opus 5.5". */
export function ModelTag({ c, label, size = 13 }: { c: Colors; label: string; size?: number }) {
  const vendor = vendorFromLabel(label);
  return vendor && hasVendorMark(vendor) ? (
    <View accessibilityLabel={label} style={{ width: size + 2, height: size + 2, alignItems: "center", justifyContent: "center" }}>
      <VendorMark vendor={vendor} size={size} color={c.foregroundMuted} />
    </View>
  ) : (
    <Dot color={c.foregroundMuted} size={6} />
  );
}

const BY_ICON: Record<DoneBy, string> = { test: "FlaskConical", checker: "ShieldCheck", log: "ScrollText", you: "User" };

/** How a "done when" is checked: Test, Checker, Run log or You. */
export function ByTag({ c, by }: { c: Colors; by: DoneBy }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 18, paddingHorizontal: 6, borderRadius: 5, backgroundColor: k.well }}>
      <Icon name={BY_ICON[by]} size={11} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "500", fontFamily: SANS }}>{t(DONE_BY_LABEL[by])}</Text>
    </View>
  );
}

/** The box before a done-when line: empty, done, not confirmed or yours. */
export function OkBox({ c, state }: { c: Colors; state: "ok" | "no" | "you" | "" }) {
  const k = neutral(isLight(c.surface0));
  const fill = state === "ok" ? c.statusSuccess : state === "no" ? c.statusWarning : state === "you" ? alpha(c.accent, 0.16) : "transparent";
  const ink = state === "you" ? c.accent : "#FFFFFF";
  return (
    <View style={{ width: 16, height: 16, marginTop: 1, borderRadius: 5, alignItems: "center", justifyContent: "center", backgroundColor: fill, ...(state ? null : ring(k.line, 1.25)) }}>
      {state === "ok" ? <Icon name="Check" size={10} color={ink} /> : state === "no" ? <Icon name="TriangleAlert" size={10} color={ink} /> : state === "you" ? <Icon name="User" size={10} color={ink} /> : null}
    </View>
  );
}

/** One limit as a chip: on binds, off is struck through and lifted. A tap on a live mission lifts it. */
export function LimitChip({ c, limit, onPress, disabled }: { c: Colors; limit: Limit; onPress?: () => void; disabled?: boolean }) {
  const k = neutral(isLight(c.surface0));
  const body = (hovered: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 24, paddingVertical: 3, paddingHorizontal: 9, borderRadius: 999, backgroundColor: limit.on ? k.well : "transparent", ...ring(limit.on ? k.line2 : hovered ? alpha(c.foreground, 0.22) : k.line) }}>
      <Icon name={limit.on ? LIMIT_ICON[limit.kind] : "LockOpen"} size={12} color={limit.on ? c.foreground : c.foregroundMuted} />
      <Text style={{ flexShrink: 1, minWidth: 0, color: limit.on ? c.foreground : c.foregroundMuted, fontSize: 12, fontFamily: SANS, textDecorationLine: limit.on ? "none" : "line-through" }}>{limit.text}</Text>
    </View>
  );
  if (!onPress) return body(false);
  return (
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: limit.on, disabled }} aria-checked={limit.on} aria-disabled={disabled} accessibilityLabel={limit.text} disabled={disabled} onPress={onPress}>
      {(s) => body(!!(s as Hover).hovered)}
    </Pressable>
  );
}

/** A section label inside a card: icon, name, and whatever sits at the far end. */
export function SectionLabel({ c, icon, children, trailing }: { c: Colors; icon: string; children: string; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 26, marginBottom: 2 }}>
      <Icon name={icon} size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{children}</Text>
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

function DoneWhenList({ c, contract, states }: { c: Colors; contract: Contract; states?: ReadonlyArray<"ok" | "no" | "you" | ""> }) {
  return (
    <View style={{ gap: 2 }}>
      {contract.doneWhen.map((d, i) => (
        <View key={`${i}:${d.text}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 3 }}>
          <OkBox c={c} state={states?.[i] ?? ""} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{d.text}</Text>
          <ByTag c={c} by={d.by} />
        </View>
      ))}
    </View>
  );
}

/** "$2.30 of $8" or "1.2M of 3M". */
function spentText(t: ReturnType<typeof useT>, contract: Contract, spent: Mission["spent"]): string | null {
  const b = contract.budget;
  if (!b || !spent) return null;
  if (b.kind === "usd") return typeof spent.usd === "number" ? t("${a} of ${b}", { a: spent.usd.toFixed(2), b: b.amount }) : null;
  return typeof spent.tokens === "number" ? t("{a}M of {b}M", { a: (spent.tokens / 1_000_000).toFixed(1), b: b.amount }) : null;
}

// ── The milestone tracker ─────────────────────────────────────────────────────────────────────

function StepBox({ c, step, n }: { c: Colors; step: MsProgress; n: number }) {
  const k = neutral(isLight(c.surface0));
  const base = { width: 18, height: 18, marginTop: 1, borderRadius: 6, alignItems: "center" as const, justifyContent: "center" as const };
  if (step.s === "done") return <View style={{ ...base, backgroundColor: c.foreground }}><Icon name="Check" size={11} color={c.surface0} /></View>;
  if (step.s === "run") return <View style={base}><PixelLoader color={c.accent} size={2} /></View>;
  if (step.s === "check") return <View style={{ ...base, backgroundColor: alpha(c.accent, 0.16) }}><Icon name="ShieldCheck" size={11} color={c.accent} /></View>;
  if (step.s === "drift") return <View style={{ ...base, backgroundColor: c.statusDanger }}><Icon name="TriangleAlert" size={11} color="#FFFFFF" /></View>;
  return (
    <View style={{ ...base, ...ring(k.line, 1.25) }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{n}</Text>
    </View>
  );
}

function Verdict({ c, contract, step }: { c: Colors; contract: Contract; step: MsProgress }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const checker = contract.checker ?? "";
  if (step.s === "check") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 9, backgroundColor: k.well, borderLeftWidth: 2, borderLeftColor: c.accent }}>
        {checker ? <ModelTag c={c} label={checker} /> : null}
        <Text ref={WEB ? dataMark("data-faro-shimmer", true) : undefined} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          {t("{who} is reading the diff against the contract…", { who: checker || t("The checker") })}
        </Text>
      </View>
    );
  }
  const v = step.v;
  if (!v) return null;
  const tone = v.v === "drift" && !v.fixed ? c.statusDanger : v.v === "note" ? c.statusWarning : v.v === "ok" ? c.statusSuccess : c.statusWarning;
  const tag = v.v === "ok" ? <Tag c={c} tone={c.statusSuccess} icon="ShieldCheck" label={t("Matches")} /> : v.v === "note" ? <Tag c={c} tone={c.statusWarning} label={v.fixed ? t("1 note · fixed") : t("1 note")} /> : <Tag c={c} tone={v.fixed ? c.statusSuccess : c.statusDanger} label={v.fixed ? t("Drift · resolved") : t("Drift")} />;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7, marginTop: 4, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 9, backgroundColor: k.well, borderLeftWidth: 2, borderLeftColor: tone }}>
      {checker ? <View style={{ paddingTop: 2 }}><ModelTag c={c} label={checker} /></View> : null}
      <Text selectable style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{v.text}</Text>
      <View style={{ flexShrink: 0 }}>{tag}</View>
    </View>
  );
}

/**
 * The milestones of a running mission: where it is, who does each, what the checker said, and how
 * much of the budget is gone. `compact` drops the verdict lines (the panel's list).
 */
export function MissionTracker({ c, mission, compact }: { c: Colors; mission: Mission; compact?: boolean }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const { contract, progress } = mission;
  if (!contract || !progress) return null;
  const n = counts(progress);
  const share = budgetShare(contract.budget, mission.spent);
  const spent = spentText(t, contract, mission.spent);
  return (
    <View style={{ borderRadius: 12, paddingTop: 8, paddingHorizontal: 10, paddingBottom: 4, backgroundColor: k.well, ...ring(k.line2) }}>
      {compact ? null : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minHeight: 24, marginBottom: 2 }}>
          <Icon name="Flag" size={14} color={c.accent} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{t("Mission · {n} of {total}", { n: n.done, total: n.total })}</Text>
          <View style={{ flex: 1 }} />
          {share !== null && spent ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <View style={{ width: 84 }}>
                <Progress c={c} value={Math.min(1, share)} color={share >= 0.8 ? c.statusWarning : c.foregroundMuted} />
              </View>
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{spent}</Text>
            </View>
          ) : null}
        </View>
      )}
      {contract.milestones.map((m, i) => {
        const step = progress.ms[i] ?? { s: "wait" as const };
        const now = step.s === "run";
        return (
          <View key={`${i}:${m.text}`} style={{ flexDirection: "row", gap: 9, paddingVertical: 6, borderTopWidth: i === 0 && compact ? 0 : i === 0 ? 0 : 1, borderTopColor: k.line2 }}>
            <StepBox c={c} step={step} n={i + 1} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <Text style={{ flex: 1, minWidth: 0, color: step.s === "wait" ? c.foregroundMuted : c.foreground, fontSize: 12.5, lineHeight: 18, fontWeight: now ? "500" : "400", fontFamily: SANS }}>{m.text}</Text>
                {m.owner ? <View style={{ paddingTop: 2, opacity: 0.85 }}><ModelTag c={c} label={m.owner} /></View> : null}
              </View>
              {compact ? null : <Verdict c={c} contract={contract} step={step} />}
            </View>
          </View>
        );
      })}
    </View>
  );
}

// ── The contract card ─────────────────────────────────────────────────────────────────────────

function confirmedAt(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The contract at the top of the lead's chat: folded to a line, open to done-when, limits and checker. */
export function ContractCard({ theme, agentId }: PluginTimelineItemProps<z.output<typeof contractCard>>) {
  const c = theme.colors;
  const t = useT();
  const mission = useMission(agentId);
  const [open, setOpen] = useState(false);
  const ease = useEase("background-color", 120);
  const k = neutral(isLight(c.surface0));
  const contract = mission.contract;
  if (!contract) return null;
  const on = contract.limits.filter((l) => l.on).length;
  const sub = [t("{n} milestones", { n: contract.milestones.length }), contract.budget ? budgetText(contract.budget) : null, t("{n} limits", { n: on })].filter(Boolean).join(" · ");
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} accessibilityLabel={open ? t("Fold the mission contract") : t("Open the mission contract")} onPress={() => setOpen((v) => !v)}>
          {(s) => (
            <View style={[{ backgroundColor: (s as Hover).hovered ? k.hover : "transparent" }, ease]}>
              <CardHeader
                c={c}
                icon="Handshake"
                iconColor={c.accent}
                title={t("Mission contract")}
                sub={sub}
                trailing={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("Confirmed {time}", { time: confirmedAt(contract.at) })} />
                    <Chevron open={open} color={c.foregroundMuted} size={13} />
                  </View>
                }
              />
            </View>
          )}
        </Pressable>
        <View style={{ paddingHorizontal: 14, paddingBottom: open ? 0 : 12 }}>
          <MissionTracker c={c} mission={mission} />
        </View>
        <Collapse open={open}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 18, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14 }}>
            <View style={{ flexGrow: 1, flexBasis: 280, minWidth: 0 }}>
              <SectionLabel c={c} icon="Target">{t("Done when")}</SectionLabel>
              <DoneWhenList c={c} contract={contract} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 10 }}>
              <View>
                <SectionLabel c={c} icon="Lock">{t("Limits")}</SectionLabel>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {contract.limits.map((l, i) => (
                    <LimitChip key={`${i}:${l.text}`} c={c} limit={l} />
                  ))}
                </View>
              </View>
              {contract.checker ? (
                <View>
                  <SectionLabel c={c} icon="ShieldCheck">{t("Checker")}</SectionLabel>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <ModelTag c={c} label={contract.checker} />
                    <Text style={{ color: c.foreground, fontSize: 12, fontFamily: SANS }}>{contract.checker}</Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{contract.stopOnDrift ? `· ${t("stops on drift")}` : ""}</Text>
                  </View>
                </View>
              ) : null}
            </View>
          </View>
        </Collapse>
      </Card>
    </View>
  );
}

/** One small card each time a milestone is done: the chat is append-only, so each one says its own. */
export function MilestoneCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof milestoneCard>>) {
  const c = theme.colors;
  const t = useT();
  const mission = useMission(agentId);
  const { contract, progress } = mission;
  const step = progress?.ms[item.data.index];
  if (!contract || !progress || !step || (step.s !== "done" && step.s !== "check" && step.s !== "drift")) return null;
  const text = contract.milestones[item.data.index]?.text ?? "";
  const v = step.v;
  const tag = step.s === "check" ? t("checking…") : step.s === "drift" ? t("drift") : v?.v === "note" ? t("1 note") : v?.v === "drift" ? t("drift · resolved") : v ? t("matches") : "";
  const tone = step.s === "drift" ? c.statusDanger : step.s === "check" ? c.accent : v?.v === "note" ? c.statusWarning : c.statusSuccess;
  return (
    <View style={[COLUMN, { paddingVertical: 2 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4 }}>
        <Icon name={step.s === "drift" ? "TriangleAlert" : step.s === "check" ? "ShieldCheck" : "CircleCheck"} size={13} color={tone} />
        <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
          {t("Milestone {n} of {total}: {text}", { n: item.data.index + 1, total: contract.milestones.length, text })}
        </Text>
        {tag ? <Text style={{ color: tone, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{tag}</Text> : null}
      </View>
    </View>
  );
}

// ── The drift card ────────────────────────────────────────────────────────────────────────────

/** The three answers to a drift: back to the plan, allow it for this mission, stop. */
export function DriftActions({ c, agentId, drift, compact }: { c: Colors; agentId: string; drift: Drift; compact?: boolean }) {
  const t = useT();
  const toast = useToast();
  const act = useRpc(driftAction);
  const [busy, setBusy] = useState<"back" | "allow" | "stop" | null>(null);
  const run = async (action: "back" | "allow" | "stop") => {
    if (busy) return;
    setBusy(action);
    try {
      const r = await act({ agentId, action, at: drift.at });
      if (r.ok) toast.show(r.message);
      else toast.error(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button c={c} size="sm" variant="primary" icon="Undo2" label={t("Back to the plan")} busy={busy === "back"} disabled={!!busy && busy !== "back"} onPress={() => void run("back")} />
      {drift.allow && drift.limit !== null ? (
        <Button c={c} size="sm" variant="secondary" icon="LockOpen" label={compact ? t("Allow for this mission") : t("Allow {what} for this mission", { what: drift.allow })} busy={busy === "allow"} disabled={!!busy && busy !== "allow"} onPress={() => void run("allow")} />
      ) : null}
      <View style={{ flex: 1 }} />
      <Button c={c} size="sm" variant="ghost" label={t("Stop the mission")} busy={busy === "stop"} disabled={!!busy && busy !== "stop"} onPress={() => void run("stop")} />
    </>
  );
}

/** The three lines of a drift: what the contract says, what it did, what changed. */
export function DriftFacts({ c, drift }: { c: Colors; drift: Drift }) {
  const t = useT();
  const rows: Array<[string, string, boolean]> = [
    [t("Contract says"), drift.says, false],
    [t("It did"), drift.did, true],
    [t("Changed"), drift.changed, false],
  ];
  return (
    <View style={{ gap: 6 }}>
      {rows.map(([label, text, mono]) => (
        <View key={label} style={{ flexDirection: "row", gap: 8 }}>
          <Text style={{ width: 100, color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{label}</Text>
          <Text selectable style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: mono ? MONO : SANS }}>{text}</Text>
        </View>
      ))}
    </View>
  );
}

const DRIFT_LABEL: Record<Exclude<Drift["state"], "open">, string> = { back: "Back to the plan", allowed: "Allowed for this mission", stopped: "Stopped the mission" };

/** "Stopped: it drifted from the plan". It folds to one line once you chose, on every device. */
export function DriftCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof driftCard>>) {
  const c = theme.colors;
  const t = useT();
  const mission = useMission(agentId);
  const drift = mission.drift;
  // An older card stays folded: only the drift on the agent now is live.
  const current = !!drift && drift.at === item.data.at;
  if (!current) {
    return (
      <View style={[COLUMN, { paddingVertical: 2 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4, opacity: 0.7 }}>
          <Icon name="Compass" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("Off the plan · handled")}</Text>
        </View>
      </View>
    );
  }
  if (drift.state !== "open") {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <Resolved c={c} icon="Compass" label={t("Off the plan · {what}", { what: t(DRIFT_LABEL[drift.state]) })} />
      </View>
    );
  }
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} tone={c.statusDanger} padded={false}>
        <CardHeader c={c} icon="Compass" iconColor={c.statusDanger} title={t("Stopped: it drifted from the plan")} trailing={<Tag c={c} tone={c.statusDanger} label={t("Paused")} />} />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12 }}>
          <DriftFacts c={c} drift={drift} />
        </View>
        <CardFoot c={c} style={{ borderTopWidth: 0, paddingTop: 0 }}>
          <DriftActions c={c} agentId={agentId} drift={drift} />
        </CardFoot>
      </Card>
    </View>
  );
}

// ── The evidence report ───────────────────────────────────────────────────────────────────────

/** Reads the report from the daemon; it is built from what ran, so it is asked for, not stored. */
export function useEvidence(agentId: string, enabled: boolean) {
  const read = useRpc(missionEvidence);
  const [state, setState] = useState<{ items: EvItem[]; url: string | null } | null>(null);
  const [version, setVersion] = useState(0);
  const live = useRef(true);
  /** The newest read wins: a slow read for an older agent or state must not overwrite it. */
  const seq = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    // A different lead's evidence is not this lead's evidence.
    seq.current++;
    setState(null);
    setVersion(0);
  }, [agentId]);
  const act = async (action: "read" | "proof" | "confirm" | "pr", index?: number, all?: boolean) => {
    const mine = ++seq.current;
    const r = await read({ agentId, action, ...(index !== undefined ? { index } : {}), ...(all ? { all } : {}) });
    if (live.current && mine === seq.current) {
      setState({ items: r.items as EvItem[], url: r.url });
      setVersion((v) => v + 1);
    }
    return r;
  };
  return { state, act, version, enabled };
}

function EvidenceRows({ c, contract, items, onProof, busy }: { c: Colors; contract: Contract; items: readonly EvItem[]; onProof: (i: number) => void; busy: number | null }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ borderRadius: 12, overflow: "hidden", ...ring(k.line2) }}>
      {contract.doneWhen.map((d, i) => {
        const x = items[i];
        if (!x) return null;
        return (
          <View key={`${i}:${d.text}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9, paddingHorizontal: 12, borderTopWidth: i ? 1 : 0, borderTopColor: k.line2, backgroundColor: x.state === "no" ? alpha(c.statusWarning, 0.08) : "transparent" }}>
            <View style={{ width: 20, height: 20, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: x.state === "ok" ? c.statusSuccess : x.state === "no" ? c.statusWarning : alpha(c.accent, 0.16) }}>
              <Icon name={x.state === "ok" ? "Check" : x.state === "no" ? "TriangleAlert" : "User"} size={11} color={x.state === "you" ? c.accent : "#FFFFFF"} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", lineHeight: 17, fontFamily: SANS }}>{d.text}</Text>
              <Text selectable style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, marginTop: 1, fontFamily: x.state === "ok" ? MONO : SANS }}>
                {x.state === "no" ? <Text style={{ color: c.statusWarning, fontWeight: "600", fontFamily: SANS }}>{t("Not confirmed")}. </Text> : x.state === "you" ? <Text style={{ color: accentInk(c), fontWeight: "600", fontFamily: SANS }}>{t("Yours to check")}. </Text> : null}
                {x.state === "you" ? null : x.detail}
              </Text>
            </View>
            <ByTag c={c} by={d.by} />
            {x.askable ? <Button c={c} size="xs" variant="secondary" label={t("Ask for proof")} busy={busy === i} disabled={busy !== null && busy !== i} onPress={() => onProof(i)} /> : null}
          </View>
        );
      })}
    </View>
  );
}

/** What a finished mission proves, each "done when" confirmed, not confirmed or yours. */
export function EvidenceCard({ theme, agentId }: PluginTimelineItemProps<z.output<typeof missionEvidenceCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const mission = useMission(agentId);
  const ev = useEvidence(agentId, true);
  const [busy, setBusy] = useState<number | "all" | "pr" | null>(null);
  const confirmedKey = (mission.evidence?.confirmed ?? []).join(",");
  // Read once it is on screen, and again when something that changes it does (a confirm, a check).
  useEffect(() => {
    if (mission.contract) void ev.act("read").catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!mission.contract, confirmedKey, mission.progress?.st, mission.evidence?.at]);
  const contract = mission.contract;
  if (!contract) return null;
  const items = ev.state?.items ?? [];
  const n = evidenceCounts(items);
  const run = async (key: number | "all" | "pr", job: () => Promise<{ message: string }>) => {
    setBusy(key);
    try {
      const r = await job();
      if (r.message) toast.show(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const progress = mission.progress ? counts(mission.progress) : null;
  const spent = spentText(t, contract, mission.spent);
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} padded={false}>
        <CardHeader
          c={c}
          icon="ShieldCheck"
          iconColor={c.accent}
          title={t("Evidence report")}
          sub={t("each “done when”, with what proves it")}
          trailing={items.length ? <Tag c={c} tone={n.ok === n.total ? c.statusSuccess : c.statusWarning} label={t("{ok} of {total} confirmed", { ok: n.ok, total: n.total })} /> : null}
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 10 }}>
          {items.length ? <EvidenceRows c={c} contract={contract} items={items} busy={typeof busy === "number" ? busy : null} onProof={(i) => void run(i, () => ev.act("proof", i))} /> : <PixelLoader color={c.foregroundMuted} size={2} />}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, columnGap: 16 }}>
            {spent ? <Meta c={c} icon="Coins" text={`${spent}${budgetShare(contract.budget, mission.spent) !== null ? ` · ${Math.round((budgetShare(contract.budget, mission.spent) ?? 0) * 100)}%` : ""}`} /> : null}
            {progress ? <Meta c={c} icon="Flag" text={t("{n} of {total} milestones", { n: progress.done, total: progress.total })} /> : null}
            {mission.progress && contract.checker ? <Meta c={c} icon="ShieldCheck" text={t("{who} flagged {n}", { who: contract.checker, n: mission.progress.ms.filter((m) => m.v && m.v.v !== "ok").length })} /> : null}
            <Meta c={c} icon="Lock" text={contract.limits.some((l) => !l.on) ? t("a limit was lifted") : t("limits held")} />
          </View>
        </View>
        <CardFoot c={c}>
          <Button c={c} size="sm" variant="primary" icon="GitPullRequest" label={t("Open draft PR")} accessibilityLabel={t("Open a draft pull request: pushes this branch")} tip={t("Pushes this branch and opens a draft PR")} busy={busy === "pr"} disabled={busy !== null && busy !== "pr"} onPress={() => void run("pr", () => ev.act("pr"))} />
          <Button c={c} size="sm" variant="secondary" label={t("Confirm the rest")} busy={busy === "all"} disabled={busy !== null && busy !== "all"} onPress={() => void run("all", () => ev.act("confirm", undefined, true))} />
          <View style={{ flex: 1 }} />
        </CardFoot>
        {ev.state?.url ? (
          <Text selectable style={{ color: c.foregroundMuted, fontSize: T.micro, paddingHorizontal: 14, paddingBottom: 10, fontFamily: MONO }}>{ev.state.url}</Text>
        ) : null}
      </Card>
    </View>
  );
}

function Meta({ c, icon, text }: { c: Colors; icon: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Icon name={icon} size={12} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{text}</Text>
    </View>
  );
}

// ── The panel section ─────────────────────────────────────────────────────────────────────────

/**
 * The mission in the Overview panel: milestones, done-when with how each stands, and the limits
 * with a tap to lift one. Renders nothing for an agent with no contract. The lead drops it into
 * the panel with one line: `<MissionSection c={c} agentId={lead.id} />`.
 */
export function MissionSection({ c, agentId }: { c: Colors; agentId: string }) {
  const t = useT();
  const toast = useToast();
  const lift = useRpc(contractLimit);
  const mission = useMission(agentId);
  const ev = useEvidence(agentId, false);
  const done = mission.progress?.st === "done";
  useEffect(() => {
    if (done) void ev.act("read").catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, (mission.evidence?.confirmed ?? []).join(","), mission.evidence?.at]);
  const [busy, setBusy] = useState<number | null>(null);
  const { contract, progress } = mission;
  if (!contract || !progress) return null;
  const states = done && ev.state ? ev.state.items.map((x) => x.state) : undefined;
  const toggle = async (i: number) => {
    setBusy(i);
    try {
      const r = await lift({ agentId, index: i, on: !contract.limits[i]!.on });
      toast.show(r.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name="Flag" size={14} color={c.accent} />
        <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "500", fontFamily: SANS }}>{t("Mission")}</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: MONO }}>.faro/mission.md</Text>
      </View>
      <MissionTracker c={c} mission={mission} compact />
      <View>
        <SectionLabel c={c} icon="Target">{t("Done when")}</SectionLabel>
        <DoneWhenList c={c} contract={contract} states={states} />
      </View>
      <View>
        <SectionLabel c={c} icon="Lock" trailing={contract.checker ? <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><ModelTag c={c} label={contract.checker} /><Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("watching")}</Text></View> : null}>
          {t("Limits")}
        </SectionLabel>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {contract.limits.map((l, i) => (
            <LimitChip key={`${i}:${l.text}`} c={c} limit={l} disabled={busy !== null || progress.st === "done" || progress.st === "stopped"} onPress={() => void toggle(i)} />
          ))}
        </View>
      </View>
    </View>
  );
}
