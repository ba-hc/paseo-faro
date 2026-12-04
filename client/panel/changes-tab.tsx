import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { GitFile } from "../../shared/contracts";
import { afterSend, undoText, type ChangeHunk, type HunkDecision } from "../../shared/hunks";
import type { Mark as ViewMark } from "../../shared/reviewfiles";
import { BreakingCard } from "../breaking";
import { FileList } from "../changes";
import { EnvsCard } from "../envs";
import { Skeleton } from "../flair";
import { FragileCard } from "../fragile";
import { HouseCard } from "../house";
import { useT } from "../i18n";
import type { ReviewNote } from "../logic";
import { HardChecksSection } from "../review";
import { RippleCard } from "../ripple";
import { StackCard } from "../stack";
import { SANS, T, isLight, neutral, type Colors, type Hover, accentInk } from "../tokens";
import { FindingsSection, TourCard, type TourState, type useReview } from "../tour";
import { TwiceCard } from "../twice";
import { DiffStat, Enter, Label, Segmented, ring } from "../ui";
import { CommitThread } from "../why";
import { ReviewBar, ReviewDiff } from "../workbench";
import type { ChangeView, PanelSummary } from "./types";
import { CautionChip, CommitRow, DoneReviewingRow, Held } from "./widgets";

export type PanelChangesTabProps = {
  c: Colors;
  cwd: string;
  workspaceId: string;
  hostId: string;
  leadId: string | null;
  leadRunning: boolean;
  data: PanelSummary | undefined;
  summaryLoading: boolean;
  scope: ChangeView;
  onSetView: (view: ChangeView) => void;
  hasCheckpoint: boolean;
  checkpointAt: string | null;
  lookedAt: string | null;
  sinceView: boolean;
  turnView: boolean;
  turnLoading: boolean;
  turnData: { base?: string | null; at?: string | null; files: GitFile[] } | undefined;
  sinceLoading: boolean;
  sinceData: { files: GitFile[]; additions: number; deletions: number } | undefined;
  listed: GitFile[];
  marks: Record<string, ViewMark | undefined>;
  openFile: { path: string; view: ChangeView; diff: string | null; cut: boolean } | null;
  notes: ReviewNote[];
  decisions: Record<string, HunkDecision>;
  focus: { path: string; line: number } | null;
  reviewQ: ReturnType<typeof useReview>;
  tour: TourState;
  rewindArmed: boolean;
  busyAction: string | null;
  when: (iso: string | null | undefined) => string;
  onSetTour: (t: TourState) => void;
  onOpenStop: (file: string, line: number) => void;
  onCopy: (text: string) => Promise<boolean>;
  onAskComposer: (text: string) => void;
  onAskSend: (text: string, done: string) => Promise<void>;
  onOpenAgent: (agentId: string) => void;
  onRewind: () => void;
  onToggleDiff: (path: string, from: ChangeView) => void;
  onSetViewed: (path: string, viewed: boolean) => void;
  onAskFile: (path: string) => void;
  onAddNote: (n: ReviewNote) => void;
  onRemoveNote: (n: ReviewNote) => void;
  onEditNote: (n: ReviewNote, next: ReviewNote) => void;
  onKeepHunk: (h: ChangeHunk, path: string) => void;
  onUnkeepHunk: (h: ChangeHunk) => void;
  onUndoHunk: (note: ReviewNote, h: ChangeHunk) => void;
  onRemoveNoteAt: (i: number) => void;
  onClearNotes: () => void;
  onSendReview: () => void;
};

