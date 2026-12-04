import { useAgent, useAgents, useComposers, useRpc, useSettings, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  CHECKPOINT_META,
  CHECK_META,
  ROUTE_META,
  faroSettings,
  gitSummary,
  trustPreview,
  turnChanges,
  type GitFile,
} from "../../shared/contracts";
import { readEvidence } from "../../shared/evidence";
import type { HunkDecision } from "../../shared/hunks";
import { readWait } from "../../shared/prcare";
import { readRecap } from "../../shared/recap";
import { reviewLook, reviewMarks, reviewSince } from "../../shared/review-contracts";
import type { Mark as ViewMark } from "../../shared/reviewfiles";
import { useApprovals } from "../approve";
import { readDraft, writeDraft } from "../draft";
import type { ReviewNote } from "../logic";
import { usePanelTabAsk } from "../panel-tab";
import { useReview, type TourState } from "../tour";
import { useArm } from "../ui";
import type { ChangeView, PanelSummary, PanelTab } from "./types";

export function usePanelQueries({ workspaceId, host }: Pick<PluginWorkspacePanelProps, "workspaceId" | "host">) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookedAt, setLookedAt] = useState<string | null>(null);
  const [tour, setTour] = useState<TourState>(null);
  const [focus, setFocus] = useState<{ path: string; line: number } | null>(null);
  const [markDraft, setMarkDraft] = useState<Record<string, ViewMark | undefined>>({});
  const markSeq = useRef(new Map<string, number>());
  const hunkKey = `review-hunks:${workspaceId}`;
  const [decisions, setDecisions] = useState<Record<string, HunkDecision>>(() => {
    try {
      const raw = JSON.parse(readDraft(hunkKey) || "{}") as unknown;
      return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, HunkDecision>) : {};
    } catch {
      return {};
    }
  });
  const [checkRun, setCheckRun] = useState<{ ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean; at: string } | null>(null);
  const [tab, setTab] = useState<PanelTab>("overview");
  usePanelTabAsk(workspaceId, setTab);

  const ws = useWorkspace(workspaceId);
  const git = useRpc(gitSummary);
  const preview = useRpc(trustPreview);
  const readTurn = useRpc(turnChanges);
  const rewindArm = useArm();
  const lookRpc = useRpc(reviewLook);
  const sinceRpc = useRpc(reviewSince);
  const marksRpc = useRpc(reviewMarks);

  const [openFile, setOpenFile] = useState<{ path: string; view: ChangeView; diff: string | null; cut: boolean } | null>(null);
  const [view, setView] = useState<ChangeView>("branch");
  const [inspect, setInspect] = useState(false);
  const settings = useSettings(faroSettings);
  const commitWith = settings.status === "ready" ? settings.values.commitWith : "fast";
  const editor = settings.status === "ready" ? settings.values.editor : "vscode";

  const reviewKey = `review:${workspaceId}`;
  const [notes, setNotes] = useState<ReviewNote[]>(() => {
    try {
      const raw = JSON.parse(readDraft(reviewKey) || "[]") as unknown;
      return Array.isArray(raw) ? (raw as ReviewNote[]).slice(0, 50) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => writeDraft(reviewKey, notes.length ? JSON.stringify(notes) : ""), [reviewKey, notes]);
  useEffect(() => writeDraft(hunkKey, Object.keys(decisions).length ? JSON.stringify(decisions) : ""), [hunkKey, decisions]);

  const agents = useAgents({
    where: (a) => a.workspaceId === workspaceId && !a.background,
    orderBy: (a, b) => (a.parentAgentId ? 1 : 0) - (b.parentAgentId ? 1 : 0) || b.lastActivityAt.localeCompare(a.lastActivityAt),
  });
  const lead = useAgents({ where: (a) => a.workspaceId === workspaceId && !a.background && !a.parentAgentId, orderBy: ["lastActivityAt", "desc"] })[0];
  const composers = useComposers({ agentId: lead?.id ?? "" });
  const leadProvider = useAgent(lead ?? "", (a) => a.provider);
  const leadModel = useAgent(lead ?? "", (a) => a.model ?? null);
  const leadEffort = useAgent(lead ?? "", (a) => a.thinkingOptionId ?? null);
  const leadKind = useAgent(lead ?? "", (a) => {
    const kind = (a.metadata as Record<string, unknown> | null | undefined)?.[ROUTE_META.kind];
    return typeof kind === "string" ? kind : null;
  });
  const checkpointAt = useAgent(lead ?? "", (a) => {
    const cp = (a.metadata as Record<string, unknown> | null | undefined)?.[CHECKPOINT_META] as { at?: unknown } | null | undefined;
    return typeof cp?.at === "string" ? cp.at : null;
  });
  const leadRunning = useAgent(lead ?? "", (a) => a.status === "running") ?? false;
  const leadContext = useAgent(lead ?? "", (a) => readRecap(a.metadata as Record<string, unknown> | null | undefined)?.context ?? null);
  const approvals = useApprovals(lead?.id ?? "");
  const [extra, setExtra] = useState<null | "turns" | "approve" | "handover">(null);
  const archiveArm = useArm(4_000);
  const waitJson = useAgent(lead ?? "", (a) => JSON.stringify(readWait(a.metadata as Record<string, unknown> | null | undefined)));
  const leadWait = waitJson && waitJson !== "null" ? (JSON.parse(waitJson) as NonNullable<ReturnType<typeof readWait>>) : null;
  const leadCheck = useAgent(
    lead ?? "",
    (a) => {
      const v = (a.metadata as Record<string, unknown> | null | undefined)?.[CHECK_META];
      return v && typeof v === "object" ? (v as { ok?: unknown; command?: unknown; at?: unknown }) : null;
    },
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.ok === y.ok && x.command === y.command),
  );
  const leadEvidence = useAgent(
    lead ?? "",
    (a) => readEvidence(a.metadata as Record<string, unknown> | null | undefined),
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.verdict === y.verdict),
  );

  const cwd = ws?.directory ?? "";
  const busy = useAgents({ where: (a) => a.workspaceId === workspaceId && a.status === "running" }).length > 0;
  const summary = useQuery({
    queryKey: ["faro-git", host.id, cwd],
    queryFn: () => git({ cwd }) as unknown as Promise<PanelSummary>,
    enabled: !!cwd,
    refetchInterval: busy ? 6_000 : 30_000,
  });

  const hasCheckpoint = !!lead && !!checkpointAt;
  const turn = useQuery({
    queryKey: ["faro-turn", host.id, cwd, lead?.id ?? "", checkpointAt ?? ""],
    queryFn: () => readTurn({ cwd, agentId: lead!.id }),
    enabled: !!cwd && hasCheckpoint,
    refetchInterval: busy ? 6_000 : 30_000,
    retry: false,
  });

  useEffect(() => {
    if (tab !== "changes" || !cwd || !summary.data?.isRepo) return;
    let live = true;
    void lookRpc({ cwd, phase: "enter" })
      .then((r) => live && setLookedAt(r.at))
      .catch(() => undefined);
    return () => {
      live = false;
      void lookRpc({ cwd, phase: "leave" }).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, cwd, summary.data?.isRepo]);

  const reviewQ = useReview(host.id, cwd, tab === "changes" && !!summary.data?.isRepo);
  const sinceQ = useQuery({
    queryKey: ["faro-since", host.id, cwd, lookedAt ?? ""],
    queryFn: () => sinceRpc({ cwd }),
    enabled: !!cwd && tab === "changes" && !!lookedAt,
    refetchInterval: busy ? 8_000 : 30_000,
    retry: false,
  });
  const repo = useQuery({
    queryKey: ["faro-repo-files", host.id, cwd],
    queryFn: () => preview({ cwd }),
    enabled: !!cwd && !!summary.data?.isRepo,
    refetchInterval: 120_000,
    retry: false,
  });

  const diffKey = `${ws?.diffStat?.additions ?? 0}:${ws?.diffStat?.deletions ?? 0}`;
  const seenDiff = useRef(diffKey);
  useEffect(() => {
    if (seenDiff.current === diffKey) return;
    seenDiff.current = diffKey;
    if (cwd) void summary.refetch();
    if (cwd && hasCheckpoint) void turn.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffKey]);

  const untrustedKey = summary.data?.untrusted ? "1" : "0";
  useEffect(() => {
    if (cwd && summary.data?.isRepo) void repo.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [untrustedKey]);

  const data = summary.data;
  const turnView = view === "turn" && hasCheckpoint;
  const sinceView = view === "since" && !!lookedAt;
  const listed: GitFile[] = turnView ? turn.data?.files ?? [] : sinceView ? sinceQ.data?.files ?? [] : (data?.files as GitFile[] | undefined) ?? [];
  const scope: ChangeView = turnView ? "turn" : sinceView ? "since" : "branch";
  const markPaths = listed.slice(0, 120).map((f) => f.path);
  const marksQ = useQuery({
    queryKey: ["faro-marks", host.id, cwd, markPaths.join("\n")],
    queryFn: () => marksRpc({ cwd, paths: markPaths }),
    enabled: !!cwd && tab === "changes" && markPaths.length > 0,
    refetchInterval: busy ? 10_000 : 60_000,
    retry: false,
  });
  const marks: Record<string, ViewMark | undefined> = { ...(marksQ.data?.marks ?? {}), ...markDraft };

  return {
    ws, cwd, busy, busyAction, setBusyAction, checking, setChecking, lookedAt, tour, setTour, focus, setFocus,
    markDraft, setMarkDraft, markSeq, decisions, setDecisions, checkRun, setCheckRun, tab, setTab,
    rewindArm, openFile, setOpenFile, view, setView, inspect, setInspect, commitWith, editor,
    notes, setNotes, agents, lead, composers, leadProvider, leadModel, leadEffort, leadKind,
    checkpointAt, leadRunning, leadContext, approvals, extra, setExtra, archiveArm, leadWait, leadCheck, leadEvidence,
    summary, data, hasCheckpoint, turn, reviewQ, sinceQ, repo, turnView, sinceView, listed, scope, marksQ, marks,
  };
}
