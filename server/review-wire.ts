/**
 * Faro 1.12 review and PR care, wired to the daemon in one place so index.server.ts only needs a
 * registration block: evidence after each turn, hard checks, per-item PR fixes, Look after this PR
 * (and the Waiting on… marks it keeps), merge held by a skipped test. Every handler lives in its
 * own module; this file only connects them.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import type { TurnEntry } from "./turns";
import { recordEvidence } from "./evidence";
import { HARD_META, blindEdits, heldPhrase, readHardFacts, relPath, skipKey } from "../shared/hardchecks";
import { PR_EVENT_KIND, careAction, fixPr, hardChecksRpc, keepSkipped, mergePrHeld, readPrFull, approveResume, approveSet, assumptionNo, reviewFindingAction, reviewLook, reviewMark, reviewMarks, reviewRead, reviewSince, reviewSinceDiff, reviewStart } from "../shared/review-contracts";
import { Reviewer, type ReviewMaterial } from "./reviewer";
import { ApproveForMe, approveDeps, httpJudge } from "./approve";
import { ACCESS_APPROVE, ACCESS_META } from "../shared/approve";
import { notTrue } from "../shared/proof";
import { baseRef } from "./hardchecks";
import { git, gitSummary } from "./git";
import { fixFindingsPrompt, readStates, sortFindings } from "../shared/reviewdoc";
import { routeNow } from "./fleet";
import { laneLabel, pickConfig, vendorOf } from "../shared/router";
import { LABEL_ROLE, ROLE_CRITIC } from "../shared/contracts";
import { lookEnter, lookLeave, marksFor, setMark, sinceChanges, sinceDiff } from "./review";
import { keepSkip, mergeHold, readHardChecks, unkeepSkip } from "./hardchecks";
import { PrCare, careDeps, type CareState } from "./watchpr";
import { commentPr, fixCheckPrompt, fixThreadPrompt, jobExcerpts, mergePrDetailed, prStatus, sendFix, threadKey, type FixDeps, type FixPart } from "./pr";
import { queueAct } from "./queue";
import { redactSecrets } from "../shared/redact";

export type ReviewDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
  /** A push to the phone for something that needs you (skipped when the setting is off). */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  /** The Paseo API from the latest hook or RPC, for timers that have no context of their own. */
  paseo: () => PaseoApi | null;
  /** Faro answered or merged for you: Mission's "Resolved without you". */
  decided?: (agentId: string, what: string, how: "approve" | "merge") => void;
};

