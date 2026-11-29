import {
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSettings,
  useWorkspace,
  type AgentRef,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import {
  CHECKPOINT_META,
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
import { vendorOf } from "../shared/router";
import { useT } from "./i18n";
import { MONO, R, SANS, T, agentBucket, ago, alpha, bucketTone, hairline, inkOn, modelLabel, type Colors, type Hover } from "./tokens";
import { Chevron, Collapse, Fold, useFlash } from "./motion";
import { shareNavigation, useCoarsePointer } from "./nav";
import { Chip, DiffStat, Dot, IconButton, Label, Loading, Mark, PixelLoader, Segmented, useArm, useEase } from "./ui";
import { AutoRunSection, ClaimsSection, HandoverRow, PrSection, ReviewBar, ReviewDiff, TintCard, WorktreeCard, copyText, reviewMessage } from "./workbench";
import type { ReviewNote } from "./logic";
import { readDraft, writeDraft } from "./draft";

/** How many changed files show before "Show all". */
const FILES_SHOWN = 40;

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "muted"> = { A: "success", D: "danger", M: "warning", R: "warning", C: "warning" };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
        borderRadius: R.control,
        backgroundColor: (s as Hover).hovered ? c.surface2 : "transparent",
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

/** A small titled block of actions, so related ones read as a group. */
function ActionGroup({ c, title, children }: { c: Colors; title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase", fontFamily: SANS, paddingHorizontal: 2 }}>
        {title}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{children}</View>
    </View>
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
              height: 30,
              paddingHorizontal: 12,
              borderRadius: R.chip,
              backgroundColor: armed ? tone : alpha(tone, !off && (st as Hover).hovered ? 0.2 : 0.12),
              opacity: disabled && !busy ? 0.45 : 1,
            }}
          >
            {busy ? <PixelLoader color={ink} size={2} /> : <Icon name="Undo2" size={13} color={ink} />}
            <Text numberOfLines={1} style={{ color: armed ? ink : c.foreground, fontSize: 13, fontWeight: armed ? "600" : "500", letterSpacing: -0.1, fontFamily: SANS }}>
              {label}
            </Text>
          </View>
        );
      }}
    </Pressable>
  );
}

