import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Platform, ScrollView, View, type ViewStyle } from "react-native";
import { trustView } from "../shared/evidence";
import { blastRead, blastRun, interrogateRead, interrogateRun, verifySetup } from "../shared/pstack";
import { afterSend } from "../shared/hunks";
import { useT } from "./i18n";
import { shareNavigation, useCoarsePointer } from "./nav";
import { PanelChangesTab } from "./panel/changes-tab";
import { PanelChecksTab } from "./panel/checks-tab";
import { PanelOverviewTab } from "./panel/overview-tab";
import { QUICK_MAX_FILES } from "./panel/types";
import { usePanelActions } from "./panel/use-panel-actions";
import { usePanelQueries } from "./panel/use-panel-queries";
import { waitTitle } from "./prpanel";
import { ago } from "./tokens";
import { Enter, IconButton, Loading, Segmented, Tag } from "./ui";
import { reviewMessage } from "./workbench";
import { useHouseNoteSender } from "./house";
import { FaroFeeds } from "./inbox";
import { PreShipRigor, ShipBar, provenFindings } from "./panel/widgets";

const WEB = Platform.OS === "web";

// ── Panel steps ── (pure: tests/controls-port.test.mjs reads this block)
/** The one next step the ship card offers: commit what is dirty, else open a PR for what is ahead. */
export type ShipStep = { kind: "commit"; files: number } | { kind: "pr"; ahead: number } | null;
export function shipStep(s: { isRepo: boolean; files: number; ahead: number; lead: boolean; commitWithLead: boolean }): ShipStep {
  if (!s.isRepo) return null;
  if (s.files > 0) return s.lead || !s.commitWithLead ? { kind: "commit", files: s.files } : null;
  return s.ahead > 0 && s.lead ? { kind: "pr", ahead: s.ahead } : null;
}
/** What the trust card says about the latest check: passed since the last turn began, before it, failed, or never ran. */
export type TrustKind = "ok" | "stale" | "failed" | "none";
export function trustState(
  last: { ok?: unknown; command?: unknown; at?: unknown } | null | undefined,
  turnAt: string | null,
): { kind: TrustKind; command: string | null; at: string | null } {
  if (!last || typeof last.at !== "string") return { kind: "none", command: null, at: null };
  const command = typeof last.command === "string" && last.command ? last.command : null;
  if (last.ok !== true) return { kind: "failed", command, at: last.at };
  return { kind: turnAt && turnAt > last.at ? "stale" : "ok", command, at: last.at };
}
// ── End of panel steps ──

