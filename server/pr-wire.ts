/**
 * Faro 2.0 pull request care, wired to the daemon in one place: the PR panel's read, Fix per failing
 * check or review comment, Merge held by a skipped test, "Look after this PR" (and the Waiting on…
 * marks it keeps) and the strip's light read. Every handler works from `prStatus` (the GitHub CLI on
 * the daemon) and `PrCare` (server/watchpr.ts); this file only connects them to the host. Nothing
 * merges, archives or sends a message unless you asked for it or turned the care on for that PR.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { PR_EVENT_KIND, careAction, fixPr, mergePrHeld, prStrip, readPrFull } from "../shared/review-contracts";
import { heldPhrase } from "../shared/hardchecks";
import { mergeHold } from "./hardchecks";
import { PrCare, careDeps, type CareState } from "./watchpr";
import { commentPr, fixCheckPrompt, fixThreadPrompt, jobExcerpts, mergePrDetailed, prStatus, sendFix, threadKey, type FixDeps, type FixPart } from "./pr";
import { queueAct } from "./queue";

export type PrCareDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
  /** A push to the phone for something that needs you (skipped when the setting is off). */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  /** The Paseo API for the minute's care clock, which has no context of its own: the latest from a hook or RPC, else the boot connection. */
  paseo: () => PaseoApi | null;
  /** Faro merged for you (Merge when ready): for a "resolved without you" line. */
  decided?: (agentId: string, what: string) => void;
};

export type PrCareWire = {
  /** The care loop itself, for a hook that needs it and for tests. */
  care: PrCare;
  /**
   * For `agent.turn.after`: a thread that ended its turn while its PR is looked after says what it waits on
   * (the banner in the chat and `faro.prwait` on the agent). Does nothing when nobody looks after that PR.
   */
  afterTurn(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void>;
  /** Home's decisions: the PRs under care that wait on you, with the CI wake cap as set now. */
  waiting(): ReturnType<PrCare["waiting"]>;
  /** Stops the care clock. */
  dispose(): void;
};

/** The agent's own queue, as the Fix path uses it. */
export function queueOf(paseo: PaseoApi): FixDeps["queue"] {
  return {
    read: async (agentId) => (await queueAct(paseo, { agentId, action: "read" })).items,
    add: async (agentId, text) => {
      await queueAct(paseo, { agentId, action: "add", text });
    },
    remove: async (agentId, index) => {
      await queueAct(paseo, { agentId, action: "remove", index });
    },
  };
}

export function fixDepsOf(paseo: PaseoApi): FixDeps {
  return {
    agent: async (agentId) => {
      const ref = paseo.agents.ref(agentId);
      await ref.refresh();
      const snap = ref.current();
      return snap ? { status: snap.status, metadata: (snap.metadata ?? null) as Record<string, unknown> | null, archived: !!(snap as { archivedAt?: string | null }).archivedAt } : null;
    },
    send: (agentId, text) => paseo.agents.ref(agentId).send(text),
    queue: queueOf(paseo),
    setPending: (agentId, value) => paseo.agents.ref(agentId).setMetadata({ "faro.prfix": value as never }),
  };
}

/** A card about the PR in the agent's chat: the daemon's own lines (a fix you asked for, a merge you forced, a skip you kept). */
export async function line(paseo: PaseoApi, agentId: string | null | undefined, code: string, tone: "ok" | "bad" | "note" | "warn", vars: Record<string, string | number>, how: "woke" | "queued" | "context" | "asked" | "you" | null): Promise<void> {
  if (!agentId) return;
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: `pr-${code}-${Date.now()}`, kind: PR_EVENT_KIND, version: 1, data: { at: new Date().toISOString(), tone, code, vars, how } as never })
    .catch((error: unknown) => console.error("Faro: PR line:", error));
}

export const CARE_TICK_MS = 60_000;

