import { useAgent, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SoftTag } from "../contract-ask";
import { useReadMarks } from "../nav";
import { readRecap } from "../../shared/recap";
import { EmptyState } from "../art";
import { AgentGlyph, StateDot, dotState } from "../graph";
import { useT } from "../i18n";
import { LiveLineView, OverlapBadge, PrBadge, VerdictTag, statusLook } from "../mission-chips";
import { useFocusOf, useMission } from "../mission-peek";
import { peekKindOf, statusLine } from "../mission-state";
import type { PeekTarget } from "../peek";
import { SANS, agentBucket, alpha, folderName, isLight, modelLabel, neutral, type Colors } from "../tokens";
import { Enter, raised, useEase } from "../ui";
import { morphMark } from "../ui/motion-store";
import { ActionButtons, ActionCapsule } from "./actions";
import { CARD_R, ProjectInitial, Since, needLabel, unreadNow, type MissionActions } from "./helpers";

function Head({ c, children, flex, width, right }: { c: Colors; children: string; flex?: number; width?: number; right?: boolean }) {
  return (
    <Text numberOfLines={1} style={{ flex, width, minWidth: 0, textAlign: right ? "right" : "left", color: c.foregroundMuted, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
      {children}
    </Text>
  );
}

export const ListRow = memo(function ListRow({ agentRef, c, actions, wide, touch, last }: { agentRef: AgentRef; c: Colors; actions: MissionActions; wide: boolean; touch: boolean; last: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const mission = useMission();
  const focusMark = useFocusOf(agentRef.id);
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const ease = useEase("background-color", 120);
  const anchor = useRef<View | null>(null);
  const bucketNow = agent ? agentBucket(agent) : "rest";
  const kind = peekKindOf(bucketNow);
  const target = useMemo<PeekTarget>(() => ({ key: agentRef.key, ref: agentRef, kind, anchor }), [agentRef.key, kind]);
  const mark = useMemo(() => morphMark(`m-${agentRef.id}`), [agentRef.id]);
  const place = useCallback(
    (node: View | null) => {
      anchor.current = node;
      mark(node);
    },
    [mark],
  );
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const bucket = bucketNow;
  const state = dotState(agent, bucket);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const project = folderName(agent.cwd);
  const title = agent.title?.trim() || t("Untitled");
  const status = statusLine(agent.metadata, bucket);
  const look = status && status.kind !== "verdict" ? statusLook(c, status, t) : null;
  const verdict = status && status.kind === "verdict" ? status : null;
  const now = look
    ? look.text
    : bucket === "needs"
      ? t(needLabel(agent))
      : bucket === "running"
        ? recap?.next
          ? t("Next: {next}", { next: recap.next })
          : t("Working")
        : (recap?.gist ?? (unread ? t("Unread") : ""));
  const nowColor = look ? look.tone : state === "failed" ? c.statusDanger : state === "need" ? c.statusWarning : c.foregroundMuted;
  const showActions = !touch && (hover || focused || busy);
  const pr = mission.prs[agent.cwd] ?? null;
  const pair = mission.pairs.find((p) => p.a === agent.id || p.b === agent.id);
  const badges = (
    <>
      <SoftTag c={c} metadata={agent.metadata} />
      {pair ? <OverlapBadge c={c} pair={pair} other={mission.nameOf(pair.a === agent.id ? pair.b : pair.a)} onPress={mission.onPairs} /> : null}
      {pr ? <PrBadge c={c} chip={pr} /> : null}
    </>
  );
  return (
    <Pressable
      ref={place}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${now}`}
      onPress={() => actions.open(agent)}
      onLongPress={touch ? () => mission.peek?.openFor(target) : undefined}
      onHoverIn={() => {
        setHover(true);
        mission.peek?.hoverRow(target, target.key);
      }}
      onHoverOut={() => {
        setHover(false);
        mission.peek?.leaveRow();
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: wide ? 44 : 52,
          paddingHorizontal: 14,
          paddingVertical: wide ? 0 : 7,
          backgroundColor: focusMark === "kb" ? alpha(c.accent, 0.12) : focusMark === "hover" ? alpha(c.accent, 0.07) : hover ? k.hover : "transparent",
          borderBottomWidth: last ? 0 : 1,
          borderBottomColor: k.line2,
        },
        ease,
      ]}
    >
      <View style={{ width: 18, alignItems: "center" }}>
        <StateDot c={c} state={state} />
      </View>
      {wide ? (
        <>
          <View style={{ flex: 2.2, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 12.5, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
              {agent.parentAgentId ? "↳ " : ""}
              {title}
            </Text>
            {badges}
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <ProjectInitial name={project} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {project}
            </Text>
          </View>
          <View style={{ flex: 1.6, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
            {look ? <Icon name={look.icon} size={12} color={look.tone} /> : null}
            {bucket === "running" && mission.line === "live" && !look ? (
              <LiveLineView c={c} agentId={agent.id} fallback={now} size={12.5} />
            ) : (
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: nowColor, fontSize: 12.5, fontWeight: bucket === "needs" ? "500" : "400", fontFamily: SANS }}>
                {now}
              </Text>
            )}
            {verdict ? <VerdictTag c={c} line={verdict} /> : null}
          </View>
          <View style={{ width: 90, flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AgentGlyph c={c} agent={agent} size={12} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>
              {modelLabel(agent.provider, agent.model)}
            </Text>
          </View>
        </>
      ) : (
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 13, fontWeight: unread ? "600" : "500", fontFamily: SANS }}>
              {agent.parentAgentId ? "↳ " : ""}
              {title}
            </Text>
            {badges}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: nowColor, fontSize: 11.5, fontFamily: SANS }}>
              {[project, now].filter(Boolean).join(" · ")}
            </Text>
            {verdict ? <VerdictTag c={c} line={verdict} /> : null}
          </View>
        </View>
      )}
      <View style={{ width: wide ? 60 : undefined, alignItems: "flex-end" }}>
        <Since c={c} agent={agent} />
      </View>
      {touch ? null : (
        <ActionCapsule c={c} show={showActions} style={{ right: 8, top: "50%", marginTop: -15 }}>
          <ActionButtons c={c} agent={agent} actions={actions} onBusy={setBusy} />
        </ActionCapsule>
      )}
    </Pressable>
  );
});

export function MissionListSection({
  c,
  listRefs,
  actions,
  wide,
  touch,
  q,
  extraFooter,
  onClearSearch,
}: {
  c: Colors;
  listRefs: readonly AgentRef[];
  actions: MissionActions;
  wide: boolean;
  touch: boolean;
  q: string;
  extraFooter: React.ReactNode;
  onClearSearch: () => void;
}) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  return (
    <Enter delay={100}>
      <View style={[raised(c), { borderRadius: CARD_R, overflow: "hidden" }]}>
        {wide ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, height: 32, paddingHorizontal: 14, backgroundColor: k.well, borderBottomWidth: 1, borderBottomColor: k.line2 }}>
            <View style={{ width: 18 }} />
            <Head c={c} flex={2.2}>{t("Thread")}</Head>
            <Head c={c} flex={1}>{t("Project")}</Head>
            <Head c={c} flex={1.6}>{t("Now")}</Head>
            <Head c={c} width={90}>{t("Model")}</Head>
            <Head c={c} width={60} right>{t("When")}</Head>
          </View>
        ) : null}
        {listRefs.length === 0 ? (
          <EmptyState c={c} compact art={q ? "compass" : "radar"} title={q ? t("No matches.") : t("No agents.")} action={q ? { label: t("Clear search"), icon: "X", onPress: onClearSearch } : undefined} />
        ) : (
          listRefs.map((ref, i) => (
            <Enter key={ref.key} delay={Math.min(i, 10) * 12}>
              <ListRow agentRef={ref} c={c} actions={actions} wide={wide} touch={touch} last={i === listRefs.length - 1 && !extraFooter} />
            </Enter>
          ))
        )}
        {extraFooter}
      </View>
    </Enter>
  );
}
