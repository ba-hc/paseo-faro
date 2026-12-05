/**
 * Review: one workspace panel that closes the loop once an agent has finished. Five sections, each
 * hidden while it has nothing to show: what waits for your trust (a detected check or the repo's `.faro`
 * files, 2.0.3), the pull request on one line (with Fix, Merge and the two care
 * switches), what pstack's last Interrogate found, rules worth keeping (Loop 3: lessons two threads of this
 * project raised, added to `.faro/config.json` only when you press Add), and the changed files with line
 * comments that are sent together as one message ("the batch is the send"). Nothing polls but the PR
 * strip, once a minute; diffs are read only when a file is opened.
 */
import { openExternalUrl, useAgent, useAgents, usePaseo, useRpc, useTabState, useWorkspace, type AgentRef, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { z } from "zod";
import { memoryAcceptRule, memoryDismissSuggestion, memorySuggestions, type suggestionSchema } from "../shared/memory-contracts";
import { CREW_META, approveTrust, readTrust, routeTask } from "../shared/contracts";
import { interrogateRead, interrogateRun } from "../shared/pstack";
import { careAction, fixPr, mergePrHeld, prStrip } from "../shared/review-contracts";
import { fmtDate, getClient, isTopLevel, useEvery } from "./data";
import { currentLang, t } from "./i18n";
import { Btn, Card, Dot, Ico, Label, Row, T, alpha, hairline, ring, type C } from "./kit";
import { byLast } from "./live";
import { Changes, useCall } from "./review-changes";
import { routedConfig } from "./start";
import {
  autoFixCall,
  commentsMessage,
  errorText,
  findingWhere,
  findingsMessage,
  heldText,
  MAX_COMMENTS,
  mergeWhenReadyCall,
  prFacts,
  prPhase,
  ruleThreads,
  stripActions,
  withComment,
  withoutRule,
  type PrFact,
  type ReviewComment,
} from "./review-model";

type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };

const NO_AGENT: AgentRef = { kind: "agent", key: "", hostId: "", id: "" } as AgentRef;
const FINDINGS_PAGE = 6;
const STEER = { activeTurnBehavior: "steer" } as const;

/** The pending line comments live with the tab, so they survive a reload of the app. */
const TAB = z.object({
  comments: z
    .array(z.object({ id: z.string(), path: z.string(), side: z.enum(["new", "old"]), line: z.number(), text: z.string(), code: z.string() }))
    .max(MAX_COMMENTS),
});
type TabState = z.output<typeof TAB>;
const EMPTY_TAB: TabState = { comments: [] };

type Strip = z.output<(typeof prStrip)["output"]>;
type Report = z.output<(typeof interrogateRead)["output"]>["report"];
type Finding = NonNullable<Report>["findings"][number];
type Suggestion = z.output<typeof suggestionSchema>;

/** Opens a link in the browser; a host that cannot open it leaves the click doing nothing. */
function openUrl(url: string): void {
  try {
    void Promise.resolve(openExternalUrl(url)).catch(() => undefined);
  } catch {
    // No opener on this client.
  }
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? t(one) : t(many, { count: n }));

const FACT: Record<PrFact, () => string> = {
  draft: () => t("Draft"),
  merged: () => t("Merged"),
  closed: () => t("Closed"),
  approved: () => t("Approved"),
  changes: () => t("Changes requested"),
  required: () => t("Review required"),
  conflicts: () => t("Conflicts"),
};

// ── The panel ─────────────────────────────────────────────────────────────────────────────────

type Seen = Partial<Record<"trust" | "pr" | "findings" | "rules" | "changes", boolean>>;