/** The failing jobs' logs for the panel: `{}` rather than a wait longer than `ms` (the GitHub read still finishes in the background). */
export async function excerptsWithin(cwd: string, head: string, ms: number): Promise<Record<string, string>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      jobExcerpts(cwd, head).catch(() => ({}) as Record<string, string>),
      new Promise<Record<string, string>>((done) => {
        timer = setTimeout(() => done({}), ms);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const asView = (c: CareState | null) => (c ? { agentId: c.agentId, settings: c.settings, merged: c.merged, archiveAt: c.archiveAt, held: c.held, checkedAt: c.checkedAt } : null);

export function registerPrCare(server: PluginServerContext, deps: PrCareDeps): PrCareWire {
  // The cap on CI fix wakes follows "Watch until green"'s: one setting for how many tries Faro makes.
  let wakeCap = 3;
  const care = new PrCare((paseo) => careDeps(paseo, { push: deps.push, wakeCap: () => wakeCap, queue: queueOf(paseo), ...(deps.decided ? { decided: deps.decided } : {}) }));

  server.handle(readPrFull, async ({ cwd }) => {
    const s = await prStatus(cwd);
    let jobs: Record<string, string> = {};
    if (s.pr && s.checks.failing) {
      // The first read of a failing commit fetches logs from GitHub; the panel doesn't wait long for them.
      jobs = await excerptsWithin(cwd, s.pr.head, 8000);
    }
    const hold = s.pr ? await mergeHold(cwd) : { n: 0, items: [] };
    return {
      available: s.available,
      reason: s.reason,
      pr: s.pr,
      checks: s.checks,
      threads: s.threads,
      watching: s.watching,
      failedChecks: (s.failedChecks ?? []).map((c) => ({ ...c, excerpt: jobs[c.name] ?? null })),
      care: asView(care.view(cwd)),
      hold,
    };
  });

  // The strip's read: no job logs and no hard checks, so it can be asked often.
  server.handle(prStrip, async ({ cwd }) => {
    const s = await prStatus(cwd);
    return {
      available: s.available,
      reason: s.reason,
      pr: s.pr ? { number: s.pr.number, url: s.pr.url, title: s.pr.title, state: s.pr.state, draft: s.pr.draft, mergeable: s.pr.mergeable, review: s.pr.review } : null,
      checks: { passing: s.checks.passing, failing: s.checks.failing, pending: s.checks.pending },
      threads: s.threads.length,
      care: asView(care.view(cwd)),
    };
  });

  server.handle(fixPr, async ({ cwd, agentId, items }, { paseo }) => {
    const s = await prStatus(cwd);
    if (!s.pr) return { message: s.reason ?? "No pull request for this branch.", queued: false, sent: 0 };
    if (s.pr.state !== "OPEN") return { message: `PR #${s.pr.number} is ${s.pr.state.toLowerCase()}.`, queued: false, sent: 0 };
    const all = items.length === 0;
    const wantCheck = new Set(items.filter((i) => i.kind === "check").map((i) => (i as { name: string }).name));
    const wantThread = new Set(items.filter((i) => i.kind === "thread").map((i) => (i as { key: string }).key));
    const failed = (s.failedChecks ?? []).filter((c) => all || wantCheck.has(c.name));
    const threads = s.threads.filter((t) => all || wantThread.has(threadKey(t)));
    const jobs = failed.length ? await jobExcerpts(cwd, s.pr.head).catch(() => ({}) as Record<string, string>) : {};
    const parts: FixPart[] = [
      ...failed.map((c) => ({ key: `check:${c.name}`, text: fixCheckPrompt(s.pr!, { name: c.name, workflow: c.workflow }, jobs[c.name] ?? null) })),
      ...threads.map((t) => ({ key: `thread:${threadKey(t)}`, text: fixThreadPrompt(s.pr!, t) })),
    ];
    if (!parts.length) return { message: "Nothing to fix.", queued: false, sent: 0 };
    const r = await sendFix(agentId, parts, fixDepsOf(paseo));
    if (!r.duplicate) {
      if (parts.length > 1) await line(paseo, agentId, "fix-asked-many", "note", { n: s.pr.number, k: parts.length }, "asked");
      else if (failed[0]) await line(paseo, agentId, "fix-asked", "note", { n: s.pr.number, what: failed[0].name }, "asked");
      else await line(paseo, agentId, "fix-asked-comment", "note", { n: s.pr.number }, "asked");
    }
    return {
      message: r.duplicate ? "Already queued for the end of this turn." : r.queued ? (r.merged ? "Added to the fix queued for the end of this turn." : "Fix queued for when this turn ends.") : `Sent ${parts.length === 1 ? "it" : `${parts.length} fixes`} to the agent.`,
      queued: r.queued,
      sent: parts.length,
    };
  });

  server.handle(mergePrHeld, async ({ cwd, agentId, anyway }, { paseo }) => {
    // A manual merge is your action, but a skipped test still holds it until the second tap.
    const r = await mergePrDetailed(cwd, { anyway: anyway === true });
    if (r.merged && r.anyway) {
      await line(paseo, agentId, "merged-anyway", "warn", { n: r.number ?? 0, k: r.held }, null);
      await commentPr(cwd, `Merged with ${heldPhrase(r.counts ?? { skipped: r.held })} left as ${r.held === 1 ? "it was" : "they were"}, on purpose.`).catch(() => false);
    }
    // The watch (if any) sees it merged at its next look.
    if (r.merged) void care.tick(paseo, { cwd, force: true }).catch((error) => console.error("Faro: PR care:", error));
    return { message: r.message, merged: r.merged };
  });

  server.handle(careAction, async ({ cwd, agentId, action, modes, timerMin, autoMerge, archiveOnMerge }, { paseo }) => {
    wakeCap = (await deps.values())?.prWatchMax ?? wakeCap;
    const patch = { ...(modes ? { modes } : {}), ...(timerMin !== undefined ? { timerMin } : {}), ...(autoMerge !== undefined ? { autoMerge } : {}), ...(archiveOnMerge !== undefined ? { archiveOnMerge } : {}) };
    if (action === "on") {
      if (!agentId) throw new Error("No agent here to look after it.");
      const s = await prStatus(cwd);
      if (!s.pr) throw new Error(s.reason ?? "There's no pull request for this branch yet.");
      if (s.pr.state !== "OPEN") throw new Error(`PR #${s.pr.number} is ${s.pr.state.toLowerCase()}.`);
      const state = await care.start(paseo, cwd, agentId, patch);
      return { message: `Looking after #${s.pr.number}.`, care: asView(state) };
    }
    if (action === "off") {
      const had = await care.stop(paseo, cwd);
      return { message: had ? "Stopped looking after it." : "It wasn't being looked after.", care: null };
    }
    if (action === "check") {
      await care.tick(paseo, { cwd, force: true });
      return { message: "Looked at it now.", care: asView(care.view(cwd)) };
    }
    if (action === "cancel-archive") {
      const had = care.cancelArchive(cwd);
      return { message: had ? "The thread stays." : "Nothing was waiting to archive.", care: asView(care.view(cwd)) };
    }
    const state = await care.set(paseo, cwd, patch);
    if (!state) throw new Error("Nobody is looking after this PR. Turn it on first.");
    return { message: "Saved.", care: asView(state) };
  });

  // One look every minute; each care is read at most every ~100 s (see watchpr.ts), and only a care you turned on is read at all.
  const timer = setInterval(() => {
    const paseo = deps.paseo();
    if (!paseo) return;
    void deps
      .values()
      .then((v) => {
        wakeCap = v?.prWatchMax ?? wakeCap;
        return care.tick(paseo);
      })
      .catch((error) => console.error("Faro: PR care:", error));
  }, CARE_TICK_MS);
  (timer as { unref?: () => void }).unref?.();

  return {
    care,
    afterTurn: (paseo, agent) => care.afterTurn(paseo, agent),
    waiting: () => care.waiting(wakeCap),
    dispose() {
      clearInterval(timer);
    },
  };
}
