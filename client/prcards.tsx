/**
 * The cards the PR care adds to a thread: a slim line for each thing that happened to the PR (CI
 * failed, a review landed, it merged, a skip you kept) and the banner a turn ends with when the
 * thread waits on the PR ("Waiting for checks on #13", with Check now and Stop waiting).
 */
import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { readWait } from "../shared/prcare";
import { careAction, type prEventCard, type waitCard } from "../shared/review-contracts";
import { useT, type Translate } from "./i18n";
import { cardsEnabled } from "./nav";
import { waitTitle, wakesText } from "./prpanel";
import { SANS, T, ago, isLight, neutral, type Colors } from "./tokens";
import { Button, IconButton, ring, soft } from "./ui";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The words of one PR event, from its code: Faro's own phrases, translated here. */
export function eventLine(code: string, vars: Readonly<Record<string, string | number>>, t: Translate): string {
  const n = vars.n ?? "";
  const what = String(vars.what ?? "");
  switch (code) {
    case "ci-failed":
      return t("CI failed on #{n}: {what}", { n, what });
    case "ci-passed":
      return t("All checks passed on #{n}", { n });
    case "review-comments":
      return vars.k === 1 ? t("1 new review comment on #{n}", { n }) : t("{k} new review comments on #{n}", { n, k: vars.k ?? "" });
    case "changes-requested":
      return t("Changes requested on #{n}", { n });
    case "approved":
      return t("The review approved #{n}", { n });
    case "timer":
      return t("Checked #{n}: {what}", { n, what: what === "checks still running" ? t("checks still running") : what === "a check failed" ? t("a check failed") : what === "ready to merge" ? t("ready to merge") : what === "no review yet" ? t("no review yet") : what });
    case "merged":
      return t("Merged #{n} · squash", { n });
    case "merged-anyway":
      return vars.k === 1 ? t("Merged #{n} anyway · 1 skipped test left as it was", { n }) : t("Merged #{n} anyway · {k} skipped tests left as they were", { n, k: vars.k ?? "" });
    case "closed":
      return t("#{n} was closed", { n });
    case "archive-soon":
      return t("Archives this thread in {s} s unless you undo it", { s: vars.s ?? 60 });
    case "capped":
      return t("Stopped fixing #{n} after {k} tries", { n, k: vars.k ?? "" });
    case "fix-asked":
      return t("Fix asked on #{n}: {what}", { n, what });
    case "fix-asked-many":
      return t("Fix asked on #{n}: {k} problems", { n, k: vars.k ?? "" });
    case "fix-asked-comment":
      return t("Fix asked on #{n}: a review comment", { n });
    case "finding-fixing":
      return t("Fixing: {what}", { what });
    case "finding-fixing-many":
      return t("Fixing {k} findings", { k: vars.k ?? "" });
    case "kept-skip":
      return t("Kept a skipped test: {why}", { why: String(vars.why ?? "") });
    default:
      return code;
  }
}

const ICON: Record<string, string> = { "ci-failed": "CircleX", "ci-passed": "CircleCheck", "review-comments": "MessageCircle", "changes-requested": "MessageCircle", approved: "BadgeCheck", timer: "Timer", merged: "GitMerge", "merged-anyway": "GitMerge", closed: "GitPullRequestClosed", "archive-soon": "Archive", capped: "OctagonAlert", "kept-skip": "CircleMinus", "finding-fixing": "Wrench", "finding-fixing-many": "Wrench" };

export function PrEventLine({ item, theme }: PluginTimelineItemProps<z.output<typeof prEventCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  if (!cardsEnabled()) return null;
  const tone = d.tone === "ok" ? c.statusSuccess : d.tone === "bad" ? c.statusDanger : d.tone === "warn" ? c.statusWarning : c.foregroundMuted;
  const how = d.how === "woke" ? t("Woke the thread") : d.how === "queued" ? t("Queued for after this turn") : d.how === "context" ? t("Kept for the next turn") : d.how === "asked" ? t("You asked") : d.how === "you" ? t("It needs you") : null;
  const washed = d.tone === "ok" || d.tone === "bad" || d.tone === "warn";
  return (
    <View style={[COLUMN, { paddingVertical: 2 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingVertical: 5, paddingHorizontal: 11, borderRadius: 10, backgroundColor: washed ? soft(c, tone) : k.well, ...(washed ? null : ring(k.line2)) }}>
        <Icon name={ICON[d.code] ?? "Dot"} size={14} color={tone} />
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{eventLine(d.code, d.vars, t)}</Text>
        {how ? <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>{how}</Text> : null}
        <Text style={{ color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{t(ago(d.at))}</Text>
      </View>
    </View>
  );
}

/** Live from the agent's `faro.prwait`: only the banner of the latest turn shows; older ones fold away. */
export function WaitBanner({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof waitCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const toast = useToast();
  const care = useRpc(careAction);
  const [busy, setBusy] = useState<"check" | "off" | null>(null);
  const waitJson = useAgent(agentId, (a) => JSON.stringify(readWait(a.metadata as Record<string, unknown> | null | undefined)));
  const cwd = useAgent(agentId, (a) => a.cwd ?? null);
  const wait = waitJson && waitJson !== "null" ? (JSON.parse(waitJson) as NonNullable<ReturnType<typeof readWait>>) : null;
  if (!cardsEnabled() || !wait || wait.turnAt !== d.turnAt || !cwd) return null;
  const you = wait.what === "you";
  const tone = you ? c.statusWarning : wait.what === "ready" ? c.statusSuccess : c.foregroundMuted;
  const run = async (action: "check" | "off") => {
    if (busy) return;
    setBusy(action);
    try {
      await care({ cwd, agentId, action });
      toast.show(action === "check" ? t("Looked at it now.") : t("Stopped looking after it."));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View accessibilityRole="summary" style={{ flexDirection: "row", alignItems: "center", gap: 11, paddingVertical: 10, paddingLeft: 12, paddingRight: 8, borderRadius: 12, backgroundColor: you ? soft(c, c.statusWarning) : neutral(isLight(c.surface0)).well, ...(you ? null : ring(neutral(isLight(c.surface0)).line2)) }}>
        <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: soft(c, tone) }}>
          <Icon name={you ? "CircleAlert" : wait.what === "ready" ? "CircleCheck" : "Hourglass"} size={15} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{waitTitle(wait.what, d.pr, t)}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{wakesText(wait.wakes, t)}</Text>
        </View>
        <Button c={c} size="xs" variant="ghost" label={t("Check now")} busy={busy === "check"} disabled={!!busy} onPress={() => void run("check")} />
        <IconButton c={c} icon="X" size={24} label={t("Stop waiting")} tip={t("Stop waiting")} disabled={!!busy} onPress={() => void run("off")} />
      </View>
    </View>
  );
}
