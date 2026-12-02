import {
  useAgent,
  useAgents,
  useComposers,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  type AgentRef,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { usePanelTabAsk } from "./panel-tab";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import {
  CHECKPOINT_META,
  CHECK_META,
  LABEL_ROLE,
  ROLE_CRITIC,
  ROUTE_META,
  configureRepo,
  faroSettings,
  fileDiff,
  gitSummary,
  guardAction,
  listProfiles,
  quickCommit,
  restartAgent,
  routeTask,
  runCheck,
  trustPreview,
  trustProject,
  turnChanges,
  turnFileDiff,
  verifyWorkspace,
  type GitFile,
} from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { readEvidence, trustView, verdictWords } from "../shared/evidence";
import { vendorOf } from "../shared/router";
import { useT } from "./i18n";
import { MONO, R, SANS, T, agentBucket, ago, alpha, bucketTone, folderName, inkOn, isLight, modelLabel, neutral, type Colors, type Hover } from "./tokens";
import { Collapse, Fold, useFlash } from "./motion";
import { shareNavigation, useCoarsePointer } from "./nav";
import { Button, Chip, DiffStat, Dot, Enter, IconButton, Label, Loading, Mark, PixelLoader, Segmented, Tag, dataAttr, ring, soft, useArm, useEase } from "./ui";
import { AutoRunSection, ClaimsSection, HandoverRow, ReviewBar, ReviewDiff, WorktreeCard, copyText, reviewMessage } from "./workbench";
import { PrPanel, waitTitle } from "./prpanel";
import { ModelMark, effortLabel } from "./picker";
import { SwarmCard } from "./hive";
import { editorUrl, homeShort } from "./logic";
import { MoreMenu } from "./more";
import { Meter, RollNumber, Skeleton } from "./flair";
import { openExternal } from "./web";
import { readRecap } from "../shared/recap";
import { readWait } from "../shared/prcare";
import { ApproveRow, useApprovals } from "./approve";
import { HardChecksSection } from "./review";
import { FileList } from "./changes";
import { MissionSection } from "./contract";
import { CriticPanel, usePlanView } from "./contract-plan";
import { DoneReviewing, useReviewLoad } from "./load";
import { TurnsList } from "./rewind";
import { FindingsSection, TourCard, useReview, type TourState } from "./tour";
import { afterSend, undoText, type ChangeHunk, type HunkDecision } from "../shared/hunks";
import { reviewLook, reviewMark, reviewMarks, reviewSince, reviewSinceDiff } from "../shared/review-contracts";
import type { Mark as ViewMark } from "../shared/reviewfiles";
import type { ReviewNote } from "./logic";
import { readDraft, writeDraft } from "./draft";
import { RadarCard } from "./radar";
import { LabSection } from "./lab";
import { CoverageSection } from "./coverage";
import { BootSection } from "./boot";
import { ProblemsSection } from "./problems";
import { AffectedSection } from "./affected";
import { SizeSection } from "./size";
import { BenchSection } from "./bench";
import { CommitThread } from "./why";
import { TurnProfileCard } from "./profile";
import { RippleCard } from "./ripple";
import { FragileCard } from "./fragile";
import { BreakingCard } from "./breaking";
import { HouseCard, useHouseNoteSender } from "./house";
import { TwiceCard } from "./twice";
import { EnvsCard } from "./envs";
import { StackCard } from "./stack";
import { withEvidence } from "./ship";
import { shipEvidence } from "../shared/ship-contracts";

/** How many changed files show before "Show all". */
const FILES_SHOWN = 40;

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "muted"> = { A: "success", D: "danger", M: "warning", R: "warning", C: "warning" };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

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

/** The panel's three views. */
type Tab = "overview" | "changes" | "checks";


function AgentLine({ agentRef, c, onOpen }: { agentRef: AgentRef; c: Colors; onOpen: (id: string, host: string) => void }) {
  const t = useT();
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("Open {title}", { title: agent.title ?? t("agent") })}
      onPress={() => onOpen(agent.id, agent.hostId)}
      style={(s) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        paddingVertical: 7,
        paddingHorizontal: 8,
        paddingLeft: agent.parentAgentId ? 24 : 8,
        borderRadius: 10,
        backgroundColor: (s as Hover).hovered ? neutral(isLight(c.surface0)).hover : "transparent",
      })}
    >
      <Mark seed={agent.id} size={18} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
          {agent.title?.trim() || t("Untitled")}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
          {`${modelLabel(agent.provider, agent.model)}  ·  ${t(tone.label).toLowerCase()}  ·  ${t(ago(agent.lastActivityAt))}`}
        </Text>
      </View>
      <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
    </Pressable>
  );
}

/** Rewind's own pill: amber so it never reads as one more routine action, and filled once armed. */
function CautionChip({
  c,
  label,
  armed,
  busy,
  disabled,
  onPress,
  accessibilityLabel,
}: {
  c: Colors;
  label: string;
  armed: boolean;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const tone = c.statusWarning;
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: off, busy }} disabled={off} onPress={onPress}>
      {(st) => {
        const ink = armed ? inkOn(tone) : tone;
        return (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              height: 26,
              paddingHorizontal: 11,
              borderRadius: R.chip,
              backgroundColor: armed ? tone : alpha(tone, !off && (st as Hover).hovered ? 0.2 : 0.12),
              opacity: disabled && !busy ? 0.45 : 1,
            }}
          >
            {busy ? <PixelLoader color={ink} size={2} /> : <Icon name="Undo2" size={13} color={ink} />}
            <Text numberOfLines={1} style={{ color: armed ? ink : c.foreground, fontSize: 12, fontWeight: armed ? "600" : "500", fontFamily: SANS }}>
              {label}
            </Text>
          </View>
        );
      }}
    </Pressable>
  );
}

/** A soft tinted card for what waits on you in the panel: repo trust. Radius 12, icon to the left. */
function Notice({ c, tone, icon, title, trailing, children }: { c: Colors; tone: string; icon: string; title: string; trailing?: ReactNode; children?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 12, backgroundColor: soft(c, tone) }}>
      <View style={{ paddingTop: 1 }}>
        <Icon name={icon} size={16} color={tone} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 18 }}>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
          {trailing}
        </View>
        {children}
      </View>
    </View>
  );
}

/**
 * What was checked: green once the check passed on the latest changes, amber when it failed or the
 * agent changed files since, a quiet well when nothing ran yet.
 */
function TrustCard({ c, kind, title, body, age, children }: { c: Colors; kind: TrustKind; title: string; body: string; age?: string; children?: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  const tone = kind === "ok" ? c.statusSuccess : kind === "none" ? c.foregroundMuted : c.statusWarning;
  const icon = kind === "ok" ? "ShieldCheck" : kind === "none" ? "CircleDashed" : "ShieldAlert";
  return (
    <View
      accessibilityLabel={`${title}. ${body}`}
      style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 12, ...(kind === "none" ? { backgroundColor: k.well, ...ring(k.line2) } : { backgroundColor: soft(c, tone) }) }}
    >
      <Icon name={icon} size={18} color={tone} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
          {age ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{age}</Text> : null}
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{body}</Text>
        {children ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>{children}</View> : null}
      </View>
    </View>
  );
}

