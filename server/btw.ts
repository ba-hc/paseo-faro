/**
 * The side chat (/btw) and "Is this right?". A cheap helper agent reads a short account of the
 * thread and answers; it starts read-only, is hidden from lists and tabs, and is archived when the
 * panel closes (or after a quiet quarter of an hour). Nothing here runs unless you ask a question,
 * and it never writes to the agent you asked about. Asking costs one small model turn.
 */
import type { PaseoApi } from "./paseo";
import { ASK_MODES, LABEL_ROLE, ROLE_BTW, type FaroValues } from "../shared/contracts";
import { checkPrompt, btwPrompt, claimsOf, parseVerdict, threadExcerpt, type ThreadItem, type Verdict } from "../shared/btw";
import { pickConfig, vendorOf, laneLabel, type RouteRequest, type RouteResult } from "../shared/router";
import { routeMeta, routeNow } from "./fleet";
import { latestExchange, recentItems } from "./timeline";

export type BtwDeps = {
  thread: (paseo: PaseoApi, agentId: string) => Promise<ThreadItem[]>;
  answer: (paseo: PaseoApi, agentId: string) => Promise<string | null>;
  route: (paseo: PaseoApi, values: FaroValues | null, req: RouteRequest, cwd: string) => Promise<RouteResult>;
  schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel: (timer: ReturnType<typeof setTimeout>) => void;
};

const real: BtwDeps = {
  thread: async (paseo, agentId) => {
    try {
      return (await recentItems(paseo, agentId, 3)).items as ThreadItem[];
    } catch (error) {
      console.error("Faro: side chat thread:", error);
      return [];
    }
  },
  answer: async (paseo, agentId) => (await latestExchange(paseo, agentId)).answer,
  route: (paseo, values, req, cwd) => routeNow(paseo, values, req, cwd),
  schedule: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  },
  cancel: (timer) => clearTimeout(timer),
};

/** How long a helper may think before the question is given up on. */
const WAIT_MS = 120_000;
/** A helper nobody has asked for this long is archived. */
const IDLE_MS = 15 * 60_000;

type Kind = "ask" | "check";
type Snap = { cwd: string; workspaceId: string | null; provider: string; model: string | null };