type HookAgent = { id: string; background: boolean; cwd?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

type Permission = { id?: string; kind?: string; actions?: unknown } & Record<string, unknown>;

export type Review = {
  /**
   * From `agent.permission.before`, after the always-rules had their say: Approve for me answers the request
   * (true) or leaves it to you (false). Does nothing unless Faro's setting and this thread's own switch are both on.
   */
  approve(paseo: PaseoApi, agent: HookAgent, request: Permission, values: FaroValues | null): Promise<boolean>;
  /** Called from `agent.turn.after` for a completed turn, with the entries that hook already read. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, entries: readonly TurnEntry[], values: FaroValues | null): Promise<void>;
  dispose(): void;
};

/** The agent's own queue, as the Fix path uses it. */
function queueOf(paseo: PaseoApi): FixDeps["queue"] {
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
async function line(paseo: PaseoApi, agentId: string | null | undefined, code: string, tone: "ok" | "bad" | "note" | "warn", vars: Record<string, string | number>, how: "woke" | "queued" | "context" | "asked" | "you" | null): Promise<void> {
  if (!agentId) return;
  await paseo.agents
    .ref(agentId)
    .timeline.append({ type: "plugin", id: `pr-${code}-${Date.now()}`, kind: PR_EVENT_KIND, version: 1, data: { at: new Date().toISOString(), tone, code, vars, how } as never })
    .catch((error: unknown) => console.error("Faro: PR line:", error));
}

const CARE_TICK_MS = 60_000;

/** The failing jobs' logs for the panel: `{}` rather than a wait longer than `ms` (the GitHub read still finishes in the background). */
async function excerptsWithin(cwd: string, head: string, ms: number): Promise<Record<string, string>> {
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

/** The branch's diff for a reviewer, capped, with the commit it is at. */
async function reviewMaterial(cwd: string): Promise<ReviewMaterial> {
  const [summary, base, headRaw] = await Promise.all([gitSummary(cwd), baseRef(cwd), git(cwd, ["rev-parse", "HEAD"]).catch(() => "")]);
  const target = base ?? (headRaw.trim() || null);
  const raw = target ? await git(cwd, ["diff", "--no-color", "-M", target, "--", ".", ":(exclude)package-lock.json", ":(exclude)pnpm-lock.yaml", ":(exclude)yarn.lock"], { timeout: 20_000 }).catch(() => "") : "";
  const CAP = 60_000;
  return {
    branch: summary.branch,
    head: headRaw.trim() || "none",
    files: summary.files.map((f) => ({ status: f.status, path: f.path })),
    diff: raw.length > CAP ? raw.slice(0, CAP) : raw,
    cut: raw.length > CAP,
  };
}

export function registerReview(server: PluginServerContext, deps: ReviewDeps): Review {
  // The cap on CI fix wakes follows "Watch until green"'s: one setting for how many tries Faro makes.
  let wakeCap = 3;
  const care = new PrCare((paseo) => careDeps(paseo, { push: deps.push, wakeCap: () => wakeCap, queue: queueOf(paseo), decided: (agentId, what) => deps.decided?.(agentId, what, "merge") }));
  const asView = (c: CareState | null) => (c ? { agentId: c.agentId, settings: c.settings, merged: c.merged, archiveAt: c.archiveAt, held: c.held, checkedAt: c.checkedAt } : null);

  server.handle(hardChecksRpc, async ({ cwd, agentId }, { paseo }) => {
    let blind: string[] = [];
    if (agentId) {
      const ref = paseo.agents.ref(agentId);
      await ref.refresh().catch(() => null);
      blind = readHardFacts(ref.current()?.metadata as Record<string, unknown> | null | undefined).blind;
    }
    const h = await readHardChecks(cwd, { blind });
    return { ...h, skipped: h.skipped.map((s) => ({ ...s, key: skipKey(s) })) };
  });

  // ── The guided review: a reviewer from another vendor, started only by you ──
  const idle = { route: async () => null, material: reviewMaterial, spawn: async () => "", finish: async () => ({ text: null, error: null }), archive: async () => undefined, now: Date.now };
  const reviewerFor = (paseo: PaseoApi, workspaceId: string, leadId: string | null) =>
    new Reviewer({
      route: async (avoid) => {
        const result = await routeNow(paseo, await deps.values(), { kind: "review", avoidVendors: avoid, count: 1 }, null);
        const pick = result.picks[0];
        return pick && pick.score > -5 ? { config: pickConfig(pick) as Record<string, unknown>, label: laneLabel(pick), vendor: pick.lane.vendor } : null;
      },
      material: reviewMaterial,
      // A read-only helper: its role keeps it out of full access, and it is hidden and archived once it has answered.
      spawn: async ({ prompt, config, title, metadata }) => {
        const handle = await paseo.workspaces.ref(workspaceId).agents.create({
          config: config as never,
          title,
          prompt,
          ...(leadId ? { parent: leadId } : {}),
          background: true,
          labels: { [LABEL_ROLE]: ROLE_CRITIC },
          metadata: { ...metadata, "faro.role": ROLE_CRITIC },
        });
        return handle.id;
      },
      finish: async (agentId) => {
        const handle = paseo.agents.ref(agentId);
        let result = await handle.waitForFinish(120_000);
        for (let i = 0; i < 4 && result.status === "timeout"; i++) result = await handle.waitForFinish(120_000);
        if (result.status === "error") return { text: null, error: result.error ?? "The reviewer failed." };
        if (result.status === "timeout") return { text: null, error: "The reviewer took too long." };
        if (result.status === "permission") return { text: null, error: "The reviewer asked for a permission it can't have." };
        return { text: result.lastMessage ?? null, error: null };
      },
      archive: async (agentId) => void (await paseo.agents.ref(agentId).archive()),
      now: Date.now,
    });
  /** The lead's vendor, so the reviewer is a different one. */
  const vendorOfLead = async (paseo: PaseoApi, agentId: string | null | undefined): Promise<string | null> => {
    if (!agentId) return null;
    const ref = paseo.agents.ref(agentId);
    await ref.refresh().catch(() => null);
    const snap = ref.current();
    return snap ? vendorOf(snap.provider, snap.model ?? null) : null;
  };
  // One Reviewer per workspace, so "already running" holds across calls.
  const reviewers = new Map<string, Reviewer>();
  const reviewerOf = (paseo: PaseoApi, workspaceId: string, leadId: string | null) => {
    let r = reviewers.get(workspaceId);
    if (!r) {
      r = reviewerFor(paseo, workspaceId, leadId);
      reviewers.set(workspaceId, r);
    }
    return r;
  };

  server.handle(reviewStart, async ({ cwd, workspaceId, agentId, again }, { paseo }) => {
    const started = await reviewerOf(paseo, workspaceId, agentId ?? null).start(cwd, { leadVendor: await vendorOfLead(paseo, agentId), again: again === true });
    void started.done.catch((error) => console.error("Faro: review:", error));
    return { message: `${started.by} is reading the diff.`, by: started.by };
  });

  server.handle(reviewRead, async ({ cwd }) => {
    const record = new Reviewer(idle).get(cwd);
    if (!record) return { status: "none" as const, by: null, at: null, stale: false, error: null, plain: null, stops: [], findings: [], order: [] };
    const head = (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
    const states = readStates(record.states);
    return {
      status: record.status,
      by: record.by,
      at: record.at,
      stale: !!head && record.head !== head,
      error: record.error,
      plain: record.plain,
      stops: record.doc?.stops ?? [],
      findings: sortFindings(record.doc?.findings ?? []).map((f) => ({ ...f, state: states[f.id]?.state ?? ("open" as const), sha: states[f.id]?.sha ?? null })),
      order: record.doc?.order ?? [],
    };
  });

  server.handle(reviewFindingAction, async ({ cwd, agentId, ids, action }, { paseo }) => {
    const reviewer = new Reviewer(idle);
    const record = reviewer.get(cwd);
    if (!record?.doc) throw new Error("There is no review for this folder.");
    if (action === "invalid" || action === "open") {
      const found = reviewer.setFindings(cwd, ids, action, null);
      return { message: action === "invalid" ? "It won't come back on this branch." : "It's back in the list.", queued: false, sent: found.length };
    }
    if (!agentId) throw new Error("No agent here to send it to.");
    const states = readStates(record.states);
    const open = record.doc.findings.filter((f) => (ids.length === 0 || ids.includes(f.id)) && (states[f.id]?.state ?? "open") === "open");
    if (!open.length) return { message: "Nothing left to fix.", queued: false, sent: 0 };
    const head = (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
    const r = await sendFix(agentId, [{ key: `finding:${open.map((f) => f.id).sort().join(",")}`, text: fixFindingsPrompt(open) }], fixDepsOf(paseo));
    reviewer.setFindings(cwd, open.map((f) => f.id), "fixing", head);
    await line(paseo, agentId, open.length > 1 ? "finding-fixing-many" : "finding-fixing", "note", open.length > 1 ? { k: open.length } : { what: open[0]!.title }, "asked");
    return { message: r.queued ? "Fix queued for when this turn ends." : `Sent ${open.length === 1 ? "it" : `${open.length} findings`} to the agent.`, queued: r.queued, sent: open.length };
  });

  // ── Approve for me: off unless the setting and the thread's switch are both on ──
  const approvers = new Map<string, ApproveForMe>();
  const approverFor = (paseo: PaseoApi): ApproveForMe => {
    // One per daemon run: its per-thread queue and log card state must outlive a single call.
    let a = approvers.get("daemon");
    if (!a) {
      a = new ApproveForMe(
        approveDeps(paseo, {
          judge: async () => httpJudge((await deps.values())?.routeDecider),
          push: deps.push,
          decided: (agentId, what) => deps.decided?.(agentId, what, "approve"),
        }),
      );
      approvers.set("daemon", a);
    }
    return a;
  };

  server.handle(approveSet, async ({ agentId, on }, { paseo }) => {
    if (on && (await deps.values())?.approveForMe !== true) throw new Error("Turn on Approve for me in Faro's settings first.");
    await paseo.agents.ref(agentId).setMetadata({ [ACCESS_META]: on ? ACCESS_APPROVE : null } as never);
    return { message: on ? "Approve for me is on for this thread." : "Approve for me is off for this thread.", on };
  });
  server.handle(approveResume, async ({ agentId }, { paseo }) => {
    const ref = paseo.agents.ref(agentId);
    await ref.refresh();
    await approverFor(paseo).resume(agentId, ref.current()?.metadata as Record<string, unknown> | null | undefined);
    return { message: "Approve for me is back on." };
  });

  // A plan assumption marked not true: the plan is denied with the reason, so the agent replans around it.
  server.handle(assumptionNo, async ({ agentId, requestId, text }, { paseo }) => {
    await paseo.agents.ref(agentId).respondToPermission({ requestId, response: { behavior: "deny", message: notTrue(text) } });
    return { message: "Sent back: it will replan around that." };
  });

  server.handle(reviewMarks, async ({ cwd, paths }) => ({ marks: await marksFor(cwd, paths) }));
  server.handle(reviewLook, async ({ cwd, phase }) => {
    if (phase === "enter") return { at: lookEnter(cwd) };
    await lookLeave(cwd);
    return { at: null };
  });
  server.handle(reviewSince, async ({ cwd }) => sinceChanges(cwd));
  server.handle(reviewSinceDiff, async ({ cwd, path }) => sinceDiff(cwd, path));
  server.handle(reviewMark, async ({ cwd, path, what }) => ({ mark: await setMark(cwd, path, what) }));

  server.handle(keepSkipped, async ({ cwd, agentId, key, reason, undo }, { paseo }) => {
    // Only a skip the branch really has: a client can't make Faro "keep" something that isn't there.
    const now = await readHardChecks(cwd, { fresh: true });
    const found = now.skipped.find((s) => skipKey(s) === key);
    if (!found) throw new Error("That skipped test isn't in the branch's changes any more.");
    if (undo) {
      unkeepSkip(cwd, key);
      return { message: "It holds the merge again.", commented: false };
    }
    keepSkip(cwd, key, reason ?? "");
    const why = redactSecrets((reason ?? "").replace(/\s+/g, " ").trim()).slice(0, 300);
    // The reason is yours and you pressed Keep with it in view: it goes to the PR, if there is one.
    const commented = await commentPr(cwd, `Kept a skipped test on purpose: ${found.path}:${found.line}\n\nWhy: ${why}`).catch(() => false);
    await line(paseo, agentId, "kept-skip", "note", { why }, null);
    return { message: commented ? "Kept skipped. Your reason is on the PR." : "Kept skipped. There's no open PR to note it on.", commented };
  });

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

  // One look every couple of minutes; each care is read at most that often.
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
    async approve(paseo, agent, request, values) {
      return approverFor(paseo).handle(agent, request, values?.approveForMe === true);
    },
    async afterTurn(paseo, agent, turnId, entries, values) {
      approverFor(paseo).endTurn(agent.id);
      const jobs: Array<Promise<unknown>> = [
        recordEvidence(paseo, agent, turnId, entries, values?.evidenceCards !== false),
        // Which files the agent edited without having read them, across the thread's turns.
        (async () => {
          if (agent.background || !agent.cwd) return;
          const facts = readHardFacts(agent.metadata);
          const { blind, reads } = blindEdits(entries, new Set(facts.reads), agent.cwd, 150);
          if (!blind.length && reads.length === facts.reads.length && facts.blind.length === 0) return;
          await paseo.agents.ref(agent.id).setMetadata({ [HARD_META]: { reads, blind, at: new Date().toISOString() } });
        })(),
        care.afterTurn(paseo, agent),
        // A finding asked to be fixed settles only when this turn edited its file and the branch moved (a commit).
        (async () => {
          if (agent.background || !agent.cwd) return;
          const reviewer = new Reviewer(idle);
          const record = reviewer.get(agent.cwd);
          if (!record?.doc || !Object.values(record.states).some((s) => s.state === "fixing")) return;
          const edited = entries.flatMap(({ item }) => {
            const d = item.type === "tool_call" && item.status !== "failed" ? (item.detail as { type?: string; filePath?: string } | undefined) : undefined;
            return d && (d.type === "edit" || d.type === "write") && typeof d.filePath === "string" ? [relPath(d.filePath, agent.cwd!)] : [];
          });
          const head = (await git(agent.cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim() || null;
          reviewer.settle(agent.cwd, { edited, head });
        })(),
      ];
      for (const result of await Promise.allSettled(jobs)) if (result.status === "rejected") console.error("Faro: review:", result.reason);
    },
    dispose() {
      clearInterval(timer);
    },
  };
}