/** The one next step to ship: a quiet outlined row (radius 12) that lifts its fill on hover and presses in. */
function ShipCard({ c, icon, title, sub, busy, disabled, onPress, accessibilityLabel }: { c: Colors; icon: string; title: string; sub: string; busy: boolean; disabled: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("transform, background-color", 180);
  const off = busy || disabled;
  return (
    <Pressable
      ref={WEB ? (dataAttr("data-faro-glow", "") as never) : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${title}. ${sub}`}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        paddingVertical: 11,
        paddingHorizontal: 12,
        borderRadius: 12,
        ...ring(k.line),
        backgroundColor: !off && (st as Hover).hovered ? k.hover : "transparent",
        opacity: disabled && !busy ? 0.5 : 1,
        transform: [{ scale: !off && (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={17} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{sub}</Text>
      </View>
      {busy ? <PixelLoader color={c.foregroundMuted} size={2} /> : <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
    </Pressable>
  );
}

/** Keeps showing the last value while a Collapse folds shut, so a closing diff never empties first. */
function Held<V>({ value, children }: { value: V | null; children: (value: V) => ReactNode }) {
  const last = useRef(value);
  if (value !== null) last.current = value;
  return last.current === null ? null : <>{children(last.current)}</>;
}

/** A commit: a tap copies its hash, and its time turns into a green check for a moment to say so. */
function CommitRow({ c, commit, onCopy }: { c: Colors; commit: { hash: string; subject: string; relative: string }; onCopy: (text: string) => Promise<boolean> }) {
  const t = useT();
  const [copied, flash] = useFlash();
  const fade = useEase("opacity", 120);
  const press = useEase("transform, background-color", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? t("Copied") : t("Copy {hash}: {subject}", { hash: commit.hash, subject: commit.subject })}
      onPress={() =>
        void onCopy(commit.hash).then((ok) => {
          if (ok) flash();
        })
      }
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 9,
        backgroundColor: (st as Hover).hovered ? neutral(isLight(c.surface0)).hover : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, press]}
    >
      {(st) => {
        const icon = copied || !!(st as Hover).hovered;
        return (
          <>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>{commit.hash}</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
              {commit.subject}
            </Text>
            {/* The time keeps its place; the icon fades in over it, so the subject never shifts. */}
            <View style={{ minWidth: 14, alignItems: "flex-end", justifyContent: "center" }}>
              <Text style={[{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, opacity: icon ? 0 : 1 }, fade]}>{commit.relative.replace(" ago", "")}</Text>
              <View pointerEvents="none" style={[{ position: "absolute", top: 0, bottom: 0, right: 0, justifyContent: "center", opacity: icon ? 1 : 0 }, fade]}>
                <Icon name={copied ? "Check" : "Copy"} size={12} color={copied ? c.statusSuccess : c.foregroundMuted} />
              </View>
            </View>
          </>
        );
      }}
    </Pressable>
  );
}

const QUICK_MAX_FILES = 8;

type Summary = { branch: string | null; files: Array<{ status: string; path: string }>; check?: string | null; additions: number; deletions: number };

/** Branch, changed files and the check, so a critic starts reviewing instead of exploring. */
function criticBrief(data: Summary | null): string {
  if (!data) return "";
  const nl = String.fromCharCode(10);
  const files = data.files.slice(0, 40).map((f) => `- ${f.status} ${f.path}`);
  return [
    "",
    "",
    "## Context from Faro",
    data.branch ? `Branch: ${data.branch} (+${data.additions} −${data.deletions})` : "",
    files.length ? `Changed files (${data.files.length}):${nl}${files.join(nl)}${data.files.length > 40 ? `${nl}- …` : ""}` : "",
    data.check ? `Check: \`${data.check}\` (run it; quote the result)` : "",
    "Read the diff with git, not the whole tree.",
  ]
    .filter(Boolean)
    .join(nl);
}

/** Changes since you last looked, since the lead's last turn began, or the whole branch. */
type ChangeView = "since" | "branch" | "turn";

/** The critic's verdict on the folder's plan, beside Auto-Run (contract-plan.tsx); nothing while none ran. */
function PlanCritic({ c, cwd, workspaceId }: { c: Colors; cwd: string; workspaceId: string }) {
  const { view, reload } = usePlanView(cwd);
  if (!view || view.critic.state === "none") return null;
  return <CriticPanel c={c} cwd={cwd} workspaceId={workspaceId} critic={view.critic} onChange={() => void reload()} />;
}

/** "Done reviewing" for the lead thread, when it still counts toward your review load. */
function DoneReviewingRow({ c, id }: { c: Colors; id: string }) {
  const load = useReviewLoad();
  const title = useAgent(id, (a) => a.title ?? null) ?? null;
  if (!load.refs.has(id)) return null;
  return (
    <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
      <DoneReviewing c={c} load={load} id={id} title={title} />
    </View>
  );
}


/** One of the Overview's facts: a muted label column, then the value. */
function Fact({ c, label, children }: { c: Colors; label: string; children: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 30, gap: 8 }}>
      <Text style={{ width: 76, color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS }}>{label}</Text>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>{children}</View>
    </View>
  );
}

/** "VS Code" for the menu's Open in editor. */
const EDITOR_NAME: Readonly<Record<string, string>> = { vscode: "VS Code", cursor: "Cursor", windsurf: "Windsurf", zed: "Zed" };

