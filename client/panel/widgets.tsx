import { useAgent, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { CriticPanel, usePlanView } from "../contract-plan";
import { useT } from "../i18n";
import { DoneReviewing, useReviewLoad } from "../load";
import { useFlash } from "../motion";
import { MONO, R, SANS, T, agentBucket, ago, alpha, bucketTone, inkOn, isLight, modelLabel, neutral, type Colors, type Hover } from "../tokens";
import { Dot, Mark, PixelLoader, dataAttr, edge, ring, soft, useEase } from "../ui";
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
export function ShipBar({ c, icon, title, sub, busy, disabled, onPress }: { c: Colors; icon: string; title: string; sub: string; busy: boolean; disabled: boolean; onPress: () => void }) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  const off = busy || disabled;
  return (
    <View
      testID="faro-panel-shipbar"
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
      <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: T.small, lineHeight: 16, fontFamily: SANS }}>{sub}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}. ${sub}`}
        accessibilityState={{ disabled: off, busy }} aria-disabled={off} aria-busy={busy}
        disabled={off}
        onPress={onPress}
        style={(st) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: 12,
          backgroundColor: c.accent,
          opacity: off ? 0.55 : 1,
          transform: [{ scale: !off && (st as Hover).pressed ? 0.98 : 1 }],
        })}
      >
        {busy ? <PixelLoader color={inkOn(c.accent)} /> : <Icon name={icon} size={16} color={inkOn(c.accent)} />}
        <Text numberOfLines={1} style={{ color: inkOn(c.accent), fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
      </Pressable>
    </View>
  );
}