export function ReviewPanel({ theme, host, workspaceId, tab, layout }: PluginWorkspacePanelProps) {
  const c = theme.colors;
  const paseo = usePaseo();
  const cwd = useWorkspace(workspaceId, (w) => w.directory, (x, y) => x === y) ?? "";
  // A thread's own agent, never a council member, swarm worker or delegate (they have a parent).
  const refs = useAgents({ hosts: [host.id], where: (a) => a.workspaceId === workspaceId && isTopLevel(a), orderBy: byLast });
  const agentRef = refs[0] ?? null;
  const agent = useAgent(agentRef ?? NO_AGENT, (a) => ({ title: a.title || a.provider, status: a.status }));
  const agentName = agent?.title ?? null;
  const running = agent?.status === "running" || agent?.status === "initializing";
  const runningRef = useRef(running);
  runningRef.current = running;

  // One refresh when the agent stops: that is when there is something new to look at. No timer.
  const [version, setVersion] = useState(0);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) setVersion((v) => v + 1);
    wasRunning.current = running;
  }, [running]);

  const [seen, setSeen] = useState<Seen>({});
  const report = useCallback((key: keyof Seen, shown: boolean | undefined) => setSeen((s) => (s[key] === shown ? s : { ...s, [key]: shown })), []);

  // Pending comments: this component's state, written through to the tab, adopted back if the tab changes under it.
  const [saved, save] = useTabState(tab, TAB, EMPTY_TAB);
  const [comments, setComments] = useState<readonly ReviewComment[]>(saved.comments);
  const savedKey = JSON.stringify(saved.comments);
  const mine = useRef(savedKey);
  const latest = useRef(comments);
  latest.current = comments;
  useEffect(() => {
    if (savedKey === mine.current) return;
    mine.current = savedKey;
    setComments(saved.comments);
  }, [savedKey]);
  const update = useCallback(
    (next: readonly ReviewComment[]) => {
      mine.current = JSON.stringify(next);
      setComments(next);
      save({ comments: [...next] });
    },
    [save],
  );
  useEffect(() => tab.setModified(comments.length > 0), [comments.length > 0]);

  const [sent, setSent] = useState<string | null>(null);
  const seq = useRef(0);
  const addComment = useCallback(
    (comment: Omit<ReviewComment, "id">): boolean => {
      const next = withComment(latest.current, { ...comment, id: `${Date.now().toString(36)}${(seq.current++).toString(36)}` });
      if (!next) return false;
      setSent(null);
      update(next);
      return true;
    },
    [update],
  );
  const removeComment = useCallback((id: string) => update(latest.current.filter((x) => x.id !== id)), [update]);

  /** Sends to the agent. A running turn is steered, not interrupted (a plugin message would interrupt by default). */
  const deliver = useCallback(
    async (text: string): Promise<void> => {
      if (!agentRef) throw new Error(t("No agent in this workspace to send to."));
      const handle = paseo.agents.ref(agentRef);
      const steer = runningRef.current;
      try {
        await handle.send(text, steer ? STEER : undefined);
      } catch (error) {
        // The turn ended between the click and the send: it is an ordinary message now.
        if (!steer || runningRef.current) throw error;
        await handle.send(text);
      }
    },
    [paseo, agentRef],
  );

  /** Drops the comments of a batch that went out, keeping any added while it was on its way. */
  const settle = useCallback((batch: readonly ReviewComment[]) => update(latest.current.filter((x) => !batch.some((b) => b.id === x.id))), [update]);

  const sendComments = useCallback(async () => {
    const batch = latest.current;
    if (!batch.length) return;
    await deliver(commentsMessage(batch));
    settle(batch);
    setSent(t("Sent to {agent}", { agent: agentName ?? "" }));
  }, [deliver, settle, agentName]);

  const composeComments = useCallback(async () => {
    const batch = latest.current;
    if (!batch.length) return;
    if (!agentRef) throw new Error(t("No agent in this workspace to send to."));
    const composer = getClient()?.composers({ agentId: agentRef.id })[0];
    if (!composer) throw new Error(t("The composer isn't available."));
    composer.insertText((composer.prompt.trim() ? "\n\n" : "") + commentsMessage(batch));
    settle(batch);
    setSent(t("Added to the composer of {agent}", { agent: agentName ?? "" }));
    await composer.focus().catch(() => undefined);
  }, [agentRef, settle, agentName]);

  const compact = layout.compact;
  // A repo that waits for your trust is never "nothing to review": the strip waits too.
  const empty = seen.trust === false && seen.pr === false && seen.findings === false && seen.rules === false && seen.changes === false;

  // The header's two actions: an agent for a workspace that has none, and pstack's Interrogate on the diff.
  const route = useRpc(routeTask);
  const interrogate = useRpc(interrogateRun);
  const [headBusy, setHeadBusy] = useState<null | "start" | "interrogate">(null);
  const [headNote, setHeadNote] = useState<Note | null>(null);

  /** A routed agent in this workspace. The pending comments, if any, are its first message. */
  const startAgent = async () => {
    if (headBusy) return;
    setHeadBusy("start");
    setHeadNote(null);
    try {
      const batch = latest.current;
      const text = batch.length ? commentsMessage(batch) : "";
      const r = await route({ text: (text || "Review the changes in this workspace.").slice(0, 8000), mode: "single", ...(cwd ? { cwd } : {}) });
      const pick = r.picks[0];
      if (!pick) throw new Error(r.blocked[0] ?? t("No provider available."));
      const start = routedConfig({ kind: r.kind, pick });
      await paseo.workspaces.ref(workspaceId).agents.create({ config: start.config, metadata: { ...start.metadata, [CREW_META]: "solo" }, ...(text ? { prompt: text } : {}) } as never);
      if (batch.length) {
        settle(batch);
        setSent(t("Sent to a new agent on {model}", { model: pick.label }));
      } else setHeadNote({ text: t("Started an agent on {model}.", { model: pick.label }), bad: false });
    } catch (error) {
      setHeadNote({ text: errorText(error), bad: true });
    } finally {
      setHeadBusy(null);
    }
  };

  /** Two read-only adversaries from different vendors try to break the diff; only findings that fail here are kept. */
  const runInterrogate = async () => {
    if (headBusy || !cwd) return;
    setHeadBusy("interrogate");
    setHeadNote({ text: t("Two vendors are trying to break the diff…"), bad: false });
    try {
      const r = await interrogate({ cwd, adversaries: true });
      setHeadNote({ text: r.message, bad: !r.ok });
      setVersion((v) => v + 1);
    } catch (error) {
      setHeadNote({ text: errorText(error), bad: true });
    } finally {
      setHeadBusy(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ width: "100%", maxWidth: 1120, alignSelf: "center", padding: compact ? 12 : 16, gap: 14, paddingBottom: 28 }}>
        {/* The tab already says Review: the header is who the comments go to and the two actions. */}
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <T c={c} size="small" muted lines={1} style={{ flex: 1, minWidth: 140 }}>
              {agentName ? t("Sends to {agent}", { agent: agentName }) : t("No agent in this workspace yet.")}
            </T>
            {!agentRef ? (
              <Btn c={c} compact kind="soft" icon="Play" label={comments.length ? t("Send to a new agent") : t("Start an agent")} disabled={!!headBusy} onPress={() => void startAgent()} />
            ) : null}
            {cwd && seen.changes ? (
              <Btn
                c={c}
                compact
                icon="ShieldQuestion"
                label={headBusy === "interrogate" ? t("Interrogating…") : t("Interrogate")}
                title={t("Two vendors try to break the diff; only findings that fail in your repo are kept")}
                disabled={!!headBusy}
                onPress={() => void runInterrogate()}
              />
            ) : null}
            <Btn c={c} icon="RefreshCw" compact title={t("Refresh")} onPress={() => (setSent(null), setHeadNote(null), setVersion((v) => v + 1))} />
          </View>
          {headNote ? (
            <T c={c} size="small" muted={!headNote.bad} color={headNote.bad ? c.statusDanger : undefined} selectable>
              {headNote.text}
            </T>
          ) : null}
        </View>

        {cwd ? (
          <>
            <TrustStrip c={c} cwd={cwd} version={version} report={report} />
            <PrStrip c={c} cwd={cwd} agentId={agentRef?.id ?? null} version={version} report={report} />
            <Findings c={c} cwd={cwd} version={version} agentName={agentName} deliver={deliver} report={report} />
            <Rules c={c} cwd={cwd} version={version} report={report} />
            <Changes c={c} cwd={cwd} agentId={agentRef?.id ?? null} version={version} comments={comments} add={addComment} remove={removeComment} report={report} />
          </>
        ) : null}

        {empty ? (
          <T c={c} size="small" muted>
            {t("Nothing to review yet. A pull request, pstack findings and changed files show up here.")}
          </T>
        ) : null}
      </ScrollView>
      {comments.length || sent ? (
        <SendBar c={c} comments={comments} sent={sent} hasAgent={!!agentRef} onRemove={removeComment} onSend={sendComments} onCompose={composeComments} onDismiss={() => setSent(null)} />
      ) : null}
    </View>
  );
}

