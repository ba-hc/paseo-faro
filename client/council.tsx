import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { COUNCIL_META, councilAction, type councilCard, type councilStep } from "../shared/contracts";
import { readCouncil, shifted, type CouncilMember, type CouncilStage, type CouncilState } from "../shared/council";
import { vendorColor } from "./fleet";
import { openAgent, openAgentRef } from "./nav";
import { SANS, T, agentBucket, alpha, type Colors, type Hover } from "./tokens";
import { Chip, Dot, Elapsed, Enter, Glyph, PixelLoader, Sheen, glideFill, listGlass, useEase, useGlide } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const STEPS: ReadonlyArray<{ key: CouncilStage; label: string }> = [
  { key: "positions", label: "Positions" },
  { key: "rebuttals", label: "Rebuttals" },
  { key: "synthesis", label: "Synthesis" },
  { key: "done", label: "Decided" },
];

function stepIndex(stage: CouncilStage): number {
  return stage === "failed" ? 2 : Math.max(0, STEPS.findIndex((s) => s.key === stage));
}

/** Four dots joined by lines that fill as the council moves on. */
function Stepper({ c, stage, unanimous }: { c: Colors; stage: CouncilStage; unanimous?: boolean }) {
  const at = stepIndex(stage);
  const failed = stage === "failed";
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={`Stage: ${failed ? "unfinished" : STEPS[at]!.label}`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {STEPS.map((s, i) => {
        const done = i < at || stage === "done";
        const current = i === at && stage !== "done";
        const tone = failed && current ? c.statusDanger : done ? c.accent : current ? c.foreground : alpha(c.foreground, 0.25);
        return (
          <View key={s.key} style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
            {i > 0 ? <View style={{ width: 14, height: 1.5, borderRadius: 1, backgroundColor: i <= at ? alpha(c.accent, 0.6) : alpha(c.foreground, 0.12) }} /> : null}
            {current && !failed ? <Dot color={c.accent} live size={6} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone, margin: 3 }} />}
            <Text numberOfLines={1} style={{ color: current || done ? c.foreground : c.foregroundMuted, fontSize: 11.5, fontWeight: current ? "600" : "500", fontFamily: SANS }}>
              {unanimous && s.key === "rebuttals" ? "No rebuttal" : s.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function Confidence({ c, value }: { c: Colors; value: number }) {
  const fill = useGlide(value / 100);
  return (
    <View accessibilityLabel={`Confidence ${value}%`} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 34, height: 4, borderRadius: 2, backgroundColor: alpha(c.foreground, 0.1), overflow: "hidden" }}>
        <Animated.View style={[glideFill(fill), { height: 4, borderRadius: 2, backgroundColor: c.foreground, opacity: 0.75 }]} />
      </View>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], minWidth: 26 }}>{`${value}%`}</Text>
    </View>
  );
}

