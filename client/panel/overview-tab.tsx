import type { AgentRef, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ScrollView, Text, View } from "react-native";
import { verdictWords, type Verdict } from "../../shared/evidence";
import { vendorOf } from "../../shared/router";
import { ApproveRow } from "../approve";
import { MissionSection } from "../contract";
import { Meter, RollNumber, Skeleton } from "../flair";
import { SwarmCard } from "../hive";
import { useT } from "../i18n";
import { homeShort } from "../logic";
import { MoreMenu, type MoreGroup } from "../more";
import { Fold } from "../motion";
import { ModelMark, effortLabel } from "../picker";
import { PrPanel } from "../prpanel";
import { TurnProfileCard } from "../profile";
import { RadarCard } from "../radar";
import { TurnsList } from "../rewind";
import { MONO, SANS, ago, alpha, modelLabel, neutral, isLight, type Colors } from "../tokens";
import { Button, Label, ring } from "../ui";
import { AutoRunSection, ClaimsSection, HandoverRow, WorktreeCard } from "../workbench";
import type { PanelShipStep, PanelSummary, PanelTab, TrustKind } from "./types";
import { AgentLine, Fact, Notice, PlanCritic, ShipCard, TrustCard } from "./widgets";

export type PanelOverviewTabProps = {
  c: Colors;
  workspaceId: string;
  hostId: string;
  cwd: string;
  wsKind: string | null | undefined;
  navigation: PluginWorkspacePanelProps["navigation"];
  compact: boolean;
  touch: boolean;
  data: PanelSummary | undefined;
  agents: readonly AgentRef[];
  lead: { id: string } | undefined;
  leadProvider: string | null | undefined;
  leadModel: string | null;
  leadEffort: string | null;
  leadContext: number | null;
  leadRunning: boolean;
  leadKind: string | null;
  editor: string;
  openFilePath: string | null;
  approvalsOn: boolean;
  extra: null | "turns" | "approve" | "handover";
  busy: boolean;
  busyAction: string | null;
  canConfigure: boolean;
  canVerify: boolean;
  inspect: boolean;
  onSetInspect: (fn: (v: boolean) => boolean) => void;
  onSetInspectBool: (v: boolean) => void;
  repo: { isLoading: boolean; data?: { hash?: string | null; check?: string | null; files: Array<{ path: string; text: string; cut?: boolean }> } | undefined; refetch: () => Promise<unknown> };
  ship: PanelShipStep;
  /** The ship step is docked in the panel's sticky bar (narrow panels), so the card here steps aside. */
  shipDocked?: boolean;
  trust: { kind: TrustKind | "unproven"; source?: "turn" | "panel" | "host"; command?: string | null; at?: string | null; notCovered?: string | null; verdict?: string; ran?: number };
  checkRun: { ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean; at: string } | null;
  driftNote: string;
  driftFiles: string[];
  moreGroups: MoreGroup[];
  onSetTab: (t: PanelTab) => void;
  onRestartFresh: () => void;
  onTrustDetected: () => void;
  onTrustFiles: () => void;
  onConfigure: () => void;
  onVerify: () => void;
  onCommit: () => void;
  onOpenPr: () => void;
  onStartAgent: () => void;
  onScopeDrift: (msg: string) => void;
};

