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
import { HIVE_META, hiveRead, hiveStop, type HiveView } from "../shared/hive";
import { WAITING_LABEL } from "../shared/waiting";
import { agentView, isTopLevel, statusColor, useEvery, useNow } from "./data";
import { ago, t } from "./i18n";
import { Btn, Dot, Meter, T, alpha, canHover, isWeb, useFocusWithin, type C } from "./kit";
import { activityOf, phaseOf, seen } from "./lifecycle";
import { NO_CURSOR, ignoreKey, keyAction, resolveCursor, stepCursor, type Cursor, type NodeLike, type QueueAction, type QueueKind } from "./queue-keys";
import { ArchivedRow, PressRow, tnum, useSeenVersion, useUndoArchive } from "./thread-ui";

const DAY = 24 * 3600 * 1000;
export const last = (a: PluginAgentSnapshot) => activityOf(a);
export const byLast = (a: PluginAgentSnapshot, b: PluginAgentSnapshot) => last(b) - last(a);

export const isNeeds = (a: PluginAgentSnapshot) => !a.background && a.status !== "closed" && ["needs", "failed"].includes(agentView(a).status);
export const isRunning = (a: PluginAgentSnapshot) => isTopLevel(a) && agentView(a).status === "running";
export const isDone = (a: PluginAgentSnapshot) => {
  if (!isTopLevel(a)) return false;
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
  const permissionId = view.waiting?.kind === "permission" || view.waiting?.kind === "plan" ? view.waiting.id : undefined;
  const choices = !view.waiting && view.recap?.choices?.length ? view.recap.choices.slice(0, 4) : null;
  // Sent and not yet closed by the agent: the answer is in, and a second tap or digit would send it again.
  const recapAt = view.recap?.at ?? null;
  const choiceSent = !!choices && sentAt !== null && sentAt === recapAt;
  const decide = (action: "allow" | "deny") => {
    if (permissionId) void act(() => answer({ agentId: a.id, requestId: permissionId, action }));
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
      else if (action.type === "allow" || action.type === "deny") decide(action.type);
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
            <Btn c={c} compact kind="primary" label={t("Allow")} disabled={busy} onPress={() => decide("allow")} />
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
      {a.metadata[HIVE_META] ? <HiveLine c={c} workspaceId={a.workspaceId} /> : null}
    </View>
  );
}, sameRow);

function HiveLine({ c, workspaceId }: { c: C; workspaceId: string }) {
  const read = useRpc(hiveRead);
  const stop = useRpc(hiveStop);
  const [hive, setHive] = useState<HiveView | null>(null);
  const settled = hive?.state === "done" || hive?.state === "partial" || hive?.state === "failed" || hive?.state === "stopped";
  const alive = useRef(true);
  // Set again on every mount: an effect that runs a second time (strict mode, a remount) must not leave it off.
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  useEvery(
    () =>
      void read({ workspaceId })
        .then((r) => alive.current && setHive(r.hive))
        .catch(() => undefined),
    settled ? null : 5_000,
    [workspaceId],
  );
  if (!hive) return null;
  const done = hive.steps.filter((s) => s.state === "ok" || s.state === "skipped").length;
  const failed = hive.steps.filter((s) => s.state === "failed").length;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 23, paddingBottom: 4 }}>
      <Meter c={c} pct={hive.steps.length ? (done / hive.steps.length) * 100 : 0} width={80} />
      <T c={c} size="small" muted style={tnum}>
        {[t(hive.state === "checking" ? "merging" : hive.state), hive.steps.length ? t("{done}/{total} tasks", { done, total: hive.steps.length }) : null, failed ? `${failed} ${t("failed")}` : null].filter(Boolean).join("  ·  ")}
      </T>
      {hive.state === "planning" || hive.state === "building" || hive.state === "checking" ? <Btn c={c} compact label={t("Stop")} onPress={() => void stop({ id: hive.id }).catch(() => undefined)} /> : null}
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
    </View>
  );
}, sameRow);