// ── A switch ──────────────────────────────────────────────────────────────────────────────────

function Toggle({ c, label, on, onPress, title, disabled }: { c: C; label: string; on: boolean; onPress: () => void; title?: string; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: !!disabled }}
      accessibilityLabel={title ?? label}
      disabled={disabled}
      onPress={onPress}
      style={(state) => {
        const { pressed, hovered, focused } = state as PressState;
        return [
          { flexDirection: "row", alignItems: "center", gap: 7, height: 26, paddingHorizontal: 8, borderRadius: 6, opacity: disabled ? 0.4 : 1, backgroundColor: pressed ? alpha(c.foreground, 0.1) : hovered ? alpha(c.foreground, 0.06) : "transparent" },
          ring(c, focused),
        ];
      }}
    >
      <View style={{ width: 14, height: 14, borderRadius: 4, borderWidth: 1.5, borderColor: on ? c.accent : c.foregroundMuted, backgroundColor: on ? c.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
        {on ? <Ico name="Check" size={10} color={c.accentForeground} /> : null}
      </View>
      <T c={c} size="small" weight="500">
        {label}
      </T>
    </Pressable>
  );
}

// ── 0. What waits for your trust (2.0.3) ──────────────────────────────────────────────────────

type TrustRead = z.output<(typeof readTrust)["output"]>;

