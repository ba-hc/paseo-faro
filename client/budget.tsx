/**
 * The mission's budget, on a card: it asks at 80 % ("Keep going", "Add 50 %", "Stop now") and says
 * so when it stopped at 100 %. Live: the numbers and which step is current are read from the
 * lead's metadata, so a card you already answered, on any device, folds to one line.
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { budgetText, contractOf, type Budget } from "../shared/contract";
import { BUDGET_WARN, budgetAct, raisedBudget, readBudgetState, tokenText, usdText, type BudgetState, type budgetCard } from "../shared/turns";
import { useT } from "./i18n";
import { SANS, T } from "./tokens";
import { Button, Card, CardFoot, CardHeader, Progress, Resolved, Tag } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

type Live = { budget: Budget | null; state: BudgetState };

function useBudget(agentId: string): Live | null {
  const json = useAgent(agentId, (a) => JSON.stringify({ budget: contractOf(a.metadata)?.budget ?? null, state: readBudgetState(a.metadata) }));
  return useMemo(() => (json ? (JSON.parse(json) as Live) : null), [json]);
}

const spentOf = (b: Budget, s: BudgetState): number => (b.kind === "usd" ? (s.usd ?? 0) / b.amount : s.tokens / 1_000_000 / b.amount);

export function BudgetCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof budgetCard>>) {
  const c = theme.colors;
  const t = useT();
  const toast = useToast();
  const act = useRpc(budgetAct);
  const live = useBudget(agentId);
  const [busy, setBusy] = useState<"keep" | "more" | "stop" | null>(null);
  const [kept, setKept] = useState(false);
  const step = item.data.step;
  const run = async (action: "keep" | "more" | "stop") => {
    setBusy(action);
    try {
      const r = await act({ agentId, action });
      if (!r.ok) toast.error(r.message);
      else {
        toast.show(r.message);
        if (action === "keep") setKept(true);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (step === "blind") {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 6, opacity: 0.85 }}>
          <Icon name="CircleAlert" size={14} color={c.statusWarning} />
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>
            {t("This model reports no price, so a budget in dollars can't be checked here. Use tokens for this mission.")}
          </Text>
        </View>
      </View>
    );
  }
  if (!live?.budget) return null;
  const { budget, state } = live;
  const share = spentOf(budget, state);
  const spent = budget.kind === "usd" ? usdText(state.usd ?? 0) : `${tokenText(state.tokens)} ${t("tokens")}`;
  const sub = `${spent} / ${budgetText(budget)}`;
  const raised = raisedBudget(budget);

  // The card for the step that is current; an older one, or one answered anywhere, folds.
  const current = step === "stop" ? !!state.stoppedAt && state.stoppedAt === item.data.at : !state.stoppedAt && state.warnedAt === item.data.at && share >= BUDGET_WARN && !kept;
  if (!current) {
    return (
      <View style={[COLUMN, { paddingVertical: 4 }]}>
        <Resolved
          c={c}
          icon="Coins"
          tone={step === "stop" ? c.statusWarning : undefined}
          label={step === "stop" ? t("Budget reached · {what}", { what: state.stoppedAt ? t("stopped") : t("raised to {budget}", { budget: budgetText(budget) }) }) : t("Budget at 80%")}
          detail={sub}
        />
      </View>
    );
  }
  const stopped = step === "stop";
  const tone = stopped ? c.statusDanger : c.statusWarning;
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card c={c} tone={tone} padded={false}>
        <CardHeader
          c={c}
          icon="Coins"
          iconColor={tone}
          title={stopped ? t("Budget reached") : t("Budget at {pct}%", { pct: Math.round(share * 100) })}
          sub={sub}
          trailing={stopped ? <Tag c={c} tone={tone} label={t("Stopped")} /> : undefined}
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}>
          <Progress c={c} value={share} color={tone} />
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>
            {stopped ? t("It stopped at the end of its turn and nothing more runs on its own. Add more to carry on.") : t("It stops at 100%. Keep going, add more, or stop it now.")}
          </Text>
        </View>
        <CardFoot c={c} style={{ borderTopWidth: 0, paddingTop: 0 }}>
          {stopped ? null : <Button c={c} size="sm" variant="secondary" label={t("Keep going")} busy={busy === "keep"} disabled={!!busy && busy !== "keep"} onPress={() => void run("keep")} />}
          <Button c={c} size="sm" variant="primary" label={t("Add 50% · to {budget}", { budget: budgetText(raised) })} busy={busy === "more"} disabled={!!busy && busy !== "more"} onPress={() => void run("more")} />
          {stopped ? null : <Button c={c} size="sm" variant="ghost" label={t("Stop now")} busy={busy === "stop"} disabled={!!busy && busy !== "stop"} onPress={() => void run("stop")} />}
        </CardFoot>
      </Card>
    </View>
  );
}
