/** Core RPCs: profiles, folders, git, checks, trust, worktrees, logs and diagnostics. */

import { isAbsolute } from "node:path";
import {
  attachContext,
  autoSweep,
  archiveWorktrees,
  captainHome,
  fileDiff,
  gitSummary,
  listProfiles,
  listWorktrees,
  prepareFolder,
  projectTools,
  quickCommit,
  readInsights,
  readLogs,
  readScenery,
  readWallpaper,
  runCheck,
  runDoctor,
  sweepWorkspaces,
  trustProject,
  verifyWorkspace,
  wallpaperKey,
} from "../../shared/contracts";
import * as actions from "../actions";
import { checkCommand, fullCheckCommand, invalidateCheck, pendingRepoCommands, runCheck as runProjectCheck } from "../check";
import { doctor } from "../doctor";
import * as faro from "../faro";
import { sharedGitSummary } from "../git";
import { insights } from "../insights";
import { recentLogs } from "../log";
import type { FaroContext } from "../plugin/context";
import type { FaroMaintenance } from "../plugin/maintenance";
import type { FaroRuntime } from "../plugin/runtime";
import { readSceneryImage } from "../scenery";
import { allowCheck, forgetTrust, trustIfUnchanged, trustRepo } from "../trust";
import { archiveWorktrees as archiveWorktreeSpaces, listWorktrees as listWorktreeSpaces } from "../worktrees";

export function registerCoreRpc(ctx: FaroContext, maintenance: FaroMaintenance, runtime: FaroRuntime): void {
  const { server } = ctx;

  server.handle(listProfiles, async (_input, { paseo }) => faro.readProfiles(paseo));
  server.handle(captainHome, async (_input, { paseo }) => faro.captainHome(paseo, await ctx.valuesOrNull()));
  server.handle(prepareFolder, async ({ kind, name }) => faro.prepareFolder(await ctx.values(), kind, name));
  server.handle(sweepWorkspaces, async ({ dryRun }, { paseo }) => faro.sweep(paseo, await ctx.values(), dryRun));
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
  server.handle(trustProject, async ({ cwd, trust, hash, check }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    let files: string[] = [];
    if (!trust) await forgetTrust(cwd);
    else if (check) {
      // Exactly the command the card showed, detected again here: never one the client names.
      invalidateCheck(cwd);
      const found = await checkCommand(cwd);
      if (!found?.detected || found.command !== check) throw new Error("The check changed since it was shown. Look at it again before allowing it.");
      await allowCheck(cwd, check);
    } else if (hash) {
      // Only what the card showed: an edit since then (an agent rewriting .faro/check) isn't trusted.
      const done = await trustIfUnchanged(cwd, hash);
      if (!done) throw new Error("The .faro files changed since they were shown. Look at them again before trusting.");
      files = done;
    } else files = await trustRepo(cwd);
    invalidateCheck(cwd);
    return { files };
  });
  server.handle(runCheck, async ({ cwd }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    // You pressed Run check with the command in view.
    const run = await runProjectCheck(cwd, { asked: true });
    if (run.command) {
      insights.record("localChecks");
      if (run.ok) insights.record("localPasses");
    }
    return run;
  });
  server.handle(verifyWorkspace, async ({ cwd, agentId }, { paseo }) => {
    const result = await actions.verify(paseo, cwd, agentId ?? null);
    if (result.command && !result.ok) ctx.fire({ event: "onVerifyFail", cwd, title: `${result.command} fails`, detail: result.output.slice(-600), agentId: agentId ?? null, ok: false });
    return result;
  });
  server.handle(quickCommit, async (input, { paseo }) => actions.quickCommit(paseo, await ctx.valuesOrNull(), input));
  server.handle(attachContext, async ({ cwd, what }) => actions.attach(cwd, what));
  server.handle(fileDiff, async ({ cwd, path }) => actions.fileDiff(cwd, path));
  server.handle(projectTools, async ({ cwd }) => actions.projectTools(cwd));
  server.handle(listWorktrees, async (_input, { paseo }) => ({ worktrees: await listWorktreeSpaces(paseo) }));
  server.handle(archiveWorktrees, async ({ ids }, { paseo }) => archiveWorktreeSpaces(paseo, ids));
  server.handle(readInsights, async ({ days }) => {
    const n = days ?? 7;
    return { days: n, counts: insights.summary(n) };
  });
  server.handle(readLogs, async ({ limit }) => ({ entries: recentLogs(limit ?? 50) }));
  server.handle(runDoctor, async ({ cwd }, { paseo }) => ({ items: await doctor(paseo, await ctx.valuesOrNull(), cwd) }));
  server.handle(readWallpaper, async () => faro.readWallpaper(await ctx.values()));
  server.handle(readScenery, async ({ key }) => ({ dataUrl: await readSceneryImage(key) }));
  server.handle(wallpaperKey, async () => faro.wallpaperKey(await ctx.values()));
  void runtime;
}
