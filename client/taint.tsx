/**
 * Rule of Two, on screen. `TaintBanner` goes in the permission card (answer.tsx) when the request
 * would be the third of: untrusted content read, a secret touched, a way to send data out. And
 * `addTaintTimeline(client)` registers the card a full-access agent leaves in the chat after a turn
 * that had all three without asking. Both say which legs and why, and both can start the tracking over.
 */
import { useAgent, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { LEGS, LEG_LABEL, THIRD_LEG, TAINT_KIND, readTaint, whyLine, type Leg, type Verdict } from "../shared/taint";
import { taintCard, taintReset } from "../shared/taint-contracts";
import { guarded } from "./boundary";
import { useT } from "./i18n";
import { cardsEnabled } from "./nav";
import { R, SANS, T, alpha, isLight, neutral, type Colors } from "./tokens";
import { Button, Card, Resolved, ring, soft, useArm } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const LEG_ICON: Readonly<Record<Leg, string>> = { untrusted: "Globe", secrets: "KeyRound", egress: "Send" };

/** One leg: what it is, and in Faro's words why it counts (a page, a file, a command). */
function LegRow({ c, leg, why, now }: { c: Colors; leg: Leg; why: string; now?: boolean }) {
  const t = useT();
  const ink = now ? c.statusDanger : c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ marginTop: 1 }}>
        <Icon name={LEG_ICON[leg]} size={14} color={ink} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>
          {t(LEG_LABEL[leg])}
          {now ? <Text style={{ color: ink, fontWeight: "500" }}>{` · ${t("this request")}`}</Text> : null}
        </Text>
        {why ? (
          <Text selectable numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>
            {why}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** Reset takes a second tap: it is the one control here that makes Faro look away. */
function useReset(agentId: string, onDone?: () => void) {
  const t = useT();
  const toast = useToast();
  const reset = useRpc(taintReset);
  const { armed, arm, disarm } = useArm();
  const [busy, setBusy] = useState(false);
  const press = async () => {
    if (!armed) {
      arm();
      return;
    }
    disarm();
    setBusy(true);
    try {
      await reset({ agentId });
      toast.show(t("Started over. Faro tracks this agent from now."));
      onDone?.();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return { armed, busy, press };
}

/** The banner above a request that would be the third leg; `touch` for a phone's roomier rows. */
export function TaintBanner({ c, taint, agentId, touch }: { c: Colors; taint: Verdict; agentId: string; touch?: boolean }) {
  const t = useT();
  const { armed, busy, press } = useReset(agentId);
  const sentence = t(THIRD_LEG[taint.third]);
  const rows = [...taint.legs, taint.third].map((leg) => ({ leg, why: whyLine(taint, leg), now: leg === taint.third }));
  return (
    <View accessibilityRole="alert" accessibilityLabel={sentence} style={{ borderRadius: R.control, backgroundColor: soft(c, c.statusDanger), paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ marginTop: 1 }}>
          <Icon name="ShieldAlert" size={15} color={c.statusDanger} />
        </View>
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: touch ? 14 : T.small + 0.5, lineHeight: touch ? 20 : 18, fontWeight: "500", fontFamily: SANS }}>{sentence}</Text>
      </View>
      <View style={{ gap: 6 }}>
        {rows.map((r) => (
          <LegRow key={r.leg} c={c} leg={r.leg} why={r.why} now={r.now} />
        ))}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Faro never answers this one for you. Allowing it takes a hold.")}</Text>
        <Button
          c={c}
          size="sm"
          variant="ghost"
          label={armed ? t("Tap again to reset") : t("Reset tracking")}
          accessibilityLabel={t("Reset what Faro tracked for this agent")}
          armed={armed}
          busy={busy}
          onPress={() => void press()}
        />
      </View>
    </View>
  );
}

/** Where the "Review the turn" button leads; set once by addTaintTimeline. */
let host: Pick<PluginClientContext, "openPanel"> | null = null;

function TaintCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof taintCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const [startedOver, setStartedOver] = useState(false);
  const { armed, busy, press } = useReset(agentId, () => setStartedOver(true));
  // The agent's own mark says which completion is live: a reset, from here or anywhere, folds the card.
  const live = useAgent(
    agentId,
    (a) => ({ warned: readTaint(a.metadata)?.warned ?? null, workspace: a.workspace?.id ?? null }),
    (x, y) => x === y || (!!x && !!y && x.warned === y.warned && x.workspace === y.workspace),
  );
  if (!cardsEnabled()) return null;
  const k = neutral(isLight(c.surface0));
  if (startedOver || (live && live.warned !== d.at)) {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <Resolved c={c} icon="ShieldCheck" tone={c.foregroundMuted} label={t("Rule of Two · tracking started over")} />
      </View>
    );
  }
  const workspace = live?.workspace ?? null;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} tone={c.statusDanger} padded={false} style={{ paddingVertical: 12, paddingHorizontal: 14, gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="ShieldAlert" size={18} color={c.statusDanger} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{t("All three risks in one session")}</Text>
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 19, fontFamily: SANS }}>{t("It ran without asking, so Faro couldn't hold it back. Look at what it did.")}</Text>
        <View style={{ gap: 6, padding: 10, borderRadius: R.control, backgroundColor: alpha(c.foreground, isLight(c.surface0) ? 0.04 : 0.06), ...ring(k.line2) }}>
          {LEGS.map((leg) => {
            const held = d.legs.find((l) => l.leg === leg);
            return held ? <LegRow key={leg} c={c} leg={leg} why={held.what} /> : null;
          })}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button
            c={c}
            size="sm"
            variant="primary"
            label={t("Review the turn")}
            disabled={!workspace || !host}
            onPress={() => workspace && host?.openPanel("overview", { workspaceId: workspace, location: "explorer" })}
          />
          <Button c={c} size="sm" variant="secondary" label={armed ? t("Tap again to reset") : t("Reset tracking")} accessibilityLabel={t("Reset what Faro tracked for this agent")} armed={armed} busy={busy} onPress={() => void press()} />
        </View>
      </Card>
    </View>
  );
}

/** The card a full-access turn leaves in the chat; index.client.tsx calls this once. */
export function addTaintTimeline(client: PluginClientContext): Array<() => void> {
  host = client;
  return [
    () => {
      if (host === client) host = null;
    },
    client.addTimelineRenderer({ kind: TAINT_KIND, version: 1, schema: taintCard, Component: guarded("rule of two card", TaintCard) }),
  ];
}
