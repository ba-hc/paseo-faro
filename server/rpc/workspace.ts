/** Workspace RPCs: restart, worktrees, PRs, Auto-Run, claims, handback, issues, queue and schedules. */

import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { nextTask, planProgress } from "../../shared/plan";
import {
  archiveTree,
  autorunAction,
  configureRepo,
  handBack,
  prAction,
  queueAction,
  readClaims,
  readIssue,
  readPr,
  readShot,
  readSpend,
  restartAgent,
  runSchedule,
  trustPreview,
  turnChanges,
  turnFileDiff,
  visualAction,
  worktreeSetup,
  worktreeStatus,
} from "../../shared/contracts";
import { archiveTree as archiveSubtree } from "../tree";
import { handBack as sendHandBack } from "../handback";
import { readIssue as fetchIssue } from "../intake";
import { turnChanges as readTurnChanges, turnFileDiff as readTurnFileDiff } from "../lastturn";
import { mergePr, prStatus, reviewPrompt } from "../pr";
import { queueAct } from "../queue";
import { configureRepo as writeRepoConfig, trustPreview as readTrustPreview } from "../repofiles";
import { track } from "../track";
import { readShot as loadShot, visualVerdict } from "../visual";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerWorkspaceRpc(ctx: FaroContext, services: FaroServices): void {
  const { server } = ctx;

  server.handle(restartAgent, async ({ agentId }, { paseo }) => services.restarts.request(paseo, agentId, await ctx.valuesOrNull()));

  server.handle(worktreeStatus, async ({ cwd }) => {
    const rec = services.bootstrap.status(cwd);
    return { record: rec ? { path: rec.path, source: rec.source, branch: rec.branch, port: rec.port, copied: rec.copied, missing: rec.missing, setup: rec.setup, createdAt: rec.createdAt } : null };
  });
  server.handle(worktreeSetup, async ({ cwd }) => {
    const rec = services.bootstrap.status(cwd);
    if (!rec) throw new Error("Faro didn't set up this worktree.");
    const job = services.bootstrap.runSetup(rec.path);
    if (!job) throw new Error("This worktree has no setup command.");
    return { message: "Setup started." };
  });

  server.handle(readPr, async ({ cwd }) => prStatus(cwd));
  server.handle(prAction, async ({ cwd, agentId, action }, { paseo }) => {
    ctx.remember({ paseo });
    if (action === "merge") return { message: await mergePr(cwd) };
    if (action === "unwatch") return { message: services.prWatch.unwatch(cwd) ? "Stopped watching." : "Wasn't watching." };
    if (!agentId) throw new Error("No agent here to send it to.");
    if (action === "fix") return { message: await services.prWatch.fix(paseo, cwd, agentId) };
    if (action === "review") {
      const s = await prStatus(cwd);
      if (!s.pr) return { message: s.reason ?? "No pull request for this branch." };
      if (!s.threads.length) return { message: "No unresolved review comments." };
      await paseo.agents.ref(agentId).send(reviewPrompt(s.pr, s.threads));
      return { message: `Sent ${s.threads.length} review comment${s.threads.length === 1 ? "" : "s"}.` };
    }
    const max = (await ctx.valuesOrNull())?.prWatchMax ?? 3;
    services.prWatch.watch(cwd, agentId, max);
    void services.prWatch.tick(paseo).catch((error) => console.error("Faro: PR watch:", error));
    return { message: `Watching: up to ${max} fixes, then a push.` };
  });

  server.handle(autorunAction, async ({ cwd, workspaceId, action }, { paseo }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    if (action === "start") {
      if (!workspaceId) throw new Error("Auto-Run needs a workspace.");
      const current = await ctx.valuesOrNull();
      await services.autorun.start(paseo, current, cwd, workspaceId, current?.autorunRetries ?? 2);
    } else if (action === "stop") services.autorun.stop(cwd);
    const raw = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
    const task = raw ? nextTask(raw) : null;
    const progress = raw ? planProgress(raw) : null;
    return {
      state: services.autorun.status(cwd),
      plan: progress && progress.total ? { done: progress.done, total: progress.total, next: task?.text ?? null, human: !!task?.human } : null,
    };
  });

  server.handle(readClaims, async ({ cwd }) => ({ claims: services.claims.board(cwd) }));

  server.handle(handBack, async ({ agentId, note }, { paseo }) => sendHandBack(paseo, agentId, note));
  server.handle(readIssue, async ({ url, cwd }) => {
    const issue = await fetchIssue(url, cwd);
    return { number: issue.number, url: issue.url, title: issue.title, labels: issue.labels, kind: issue.kind, prompt: issue.prompt };
  });
  server.handle(queueAction, async (input, { paseo }) => queueAct(paseo, input));
  server.handle(archiveTree, async ({ rootId, finishedOnly }, { paseo }) => archiveSubtree(paseo, rootId, finishedOnly));

  server.handle(runSchedule, async ({ id }, { paseo }) => {
    const current = await ctx.valuesOrNull();
    const s = current?.schedules.find((x) => x.id === id);
    if (!s) throw new Error("No such schedule.");
    const run = await services.schedules.run(paseo, current, s);
    return { message: `Started on ${run.lane}.`, agentId: run.agentId };
  });

  server.handle(readShot, async ({ cwd, file }) => ({ dataUrl: await loadShot(cwd, file) }));
  server.handle(visualAction, async ({ agentId, id, verdict, note }, { paseo }) => {
    const message = await visualVerdict(paseo, agentId, id, verdict, note);
    // A rejected before/after says the turn missed: it counts against that model for this kind of task.
    if (verdict === "reject") track.mark(agentId, "rejected");
    return { message };
  });

  server.handle(readSpend, async ({ days }) => {
    const n = days ?? 7;
    return { days: n, rows: services.spend.rows(n) };
  });

  server.handle(trustPreview, async ({ cwd }) => readTrustPreview(cwd));
  server.handle(configureRepo, async ({ cwd }) => writeRepoConfig(cwd));
  server.handle(turnChanges, async ({ cwd, agentId }, { paseo }) => readTurnChanges(paseo, agentId, cwd));
  server.handle(turnFileDiff, async ({ cwd, agentId, path }, { paseo }) => readTurnFileDiff(paseo, agentId, cwd, path));
}