/**
 * A fresh clone runs none of its own code until you say so: a check Faro detected (`npm test` from package.json)
 * waits for **Allow check**, and the repo's `.faro` files wait for **Trust**, with **Inspect** showing every byte the
 * trust covers. Hidden when nothing waits; read on mount, on a refresh and after an answer, never on a timer.
 */
export function TrustStrip({ c, cwd, version, report }: { c: C; cwd: string; version: number; report: (key: "trust", shown: boolean | undefined) => void }) {
  const read = useCall<{ cwd: string }, TrustRead>(readTrust);
  const approve = useCall<{ cwd: string; hash?: string; allowCheck?: string }, { ok: boolean; message: string }>(approveTrust);
  const [data, setData] = useState<TrustRead | undefined>(undefined);
  const [again, setAgain] = useState(0);
  const [inspect, setInspect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    setData(undefined);
    setInspect(false);
    setNote(null);
  }, [cwd]);
  useEffect(() => {
    let live = true;
    void read({ cwd })
      .then((r) => void (live && setData(r)))
      .catch(() => void (live && setData((last) => last ?? { pending: null, files: [], hash: null })));
    return () => {
      live = false;
    };
  }, [read, cwd, version, again]);

  const pending = data?.pending ?? null;
  const shown = data === undefined ? undefined : pending !== null;
  useEffect(() => report("trust", shown), [shown, report]);
  if (!shown || !pending) return null;

  const answer = async (input: { hash?: string; allowCheck?: string }) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const r = await approve({ cwd, ...input });
      setNote({ text: t(r.message), bad: !r.ok });
      if (r.ok) setInspect(false);
    } catch (error) {
      setNote({ text: errorText(error), bad: true });
    } finally {
      setBusy(false);
      setAgain((v) => v + 1);
    }
  };

  const noteLine = note ? (
    <T c={c} size="small" muted={!note.bad} color={note.bad ? c.statusDanger : undefined} selectable>
      {note.text}
    </T>
  ) : null;

  if (pending.detected) {
    return (
      <Card c={c} pad={12} style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Ico name="ShieldQuestion" size={14} color={c.foregroundMuted} />
          <T c={c} weight="500" mono lines={1} style={{ flexShrink: 1 }}>
            {pending.check ?? ""}
          </T>
          <T c={c} size="small" muted lines={1} style={{ flexShrink: 1 }}>
            {pending.detected}
          </T>
          <View style={{ flex: 1 }} />
          <Btn c={c} compact kind="soft" icon="Check" label={t("Allow check")} disabled={busy || !pending.check} onPress={() => pending.check && void answer({ allowCheck: pending.check })} />
        </View>
        <T c={c} size="small" muted>
          {t("Faro found this check but runs none of the repo's own code until you allow it. Allowing it turns on Swarm checks and review verification here.")}
        </T>
        {noteLine}
      </Card>
    );
  }

  const tooBig = pending.tooBig ?? [];
  const lines = [pending.check ? `check: ${pending.check}` : null, pending.fullCheck ? `fullCheck: ${pending.fullCheck}` : null, ...(pending.commands ?? [])].filter((x): x is string => !!x);
  const names = data?.files.map((f) => f.path) ?? [];
  return (
    <Card c={c} pad={12} style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Ico name="ShieldQuestion" size={14} color={c.foregroundMuted} />
        <T c={c} weight="500" lines={1} style={{ flexShrink: 1 }}>
          {names.length ? names.join(", ") : t("This repo's .faro files")}
        </T>
        <View style={{ flex: 1 }} />
        <Btn c={c} compact label={inspect ? t("Hide") : t("Inspect")} icon={inspect ? "ChevronUp" : "ChevronDown"} disabled={!data?.files.length} onPress={() => setInspect((v) => !v)} />
        <Btn c={c} compact kind="soft" icon="Check" label={t("Trust")} disabled={busy || tooBig.length > 0 || !data?.hash} onPress={() => data?.hash && void answer({ hash: data.hash })} />
      </View>
      <T c={c} size="small" muted>
        {t("Faro runs none of these commands until you trust the files. Trust covers exactly what Inspect shows.")}
      </T>
      {lines.map((line) => (
        <T key={line} c={c} size="small" mono lines={1} selectable>
          {line}
        </T>
      ))}
      {tooBig.length ? (
        <T c={c} size="small" color={c.statusWarning}>
          {t("{files} is over 64 KB; Faro won't trust it. Shorten it first.", { files: tooBig.join(", ") })}
        </T>
      ) : null}
      {inspect
        ? data?.files.map((f) => (
            <View key={f.path} style={{ gap: 2, borderTopWidth: 1, borderTopColor: hairline(c), paddingTop: 6 }}>
              <T c={c} size="small" muted>
                {f.cut ? `${f.path} · ${t("first 64 KB")}` : f.path}
              </T>
              <T c={c} size="small" mono selectable>
                {f.text}
              </T>
            </View>
          ))
        : null}
      {noteLine}
    </Card>
  );
}

