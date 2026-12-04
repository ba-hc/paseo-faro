import { Icon } from "@getpaseo/plugin/client/ui";
import { ScrollView, Text, View } from "react-native";
import { failureExcerpt } from "../../shared/clean";
import { AffectedSection } from "../affected";
import { BenchSection } from "../bench";
import { BootSection } from "../boot";
import { CoverageSection } from "../coverage";
import { Skeleton } from "../flair";
import { useT } from "../i18n";
import { LabSection } from "../lab";
import { useFlash } from "../motion";
import { ProblemsSection } from "../problems";
import { SizeSection } from "../size";
import { MONO, SANS, isLight, neutral, type Colors } from "../tokens";
import { Button, IconButton, Label, Tag, ring } from "../ui";

export type PanelChecksTabProps = {
  c: Colors;
  cwd: string;
  workspaceId: string;
  hostId: string;
  leadId: string | null;
  isRepo: boolean;
  checkCmd: string | null;
  summaryLoading: boolean;
  canConfigure: boolean;
  checking: boolean;
  busyAction: string | null;
  canVerify: boolean;
  checkRun: { ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean; at: string } | null;
  onDismissCheckRun: () => void;
  onConfigure: () => void;
  onVerify: () => void;
  onRunLocally: () => void;
  onCopy: (text: string) => Promise<boolean>;
  onSendFailure: (msg: string) => void;
};

export function PanelChecksTab(p: PanelChecksTabProps) {
  const { c, cwd, workspaceId, hostId, leadId, isRepo, checkCmd, summaryLoading, canConfigure, checking, busyAction, canVerify, checkRun } = p;
  const t = useT();
  const [outputCopied, flashOutput] = useFlash();
  const k = neutral(isLight(c.surface0));
  const muted = { color: c.foregroundMuted, fontSize: 12, fontFamily: SANS } as const;

  const checkTag = checkRun
    ? checkRun.command === null
      ? <Tag c={c} label={t("No check found")} />
      : checkRun.ok
        ? <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("Passed in {s} s", { s: Math.max(1, Math.round(checkRun.ms / 1000)) })} />
        : <Tag c={c} tone={c.statusDanger} icon="X" label={checkRun.timedOut ? t("Timed out after 5 min") : t("Failed")} />
    : null;

  return (
    <>
      <View style={{ gap: 8 }}>
        <Label c={c} small trailing={checkTag ?? undefined}>
          {t("Project check")}
        </Label>
        {checkCmd ? (
          <View accessibilityLabel={t("Check: {command}", { command: checkCmd })} style={{ flexDirection: "row", gap: 8, paddingVertical: 9, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text>
            <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
              {checkCmd}
            </Text>
          </View>
        ) : summaryLoading ? (
          <Skeleton c={c} kind="lines" rows={1} label={t("Loading")} />
        ) : (
          <Text style={muted}>{leadId ? t("No check command here: Verify asks the agent to check its work.") : t("No check found")}</Text>
        )}
        {canConfigure ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 9, paddingLeft: 12, paddingRight: 10, borderRadius: 12, ...ring(k.line2) }}>
            <Icon name="FileCog" size={15} color={c.foregroundMuted} />
            <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("No .faro/config.json yet")}</Text>
            <Button c={c} size="xs" variant="secondary" label={t("Configure repo")} busy={busyAction === "configure"} disabled={!!busyAction} onPress={p.onConfigure} />
          </View>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 2 }}>
          <Button
            c={c}
            size="sm"
            variant="primary"
            icon="FlaskConical"
            label={t("Verify")}
            busy={busyAction === "verify"}
            disabled={!canVerify}
            onPress={p.onVerify}
            accessibilityLabel={checkCmd ? t("Verify: run {command} here; only a failure goes to the agent", { command: checkCmd }) : t("Verify")}
          />
          {checkCmd ? (
            <Button
              c={c}
              size="sm"
              variant="secondary"
              label={t("Check only")}
              busy={checking && busyAction !== "verify"}
              disabled={checking}
              onPress={p.onRunLocally}
              accessibilityLabel={t("Run {command} here, without an agent", { command: checkCmd })}
            />
          ) : null}
          <View style={{ flex: 1 }} />
          {checkRun ? (
            <>
              <Button
                c={c}
                size="sm"
                variant="ghost"
                icon={outputCopied ? "Check" : "Copy"}
                label={outputCopied ? t("Copied") : t("Copy output")}
                onPress={() =>
                  void p.onCopy(checkRun.output).then((ok) => {
                    if (ok) flashOutput();
                  })
                }
              />
              <IconButton c={c} icon="X" label={t("Dismiss")} size={26} onPress={p.onDismissCheckRun} />
            </>
          ) : null}
        </View>
      </View>
      {checkRun?.output ? (
        <View style={{ gap: 8 }}>
          <Label c={c} small>
            {t("Output")}
          </Label>
          <ScrollView style={{ maxHeight: 220, borderRadius: 10, backgroundColor: k.code, ...ring(k.line2) }} contentContainerStyle={{ paddingVertical: 10, paddingHorizontal: 12 }} nestedScrollEnabled>
            <Text selectable style={{ color: c.foreground, fontSize: 11.5, lineHeight: 18, fontFamily: MONO }}>
              {checkRun.output}
            </Text>
          </ScrollView>
          {!checkRun.ok && checkRun.command && leadId ? (
            <View style={{ flexDirection: "row" }}>
              <Button
                c={c}
                size="sm"
                variant="secondary"
                icon="Send"
                label={t("Send failure to agent")}
                busy={busyAction === "failure"}
                disabled={!!busyAction}
                onPress={() => p.onSendFailure(`\`${checkRun.command}\` fails. Fix what your changes broke and run it again, quoting the output.\n\n\`\`\`text\n${failureExcerpt(checkRun.output, 2500)}\n\`\`\``)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {cwd && isRepo ? <AffectedSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <LabSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <CoverageSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <ProblemsSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <BootSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <SizeSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
      {cwd && isRepo ? <BenchSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} agentId={leadId} /> : null}
    </>
  );
}
