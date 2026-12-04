import { useAgent, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { CriticPanel, usePlanView } from "../contract-plan";
import { useT } from "../i18n";
import { DoneReviewing, useReviewLoad } from "../load";
import { useFlash } from "../motion";
import { PROOF_LABELS, type BlastRadiusReport, type InterrogateReport, type ProofLevel } from "../../shared/pstack";
import { MONO, R, SANS, T, agentBucket, ago, alpha, bucketTone, inkOn, isLight, legible, modelLabel, neutral, type Colors, type Hover } from "../tokens";
import { Button, Dot, Mark, PixelLoader, dataAttr, edge, ring, soft, useEase, useReducedMotion } from "../ui";
import { depthTokens } from "../ui/depth";
import type { TrustKind } from "./types";

const WEB = Platform.OS === "web";

export function AgentLine({ agentRef, c, onOpen }: { agentRef: AgentRef; c: Colors; onOpen: (id: string, host: string) => void }) {
  const t = useT();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Open {title}", { title: agent.title ?? t("agent") })}
      onPress={() => onOpen(agent.id, agent.hostId)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        minHeight: 44,
        paddingVertical: 7,
        paddingHorizontal: 8,
        paddingLeft: agent.parentAgentId ? 24 : 8,
        borderRadius: 10,
        backgroundColor: (s as Hover).hovered ? neutral(isLight(c.surface0)).hover : "transparent",
      })}
    >
      <Mark seed={agent.id} size={18} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
          {agent.title?.trim() || t("Untitled")}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
          {`${modelLabel(agent.provider, agent.model)}  ·  ${t(tone.label).toLowerCase()}  ·  ${t(ago(agent.lastActivityAt))}`}
        </Text>
      </View>
      <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
    </Pressable>
  );
}

/** Rewind's own pill: amber so it never reads as one more routine action, and filled once armed. */
export function CautionChip({
  c,
  label,
  armed,
  busy,
  disabled,
  onPress,
  accessibilityLabel,
}: {
  c: Colors;
  label: string;
  armed: boolean;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const tone = c.statusWarning;
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: off, busy }} aria-disabled={off} aria-busy={busy} disabled={off} hitSlop={9} onPress={onPress}>
      {(st) => {
        const ink = armed ? inkOn(tone) : tone;
        return (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              height: 26,
              paddingHorizontal: 11,
              borderRadius: R.chip,
              backgroundColor: armed ? tone : alpha(tone, !off && (st as Hover).hovered ? 0.2 : 0.12),
              opacity: disabled && !busy ? 0.45 : 1,
            }}
          >
            {busy ? <PixelLoader color={ink} size={2} /> : <Icon name="Undo2" size={13} color={ink} />}
            <Text numberOfLines={1} style={{ color: armed ? ink : c.foreground, fontSize: 12, fontWeight: armed ? "600" : "500", fontFamily: SANS }}>
              {label}
            </Text>
          </View>
        );
      }}
    </Pressable>
  );
}

/** A soft tinted card for what waits on you in the panel: repo trust. */
export function Notice({ c, tone, icon, title, trailing, children }: { c: Colors; tone: string; icon: string; title: string; trailing?: ReactNode; children?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 12, backgroundColor: soft(c, tone) }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name={icon} size={16} color={tone} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 18 }}>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
          {trailing}
        </View>
        {children}
      </View>
    </View>
  );
}

/** What was checked: green, amber, or a quiet well when nothing ran yet. */
export function TrustCard({ c, kind, title, body, age, children }: { c: Colors; kind: TrustKind; title: string; body: string; age?: string; children?: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  const tone = kind === "ok" ? c.statusSuccess : kind === "none" ? c.foregroundMuted : c.statusWarning;
  const icon = kind === "ok" ? "ShieldCheck" : kind === "none" ? "CircleDashed" : "ShieldAlert";
  return (
    <View
      accessibilityLabel={`${title}. ${body}`}
      style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 12, ...(kind === "none" ? { backgroundColor: k.well, ...ring(k.line2) } : { backgroundColor: soft(c, tone) }) }}
    >
      <Icon name={icon} size={18} color={tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
          {age ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{age}</Text> : null}
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{body}</Text>
        {children ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>{children}</View> : null}
      </View>
    </View>
  );
}

