/**
 * What the inbox shows, worked out from an agent's snapshot: the kind of decision it waits on,
 * since when, and how loud it is. Pure (no React), so the tests can run it.
 */
import { LIMIT_OPEN_META } from "../shared/contracts";
import { inboxGroup, inboxOrder, levelFor, type AlertType, type InboxGroup, type Level, type LevelDefaults, type LevelRule, type Wake } from "../shared/interrupt";
import { asksUser, readRecap, waitsOnAnswer } from "../shared/recap";
import { readFailed, readSnooze, readWaiting, readWake, type Waiting } from "../shared/waiting";

/** The slice of an agent snapshot this reads. */
export type AgentLike = {
  id: string;
  status: string;
  attentionReason: string | null;
  lastActivityAt: string;
  title: string | null;
  metadata: Readonly<Record<string, unknown>>;
  parentAgentId?: string | null;
  labels?: Readonly<Record<string, string>>;
  background?: boolean;
};

/** The kind of decision an agent that needs you waits on. */
export function itemType(agent: AgentLike, waiting: Waiting | null = readWaiting(agent.metadata)): AlertType {
  if (waiting) return waiting.type ?? (waiting.kind === "plan" ? "plan" : waiting.kind === "question" ? "question" : "permission");
  if (agent.status === "error" || agent.attentionReason === "error") return typeof agent.metadata[LIMIT_OPEN_META] === "string" ? "limit" : "failure";
  if (waitsOnAnswer(agent as never)) return "question";
  if (agent.attentionReason === "permission") return "permission";
  return "question";
}

/** When the wait began: the mark's own time, the question's turn, else the last activity. */
export function itemSince(agent: AgentLike, waiting: Waiting | null = readWaiting(agent.metadata)): string {
  if (waiting?.at) return waiting.at;
  const recap = readRecap(agent.metadata);
  if (recap && asksUser(recap) && recap.at) return recap.at;
  return agent.lastActivityAt;
}

/**
 * What the list keeps per agent, packed into a group key: the host's queries hand back refs, and
 * a key per agent is how one query carries what sorting and grouping need.
 */
/** `l`: the request would complete the Rule of Two (1.13), so its notice says it could leak data. */
export type Packed = { id: string; t: AlertType; s: string; w: string; z: Wake | null; n: string | null; x?: boolean; l?: boolean };

export function pack(agent: AgentLike, workspaceKey: string): string {
  const waiting = readWaiting(agent.metadata);
  const p: Packed = { id: agent.id, t: itemType(agent, waiting), s: itemSince(agent, waiting), w: workspaceKey, z: readSnooze(agent.metadata)?.wake ?? null, n: agent.title };
  if (waiting?.taint) p.l = true;
  // Settled or ignored, and nothing has changed since: it isn't on the list.
  if (isSettled(agent)) p.x = true;
  return JSON.stringify(p);
}

export function unpack(key: string): Packed | null {
  try {
    const p = JSON.parse(key) as Partial<Packed>;
    if (typeof p.id !== "string" || typeof p.t !== "string" || typeof p.s !== "string" || typeof p.w !== "string") return null;
    return { id: p.id, t: p.t as AlertType, s: p.s, w: p.w, z: p.z ? readWake(p.z) : null, n: typeof p.n === "string" ? p.n : null, ...(p.x === true ? { x: true } : {}), ...(p.l === true ? { l: true } : {}) };
  } catch {
    return null;
  }
}

export type Project = { id: string; name: string };

export type InboxItem = {
  id: string;
  type: AlertType;
  group: InboxGroup;
  level: Level;
  reason: string;
  vars?: Record<string, string>;
  /** The level is one you set (a rule or your per-type choice). */
  mine: boolean;
  since: string;
  title: string | null;
  workspaceKey: string;
  project: Project | null;
  snooze: Wake | null;
  /** The request would complete the Rule of Two: untrusted content, a secret and a way out. */
  leak?: boolean;
};