/** A tinted card for notices in the panel: check results, trust, scope drift. */
function Notice({ c, tone, icon, title, trailing, children }: { c: Colors; tone: string; icon: string; title: string; trailing?: ReactNode; children?: ReactNode }) {
  return (
    <TintCard c={c} tone={tone} gap={8}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name={icon} size={14} color={tone} />
        <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{title}</Text>
        {trailing}
      </View>
      {children}
    </TintCard>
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
        borderRadius: R.control,
        backgroundColor: (st as Hover).hovered ? c.surface2 : "transparent",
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

/** A plain accent text button for secondary actions inside a row. */
function TextAction({ c, label, onPress, busy, disabled, accessibilityLabel }: { c: Colors; label: string; onPress: () => void; busy?: boolean; disabled?: boolean; accessibilityLabel?: string }) {
  const off = !!busy || !!disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      style={(st) => ({ flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 2, opacity: disabled && !busy ? 0.45 : (st as Hover).hovered ? 0.7 : 1 })}
    >
      {busy ? <PixelLoader color={c.accent} size={2} /> : null}
      <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{label}</Text>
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

type ChangeView = "branch" | "turn";

export function OverviewPanel({ theme, workspaceId, navigation, host }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const t = useT();
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const paseo = usePaseo();
  const check = useRpc(runCheck);
  /** The action in flight, so a double click can't start it twice. */
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [allFiles, setAllFiles] = useState(false);
  const [checkRun, setCheckRun] = useState<{ ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean } | null>(null);
  const [showOutput, setShowOutput] = useState(false);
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
  const agents = useAgents({
    where: (a) => a.workspaceId === workspaceId && !a.background,
    orderBy: (a, b) => (a.parentAgentId ? 1 : 0) - (b.parentAgentId ? 1 : 0) || b.lastActivityAt.localeCompare(a.lastActivityAt),
  });
  const lead = useAgents({ where: (a) => a.workspaceId === workspaceId && !a.background && !a.parentAgentId, orderBy: ["lastActivityAt", "desc"] })[0];
  const leadProvider = useAgent(lead ?? "", (a) => a.provider);
  // The model too: DeepSeek through OpenCode is DeepSeek's vendor, not OpenCode's.
  const leadModel = useAgent(lead ?? "", (a) => a.model ?? null);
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
      setCheckRun(result);
      setShowOutput(!result.ok);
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
      if (result.command) {
        setCheckRun(result);
        setShowOutput(!result.ok);
      }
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
      const { diff, cut } = from === "turn" && lead ? await readTurnDiff({ cwd, agentId: lead.id, path }) : await readDiff({ cwd, path });
      setOpenFile((cur) => (cur?.path === path && cur.view === from ? { path, view: from, diff, cut } : cur));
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
  const listed: GitFile[] = turnView ? turn.data?.files ?? [] : data?.files ?? [];
  // The first rows always; the rest fold open under them with "Show all".
  const files = useMemo(() => listed.slice(0, FILES_SHOWN), [listed]);
  const moreFiles = useMemo(() => listed.slice(FILES_SHOWN), [listed]);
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
  const pad = 14;

  if (!ws) {
    return (
      <View style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", justifyContent: "center" }}>
        <Loading c={c} />
      </View>
    );
  }

  const fileRows = (list: readonly GitFile[], from: ChangeView) =>
    list.map((f) => {
      const tone = STATUS_TONE[f.status] ?? "muted";
      const color = tone === "success" ? c.statusSuccess : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.foregroundMuted;
      const slash = f.path.lastIndexOf("/");
      const isOpen = openFile?.path === f.path && openFile.view === from;
      return (
        <View key={`${from}:${f.path}`}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: isOpen }}
            accessibilityLabel={isOpen ? t("Hide the diff of {path}", { path: f.path }) : t("Show the diff of {path}", { path: f.path })}
            onPress={() => void toggleDiff(f.path, from)}
            style={(st) => [{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingVertical: 4,
              paddingHorizontal: 8,
              borderRadius: R.control,
              backgroundColor: isOpen || (st as Hover).hovered ? c.surface2 : "transparent",
              transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
            } as ViewStyle, press]}
          >
            {(st) => {
              const ask = touch || isOpen || !!(st as Hover).hovered;
              return (
                <>
                  <Text style={{ color, fontSize: 11, fontWeight: "700", width: 12, fontFamily: MONO }}>{f.status}</Text>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontFamily: MONO }}>
                    <Text style={{ color: c.foregroundMuted, fontFamily: MONO }}>{slash >= 0 ? f.path.slice(0, slash + 1) : ""}</Text>
                    <Text style={{ color: c.foreground, fontFamily: MONO }}>{slash >= 0 ? f.path.slice(slash + 1) : f.path}</Text>
                  </Text>
                  {/* Asking the agent spends a turn, so it is its own small button, never the whole row. It is
                      always laid out (the negative margin keeps the row's height) and fades in on hover. */}
                  {lead ? (
                    <View pointerEvents={ask ? "auto" : "none"} style={[{ marginVertical: -4, opacity: ask ? 1 : 0 }, fade]}>
                      <IconButton
                        c={c}
                        icon="MessageCircleQuestion"
                        label={t("Ask the agent about {path}", { path: f.path })}
                        size={22}
                        onPress={() =>
                          void guarded(`file:${f.path}`, () =>
                            send(`Explain the changes in \`${f.path}\` and review them: what changed, why, and anything risky.`, t("Asked about {file}", { file: f.path.slice(slash + 1) })),
                          )
                        }
                      />
                    </View>
                  ) : null}
                  <DiffStat c={c} add={f.additions} del={f.deletions} size={11} />
                </>
              );
            }}
          </Pressable>
          <Collapse open={isOpen}>
            <Held value={isOpen ? openFile : null}>
              {(open) => (
                <View style={{ paddingLeft: 8, paddingTop: 4, paddingBottom: 6 }}>
                  <View style={{ padding: 8, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }}>
                    {open.diff === null ? (
                      <Loading c={c} />
                    ) : (
                      // Tap a line number to leave a note; the notes go to the agent together.
                      <ReviewDiff
                        c={c}
                        path={open.path}
                        diff={open.diff}
                        cut={open.cut}
                        notes={notes}
                        canReview={!!lead}
                        onAdd={(n) => setNotes((cur) => [...cur, n].slice(0, 50))}
                        onRemove={(n) => setNotes((cur) => cur.filter((x) => x !== n))}
                        onEdit={(n, next) => setNotes((cur) => cur.map((x) => (x === n ? next : x)))}
                      />
                    )}
                  </View>
                </View>
              )}
            </Held>
          </Collapse>
        </View>
      );
    });

  const muted = { color: c.foregroundMuted, fontSize: 12, fontFamily: SANS } as const;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: "transparent" }} contentContainerStyle={{ padding: pad, gap: 18, paddingBottom: 40 }}>
      {/* Header */}
      <View style={{ gap: 8 }}>
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 16, fontWeight: "600", letterSpacing: -0.3, fontFamily: SANS }}>
          {ws.title?.trim() || ws.name}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {data?.branch ? <Chip c={c} icon="GitBranch" label={data.branch} /> : null}
          {data && (data.ahead || data.behind) ? <Chip c={c} icon="ArrowUpDown" label={`↑${data.ahead} ↓${data.behind}`} /> : null}
          {data ? <DiffStat c={c} add={data.additions} del={data.deletions} /> : null}
          <View style={{ flex: 1 }} />
          <IconButton c={c} icon="RefreshCw" label={t("Refresh")} size={26} onPress={() => void summary.refetch()} />
        </View>
      </View>

      {/* Actions: review, then ship; Rewind stands apart. */}
      <View style={{ gap: 10 }}>
        <Label c={c}>{t("Actions")}</Label>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 20, rowGap: 12 }}>
          <ActionGroup c={c} title={t("Review")}>
            <Chip c={c} icon="ShieldCheck" label={t("Critic")} busy={busyAction === "critic"} disabled={!!busyAction} onPress={() => void guarded("critic", () => critic(1))} />
            <Chip
              c={c}
              icon="Crosshair"
              label={t("Cross-examine")}
              busy={busyAction === "cross"}
              disabled={!!busyAction}
              onPress={() => void guarded("cross", () => critic(2))}
              accessibilityLabel={t("Two critics from different vendors")}
            />
          </ActionGroup>
          <ActionGroup c={c} title={t("Ship")}>
            <Chip
              c={c}
              icon="FlaskConical"
              label={t("Verify")}
              busy={busyAction === "verify"}
              disabled={!!busyAction || checking || (!lead && !data?.check)}
              onPress={() => void guarded("verify", verify)}
              accessibilityLabel={data?.check ? t("Verify: run {command} here; only a failure goes to the agent", { command: data.check }) : t("Verify")}
            />
            <Chip
              c={c}
              icon="GitCommitHorizontal"
              label={t("Commit")}
              busy={busyAction === "commit"}
              disabled={!!busyAction || (!lead && commitWith === "lead") || clean}
              onPress={() => void guarded("commit", commit)}
              accessibilityLabel={clean ? t("Commit: nothing to commit") : t("Commit")}
            />
            <Chip
              c={c}
              icon="GitPullRequest"
              label={t("Open PR")}
              busy={busyAction === "pr"}
              disabled={!!busyAction || !lead || nothingToShip}
              onPress={() =>
                void guarded("pr", () =>
                  send(
                    data?.fullCheck
                      ? `Run the full check \`${data.fullCheck}\` first and fix what fails. Then push the branch and open a PR saying what changed, why, and how it was tested.`
                      : "Push the branch and open a PR saying what changed, why, and how it was tested.",
                    t("Sent"),
                  ),
                )
              }
              accessibilityLabel={nothingToShip ? t("Open PR: nothing to push") : t("Open PR")}
            />
          </ActionGroup>
        </View>
        {data?.check ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
            <Icon name="FlaskConical" size={12} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>{t("Check")}</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }} accessibilityLabel={t("Check: {command}", { command: data.check })}>
              {data.check}
            </Text>
            {/* Verify's quieter sibling: the same run without involving the agent. */}
            <TextAction
              c={c}
              label={t("Check only")}
              busy={checking && busyAction !== "verify"}
              disabled={checking}
              onPress={() => void runLocally()}
              accessibilityLabel={t("Run {command} here, without an agent", { command: data.check })}
            />
          </View>
        ) : null}
        {canConfigure ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }}>
            <Icon name="FileCog" size={12} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
              {t("No .faro/config.json yet")}
            </Text>
            <TextAction
              c={c}
              label={t("Configure repo")}
              busy={busyAction === "configure"}
              disabled={!!busyAction}
              onPress={() => void guarded("configure", configure)}
              accessibilityLabel={
                repo.data?.check
                  ? t("Write .faro/config.json with the check {command} and trust it", { command: repo.data.check })
                  : t("Write a starting .faro/config.json and trust it")
              }
            />
          </View>
        ) : null}
        {checkRun ? (
          <Notice
            c={c}
            tone={checkRun.ok ? c.statusSuccess : c.statusDanger}
            icon={checkRun.ok ? "CircleCheck" : "CircleX"}
            title={
              checkRun.command === null
                ? t("No check found")
                : checkRun.ok
                  ? t("Passed in {s} s", { s: Math.max(1, Math.round(checkRun.ms / 1000)) })
                  : checkRun.timedOut
                    ? t("Timed out after 5 min")
                    : t("Failed")
            }
            trailing={
              <>
                <TextAction c={c} label={showOutput ? t("Hide output") : t("Output")} onPress={() => setShowOutput((v) => !v)} />
                <IconButton
                  c={c}
                  icon={outputCopied ? "Check" : "Copy"}
                  tone={outputCopied ? c.statusSuccess : undefined}
                  label={outputCopied ? t("Copied") : t("Copy output")}
                  size={22}
                  onPress={() =>
                    void copy(checkRun.output).then((ok) => {
                      if (ok) flashOutput();
                    })
                  }
                />
                <IconButton c={c} icon="X" label={t("Dismiss")} size={22} onPress={() => setCheckRun(null)} />
              </>
            }
          >
            <Fold open={showOutput} gap={8}>
              <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled>
                <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                  {checkRun.output}
                </Text>
              </ScrollView>
            </Fold>
            {!checkRun.ok && checkRun.command && lead ? (
              <View style={{ flexDirection: "row" }}>
                <Chip
                  c={c}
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
          </Notice>
        ) : null}
        {checkpointAt && !leadRunning ? (
          <View style={{ gap: 10 }}>
            <View style={{ height: 1, backgroundColor: hairline(c) }} />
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
                  <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
                    {turnCount === 1 ? t("Undoes 1 file") : t("Undoes {n} files", { n: turnCount })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {cwd ? <HandoverRow c={c} cwd={cwd} leadId={lead?.id ?? null} editor={editor} file={openFile?.path ?? null} leadRunning={leadRunning} /> : null}

      {data?.untrusted?.detected && data.untrusted.check ? (
        // A check Faro found in the repo's build files: agents hear about it either way, but the
        // daemon runs a cloned repo's own code only once you said so.
        <Notice c={c} tone={c.statusWarning} icon="ShieldQuestion" title={t("Let Faro run this repo's check?")}>
          <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
            {t("Faro found it in {source}. With your OK it runs it on its own: on subagent results, Auto-Run, Arena and Schedules. Run check and Verify work either way.", { source: data.untrusted.detected })}
          </Text>
          <Text selectable style={{ color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
            {data.untrusted.check}
          </Text>
          <View style={{ flexDirection: "row" }}>
            <Chip
              c={c}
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
          <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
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
            <Text selectable style={{ color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {[
                data.untrusted.check ?? "",
                data.untrusted.fullCheck ? t("Before a PR: {command}", { command: data.untrusted.fullCheck }) : "",
                ...(data.untrusted.commands ?? []),
              ]
                .filter(Boolean)
                .join("\n")}
            </Text>
          ) : null}
          {data.untrusted.tooBig?.length ? (
            <Text style={{ color: c.statusDanger, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>
              {t("{files} is over 64 KB: Faro ignores it until it's shorter.", { files: data.untrusted.tooBig.join(", ") })}
            </Text>
          ) : null}
          {/* What Trust would trust, word for word: the same files its hash covers. */}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: inspect }}
            onPress={() => setInspect((v) => !v)}
            style={(st) => [{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              alignSelf: "flex-start",
              paddingVertical: 2,
              opacity: (st as Hover).hovered ? 0.7 : 1,
              transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
            } as ViewStyle, press]}
          >
            <Chevron open={inspect} color={c.accent} size={13} from={-90} to={0} />
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{inspect ? t("Hide files") : t("Inspect files")}</Text>
          </Pressable>
          <Fold open={inspect} gap={8}>
            {repo.isLoading ? (
              <Loading c={c} />
            ) : !repo.data?.files.length ? (
              <Text style={muted}>{t("No files to show.")}</Text>
            ) : (
              repo.data.files.map((f) => (
                <View key={f.path} style={{ gap: 4 }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", fontFamily: MONO }}>{f.path}</Text>
                  <ScrollView style={{ maxHeight: 220, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.05) }} contentContainerStyle={{ padding: 8 }} nestedScrollEnabled>
                    <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                      {f.text}
                      {f.cut ? `\n… ${t("(cut)")}` : ""}
                    </Text>
                  </ScrollView>
                </View>
              ))
            )}
          </Fold>
          <View style={{ flexDirection: "row" }}>
            <Chip
              c={c}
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
          </View>
        </Notice>
      ) : null}

      {driftNote ? (
        <Notice c={c} tone={c.statusWarning} icon="TriangleAlert" title={t("Scope drift?")}>
          <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: SANS }}>{driftNote}</Text>
          {lead ? (
            <View style={{ flexDirection: "row" }}>
              <Chip
                c={c}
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
            </View>
          ) : null}
        </Notice>
      ) : null}

      {cwd ? <WorktreeCard c={c} cwd={cwd} hostId={host.id} /> : null}
      {cwd && data?.isRepo ? <PrSection c={c} cwd={cwd} hostId={host.id} leadId={lead?.id ?? null} ahead={data.ahead ?? 0} editor={editor} /> : null}
      {cwd && data?.isRepo ? <AutoRunSection c={c} cwd={cwd} hostId={host.id} workspaceId={workspaceId} /> : null}

      {/* Agents */}
      <View style={{ gap: 4 }}>
        <Label c={c} count={agents.length}>
          {t("Agents")}
        </Label>
        {agents.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 2 }}>
            <Text style={[muted, { flex: 1 }]}>{t("No agents here yet.")}</Text>
            <Chip
              c={c}
              icon="Plus"
              label={t("Start agent here")}
              busy={busyAction === "start"}
              disabled={!!busyAction}
              onPress={() => void guarded("start", startAgent)}
              accessibilityLabel={t("Start an agent in this workspace with your default profile")}
            />
          </View>
        ) : (
          agents.map((ref) => (
            <AgentLine key={ref.key} agentRef={ref} c={c} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
          ))
        )}
      </View>

      {cwd ? <ClaimsSection c={c} cwd={cwd} hostId={host.id} busy={busy} /> : null}

      {/* Changes: on the branch, or since the lead's last turn began. */}
      <View style={{ gap: 4 }}>
        <Label
          c={c}
          count={turnView ? turnCount : data?.files.length}
          trailing={
            hasCheckpoint && data?.isRepo ? (
              <Segmented
                c={c}
                stretch={false}
                label={t("Which changes")}
                value={turnView ? "turn" : "branch"}
                onChange={(k) => {
                  setView(k);
                  setAllFiles(false);
                }}
                options={[
                  { key: "branch", label: t("Branch") },
                  { key: "turn", label: t("Last turn") },
                ]}
              />
            ) : undefined
          }
        >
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
              setNotes([]);
            })
          }
        />
        {turnView ? (
          turn.isLoading ? (
            <Loading c={c} />
          ) : !turn.data?.base ? (
            <Text style={muted}>{t("No checkpoint for the last turn yet.")}</Text>
          ) : files.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
              <Text style={muted}>{t("Nothing changed since the last turn began.")}</Text>
            </View>
          ) : (
            <>
              {fileRows(files, "turn")}
              {moreFiles.length ? (
                <Fold open={allFiles} gap={4}>
                  {fileRows(moreFiles, "turn")}
                </Fold>
              ) : null}
            </>
          )
        ) : summary.isLoading ? (
          <Loading c={c} />
        ) : !data?.isRepo ? (
          <Text style={muted}>{t("Not a git repo.")}</Text>
        ) : files.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
            <Text style={muted}>{t("Clean.")}</Text>
          </View>
        ) : (
          <>
            {fileRows(files, "branch")}
            {moreFiles.length ? (
              <Fold open={allFiles} gap={4}>
                {fileRows(moreFiles, "branch")}
              </Fold>
            ) : null}
          </>
        )}
        {listed.length > FILES_SHOWN ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: allFiles }} onPress={() => setAllFiles((v) => !v)} style={{ paddingLeft: 8, paddingVertical: 4 }}>
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{allFiles ? t("Show fewer") : t("Show all ({n})", { n: listed.length })}</Text>
          </Pressable>
        ) : null}
        {turnView && turn.data?.base ? (
          <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 15, paddingHorizontal: 8, paddingTop: 4, fontFamily: SANS }}>
            {t("Since the last turn began ({age}): what Rewind would undo. New untracked files aren't listed; Rewind leaves them.", { age: when(turn.data.at) })}
          </Text>
        ) : null}
      </View>

      {/* Commits: tap one to copy its hash. */}
      {data?.commits.length ? (
        <View style={{ gap: 4 }}>
          <Label c={c}>{t("Commits")}</Label>
          {data.commits.map((commit) => (
            <CommitRow key={commit.hash} c={c} commit={commit} onCopy={copy} />
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}