/** The one next step to ship: a quiet outlined row that lifts its fill on hover and presses in. */
export function ShipCard({ c, icon, title, sub, busy, disabled, onPress, accessibilityLabel }: { c: Colors; icon: string; title: string; sub: string; busy: boolean; disabled: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("transform, background-color", 180);
  const off = busy || disabled;
  return (
    <Pressable
      ref={WEB ? (dataAttr("data-faro-glow", "") as never) : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${title}. ${sub}`}
      accessibilityState={{ disabled: off, busy }} aria-disabled={off} aria-busy={busy}
      disabled={off}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        minHeight: 44,
        paddingVertical: 11,
        paddingHorizontal: 12,
        borderRadius: 12,
        ...ring(k.line),
        backgroundColor: !off && (st as Hover).hovered ? k.hover : "transparent",
        opacity: disabled && !busy ? 0.5 : 1,
        transform: [{ scale: !off && (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={17} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{sub}</Text>
      </View>
      {busy ? <PixelLoader color={c.foregroundMuted} size={2} /> : <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
    </Pressable>
  );
}

/** Keeps showing the last value while a Collapse folds shut, so a closing diff never empties first. */
export function Held<V>({ value, children }: { value: V | null; children: (value: V) => ReactNode }) {
  const last = useRef(value);
  if (value !== null) last.current = value;
  return last.current === null ? null : <>{children(last.current)}</>;
}

/** A commit: a tap copies its hash, and its time turns into a green check for a moment to say so. */
export function CommitRow({ c, commit, onCopy }: { c: Colors; commit: { hash: string; subject: string; relative: string }; onCopy: (text: string) => Promise<boolean> }) {
  const t = useT();
  const [copied, flash] = useFlash();
  const fade = useEase("opacity", 120);
  const press = useEase("transform, background-color", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? t("Copied") : t("Copy {hash}: {subject}", { hash: commit.hash, subject: commit.subject })}
      hitSlop={5}
      onPress={() =>
        void onCopy(commit.hash).then((ok) => {
          if (ok) flash();
        })
      }
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 34,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 9,
        backgroundColor: (st as Hover).hovered ? neutral(isLight(c.surface0)).hover : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, press]}
    >
      {(st) => {
        const icon = copied || !!(st as Hover).hovered;
        return (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>{commit.hash}</Text>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
              {commit.subject}
            </Text>
            <View style={{ minWidth: 14, alignItems: "flex-end", justifyContent: "center" }}>
              <Text style={[{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, opacity: icon ? 0 : 1 }, fade]}>{commit.relative.replace(" ago", "")}</Text>
              <View pointerEvents="none" style={[{ position: "absolute", top: 0, bottom: 0, right: 0, justifyContent: "center", opacity: icon ? 1 : 0 }, fade]}>
                <Icon name={copied ? "Check" : "Copy"} size={12} color={copied ? c.statusSuccess : c.foregroundMuted} />
              </View>
            </View>
          </>
        );
      }}
    </Pressable>
  );
}

/** The critic's verdict on the folder's plan, beside Auto-Run. */
export function PlanCritic({ c, cwd, workspaceId }: { c: Colors; cwd: string; workspaceId: string }) {
  const { view, reload } = usePlanView(cwd);
  if (!view || view.critic.state === "none") return null;
  return <CriticPanel c={c} cwd={cwd} workspaceId={workspaceId} critic={view.critic} onChange={() => void reload()} />;
}

/** "Done reviewing" for the lead thread, when it still counts toward your review load. */
export function DoneReviewingRow({ c, id }: { c: Colors; id: string }) {
  const load = useReviewLoad();
  const title = useAgent(id, (a) => a.title ?? null) ?? null;
  if (!load.refs.has(id)) return null;
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
      <DoneReviewing c={c} load={load} id={id} title={title} />
    </View>
  );
}

/** One of the Overview's facts: a muted label column, then the value. */
export function Fact({ c, label, children }: { c: Colors; label: string; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 30, gap: 8 }}>
      <Text style={{ width: 76, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{label}</Text>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>{children}</View>
    </View>
  );
}

/**
 * The panel's sticky primary action (1.25): on a narrow panel (a 375 px phone) the next ship step,
 * Commit or Open a pull request, docks under the scroll on elevated glass, reachable without
 * scrolling past every card. One primary button, 44 px tall for a thumb.
 */
export function ShipBar({
  c,
  icon,
  title,
  sub,
  busy,
  disabled,
  onPress,
  proof,
}: {
  c: Colors;
  icon: string;
  title: string;
  sub: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
  /** 1.25: the pre-ship rigor beside the step, e.g. "L4 · 0 findings"; omitted until one ran. */
  proof?: { level: ProofLevel | null; findings: number | null } | null;
}) {
  const t = useT();
  const light = isLight(c.surface0);
  const k = neutral(light);
  const off = busy || disabled;
  const press = useEase("transform, opacity", 160);
  const reduce = useReducedMotion();
  const proofText = proof ? [proof.level ? `L${proof.level}` : null, proof.findings === null ? null : proof.findings === 1 ? t("1 finding") : t("{n} findings", { n: proof.findings })].filter(Boolean).join(" · ") : "";
  return (
    <View
      testID="faro-panel-shipbar"
      ref={WEB ? (dataAttr("data-faro-depth", "floating") as never) : undefined}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 12,
        paddingTop: 10,
        paddingBottom: 12,
        backgroundColor: k.raised,
        borderTopWidth: 1,
        borderTopColor: k.line2,
        ...edge(depthTokens(c.surface0, c.accent).floating.specular),
      } as ViewStyle}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 16, fontFamily: SANS }}>{sub}</Text>
        {proofText ? (
          <View style={{ flexDirection: "row" }}>
            <View style={{ height: 18, paddingHorizontal: 7, borderRadius: R.badge, justifyContent: "center", backgroundColor: k.well, ...ring(k.line2) }}>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, ...MICRO, fontVariant: ["tabular-nums"] }}>{proofText}</Text>
            </View>
          </View>
        ) : null}
      </View>
      <Pressable
        ref={WEB ? (dataAttr("data-faro-press", "") as never) : undefined}
        accessibilityRole="button"
        accessibilityLabel={proofText ? `${title}. ${sub}. ${proofText}` : `${title}. ${sub}`}
        accessibilityState={{ disabled: off, busy }} aria-disabled={off} aria-busy={busy}
        disabled={off}
        onPress={onPress}
        style={(st) => [{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: 12,
          backgroundColor: c.accent,
          opacity: off ? 0.55 : 1,
          // Presses in on the spring; under reduced motion it stays put (no scale at all).
          transform: [{ scale: !off && !reduce && (st as Hover).pressed ? 0.98 : 1 }],
        } as ViewStyle, press]}
      >
        {busy ? <PixelLoader color={inkOn(c.accent)} /> : <Icon name={icon} size={16} color={inkOn(c.accent)} />}
        <Text numberOfLines={1} style={{ color: inkOn(c.accent), fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
      </Pressable>
    </View>
  );
}

// ── 1.25 Pre-ship rigor: Interrogate and Blast Radius, each run only on your tap ─────────────────

/** Micro-labels: 10.5 px, uppercase, +0.07em tracking. */
const MICRO = { fontSize: 10.5, fontWeight: "600", letterSpacing: 0.07 * 10.5, textTransform: "uppercase", fontFamily: SANS } as const;
const NUM: TextStyle = { fontVariant: ["tabular-nums"] };

type FindingView = Pick<InterrogateReport["findings"][number], "id" | "title" | "vendor" | "command" | "observed" | "verified">;
type RiskView = Pick<BlastRadiusReport["risks"][number], "title" | "location" | "boundary" | "likelihood" | "impact">;
export type InterrogateView = Pick<InterrogateReport, "ranAt" | "droppedCount"> & { findings: readonly FindingView[] };
export type BlastView = Pick<BlastRadiusReport, "ranAt" | "safeBecause" | "proofLevel" | "boundariesChecked" | "cleared"> & { proofCommand?: string; risks: readonly RiskView[] };

/** Only proven findings count: an adversary's claim that didn't reproduce is dropped, never shown as a finding. */
export function provenFindings<F extends { verified: boolean }>(report: { findings: readonly F[] } | null | undefined): F[] {
  return report ? report.findings.filter((f) => f.verified) : [];
}

/** A small tinted badge: a level, a count. Its text is pushed to 4.5:1 against the surface it sits on. */
function Badge({ c, label, tone, accessibilityLabel }: { c: Colors; label: string; tone?: string; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      style={{ height: 20, minWidth: 24, paddingHorizontal: 7, borderRadius: R.badge, alignItems: "center", justifyContent: "center", ...(tone ? { backgroundColor: alpha(tone, 0.14), ...ring(alpha(tone, 0.32)) } : { backgroundColor: k.well, ...ring(k.line2) }) }}
    >
      <Text numberOfLines={1} style={{ color: tone ? legible(tone, c) : c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: SANS, ...NUM }}>
        {label}
      </Text>
    </View>
  );
}

/** One rigor row: icon, name, a badge, a one-line summary, Run, and a body that unfolds on tap. */
function RigorRow({
  c,
  icon,
  name,
  badge,
  summary,
  runLabel,
  busy,
  disabled,
  onRun,
  canExpand,
  children,
}: {
  c: Colors;
  icon: string;
  name: string;
  badge: ReactNode;
  summary: string;
  runLabel: string;
  busy: boolean;
  disabled: boolean;
  onRun: () => void;
  canExpand: boolean;
  children?: ReactNode;
}) {
  const k = neutral(isLight(c.surface0));
  const [open, setOpen] = useState(false);
  const ease = useEase("transform, background-color", 160);
  const reduce = useReducedMotion();
  const expanded = open && canExpand;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 9, minHeight: 32 }}>
        <Pressable
          ref={WEB ? (dataAttr("data-faro-press", "") as never) : undefined}
          accessibilityRole="button"
          accessibilityState={{ expanded, disabled: !canExpand }}
          accessibilityLabel={`${name}. ${summary}`}
          disabled={!canExpand}
          onPress={() => setOpen((v) => !v)}
          style={(st) => [
            {
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 9,
              minHeight: 32,
              paddingHorizontal: 6,
              marginLeft: -6,
              borderRadius: 8,
              backgroundColor: canExpand && (st as Hover).hovered ? k.hover : "transparent",
              transform: [{ scale: canExpand && !reduce && (st as Hover).pressed ? 0.99 : 1 }],
            } as ViewStyle,
            ease,
          ]}
        >
          <Icon name={icon} size={15} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>
            {name}
          </Text>
          {badge}
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, ...NUM }}>
            {summary}
          </Text>
          {canExpand ? (
            <View style={[{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }, ease]}>
              <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />
            </View>
          ) : null}
        </Pressable>
        <Button c={c} size="xs" variant="secondary" icon={busy ? undefined : "Play"} label={runLabel} busy={busy} disabled={disabled} accessibilityLabel={`${runLabel}: ${name}`} onPress={onRun} />
      </View>
      {expanded ? <View style={{ gap: 8, paddingLeft: 24 }}>{children}</View> : null}
    </View>
  );
}

/**
 * The Overview's pre-ship rigor strip (1.25). Interrogate: only verified adversarial findings count, each with
 * the command that reproduced it and what it printed; unproven claims are dropped and only counted. Blast
 * Radius: the proof level (L1 asserted … L5 live repro), one line on why it is safe, the boundaries checked,
 * and the risks against the invariants it cleared. Nothing runs until you tap Run.
 */
export function PreShipRigor({
  c,
  interrogate,
  blast,
  busy,
  onInterrogate,
  onBlast,
  onVerifySetup,
}: {
  c: Colors;
  interrogate: InterrogateView | null;
  blast: BlastView | null;
  busy: "interrogate" | "blast" | "verify" | null;
  onInterrogate: () => void;
  onBlast: () => void;
  onVerifySetup?: () => void;
}) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const proven = provenFindings(interrogate);
  const dropped = interrogate?.droppedCount ?? 0;
  const iSummary = !interrogate
    ? t("Not run yet")
    : [
        proven.length === 0 ? t("No proven finding") : proven.length === 1 ? t("1 proven finding") : t("{n} proven findings", { n: proven.length }),
        dropped ? t("{n} unproven dropped", { n: dropped }) : "",
        t(ago(new Date(interrogate.ranAt).toISOString())),
      ]
        .filter(Boolean)
        .join(" · ");
  const level = blast?.proofLevel ?? null;
  const levelTone = level === null ? undefined : level >= 4 ? c.statusSuccess : level === 3 ? c.accent : c.statusWarning;
  const bSummary = blast ? `${t("Safe because:")} ${blast.safeBecause}` : t("Not run yet");
  return (
    <View
      testID="faro-panel-rigor"
      ref={WEB ? (dataAttr("data-faro-depth", "surface") as never) : undefined}
      style={{ gap: 6, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: k.raised, ...edge(depthTokens(c.surface0, c.accent).surface.shadow) }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 }}>
        <Text style={{ flex: 1, color: c.foregroundMuted, ...MICRO }}>{t("Pre-ship rigor")}</Text>
        {onVerifySetup ? (
          <Button c={c} size="xs" variant="ghost" icon="ClipboardCheck" label={t("Verify setup")} busy={busy === "verify"} disabled={!!busy} accessibilityLabel={t("Write .faro/verify.md for this repository")} onPress={onVerifySetup} />
        ) : null}
      </View>

      <RigorRow
        c={c}
        icon="Crosshair"
        name={t("Interrogate")}
        badge={
          <Badge
            c={c}
            label={interrogate ? String(proven.length) : "–"}
            tone={interrogate ? (proven.length ? c.statusWarning : c.statusSuccess) : undefined}
            accessibilityLabel={proven.length === 1 ? t("1 proven finding") : t("{n} proven findings", { n: proven.length })}
          />
        }
        summary={iSummary}
        runLabel={interrogate ? t("Run again") : t("Run")}
        busy={busy === "interrogate"}
        disabled={!!busy}
        onRun={onInterrogate}
        canExpand={proven.length > 0 || dropped > 0}
      >
        {proven.map((f) => (
          <View key={f.id} style={{ gap: 4, padding: 9, borderRadius: 9, backgroundColor: k.well, ...ring(k.line2) }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <Icon name="CircleAlert" size={13} color={legible(c.statusWarning, c)} />
              <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>
                {f.title}
              </Text>
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, ...MICRO }}>
                {f.vendor}
              </Text>
            </View>
            <Text style={{ color: c.foregroundMuted, ...MICRO }}>{t("Command")}</Text>
            <Text selectable numberOfLines={2} style={{ color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {f.command}
            </Text>
            <Text style={{ color: c.foregroundMuted, ...MICRO }}>{t("Observed")}</Text>
            <Text selectable numberOfLines={4} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: MONO }}>
              {f.observed}
            </Text>
          </View>
        ))}
        {dropped ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, ...NUM }}>
            {dropped === 1 ? t("1 unproven claim dropped: it didn't reproduce.") : t("{n} unproven claims dropped: they didn't reproduce.", { n: dropped })}
          </Text>
        ) : null}
      </RigorRow>

      <View style={{ height: 1, backgroundColor: k.line2 }} />

      <RigorRow
        c={c}
        icon="Target"
        name={t("Blast radius")}
        badge={
          <Badge
            c={c}
            label={level === null ? "–" : `L${level}`}
            tone={levelTone}
            accessibilityLabel={level === null ? t("No proof level yet") : t("Proof level {n}: {label}", { n: level, label: t(PROOF_LABELS[level]) })}
          />
        }
        summary={bSummary}
        runLabel={blast ? t("Run again") : t("Run")}
        busy={busy === "blast"}
        disabled={!!busy}
        onRun={onBlast}
        canExpand={!!blast}
      >
        {blast ? (
          <>
            <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{`${t(PROOF_LABELS[blast.proofLevel])}${blast.proofCommand ? ` · ${blast.proofCommand}` : ""}`}</Text>
            <Text style={{ color: c.foregroundMuted, ...MICRO }}>{t("Boundaries checked")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
              {blast.boundariesChecked.length ? (
                blast.boundariesChecked.map((b) => <Badge key={b} c={c} label={b} />)
              ) : (
                <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("None crossed")}</Text>
              )}
            </View>
            <Text style={{ color: c.foregroundMuted, ...MICRO, ...NUM }}>{blast.risks.length === 1 ? t("1 risk") : t("{n} risks", { n: blast.risks.length })}</Text>
            {blast.risks.map((r, i) => (
              <View key={`${r.boundary}-${i}`} style={{ flexDirection: "row", gap: 7, alignItems: "flex-start" }}>
                <Icon name="ShieldAlert" size={13} color={r.impact === "high" ? legible(c.statusWarning, c) : c.foregroundMuted} />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{r.title}</Text>
                  <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>
                    {`${r.boundary} · ${t(LEVEL_LABEL[r.likelihood])} / ${t(LEVEL_LABEL[r.impact])} · ${r.location}`}
                  </Text>
                </View>
              </View>
            ))}
            <Text style={{ color: c.foregroundMuted, ...MICRO }}>{t("Cleared invariants")}</Text>
            {blast.cleared.length ? (
              blast.cleared.map((x, i) => (
                <View key={`cleared-${i}`} style={{ flexDirection: "row", gap: 7, alignItems: "flex-start" }}>
                  <Icon name="CircleCheck" size={13} color={legible(c.statusSuccess, c)} />
                  <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>{x}</Text>
                </View>
              ))
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t("None yet")}</Text>
            )}
          </>
        ) : null}
      </RigorRow>
    </View>
  );
}

const LEVEL_LABEL: Readonly<Record<"low" | "medium" | "high", string>> = { low: "Low", medium: "Medium", high: "High" };
