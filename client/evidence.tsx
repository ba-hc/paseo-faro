/**
 * Evidence under a final answer: what the turn actually ran, and whether that proves the work.
 * "Verified" appears only for a check that passed after the last edit; otherwise the card says
 * what is missing and offers Verify now, which runs the project check on the host.
 */
import { useAgent, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { CHECK_META, verifyWorkspace } from "../shared/contracts";
import { EVIDENCE_KIND, verdictWords, type Proof } from "../shared/evidence";
import { AP_KIND } from "../shared/approve";
import { PR_EVENT_KIND, WAIT_KIND, approvalsCard, evidenceCard, prEventCard, waitCard } from "../shared/review-contracts";
import { guarded } from "./boundary";
import { useT } from "./i18n";
import { MONO, R, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { Button, ring, soft } from "./ui";
import { cardsEnabled } from "./nav";
import { ApprovalsCardView } from "./approve";
import { ClaimRow, PlanLine, SureLine } from "./proofs";
import { PrEventLine, WaitBanner } from "./prcards";

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One thing that ran: a tick or a cross, the command, its exit code and what its output said. */
function ProofChip({ c, proof }: { c: Colors; proof: Proof }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  // A passing check or a screenshot is proof, so it is green; a command that isn't a check only ran.
  const proves = proof.kind !== "command";
  const tone = !proof.ok ? c.statusDanger : proves ? c.statusSuccess : c.foregroundMuted;
  const icon = proof.kind === "shots" ? "Image" : proof.kind === "helper" ? "GitBranch" : proof.ok ? "Check" : "X";
  const label = proof.kind === "shots" ? t("Screenshots") : proof.kind === "helper" ? t("Faro checked a helper's claim") : proof.label;
  const result = proof.kind === "shots" ? t("before and after") : proof.kind === "helper" ? (proof.ok ? t("holds") : t("doesn't hold")) : proof.result;
  const exit = proof.exit !== null ? t("exit {n}", { n: proof.exit }) : null;
  const said = [exit, result].filter(Boolean).join(" · ");
  return (
    <View
      accessibilityLabel={[label, said].filter(Boolean).join(", ")}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", height: 24, paddingHorizontal: 9, borderRadius: R.chip, backgroundColor: proves || !proof.ok ? soft(c, tone) : k.well, ...(proves || !proof.ok ? null : ring(k.line2)) }}
    >
      <Icon name={icon} size={12} color={tone} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 11.5, fontFamily: proof.kind === "command" || proof.kind === "check" ? MONO : SANS }}>
        {label}
      </Text>
      {said ? (
        <Text numberOfLines={1} style={{ flexShrink: 0, color: c.foregroundMuted, fontSize: 11, fontVariant: ["tabular-nums"], fontFamily: SANS }}>
          {said}
        </Text>
      ) : null}
    </View>
  );
}

/** A check the daemon ran after the answer (Verify now), newer than the card: it is evidence too. */
type Rerun = { ok: boolean; command: string | null; at: string };