function MemberRow({ c, member, stage, first }: { c: Colors; member: CouncilMember; stage: CouncilStage; first: boolean }) {
  const agent = useAgent(member.id);
  const ease = useEase("background-color");
  const running = !!agent && agentBucket(agent) === "running";
  const latest = member.rounds[1] ?? member.rounds[0] ?? null;
  const failed = !!latest?.failed && !running;
  const [lens, why] = member.lens.split(":");
  const moved = shifted(member);
  const doing = stage === "rebuttals" ? "rebutting" : "thinking";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${lens}. ${member.lane}. ${latest?.stance ?? (running ? doing : "no stance yet")}`}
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
              borderTopColor: alpha(c.foreground, 0.06),
              backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.035) : "transparent",
            },
            ease,
          ]}
        >
          <View style={{ paddingTop: 1 }}>
            <Glyph seed={member.id} size={24} dim={failed} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS, flexShrink: 1 }}>
                {lens}
              </Text>
              <View style={{ width: 6, height: 6, borderRadius: 1.5, backgroundColor: vendorColor(member.vendor) }} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11.5, flexShrink: 1 }}>
                {member.lane}
              </Text>
              <View style={{ flex: 1 }} />
              {running ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <PixelLoader color={c.accent} size={2} />
                  <Text style={{ color: c.foregroundMuted, fontSize: T.micro }}>{doing}</Text>
                </View>
              ) : latest?.confidence != null ? (
                <Confidence c={c} value={latest.confidence} />
              ) : null}
            </View>
            {latest?.stance ? (
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
                {latest.vote && /^[A-H]$/.test(latest.vote) ? (
                  <View accessibilityLabel={`Votes ${latest.vote}`} style={{ marginTop: 1, width: 18, height: 18, borderRadius: 5, backgroundColor: alpha(c.foreground, 0.08), alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "700", fontFamily: SANS }}>{latest.vote}</Text>
                  </View>
                ) : null}
                <Text numberOfLines={2} style={{ flex: 1, color: c.foreground, opacity: 0.86, fontSize: 12.5, lineHeight: 18, fontFamily: SANS }}>
                  {latest.stance}
                </Text>
              </View>
            ) : failed ? (
              <Text style={{ color: c.statusDanger, fontSize: 12 }}>No answer this round</Text>
            ) : !running ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Waiting</Text>
            ) : null}
            {moved ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", paddingHorizontal: 7, height: 18, borderRadius: 9, backgroundColor: alpha(c.accent, 0.14) }}>
                <Icon name="RefreshCw" size={10} color={c.accent} />
                <Text style={{ color: c.accent, fontSize: 10.5, fontWeight: "600" }}>changed mind</Text>
              </View>
            ) : null}
          </View>
        </View>
      )}
    </Pressable>
  );
}

function footer(state: CouncilState): string {
  switch (state.stage) {
    case "positions":
      return `Members answer alone. Chair: ${state.chair}.`;
    case "rebuttals":
      return "Each reads the others, unsigned, and holds or changes.";
    case "synthesis":
      return state.unanimous ? `Unanimous, so no rebuttal. ${state.chair} is writing the decision…` : `${state.chair} is writing the decision…`;
    case "done":
      return "Decision below.";
    case "failed":
      return "No decision. Open a member to see why.";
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

type CouncilVerb = "force" | "implement" | "captain" | "adr";

/** The card's buttons: stop waiting while it debates, or carry the decision on once it's made. */
function CouncilActions({ c, state, convened, hostId }: { c: Colors; state: CouncilState; convened: boolean; hostId: string }) {
  const act = useRpc(councilAction);
  const toast = useToast();
  const [busy, setBusy] = useState<CouncilVerb | null>(null);
  // Each follow-up runs once: a second Implement would start a second build of the same decision.
  // The daemon records them on the council, so a reload or another device sees them too; the local
  // copy covers the moment before that metadata arrives.
  const [local, setLocal] = useState<{ saved?: boolean; built?: string; sent?: boolean }>({});
  const saved = local.saved || !!state.followUps?.adr;
  const built = local.built ?? state.followUps?.built ?? null;
  const sent = local.sent || !!state.followUps?.captain;
  const run = async (action: CouncilVerb) => {
    setBusy(action);
    try {
      const result = await act({ chairId: state.chairId, action });
      toast.show(result.message);
      if (action === "adr") setLocal((l) => ({ ...l, saved: true }));
      if (action === "captain") setLocal((l) => ({ ...l, sent: true }));
      if (action === "implement" && result.agentId) {
        setLocal((l) => ({ ...l, built: result.agentId! }));
        openAgent(result.agentId, hostId);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  if (state.stage === "done") {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 14, paddingBottom: 12 }}>
        {built ? (
          <Chip c={c} icon="ArrowUpRight" label="Open build" accessibilityLabel="Open the agent building the decision" onPress={() => openAgent(built, hostId)} />
        ) : (
          <Chip c={c} icon="Hammer" label="Implement" accessibilityLabel="Implement the decision in a new agent" busy={busy === "implement"} disabled={!!busy} onPress={() => void run("implement")} />
        )}
        {convened ? (
          <Chip
            c={c}
            icon={sent ? "Check" : "Send"}
            label={sent ? "Sent to captain" : "Send to captain"}
            busy={busy === "captain"}
            disabled={!!busy || sent}
            onPress={() => void run("captain")}
          />
        ) : null}
        <Chip
          c={c}
          icon={saved ? "Check" : "FileText"}
          label={saved ? "Saved as ADR" : "Save as ADR"}
          accessibilityLabel="Save the decision to docs/adr"
          busy={busy === "adr"}
          disabled={!!busy || saved}
          onPress={() => void run("adr")}
        />
      </View>
    );
  }
  if (!canForce(state)) return null;
  return (
    <View style={{ flexDirection: "row", paddingHorizontal: 14, paddingBottom: 12 }}>
      <Chip
        c={c}
        icon="FastForward"
        label="Decide without the rest"
        accessibilityLabel="Force the synthesis now: members still thinking count as silent"
        busy={busy === "force"}
        disabled={!!busy}
        onPress={() => void run("force")}
      />
    </View>
  );
}

/** The council at a glance, in the chair's chat: the question, where the debate is, and each seat. */
export function CouncilCard({ theme, agentId, host }: PluginTimelineItemProps<z.output<typeof councilCard>>) {
  const c = theme.colors;
  const raw = useAgent(agentId, (a) => a.metadata[COUNCIL_META.state]);
  const convened = useAgent(agentId, (a) => !!(a as { parentAgentId?: string | null }).parentAgentId) ?? false;
  const state = readCouncil({ [COUNCIL_META.state]: raw });
  if (!state) return null;
  const live = state.stage !== "done" && state.stage !== "failed";
  return (
    <Enter style={{ ...COLUMN, paddingVertical: 8 }}>
      <View style={[listGlass(c), { borderRadius: 20, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ padding: 14, paddingBottom: 12, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
            <View style={{ width: 24, height: 24, borderRadius: 7, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }}>
              <Icon name="Scale" size={14} color={c.accentForeground} />
            </View>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", letterSpacing: -0.1, fontFamily: SANS }}>
              {`Council · ${state.members.length} members`}
            </Text>
            <View style={{ flex: 1 }} />
            {live ? (
              <Elapsed since={state.startedAt} style={{ color: c.foregroundMuted, fontSize: T.micro }} />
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
        <View style={{ borderTopWidth: 1, borderTopColor: alpha(c.foreground, 0.06) }}>
          {state.members.map((m, i) => (
            <MemberRow key={m.id} c={c} member={m} stage={state.stage} first={i === 0} />
          ))}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: alpha(c.foreground, 0.025) }}>
          {state.stage === "synthesis" ? <PixelLoader color={c.accent} size={2} /> : <Icon name={state.stage === "done" ? "ArrowDown" : "Info"} size={12} color={c.foregroundMuted} />}
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16 }}>{footer(state)}</Text>
        </View>
        <View style={{ backgroundColor: alpha(c.foreground, 0.025) }}>
          <CouncilActions c={c} state={state} convened={convened} hostId={host.id} />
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
  const [open, setOpen] = useState(false);
  const meta = STEP_TEXT[item.data.step];
  return (
    <View style={{ ...COLUMN, paddingVertical: 6, gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${meta.label}. ${open ? "Hide" : "Show"} message`} onPress={() => setOpen((v) => !v)}>
        {(st) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, opacity: (st as Hover).hovered || open ? 1 : 0.72 }}>
            <View style={{ flex: 1, height: 1, backgroundColor: alpha(c.foreground, 0.08) }} />
            <Icon name={meta.icon} size={12} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>{meta.label}</Text>
            <Icon name={open ? "ChevronUp" : "ChevronDown"} size={12} color={c.foregroundMuted} />
            <View style={{ flex: 1, height: 1, backgroundColor: alpha(c.foreground, 0.08) }} />
          </View>
        )}
      </Pressable>
      {open ? (
        <Enter>
          <View style={[listGlass(c), { borderRadius: 16, padding: 14, overflow: "hidden" }]}>
            <Sheen c={c} />
            <Markdown>{item.data.text}</Markdown>
          </View>
        </Enter>
      ) : null}
    </View>
  );
}
