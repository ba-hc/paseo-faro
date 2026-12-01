/**
 * A vendor that is down or overloaded: a card in the chat with a countdown to the next try, Retry
 * now and Continue on another model; and the words other surfaces use ("Anthropic overloaded · try
 * 3 of 6"). Live: it reads the agent's `faro.outage`, so a card from an earlier outage folds to one
 * line and the current one is the same on every device.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { OUTAGE_LABEL, OUTAGE_WAITS, outageAct, outageLine, readOutage, type OutageState, type outageCard } from "../shared/turns";
import { useT, type Translate } from "./i18n";
import { openAgent } from "./nav";
import { SANS, T } from "./tokens";
import { Button, Card, CardFoot, CardHeader, PixelLoader, Resolved, Ring, Tag, useNow } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

/** "Anthropic overloaded · try 3 of 6", "Anthropic is down", "Anthropic isn't answering": the line other surfaces show. */
export function outageText(t: Translate, o: OutageState): string {
  const l = outageLine(o);
  if (l.key === "retrying") return t("{who} overloaded · try {n} of {max}", { who: l.who, n: l.att, max: l.max });
  if (l.key === "down") return t("{who} is down", { who: l.who });
  return t("{who} isn't answering", { who: l.who });
}

/** The reason on a thread's failure once the tries are over, in the inbox and on Mission cards. */
export const outageReason = (t: Translate): string => t(OUTAGE_LABEL);

function useOutage(agentId: string): OutageState | null {
  const json = useAgent(agentId, (a) => JSON.stringify(readOutage(a.metadata)));
  return useMemo(() => (json && json !== "null" ? (JSON.parse(json) as OutageState) : null), [json]);
}

export function OutageCard({ item, theme, agentId, host }: PluginTimelineItemProps<z.output<typeof outageCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const act = useRpc(outageAct);
  const state = useOutage(agentId);
  const [busy, setBusy] = useState<"retry" | "handoff" | "cancel" | null>(null);
  const waiting = state?.state === "waiting" && !!state.nextAt;
  const now = useNow(1000, waiting);
  const run = async (action: "retry" | "handoff" | "cancel") => {
    setBusy(action);
    try {
      const r = await act({ agentId, action });
      if (!r.ok) toast.error(r.message);
      else {
        toast.show(r.message);
        if (r.agentId) openAgent(r.agentId, host.id);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const kind = item.data.kind;
  if (kind === "back") {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <Resolved c={c} icon="CircleCheck" label={t("It answered again")} />
      </View>
    );
  }
  // Only the card of the outage the agent is in now is live; the rest fold.
  const current = !!state && (kind === "down" ? state.state === "down" : state.since === item.data.at);
  if (!state || !current) {
    return (
      <View style={[COLUMN, { paddingVertical: 2 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4, opacity: 0.7 }}>
          <Icon name="CloudOff" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{kind === "down" ? t("It didn't answer after the last try") : t("The vendor didn't answer")}</Text>
        </View>
      </View>
    );
  }

  const down = state.state === "down";
  const tone = down ? c.statusDanger : c.statusWarning;
  const total = (OUTAGE_WAITS[Math.max(0, state.att - 1)] ?? 10) * 1000;
  const left = waiting ? Math.max(0, Date.parse(state.nextAt!) - now) : 0;
  const trying = state.state === "waiting" && !state.nextAt;
  const secs = Math.ceil(left / 1000);
  const title = down ? t("{who} is down", { who: state.who }) : state.state === "held" ? t("{who} isn't answering", { who: state.who }) : t("{who} is overloaded", { who: state.who });
  const body = down
    ? t("It didn't answer after {n} tries. It waits for you.", { n: state.max })
    : state.state === "held"
      ? t("Nothing runs on its own. Try again, or continue on another model.")
      : trying
        ? t("Trying again now…")
        : t("Retrying on its own. After {n} tries it asks you.", { n: state.max });
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} tone={tone} padded={false}>
        <CardHeader
          c={c}
          icon="CloudOff"
          iconColor={tone}
          title={title}
          sub={state.state === "waiting" ? t("try {n} of {max}", { n: Math.min(state.att, state.max), max: state.max }) : null}
          trailing={
            waiting ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                <Text style={{ color: tone, fontSize: T.small, fontWeight: "500", fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{t("in {n}s", { n: secs })}</Text>
                <Ring c={c} value={total > 0 ? 1 - left / total : 0} color={tone} size={16} stroke={2.5} />
              </View>
            ) : trying ? (
              <PixelLoader color={tone} size={3} />
            ) : down ? (
              <Tag c={c} tone={tone} label={t(OUTAGE_LABEL)} />
            ) : undefined
          }
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{body}</Text>
          {state.message ? (
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, opacity: 0.8, fontSize: 11.5, lineHeight: 16, marginTop: 4, fontFamily: SANS }}>
              {state.message}
            </Text>
          ) : null}
        </View>
        <CardFoot c={c} style={{ borderTopWidth: 0, paddingTop: 0 }}>
          <Button c={c} size="sm" variant="primary" label={t("Retry now")} busy={busy === "retry"} disabled={(!!busy && busy !== "retry") || trying} onPress={() => void run("retry")} />
          {state.alt ? <Button c={c} size="sm" variant="secondary" label={t("Continue on {model}", { model: state.alt })} busy={busy === "handoff"} disabled={!!busy && busy !== "handoff"} onPress={() => void run("handoff")} /> : null}
          {waiting ? <Button c={c} size="sm" variant="ghost" label={t("Stop retrying")} busy={busy === "cancel"} disabled={!!busy && busy !== "cancel"} onPress={() => void run("cancel")} /> : null}
        </CardFoot>
      </Card>
    </View>
  );
}