export function OverviewPanel({ theme, workspaceId, navigation, host, layout }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const t = useT();
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const paseo = usePaseo();
  const check = useRpc(runCheck);
  const askShip = useRpc(shipEvidence);
  // 1.17: the notes you send are kept on the host, so a note you keep writing can become a house rule.
  const noteHouse = useHouseNoteSender();
  /** The action in flight, so a double click can't start it twice. */
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** When you last looked at this folder's Changes, from the daemon; null the first time. */
  const [lookedAt, setLookedAt] = useState<string | null>(null);
  /** The guided review's tour: which stop you are on. */
  const [tour, setTour] = useState<TourState>(null);
  /** The line a tour stop pointed you at, so its diff can tint it. */
  const [focus, setFocus] = useState<{ path: string; line: number } | null>(null);
  /** A viewed mark shown at once while the daemon saves it. */
  const [markDraft, setMarkDraft] = useState<Record<string, ViewMark | undefined>>({});
  /** Keep or Undo per change, kept on this device with the notes. */
  const hunkKey = `review-hunks:${workspaceId}`;
  const [decisions, setDecisions] = useState<Record<string, HunkDecision>>(() => {
    try {
      const raw = JSON.parse(readDraft(hunkKey) || "{}") as unknown;
      return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, HunkDecision>) : {};
    } catch {
      return {};
    }
  });
  /** The latest check run from this panel, with when it ended so the trust card can weigh it. */
  const [checkRun, setCheckRun] = useState<{ ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean; at: string } | null>(null);
  /** Overview, Changes or Checks: the 50px top bar's segmented tabs. */
  const [tab, setTab] = useState<Tab>("overview");
  // The header's diff pill opens the panel on Changes.
  usePanelTabAsk(workspaceId, setTab);
  const [outputCopied, flashOutput] = useFlash();
  /** No hover to rely on: the file rows' own buttons stay visible. */
  const touch = useCoarsePointer();
  const fade = useEase("opacity", 120);
  const press = useEase("transform, background-color", 140);
  const toast = useToast();
  const ws = useWorkspace(workspaceId);
  const git = useRpc(gitSummary);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const verifyHere = useRpc(verifyWorkspace);
  const commitFast = useRpc(quickCommit);
  const setTrust = useRpc(trustProject);
  const guardAct = useRpc(guardAction);
  const preview = useRpc(trustPreview);
  const writeConfig = useRpc(configureRepo);
  const readTurn = useRpc(turnChanges);
  const readTurnDiff = useRpc(turnFileDiff);
  /** Rewind resets tracked files to before the lead's last turn, so it takes a second tap (5 s). */
  const rewindArm = useArm();
  const readDiff = useRpc(fileDiff);
  const lookRpc = useRpc(reviewLook);
  const sinceRpc = useRpc(reviewSince);
  const sinceDiffRpc = useRpc(reviewSinceDiff);
  const marksRpc = useRpc(reviewMarks);
  const markRpc = useRpc(reviewMark);
  /** The file whose diff is open under its row, read with git on the daemon: no model, no tokens. */
  const [openFile, setOpenFile] = useState<{ path: string; view: ChangeView; diff: string | null; cut: boolean } | null>(null);
  /** Changes on the branch, or only since the lead's last turn began (what Rewind would undo). */
  const [view, setView] = useState<ChangeView>("branch");
  const [inspect, setInspect] = useState(false);
  const settings = useSettings(faroSettings);
  const commitWith = settings.status === "ready" ? settings.values.commitWith : "fast";
  const editor = settings.status === "ready" ? settings.values.editor : "vscode";
  /** Line notes on the diff, sent together as one review. Kept on this device until sent. */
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
  // The model too: DeepSeek through OpenCode is DeepSeek's vendor, not OpenCode's.
  const leadModel = useAgent(lead ?? "", (a) => a.model ?? null);
  const leadEffort = useAgent(lead ?? "", (a) => a.thinkingOptionId ?? null);
  const leadKind = useAgent(lead ?? "", (a) => {
    const kind = (a.metadata as Record<string, unknown> | null | undefined)?.[ROUTE_META.kind];
    return typeof kind === "string" ? kind : null;
  });
  // When the lead's latest turn began, if Faro took a checkpoint then (git repos, guard on).
  const checkpointAt = useAgent(lead ?? "", (a) => {
    const cp = (a.metadata as Record<string, unknown> | null | undefined)?.[CHECKPOINT_META] as { at?: unknown } | null | undefined;
    return typeof cp?.at === "string" ? cp.at : null;
  });
  const leadRunning = useAgent(lead ?? "", (a) => a.status === "running") ?? false;
  /** The share of its context window the lead's last turn used (the recap Faro writes), 0..1. */
  const leadContext = useAgent(lead ?? "", (a) => readRecap(a.metadata as Record<string, unknown> | null | undefined)?.context ?? null);
  const approvals = useApprovals(lead?.id ?? "");
  const restartLead = useRpc(restartAgent);
  /** What the menu at the foot opened in place: the last turns, Approve for me, or Hand back. */
  const [extra, setExtra] = useState<null | "turns" | "approve" | "handover">(null);
  const archiveArm = useArm(4_000);
  /** "Waiting for checks on #13": what the thread waits on while its PR is looked after. */
  const waitJson = useAgent(lead ?? "", (a) => JSON.stringify(readWait(a.metadata as Record<string, unknown> | null | undefined)));
  const leadWait = waitJson && waitJson !== "null" ? (JSON.parse(waitJson) as NonNullable<ReturnType<typeof readWait>>) : null;
  /** Evidence of the latest Verify, written on the lead by the daemon: `{ ok, command, ms, at }`. */
  const leadCheck = useAgent(
    lead ?? "",
    (a) => {
      const v = (a.metadata as Record<string, unknown> | null | undefined)?.[CHECK_META];
      return v && typeof v === "object" ? (v as { ok?: unknown; command?: unknown; at?: unknown }) : null;
    },
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.ok === y.ok && x.command === y.command),
  );
  /** What the lead's last turn actually ran (written by the daemon after a turn that changed files). */
  const leadEvidence = useAgent(
    lead ?? "",
    (a) => readEvidence(a.metadata as Record<string, unknown> | null | undefined),
    (x, y) => x === y || (!!x && !!y && x.at === y.at && x.verdict === y.verdict),
  );
  const cwd = ws?.directory ?? "";
  const busy = useAgents({ where: (a) => a.workspaceId === workspaceId && a.status === "running" }).length > 0;
  /** "now", "yesterday" and "4m", in the interface language. */
  const when = (iso: string | null | undefined) => t(ago(iso));

  const summary = useQuery({
    queryKey: ["faro-git", host.id, cwd],
    queryFn: () => git({ cwd }),
    enabled: !!cwd,
    refetchInterval: busy ? 6_000 : 30_000,
  });
  // Files changed since the lead's checkpoint. Read whenever there is one, so Rewind can say how much it undoes.
  const hasCheckpoint = !!lead && !!checkpointAt;
  const turn = useQuery({
    queryKey: ["faro-turn", host.id, cwd, lead?.id ?? "", checkpointAt ?? ""],
    queryFn: () => readTurn({ cwd, agentId: lead!.id }),
    enabled: !!cwd && hasCheckpoint,
    refetchInterval: busy ? 6_000 : 30_000,
    retry: false,
  });
  // You opened Changes: what you saw when you last left it is what "Since I looked" compares with.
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
  // The repo's .faro files: what the trust card would trust, and whether there is a config at all.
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
    // Refresh when Paseo reports a different diff for this workspace. The query already fetches
    // on the first render, so that one is skipped.
    if (seenDiff.current === diffKey) return;
    seenDiff.current = diffKey;
    if (cwd) void summary.refetch();
    if (cwd && hasCheckpoint) void turn.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffKey]);
  const untrustedKey = summary.data?.untrusted ? "1" : "0";
  useEffect(() => {
    // The trust card came or went (an edit, or Trust on another device): the preview is stale.
    if (cwd && summary.data?.isRepo) void repo.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [untrustedKey]);

  /** One action at a time; presses while it runs are ignored. */
  const guarded = async (key: string, job: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(key);
    try {
      await job();
    } finally {
      setBusyAction(null);
    }
  };

  const send = async (text: string, done: string) => {
    if (!lead) {
      toast.error(t("No main agent here"));
      return;
    }
    try {
      await paseo.agents.ref(lead).send(text, { activeTurnBehavior: "steer" });
      toast.show(done);
    } catch (e) {
      toast.error(errText(e));
    }
  };

  /** Copies, or says why it couldn't; a copy that worked shows where it happened, not in a toast. */
  const copy = async (text: string): Promise<boolean> => {
    if (await copyText(text)) return true;
    toast.error(t("Couldn't copy on this device"));
    return false;
  };

  /**
   * One critic, or two from different vendors so their blind spots differ. Faro routes them away
   * from the vendor that wrote the code, to whichever subscription has quota.
   */
  const critic = async (count: 1 | 2) => {
    try {
      type Pickable = { name: string; config: { provider: string; thinkingOptionId?: string }; metadata: Record<string, string> };
      let picked: Pickable[] = [];
      try {
        const route = await fetchRoute({ kind: "review", avoidVendors: leadProvider ? [vendorOf(leadProvider, leadModel ?? null)] : [], count });
        picked = route.picks
          .filter((p) => p.score > -5)
          .map((p) => ({
            name: p.label,
            config: { provider: p.key, ...(p.thinking ? { thinkingOptionId: p.thinking } : {}) },
            metadata: { [ROUTE_META.lane]: p.label, [ROUTE_META.kind]: "review", [ROUTE_META.why]: p.reasons.slice(0, 3).join("; ") },
          }));
      } catch {
        // Fall back to the host's profiles below.
      }
      if (picked.length === 0) {
        const data = await fetchProfiles({});
        const first = data.profiles.find((x) => x.id === data.defaultId) ?? data.profiles[0];
        if (!first) throw new Error(t("No agent profiles."));
        const vendor = (provider: string) => provider.split("/")[0] ?? provider;
        const second = count === 2 ? data.profiles.find((x) => vendor(x.provider) !== vendor(first.provider)) : undefined;
        picked = (second ? [first, second] : [first]).map((p) => ({
          name: p.name,
          config: { provider: p.provider, ...(p.thinkingOptionId ? { thinkingOptionId: p.thinkingOptionId } : {}) },
          metadata: {},
        }));
      }
      const name = ws?.title ?? ws?.name ?? "workspace";
      // What the critic would spend its first turns finding out, handed over up front.
      const brief = criticBrief(summary.data ?? null);
      for (const p of picked) {
        await paseo.workspaces.ref(workspaceId).agents.create({
          config: p.config,
          title: `${count === 2 ? "Cross-exam" : "Critic"} · ${p.name} · ${name}`.slice(0, 70),
          ...(lead ? { parent: lead.id } : {}),
          prompt:
            (count === 2
              ? "Cross-examine this workspace's changes; another vendor's critic does the same on its own."
              : "Review this workspace's changes.") + brief,
          labels: { [LABEL_ROLE]: ROLE_CRITIC },
          metadata: { ...p.metadata, "faro.role": ROLE_CRITIC },
        });
      }
      toast.show(picked.length === 2 ? `${picked[0]!.name} vs ${picked[1]!.name}` : count === 2 ? t("One vendor only: one critic") : t("Critic started"));
    } catch (e) {
      toast.error(errText(e));
    }
  };

  /** "Check only": the project's check on the daemon, no model, no tokens. A failure can go to the agent. */
  // Tracked on its own: a check can take minutes, and the agent actions stay usable meanwhile.
  const runLocally = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const result = await check({ cwd });
      setCheckRun({ ...result, at: new Date().toISOString() });
      if (result.ok) toast.show(t("Check passed in {s} s", { s: Math.max(1, Math.round(result.ms / 1000)) }));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setChecking(false);
    }
  };

  /** Verify on the daemon first: a pass costs no model turn; only a failure wakes the agent. */
  const verify = async () => {
    try {
      setChecking(true);
      const result = await verifyHere({ cwd, agentId: lead?.id ?? null });
      if (result.command) setCheckRun({ ...result, at: new Date().toISOString() });
      toast.show(result.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setChecking(false);
    }
  };

  /** Puts tracked files back as they were before the lead's last turn; what is there now goes to a stash. */
  const rewind = async () => {
    if (!lead) return;
    if (!rewindArm.armed) {
      rewindArm.arm();
      return;
    }
    rewindArm.disarm();
    try {
      const result = await guardAct({ agentId: lead.id, action: "rewind" });
      if (result.ok) toast.show(result.message);
      else toast.error(result.message);
      void summary.refetch();
      void turn.refetch();
    } catch (e) {
      toast.error(errText(e));
    }
  };

  /** Opens a file's diff under its row (against HEAD, or against the checkpoint in "Last turn"), or closes it. */
  const toggleDiff = async (path: string, from: ChangeView) => {
    if (openFile?.path === path && openFile.view === from) {
      setOpenFile(null);
      return;
    }
    setOpenFile({ path, view: from, diff: null, cut: false });
    try {
      const { diff, cut } =
        from === "turn" && lead ? await readTurnDiff({ cwd, agentId: lead.id, path }) : from === "since" ? await sinceDiffRpc({ cwd, path }) : await readDiff({ cwd, path });
      setOpenFile((cur) => (cur?.path === path && cur.view === from ? { path, view: from, diff, cut } : cur));
      // Opening the diff is what makes "viewed" mean something: it is noted, tied to this content.
      void markRpc({ cwd, path, what: "open" })
        .then(() => marksQ.refetch())
        .catch(() => undefined);
    } catch (e) {
      setOpenFile(null);
      toast.error(errText(e));
    }
  };

  /** Commit in a short-lived fast agent that only sees the diff; the main agent when set so. */
  const commit = async () => {
    const ask = "Review the diff and commit with a conventional message. Don't push.";
    if (commitWith === "lead") return send(ask, t("Sent"));
    try {
      const result = await commitFast({ workspaceId, cwd, parentAgentId: lead?.id ?? null });
      // Only a missing fast model hands the commit to the main agent; a git or permission error is
      // reported as it is, since the main agent would hit the same wall.
      if (result.noModel && lead) await send(ask, t("No fast model free: sent to the main agent"));
      else if (result.noModel) toast.error(`${result.message} ${t("Turn Commit to the main agent in Settings.")}`);
      else toast.show(result.message);
    } catch (e) {
      toast.error(errText(e));
    }
  };

  /** An empty workspace: an agent on the host's default profile, opened straight away. */
  const startAgent = async () => {
    try {
      const list = await fetchProfiles({});
      const p = list.profiles.find((x) => x.id === list.defaultId) ?? list.profiles[0];
      if (!p) throw new Error(t("No agent profiles."));
      const created = await paseo.workspaces.ref(workspaceId).agents.create({
        config: { provider: p.provider, ...(p.thinkingOptionId ? { thinkingOptionId: p.thinkingOptionId } : {}), ...(p.modeId ? { modeId: p.modeId } : {}) },
      });
      if (navigation) navigation.openAgent({ agentId: created.id, serverId: host.id });
      else toast.show(t("Started {name}", { name: p.name }));
    } catch (e) {
      toast.error(errText(e));
    }
  };

  /** A starting .faro/config.json with the detected check, trusted in the same step; never overwrites. */
  const configure = async () => {
    try {
      const r = await writeConfig({ cwd });
      toast.show(r.trusted.length ? t("Wrote {path} and trusted it", { path: r.path }) : t("Wrote {path}, but it changed before Faro could trust it", { path: r.path }));
      await Promise.all([summary.refetch(), repo.refetch()]);
    } catch (e) {
      toast.error(errText(e));
    }
  };

  const data = summary.data;
  const turnView = view === "turn" && hasCheckpoint;
  const sinceView = view === "since" && !!lookedAt;
  const listed: GitFile[] = turnView ? turn.data?.files ?? [] : sinceView ? sinceQ.data?.files ?? [] : data?.files ?? [];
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
  /** Marks a file viewed (as it is now) or takes the mark back; the checkbox answers at once. */
  const setViewed = async (path: string, viewed: boolean) => {
    setMarkDraft((cur) => ({ ...cur, [path]: { viewed, changed: false, opened: marks[path]?.opened ?? false } }));
    try {
      await markRpc({ cwd, path, what: viewed ? "view" : "unview" });
      await marksQ.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setMarkDraft((cur) => {
        const next = { ...cur };
        delete next[path];
        return next;
      });
    }
  };
  /** Keep: the change is decided, and any Undo note it had comes out of the review. */
  const keepHunk = (h: ChangeHunk, path: string) => {
    setNotes((cur) => cur.filter((n) => !(n.path === path && n.note === undoText(h.first))));
    setDecisions((cur) => ({ ...cur, [h.key]: "keep" }));
  };
  /** Undo: a note that travels with your next review message. Nothing is reverted on the host. */
  const undoHunk = (note: ReviewNote, h: ChangeHunk) =>
    setNotes((cur) => (cur.some((n) => n.path === note.path && n.note === note.note) ? cur : [...cur, { ...note, hk: h.key } as ReviewNote].slice(0, 50)));
  // Nothing to commit, and nothing to push either: Commit and Open PR have nothing to work on.
  const clean = !!data?.isRepo && data.files.length === 0;
  const nothingToShip = clean && (data?.ahead ?? 0) === 0;
  // Out-of-scope signals: secrets, a lockfile on its own, files the plan never names, or a
  // "quick" task that touched many files.
  const drift = data?.drift ?? null;
  const sprawl = leadKind === "quick" && (data?.files.length ?? 0) > QUICK_MAX_FILES;
  const driftFiles = [...(drift?.sensitive ?? []), ...(drift?.unplanned ?? [])];
  const driftNote = [
    drift?.sensitive.length ? t("Sensitive: {files}.", { files: `${drift.sensitive.slice(0, 4).join(", ")}${drift.sensitive.length > 4 ? "…" : ""}` }) : "",
    drift?.unplanned.length ? t("{n} files not in .faro/plan.md.", { n: drift.unplanned.length }) : "",
    sprawl ? t("A quick task changed {n} files.", { n: data?.files.length ?? 0 }) : "",
  ]
    .filter(Boolean)
    .join(" ");
  // Offered only when there is no config here (or in a worktree's source) and nothing untrusted waits.
  const canConfigure = !!data?.isRepo && !data.untrusted && !!repo.data && !repo.data.hasConfig && repo.data.trusted;
  const turnCount = turn.data?.files.length ?? 0;
  const k = neutral(isLight(c.surface0));
  // The one next step: commit what is dirty, else open a PR for commits not pushed yet.
  const ship = shipStep({ isRepo: !!data?.isRepo, files: data?.files.length ?? 0, ahead: data?.ahead ?? 0, lead: !!lead, commitWithLead: commitWith === "lead" });
  // The newer of the lead's recorded Verify and a run from this panel.
  const localCheck = checkRun?.command ? { ok: checkRun.ok, command: checkRun.command, at: checkRun.at } : null;
  const hostTrust = trustState(localCheck && localCheck.at > (typeof leadCheck?.at === "string" ? leadCheck.at : "") ? localCheck : leadCheck, checkpointAt ?? null);
  // "Verified" needs evidence: a check Verify ran here, or one the agent ran after its last edit.
  const trust = trustView(hostTrust, leadEvidence);
  const trustAge = when(trust.at);
  const unprovenWords = verdictWords({ verdict: trust.verdict ?? "none", ran: trust.ran });
  const unprovenTitle = unprovenWords.title === "{n} commands ran, none was a check" ? t("{n} commands ran, none was a check", { n: trust.ran }) : t(unprovenWords.title);
  const notCovered = trust.notCovered ? ` ${t("Not covered: {what}", { what: trust.notCovered })}` : "";
  const canVerify = !busyAction && !checking && (!!lead || !!data?.check);

  if (!ws) {
    return (
      <View style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", justifyContent: "center" }}>
        <Loading c={c} />
      </View>
    );
  }

  /** The guided review's order and per-file risk, when one exists, for the reading-order list. */
  const reviewForList = useMemo(() => {
    const r = reviewQ.data;
    if (!r || r.status === "none" || r.status === "running" || (!r.order.length && !r.stops.length)) return null;
    const risk = new Map<string, 0 | 1 | 2>();
    for (const stop of r.stops) risk.set(stop.file, Math.max(risk.get(stop.file) ?? 0, stop.risk) as 0 | 1 | 2);
    return { order: r.order, risk };
  }, [reviewQ.data]);
  /** A tour stop's "Open the file": its diff opens and the line is tinted. */
  const openStop = (file: string, line: number) => {
    setFocus({ path: file, line });
    if (!listed.some((f) => f.path === file)) {
      setView("branch");
      return;
    }
    if (!(openFile?.path === file && openFile.view === scope)) void toggleDiff(file, scope);
  };
  /** A file's diff, with a note per line and Keep or Undo per change. */
  const renderDiff = (path: string) => (
    <Held value={openFile?.path === path ? openFile : null}>
      {(open) => (
        <View style={{ paddingLeft: 8, paddingTop: 4, paddingBottom: 6 }}>
          <View style={{ padding: 8, borderRadius: 10, backgroundColor: k.code, ...ring(k.line2) }}>
            {open.diff === null ? (
              <Skeleton c={c} kind="lines" rows={6} label={t("Loading")} />
            ) : (
              // Tap a line number to leave a note; the notes go to the agent together.
              <Enter>
              <ReviewDiff
                c={c}
                path={open.path}
                diff={open.diff}
                cut={open.cut}
                notes={notes}
                canReview={!!lead}
                focusLine={focus?.path === open.path ? focus.line : null}
                onAdd={(n) => setNotes((cur) => [...cur, n].slice(0, 50))}
                onRemove={(n) => setNotes((cur) => cur.filter((x) => x !== n))}
                onEdit={(n, next) => setNotes((cur) => cur.map((x) => (x === n ? next : x)))}
                hunks={{
                  decisions,
                  onKeep: (h) => keepHunk(h, open.path),
                  onUnkeep: (h) => keepHunk(h, open.path),
                  onUndo: undoHunk,
                  // Every change decided: the file counts as viewed.
                  onAllDecided: () => {
                    if (!marks[open.path]?.viewed) void setViewed(open.path, true);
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
      onView={(path, viewed) => void setViewed(path, viewed)}
      isOpen={(path) => openFile?.path === path && openFile.view === scope}
      onToggle={(path) => void toggleDiff(path, scope)}
      renderDiff={renderDiff}
      canAsk={!!lead}
      onAsk={(path) =>
        void guarded(`file:${path}`, () =>
          send(`Explain the changes in \`${path}\` and review them: what changed, why, and anything risky.`, t("Asked about {file}", { file: path.slice(path.lastIndexOf("/") + 1) })),
        )
      }
    />
  );

  const muted = { color: c.foregroundMuted, fontSize: 12, fontFamily: SANS } as const;
  // The prompt carries "Checked by Faro" (what Faro itself ran and saw on this branch) for the end of the description.
  const openPr = () =>
    void guarded("pr", async () =>
      send(
        await withEvidence(
          askShip,
          cwd,
          lead?.id,
          data?.fullCheck
            ? `Run the full check \`${data.fullCheck}\` first and fix what fails. Then push the branch and open a PR saying what changed, why, and how it was tested.`
            : "Push the branch and open a PR saying what changed, why, and how it was tested.",
        ),
        t("Sent"),
      ),
    );
  const verifyButton = (
    <Button
      c={c}
      size="xs"
      variant="secondary"
      icon="FlaskConical"
      label={t("Verify")}
      busy={busyAction === "verify"}
      disabled={!canVerify}
      onPress={() => void guarded("verify", verify)}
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
      onPress={() => void guarded("verify", verify)}
      accessibilityLabel={data?.check ? t("Verify now: run {command} here; only a failure goes to the agent", { command: data.check }) : t("Verify now")}
    />
  );

  const restartFresh = async () => {
    if (!lead) return;
    const r = await restartLead({ agentId: lead.id });
    toast.show(r.message);
  };
  const editorLink = cwd ? editorUrl(editor, cwd) : null;
  const pinned = !!ws?.pinnedAt;
  /** A plain summary to paste in a chat or an issue: where, what changed, what was checked. */
  const summaryText = () =>
    [
      ws?.title || ws?.name || folderName(cwd),
      data?.branch ? `${t("Branch")}: ${data.branch}${data.ahead ? ` (↑${data.ahead})` : ""}` : null,
      data?.files.length ? `${t("Changes")}: ${data.files.length} · +${data.files.reduce((n, f) => n + (f.additions ?? 0), 0)} −${data.files.reduce((n, f) => n + (f.deletions ?? 0), 0)}` : null,
      leadProvider ? `${t("Model")}: ${modelLabel(leadProvider, leadModel)}` : null,
      trust ? `${t("Checked")}: ${trust.kind === "ok" ? t("Verified") : t("Not verified")}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  const turnAgo = checkpointAt ? when(checkpointAt) : null;
  const moreGroups = [
    {
      key: "review",
      title: t("Review"),
      items: [
        { key: "critic", icon: "ScanSearch", label: t("Critic"), disabled: !!busyAction, onPress: () => void guarded("critic", () => critic(1)) },
        { key: "cross", icon: "MessagesSquare", label: t("Cross-examine"), disabled: !!busyAction, onPress: () => void guarded("cross", () => critic(2)) },
        data?.isRepo ? { key: "notes", icon: "NotebookPen", label: t("Notes on lines"), note: notes.length ? String(notes.length) : null, onPress: () => setTab("changes") } : null,
        { key: "verify", icon: "FlaskConical", label: t("Verify"), disabled: !canVerify, onPress: () => void guarded("verify", verify) },
      ],
    },
    {
      key: "ship",
      title: t("Ship"),
      items: [
        data?.isRepo ? { key: "commit", icon: "GitCommitHorizontal", label: t("Commit"), disabled: !!busyAction || !data.files.length, onPress: () => void guarded("commit", commit) } : null,
        data?.isRepo && lead ? { key: "pr", icon: "GitPullRequest", label: t("Open a pull request"), note: data.fullCheck ? t("full check first") : null, disabled: !!busyAction || nothingToShip, onPress: openPr } : null,
      ],
    },
    {
      key: "thread",
      title: t("Thread"),
      items: [
        data?.isRepo && lead ? { key: "rewind", icon: "RotateCcw", label: t("Rewind files"), note: turnAgo, disabled: !checkpointAt, onPress: () => {
          setView("turn");
          setTab("changes");
        } } : null,
        data?.isRepo && lead ? { key: "turns", icon: "History", label: extra === "turns" ? t("Hide the last turns") : t("Last turns"), onPress: () => setExtra((x) => (x === "turns" ? null : "turns")) } : null,
        editorLink ? { key: "editor", icon: "Code", label: t("Open in editor"), note: EDITOR_NAME[editor] ?? editor, onPress: () => void openExternal(editorLink).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e))) } : null,
        lead && cwd ? { key: "handover", icon: "Hand", label: t("Hand back to agent"), disabled: leadRunning, onPress: () => setExtra((x) => (x === "handover" ? null : "handover")) } : null,
        lead ? { key: "approve", icon: "ShieldCheck", label: t("Approve for me"), note: approvals.on ? t("On") : null, onPress: () => setExtra((x) => (x === "approve" ? null : "approve")) } : null,
        lead ? { key: "restart", icon: "RefreshCw", label: t("Restart fresh"), disabled: leadRunning || !!busyAction, onPress: () => void guarded("restart", restartFresh) } : null,
        data?.isRepo ? { key: "configure", icon: "FileCog", label: t("Configure repo"), disabled: !!busyAction, onPress: () => void guarded("configure", configure) } : null,
        { key: "copy", icon: "Copy", label: t("Copy summary"), onPress: () => void copy(summaryText()).then((ok) => ok && toast.show(t("Copied"))) },
      ],
    },
    {
      key: "row",
      items: [
        { key: "pin", icon: pinned ? "PinOff" : "Pin", label: pinned ? t("Unpin") : t("Pin"), onPress: () => void paseo.workspaces.ref(workspaceId).setPinned(!pinned).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e))) },
        {
          key: "archive",
          icon: "Archive",
          label: archiveArm.armed ? t("Tap again to archive") : t("Archive"),
          tone: archiveArm.armed ? c.statusDanger : undefined,
          onPress: () => {
            if (!archiveArm.armed) {
              archiveArm.arm();
              return true;
            }
            archiveArm.disarm();
            void paseo.workspaces
              .ref(workspaceId)
              .archive()
              .then(() => toast.show(t("Archived")))
              .catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
          },
        },
      ],
    },
  ];

  // ── Overview: where it stands, what was checked, and the one next step. ──
  const overview = (
    <>
      {/* A swarm's own worktree: its honeycomb first (nothing for any other workspace). */}
      <SwarmCard c={c} workspaceId={workspaceId} hostId={host.id} navigation={navigation} onChanges={() => setTab("changes")} />
      {/* 1.13: this branch will conflict with another workspace's, or with main, when merged. */}
      {cwd && data?.isRepo ? <RadarCard c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} /> : null}
      {/* The prototype's facts: branch, worktree and model, one quiet row each. */}
      <View style={{ gap: 2 }}>
        {data?.branch ? (
          <Fact c={c} label={t("Branch")}>
            <Icon name="GitBranch" size={13} color={c.foregroundMuted} />
            <Text numberOfLines={1} selectable style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontFamily: MONO }}>
              {data.branch}
            </Text>
            {data.ahead || data.behind ? (
              <View style={{ paddingHorizontal: 6, height: 18, borderRadius: 6, justifyContent: "center", ...ring(k.line2) }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO }}>{`↑${data.ahead} ↓${data.behind}`}</Text>
              </View>
            ) : null}
          </Fact>
        ) : null}
        {cwd ? (
          <Fact c={c} label={ws.kind === "worktree" ? t("Worktree") : t("Folder")}>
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
                onPress={() => void guarded("restart", restartFresh)}
              />
            ) : null}
          </Fact>
        ) : null}
      </View>

      {data?.untrusted?.detected && data.untrusted.check ? (
        // A check Faro found in the repo's build files: agents hear about it either way, but the
        // daemon runs a cloned repo's own code only once you said so.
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
              onPress={() =>
                void guarded("trust", async () => {
                  const command = data.untrusted?.check ?? "";
                  try {
                    await setTrust({ cwd, trust: true, check: command });
                    toast.show(t("Faro can run {command} here.", { command }));
                    await summary.refetch();
                  } catch (e) {
                    toast.error(errText(e));
                    void summary.refetch();
                  }
                })
              }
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
          {/* What Trust would trust, word for word: the same files its hash covers. */}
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
              onPress={() =>
                void guarded("trust", async () => {
                  try {
                    // Trust the files as the card read them, not whatever is on disk by now.
                    const hash = repo.data?.hash ?? (await repo.refetch()).data?.hash ?? undefined;
                    const r = await setTrust({ cwd, trust: true, ...(hash ? { hash } : {}) });
                    toast.show(r.files.length ? t("Trusted {files}", { files: r.files.join(", ") }) : t("Nothing to trust"));
                    setInspect(false);
                    await Promise.all([summary.refetch(), repo.refetch()]);
                  } catch (e) {
                    toast.error(errText(e));
                    void repo.refetch();
                  }
                })
              }
              accessibilityLabel={t("Trust this repo's .faro/check and .faro/config.json as they are now")}
            />
            <Button c={c} size="xs" variant="ghost" icon={inspect ? "ChevronUp" : "ChevronDown"} label={inspect ? t("Hide files") : t("Inspect files")} onPress={() => setInspect((v) => !v)} />
          </View>
        </Notice>
      ) : null}

      {canConfigure ? (
        // No config yet: one quiet outlined row offers to write it.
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
            onPress={() => void guarded("configure", configure)}
            accessibilityLabel={
              repo.data?.check ? t("Write .faro/config.json with the check {command} and trust it", { command: repo.data.check }) : t("Write a starting .faro/config.json and trust it")
            }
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
          // The agent changed files and nothing ran that proves it: never "Verified", and one tap runs the check here.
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
            {checkRun && !checkRun.ok ? <Button c={c} size="xs" variant="ghost" icon="TerminalSquare" label={t("Output")} onPress={() => setTab("checks")} /> : null}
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
        // Scope drift: an amber hairline, not a fill, so it reads as a question rather than an alarm.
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
                  void guarded("scope", () =>
                    send(
                      `Stay within what I asked. Revert changes outside the task${driftFiles.length ? ` (${driftFiles.slice(0, 12).join(", ")})` : ""} unless they're needed for it, and say which you kept and why.`,
                      t("Sent"),
                    ),
                  )
                }
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Where the lead's last turn spent its time, and what took it (nothing for a short turn). */}
      {lead ? <TurnProfileCard c={c} agent={lead} /> : null}

      {/* The mission's contract, when the lead has one: milestones, done-when, limits. */}
      {lead ? <MissionSection c={c} agentId={lead.id} /> : null}

      {ship?.kind === "commit" ? (
        <ShipCard
          c={c}
          icon="GitCommitHorizontal"
          title={ship.files === 1 ? t("Commit 1 file") : t("Commit {n} files", { n: ship.files })}
          sub={t("Then open a pull request")}
          busy={busyAction === "commit"}
          disabled={!!busyAction}
          onPress={() => void guarded("commit", commit)}
        />
      ) : ship?.kind === "pr" ? (
        <ShipCard
          c={c}
          icon="GitPullRequest"
          title={t("Open a pull request")}
          sub={data?.fullCheck ? t("Runs {command} first, then pushes", { command: data.fullCheck }) : ship.ahead === 1 ? t("Pushes 1 commit") : t("Pushes {n} commits", { n: ship.ahead })}
          busy={busyAction === "pr"}
          disabled={!!busyAction}
          onPress={openPr}
        />
      ) : null}

      {cwd ? <WorktreeCard c={c} cwd={cwd} hostId={host.id} /> : null}
      {cwd && data?.isRepo ? <PrPanel c={c} cwd={cwd} hostId={host.id} leadId={lead?.id ?? null} ahead={data.ahead ?? 0} editor={editor} onOpenChanges={() => setTab("changes")} /> : null}
      {cwd && data?.isRepo ? <AutoRunSection c={c} cwd={cwd} hostId={host.id} workspaceId={workspaceId} /> : null}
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
              onPress={() => void guarded("start", startAgent)}
              accessibilityLabel={t("Start an agent in this workspace with your default profile")}
            />
          </View>
        ) : (
          agents.map((ref) => <AgentLine key={ref.key} agentRef={ref} c={c} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />)
        )}
      </View>

      {cwd ? <ClaimsSection c={c} cwd={cwd} hostId={host.id} busy={busy} /> : null}

      {/* Approve for me stays in sight while it's on; the menu below opens it otherwise. */}
      {lead && (approvals.on || extra === "approve") ? <ApproveRow c={c} agentId={lead.id} /> : null}
      {/* The lead's last turns, each with Restore and Branch from here (rewind.tsx). */}
      <Fold open={extra === "turns" && !!lead && !!data?.isRepo} gap={16}>
        {lead ? <TurnsList c={c} agentId={lead.id} /> : null}
      </Fold>
      <Fold open={extra === "handover" && !!cwd} gap={16}>
        {cwd ? <HandoverRow c={c} cwd={cwd} leadId={lead?.id ?? null} editor={editor} file={openFile?.path ?? null} leadRunning={leadRunning} /> : null}
      </Fold>

      {/* The prototype's foot: what you reach for now and then, in one menu. */}
      <MoreMenu c={c} compact={layout.compact || touch} label={t("Review, rewind and more")} groups={moreGroups} />
    </>
  );

  // ── Changes: on the branch, or since the lead's last turn began; Rewind lives here. ──
  const changes = (
    <>
      {data?.isRepo && (hasCheckpoint || lookedAt) ? (
        <Segmented
          c={c}
          label={t("Which changes")}
          value={scope}
          onChange={(key) => setView(key)}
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
          <Pressable accessibilityRole="button" onPress={() => setView("branch")} style={(st) => ({ opacity: (st as Hover).hovered ? 0.7 : 1 })}>
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Older changes are in Branch")}</Text>
          </Pressable>
        </View>
      ) : null}
      {/* Takes this thread off your review load at its current size (load.tsx). */}
      {lead ? <DoneReviewingRow c={c} id={lead.id} /> : null}
      {checkpointAt && !leadRunning ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <CautionChip
            c={c}
            label={rewindArm.armed ? t("Tap again to rewind") : t("Rewind · {age}", { age: when(checkpointAt) })}
            armed={rewindArm.armed}
            busy={busyAction === "rewind"}
            disabled={!!busyAction}
            onPress={() => void guarded("rewind", rewind)}
            accessibilityLabel={t("Rewind to before the last turn ({age}). What is there now is kept as a git stash.", { age: when(checkpointAt) })}
          />
          {turn.data?.base ? (
            <Pressable accessibilityRole="button" onPress={() => setView("turn")} style={(st) => ({ opacity: (st as Hover).hovered ? 0.7 : 1 })}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{turnCount === 1 ? t("Undoes 1 file") : t("Undoes {n} files", { n: turnCount })}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* The guided review: a tour of the places that matter, and what the reviewer found. */}
      {cwd && data?.isRepo && scope === "branch" ? (
        <>
          <TourCard
            c={c}
            review={reviewQ.data}
            cwd={cwd}
            workspaceId={workspaceId}
            leadId={lead?.id ?? null}
            tour={tour}
            onTour={setTour}
            onOpenFile={openStop}
            onAsk={(text) => {
              const composer = composers[0];
              if (composer) {
                composer.setPrompt(text);
                void composer.focus().catch(() => undefined);
              } else void copy(text);
            }}
            onStarted={() => void reviewQ.refetch()}
          />
          {reviewQ.data ? <FindingsSection c={c} review={reviewQ.data} cwd={cwd} workspaceId={workspaceId} leadId={lead?.id ?? null} onChanged={() => void reviewQ.refetch()} /> : null}
        </>
      ) : null}

      {/* Hard checks: read from the diff with no model; a skipped test holds the merge. */}
      {cwd && data?.isRepo && !turnView ? (
        <HardChecksSection
          c={c}
          cwd={cwd}
          hostId={host.id}
          leadId={lead?.id ?? null}
          onAsk={send}
          onShowSteps={() => {
            if (lead) navigation?.openAgent({ agentId: lead.id, serverId: host.id });
          }}
        />
      ) : null}

      {/* Callers not updated: a public function that changed shape and uses of the old shape still in the repo. */}
      {cwd && data?.isRepo && !turnView ? <RippleCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.16: files this repo's history says break often, when the change touches them. */}
      {cwd && data?.isRepo && !turnView ? <FragileCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.17: what the change does to OpenAPI, GraphQL and protobuf contracts that clients outside the repo rely on. */}
      {cwd && data?.isRepo && !turnView ? <BreakingCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.17: the repo's own rules, checked on the lines the change adds, and rules learned from your review notes. */}
      {cwd && data?.isRepo && !turnView ? <HouseCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.18: new code that repeats code already in the repo, or that the branch writes twice. */}
      {cwd && data?.isRepo && !turnView ? <TwiceCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.18: the environment variables the change starts or stops reading, and where this repo declares them. */}
      {cwd && data?.isRepo && !turnView ? <EnvsCard c={c} cwd={cwd} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.18: a big branch split into a stack of small local branches, each checked in a copy, made only on your tap. */}
      {cwd && data?.isRepo && !turnView ? <StackCard c={c} cwd={cwd} hostId={host.id} /> : null}

      <View style={{ gap: 2 }}>
        <Label c={c} small count={turnView ? turnCount : sinceView ? sinceQ.data?.files.length : data?.files.length} trailing={data && scope === "branch" ? <DiffStat c={c} add={data.additions} del={data.deletions} size={11} /> : sinceView && sinceQ.data ? <DiffStat c={c} add={sinceQ.data.additions} del={sinceQ.data.deletions} size={11} /> : undefined}>
          {t("Changes")}
        </Label>
        <ReviewBar
          c={c}
          notes={notes}
          busy={busyAction === "review"}
          onRemove={(i) => setNotes((cur) => cur.filter((_, j) => j !== i))}
          onClear={() => setNotes([])}
          onSend={() =>
            void guarded("review", async () => {
              if (!lead) {
                toast.error(t("No main agent here"));
                return;
              }
              await send(reviewMessage(notes), t("Review sent ({n})", { n: notes.length }));
              if (cwd) noteHouse(cwd, lead.id, notes);
              const queued = notes.map((n) => (n as { hk?: unknown }).hk).filter((x): x is string => typeof x === "string");
              if (queued.length) setDecisions((cur) => afterSend(cur, queued));
              setNotes([]);
            })
          }
        />
        {turnView ? (
          turn.isLoading ? (
            <Skeleton c={c} label={t("Loading")} />
          ) : !turn.data?.base ? (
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
          sinceQ.isLoading ? (
            <Skeleton c={c} label={t("Loading")} />
          ) : listed.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
              <Text style={muted}>{t("Nothing changed since you looked.")}</Text>
            </View>
          ) : (
            <Enter>{fileList}</Enter>
          )
        ) : summary.isLoading ? (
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
        {turnView && turn.data?.base ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 15, paddingHorizontal: 8, paddingTop: 4, fontFamily: SANS }}>
            {t("Since the last turn began ({age}): what Rewind would undo. New untracked files aren't listed; Rewind leaves them.", { age: when(turn.data.at) })}
          </Text>
        ) : null}
      </View>

      {/* Commits: tap one to copy its hash. */}
      {data?.commits.length ? (
        <View style={{ gap: 2 }}>
          <Label c={c} small>
            {t("Commits")}
          </Label>
          {data.commits.map((commit) => (
            <View key={commit.hash}>
              <CommitRow c={c} commit={commit} onCopy={copy} />
              {/* Which thread made it, when Faro recorded it (nothing for a commit made by hand). */}
              {cwd ? <CommitThread c={c} cwd={cwd} hostId={host.id} hash={commit.hash} onOpen={(agentId) => navigation?.openAgent({ agentId, serverId: host.id })} /> : null}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );

  // ── Checks: the project's check, run here (Check only) or with the agent behind it (Verify). ──
  const checkTag = checkRun
    ? checkRun.command === null
      ? <Tag c={c} label={t("No check found")} />
      : checkRun.ok
        ? <Tag c={c} tone={c.statusSuccess} icon="Check" label={t("Passed in {s} s", { s: Math.max(1, Math.round(checkRun.ms / 1000)) })} />
        : <Tag c={c} tone={c.statusDanger} icon="X" label={checkRun.timedOut ? t("Timed out after 5 min") : t("Failed")} />
    : null;
  const checks = (
    <>
      <View style={{ gap: 8 }}>
        <Label c={c} small trailing={checkTag ?? undefined}>
          {t("Project check")}
        </Label>
        {data?.check ? (
          <View accessibilityLabel={t("Check: {command}", { command: data.check })} style={{ flexDirection: "row", gap: 8, paddingVertical: 9, paddingHorizontal: 11, borderRadius: 9, backgroundColor: k.code, ...ring(k.line2) }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: MONO }}>$</Text>
            <Text selectable style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>
              {data.check}
            </Text>
          </View>
        ) : summary.isLoading ? (
          <Skeleton c={c} kind="lines" rows={1} label={t("Loading")} />
        ) : (
          <Text style={muted}>{lead ? t("No check command here: Verify asks the agent to check its work.") : t("No check found")}</Text>
        )}
        {canConfigure ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 9, paddingLeft: 12, paddingRight: 10, borderRadius: 12, ...ring(k.line2) }}>
            <Icon name="FileCog" size={15} color={c.foregroundMuted} />
            <Text style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("No .faro/config.json yet")}</Text>
            <Button c={c} size="xs" variant="secondary" label={t("Configure repo")} busy={busyAction === "configure"} disabled={!!busyAction} onPress={() => void guarded("configure", configure)} />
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
            onPress={() => void guarded("verify", verify)}
            accessibilityLabel={data?.check ? t("Verify: run {command} here; only a failure goes to the agent", { command: data.check }) : t("Verify")}
          />
          {data?.check ? (
            <Button
              c={c}
              size="sm"
              variant="secondary"
              label={t("Check only")}
              busy={checking && busyAction !== "verify"}
              disabled={checking}
              onPress={() => void runLocally()}
              accessibilityLabel={t("Run {command} here, without an agent", { command: data.check })}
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
                  void copy(checkRun.output).then((ok) => {
                    if (ok) flashOutput();
                  })
                }
              />
              <IconButton c={c} icon="X" label={t("Dismiss")} size={26} onPress={() => setCheckRun(null)} />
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
          {!checkRun.ok && checkRun.command && lead ? (
            <View style={{ flexDirection: "row" }}>
              <Button
                c={c}
                size="sm"
                variant="secondary"
                icon="Send"
                label={t("Send failure to agent")}
                busy={busyAction === "failure"}
                disabled={!!busyAction}
                onPress={() =>
                  void guarded("failure", () =>
                    send(
                      `\`${checkRun.command}\` fails. Fix what your changes broke and run it again, quoting the output.\n\n\`\`\`text\n${failureExcerpt(checkRun.output, 2500)}\n\`\`\``,
                      t("Sent to the agent"),
                    ),
                  )
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {/* 1.16: the test files that reach this change through its imports, and the command to run only those. */}
      {cwd && data?.isRepo ? <AffectedSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.13: prove the tests red then green, find the turn that broke it, and the flaky ones. */}
      {cwd && data?.isRepo ? <LabSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.15: which of the lines the change added no test ran, measured in a copy on your tap. */}
      {cwd && data?.isRepo ? <CoverageSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.16: the type checker and linters on the old code and on yours, each in a copy: what this change added, fixed, or found there. */}
      {cwd && data?.isRepo ? <ProblemsSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.16: start the app from a copy and ask it for a page; on a failure, the same at the base. */}
      {cwd && data?.isRepo ? <BootSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.17: the old code and your files built in copies, and what users download, compared file by file. */}
      {cwd && data?.isRepo ? <SizeSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
      {/* 1.18: the project's benchmarks on the old code and on these files, interleaved, compared with the noise taken into account. */}
      {cwd && data?.isRepo ? <BenchSection c={c} cwd={cwd} workspaceId={workspaceId} hostId={host.id} agentId={lead?.id ?? null} /> : null}
    </>
  );

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* The 50px top bar: the three views and refresh. The thread's state is the header's pill. */}
      <View style={{ height: 50, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 10 }}>
        <Segmented
          c={c}
          stretch={false}
          label={t("Panel view")}
          value={tab}
          onChange={setTab}
          options={[
            { key: "overview", label: t("Overview") },
            { key: "changes", label: t("Changes") },
            { key: "checks", label: t("Checks") },
          ]}
        />
        <View style={{ flex: 1 }} />
        <IconButton c={c} icon="RefreshCw" label={t("Refresh")} size={26} onPress={() => void summary.refetch()} />
      </View>
      {/* What the thread waits on while its PR is looked after: a row of its own, never cut. */}
      {leadWait && !leadRunning ? (
        <Enter style={{ flexDirection: "row", paddingHorizontal: 14, paddingBottom: 8 }}>
          <Tag c={c} tone={leadWait.what === "you" ? c.statusWarning : leadWait.what === "ready" ? c.statusSuccess : undefined} icon={leadWait.what === "you" ? "CircleAlert" : leadWait.what === "ready" ? "CircleCheck" : "Hourglass"} label={waitTitle(leadWait.what, leadWait.pr, t)} />
        </Enter>
      ) : null}
      {/* The body fades out over its last 24px on web, so a cut row never ends on a hard edge. */}
      <ScrollView
        style={[{ flex: 1 }, WEB ? ({ maskImage: "linear-gradient(to bottom, #000 calc(100% - 24px), transparent)", WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 24px), transparent)" } as unknown as ViewStyle) : null]}
        contentContainerStyle={{ paddingTop: 2, paddingHorizontal: 14, paddingBottom: 28 }}
      >
        <Enter key={tab} style={{ gap: 16 }}>
          {tab === "overview" ? overview : tab === "changes" ? changes : checks}
        </Enter>
      </ScrollView>
    </View>
  );
}