export function PanelChangesTab(p: PanelChangesTabProps) {
  const { c, cwd, workspaceId, hostId, leadId, leadRunning, data, scope, hasCheckpoint, checkpointAt, lookedAt, sinceView, turnView, listed, marks, openFile, notes, decisions, focus, reviewQ, tour, when } = p;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const muted = { color: c.foregroundMuted, fontSize: 12, fontFamily: SANS } as const;
  const turnCount = p.turnData?.files.length ?? 0;

  const reviewForList = (() => {
    const r = reviewQ.data;
    if (!r || r.status === "none" || r.status === "running" || (!r.order.length && !r.stops.length)) return null;
    const risk = new Map<string, 0 | 1 | 2>();
    for (const stop of r.stops) risk.set(stop.file, Math.max(risk.get(stop.file) ?? 0, stop.risk) as 0 | 1 | 2);
    return { order: r.order, risk };
  })();

  const renderDiff = (path: string) => (
    <Held value={openFile?.path === path ? openFile : null}>
      {(open) => (
        <View style={{ paddingLeft: 8, paddingTop: 4, paddingBottom: 6 }}>
          <View style={{ padding: 8, borderRadius: 10, backgroundColor: k.code, ...ring(k.line2) }}>
            {open.diff === null ? (
              <Skeleton c={c} kind="lines" rows={6} label={t("Loading")} />
            ) : (
              <Enter>
                <ReviewDiff
                  c={c}
                  path={open.path}
                  diff={open.diff}
                  cut={open.cut}
                  notes={notes}
                  canReview={!!leadId}
                  focusLine={focus?.path === open.path ? focus.line : null}
                  onAdd={p.onAddNote}
                  onRemove={p.onRemoveNote}
                  onEdit={p.onEditNote}
                  hunks={{
                    decisions,
                    onKeep: (h) => p.onKeepHunk(h, open.path),
                    onUnkeep: (h) => p.onUnkeepHunk(h),
                    onUndo: p.onUndoHunk,
                    onAllDecided: () => {
                      if (!marks[open.path]?.viewed) p.onSetViewed(open.path, true);
                    },
                  }}
                />
              </Enter>
            )}
          </View>
        </View>
      )}
    </Held>
  );

  const fileList = (
    <FileList
      c={c}
      files={listed}
      scope={scope}
      review={reviewForList}
      highlight={tour && tour.stop >= 0 ? reviewQ.data?.stops[tour.stop]?.file ?? null : null}
      marks={marks}
      onView={p.onSetViewed}
      isOpen={(path) => openFile?.path === path && openFile.view === scope}
      onToggle={(path) => p.onToggleDiff(path, scope)}
      renderDiff={renderDiff}
      canAsk={!!leadId}
      onAsk={p.onAskFile}
    />
  );

  void afterSend;
  void undoText;

  return (
    <>
      {data?.isRepo && (hasCheckpoint || lookedAt) ? (
        <Segmented
          c={c}
          label={t("Which changes")}
          value={scope}
          onChange={p.onSetView}
          options={[
            ...(lookedAt ? [{ key: "since" as const, label: t("Since I looked") }] : []),
            ...(hasCheckpoint ? [{ key: "turn" as const, label: t("Last turn") }] : []),
            { key: "branch" as const, label: t("Branch") },
          ]}
        />
      ) : null}
      {sinceView ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 }}>
          <Icon name="History" size={13} color={c.foregroundMuted} />
          <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
            {t("You looked {age} ago. This is what's new since.", { age: when(lookedAt).replace(/ ago$/, "") })}
          </Text>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => p.onSetView("branch")} style={(st) => ({ opacity: (st as Hover).hovered ? 0.7 : 1 })}>
            <Text style={{ color: accentInk(c), fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Older changes are in Branch")}</Text>
          </Pressable>
        </View>
      ) : null}
      {leadId ? <DoneReviewingRow c={c} id={leadId} /> : null}
      {checkpointAt && !leadRunning ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <CautionChip
            c={c}
            label={p.rewindArmed ? t("Tap again to rewind") : t("Rewind · {age}", { age: when(checkpointAt) })}
            armed={p.rewindArmed}
            busy={p.busyAction === "rewind"}
            disabled={!!p.busyAction}
            onPress={p.onRewind}
            accessibilityLabel={t("Rewind to before the last turn ({age}). What is there now is kept as a git stash.", { age: when(checkpointAt) })}
          />
          {p.turnData?.base ? (
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => p.onSetView("turn")} style={(st) => ({ opacity: (st as Hover).hovered ? 0.7 : 1 })}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{turnCount === 1 ? t("Undoes 1 file") : t("Undoes {n} files", { n: turnCount })}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {cwd && data?.isRepo && scope === "branch" ? (
        <>
          <TourCard
            c={c}
            review={reviewQ.data as never}
            cwd={cwd}
            workspaceId={workspaceId}
            leadId={leadId}
            tour={tour}
            onTour={p.onSetTour}
            onOpenFile={p.onOpenStop}
            onAsk={p.onAskComposer}
            onStarted={() => void reviewQ.refetch()}
          />
          {reviewQ.data ? <FindingsSection c={c} review={reviewQ.data as never} cwd={cwd} workspaceId={workspaceId} leadId={leadId} onChanged={() => void reviewQ.refetch()} /> : null}
        </>
      ) : null}

      {cwd && data?.isRepo && !turnView ? <HardChecksSection c={c} cwd={cwd} hostId={hostId} leadId={leadId} onAsk={p.onAskSend} onShowSteps={() => leadId && p.onOpenAgent(leadId)} /> : null}
      {cwd && data?.isRepo && !turnView ? <RippleCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <FragileCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <BreakingCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <HouseCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <TwiceCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <EnvsCard c={c} cwd={cwd} hostId={hostId} agentId={leadId} /> : null}
      {cwd && data?.isRepo && !turnView ? <StackCard c={c} cwd={cwd} hostId={hostId} /> : null}

      <View style={{ gap: 2 }}>
        <Label
          c={c}
          small
          count={turnView ? turnCount : sinceView ? p.sinceData?.files.length : data?.files.length}
          trailing={data && scope === "branch" ? <DiffStat c={c} add={data.additions} del={data.deletions} size={11} pills /> : sinceView && p.sinceData ? <DiffStat c={c} add={p.sinceData.additions} del={p.sinceData.deletions} size={11} pills /> : undefined}
        >
          {t("Changes")}
        </Label>
        <ReviewBar c={c} notes={notes} busy={p.busyAction === "review"} onRemove={p.onRemoveNoteAt} onClear={p.onClearNotes} onSend={p.onSendReview} />
        {turnView ? (
          p.turnLoading ? (
            <Skeleton c={c} label={t("Loading")} />
          ) : !p.turnData?.base ? (
            <Text style={muted}>{t("No checkpoint for the last turn yet.")}</Text>
          ) : listed.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
              <Text style={muted}>{t("Nothing changed since the last turn began.")}</Text>
            </View>
          ) : (
            <Enter>{fileList}</Enter>
          )
        ) : sinceView ? (
          p.sinceLoading ? (
            <Skeleton c={c} label={t("Loading")} />
          ) : listed.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
              <Text style={muted}>{t("Nothing changed since you looked.")}</Text>
            </View>
          ) : (
            <Enter>{fileList}</Enter>
          )
        ) : p.summaryLoading ? (
          <Skeleton c={c} label={t("Loading")} />
        ) : !data?.isRepo ? (
          <Text style={muted}>{t("Not a git repo.")}</Text>
        ) : listed.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
            <Text style={muted}>{t("Clean.")}</Text>
          </View>
        ) : (
          <Enter>{fileList}</Enter>
        )}
        {turnView && p.turnData?.base ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 15, paddingHorizontal: 8, paddingTop: 4, fontFamily: SANS }}>
            {t("Since the last turn began ({age}): what Rewind would undo. New untracked files aren't listed; Rewind leaves them.", { age: when(p.turnData.at) })}
          </Text>
        ) : null}
      </View>

      {data?.commits?.length ? (
        <View style={{ gap: 2 }}>
          <Label c={c} small>
            {t("Commits")}
          </Label>
          {data.commits.map((commit) => (
            <View key={commit.hash}>
              <CommitRow c={c} commit={commit} onCopy={p.onCopy} />
              {cwd ? <CommitThread c={c} cwd={cwd} hostId={hostId} hash={commit.hash} onOpen={p.onOpenAgent} /> : null}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}
