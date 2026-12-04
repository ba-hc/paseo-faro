import type { PaseoApi } from "./paseo";
import { RECAP_META, readRecap, waitsOnAnswer } from "../shared/recap";
import { inBatches } from "./batch";
import { WAITING_META, pickRequest, pickWaiting, readWaiting, sameWaiting, type Waiting, type WaitingDetail } from "../shared/waiting";

/** Paseo's permission request; only id, kind and title are needed, the rest feeds `enrich`. */
export type Request = {
  id: string;
  kind?: string | null;
  title?: string | null;
  name?: string | null;
  detail?: unknown;
  actions?: unknown;
};

/** Where the agent works, for `enrich`. */
export type WaitContext = { cwd?: string | null; workspaceId?: string | null };

/** Adds what the card needs to answer in place: the command, its risk, the rule it would make. */
export type Enrich = (paseo: PaseoApi, agentId: string, request: Request, context: WaitContext) => Promise<WaitingDetail | null>;

type Listed = {
  id: string;
  status?: string;
  background?: boolean;
  parentAgentId?: string | null;
  labels?: Record<string, string>;
  archivedAt?: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  metadata?: Record<string, unknown> | null;
  pendingPermissions?: Request[] | null;
};

const RECONCILE_CONCURRENCY = 5;

/**
 * Keeps `faro.waiting` in step with each agent's open permission requests. The hooks keep it
 * live; `reconcile` repairs what a daemon restart or a missed hook left behind.
 */
export class Waits {
  private open = new Map<string, Map<string, Request>>();
  private shown = new Map<string, Waiting | null>();
  private since = new Map<string, string>();
  private context = new Map<string, WaitContext>();
  /** One write at a time per agent: each reads the latest state, so the last to land is right. */
  private chains = new Map<string, Promise<void>>();
  private readonly enrich: Enrich | null;

  constructor(enrich: Enrich | null = null) {
    this.enrich = enrich;
  }

