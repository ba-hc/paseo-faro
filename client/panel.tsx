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
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { CHECKPOINT_META, LABEL_ROLE, ROLE_CRITIC, ROUTE_META, faroSettings, fileDiff, gitSummary, guardAction, listProfiles, quickCommit, routeTask, runCheck, trustProject, verifyWorkspace } from "../shared/contracts";
import { failureExcerpt } from "../shared/clean";
import { vendorOf } from "../shared/router";
import { MONO, R, T, agentBucket, ago, alpha, bucketTone, modelLabel, type Colors, type Hover } from "./tokens";
import { shareNavigation } from "./nav";
import { Chip, DiffStat, Dot, IconButton, Label, Loading, Mark, useArm } from "./ui";
import { AutoRunSection, ClaimsSection, HandoverRow, PrSection, ReviewBar, ReviewDiff, WorktreeCard, reviewMessage } from "./workbench";
import type { ReviewNote } from "./logic";
import { readDraft, writeDraft } from "./draft";

/** How many changed files show before "Show all". */
const FILES_SHOWN = 40;

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "muted"> = { A: "success", D: "danger", M: "warning", R: "warning" };

function AgentLine({ agentRef, c, onOpen }: { agentRef: AgentRef; c: Colors; onOpen: (id: string, host: string) => void }) {
  const agent = useAgent(agentRef);
  if (!agent) return null;
  const bucket = agentBucket(agent);
  const tone = bucketTone(bucket, c, agent.status === "error");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${agent.title ?? "agent"}`}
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
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500" }}>
          {agent.title?.trim() || "Untitled"}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
          {`${modelLabel(agent.provider, agent.model)}  ·  ${tone.label.toLowerCase()}  ·  ${ago(agent.lastActivityAt)}`}
        </Text>
      </View>
      <Dot color={bucket === "rest" ? c.border : tone.color} live={bucket === "running"} size={6} />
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

export function OverviewPanel({ theme, workspaceId, navigation, host }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  useEffect(() => shareNavigation(navigation, host.id), [navigation, host.id]);
  const paseo = usePaseo();
  const check = useRpc(runCheck);
  /** The action in flight, so a double click can't start it twice. */
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [allFiles, setAllFiles] = useState(false);
  const [checkRun, setCheckRun] = useState<{ ok: boolean; command: string | null; output: string; ms: number; timedOut: boolean } | null>(null);
  const [showOutput, setShowOutput] = useState(false);
  const toast = useToast();
  const ws = useWorkspace(workspaceId);
  const git = useRpc(gitSummary);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const verifyHere = useRpc(verifyWorkspace);
  const commitFast = useRpc(quickCommit);
  const setTrust = useRpc(trustProject);
  const guardAct = useRpc(guardAction);
  /** Rewind resets tracked files to before the lead's last turn, so it takes a second tap (5 s). */
  const rewindArm = useArm();
  const readDiff = useRpc(fileDiff);
  /** The file whose diff is open under its row, read with git on the daemon: no model, no tokens. */
  const [openFile, setOpenFile] = useState<{ path: string; diff: string | null; cut: boolean } | null>(null);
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

  const summary = useQuery({
    queryKey: ["faro-git", host.id, cwd],
    queryFn: () => git({ cwd }),
    enabled: !!cwd,
    refetchInterval: busy ? 6_000 : 30_000,
  });
  const diffKey = `${ws?.diffStat?.additions ?? 0}:${ws?.diffStat?.deletions ?? 0}`;
  const seenDiff = useRef(diffKey);
  useEffect(() => {
    // Refresh when Paseo reports a different diff for this workspace. The query already fetches
    // on the first render, so that one is skipped.
    if (seenDiff.current === diffKey) return;
    seenDiff.current = diffKey;
    if (cwd) void summary.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffKey]);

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
      toast.error("No main agent here");
      return;
    }
    try {
      await paseo.agents.ref(lead).send(text, { activeTurnBehavior: "steer" });
      toast.show(done);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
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
        if (!first) throw new Error("No agent profiles.");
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
      toast.show(picked.length === 2 ? `${picked[0]!.name} vs ${picked[1]!.name}` : count === 2 ? "One vendor only: one critic" : "Critic started");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  /** The project's check on the daemon: no model, no tokens. A failure can go to the agent. */
  // Tracked on its own: a check can take minutes, and the agent actions stay usable meanwhile.
  const runLocally = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const result = await check({ cwd });
      setCheckRun(result);
      setShowOutput(!result.ok);
      if (result.ok) toast.show(`Check passed in ${Math.max(1, Math.round(result.ms / 1000))} s`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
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
      toast.error(e instanceof Error ? e.message : String(e));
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
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  /** Opens a file's diff under its row, or closes it. */
  const toggleDiff = async (path: string) => {
    if (openFile?.path === path) {
      setOpenFile(null);
      return;
    }
    setOpenFile({ path, diff: null, cut: false });
    try {
      const { diff, cut } = await readDiff({ cwd, path });
      setOpenFile((cur) => (cur?.path === path ? { path, diff, cut } : cur));
    } catch (e) {
      setOpenFile(null);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  /** Commit in a short-lived fast agent that only sees the diff; the main agent when set so. */
  const commit = async () => {
    const ask = "Review the diff and commit with a conventional message. Don't push.";
    if (commitWith === "lead") return send(ask, "Sent");
    try {
      const result = await commitFast({ workspaceId, cwd, parentAgentId: lead?.id ?? null });
      // Only a missing fast model hands the commit to the main agent; a git or permission error is
      // reported as it is, since the main agent would hit the same wall.
      if (result.noModel && lead) await send(ask, "No fast model free: sent to the main agent");
      else if (result.noModel) toast.error(`${result.message} Turn Commit to the main agent in Settings.`);
      else toast.show(result.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const data = summary.data;
  const files = useMemo(() => (allFiles ? data?.files ?? [] : data?.files.slice(0, FILES_SHOWN) ?? []), [data, allFiles]);
  // Nothing to commit, and nothing to push either: Commit and Open PR have nothing to work on.
  const clean = !!data?.isRepo && data.files.length === 0;
  const nothingToShip = clean && (data?.ahead ?? 0) === 0;
  // Out-of-scope signals: secrets, a lockfile on its own, files the plan never names, or a
  // "quick" task that touched many files.
  const drift = data?.drift ?? null;
  const sprawl = leadKind === "quick" && (data?.files.length ?? 0) > QUICK_MAX_FILES;
  const driftFiles = [...(drift?.sensitive ?? []), ...(drift?.unplanned ?? [])];
  const driftNote = [
    drift?.sensitive.length ? `Sensitive: ${drift.sensitive.slice(0, 4).join(", ")}${drift.sensitive.length > 4 ? "…" : ""}.` : "",
    drift?.unplanned.length ? `${drift.unplanned.length} files not in .faro/plan.md.` : "",
    sprawl ? `A quick task changed ${data?.files.length} files.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const pad = 14;

  if (!ws) {
    return (
      <View style={{ flex: 1, backgroundColor: "transparent", alignItems: "center", justifyContent: "center" }}>
        <Loading c={c} />
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: "transparent" }} contentContainerStyle={{ padding: pad, gap: 18, paddingBottom: 40 }}>
      {/* Header */}
      <View style={{ gap: 8 }}>
        <Text numberOfLines={2} style={{ color: c.foreground, fontSize: 16, fontWeight: "600", letterSpacing: -0.3 }}>
          {ws.title?.trim() || ws.name}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {data?.branch ? <Chip c={c} icon="GitBranch" label={data.branch} /> : null}
          {data && (data.ahead || data.behind) ? <Chip c={c} icon="ArrowUpDown" label={`↑${data.ahead} ↓${data.behind}`} /> : null}
          {data ? <DiffStat c={c} add={data.additions} del={data.deletions} /> : null}
          <View style={{ flex: 1 }} />
          <IconButton c={c} icon="RefreshCw" label="Refresh" size={26} onPress={() => void summary.refetch()} />
        </View>
      </View>

      {/* Quick actions */}
      <View style={{ gap: 8 }}>
        <Label c={c}>Actions</Label>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Chip c={c} icon="ShieldCheck" label="Critic" busy={busyAction === "critic"} disabled={!!busyAction} onPress={() => void guarded("critic", () => critic(1))} />
          <Chip
            c={c}
            icon="Crosshair"
            label="Cross-examine"
            busy={busyAction === "cross"}
            disabled={!!busyAction}
            onPress={() => void guarded("cross", () => critic(2))}
            accessibilityLabel="Two critics from different vendors"
          />
          {data?.check ? (
            <Chip
              c={c}
              icon="Play"
              label="Run check"
              busy={checking}
              disabled={checking}
              onPress={() => void runLocally()}
              accessibilityLabel={`Run ${data.check} here, without an agent`}
            />
          ) : null}
          <Chip
            c={c}
            icon="FlaskConical"
            label="Verify"
            busy={busyAction === "verify"}
            disabled={!!busyAction || checking || (!lead && !data?.check)}
            onPress={() => void guarded("verify", verify)}
            accessibilityLabel={data?.check ? `Verify: run ${data.check} here; only a failure goes to the agent` : "Verify"}
          />
          <Chip
            c={c}
            icon="GitCommitHorizontal"
            label="Commit"
            busy={busyAction === "commit"}
            disabled={!!busyAction || (!lead && commitWith === "lead") || clean}
            onPress={() => void guarded("commit", commit)}
            accessibilityLabel={clean ? "Commit: nothing to commit" : "Commit"}
          />
          <Chip
            c={c}
            icon="GitPullRequest"
            label="Open PR"
            busy={busyAction === "pr"}
            disabled={!!busyAction || !lead || nothingToShip}
            onPress={() =>
              void guarded("pr", () =>
                send(
                  data?.fullCheck
                    ? `Run the full check \`${data.fullCheck}\` first and fix what fails. Then push the branch and open a PR saying what changed, why, and how it was tested.`
                    : "Push the branch and open a PR saying what changed, why, and how it was tested.",
                  "Sent",
                ),
              )
            }
            accessibilityLabel={nothingToShip ? "Open PR: nothing to push" : "Open PR"}
          />
          {checkpointAt && !leadRunning ? (
            <Chip
              c={c}
              icon="Undo2"
              label={rewindArm.armed ? "Tap again to rewind" : "Rewind turn"}
              busy={busyAction === "rewind"}
              disabled={!!busyAction}
              onPress={() => void guarded("rewind", rewind)}
              accessibilityLabel={`Rewind to before the last turn (${ago(checkpointAt)}). What is there now is kept as a git stash.`}
            />
          ) : null}
        </View>
        {checkRun ? (
          <View style={{ gap: 6, padding: 10, borderRadius: R.control, backgroundColor: alpha(checkRun.ok ? c.statusSuccess : c.statusDanger, 0.1) }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name={checkRun.ok ? "CircleCheck" : "CircleX"} size={14} color={checkRun.ok ? c.statusSuccess : c.statusDanger} />
              <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>
                {checkRun.command === null
                  ? "No check found"
                  : checkRun.ok
                    ? `Passed in ${Math.max(1, Math.round(checkRun.ms / 1000))} s`
                    : checkRun.timedOut
                      ? "Timed out after 5 min"
                      : "Failed"}
              </Text>
              <Pressable accessibilityRole="button" onPress={() => setShowOutput((v) => !v)}>
                <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>{showOutput ? "Hide output" : "Output"}</Text>
              </Pressable>
              <IconButton c={c} icon="X" label="Dismiss" size={22} onPress={() => setCheckRun(null)} />
            </View>
            {showOutput ? (
              <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled>
                <Text selectable style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontFamily: MONO }}>
                  {checkRun.output}
                </Text>
              </ScrollView>
            ) : null}
            {!checkRun.ok && checkRun.command && lead ? (
              <View style={{ flexDirection: "row" }}>
                <Chip
                  c={c}
                  icon="Send"
                  label="Send failure to agent"
                  busy={busyAction === "failure"}
                  disabled={!!busyAction}
                  onPress={() =>
                    void guarded("failure", () =>
                      send(
                        `\`${checkRun.command}\` fails. Fix what your changes broke and run it again, quoting the output.\n\n\`\`\`text\n${failureExcerpt(checkRun.output, 2500)}\n\`\`\``,
                        "Sent to the agent",
                      ),
                    )
                  }
                />
              </View>
            ) : null}
          </View>
        ) : null}
        {data?.check ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2 }} accessibilityLabel={`Check: ${data.check}`}>
            <Icon name="FlaskConical" size={12} color={c.foregroundMuted} />
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5 }}>Check</Text>
            <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {data.check}
            </Text>
          </View>
        ) : null}
      </View>

      {cwd ? <HandoverRow c={c} cwd={cwd} leadId={lead?.id ?? null} editor={editor} file={openFile?.path ?? null} leadRunning={leadRunning} /> : null}

      {data?.untrusted ? (
        <View style={{ gap: 8, padding: 10, borderRadius: R.control, backgroundColor: alpha(c.statusWarning, 0.1) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="ShieldQuestion" size={14} color={c.statusWarning} />
            <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>Trust this repo's .faro files?</Text>
          </View>
          <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17 }}>
            {[
              data.untrusted.check ? "A check command (below) that agents would run. " : "",
              data.untrusted.rules ? `${data.untrusted.rules} rules for agents. ` : "",
              data.untrusted.snippets ? `${data.untrusted.snippets} snippets. ` : "",
            ]
              .filter(Boolean)
              .join("") || "Its .faro/config.json. "}
            Ignored until you trust them; any edit asks again.
          </Text>
          {data.untrusted.check ? (
            <Text selectable style={{ color: c.foreground, fontSize: 11.5, fontFamily: MONO }}>
              {data.untrusted.check}
              {data.untrusted.fullCheck ? `\nBefore a PR: ${data.untrusted.fullCheck}` : ""}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row" }}>
            <Chip
              c={c}
              icon="ShieldCheck"
              label="Trust"
              busy={busyAction === "trust"}
              disabled={!!busyAction}
              onPress={() =>
                void guarded("trust", async () => {
                  try {
                    const r = await setTrust({ cwd, trust: true });
                    toast.show(r.files.length ? `Trusted ${r.files.join(" and ")}` : "Nothing to trust");
                    await summary.refetch();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : String(e));
                  }
                })
              }
              accessibilityLabel="Trust this repo's .faro/check and .faro/config.json as they are now"
            />
          </View>
        </View>
      ) : null}

      {driftNote ? (
        <View style={{ gap: 8, padding: 10, borderRadius: R.control, backgroundColor: alpha(c.statusWarning, 0.1) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="TriangleAlert" size={14} color={c.statusWarning} />
            <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>Scope drift?</Text>
          </View>
          <Text style={{ color: c.foreground, fontSize: 12, lineHeight: 17 }}>{driftNote}</Text>
          {lead ? (
            <View style={{ flexDirection: "row" }}>
              <Chip
                c={c}
                icon="Undo2"
                label="Only what I asked"
                busy={busyAction === "scope"}
                disabled={!!busyAction}
                onPress={() =>
                  void guarded("scope", () =>
                    send(
                      `Stay within what I asked. Revert changes outside the task${driftFiles.length ? ` (${driftFiles.slice(0, 12).join(", ")})` : ""} unless they're needed for it, and say which you kept and why.`,
                      "Sent",
                    ),
                  )
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {cwd ? <WorktreeCard c={c} cwd={cwd} hostId={host.id} /> : null}
      {cwd && data?.isRepo ? <PrSection c={c} cwd={cwd} hostId={host.id} leadId={lead?.id ?? null} ahead={data.ahead ?? 0} /> : null}
      {cwd && data?.isRepo ? <AutoRunSection c={c} cwd={cwd} hostId={host.id} workspaceId={workspaceId} /> : null}

      {/* Agents */}
      <View style={{ gap: 4 }}>
        <Label c={c} count={agents.length}>
          Agents
        </Label>
        {agents.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>No agents.</Text>
        ) : (
          agents.map((ref) => (
            <AgentLine key={ref.key} agentRef={ref} c={c} onOpen={(agentId, serverId) => navigation?.openAgent({ agentId, serverId })} />
          ))
        )}
      </View>

      {cwd ? <ClaimsSection c={c} cwd={cwd} hostId={host.id} busy={busy} /> : null}

      {/* Changes */}
      <View style={{ gap: 4 }}>
        <Label c={c} count={data?.files.length}>
          Changes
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
                toast.error("No main agent here");
                return;
              }
              await send(reviewMessage(notes), `Review sent (${notes.length})`);
              setNotes([]);
            })
          }
        />
        {summary.isLoading ? (
          <Loading c={c} />
        ) : !data?.isRepo ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Not a git repo.</Text>
        ) : files.length === 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Clean.</Text>
          </View>
        ) : (
          files.map((f) => {
            const tone = STATUS_TONE[f.status] ?? "muted";
            const color = tone === "success" ? c.statusSuccess : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.foregroundMuted;
            const slash = f.path.lastIndexOf("/");
            const isOpen = openFile?.path === f.path;
            return (
              <View key={f.path}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isOpen }}
                  accessibilityLabel={`${isOpen ? "Hide" : "Show"} the diff of ${f.path}`}
                  onPress={() => void toggleDiff(f.path)}
                  style={(st) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingVertical: 4,
                    paddingHorizontal: 8,
                    borderRadius: R.control,
                    backgroundColor: isOpen || (st as Hover).hovered ? c.surface2 : "transparent",
                  })}
                >
                  {(st) => (
                    <>
                      <Text style={{ color, fontSize: 11, fontWeight: "700", width: 12, fontFamily: MONO }}>{f.status}</Text>
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontFamily: MONO }}>
                        <Text style={{ color: c.foregroundMuted }}>{slash >= 0 ? f.path.slice(0, slash + 1) : ""}</Text>
                        <Text style={{ color: c.foreground }}>{slash >= 0 ? f.path.slice(slash + 1) : f.path}</Text>
                      </Text>
                      {/* Asking the agent spends a turn, so it is its own small button, never the whole row. */}
                      {lead && ((st as Hover).hovered || isOpen) ? (
                        <IconButton
                          c={c}
                          icon="MessageCircleQuestion"
                          label={`Ask the agent about ${f.path}`}
                          size={22}
                          onPress={() =>
                            void guarded(`file:${f.path}`, () =>
                              send(`Explain the changes in \`${f.path}\` and review them: what changed, why, and anything risky.`, `Asked about ${f.path.slice(slash + 1)}`),
                            )
                          }
                        />
                      ) : null}
                      <DiffStat c={c} add={f.additions} del={f.deletions} size={11} />
                    </>
                  )}
                </Pressable>
                {isOpen ? (
                  <View style={{ marginLeft: 8, marginTop: 4, marginBottom: 6, padding: 8, borderRadius: R.control, backgroundColor: alpha(c.foreground, 0.04) }}>
                    {openFile.diff === null ? (
                      <Loading c={c} />
                    ) : (
                      // Tap a line to leave a note; the notes go to the agent together.
                      <ReviewDiff
                        c={c}
                        path={openFile.path}
                        diff={openFile.diff}
                        cut={openFile.cut}
                        notes={notes}
                        canReview={!!lead}
                        onAdd={(n) => setNotes((cur) => [...cur, n].slice(0, 50))}
                      />
                    )}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
        {data && data.files.length > FILES_SHOWN ? (
          <Pressable accessibilityRole="button" onPress={() => setAllFiles((v) => !v)} style={{ paddingLeft: 8, paddingVertical: 4 }}>
            <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: "600" }}>{allFiles ? "Show fewer" : `Show all (${data.files.length})`}</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Commits */}
      {data?.commits.length ? (
        <View style={{ gap: 4 }}>
          <Label c={c}>Commits</Label>
          {data.commits.map((commit) => (
            <View key={commit.hash} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, paddingHorizontal: 8 }}>
              <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>{commit.hash}</Text>
              <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12.5 }}>
                {commit.subject}
              </Text>
              <Text style={{ color: c.foregroundMuted, fontSize: T.micro }}>{commit.relative.replace(" ago", "")}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}