export function OverviewPanel({ theme, workspaceId, navigation, host, layout }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const t = useT();
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);

  const touch = useCoarsePointer();
  const noteHouse = useHouseNoteSender();
  const q = usePanelQueries({ workspaceId, host });

  const localCheck = q.checkRun?.command ? { ok: q.checkRun.ok, command: q.checkRun.command, at: q.checkRun.at } : null;
  const hostTrust = trustState(localCheck && localCheck.at > (typeof q.leadCheck?.at === "string" ? q.leadCheck.at : "") ? localCheck : q.leadCheck, q.checkpointAt ?? null);
  const trust = trustView(hostTrust, q.leadEvidence);
  const act = usePanelActions(q, { theme, workspaceId, navigation, host }, trust.kind === "ok");

  // 1.25 Pre-ship rigor: the last Interrogate and Blast Radius reports for this folder. Reads only; a run is your tap.
  const queryClient = useQueryClient();
  const readInterrogate = useRpc(interrogateRead);
  const readBlast = useRpc(blastRead);
  const runInterrogate = useRpc(interrogateRun);
  const runBlast = useRpc(blastRun);
  const runVerifySetup = useRpc(verifySetup);
  const rigorCwd = q.cwd;
  const interrogate = useQuery({ queryKey: ["faro-interrogate", host.id, rigorCwd], queryFn: () => readInterrogate({ cwd: rigorCwd }), enabled: !!rigorCwd, staleTime: 60_000 });
  const blast = useQuery({ queryKey: ["faro-blast", host.id, rigorCwd], queryFn: () => readBlast({ cwd: rigorCwd }), enabled: !!rigorCwd, staleTime: 60_000 });
  const [rigorBusy, setRigorBusy] = useState<"interrogate" | "blast" | "verify" | null>(null);
  const rigor = async (kind: "interrogate" | "blast" | "verify") => {
    if (!rigorCwd || rigorBusy) return;
    setRigorBusy(kind);
    try {
      if (kind === "interrogate") {
        const out = await runInterrogate({ cwd: rigorCwd, adversaries: true });
        if (out.report) queryClient.setQueryData(["faro-interrogate", host.id, rigorCwd], { report: out.report });
        if (out.ok) act.toast.show(t("Interrogate finished: {n} proven, {d} dropped", { n: provenFindings(out.report).length, d: out.report?.droppedCount ?? 0 }));
        else act.toast.error(out.message);
      } else if (kind === "blast") {
        const out = await runBlast({ cwd: rigorCwd });
        if (out.report) queryClient.setQueryData(["faro-blast", host.id, rigorCwd], { report: out.report });
        if (out.ok && out.report) act.toast.show(t("Blast radius: proof level L{n}", { n: out.report.proofLevel }));
        else act.toast.error(out.message);
      } else {
        const out = await runVerifySetup({ cwd: rigorCwd, write: true });
        if (out.writtenPath) act.toast.show(t("Wrote {path}", { path: out.writtenPath }));
        else act.toast.error(out.message);
      }
    } catch (error) {
      act.toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setRigorBusy(null);
    }
  };

  if (!q.ws) {
    return (
      <View style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", justifyContent: "center" }}>
        <Loading c={c} />
      </View>
    );
  }

  const data = q.data;
  const drift = data?.drift ?? null;
  const sprawl = q.leadKind === "quick" && (data?.files.length ?? 0) > QUICK_MAX_FILES;
  const driftFiles = [...(drift?.sensitive ?? []), ...(drift?.unplanned ?? [])];
  const driftNote = [
    drift?.sensitive.length ? t("Sensitive: {files}.", { files: `${drift.sensitive.slice(0, 4).join(", ")}${drift.sensitive.length > 4 ? "…" : ""}` }) : "",
    drift?.unplanned.length ? t("{n} files not in .faro/plan.md.", { n: drift.unplanned.length }) : "",
    sprawl ? t("A quick task changed {n} files.", { n: data?.files.length ?? 0 }) : "",
  ]
    .filter(Boolean)
    .join(" ");

  const canConfigure = !!data?.isRepo && !data.untrusted && !!q.repo.data && !q.repo.data.hasConfig && q.repo.data.trusted;
  const ship = shipStep({ isRepo: !!data?.isRepo, files: data?.files.length ?? 0, ahead: data?.ahead ?? 0, lead: !!q.lead, commitWithLead: q.commitWith === "lead" });

  // On a narrow panel (a phone) the next ship step docks in a sticky bar under the scroll.
  const dockShip = layout.compact && !!ship;

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <FaroFeeds />
      <View style={{ height: 50, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 10 }}>
        <Segmented
          c={c}
          stretch={false}
          label={t("Panel view")}
          value={q.tab}
          onChange={q.setTab}
          options={[
            { key: "overview", label: t("Overview") },
            { key: "changes", label: t("Changes") },
            { key: "checks", label: t("Checks") },
          ]}
        />
        <View style={{ flex: 1 }} />
        <IconButton c={c} icon="RefreshCw" label={t("Refresh")} size={26} onPress={() => void q.summary.refetch()} />
      </View>
      {q.leadWait && !q.leadRunning ? (
        <Enter style={{ flexDirection: "row", paddingHorizontal: 14, paddingBottom: 8 }}>
          <Tag
            c={c}
            tone={q.leadWait.what === "you" ? c.statusWarning : q.leadWait.what === "ready" ? c.statusSuccess : undefined}
            icon={q.leadWait.what === "you" ? "CircleAlert" : q.leadWait.what === "ready" ? "CircleCheck" : "Hourglass"}
            label={waitTitle(q.leadWait.what, q.leadWait.pr, t)}
          />
        </Enter>
      ) : null}
      <ScrollView
        style={[{ flex: 1 }, WEB ? ({ maskImage: "linear-gradient(to bottom, #000 calc(100% - 24px), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 24px), transparent)" } as unknown as ViewStyle) : null]}
        contentContainerStyle={{ paddingTop: 2, paddingHorizontal: 14, paddingBottom: 28 }}
      >
        <Enter key={q.tab} style={{ gap: 16 }}>
          {q.tab === "overview" ? (
            <>
              <PanelOverviewTab
                c={c}
                workspaceId={workspaceId}
                hostId={host.id}
                cwd={q.cwd}
                wsKind={q.ws.kind}
                navigation={navigation}
                compact={layout.compact}
                touch={touch}
                data={data}
                agents={q.agents}
                lead={q.lead}
                leadProvider={q.leadProvider}
                leadModel={q.leadModel}
                leadEffort={q.leadEffort}
                leadContext={q.leadContext}
                leadRunning={q.leadRunning}
                leadKind={q.leadKind}
                editor={q.editor}
                openFilePath={q.openFile?.path ?? null}
                approvalsOn={q.approvals.on}
                extra={q.extra}
                busy={q.busy}
                busyAction={q.busyAction}
                canConfigure={canConfigure}
                canVerify={act.canVerify}
                inspect={q.inspect}
                onSetInspect={q.setInspect}
                onSetInspectBool={q.setInspect}
                repo={q.repo as never}
                ship={ship}
                shipDocked={dockShip}
                trust={trust as never}
                checkRun={q.checkRun}
                driftNote={driftNote}
                driftFiles={driftFiles}
                moreGroups={act.moreGroups}
                onSetTab={q.setTab}
                onRestartFresh={() => void act.guarded("restart", act.restartFresh)}
                onTrustDetected={act.trustDetected}
                onTrustFiles={act.trustFiles}
                onConfigure={() => void act.guarded("configure", act.configure)}
                onVerify={() => void act.guarded("verify", act.verify)}
                onCommit={() => void act.guarded("commit", act.commit)}
                onOpenPr={act.openPr}
                onStartAgent={() => void act.guarded("start", act.startAgent)}
                onScopeDrift={(msg) => void act.guarded("scope", () => act.send(msg, t("Sent")))}
              />
              {data?.isRepo ? (
                <PreShipRigor
                  c={c}
                  interrogate={interrogate.data?.report ?? null}
                  blast={blast.data?.report ?? null}
                  busy={rigorBusy}
                  onInterrogate={() => void rigor("interrogate")}
                  onBlast={() => void rigor("blast")}
                  onVerifySetup={() => void rigor("verify")}
                />
              ) : null}
            </>
          ) : q.tab === "changes" ? (
            <PanelChangesTab
              c={c}
              cwd={q.cwd}
              workspaceId={workspaceId}
              hostId={host.id}
              leadId={q.lead?.id ?? null}
              leadRunning={q.leadRunning}
              data={data}
              summaryLoading={q.summary.isLoading}
              scope={q.scope}
              onSetView={q.setView}
              hasCheckpoint={q.hasCheckpoint}
              checkpointAt={q.checkpointAt}
              lookedAt={q.lookedAt}
              sinceView={q.sinceView}
              turnView={q.turnView}
              turnLoading={q.turn.isLoading}
              turnData={q.turn.data}
              sinceLoading={q.sinceQ.isLoading}
              sinceData={q.sinceQ.data}
              listed={q.listed}
              marks={q.marks}
              openFile={q.openFile}
              notes={q.notes}
              decisions={q.decisions}
              focus={q.focus}
              reviewQ={q.reviewQ as never}
              tour={q.tour}
              rewindArmed={q.rewindArm.armed}
              busyAction={q.busyAction}
              when={(iso) => t(ago(iso))}
              onSetTour={q.setTour}
              onOpenStop={(file, line) => {
                q.setFocus({ path: file, line });
                if (!q.listed.some((f) => f.path === file)) {
                  q.setView("branch");
                  if (!(q.openFile?.path === file && q.openFile.view === "branch")) void act.toggleDiff(file, "branch");
                  return;
                }
                if (!(q.openFile?.path === file && q.openFile.view === q.scope)) void act.toggleDiff(file, q.scope);
              }}
              onCopy={act.copy}
              onAskComposer={(text) => {
                const composer = q.composers[0];
                if (composer) {
                  composer.setPrompt(text);
                  void composer.focus().catch(() => undefined);
                } else void act.copy(text);
              }}
              onAskSend={async (text, done) => {
                await act.send(text, done);
              }}
              onOpenAgent={(agentId) => navigation?.openAgent({ agentId, serverId: host.id })}
              onRewind={() => void act.guarded("rewind", act.rewind)}
              onToggleDiff={(path, from) => void act.toggleDiff(path, from)}
              onSetViewed={(path, viewed) => void act.setViewed(path, viewed)}
              onAskFile={(path) =>
                void act.guarded(`file:${path}`, () =>
                  act.send(`Explain the changes in \`${path}\` and review them: what changed, why, and anything risky.`, t("Asked about {file}", { file: path.slice(path.lastIndexOf("/") + 1) })),
                )
              }
              onAddNote={(n) => q.setNotes((cur) => [...cur, n].slice(0, 50))}
              onRemoveNote={(n) => q.setNotes((cur) => cur.filter((x) => x !== n))}
              onEditNote={(n, next) => q.setNotes((cur) => cur.map((x) => (x === n ? next : x)))}
              onKeepHunk={act.keepHunk}
              onUnkeepHunk={act.unkeepHunk}
              onUndoHunk={act.undoHunk}
              onRemoveNoteAt={(i) => q.setNotes((cur) => cur.filter((_, j) => j !== i))}
              onClearNotes={() => q.setNotes([])}
              onSendReview={() =>
                void act.guarded("review", async () => {
                  if (!q.lead) {
                    act.toast.error(t("No main agent here"));
                    return;
                  }
                  const ok = await act.send(reviewMessage(q.notes), t("Review sent ({n})", { n: q.notes.length }));
                  // A failed send keeps the notes and hunk decisions, so the review can go again.
                  if (ok !== true) return;
                  if (q.cwd) noteHouse(q.cwd, q.lead.id, q.notes);
                  const queued = q.notes.map((n) => (n as { hk?: unknown }).hk).filter((x): x is string => typeof x === "string");
                  if (queued.length) q.setDecisions((cur) => afterSend(cur, queued));
                  q.setNotes([]);
                })
              }
            />
          ) : (
            <PanelChecksTab
              c={c}
              cwd={q.cwd}
              workspaceId={workspaceId}
              hostId={host.id}
              leadId={q.lead?.id ?? null}
              isRepo={!!data?.isRepo}
              checkCmd={data?.check ?? null}
              summaryLoading={q.summary.isLoading}
              canConfigure={canConfigure}
              checking={q.checking}
              busyAction={q.busyAction}
              canVerify={act.canVerify}
              checkRun={q.checkRun}
              onDismissCheckRun={() => q.setCheckRun(null)}
              onConfigure={() => void act.guarded("configure", act.configure)}
              onVerify={() => void act.guarded("verify", act.verify)}
              onRunLocally={() => void act.runLocally()}
              onCopy={act.copy}
              onSendFailure={(msg) => void act.guarded("failure", () => act.send(msg, t("Sent to the agent")))}
            />
          )}
        </Enter>
      </ScrollView>
      {dockShip && ship ? (
        <ShipBar
          c={c}
          icon={ship.kind === "commit" ? "GitCommitHorizontal" : "GitPullRequest"}
          title={ship.kind === "commit" ? (ship.files === 1 ? t("Commit 1 file") : t("Commit {n} files", { n: ship.files })) : t("Open a pull request")}
          sub={
            ship.kind === "commit"
              ? t("Then open a pull request")
              : data?.fullCheck
                ? t("Runs {command} first, then pushes", { command: data.fullCheck })
                : ship.ahead === 1
                  ? t("Pushes 1 commit")
                  : t("Pushes {n} commits", { n: ship.ahead })
          }
          busy={q.busyAction === (ship.kind === "commit" ? "commit" : "pr")}
          disabled={!!q.busyAction}
          onPress={ship.kind === "commit" ? () => void act.guarded("commit", act.commit) : act.openPr}
          proof={
            blast.data?.report || interrogate.data?.report
              ? { level: blast.data?.report?.proofLevel ?? null, findings: interrogate.data?.report ? provenFindings(interrogate.data.report).length : null }
              : null
          }
        />
      ) : null}
    </View>
  );
}
