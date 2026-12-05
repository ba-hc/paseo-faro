/** Lifecycle hooks: agent modes, worktree setup and teardown, and terminal environment. */

import { startMode } from "../../shared/contracts";
import { portEnv } from "../bootstrap";
import { providerBaseNow } from "../fleet";
import { excludeScratch } from "../git";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerLifecycleHooks(ctx: FaroContext, services: FaroServices): Array<() => void> {
  const removers: Array<() => void> = [];
  // ── Modes: read-only helpers ask before acting; others get full access only when you chose it ──
  removers.push(
    ctx.server.addHook("agent.create.before", async ({ request }, { paseo }) => {
      // A worktree with its own ports: the agent's processes see them from the start.
      const ports = portEnv(String(request.config.cwd ?? ""));
      // Screenshots, progress notes and ledgers this agent may write stay out of git status.
      if (request.config.cwd) void excludeScratch(String(request.config.cwd));
      const withPorts = Object.keys(ports).length ? { ...request, env: { ...(request.env ?? {}), ...ports } } : request;
      const bypassByDefault = !!(await ctx.valuesOrNull())?.bypassByDefault;
      // A custom provider ("claude-orq") takes the modes of the one it extends (2.0.1).
      const provider = String(request.config.provider);
      const base = await providerBaseNow(paseo, provider).catch(() => undefined);
      const modeId = startMode(provider, request.config.modeId, request.metadata?.["faro.role"], bypassByDefault, base);
      return modeId ? { ...withPorts, config: { ...request.config, modeId } } : withPorts;
    }),
  );

  // ── Worktrees: copy ignored files, give ports, run setup; teardown on archive ──
  removers.push(
    ctx.server.addHook("worktree.create.after", async ({ worktree }) => {
      await services.bootstrap.created(worktree).catch((error) => console.error("Faro: worktree setup:", error));
    }),
  );
  removers.push(
    ctx.server.addHook("workspace.archive.after", async ({ workspace }) => {
      // Teardown is part of the archive: await it so the ports are back before the hook returns.
      await services.bootstrap.archived(workspace.cwd).catch((error) => console.error("Faro: worktree teardown:", error));
    }),
  );
  removers.push(
    ctx.server.addHook("terminal.create.before", async ({ request }) => {
      const ports = portEnv(request.cwd);
      if (!Object.keys(ports).length) return undefined;
      return { ...request, env: { ...ports, ...request.env } };
    }),
  );
  return removers;
}