export function PanelOverviewTab(p: PanelOverviewTabProps) {
  const { c, workspaceId, hostId, cwd, wsKind, navigation, compact, touch, data, agents, lead, leadProvider, leadModel, leadEffort, leadContext, leadRunning, editor, openFilePath, approvalsOn, extra, busy, busyAction, canConfigure, canVerify, inspect, repo, ship, trust, checkRun, driftNote, moreGroups } = p;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const muted = { color: c.foregroundMuted, fontSize: 12, fontFamily: SANS } as const;
  const when = (iso: string | null | undefined) => t(ago(iso));
  const trustAge = when(trust.at);
  const unprovenWords = verdictWords({ verdict: (trust.verdict ?? "none") as Verdict, ran: trust.ran ?? 0 });
  const unprovenTitle = unprovenWords.title === "{n} commands ran, none was a check" ? t("{n} commands ran, none was a check", { n: trust.ran ?? 0 }) : t(unprovenWords.title);
  const notCovered = trust.notCovered ? ` ${t("Not covered: {what}", { what: trust.notCovered })}` : "";

  const verifyButton = (
    <Button
      c={c}
      size="xs"
      variant="secondary"
      icon="FlaskConical"
      label={t("Verify")}
      busy={busyAction === "verify"}
      disabled={!canVerify}
      onPress={p.onVerify}
      accessibilityLabel={data?.check ? t("Verify: run {command} here; only a failure goes to the agent", { command: data.check }) : t("Verify")}
    />
  );

  const verifyNowButton = (
    <Button
      c={c}
      size="xs"
      variant="secondary"
      icon="FlaskConical"
      label={t("Verify now")}
      busy={busyAction === "verify"}
      disabled={!canVerify}
      onPress={p.onVerify}
      accessibilityLabel={data?.check ? t("Verify now: run {command} here; only a failure goes to the agent", { command: data.check }) : t("Verify now")}
    />
  );

  return (
    <>
      <SwarmCard c={c} workspaceId={workspaceId} hostId={hostId} navigation={navigation} onChanges={() => p.onSetTab("changes")} />
      {cwd && data?.isRepo ? <RadarCard c={c} cwd={cwd} workspaceId={workspaceId} hostId={hostId} /> : null}
      <View style={{ gap: 2 }}>
        {data?.branch ? (
          <Fact c={c} label={t("Branch")}>
            <Icon name="GitBranch" size={13} color={c.foregroundMuted} />
            <Text numberOfLines={1} selectable style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontFamily: MONO }}>
              {data.branch}
            </Text>
            {data.ahead || data.behind ? (
              <View style={{ paddingHorizontal: 6, height: 18, borderRadius: 6, justifyContent: "center", ...ring(k.line2) }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{`↑${data.ahead ?? 0} ↓${data.behind ?? 0}`}</Text>
              </View>
            ) : null}
          </Fact>
        ) : null}
        {cwd ? (
          <Fact c={c} label={wsKind === "worktree" ? t("Worktree") : t("Folder")}>
            <Icon name="Folder" size={13} color={c.foregroundMuted} />
            <Text numberOfLines={1} selectable style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontFamily: MONO }}>
              {homeShort(cwd)}
            </Text>
          </Fact>
        ) : null}
        {leadProvider ? (
          <Fact c={c} label={t("Model")}>
            <ModelMark c={c} vendor={vendorOf(leadProvider, leadModel)} model={leadModel} size={13} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 13, fontWeight: "500", fontFamily: SANS }}>
              {modelLabel(leadProvider, leadModel).replace(/^./, (m) => m.toUpperCase())}
            </Text>
            {leadEffort ? <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{`· ${t(effortLabel(leadEffort))}`}</Text> : null}
          </Fact>
        ) : null}
        {lead && typeof leadContext === "number" ? (
          <Fact c={c} label={t("Context")}>
            <Meter c={c} share={leadContext} mark={0.6} width={92} />
            <RollNumber
              value={`${Math.round(leadContext * 100)}%`}
              size={12}
              weight="500"
              color={leadContext >= 0.85 ? c.statusDanger : leadContext >= 0.6 ? c.statusWarning : c.foreground}
            />
            {leadContext >= 0.6 && !leadRunning ? (
              <Button
                c={c}
                size="xs"
                variant="ghost"
                label={t("Restart fresh")}
                busy={busyAction === "restart"}
                disabled={!!busyAction}
                accessibilityLabel={t("Restart fresh: write progress, then continue in a clean agent")}
                onPress={p.onRestartFresh}
              />
            ) : null}
          </Fact>
        ) : null}
      </View>

      {data?.untrusted?.detected && data.untrusted.check ? (
        <Notice c={c} tone={c.statusWarning} icon="ShieldQuestion" title={t("Let Faro run this repo's check?")}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {t("Faro found it in {source}. With your OK it runs it on its own: on subagent results, Auto-Run, Arena and Schedules. Run check and Verify work either way.", { source: data.untrusted.detected })}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, paddingVertical: 8, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text>
            <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, fontFamily: MONO }}>
              {data.untrusted.check}
            </Text>
          </View>
          <View style={{ flexDirection: "row" }}>
            <Button
              c={c}
              size="xs"
              variant="primary"
              icon="ShieldCheck"
              label={t("Allow")}
              busy={busyAction === "trust"}
              disabled={!!busyAction}
              onPress={p.onTrustDetected}
              accessibilityLabel={t("Let Faro run {command} in this repo on its own", { command: data.untrusted.check })}
            />
          </View>
        </Notice>
      ) : data?.untrusted ? (
        <Notice c={c} tone={c.statusWarning} icon="ShieldQuestion" title={t("Trust this repo's .faro files?")}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {[
              data.untrusted.check ? t("A check command (below) that agents would run.") : "",
              data.untrusted.commands?.length ? t("{n} more commands Faro would run (below).", { n: data.untrusted.commands.length }) : "",
              data.untrusted.rules ? t("{n} rules for agents.", { n: data.untrusted.rules }) : "",
              data.untrusted.snippets ? t("{n} snippets.", { n: data.untrusted.snippets }) : "",
            ]
              .filter(Boolean)
              .join(" ") || t("Its .faro/config.json.")}{" "}
            {t("Ignored until you trust them; any edit asks again.")}
          </Text>
          {data.untrusted.check || data.untrusted.commands?.length ? (
            <View style={{ flexDirection: "row", gap: 8, paddingVertical: 8, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text>
              <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
                {[
                  data.untrusted.check ?? "",
                  data.untrusted.fullCheck ? t("Before a PR: {command}", { command: data.untrusted.fullCheck }) : "",
                  ...(data.untrusted.commands ?? []),
                ]
                  .filter(Boolean)
                  .join("\n")}
              </Text>
            </View>
          ) : null}
          {data.untrusted.tooBig?.length ? (
            <Text style={{ color: c.statusDanger, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
              {t("{files} is over 64 KB: Faro ignores it until it's shorter.", { files: data.untrusted.tooBig.join(", ") })}
            </Text>
          ) : null}
          <Fold open={inspect} gap={8}>
            {repo.isLoading ? (
              <Skeleton c={c} kind="lines" rows={4} label={t("Loading")} />
            ) : !repo.data?.files.length ? (
              <Text style={muted}>{t("No files to show.")}</Text>
            ) : (
              repo.data.files.map((f) => (
                <View key={f.path} style={{ gap: 4 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: MONO }}>{f.path}</Text>
                  <ScrollView style={{ maxHeight: 220, borderRadius: 10, backgroundColor: k.code, ...ring(k.line2) }} contentContainerStyle={{ padding: 8 }} nestedScrollEnabled>
                    <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                      {f.text}
                      {f.cut ? `\n… ${t("(cut)")}` : ""}
                    </Text>
                  </ScrollView>
                </View>
              ))
            )}
          </Fold>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Button
              c={c}
              size="xs"
              variant="primary"
              icon="ShieldCheck"
              label={t("Trust")}
              busy={busyAction === "trust"}
              disabled={!!busyAction}
              onPress={p.onTrustFiles}
              accessibilityLabel={t("Trust this repo's .faro/check and .faro/config.json as they are now")}
            />
            <Button c={c} size="xs" variant="ghost" icon={inspect ? "ChevronUp" : "ChevronDown"} label={inspect ? t("Hide files") : t("Inspect files")} onPress={() => p.onSetInspect((v) => !v)} />
          </View>
        </Notice>
      ) : null}

      {canConfigure ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 9, paddingLeft: 12, paddingRight: 10, borderRadius: 12, ...ring(k.line2) }}>
          <Icon name="FileCog" size={15} color={c.foregroundMuted} />
          <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {t("No .faro/config.json yet")}
          </Text>
          <Button
            c={c}
            size="xs"
            variant="secondary"
            label={t("Configure repo")}
            busy={busyAction === "configure"}
            disabled={!!busyAction}
            onPress={p.onConfigure}
            accessibilityLabel={repo.data?.check ? t("Write .faro/config.json with the check {command} and trust it", { command: repo.data.check }) : t("Write a starting .faro/config.json and trust it")}
          />
        </View>
      ) : null}

      {cwd && data?.isRepo && (lead || data.check) ? (
        trust.kind === "ok" ? (
          <TrustCard
            c={c}
            kind="ok"
            title={t("Verified")}
            age={trustAge}
            body={`${
              trust.source === "turn"
                ? trust.command
                  ? t("{command} passed in the agent's last turn, after its last edit.", { command: trust.command })
                  : t("A check passed in the agent's last turn, after its last edit.")
                : trust.command
                  ? t("{command} passed on the latest changes.", { command: trust.command })
                  : t("The check passed on the latest changes.")
            }${notCovered}`}
          />
        ) : trust.kind === "unproven" ? (
          <TrustCard
            c={c}
            kind="stale"
            title={unprovenTitle}
            age={trustAge}
            body={`${
              trust.verdict === "stale"
                ? t("A check passed, but the agent changed files after it.")
                : trust.verdict === "commands"
                  ? t("Commands ran, but none of them checks the work.")
                  : t("The agent changed files, and nothing ran that proves it works.")
            }${notCovered}`}
          >
            {verifyNowButton}
          </TrustCard>
        ) : trust.kind === "stale" ? (
          <TrustCard c={c} kind="stale" title={t("Not verified")} age={trustAge} body={`${t("The check passed, but the agent has changed files since.")}${notCovered}`}>
            {verifyButton}
          </TrustCard>
        ) : trust.kind === "failed" ? (
          <TrustCard
            c={c}
            kind="failed"
            title={t("Not verified")}
            age={trustAge}
            body={`${
              trust.source === "turn"
                ? trust.command
                  ? t("{command} failed in the agent's last turn.", { command: trust.command })
                  : t("A check the agent ran failed.")
                : trust.command
                  ? t("{command} failed.", { command: trust.command })
                  : t("The check failed.")
            }${notCovered}`}
          >
            {verifyButton}
            {checkRun && !checkRun.ok ? <Button c={c} size="xs" variant="ghost" icon="TerminalSquare" label={t("Output")} onPress={() => p.onSetTab("checks")} /> : null}
          </TrustCard>
        ) : (
          <TrustCard
            c={c}
            kind="none"
            title={t("Nothing verified yet")}
            body={data.check ? t("Verify runs {command} here; only a failure goes to the agent.", { command: data.check }) : t("No check command here: Verify asks the agent to check its work.")}
          >
            {verifyButton}
          </TrustCard>
        )
      ) : null}

      {driftNote ? (
        <View style={{ flexDirection: "row", gap: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, ...ring(alpha(c.statusWarning, 0.3)) }}>
          <View style={{ paddingTop: 1 }}>
            <Icon name="TriangleAlert" size={15} color={c.statusWarning} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 8, alignItems: "flex-start" }}>
            <Text style={{ color: c.statusWarning, fontSize: 12, lineHeight: 18, fontFamily: SANS }}>
              <Text style={{ fontWeight: "600", fontFamily: SANS }}>{t("Scope drift?")}</Text> {driftNote}
            </Text>
            {lead ? (
              <Button
                c={c}
                size="xs"
                variant="secondary"
                icon="Undo2"
                label={t("Only what I asked")}
                busy={busyAction === "scope"}
                disabled={!!busyAction}
                onPress={() =>
                  p.onScopeDrift(
                    `Stay within what I asked. Revert changes outside the task${p.driftFiles.length ? ` (${p.driftFiles.slice(0, 12).join(", ")})` : ""} unless they're needed for it, and say which you kept and why.`,
                  )
                }
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {lead ? <TurnProfileCard c={c} agent={lead as never} /> : null}
      {lead ? <MissionSection c={c} agentId={lead.id} /> : null}

      {p.shipDocked ? null : ship?.kind === "commit" ? (
        <ShipCard
          c={c}
          icon="GitCommitHorizontal"
          title={ship.files === 1 ? t("Commit 1 file") : t("Commit {n} files", { n: ship.files })}
          sub={t("Then open a pull request")}
          busy={busyAction === "commit"}
          disabled={!!busyAction}
          onPress={p.onCommit}
        />
      ) : ship?.kind === "pr" ? (
        <ShipCard
          c={c}
          icon="GitPullRequest"
          title={t("Open a pull request")}
          sub={data?.fullCheck ? t("Runs {command} first, then pushes", { command: data.fullCheck }) : ship.ahead === 1 ? t("Pushes 1 commit") : t("Pushes {n} commits", { n: ship.ahead })}
          busy={busyAction === "pr"}
          disabled={!!busyAction}
          onPress={p.onOpenPr}
        />
      ) : null}

      {cwd ? <WorktreeCard c={c} cwd={cwd} hostId={hostId} /> : null}
      {cwd && data?.isRepo ? <PrPanel c={c} cwd={cwd} hostId={hostId} leadId={lead?.id ?? null} ahead={data.ahead ?? 0} editor={editor} onOpenChanges={() => p.onSetTab("changes")} /> : null}
      {cwd && data?.isRepo ? <AutoRunSection c={c} cwd={cwd} hostId={hostId} workspaceId={workspaceId} /> : null}
      {cwd && data?.isRepo ? <PlanCritic c={c} cwd={cwd} workspaceId={workspaceId} /> : null}

      <View style={{ gap: 2 }}>
        <Label c={c} small count={agents.length}>
          {t("Agents")}
        </Label>
        {agents.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 2 }}>
            <Text style={[muted, { flex: 1 }]}>{t("No agents here yet.")}</Text>
            <Button
              c={c}
              size="sm"
              variant="secondary"
              icon="Plus"
              label={t("Start agent here")}
              busy={busyAction === "start"}
              disabled={!!busyAction}
              onPress={p.onStartAgent}
              accessibilityLabel={t("Start an agent in this workspace with your default profile")}
            />
          </View>
        ) : (
          agents.map((ref) => <AgentLine key={ref.key} agentRef={ref} c={c} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />)
        )}
      </View>

      {cwd ? <ClaimsSection c={c} cwd={cwd} hostId={hostId} busy={busy} /> : null}
      {lead && (approvalsOn || extra === "approve") ? <ApproveRow c={c} agentId={lead.id} /> : null}
      <Fold open={extra === "turns" && !!lead && !!data?.isRepo} gap={16}>
        {lead ? <TurnsList c={c} agentId={lead.id} /> : null}
      </Fold>
      <Fold open={extra === "handover" && !!cwd} gap={16}>
        {cwd ? <HandoverRow c={c} cwd={cwd} leadId={lead?.id ?? null} editor={editor} file={openFilePath} leadRunning={leadRunning} /> : null}
      </Fold>

      <MoreMenu c={c} compact={compact || touch} label={t("Review, rewind and more")} groups={moreGroups} />
    </>
  );
}
