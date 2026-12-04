import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, type AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { readRecap } from "../../shared/recap";
import { SoftTag } from "../contract-ask";
import { EtaLine } from "../eta";
import { AgentGlyph, useFluid } from "../graph";
import { useT } from "../i18n";
import { LiveLineView, OverlapBadge, PrBadge, Ring, StatusLineView } from "../mission-chips";
import { useFocusOf, useMission } from "../mission-peek";
import { peekKindOf, statusLine } from "../mission-state";
import { useReadMarks } from "../nav";
import type { PeekTarget } from "../peek";
import { SANS, agentBucket, folderName, isLight, modelLabel, neutral, roleLabel, type Colors, type Hover } from "../tokens";
import { PixelLoader, dataAttr, morphMark, raised, useReducedMotion } from "../ui";
import { ActionButtons, ActionCapsule, RestartHint } from "./actions";
import { CARD_R, ProjectInitial, Since, WorkspaceDiff, unreadNow, type MissionActions } from "./helpers";

const WEB = Platform.OS === "web";

export const BoardCard = memo(function BoardCard({ agentRef, c, actions, threads, touch }: { agentRef: AgentRef; c: Colors; actions: MissionActions; threads: number; touch: boolean }) {
  const t = useT();
  const agent = useAgent(agentRef);
  const mission = useMission();
  const focusMark = useFocusOf(agentRef.id);
  useReadMarks();
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const reduce = useReducedMotion();
  const lift = useFluid("box-shadow, transform", 250);
  const anchor = useRef<View | null>(null);
  const glow = useMemo(() => (WEB ? dataAttr("data-faro-glow", "") : null), []);
  const bucketNow = agent ? agentBucket(agent) : "rest";
  const kind = peekKindOf(bucketNow);
  const target = useMemo<PeekTarget>(() => ({ key: agentRef.key, ref: agentRef, kind, anchor }), [agentRef.key, kind]);
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  const mark = useMemo(() => morphMark(`m-${agentRef.id}`), [agentRef.id]);
  const place = useCallback(
    (node: View | null) => {
      anchor.current = node;
      glow?.(node);
      mark(node);
    },
    [glow, mark],
  );
  if (!agent) return null;
  const k = neutral(isLight(c.surface0));
  const title = agent.title?.trim() || t("Untitled");
  const project = folderName(agent.cwd);
  const bucket = bucketNow;
  const running = bucket === "running";
  const role = roleLabel(agent.labels["faro/role"]);
  const unread = unreadNow(agent);
  const recap = readRecap(agent.metadata);
  const gist = recap?.next ? t("Next: {next}", { next: recap.next }) : recap?.gist;
  const heavy = !running && (recap?.context ?? 0) >= 0.6;
  const showActions = !touch && (hover || focused || busy);
  const status = statusLine(agent.metadata, bucket);
  const pr = mission.prs[agent.cwd] ?? null;
  const pair = mission.pairs.find((p) => p.a === agent.id || p.b === agent.id);
  return (
    <Pressable
      ref={place}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${t(running ? "Working" : "Done")}${unread ? `. ${t("Unread")}` : ""}`}
      onPress={() => actions.open(agent)}
      onLongPress={touch ? () => mission.peek?.openFor(target) : undefined}
      onHoverIn={() => {
        setHover(true);
        if (running) mission.hold(true);
        mission.peek?.hoverRow(target, target.key);
      }}
      onHoverOut={() => {
        setHover(false);
        if (running) mission.hold(false);
        mission.peek?.leaveRow();
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={(st) => [
        {
          ...raised(c, hover),
          borderRadius: CARD_R,
          paddingTop: 11,
          paddingHorizontal: 12,
          paddingBottom: 10,
          transform: [{ translateY: hover && !reduce && !(st as Hover).pressed ? -1 : 0 }, { scale: (st as Hover).pressed ? 0.985 : 1 }],
        } as ViewStyle,
        lift,
      ]}
    >
      <Ring c={c} on={focusMark === "kb"} radius={CARD_R} />
      {touch ? null : (
        <ActionCapsule c={c} show={showActions} style={{ top: 8, right: 8 }}>
          <ActionButtons c={c} agent={agent} actions={actions} onBusy={setBusy} />
        </ActionCapsule>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 7, minWidth: 0 }}>
        {unread ? (
          <View style={{ width: 14, alignItems: "center" }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.foreground }} />
          </View>
        ) : (
          <AgentGlyph c={c} agent={agent} size={14} />
        )}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
          {[modelLabel(agent.provider, agent.model), role ? t(role) : null].filter(Boolean).join(" · ")}
        </Text>
        <View style={{ flex: 1 }} />
        {running ? <Since c={c} agent={agent} /> : null}
      </View>
      <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: unread ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS, marginBottom: 6 }}>
        {agent.parentAgentId ? "↳ " : ""}
        {title}
      </Text>
      {running ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
          <PixelLoader color={c.foregroundMuted} size={2} />
          {mission.line === "live" ? (
            <LiveLineView c={c} agentId={agent.id} fallback={gist ?? t("Working")} shimmer={WEB && !reduce} />
          ) : (
            <Text ref={WEB && !reduce ? dataAttr("data-faro-shimmer", "") : undefined} numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
              {gist ?? t("Working")}
            </Text>
          )}
        </View>
      ) : gist ? (
        <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
          {gist}
        </Text>
      ) : null}
      {running ? (
        <View style={{ marginTop: 3, paddingLeft: 18 }}>
          <EtaLine c={c} metadata={agent.metadata} working />
        </View>
      ) : null}
      {status ? <StatusLineView c={c} line={status} /> : null}
      {heavy ? <RestartHint c={c} agent={agent} actions={actions} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, marginTop: 9, paddingTop: 9, borderTopWidth: 1, borderTopColor: k.line2, minHeight: 24, minWidth: 0 }}>
        <ProjectInitial name={project} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
          {project}
        </Text>
        <View style={{ flex: 1 }} />
        {threads > 0 ? (
          <View accessibilityLabel={t("{n} threads", { n: threads })} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon name="GitFork" size={11} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{threads}</Text>
          </View>
        ) : null}
        <SoftTag c={c} metadata={agent.metadata} />
        {pair ? <OverlapBadge c={c} pair={pair} other={mission.nameOf(pair.a === agent.id ? pair.b : pair.a)} onPress={mission.onPairs} /> : null}
        {pr ? <PrBadge c={c} chip={pr} /> : null}
        <WorkspaceDiff c={c} wsRef={agent.workspace} />
        {running ? null : <Since c={c} agent={agent} size={11} />}
        {touch ? (
          <View style={{ flexDirection: "row", marginRight: -4 }}>
            <ActionButtons c={c} agent={agent} actions={actions} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

export { KeyHint, Lane, NeedCell, PairsStrip } from "./board-parts";
