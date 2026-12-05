/** Core RPCs: folders and projects, git summary, Home's numbers and the sidebar sweep. */

import { isAbsolute } from "node:path";
import { approveTrust, autoSweep, fileDiff, gitSummary, prepareFolder, readTrust } from "../../shared/contracts";
import * as actions from "../actions";
import { checkCommand, fullCheckCommand, invalidateCheck, pendingRepoCommands } from "../check";
import { trustPreview } from "../repofiles";
import { allowCheck, trustIfUnchanged } from "../trust";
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
  // 2.0.3: the Review panel's trust strip. What waits, and the exact bytes the hash covers.
  server.handle(readTrust, async ({ cwd }) => {
    if (!cwd || !isAbsolute(cwd)) return { pending: null, files: [], hash: null };
    const [pending, preview] = await Promise.all([pendingRepoCommands(cwd), trustPreview(cwd)]);
    return { pending, files: preview.files, hash: preview.hash };
  });
  server.handle(approveTrust, async ({ cwd, hash, allowCheck: command }) => {
    if (!cwd || !isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    if (hash) {
      // Only the bytes shown: an edit after the read leaves the files untrusted.
      // A file over 64 KB is refused by trustIfUnchanged (it throws): said, not thrown.
      const trusted = await trustIfUnchanged(cwd, hash).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
      if (trusted instanceof Error) return { ok: false, message: trusted.message };
      if (trusted === null) return { ok: false, message: "The .faro files changed since they were shown. Refresh and review them again." };
      invalidateCheck(cwd);
      return { ok: true, message: "Trusted .faro files for this repo." };
    }
    if (command) {
      // Never a client's command: only the check Faro detected itself, and only while it is still the one shown.
      const check = await checkCommand(cwd);
      if (!check?.detected || check.command !== command) return { ok: false, message: "The detected check changed. Refresh and try again." };
      await allowCheck(cwd, check.command);
      invalidateCheck(cwd);
      return { ok: true, message: "Allowed project check for this repo." };
    }
    return { ok: false, message: "Nothing to trust." };
  });
  void runtime;
}
