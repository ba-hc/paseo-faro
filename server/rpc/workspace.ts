/** Workspace RPCs: restart fresh, the PR panel and the last turn's changes. */

import { prAction, readPr, restartAgent, turnChanges, turnFileDiff } from "../../shared/contracts";
import { turnChanges as readTurnChanges, turnFileDiff as readTurnFileDiff } from "../lastturn";
import { mergePr, prStatus, reviewPrompt } from "../pr";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";

export function registerWorkspaceRpc(ctx: FaroContext, services: FaroServices): void {
  const { server } = ctx;

  server.handle(restartAgent, async ({ agentId }, { paseo }) => services.restarts.request(paseo, agentId, await ctx.valuesOrNull()));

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

  server.handle(turnChanges, async ({ cwd, agentId }, { paseo }) => readTurnChanges(paseo, agentId, cwd));
  server.handle(turnFileDiff, async ({ cwd, agentId, path }, { paseo }) => readTurnFileDiff(paseo, agentId, cwd, path));
}