// ── 1. The pull request ───────────────────────────────────────────────────────────────────────

type Note = { text: string; bad: boolean };

function PrStrip({ c, cwd, agentId, version, report }: { c: C; cwd: string; agentId: string | null; version: number; report: (key: "pr", shown: boolean | undefined) => void }) {
  const read = useCall<{ cwd: string }, Strip>(prStrip);
  const fix = useCall<{ cwd: string; agentId: string; items: [] }, { message: string }>(fixPr);
  const merge = useCall<{ cwd: string; agentId: string | null; anyway?: boolean }, { message: string; merged: boolean }>(mergePrHeld);
  const care = useCall<Record<string, unknown>, { message: string; care: Strip["care"] }>(careAction);
  const [strip, setStrip] = useState<Strip | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    setStrip(null);
    setNote(null);
    setHeld(null);
  }, [cwd]);

  const load = useCallback(() => {
    const n = ++latest.current;
    void read({ cwd })
      .then((s) => void (n === latest.current && setStrip(s)))
      .catch(() => undefined);
  }, [read, cwd]);
  useEvery(load, 60_000, [cwd, version]);

  const shown = strip ? !strip.available || strip.pr !== null : undefined;
  useEffect(() => report("pr", shown), [shown, report]);
  if (!strip || !shown) return null;

  if (!strip.available) {
    return (
      <T c={c} size="small" muted>
        {strip.reason ?? t("Pull request status isn't available here.")}
      </T>
    );
  }
  const pr = strip.pr!;
  const phase = prPhase(pr.state);
  const facts = prFacts(pr);
  const actions = stripActions(strip, agentId !== null);
  const { passing, failing, pending } = strip.checks;
  const checks = passing + failing + pending;
  const autoFix = strip.care !== null;
  const mergeReady = strip.care?.settings.autoMerge === true;

  /** One action at a time: its words come back as a quiet line, a refusal as a red one. */
  async function run(key: string, job: () => Promise<string | null>) {
    if (busy) return;
    setBusy(key);
    setNote(null);
    setHeld(null);
    try {
      const message = await job();
      if (message) setNote({ text: message, bad: false });
    } catch (error) {
      const text = errorText(error);
      const hold = key === "merge" || key === "anyway" ? heldText(text) : null;
      if (hold) setHeld(hold);
      else setNote({ text, bad: true });
    } finally {
      setBusy(null);
      load();
    }
  }

  const toggleCare = (call: Record<string, unknown>) =>
    run("care", async () => {
      const r = await care({ cwd, agentId, ...call });
      setStrip((s) => (s ? { ...s, care: r.care } : s));
      return r.message;
    });

  return (
    <Card c={c} pad={12} style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 }}>
        <Pressable accessibilityRole="link" accessibilityLabel={`#${pr.number} ${pr.title}`} onPress={() => openUrl(pr.url)} style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
          <Ico name="GitPullRequest" size={14} color={c.foregroundMuted} />
          <T c={c} weight="500" lines={1} style={{ flexShrink: 1 }}>
            {`#${pr.number} ${pr.title}`}
          </T>
          <Ico name="ArrowUpRight" size={12} color={c.foregroundMuted} />
        </Pressable>
        {facts.length ? (
          <T c={c} size="small" muted>
            {facts.map((fact) => FACT[fact]()).join("  ·  ")}
          </T>
        ) : null}
        {phase === "open" ? (
          <>
            {checks ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Count c={c} color={c.statusSuccess} n={passing} label={t("{count} passing", { count: passing })} />
                <Count c={c} color={c.statusDanger} n={failing} label={t("{count} failing", { count: failing })} />
                <Count c={c} color={c.statusWarning} n={pending} label={t("{count} running", { count: pending })} />
              </View>
            ) : (
              <T c={c} size="small" muted>
                {t("No checks")}
              </T>
            )}
            {strip.threads > 0 ? (
              <T c={c} size="small" muted>
                {plural(strip.threads, "1 open comment", "{count} open comments")}
              </T>
            ) : null}
          </>
        ) : null}
      </View>

      {actions.fix || actions.merge || actions.toggles ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 4 }}>
          {actions.fix ? (
            <Btn
              c={c}
              compact
              kind="soft"
              icon="Wrench"
              label={t("Fix")}
              title={t("Fix what fails and answer the open comments")}
              disabled={!!busy}
              onPress={() => void run("fix", async () => (await fix({ cwd, agentId: agentId!, items: [] })).message)}
            />
          ) : null}
          {actions.merge ? <Btn c={c} compact kind="soft" icon="GitMerge" label={t("Merge")} disabled={!!busy} onPress={() => void run("merge", async () => (await merge({ cwd, agentId })).message)} /> : null}
          {actions.toggles ? (
            <>
              <Toggle
                c={c}
                label={t("Auto-fix")}
                title={t("Wake the agent when CI fails or a review comment lands")}
                on={autoFix}
                disabled={!!busy}
                onPress={() => void toggleCare(autoFixCall(!autoFix))}
              />
              <Toggle
                c={c}
                label={t("Merge when ready")}
                title={t("Merge by itself once the checks pass and nothing is open")}
                on={mergeReady}
                disabled={!!busy}
                onPress={() => void toggleCare(mergeWhenReadyCall(strip.care, !mergeReady))}
              />
            </>
          ) : null}
        </View>
      ) : null}

      {held ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 }}>
          <T c={c} size="small" color={c.statusWarning} selectable style={{ flexShrink: 1 }}>
            {held}
          </T>
          <Btn c={c} compact kind="danger" label={t("Merge anyway")} disabled={!!busy} onPress={() => void run("anyway", async () => (await merge({ cwd, agentId, anyway: true })).message)} />
        </View>
      ) : null}
      {note ? (
        <T c={c} size="small" muted={!note.bad} color={note.bad ? c.statusDanger : undefined} selectable>
          {note.text}
        </T>
      ) : null}
      {mergeReady && strip.care?.held ? (
        <T c={c} size="small" muted selectable>
          {t("Merge when ready is waiting: {why}", { why: strip.care.held })}
        </T>
      ) : null}
    </Card>
  );
}

