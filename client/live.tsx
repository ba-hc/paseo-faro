/**
 * Home's live lists: what needs you (answer in place), what is working (with a swarm's progress) and
 * what finished (the gist of each answer). Rows come from the app's live client state; only a running
 * swarm's progress is read from the daemon.
 */
import { useAgent, usePaseo, useRpc, useWorkspace, type AgentRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { CREW_META, ROUTE_META, SWARM_META, answerWait } from "../shared/contracts";
import { prettyModel } from "../shared/home";
import { HIVE_META, HIVE_LIVE_STATES, hiveMeta, hiveRead, hiveRetry, hiveStepDiff, hiveStop, type HiveStep, type HiveView } from "../shared/hive";
import { WAITING_LABEL } from "../shared/waiting";
import { agentView, isTopLevel, statusColor, useEvery, useNow } from "./data";
import { ago, t } from "./i18n";
import { Btn, Dot, Meter, T, alpha, canHover, isWeb, useFocusWithin, type C } from "./kit";
import { activityOf, phaseOf, seen } from "./lifecycle";
import { NO_CURSOR, ignoreKey, keyAction, resolveCursor, stepCursor, type Cursor, type NodeLike, type QueueAction, type QueueKind } from "./queue-keys";
import { ArchivedRow, PressRow, tnum, useSeenVersion, useUndoArchive } from "./thread-ui";

const DAY = 24 * 3600 * 1000;
/** How long Hold to allow must be held (2.0.3), as on the permission card. */
export const HOLD_MS = 600;
export const last = (a: PluginAgentSnapshot) => activityOf(a);
export const byLast = (a: PluginAgentSnapshot, b: PluginAgentSnapshot) => last(b) - last(a);

export const isNeeds = (a: PluginAgentSnapshot) => !a.background && a.status !== "closed" && ["needs", "failed"].includes(agentView(a).status);
/** A swarm's worker (2.0.1): its swarm's row speaks for it, so Home doesn't list one row per step. */
export const isSwarmWorker = (a: Pick<PluginAgentSnapshot, "metadata">) => hiveMeta(a.metadata)?.role === "worker";
/** A planner whose swarm is still building: it went idle once the plan was in, but its swarm works on. */
export const isSwarmLive = (a: Pick<PluginAgentSnapshot, "metadata">) => {
  const m = hiveMeta(a.metadata);
  return m?.role === "planner" && !!m.state && HIVE_LIVE_STATES.includes(m.state);
};
export const isRunning = (a: PluginAgentSnapshot) => isTopLevel(a) && !isSwarmWorker(a) && (agentView(a).status === "running" || isSwarmLive(a));
export const isDone = (a: PluginAgentSnapshot) => {
  if (!isTopLevel(a) || isSwarmWorker(a) || isSwarmLive(a)) return false;
  const s = agentView(a).status;
  return s === "unread" || (s === "idle" && Date.now() - last(a) < DAY);
};

const pickAgent = (a: PluginAgentSnapshot) => ({
  id: a.id,
  hostId: a.hostId,
  title: a.title || a.cwd.split(/[\\/]/).pop() || a.provider,
  status: a.status,
  requiresAttention: a.requiresAttention,
  attentionReason: a.attentionReason,
  metadata: a.metadata,
  labels: a.labels,
  model: a.model,
  provider: a.provider,
  at: a.lastActivityAt || a.updatedAt,
  workspaceId: a.workspaceId,
});
type AgentPick = ReturnType<typeof pickAgent>;
const sameAgent = (x: AgentPick | null, y: AgentPick | null) =>
  !!x && !!y && x.title === y.title && x.status === y.status && x.at === y.at && x.requiresAttention === y.requiresAttention && x.metadata === y.metadata && x.model === y.model;

/**
 * A row's agent, titled like the sidebar titles its thread: the workspace's title when it has one (Paseo names it
 * from the first message), else the agent's own. Two threads that both began with "hola" no longer look alike.
 */
export function useRow(ref: AgentRef) {
  const agent = useAgent(ref, pickAgent, sameAgent);
  const ws = useWorkspace(
    agent?.workspaceId ?? "",
    (w) => ({ name: w.projectDisplayName, ref: w.ref, title: w.title || null }),
    (x, y) => x?.name === y?.name && x?.ref.key === y?.ref.key && x?.title === y?.title,
  );
  const a = agent && ws?.title && ws.title !== agent.title ? { ...agent, title: ws.title } : agent;
  return { a, project: ws?.name ?? null, wsRef: ws?.ref ?? null };
}

export function modelOf(a: AgentPick): string {
  const lane = a.metadata[ROUTE_META.lane];
  return typeof lane === "string" ? lane : prettyModel(a.model ?? a.provider);
}

export function crewOf(a: AgentPick): string | null {
  if (a.metadata[HIVE_META]) return t("Swarm");
  if (typeof a.metadata[SWARM_META.id] === "string") return t("Arena");
  if (a.labels["faro/role"] === "council-chair") return t("Council");
  if (a.metadata[CREW_META] === "orchestrator") return t("Orchestrator");
  return null;
}

export function Meta({ c, parts }: { c: C; parts: Array<string | null | undefined | false> }) {
  return (
    <T c={c} size="small" muted lines={1} style={tnum}>
      {parts.filter(Boolean).join("  ·  ")}
    </T>
  );
}

// ── The keyboard queue ────────────────────────────────────────────────────────────────────────

/**
 * What a row tells the queue: what it can answer now and how. Each row rewrites it on every render
 * and the key handler reads it when a key is pressed, so the handler never holds a stale closure.
 */
export type RowHandle = { kind: QueueKind; choices: number; node: { current: unknown }; run: (action: QueueAction) => void };
export type RowSlot = { current: RowHandle | null };
export type RegisterRow = (key: string, slot: RowSlot) => () => void;

export type RowProps = { c: C; agentRef: AgentRef; open: (ref: AgentRef) => void; active?: boolean; reg?: RegisterRow };
const sameRow = (x: RowProps, y: RowProps) => x.c === y.c && x.agentRef.key === y.agentRef.key && x.active === y.active && x.open === y.open && x.reg === y.reg;

/** A row's slot in the queue, taken while it is mounted. */
export function useRowSlot(reg: RegisterRow | undefined, key: string): RowSlot {
  const slot = useRef<RowHandle | null>(null);
  useEffect(() => reg?.(key, slot), [reg, key]);
  return slot;
}

type KeyEvent = { key: string; repeat?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean; defaultPrevented?: boolean; target?: unknown; preventDefault(): void };
type KeyDoc = { activeElement?: NodeLike | null; addEventListener(type: "keydown", fn: (e: KeyEvent) => void): void; removeEventListener(type: "keydown", fn: (e: KeyEvent) => void): void };
const keyDoc = (globalThis as { document?: KeyDoc }).document;
/** Keys are for a hand on a keyboard: a mouse or trackpad on the web, not a phone's soft keyboard. */
export const QUEUE_KEYS = isWeb && canHover;

type Box = { isConnected?: boolean; getClientRects?: () => { length: number }; checkVisibility?: (options?: object) => boolean };
/** Whether the element is on screen: a screen kept mounted behind another must not answer for it. */
function shown(node: unknown): boolean {
  const box = node as Box | null;
  if (!box || box.isConnected === false) return false;
  if (typeof box.checkVisibility === "function") return box.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
  return (box.getClientRects?.().length ?? 1) > 0;
}

/**
 * The cursor of Home's list, for web with a mouse. `j`/`k` start it and, with the arrows, move it along the
 * rows in the order they are drawn (needs you, working, done); on the row under it Enter opens the
 * agent, `a` and `d` answer a permission, a digit picks an option, Escape lets go. After an answer it steps on to the
 * next row, so a queue is cleared with a, a, d. The state lives here and in one ref; rows only get an
 * `active` flag, and the key handler reads everything else through refs.
 */
export function useQueue(rows: readonly { key: string }[], open: (ref: AgentRef) => void) {
  const order = [...new Set(rows.map((r) => r.key))];
  const [cursor, setCursor] = useState<Cursor>(NO_CURSOR);
  const at = useRef<Cursor>(NO_CURSOR);
  const set = useRef((next: Cursor) => {
    at.current = next;
    setCursor(next);
  }).current;
  const latest = useRef({ order, open });
  latest.current = { order, open };
  const slots = useRef(new Map<string, RowSlot>()).current;
  const root = useRef<unknown>(null);
  const reg = useRef<RegisterRow>((key, slot) => {
    slots.set(key, slot);
    return () => void (slots.get(key) === slot && slots.delete(key));
  }).current;
  const stableOpen = useRef((ref: AgentRef) => latest.current.open(ref)).current;
  const active = resolveCursor(order, cursor);

  useEffect(() => {
    if (!QUEUE_KEYS || !keyDoc) return;
    const doc = keyDoc;
    const onKey = (e: KeyEvent) => {
      const list = latest.current.order;
      if (!list.length || ignoreKey(e, doc.activeElement) || !shown(root.current)) return;
      const key = resolveCursor(list, at.current);
      const handle = key === null ? null : (slots.get(key)?.current ?? null);
      const action = keyAction(e.key, key === null ? null : { kind: handle?.kind ?? "plain", choices: handle?.choices ?? 0 });
      // Holding j or k keeps moving; holding a or d must not answer a second request.
      if (!action || (e.repeat && action.type !== "move")) return;
      e.preventDefault();
      if (action.type === "move") set(stepCursor(list, at.current, action.by));
      else if (action.type === "clear") set(NO_CURSOR);
      else {
        handle?.run(action);
        if (action.type !== "open") set(stepCursor(list, at.current, 1));
      }
    };
    doc.addEventListener("keydown", onKey);
    return () => doc.removeEventListener("keydown", onKey);
  }, []);

  // Its row left the list (or the list emptied): let go, so the cursor cannot reattach to that agent when it returns with a new request.
  useEffect(() => void (active === null && at.current.index >= 0 && resolveCursor(order, at.current) === null && set(NO_CURSOR)), [active]);

  // Keep the cursor row on screen.
  useEffect(() => {
    if (active === null) return;
    (slots.get(active)?.current?.node.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  return { active, reg, open: stableOpen, root, hint: QUEUE_KEYS && order.length > 0 };
}

export const cursorBg = (c: C) => alpha(c.foreground, 0.07);

export const NeedsRow = memo(function NeedsRow({ c, agentRef, open, active, reg }: RowProps) {
  const { a, project } = useRow(agentRef);
  const now = useNow();
  const paseo = usePaseo();
  const answer = useRpc(answerWait);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // The recap time an option was sent for: its buttons stay off until the agent's recap moves on.
  const [sentAt, setSentAt] = useState<string | null>(null);
  const inflight = useRef(false);
  const slot = useRowSlot(reg, agentRef.key);
  const node = useRef<unknown>(null);
  // Press and hold (2.0.3): the timer while a hold is in progress, cleared on release and when the row goes.
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hold.current) clearTimeout(hold.current);
      hold.current = null;
    },
    [],
  );
  if (!a) {
    slot.current = null;
    return null;
  }
  const view = agentView(a);
  const failed = view.status === "failed";
  const kind = failed ? t("Failed") : view.waiting ? t(WAITING_LABEL[view.waiting.kind]) : view.recap?.question ? t("Question") : t("Permission");
  const detail = view.waiting?.command ?? view.waiting?.title ?? view.recap?.question ?? null;
  // One answer at a time: a second tap or key while one is in flight would answer the request twice.
  const act = async (fn: () => Promise<unknown>) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  // Only a permission is answered from Home: a plan is refused from a card (server/interrupt.ts), so it keeps Open alone.
  const permissionId = view.waiting?.kind === "permission" ? view.waiting.id : undefined;
  // A command that can't be undone, or the Rule of Two's third leg: the daemon wants a hold, so one tap or key never allows it.
  const needsHold = !!permissionId && (view.waiting?.risk === "destructive" || view.waiting?.type === "destructive" || !!view.waiting?.taint);
  const choices = !view.waiting && view.recap?.choices?.length ? view.recap.choices.slice(0, 4) : null;
  // Sent and not yet closed by the agent: the answer is in, and a second tap or digit would send it again.
  const recapAt = view.recap?.at ?? null;
  const choiceSent = !!choices && sentAt !== null && sentAt === recapAt;
  const decide = (action: "allow" | "deny", held = false) => {
    if (!permissionId) return;
    if (action === "allow" && needsHold && !held) return;
    void act(() => answer({ agentId: a.id, requestId: permissionId, action, ...(held ? { held: true } : {}) }));
  };
  const holdStart = () => {
    if (hold.current || busy) return;
    hold.current = setTimeout(() => {
      hold.current = null;
      decide("allow", true);
    }, HOLD_MS);
  };
  const holdEnd = () => {
    // Released before the hold completed: nothing is sent.
    if (!hold.current) return;
    clearTimeout(hold.current);
    hold.current = null;
    toast.show(t("Press and hold to allow."));
  };
  const pick = (letter: string) => {
    if (choiceSent) return;
    void act(async () => {
      await paseo.agents.ref(agentRef).send(letter);
      setSentAt(recapAt);
    });
  };
  slot.current = {
    kind: permissionId ? "permission" : choices && !choiceSent ? "question" : "plain",
    choices: choiceSent ? 0 : (choices?.length ?? 0),
    node,
    run: (action) => {
      if (action.type === "open") open(agentRef);
      else if (action.type === "allow") {
        // `a` never allows what needs a hold; `d` still denies and Enter opens.
        if (needsHold) toast.show(t("Press and hold to allow."));
        else decide("allow");
      } else if (action.type === "deny") decide("deny");
      else if (action.type === "pick" && choices?.[action.index]) pick(choices[action.index]!.letter);
    },
  };
  return (
    <View ref={node as never} style={{ paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, gap: 4, backgroundColor: active ? cursorBg(c) : undefined }}>
      <PressRow c={c} onPress={() => open(agentRef)} active={active || undefined} label={`${a.title}, ${kind}`} style={[{ paddingHorizontal: 0 }, active ? { backgroundColor: "transparent" } : null]}>
        <Dot color={statusColor(c, view.status)} />
        <T c={c} weight="600" lines={1} style={{ flexShrink: 1 }}>
          {a.title}
        </T>
        <T c={c} size="small" color={failed ? c.statusDanger : c.statusWarning}>
          {kind}
        </T>
        <View style={{ flex: 1 }} />
        <Meta c={c} parts={[project, ago(a.at, now)]} />
      </PressRow>
      {detail ? (
        <T c={c} size="small" muted lines={2} selectable style={{ paddingLeft: 15, fontFamily: view.waiting?.command ? "monospace" : undefined }}>
          {detail}
        </T>
      ) : null}
      <View style={{ flexDirection: "row", gap: 6, paddingLeft: 11, flexWrap: "wrap" }}>
        {permissionId ? (
          <>
            {needsHold ? (
              <Btn c={c} compact kind="primary" icon="Hand" label={t("Hold to allow")} title={t("Press and hold to allow.")} disabled={busy} onPressIn={holdStart} onPressOut={holdEnd} />
            ) : (
              <Btn c={c} compact kind="primary" label={t("Allow")} disabled={busy} onPress={() => decide("allow")} />
            )}
            <Btn c={c} compact kind="outline" label={t("Deny")} disabled={busy} onPress={() => decide("deny")} />
          </>
        ) : null}
        {choices?.map((ch) => (
          <Btn key={ch.letter} c={c} compact kind={ch.recommended ? "primary" : "outline"} label={`${ch.letter}. ${ch.text}`.slice(0, 60)} disabled={busy || choiceSent} onPress={() => pick(ch.letter)} />
        ))}
        <Btn c={c} compact label={t("Open")} icon="ArrowUpRight" onPress={() => open(agentRef)} />
      </View>
    </View>
  );
}, sameRow);

export const WorkingRow = memo(function WorkingRow({ c, agentRef, open, active, reg }: RowProps) {
  const { a, project } = useRow(agentRef);
  const now = useNow();
  const slot = useRowSlot(reg, agentRef.key);
  const node = useRef<unknown>(null);
  if (!a) {
    slot.current = null;
    return null;
  }
  slot.current = { kind: "plain", choices: 0, node, run: (action) => void (action.type === "open" && open(agentRef)) };
  const crew = crewOf(a);
  return (
    <View ref={node as never}>
      <PressRow c={c} onPress={() => open(agentRef)} active={active || undefined} label={`${a.title}, ${t("Working")}`}>
        <Dot color={c.foregroundMuted} />
        <T c={c} lines={1} weight="500" style={{ flexShrink: 1 }}>
          {a.title}
        </T>
        <View style={{ flex: 1 }} />
        <Meta c={c} parts={[crew, modelOf(a), project, ago(a.at, now)]} />
      </PressRow>
      {hiveMeta(a.metadata) ? <HiveLine c={c} id={hiveMeta(a.metadata)!.id} workspaceId={a.workspaceId} /> : null}
    </View>
  );
}, sameRow);

/** The steps Retry runs again: failed, skipped behind a failed one, or queued again by a restart (Hives.retry). */
export const retryable = (hive: Pick<HiveView, "state" | "steps">): number =>
  hive.state === "done" || HIVE_LIVE_STATES.includes(hive.state) ? 0 : hive.steps.filter((s) => s.state === "failed" || s.state === "skipped" || (hive.state === "stopped" && s.state === "wait")).length;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * A swarm on Home (2.0.1: found by its id, so it shows while the workers build in their own
 * workspaces): progress, Stop while it runs, Retry for the steps that failed once it ended, and each
 * step with its diff.
 */
export function HiveLine({ c, id, workspaceId }: { c: C; id: string; workspaceId: string }) {
  const read = useRpc(hiveRead);
  const stop = useRpc(hiveStop);
  const retry = useRpc(hiveRetry);
  const toast = useToast();
  const [hive, setHive] = useState<HiveView | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const settled = !!hive && !HIVE_LIVE_STATES.includes(hive.state);
  const alive = useRef(true);
  // Set again on every mount: an effect that runs a second time (strict mode, a remount) must not leave it off.
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const refresh = () =>
    void read({ id, workspaceId })
      .then((r) => alive.current && setHive(r.hive))
      .catch(() => undefined);
  useEvery(refresh, settled ? null : 5_000, [id, workspaceId]);
  if (!hive) return null;
  const done = hive.steps.filter((s) => s.state === "ok" || s.state === "skipped").length;
  const failed = hive.steps.filter((s) => s.state === "failed").length;
  const again = retryable(hive);
  const act = (run: () => Promise<{ ok: boolean; message: string }>) => {
    if (busy) return;
    setBusy(true);
    run()
      .then((r) => (r.ok ? toast.show(t(r.message)) : toast.error(t(r.message))))
      .catch((e: unknown) => toast.error(errText(e)))
      .finally(() => {
        if (!alive.current) return;
        setBusy(false);
        refresh();
      });
  };
  return (
    <View style={{ paddingLeft: 23, paddingBottom: 4, gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Meter c={c} pct={hive.steps.length ? (done / hive.steps.length) * 100 : 0} width={80} color={c.accent} />
        <T c={c} size="small" muted style={tnum}>
          {[t(hive.state === "checking" ? "merging" : hive.state), hive.steps.length ? t("{done}/{total} tasks", { done, total: hive.steps.length }) : null, failed ? `${failed} ${t("failed")}` : null].filter(Boolean).join("  ·  ")}
        </T>
        {HIVE_LIVE_STATES.includes(hive.state) ? <Btn c={c} compact label={t("Stop")} icon="Square" disabled={busy} onPress={() => act(() => stop({ id: hive.id }))} /> : null}
        {again ? <Btn c={c} compact label={t("Retry {n}", { n: again })} icon="RotateCw" disabled={busy} onPress={() => act(() => retry({ id: hive.id }))} /> : null}
        {hive.steps.length ? <Btn c={c} compact label={open ? t("Hide steps") : t("Steps")} icon={open ? "ChevronUp" : "ChevronDown"} onPress={() => setOpen((v) => !v)} /> : null}
      </View>
      {open ? hive.steps.map((s, i) => <HiveStepRow key={i} c={c} id={hive.id} step={s} index={i} />) : null}
    </View>
  );
}

const STEP_LABEL: Readonly<Record<HiveStep["state"], string>> = { wait: "waiting", run: "building", check: "checking", ok: "merged", failed: "failed", skipped: "skipped" };

/** One step: its state, what it does, the model on it, and its diff on a tap (a step that never started has none). */
export function HiveStepRow({ c, id, step, index }: { c: C; id: string; step: HiveStep; index: number }) {
  const [diff, setDiff] = useState(false);
  const tone = step.state === "ok" ? c.statusSuccess : step.state === "failed" ? c.statusDanger : step.state === "run" || step.state === "check" ? c.statusWarning : c.foregroundMuted;
  const started = step.state !== "wait" && step.state !== "skipped";
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Dot color={tone} hollow={!started} />
        <T c={c} size="small" lines={1} style={{ flexShrink: 1 }}>
          {`${index + 1}. ${step.text}`}
        </T>
        <T c={c} size="tiny" muted lines={1}>
          {[t(STEP_LABEL[step.state]), step.model].filter(Boolean).join(" · ")}
        </T>
        <View style={{ flex: 1 }} />
        {started ? <Btn c={c} compact label={diff ? t("Hide diff") : t("Diff")} icon="FileDiff" onPress={() => setDiff((v) => !v)} /> : null}
      </View>
      {diff ? <HiveStepDiff c={c} id={id} index={index} /> : null}
    </View>
  );
}

const DIFF_LINES = 80;

/** A step's diff against its base, as the daemon caps it; the first lines, the rest one tap away in the step's own workspace. */
export function HiveStepDiff({ c, id, index }: { c: C; id: string; index: number }) {
  const read = useRpc(hiveStepDiff);
  const [state, setState] = useState<{ files: Array<{ path: string; adds: number; dels: number }>; patch: string; more: boolean } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    read({ id, stepIndex: index })
      .then((r) => {
        if (!live) return;
        if (!r.ok || !r.diff) return setState({ error: t(r.message || "No diff for this step.") });
        const lines = r.diff.patch.split("\n");
        setState({ files: r.diff.files, patch: lines.slice(0, DIFF_LINES).join("\n"), more: lines.length > DIFF_LINES || !!r.diff.truncated });
      })
      .catch((e: unknown) => live && setState({ error: errText(e) }));
    return () => void (live = false);
  }, [id, index]);
  if (!state) {
    return (
      <T c={c} size="tiny" muted style={{ paddingLeft: 15 }}>
        {t("Reading the diff…")}
      </T>
    );
  }
  if ("error" in state) {
    return (
      <T c={c} size="tiny" muted style={{ paddingLeft: 15 }}>
        {state.error}
      </T>
    );
  }
  if (!state.files.length) {
    return (
      <T c={c} size="tiny" muted style={{ paddingLeft: 15 }}>
        {t("No changes in this step.")}
      </T>
    );
  }
  return (
    <View style={{ marginLeft: 15, padding: 8, borderRadius: 6, backgroundColor: alpha(c.foreground, 0.05), gap: 2 }}>
      {state.files.map((f) => (
        <T key={f.path} c={c} size="tiny" mono lines={1}>
          {`+${f.adds} −${f.dels}  ${f.path}`}
        </T>
      ))}
      <T c={c} size="tiny" mono muted selectable style={{ marginTop: 4 }}>
        {state.patch}
      </T>
      {state.more ? (
        <T c={c} size="tiny" muted>
          {t("Diff cut short: open the step's workspace for all of it.")}
        </T>
      ) : null}
    </View>
  );
}