export function createBtw(deps: BtwDeps = real) {
  const helpers = new Map<string, { id: string; timer: ReturnType<typeof setTimeout> | null }>();
  /** One question at a time per helper: two devices asking at once must reuse one agent, not
   * start two and lose track of the first. */
  const flights = new Map<string, Promise<unknown>>();
  const key = (agentId: string, kind: Kind) => `${agentId}:${kind}`;

  function serial<T>(k: string, job: () => Promise<T>): Promise<T> {
    const run = (flights.get(k) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    flights.set(k, tail);
    void tail.then(() => {
      if (flights.get(k) === tail) flights.delete(k);
    });
    return run;
  }

  let recovered = false;
  let recovering: Promise<void> | null = null;
  /**
   * Helpers a previous daemon run left behind: hidden, with no panel that could close them and no
   * idle timer in this process. The first question archives them before it starts its own helper.
   */
  function recover(paseo: PaseoApi): Promise<void> {
    if (recovered) return Promise.resolve();
    if (recovering) return recovering;
    recovering = (async () => {
      try {
        if (typeof paseo.agents.list !== "function") return;
        const ours = new Set([...helpers.values()].map((h) => h.id));
        let cursor: string | undefined;
        do {
          const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
          for (const entry of page.entries as Array<Record<string, unknown>>) {
            const a = (entry.agent ?? entry) as { id: string; archivedAt?: string | null; metadata?: Record<string, unknown> | null };
            if (!a?.id || a.archivedAt || ours.has(a.id) || a.metadata?.["faro.role"] !== ROLE_BTW) continue;
            await paseo.agents.ref(a.id).archive().catch(() => undefined);
          }
          const next = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
          cursor = next && next !== cursor ? next : undefined;
        } while (cursor);
        recovered = true;
      } catch (error) {
        // Listing the agents is housekeeping: a transient failure must not stop the question.
        console.error("Faro: side chat helpers:", error);
      }
    })().finally(() => {
      recovering = null;
    });
    return recovering;
  }

  async function snapshot(paseo: PaseoApi, agentId: string): Promise<Snap> {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    return { cwd: snap.cwd, workspaceId: snap.workspaceId ?? null, provider: snap.provider, model: snap.model ?? null };
  }

  /** A model that starts read-only: only providers Faro knows how to start that way qualify. */
  async function choose(paseo: PaseoApi, values: FaroValues | null, snap: Snap, kind: Kind, avoid: string[]) {
    const readOnly = (provider: string) => !!ASK_MODES[provider.split("/")[0] ?? ""];
    const usable = (r: RouteResult) => r.picks.find((p) => p.score > -5 && readOnly(p.lane.provider)) ?? r.ranked.find((p) => p.score > -5 && readOnly(p.lane.provider));
    const want = kind === "check" ? ("explore" as const) : ("quick" as const);
    if (avoid.length) {
      const other = usable(await deps.route(paseo, values, { kind: want, avoidVendors: avoid }, snap.cwd));
      if (other && !avoid.includes(other.lane.vendor)) return { pick: other, otherVendor: true };
    }
    const any = usable(await deps.route(paseo, values, { kind: want }, snap.cwd));
    if (!any) throw new Error("No read-only model has quota right now.");
    return { pick: any, otherVendor: !avoid.includes(any.lane.vendor) };
  }

  function keepFor(paseo: PaseoApi, k: string): void {
    const h = helpers.get(k);
    if (!h) return;
    if (h.timer) deps.cancel(h.timer);
    h.timer = deps.schedule(() => void drop(paseo, k), IDLE_MS);
  }

  async function drop(paseo: PaseoApi, k: string): Promise<boolean> {
    const h = helpers.get(k);
    if (!h) return false;
    if (h.timer) deps.cancel(h.timer);
    helpers.delete(k);
    await paseo.agents.ref(h.id).archive().catch(() => undefined);
    return true;
  }

  /** Runs one prompt on the helper for `k`, starting one if there is none alive. Returns what it said and who it was. */
  async function runConverse(
    paseo: PaseoApi,
    k: string,
    start: () => Promise<{ workspaceId: string; options: Record<string, unknown>; by: string; otherVendor: boolean }>,
    first: string,
    follow: string,
  ): Promise<{ text: string; by: string; otherVendor: boolean }> {
    const old = helpers.get(k);
    let by = "";
    let otherVendor = false;
    if (old) {
      const handle = paseo.agents.ref(old.id);
      await handle.refresh().catch(() => null);
      const s = handle.current();
      if (s && !s.archivedAt && s.status !== "closed" && s.status !== "error") {
        const meta = s.metadata as Record<string, unknown> | null;
        by = typeof meta?.["faro.lane"] === "string" ? (meta["faro.lane"] as string) : "";
        otherVendor = meta?.["faro.btwOther"] === true;
        try {
          const r = await handle.run(follow, { timeoutMs: WAIT_MS });
          keepFor(paseo, k);
          return { text: finish(r), by, otherVendor };
        } catch (error) {
          // The same as a helper that fails on its first answer: drop it rather than handing the
          // next question to a stopped or permission-blocked agent.
          await drop(paseo, k);
          throw error;
        }
      }
      await drop(paseo, k);
    }
    const plan = await start();
    const created = await paseo.workspaces.ref(plan.workspaceId).agents.create({ ...plan.options, prompt: first } as never);
    helpers.set(k, { id: created.id, timer: null });
    by = plan.by;
    otherVendor = plan.otherVendor;
    const r = await created.waitForFinish(WAIT_MS);
    keepFor(paseo, k);
    try {
      return { text: finish(r), by, otherVendor };
    } catch (error) {
      await drop(paseo, k);
      throw error;
    }
  }

  /** One question at a time for this helper, so a concurrent ask can't start a second agent. */
  function converse(
    paseo: PaseoApi,
    k: string,
    start: () => Promise<{ workspaceId: string; options: Record<string, unknown>; by: string; otherVendor: boolean }>,
    first: string,
    follow: string,
  ): Promise<{ text: string; by: string; otherVendor: boolean }> {
    return serial(k, () => runConverse(paseo, k, start, first, follow));
  }

  function finish(r: { status: string; lastMessage?: string | null; error?: string | null }): string {
    if (r.status === "idle" && r.lastMessage?.trim()) return r.lastMessage.trim();
    if (r.status === "timeout") throw new Error("The helper took too long. Try a narrower question.");
    if (r.status === "permission") throw new Error("The helper wanted to do something beyond reading, so it stopped.");
    throw new Error(r.error?.trim() || "The helper gave no answer.");
  }

  async function plan(paseo: PaseoApi, values: FaroValues | null, agentId: string, kind: Kind, snap: Snap) {
    const avoid = kind === "check" ? [vendorOf(snap.provider, snap.model)] : [];
    const { pick, otherVendor } = await choose(paseo, values, snap, kind, avoid);
    const base = pick.lane.provider.split("/")[0] ?? "";
    const meta = { ...routeMeta(pick, kind === "check" ? "explore" : "quick"), "faro.role": ROLE_BTW, "faro.btwFor": agentId, "faro.btwOther": otherVendor };
    return {
      workspaceId: snap.workspaceId ?? "",
      by: laneLabel(pick),
      otherVendor,
      options: {
        config: { ...pickConfig(pick), ...(ASK_MODES[base] ? { modeId: ASK_MODES[base] } : {}) },
        title: kind === "check" ? "Is this right?" : "Side chat",
        parent: agentId,
        background: true,
        labels: { [LABEL_ROLE]: ROLE_BTW },
        metadata: meta,
      },
    };
  }

  return {
    async ask(paseo: PaseoApi, values: FaroValues | null, input: { agentId: string; question: string }): Promise<{ answer: string; by: string }> {
      await recover(paseo);
      const snap = await snapshot(paseo, input.agentId);
      if (!snap.workspaceId) throw new Error("This agent isn't in a workspace the side chat can use.");
      const excerpt = threadExcerpt(await deps.thread(paseo, input.agentId));
      const r = await converse(paseo, key(input.agentId, "ask"), () => plan(paseo, values, input.agentId, "ask", snap), btwPrompt(excerpt, input.question, true), btwPrompt(excerpt, input.question, false));
      return { answer: r.text, by: r.by };
    },

    async check(paseo: PaseoApi, values: FaroValues | null, input: { agentId: string; claim: string }): Promise<{ verdict: Verdict | null; evidence: string; by: string; otherVendor: boolean }> {
      await recover(paseo);
      const snap = await snapshot(paseo, input.agentId);
      if (!snap.workspaceId) throw new Error("This agent isn't in a workspace the side chat can use.");
      const excerpt = threadExcerpt(await deps.thread(paseo, input.agentId));
      const prompt = checkPrompt(excerpt, input.claim);
      const r = await converse(paseo, key(input.agentId, "check"), () => plan(paseo, values, input.agentId, "check", snap), prompt, prompt);
      return { ...parseVerdict(r.text), by: r.by, otherVendor: r.otherVendor };
    },

    async claims(paseo: PaseoApi, agentId: string): Promise<{ claims: string[] }> {
      return { claims: claimsOf((await deps.answer(paseo, agentId)) ?? "") };
    },

    /** The panel closed: both helpers go. */
    async close(paseo: PaseoApi, agentId: string): Promise<{ closed: boolean }> {
      const a = await drop(paseo, key(agentId, "ask"));
      const b = await drop(paseo, key(agentId, "check"));
      return { closed: a || b };
    },

    /** Helpers alive, for tests. */
    alive: (): number => helpers.size,
  };
}

export const sideChat = createBtw();