function Count({ c, color, n, label }: { c: C; color: string; n: number; label: string }) {
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: n ? 1 : 0.45 }}>
      <Dot color={color} size={7} />
      <T c={c} size="small" nums>
        {String(n)}
      </T>
    </View>
  );
}

// ── 2. What pstack found ──────────────────────────────────────────────────────────────────────

/** "14:32", or "5 Dec, 14:32" when it was not today. */
function when(ms: number): string {
  const lang = currentLang();
  const today = new Date().toDateString() === new Date(ms).toDateString();
  return fmtDate(lang, today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }, ms);
}

function Findings({ c, cwd, version, agentName, deliver, report }: { c: C; cwd: string; version: number; agentName: string | null; deliver: (text: string) => Promise<void>; report: (key: "findings", shown: boolean | undefined) => void }) {
  const read = useCall<{ cwd: string }, { report: Report }>(interrogateRead);
  const [result, setResult] = useState<Report | undefined>(undefined);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  // Another folder starts over; a refresh keeps what is on screen until the new answer comes.
  useEffect(() => {
    setResult(undefined);
    setNote(null);
  }, [cwd]);
  useEffect(() => {
    let live = true;
    void read({ cwd })
      .then((r) => void (live && setResult(r.report)))
      .catch(() => void (live && setResult((last) => last ?? null)));
    return () => {
      live = false;
    };
  }, [read, cwd, version]);

  const findings = result?.findings ?? [];
  const shown = result === undefined ? undefined : findings.length > 0;
  useEffect(() => report("findings", shown), [shown, report]);
  if (!result || !findings.length) return null;

  async function send(list: readonly Finding[]) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      await deliver(findingsMessage(list));
      setNote({ text: t("Sent to {agent}", { agent: agentName ?? "" }), bad: false });
    } catch (error) {
      setNote({ text: errorText(error), bad: true });
    } finally {
      setBusy(false);
    }
  }

  const rows = all ? findings : findings.slice(0, FINDINGS_PAGE);
  return (
    <View>
      <Label
        c={c}
        count={findings.length}
        trailing={
          <>
            <T c={c} size="tiny" muted>{`pstack · ${when(result.ranAt)}`}</T>
            <Btn c={c} compact kind="soft" label={t("Send all")} disabled={busy || !agentName} onPress={() => void send(findings)} />
          </>
        }
      >
        {t("Findings")}
      </Label>
      {rows.map((f) => (
        <FindingRow key={f.id} c={c} finding={f} disabled={busy || !agentName} onSend={() => void send([f])} />
      ))}
      {findings.length > FINDINGS_PAGE ? <Btn c={c} compact label={all ? t("Show less") : t("Show all")} onPress={() => setAll((v) => !v)} style={{ alignSelf: "flex-start", marginLeft: 4 }} /> : null}
      {note ? (
        <T c={c} size="small" muted={!note.bad} color={note.bad ? c.statusDanger : undefined} selectable style={{ paddingHorizontal: 8, paddingTop: 4 }}>
          {note.text}
        </T>
      ) : null}
    </View>
  );
}

