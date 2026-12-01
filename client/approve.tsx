/**
 * Approve for me, on screen: the log under a turn (each command with a tick or a stop, a risk word
 * and the reason), the pause banner, and the per-thread switch in the Overview panel. The switch
 * only works while Faro's setting allows it; both are off by default.
 */
import { useAgent, useRpc, useSettings, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { faroSettings } from "../shared/contracts";
import { isApproving, readApprovals, type Approvals, type Entry } from "../shared/approve";
import { approvalsCard, approveResume, approveSet } from "../shared/review-contracts";
import { useT, type Translate } from "./i18n";
import { cardsEnabled } from "./nav";
import { MONO, R, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Switch, Tag, ring, soft } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The daemon's reasons that are Faro's own words, in the interface language; anything else (a command's own risk) shows as written. */
function why(text: string, t: Translate): string {
  switch (text) {
    case "Only reads. Changes nothing.":
      return t("Only reads. Changes nothing.");
    case "An edit inside the project.":
      return t("An edit inside the project.");
    case "It touches a file that may hold secrets.":
      return t("It touches a file that may hold secrets.");
    case "It edits a file outside the project.":
      return t("It edits a file outside the project.");
    case "Faro can't tell what this runs.":
      return t("Faro can't tell what this runs.");
    case "The judge found it routine.":
      return t("The judge found it routine.");
    case "The judge found it risky.":
      return t("The judge found it risky.");
    case "The judge says it is for you to decide.":
      return t("The judge says it is for you to decide.");
    case "The judge wasn't sure.":
      return t("The judge wasn't sure.");
    case "The judge didn't answer in time.":
      return t("The judge didn't answer in time.");
    case "No judge is set up, so this one is yours.":
      return t("No judge is set up, so this one is yours.");
    case "Faro couldn't answer it, so it's yours.":
      return t("Faro couldn't answer it, so it's yours.");
    default:
      return text;
  }
}

/** The thread's approvals, live from its metadata, as a string so a re-render only happens when they change. */
export function useApprovals(agentId: string): { state: Approvals; on: boolean } {
  const json = useAgent(agentId, (a) => JSON.stringify({ s: readApprovals(a.metadata as Record<string, unknown> | null | undefined), on: isApproving(a.metadata as Record<string, unknown> | null | undefined) }));
  const parsed = json ? (JSON.parse(json) as { s: Approvals; on: boolean }) : null;
  return { state: parsed?.s ?? { v: 1, log: [], blocks: 0, paused: false, judge: null }, on: parsed?.on ?? false };
}

function EntryRow({ c, e }: { c: Colors; e: Entry }) {
  const t = useT();
  const ok = e.v === "ok";
  const no = e.v === "no";
  const tone = ok ? c.statusSuccess : no ? c.statusDanger : c.statusWarning;
  const risk = e.r === 2 ? t("High risk") : e.r === 1 ? t("Medium risk") : t("Low risk");
  const k = neutral(isLight(c.surface0));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 4 }}>
      <Icon name={ok ? "CircleCheck" : no ? "Ban" : "CircleHelp"} size={15} color={tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
            {e.cmd}
          </Text>
          <View style={{ height: 19, paddingHorizontal: 7, borderRadius: R.badge, justifyContent: "center", backgroundColor: e.r === 0 ? k.well : soft(c, e.r === 2 ? c.statusDanger : c.statusWarning), ...(e.r === 0 ? ring(k.line2) : null) }}>
            <Text style={{ color: e.r === 0 ? c.foregroundMuted : e.r === 2 ? c.statusDanger : c.statusWarning, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{risk}</Text>
          </View>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          <Text style={{ color: c.foreground, fontWeight: "600", fontFamily: SANS }}>{ok ? t("Approved") : no ? t("Blocked") : t("Asked you")}</Text> {why(e.why, t)}
        </Text>
      </View>
    </View>
  );
}

/** The paused state: Approve for me stopped itself, so Faro asks you from here, until you turn it back on. */
function PausedBanner({ c, agentId }: { c: Colors; agentId: string }) {
  const t = useT();
  const toast = useToast();
  const resume = useRpc(approveResume);
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: R.control, backgroundColor: soft(c, c.statusWarning) }}>
      <Icon name="CirclePause" size={16} color={c.statusWarning} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{t("Paused after 3 blocks in a row")}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{t("Something is off, so from here Faro asks you, as with Ask first.")}</Text>
      </View>
      <Button
        c={c}
        size="xs"
        variant="secondary"
        label={t("Turn it back on")}
        busy={busy}
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void resume({ agentId })
            .then((r) => toast.show(r.message))
            .catch((e) => toast.error(errText(e)))
            .finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

/** The log of one turn: what Approve for me did with each request, newest last. */
export function ApprovalsCardView({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof approvalsCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const { state } = useApprovals(agentId);
  if (!cardsEnabled()) return null;
  const mine = state.log.filter((e) => e.card === d.id);
  if (!mine.length) return null;
  const ok = mine.filter((e) => e.v === "ok").length;
  const no = mine.filter((e) => e.v === "no").length;
  const lastCard = state.log.at(-1)?.card === d.id;
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View accessibilityRole="list" accessibilityLabel={t("Approve for me")} style={{ gap: 4, padding: 11, borderRadius: R.control, backgroundColor: k.well, ...ring(k.line2) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
          <Icon name="ShieldCheck" size={15} color={c.statusSuccess} />
          <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{t("Approve for me")}</Text>
          {state.judge ? <Tag c={c} label={state.judge} /> : null}
          <View style={{ flex: 1 }} />
          <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t("{ok} approved · {no} blocked", { ok, no })}</Text>
        </View>
        {mine.map((e) => (
          <EntryRow key={e.req} c={c} e={e} />
        ))}
        {state.paused && lastCard ? <PausedBanner c={c} agentId={agentId} /> : null}
      </View>
    </View>
  );
}

/** The thread's switch in the Overview panel. It needs the setting on, and a thread that asks before it runs commands. */
export function ApproveRow({ c, agentId }: { c: Colors; agentId: string }) {
  const t = useT();
  const toast = useToast();
  const set = useRpc(approveSet);
  const settings = useSettings(faroSettings);
  const allowed = settings.status === "ready" && settings.values.approveForMe;
  const { state, on } = useApprovals(agentId);
  const [busy, setBusy] = useState(false);
  const k = neutral(isLight(c.surface0));
  const ok = state.log.filter((e) => e.v === "ok").length;
  const no = state.log.filter((e) => e.v === "no").length;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 11, borderRadius: R.card, ...(on ? { backgroundColor: soft(c, c.statusSuccess) } : ring(k.line)) }}>
        <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: on ? alpha(c.statusSuccess, 0.16) : k.well, ...(on ? null : ring(k.line2)) }}>
          <Icon name="ShieldCheck" size={15} color={on ? c.statusSuccess : c.foregroundMuted} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Approve for me")}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {!allowed
              ? t("Turn on Allow Approve for me in Faro's settings first.")
              : on
                ? state.judge
                  ? t("{judge} reviews · {ok} approved · {no} blocked", { judge: state.judge, ok, no })
                  : t("On for this thread. It decides what the request itself settles and asks a judge about the rest.")
                : t("A model from another vendor approves routine requests, blocks risky ones and asks you when unsure. The thread must ask before running commands.")}
          </Text>
        </View>
        <Switch
          c={c}
          value={on}
          disabled={busy || (!on && !allowed)}
          label={t("Approve for me")}
          onChange={(next) => {
            setBusy(true);
            void set({ agentId, on: next })
              .then((r) => toast.show(r.message))
              .catch((e) => toast.error(errText(e)))
              .finally(() => setBusy(false));
          }}
        />
      </View>
      {on && state.paused ? <PausedBanner c={c} agentId={agentId} /> : null}
    </View>
  );
}