export function EvidenceCard({ item, theme, agentId }: PluginTimelineItemProps<z.output<typeof evidenceCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const toast = useToast();
  const k = neutral(isLight(c.surface0));
  const verify = useRpc(verifyWorkspace);
  const [busy, setBusy] = useState(false);
  const cwd = useAgent(agentId, (a) => a.cwd ?? null);
  // Verify now writes its result on the agent: a pass after this card turns it green on every device.
  const rerun = useAgent(
    agentId,
    (a): Rerun | null => {
      const v = (a.metadata as Record<string, unknown> | null | undefined)?.[CHECK_META] as { ok?: unknown; command?: unknown; at?: unknown } | null | undefined;
      return v && typeof v.at === "string" && typeof v.ok === "boolean" ? { ok: v.ok, command: typeof v.command === "string" ? v.command : null, at: v.at } : null;
    },
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.ok === y.ok && x.command === y.command),
  );
  if (!cardsEnabled()) return null;
  const verifiedHere = !!rerun && rerun.ok && rerun.at > d.at;
  const words = verdictWords(d);
  const verdict = verifiedHere ? "verified" : d.verdict;
  const tone = verdict === "verified" ? c.statusSuccess : verdict === "failed" ? c.statusDanger : c.statusWarning;
  const title = verifiedHere ? t("Verified") : words.title === "{n} commands ran, none was a check" ? t("{n} commands ran, none was a check", { n: d.ran }) : t(words.title);
  const said =
    verdict === "verified"
      ? verifiedHere
        ? rerun?.command
          ? t("{command} passed here, after the answer.", { command: rerun.command })
          : t("The check passed here, after the answer.")
        : t("A check passed after the last edit.")
      : verdict === "failed"
        ? t("A check the agent ran failed.")
        : verdict === "stale"
          ? t("A check passed, but the agent changed files after it.")
          : verdict === "commands"
            ? t("Commands ran, but none of them checks the work.")
            : t("It changed files, and nothing ran that proves it works.");
  const proved = d.proofs.some((p) => p.kind !== "command" && p.ok);
  const runIt = async () => {
    if (busy || !cwd) return;
    setBusy(true);
    try {
      const r = await verify({ cwd, agentId });
      toast.show(r.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[COLUMN, { paddingVertical: 4 }]}>
      <View style={{ gap: 8, padding: 10, borderRadius: R.control, backgroundColor: verdict === "verified" ? soft(c, tone) : k.well, ...(verdict === "verified" ? null : ring(k.line2)) }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingRight: 2 }}>
            <Icon name={proved ? "FlaskConical" : "Terminal"} size={13} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{proved ? t("Evidence") : t("Ran")}</Text>
          </View>
          {d.proofs.length ? d.proofs.map((p, i) => <ProofChip key={`${p.kind}:${p.label}:${i}`} c={c} proof={p} />) : <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("Nothing ran that proves it.")}</Text>}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={verdict === "verified" ? "ShieldCheck" : verdict === "failed" ? "ShieldX" : "ShieldAlert"} size={15} color={tone} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>{said}</Text>
          </View>
          {verdict !== "verified" && cwd ? (
            <Button c={c} size="xs" variant="secondary" icon="FlaskConical" label={t("Verify now")} busy={busy} disabled={busy} onPress={() => void runIt()} accessibilityLabel={t("Verify now: run the project check here; only a failure goes to the agent")} />
          ) : null}
        </View>
        {d.notCovered ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            <Text style={{ fontWeight: "600", fontFamily: SANS }}>{t("Not covered:")}</Text> {d.notCovered}
          </Text>
        ) : null}
        {d.sure ? <SureLine c={c} agentId={agentId} sure={d.sure} /> : null}
        {d.claims?.length ? (
          <View style={{ gap: 2 }}>
            {d.claims.map((cl, i) => (
              <ClaimRow key={`${i}:${cl.text}`} c={c} agentId={agentId} claim={cl} />
            ))}
          </View>
        ) : null}
        {d.plan ? <PlanLine c={c} agentId={agentId} plan={d.plan} /> : null}
      </View>
    </View>
  );
}

/** Timeline renderers Faro's review features add; index.client.tsx calls this once. */
export function addReviewTimeline(client: PluginClientContext): Array<() => void> {
  return [
    client.addTimelineRenderer({ kind: EVIDENCE_KIND, version: 1, schema: evidenceCard, Component: guarded("evidence card", EvidenceCard) }),
    client.addTimelineRenderer({ kind: PR_EVENT_KIND, version: 1, schema: prEventCard, Component: guarded("PR line", PrEventLine) }),
    client.addTimelineRenderer({ kind: WAIT_KIND, version: 1, schema: waitCard, Component: guarded("PR waiting banner", WaitBanner) }),
    client.addTimelineRenderer({ kind: AP_KIND, version: 1, schema: approvalsCard, Component: guarded("Approve for me log", ApprovalsCardView) }),
  ];
}