const FindingRow = memo(function FindingRow({ c, finding, disabled, onSend }: { c: C; finding: Finding; disabled: boolean; onSend: () => void }) {
  const where = findingWhere(finding);
  return (
    <Row c={c} style={{ alignItems: "flex-start", paddingVertical: 5 }}>
      <View style={{ paddingTop: 6 }}>
        <Dot color={finding.verified ? c.statusDanger : c.foregroundMuted} hollow={!finding.verified} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T c={c} lines={2}>
          {finding.title}
        </T>
        {where ? (
          <T c={c} size="small" muted mono lines={1}>
            {where}
          </T>
        ) : null}
      </View>
      <Btn c={c} compact label={t("Send")} disabled={disabled} onPress={onSend} />
    </Row>
  );
});

// ── 3. Rules worth keeping ────────────────────────────────────────────────────────────────────

/**
 * Lessons this project's threads raised twice (a correction you made, or a review finding that reproduced), one line
 * each. Add writes the rule into `.faro/config.json`, the file agents are given; Dismiss never offers it again. Read on
 * mount and on a refresh, never on a timer. What the daemon answers to Add (including why it could not) shows quietly.
 */
function Rules({ c, cwd, version, report }: { c: C; cwd: string; version: number; report: (key: "rules", shown: boolean | undefined) => void }) {
  const read = useCall<{ cwd: string }, { items: Suggestion[] }>(memorySuggestions);
  const accept = useCall<{ cwd: string; text: string }, { ok: boolean; message: string }>(memoryAcceptRule);
  const dismiss = useCall<{ project: string; text: string }, { ok: boolean }>(memoryDismissSuggestion);
  const [items, setItems] = useState<Suggestion[] | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);

  // Another folder starts over; a refresh keeps the list on screen until the new answer comes, and drops the last answer.
  useEffect(() => setItems(undefined), [cwd]);
  useEffect(() => {
    let live = true;
    setNote(null);
    void read({ cwd })
      .then((r) => void (live && setItems(r.items)))
      .catch(() => void (live && setItems((last) => last ?? [])));
    return () => {
      live = false;
    };
  }, [read, cwd, version]);

  // The last rule added leaves its answer on screen until the next action or refresh.
  const list = items ?? [];
  const shown = items === undefined ? undefined : list.length > 0 || note !== null;
  useEffect(() => report("rules", shown), [shown, report]);
  if (!shown) return null;

  /** One at a time: the answer comes back as a quiet line, a refusal as a red one. */
  async function run(key: string, job: () => Promise<Note | null>) {
    if (busy) return;
    setBusy(key);
    setNote(null);
    try {
      setNote(await job());
    } catch (error) {
      setNote({ text: errorText(error), bad: true });
    } finally {
      setBusy(null);
    }
  }

  const add = (item: Suggestion) =>
    run(item.key, async () => {
      const r = await accept({ cwd, text: item.text });
      if (r.ok) setItems((now) => withoutRule(now ?? [], item.key));
      return { text: r.message, bad: !r.ok };
    });
  const drop = (item: Suggestion) =>
    run(item.key, async () => {
      await dismiss({ project: item.project, text: item.text });
      setItems((now) => withoutRule(now ?? [], item.key));
      return null;
    });

  return (
    <View>
      <Label c={c} count={list.length}>
        {t("Suggested rules")}
      </Label>
      {list.map((item) => (
        <RuleRow key={item.key} c={c} item={item} disabled={!!busy} onAdd={() => void add(item)} onDismiss={() => void drop(item)} />
      ))}
      {note ? (
        <T c={c} size="small" muted={!note.bad} color={note.bad ? c.statusDanger : undefined} selectable style={{ paddingHorizontal: 8, paddingTop: 4 }}>
          {note.text}
        </T>
      ) : null}
    </View>
  );
}

