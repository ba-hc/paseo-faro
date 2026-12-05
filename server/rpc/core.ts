/** Core RPCs: folders and projects, git summary, Home's numbers and the sidebar sweep. */

import { isAbsolute } from "node:path";
import { autoSweep, fileDiff, gitSummary, prepareFolder } from "../../shared/contracts";
import * as actions from "../actions";
import { checkCommand, fullCheckCommand, pendingRepoCommands } from "../check";
import * as faro from "../faro";
import { addProject, listRepos, readJob } from "../projects";
import { projectAdd, projectJob, projectRepos, warmFolder } from "../../shared/project-contracts";
import { projectConfig } from "../project";
import { claudeProviders } from "../turns";
import { homeStats } from "../../shared/home";
import { statsLog } from "../stats";
import { sharedGitSummary } from "../git";
import type { FaroContext } from "../plugin/context";
import type { FaroMaintenance } from "../plugin/maintenance";
import type { FaroRuntime } from "../plugin/runtime";

export function registerCoreRpc(ctx: FaroContext, maintenance: FaroMaintenance, runtime: FaroRuntime): void {
  const { server } = ctx;

  server.handle(prepareFolder, async ({ kind, name }) => faro.prepareFolder(await ctx.values(), kind, name));
  server.handle(projectAdd, async ({ source, create }) => addProject(await ctx.values(), source, !!create));
  server.handle(projectJob, async ({ jobId }) => {
    const job = readJob(jobId);
    return { state: job.state, path: job.path, progress: job.progress, error: job.error };
  });
  server.handle(projectRepos, async () => ({ repos: await listRepos() }));
  server.handle(warmFolder, async ({ cwd }, { paseo }) => {
    await Promise.all([
      ctx.valuesOrNull(),
      claudeProviders(paseo).catch(() => null),
      ...(cwd && isAbsolute(cwd) ? [checkCommand(cwd).catch(() => null), projectConfig(cwd).catch(() => null)] : []),
    ]);
    return { ok: true };
  });
  server.handle(homeStats, async ({ tz }) => {
    await statsLog.loaded;
    return statsLog.summary(Date.now(), tz);
  });
  // The sidebar calls this once each time the app loads.
  server.handle(autoSweep, async (_input, { paseo }) => {
    maintenance.reconcileWaits(paseo, true);
    return { ran: await maintenance.maybeSweep(paseo) };
  });
  server.handle(gitSummary, async ({ cwd }) => {
    const [summary, check, full, plan, untrusted] = await Promise.all([
      sharedGitSummary(cwd),
      checkCommand(cwd).catch(() => null),
      fullCheckCommand(cwd).catch(() => null),
      actions.readPlan(cwd).catch(() => null),
      pendingRepoCommands(cwd).catch(() => null),
    ]);
    const drift = actions.driftOf(
      summary.files.map((f) => f.path),
      plan,
    );
    return { ...summary, check: check?.command ?? null, fullCheck: full, drift, untrusted };
  });
  server.handle(fileDiff, async ({ cwd, path }) => actions.fileDiff(cwd, path));
  void runtime;
}
