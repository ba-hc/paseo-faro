import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { quietFinish } from "./done";

/**
 * A roll-up push every few hours: what waits on you, what failed, what finished unread. It makes
 * no model call, says nothing when nothing changed since the last one, and keeps quiet at night.
 */

type Note = { title: string; body: string; key: string; open: { type: "screen"; screenId: string } };

export type DigestAgent = {
  id: string;
  title?: string | null;
  cwd: string;
  status?: string;
  requiresAttention?: boolean;
  attentionReason?: "finished" | "error" | "permission" | null;
  background?: boolean;
  archivedAt?: string | null;
  parentAgentId?: string | null;
  metadata?: Record<string, unknown> | null;
  pendingPermissions?: unknown[] | null;
  attentionTimestamp?: string | null;
  updatedAt?: string;
  labels?: Record<string, string>;
};

type Kind = "needs" | "failed" | "done";
type Item = { id: string; kind: Kind; line: string; stamp: string; at: string };

const LINES = 6;
const LINE_MAX = 90;
const ORDER: Record<Kind, number> = { needs: 0, failed: 1, done: 2 };
/** An unread finish older than this is no longer news; it stays in Mission Control. */
const DONE_WINDOW_MS = 24 * 3_600_000;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

const folder = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** What a scheduled run left, once Faro checked it (no change: archived, never listed). A Someday run (quota harvest) leaves the same. */
type ScheduleResult = { commits?: number; dirty?: number; verdict?: string };
function scheduleResult(a: DigestAgent): ScheduleResult | null {
  const raw = a.metadata?.["faro.schedule.result"] ?? a.metadata?.["faro.harvest.result"];
  return raw && typeof raw === "object" ? (raw as ScheduleResult) : null;
}

function kindOf(a: DigestAgent, now: number): Kind | null {
  if (a.status === "error" || a.attentionReason === "error") return "failed";
  if ((a.pendingPermissions?.length ?? 0) > 0 || a.attentionReason === "permission" || waitsOnAnswer(a)) return "needs";
  if (!a.requiresAttention || a.attentionReason !== "finished") return null;
  const at = Date.parse(a.attentionTimestamp ?? a.updatedAt ?? "");
  if (Number.isFinite(at) && now - at > DONE_WINDOW_MS) return null;
  // Scheduled jobs push nothing when they finish: the digest is where their changes show up.
  const scheduled = scheduleResult(a);
  if (scheduled) return scheduled.verdict === "check fails" ? "failed" : "done";
  const quiet = quietFinish({ parentAgentId: a.parentAgentId ?? null, background: !!a.background, metadata: a.metadata ?? {} });
  return quiet ? null : "done";
}

function scheduleLine(r: ScheduleResult): string {
  const commits = r.commits ?? 0;
  const dirty = r.dirty ?? 0;
  const work = [commits ? `${commits} commit${commits === 1 ? "" : "s"}` : null, dirty ? `${dirty} uncommitted` : null].filter(Boolean).join(", ");
  return `${work || "changes"} on its branch, ${r.verdict ?? "not checked"}`;
}

function itemOf(a: DigestAgent, kind: Kind): Item {
  const recap = readRecap(a.metadata ?? null);
  const scheduled = kind !== "needs" ? scheduleResult(a) : null;
  const name = `${a.title?.trim() || "Agent"} · ${folder(a.cwd)}`;
  const what = scheduled
    ? scheduleLine(scheduled)
    : kind === "failed"
      ? "failed"
      : kind === "needs"
        ? recap?.question ?? ((a.pendingPermissions?.length ?? 0) > 0 || a.attentionReason === "permission" ? "wants permission" : "asks you to choose")
        : recap?.question ?? (recap?.next ? `Next: ${recap.next}` : recap?.gist ?? "finished");
  return {
    id: a.id,
    kind,
    line: clip(`${name}: ${what}`, LINE_MAX),
    stamp: `${a.id}:${kind}:${recap?.at ?? ""}`,
    at: a.attentionTimestamp ?? a.updatedAt ?? "",
  };
}

export type Digest = { title: string; body: string; fingerprint: string; pending: number; working: number };