export const DoneRow = memo(function DoneRow({ c, agentRef, open, active, reg }: RowProps) {
  const { a, project, wsRef } = useRow(agentRef);
  useSeenVersion();
  const now = useNow();
  const archive = useUndoArchive(wsRef);
  const [hover, setHover] = useState(false);
  const focus = useFocusWithin();
  const slot = useRowSlot(reg, agentRef.key);
  const node = useRef<unknown>(null);
  if (!a || archive.state !== "idle") {
    slot.current = null;
    return a ? <ArchivedRow c={c} state={archive.state} onUndo={archive.undo} inset={8} /> : null;
  }
  const view = agentView(a);
  const at = activityOf({ lastActivityAt: a.at });
  // The same rule as the sidebar: unread until you open it here or in the app, not only until Paseo's flag clears.
  const unread = phaseOf({ view, at, seenAt: seen.get(agentRef.key), topLevel: true }) === "unread";
  const meta = <Meta c={c} parts={[modelOf(a), project, ago(a.at, now)]} />;
  // A finished swarm keeps its line here: what merged, and Retry for the steps that didn't (2.0.1).
  const swarm = hiveMeta(a.metadata);
  const archiveBtn = wsRef ? <Btn c={c} compact icon="Archive" title={t("Archive")} onPress={archive.begin} /> : null;
  const press = () => {
    seen.mark(agentRef.key, at);
    open(agentRef);
  };
  slot.current = { kind: "plain", choices: 0, node, run: (action) => void (action.type === "open" && press()) };
  return (
    <View ref={node as never} {...focus.props}>
      <PressRow c={c} onPress={press} onHover={setHover} active={active || undefined} label={unread ? `${a.title}, ${t("Unread")}` : a.title} style={{ alignItems: "flex-start", paddingVertical: 6 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <T c={c} lines={1} weight={unread ? "600" : "400"} style={{ flexShrink: 1 }}>
              {a.title}
            </T>
            <View style={{ flex: 1 }} />
            {canHover ? ((hover || focus.within) && archiveBtn ? archiveBtn : meta) : (
              <>
                {meta}
                {archiveBtn}
              </>
            )}
          </View>
          {view.recap?.gist ? (
            <T c={c} size="small" muted lines={2}>
              {view.recap.gist}
            </T>
          ) : null}
        </View>
      </PressRow>
      {swarm?.role === "planner" ? <HiveLine c={c} id={swarm.id} workspaceId={a.workspaceId} /> : null}
    </View>
  );
}, sameRow);