const RuleRow = memo(function RuleRow({ c, item, disabled, onAdd, onDismiss }: { c: C; item: Suggestion; disabled: boolean; onAdd: () => void; onDismiss: () => void }) {
  const threads = ruleThreads(item);
  return (
    <Row c={c} style={{ alignItems: "flex-start", paddingVertical: 5 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T c={c} lines={2}>
          {item.text}
        </T>
        {threads ? (
          <T c={c} size="small" muted lines={1}>
            {plural(threads, "seen in 1 thread", "seen in {count} threads")}
          </T>
        ) : null}
      </View>
      <Btn c={c} compact kind="soft" label={t("Add to rules")} title={t("Write this rule into .faro/config.json")} disabled={disabled} onPress={onAdd} />
      <Btn c={c} compact label={t("Dismiss")} disabled={disabled} onPress={onDismiss} />
    </Row>
  );
});

// ── The batch's send ──────────────────────────────────────────────────────────────────────────

function SendBar({
  c,
  comments,
  sent,
  hasAgent,
  onRemove,
  onSend,
  onCompose,
  onDismiss,
}: {
  c: C;
  comments: readonly ReviewComment[];
  sent: string | null;
  hasAgent: boolean;
  onRemove: (id: string) => void;
  onSend: () => Promise<void>;
  onCompose: () => Promise<void>;
  onDismiss: () => void;
}) {
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const n = comments.length;

  async function run(job: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await job();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: hairline(c), backgroundColor: c.surface0, paddingHorizontal: 12, paddingVertical: 8, gap: 6 }}>
      {n && listed ? (
        <ScrollView style={{ maxHeight: 160 }}>
          {comments.map((x) => (
            <View key={x.id} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <T c={c} size="small" lines={1} style={{ flex: 1, minWidth: 0 }}>
                <T c={c} size="small" mono muted>{`${x.path}:${x.line}`}</T>
                {`  ${x.text}`}
              </T>
              <Btn c={c} compact icon="X" title={t("Remove comment")} onPress={() => onRemove(x.id)} />
            </View>
          ))}
        </ScrollView>
      ) : null}
      {n ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 6 }}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: listed }} onPress={() => setListed((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 120 }}>
            <Ico name={listed ? "ChevronDown" : "ChevronRight"} size={13} color={c.foregroundMuted} />
            <T c={c} size="small" weight="500">
              {plural(n, "1 comment", "{count} comments")}
            </T>
          </Pressable>
          <Btn c={c} compact kind="outline" icon="CornerDownLeft" label={t("Put in composer")} title={t("Put the comments in the composer to add words before sending")} disabled={busy || !hasAgent} onPress={() => void run(onCompose)} />
          <Btn c={c} compact kind="primary" label={plural(n, "Send 1 comment", "Send {count} comments")} disabled={busy || !hasAgent} onPress={() => void run(onSend)} />
        </View>
      ) : sent ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <T c={c} size="small" muted style={{ flex: 1 }}>
            {sent}
          </T>
          <Btn c={c} compact icon="X" title={t("Dismiss")} onPress={onDismiss} />
        </View>
      ) : null}
      {n >= MAX_COMMENTS ? (
        <T c={c} size="small" muted>
          {t("A batch holds up to {count} comments. Send these, then add more.", { count: MAX_COMMENTS })}
        </T>
      ) : null}
      {problem ? (
        <T c={c} size="small" color={c.statusDanger} selectable>
          {problem}
        </T>
      ) : null}
    </View>
  );
}