export function digestOf(agents: readonly DigestAgent[], now = Date.now()): Digest {
  const live = agents.filter((a) => !a.archivedAt && !a.background);
  const items = live
    .map((a) => ({ a, kind: kindOf(a, now) }))
    .filter((x): x is { a: DigestAgent; kind: Kind } => x.kind !== null)
    .map(({ a, kind }) => itemOf(a, kind))
    // Needs you first, then failures, then finishes; newest first within each.
    .sort((x, y) => ORDER[x.kind] - ORDER[y.kind] || y.at.localeCompare(x.at));
  const working = live.filter((a) => a.status === "running" && !a.parentAgentId).length;
  const count = (k: Kind) => items.filter((i) => i.kind === k).length;
  const parts = [
    count("needs") ? `${count("needs")} need you` : null,
    count("failed") ? `${count("failed")} failed` : null,
    count("done") ? `${count("done")} finished` : null,
  ].filter((p): p is string => !!p);
  const tail = working ? `${working} working` : null;
  const shown = items.slice(0, items.length > LINES ? LINES - 1 : LINES).map((i) => i.line);
  if (items.length > shown.length) shown.push(`+${items.length - shown.length} more`);
  return {
    title: parts.length ? [...parts, tail].filter(Boolean).join(" · ") : "All clear",
    body: shown.length ? shown.join("\n") : working ? `Nothing waits on you. ${working} working.` : "Nothing waits on you.",
    fingerprint: items.map((i) => i.stamp).sort().join("|"),
    pending: items.length,
    working,
  };
}

/** 22:00 to 08:00 in the user's zone; the server's own zone when none is known. */
export function isNight(now: number, timeZone: string): boolean {
  let hour: number;
  try {
    hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) }).format(new Date(now)));
  } catch {
    hour = new Date(now).getHours();
  }
  return hour >= 22 || hour < 8;
}

async function listAgents(paseo: PaseoApi): Promise<DigestAgent[]> {
  const agents: DigestAgent[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) agents.push(entry.agent as unknown as DigestAgent);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return agents;
}

export type DigestResult = { sent: boolean; message: string };

export class Digests {
  private lastAt: number;
  private lastPrint = "";
  private running = false;
  private readonly send: (note: Note) => Promise<void>;
  private readonly now: () => number;

  private readonly store: { get(key: string): unknown; set(key: string, value: string | number): void } | null;

  constructor(
    send: (note: Note) => Promise<void>,
    now: () => number = Date.now,
    store: { get(key: string): unknown; set(key: string, value: string | number): void } | null = null,
  ) {
    this.send = send;
    this.now = now;
    this.store = store;
    // No digest right after a reload: the first one waits a full period. With a store, the last
    // send survives restarts and sleep, so waking up neither resets the wait nor sends twice.
    this.lastAt = now();
    this.restore();
  }

  /** Reads the last send back from the store (call again once it has loaded). */
  restore(): void {
    const at = Number(this.store?.get("digest.lastAt"));
    if (Number.isFinite(at) && at > 0 && at <= this.now()) this.lastAt = at;
    const print = this.store?.get("digest.lastPrint");
    if (typeof print === "string") this.lastPrint = print;
  }

  async tick(paseo: PaseoApi, values: FaroValues | null, force = false): Promise<DigestResult> {
    if (this.running) return { sent: false, message: "Already running." };
    const hours = values?.digestHours ?? 0;
    const at = this.now();
    if (!force) {
      if (hours <= 0) return { sent: false, message: "Off." };
      if (at - this.lastAt < hours * 3_600_000) return { sent: false, message: "Too soon." };
      if (values?.digestQuiet !== false && isNight(at, values?.timeZone ?? "")) return { sent: false, message: "Night." };
    }
    this.running = true;
    try {
      const digest = digestOf(await listAgents(paseo), at);
      if (!force && digest.pending === 0) return { sent: false, message: "Nothing pending." };
      if (!force && digest.fingerprint === this.lastPrint) return { sent: false, message: "Nothing new." };
      await this.send({
        title: digest.title,
        body: digest.body,
        key: `digest:${at}`,
        open: { type: "screen", screenId: "mission" },
      });
      this.lastAt = at;
      this.lastPrint = digest.fingerprint;
      this.store?.set("digest.lastAt", at);
      this.store?.set("digest.lastPrint", digest.fingerprint);
      return { sent: true, message: digest.title };
    } finally {
      this.running = false;
    }
  }
}
