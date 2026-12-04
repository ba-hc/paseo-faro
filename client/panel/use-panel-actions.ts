import { usePaseo, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  LABEL_ROLE,
  ROLE_CRITIC,
  ROUTE_META,
  configureRepo,
  fileDiff,
  guardAction,
  listProfiles,
  quickCommit,
  restartAgent,
  routeTask,
  runCheck,
  trustProject,
  turnFileDiff,
  verifyWorkspace,
} from "../../shared/contracts";
import { undoText, type ChangeHunk } from "../../shared/hunks";
import { reviewMark, reviewSinceDiff } from "../../shared/review-contracts";
import { vendorOf } from "../../shared/router";
import { shipEvidence } from "../../shared/ship-contracts";
import { useT } from "../i18n";
import { editorUrl, type ReviewNote } from "../logic";
import type { MoreGroup } from "../more";
import { withEvidence } from "../ship";
import { ago, folderName, modelLabel, type Colors } from "../tokens";
import { openExternal } from "../web";
import { copyText } from "../workbench";
import { EDITOR_NAME, criticBrief, errText, type ChangeView } from "./types";
import type { usePanelQueries } from "./use-panel-queries";

export function usePanelActions(
  q: ReturnType<typeof usePanelQueries>,
  { theme, workspaceId, navigation, host }: Pick<PluginWorkspacePanelProps, "theme" | "workspaceId" | "navigation" | "host">,
  trustVerified: boolean,
) {
  const c: Colors = theme.colors;
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const check = useRpc(runCheck);
  const askShip = useRpc(shipEvidence);
  const fetchProfiles = useRpc(listProfiles);
  const fetchRoute = useRpc(routeTask);
  const verifyHere = useRpc(verifyWorkspace);
  const commitFast = useRpc(quickCommit);
  const setTrust = useRpc(trustProject);
  const guardAct = useRpc(guardAction);
  const writeConfig = useRpc(configureRepo);
  const readTurnDiff = useRpc(turnFileDiff);
  const readDiff = useRpc(fileDiff);
  const sinceDiffRpc = useRpc(reviewSinceDiff);
  const markRpc = useRpc(reviewMark);
  const restartLead = useRpc(restartAgent);

  const when = (iso: string | null | undefined) => t(ago(iso));

  const guarded = async (key: string, job: () => Promise<unknown>) => {
    if (q.busyAction) return;
    q.setBusyAction(key);
    try {
      await job();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      q.setBusyAction(null);
    }
  };

  /** True once the lead has the message; false when there's no lead or the send failed (already toasted). */
  const send = async (text: string, done: string): Promise<boolean> => {
    if (!q.lead) {
      toast.error(t("No main agent here"));
      return false;
    }
    try {
      await paseo.agents.ref(q.lead).send(text, { activeTurnBehavior: "steer" });
      toast.show(done);
      return true;
    } catch (e) {
      toast.error(errText(e));
      return false;
    }
  };

  const copy = async (text: string): Promise<boolean> => {
    if (await copyText(text)) return true;
    toast.error(t("Couldn't copy on this device"));
    return false;
  };

  const critic = async (count: 1 | 2) => {
    try {
      type Pickable = { name: string; config: { provider: string; thinkingOptionId?: string }; metadata: Record<string, string> };
      let picked: Pickable[] = [];
      try {
        const route = await fetchRoute({ kind: "review", avoidVendors: q.leadProvider ? [vendorOf(q.leadProvider, q.leadModel ?? null)] : [], count });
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
      const name = q.ws?.title ?? q.ws?.name ?? "workspace";
      const brief = criticBrief(q.data ?? null);
      for (const p of picked) {
        await paseo.workspaces.ref(workspaceId).agents.create({
          config: p.config,
          title: `${count === 2 ? "Cross-exam" : "Critic"} · ${p.name} · ${name}`.slice(0, 70),
          ...(q.lead ? { parent: q.lead.id } : {}),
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

  const runLocally = async () => {
    if (q.checking) return;
    q.setChecking(true);
    try {
      const result = await check({ cwd: q.cwd });
      q.setCheckRun({ ...result, at: new Date().toISOString() });
      if (result.ok) toast.show(t("Check passed in {s} s", { s: Math.max(1, Math.round(result.ms / 1000)) }));
    } catch (e) {
      toast.error(errText(e));
    } finally {
      q.setChecking(false);
    }
  };

  const verify = async () => {
    try {
      q.setChecking(true);
      const result = await verifyHere({ cwd: q.cwd, agentId: q.lead?.id ?? null });
      if (result.command) q.setCheckRun({ ...result, at: new Date().toISOString() });
      toast.show(result.message);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      q.setChecking(false);
    }
  };

  const rewind = async () => {
    if (!q.lead) return;
    if (!q.rewindArm.armed) {
      q.rewindArm.arm();
      return;
    }
    q.rewindArm.disarm();
    try {
      const result = await guardAct({ agentId: q.lead.id, action: "rewind" });
      if (result.ok) toast.show(result.message);
      else toast.error(result.message);
      void q.summary.refetch();
      void q.turn.refetch();
    } catch (e) {
      toast.error(errText(e));
    }
  };

  const toggleDiff = async (path: string, from: ChangeView) => {
    if (q.openFile?.path === path && q.openFile.view === from) {
      q.setOpenFile(null);
      return;
    }
    q.setOpenFile({ path, view: from, diff: null, cut: false });
    try {
      const { diff, cut } =
        from === "turn" && q.lead ? await readTurnDiff({ cwd: q.cwd, agentId: q.lead.id, path }) : from === "since" ? await sinceDiffRpc({ cwd: q.cwd, path }) : await readDiff({ cwd: q.cwd, path });
      q.setOpenFile((cur) => (cur?.path === path && cur.view === from ? { path, view: from, diff, cut } : cur));
      void markRpc({ cwd: q.cwd, path, what: "open" })
        .then(() => q.marksQ.refetch())
        .catch(() => undefined);
    } catch (e) {
      q.setOpenFile((cur) => (cur?.path === path && cur.view === from ? null : cur));
      toast.error(errText(e));
    }
  };

  const commit = async () => {
    const ask = "Review the diff and commit with a conventional message. Don't push.";
    if (q.commitWith === "lead") return send(ask, t("Sent"));
    try {
      const result = await commitFast({ workspaceId, cwd: q.cwd, parentAgentId: q.lead?.id ?? null });
      if (result.noModel && q.lead) await send(ask, t("No fast model free: sent to the main agent"));
      else if (result.noModel) toast.error(`${result.message} ${t("Turn Commit to the main agent in Settings.")}`);
      else toast.show(result.message);
    } catch (e) {
      toast.error(errText(e));
    }
  };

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

  const configure = async () => {
    try {
      const r = await writeConfig({ cwd: q.cwd });
      toast.show(r.trusted.length ? t("Wrote {path} and trusted it", { path: r.path }) : t("Wrote {path}, but it changed before Faro could trust it", { path: r.path }));
      await Promise.all([q.summary.refetch(), q.repo.refetch()]);
    } catch (e) {
      toast.error(errText(e));
    }
  };

  const setViewed = async (path: string, viewed: boolean) => {
    const seq = (q.markSeq.current.get(path) ?? 0) + 1;
    q.markSeq.current.set(path, seq);
    q.setMarkDraft((cur) => ({ ...cur, [path]: { viewed, changed: false, opened: q.marks[path]?.opened ?? false } }));
    try {
      await markRpc({ cwd: q.cwd, path, what: viewed ? "view" : "unview" });
      await q.marksQ.refetch();
    } catch (e) {
      toast.error(errText(e));
    } finally {
      if (q.markSeq.current.get(path) !== seq) return;
      q.setMarkDraft((cur) => {
        const next = { ...cur };
        delete next[path];
        return next;
      });
    }
  };

  const keepHunk = (h: ChangeHunk, path: string) => {
    q.setNotes((cur) => cur.filter((n) => !(n.path === path && n.note === undoText(h.first))));
    q.setDecisions((cur) => ({ ...cur, [h.key]: "keep" }));
  };

  /** Takes a hunk's "keep" back: the hunk is undecided again. */
  const unkeepHunk = (h: ChangeHunk) =>
    q.setDecisions((cur) => {
      if (cur[h.key] !== "keep") return cur;
      const next = { ...cur };
      delete next[h.key];
      return next;
    });

  const undoHunk = (note: ReviewNote, h: ChangeHunk) =>
    q.setNotes((cur) => (cur.some((n) => n.path === note.path && n.note === note.note) ? cur : [...cur, { ...note, hk: h.key } as never].slice(0, 50)));

  const openPr = () =>
    void guarded("pr", async () =>
      send(
        await withEvidence(
          askShip,
          q.cwd,
          q.lead?.id,
          q.data?.fullCheck
            ? `Run the full check \`${q.data.fullCheck}\` first and fix what fails. Then push the branch and open a PR saying what changed, why, and how it was tested.`
            : "Push the branch and open a PR saying what changed, why, and how it was tested.",
        ),
        t("Sent"),
      ),
    );

  const restartFresh = async () => {
    if (!q.lead) return;
    const r = await restartLead({ agentId: q.lead.id });
    toast.show(r.message);
  };

  const clean = !!q.data?.isRepo && q.data.files.length === 0;
  const nothingToShip = clean && (q.data?.ahead ?? 0) === 0;
  const canVerify = !q.busyAction && !q.checking && (!!q.lead || !!q.data?.check);
  const editorLink = q.cwd ? editorUrl(q.editor, q.cwd) : null;
  const pinned = !!q.ws?.pinnedAt;
  const turnAgo = q.checkpointAt ? when(q.checkpointAt) : null;

  const summaryText = () =>
    [
      q.ws?.title || q.ws?.name || folderName(q.cwd),
      q.data?.branch ? `${t("Branch")}: ${q.data.branch}${q.data.ahead ? ` (↑${q.data.ahead})` : ""}` : null,
      q.data?.files.length ? `${t("Changes")}: ${q.data.files.length} · +${q.data.additions} −${q.data.deletions}` : null,
      q.leadProvider ? `${t("Model")}: ${modelLabel(q.leadProvider, q.leadModel)}` : null,
      `${t("Checked")}: ${trustVerified ? t("Verified") : t("Not verified")}`,
    ]
      .filter(Boolean)
      .join("\n");

  const moreGroups: MoreGroup[] = [
    {
      key: "review",
      title: t("Review"),
      items: [
        { key: "critic", icon: "ScanSearch", label: t("Critic"), disabled: !!q.busyAction, onPress: () => void guarded("critic", () => critic(1)) },
        { key: "cross", icon: "MessagesSquare", label: t("Cross-examine"), disabled: !!q.busyAction, onPress: () => void guarded("cross", () => critic(2)) },
        q.data?.isRepo ? { key: "notes", icon: "NotebookPen", label: t("Notes on lines"), note: q.notes.length ? String(q.notes.length) : null, onPress: () => q.setTab("changes") } : null,
        { key: "verify", icon: "FlaskConical", label: t("Verify"), disabled: !canVerify, onPress: () => void guarded("verify", verify) },
      ],
    },
    {
      key: "ship",
      title: t("Ship"),
      items: [
        q.data?.isRepo ? { key: "commit", icon: "GitCommitHorizontal", label: t("Commit"), disabled: !!q.busyAction || !q.data.files.length, onPress: () => void guarded("commit", commit) } : null,
        q.data?.isRepo && q.lead ? { key: "pr", icon: "GitPullRequest", label: t("Open a pull request"), note: q.data.fullCheck ? t("full check first") : null, disabled: !!q.busyAction || nothingToShip, onPress: openPr } : null,
      ],
    },
    {
      key: "thread",
      title: t("Thread"),
      items: [
        q.data?.isRepo && q.lead ? { key: "rewind", icon: "RotateCcw", label: t("Rewind files"), note: turnAgo, disabled: !q.checkpointAt, onPress: () => { q.setView("turn"); q.setTab("changes"); } } : null,
        q.data?.isRepo && q.lead ? { key: "turns", icon: "History", label: q.extra === "turns" ? t("Hide the last turns") : t("Last turns"), onPress: () => q.setExtra((x) => (x === "turns" ? null : "turns")) } : null,
        editorLink ? { key: "editor", icon: "Code", label: t("Open in editor"), note: EDITOR_NAME[q.editor] ?? q.editor, onPress: () => void openExternal(editorLink).catch((e: unknown) => toast.error(errText(e))) } : null,
        q.lead && q.cwd ? { key: "handover", icon: "Hand", label: t("Hand back to agent"), disabled: q.leadRunning, onPress: () => q.setExtra((x) => (x === "handover" ? null : "handover")) } : null,
        q.lead ? { key: "approve", icon: "ShieldCheck", label: t("Approve for me"), note: q.approvals.on ? t("On") : null, onPress: () => q.setExtra((x) => (x === "approve" ? null : "approve")) } : null,
        q.lead ? { key: "restart", icon: "RefreshCw", label: t("Restart fresh"), disabled: q.leadRunning || !!q.busyAction, onPress: () => void guarded("restart", restartFresh) } : null,
        q.data?.isRepo ? { key: "configure", icon: "FileCog", label: t("Configure repo"), disabled: !!q.busyAction, onPress: () => void guarded("configure", configure) } : null,
        { key: "copy", icon: "Copy", label: t("Copy summary"), onPress: () => void copy(summaryText()).then((ok) => ok && toast.show(t("Copied"))) },
      ],
    },
    {
      key: "row",
      items: [
        { key: "pin", icon: pinned ? "PinOff" : "Pin", label: pinned ? t("Unpin") : t("Pin"), onPress: () => void paseo.workspaces.ref(workspaceId).setPinned(!pinned).catch((e: unknown) => toast.error(errText(e))) },
        {
          key: "archive",
          icon: "Archive",
          label: q.archiveArm.armed ? t("Tap again to archive") : t("Archive"),
          tone: q.archiveArm.armed ? c.statusDanger : undefined,
          onPress: () => {
            if (!q.archiveArm.armed) {
              q.archiveArm.arm();
              return true;
            }
            q.archiveArm.disarm();
            void paseo.workspaces.ref(workspaceId).archive().then(() => toast.show(t("Archived"))).catch((e: unknown) => toast.error(errText(e)));
          },
        },
      ],
    },
  ];

  const trustDetected = () =>
    void guarded("trust", async () => {
      const command = q.data?.untrusted?.check ?? "";
      try {
        await setTrust({ cwd: q.cwd, trust: true, check: command });
        toast.show(t("Faro can run {command} here.", { command }));
        await q.summary.refetch();
      } catch (e) {
        toast.error(errText(e));
        void q.summary.refetch();
      }
    });

  const trustFiles = () =>
    void guarded("trust", async () => {
      try {
        const hash = q.repo.data?.hash ?? (await q.repo.refetch()).data?.hash ?? undefined;
        const r = await setTrust({ cwd: q.cwd, trust: true, ...(hash ? { hash } : {}) });
        toast.show(r.files.length ? t("Trusted {files}", { files: r.files.join(", ") }) : t("Nothing to trust"));
        q.setInspect(false);
        await Promise.all([q.summary.refetch(), q.repo.refetch()]);
      } catch (e) {
        toast.error(errText(e));
        void q.repo.refetch();
      }
    });

  return { when, guarded, send, copy, runLocally, verify, rewind, toggleDiff, commit, startAgent, configure, setViewed, keepHunk, unkeepHunk, undoHunk, openPr, restartFresh, moreGroups, trustDetected, trustFiles, canVerify, toast };
}
