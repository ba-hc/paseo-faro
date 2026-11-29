/**
 * Set on an agent while it waits on you mid-turn: a permission, a plan approval or a question.
 * Paseo shows plugin clients no pending permissions, so the server mirrors them here.
 */
export const WAITING_META = "faro.waiting";

export type WaitingKind = "plan" | "question" | "permission";
/** `at` is when the wait began; writing metadata moves the agent's own timestamps. */
/** `v`: schema version in metadata. */
export type Waiting = { kind: WaitingKind; title?: string; at?: string; v?: 1 };

export const WAITING_LABEL: Record<WaitingKind, string> = { plan: "Plan approval", question: "Question", permission: "Permission" };

/** Paseo's request kinds folded into the three that matter to a person. */
export function waitingKind(kind: string | null | undefined): WaitingKind {
  return kind === "plan" ? "plan" : kind === "question" ? "question" : "permission";
}

const RANK: Record<WaitingKind, number> = { plan: 0, question: 1, permission: 2 };
const TITLE_MAX = 120;

/** The wait to show when several are open: a plan, then a question, then a tool. */
export function pickWaiting(requests: ReadonlyArray<{ kind?: string | null; title?: string | null }>): Waiting | null {
  if (!requests.length) return null;
  const best = [...requests].sort((a, b) => RANK[waitingKind(a.kind)] - RANK[waitingKind(b.kind)])[0]!;
  const title = best.title?.trim().replace(/\s+/g, " ");
  const kind = waitingKind(best.kind);
  if (!title) return { kind };
  return { kind, title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title };
}

export function readWaiting(metadata: Readonly<Record<string, unknown>> | null | undefined): Waiting | null {
  const raw = metadata?.[WAITING_META];
  if (!raw || typeof raw !== "object") return null;
  const { kind, title, at } = raw as { kind?: unknown; title?: unknown; at?: unknown };
  if (kind !== "plan" && kind !== "question" && kind !== "permission") return null;
  return {
    kind,
    ...(typeof title === "string" && title ? { title } : {}),
    ...(typeof at === "string" && at ? { at } : {}),
  };
}

/** Same wait, whenever it began. */
export const sameWaiting = (a: Waiting | null, b: Waiting | null) => a?.kind === b?.kind && a?.title === b?.title;