export function toItems(
  packed: readonly Packed[],
  projects: ReadonlyMap<string, Project>,
  rules: readonly LevelRule[],
  defaults: LevelDefaults,
): { open: InboxItem[]; snoozed: InboxItem[] } {
  const all = packed.filter((p) => !p.x).map((p): InboxItem => {
    const project = projects.get(p.w) ?? null;
    const pick = levelFor(p.t, project?.id, rules, defaults, project?.name);
    return {
      id: p.id,
      type: p.t,
      group: inboxGroup(p.t),
      level: pick.level,
      reason: pick.reason,
      ...(pick.vars ? { vars: pick.vars } : {}),
      mine: pick.mine,
      since: p.s,
      title: p.n,
      workspaceKey: p.w,
      project,
      snooze: p.z,
      ...(p.l ? { leak: true } : {}),
    };
  });
  const open = inboxOrder(all.filter((i) => !i.snooze));
  const snoozed = all.filter((i) => !!i.snooze).sort((a, b) => wakeOrder(a.snooze!) - wakeOrder(b.snooze!));
  return { open, snoozed };
}

/** Time wakes by time; event wakes after them, in a fixed order. */
function wakeOrder(w: Wake): number {
  if (w.kind === "time") return Date.parse(w.at);
  return Number.MAX_SAFE_INTEGER - (w.kind === "turn" ? 4 : w.kind === "checks" ? 3 : w.kind === "merge" ? 2 : 1);
}

/** The order the groups are drawn in. */
export const GROUP_ORDER: readonly InboxGroup[] = ["approvals", "questions", "failures"];

/** Process mode's next position after answering or skipping `index` of `count`. */
export function nextIndex(index: number, count: number, step: 1 | -1): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index + step));
}

/**
 * Busy, as Faro reads it: typed in the last 2.6 s, or working through the inbox. Notices that can
 * wait hold until neither is true.
 */
export const TYPING_HOLD_MS = 2_600;
export const isTyping = (lastKeyAt: number, now: number): boolean => now - lastKeyAt < TYPING_HOLD_MS;

// ── Settle and ignore ─────────────────────────────────────────────────────────────────────────

/** Set on an agent you settled or ignored: it leaves the inbox until what it waits on changes. */
export const SETTLED_META = "faro.settled";
/**
 * `settle`: you dealt with it elsewhere, so it also counts as read. `ignore`: leave it as it is and
 * stop telling me. Both lapse the same way: when the thread asks, fails or starts something new.
 */
export type Settled = { kind: "settle" | "ignore"; key: string; at: string };

export function readSettled(metadata: Readonly<Record<string, unknown>> | null | undefined): Settled | null {
  const raw = metadata?.[SETTLED_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { kind?: unknown; key?: unknown; at?: unknown };
  if ((r.kind !== "settle" && r.kind !== "ignore") || typeof r.key !== "string" || typeof r.at !== "string") return null;
  return { kind: r.kind, key: r.key, at: r.at };
}

/**
 * What the thread is waiting on right now, as a short string: its status, why it needs you, the
 * request it asks (a permission's id, a question's turn) and the failure it ended on. Writing our
 * own metadata moves the agent's timestamps, so none of those are in it. When it changes, the
 * thread has something new to say and a settled or ignored mark no longer applies.
 */
export function stateKey(agent: AgentLike): string {
  const waiting = readWaiting(agent.metadata);
  const recap = readRecap(agent.metadata);
  return [
    agent.status,
    agent.attentionReason ?? "",
    waiting ? `${waiting.kind}:${waiting.id ?? waiting.title ?? ""}` : "",
    recap && asksUser(recap) ? (recap.at ?? "ask") : "",
    readFailed(agent.metadata)?.at ?? "",
  ].join("|");
}

/** Settled or ignored, and nothing it waits on has changed since. */
export function isSettled(agent: AgentLike): boolean {
  const mark = readSettled(agent.metadata);
  return !!mark && mark.key === stateKey(agent);
}

/** The mark to write for `kind`, now. */
export function settledValue(kind: Settled["kind"], agent: AgentLike, now: Date = new Date()): Settled & { v: 1 } {
  return { kind, key: stateKey(agent), at: now.toISOString(), v: 1 };
}