  /**
   * Queues a metadata write behind the agent's earlier ones. A permission opened and resolved in
   * quick succession (or a reconcile racing a hook) can't land out of order and leave a stale mark.
   */
  private write(paseo: PaseoApi, agentId: string): Promise<void> {
    const prev = this.chains.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.writeNow(paseo, agentId));
    this.chains.set(agentId, next);
    const clear = () => {
      if (this.chains.get(agentId) === next) this.chains.delete(agentId);
    };
    next.then(clear, clear);
    return next;
  }

  async request(paseo: PaseoApi, agentId: string, request: Request, context?: WaitContext): Promise<void> {
    if (context) this.context.set(agentId, context);
    let requests = this.open.get(agentId);
    if (!requests) this.open.set(agentId, (requests = new Map()));
    requests.set(request.id, request);
    await this.write(paseo, agentId);
  }

  async resolve(paseo: PaseoApi, agentId: string, requestId: string): Promise<void> {
    this.open.get(agentId)?.delete(requestId);
    await this.write(paseo, agentId);
  }

  /** A turn that ended isn't waiting on anything. */
  async settle(paseo: PaseoApi, agentId: string, metadata: Readonly<Record<string, unknown>> | null | undefined): Promise<void> {
    this.open.delete(agentId);
    if (!this.shown.get(agentId) && !readWaiting(metadata)) {
      // No mark to clear, but a wait that began earlier must not time the next one.
      this.since.delete(agentId);
      return;
    }
    await this.write(paseo, agentId);
  }

  forget(agentId: string): void {
    this.open.delete(agentId);
    this.shown.delete(agentId);
    this.since.delete(agentId);
    this.context.delete(agentId);
  }

  /** Writes the agent's mark again, so a level or rule you changed shows on its card. */
  async refresh(paseo: PaseoApi, agentId: string): Promise<void> {
    if (!this.open.get(agentId)?.size) return;
    await this.write(paseo, agentId);
  }

  /** Agents with an open request, for a refresh after a setting changed. */
  waiting(): string[] {
    return [...this.open.entries()].filter(([, r]) => r.size > 0).map(([id]) => id);
  }

  /**
   * Rewrites the mark wherever it disagrees with the daemon. With `announce`, also rewrites marks
   * that agree, and the recap of agents idle on a question: the app caches agents without
   * metadata, so a client that just loaded only sees it when it changes. Returns the agents it wrote.
   */
  async reconcile(paseo: PaseoApi, announce = false): Promise<string[]> {
    const agents: Listed[] = [];
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const entry of page.entries) agents.push(entry.agent as Listed);
      cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    } while (cursor);
    // State is settled first, in order; the writes then go out a few at a time. Each agent has
    // one write here and its own queue, so running them side by side can't reorder an agent's marks.
    const jobs: Array<() => Promise<string | null>> = [];
    for (const a of agents) {
      if (a.archivedAt) {
        // An archive removed the agent from the daemon; its waiting bookkeeping goes with it.
        this.open.delete(a.id);
        this.shown.delete(a.id);
        this.since.delete(a.id);
        this.context.delete(a.id);
        continue;
      }
      if (a.cwd || a.workspaceId) this.context.set(a.id, { cwd: a.cwd ?? null, workspaceId: a.workspaceId ?? null });
      const pending = a.pendingPermissions ?? [];
      if (pending.length) this.open.set(a.id, new Map(pending.map((r) => [r.id, r])));
      else this.open.delete(a.id);
      const want = pickWaiting(pending);
      const have = readWaiting(a.metadata);
      if (want && have?.at && !this.since.has(a.id)) this.since.set(a.id, have.at);
      if (sameWaiting(want, have) && !(announce && want)) {
        if (!announce || !waitsOnAnswer(a)) continue;
        jobs.push(async () => {
          try {
            // Same value, so nothing changes but the app hears about it.
            await paseo.agents.ref(a.id).setMetadata({ [RECAP_META]: readRecap(a.metadata) });
            return a.id;
          } catch (error) {
            console.error(`Faro: recap ${a.id.slice(0, 8)}:`, error);
            return null;
          }
        });
        continue;
      }
      jobs.push(async () => {
        try {
          await this.write(paseo, a.id);
          return a.id;
        } catch (error) {
          console.error(`Faro: waiting mark ${a.id.slice(0, 8)}:`, error);
          return null;
        }
      });
    }
    const results = await inBatches(jobs, RECONCILE_CONCURRENCY);
    return results.filter((id): id is string => !!id);
  }

  private async writeNow(paseo: PaseoApi, agentId: string): Promise<void> {
    const requests = this.open.get(agentId);
    const list = [...(requests?.values() ?? [])];
    const want = pickWaiting(list);
    if (want) {
      want.at = this.since.get(agentId) ?? new Date().toISOString();
      this.since.set(agentId, want.at);
    } else {
      this.open.delete(agentId);
      this.since.delete(agentId);
    }
    const best = want ? pickRequest(list) : null;
    // A failed lookup only costs the card its detail: it then sends you to the chat, as before.
    const detail = best && this.enrich ? await this.enrich(paseo, agentId, best, this.context.get(agentId) ?? {}).catch(() => null) : null;
    // `enrich` can take a moment. If the request was answered, replaced, or the agent archived
    // meanwhile, this write is already stale: the queued write behind it owns the newer state.
    const nowList = [...(this.open.get(agentId)?.values() ?? [])];
    if (!sameWaiting(pickWaiting(nowList), want) || pickRequest(nowList)?.id !== best?.id) return;
    const mark = want ? { ...want, ...(detail ?? {}), v: 1 as const } : null;
    await paseo.agents.ref(agentId).setMetadata({ [WAITING_META]: mark });
    if (want) this.shown.set(agentId, want);
    else this.shown.delete(agentId);
  }
}
