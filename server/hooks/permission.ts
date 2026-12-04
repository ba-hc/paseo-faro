/** Permission requests: contract limits, the rule of two, auto-allow rules, review, and your notices. */

import { LEAK_TITLE, sentenceOf } from "../../shared/taint";
import { redactSecrets } from "../../shared/redact";
import { invalidateGitCache } from "../git";
import { alertTypeOf, shellOf } from "../interrupt";
import type { FaroContext } from "../plugin/context";
import type { FaroServices } from "../plugin/services";
import type { LateWires } from "./open";

export function registerPermissionHooks(ctx: FaroContext, services: FaroServices, late: LateWires): Array<() => void> {
  const removers: Array<() => void> = [];
  const presence = () => ({ focused: services.calm.focused(), busy: services.calm.busy() });

  removers.push(
    ctx.server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      const wires = late.wires;
      if (!wires) throw new Error("Faro's feature wires are not ready.");
      if (agent.background) return;
      ctx.remember({ paseo });
      // 1.12 D: a limit of the agent's mission refuses the request first, before a rule of yours could allow it.
      if (await wires.contract.enforce(paseo, agent, request as never)) return;
      const current = await ctx.valuesOrNull();
      await services.interrupts.note(paseo, agent, request).catch((error) => console.error("Faro: request:", error));
      // 1.13 T: a request that would complete untrusted content, a secret and a way to send data out is answered for nobody.
      const leak = await services.taint.gate(paseo, agent, request as never, current).catch((error) => (console.error("Faro: rule of two:", error), null));
      const reqId = (request as { id?: string }).id;
      // 1.23.1: deny a post-green re-run of the project check once per tree before auto-allow or prompt escalation.
      if (!leak && typeof reqId === "string" && (await services.guards.respondToPermission(paseo, agent.id, { id: reqId, command: shellOf(request)?.command ?? null, cwd: agent.cwd }))) return;
      // Covered by an Always rule of yours, or only the thread's own files: answered before you see it.
      if (!leak && (await services.interrupts.autoAllow(paseo, agent, request, current))) return;
      // 1.12 F: Approve for me (only with its setting and this thread's switch on).
      if (!leak && (await wires.review.approve(paseo, agent, request as never, current).catch((error) => (console.error("Faro: approve:", error), false)))) return;
      // A snoozed agent asking again wakes early; this notice speaks for it.
      services.interrupts.event(paseo, agent.id, "asked");
      void services.waits.request(paseo, agent.id, request, { cwd: agent.cwd, workspaceId: agent.workspaceId }).catch((error) => console.error("Faro: waiting mark:", error));
      // The third leg is as loud as a command that can't be undone: critical, whatever your levels say.
      const type = leak ? "destructive" : alertTypeOf(request, agent.cwd);
      if (!(await services.interrupts.needsYou(paseo, type, agent, current, presence()))) return;
      const kind = (request as { kind?: string }).kind;
      const what =
        type === "destructive" ? "wants to run something that can't be undone" : kind === "question" ? "has a question" : kind === "plan" ? "wants plan approval" : "needs permission";
      // A shell request says what it runs (secrets masked); anything else, its own title.
      const shell = shellOf(request);
      try {
        await ctx.notify({
          title: leak ? LEAK_TITLE.replace("{name}", agent.title ?? "An agent") : `${agent.title ?? "An agent"} ${what}`,
          body: leak
            ? [sentenceOf(leak), shell ? redactSecrets(shell.command) : ""].filter(Boolean).join("\n")
            : shell
              ? redactSecrets(shell.command)
              : ((request as { title?: string; description?: string }).title ?? "Open it to answer."),
          // One key per request: Paseo drops a repeated key for 60 s, and a second request is news.
          key: `needs:${agent.id}:${(request as { id?: string }).id ?? Date.now()}`.slice(0, 128),
          open: { type: "agent", agentId: agent.id },
        });
      } catch (error) {
        console.error("Faro: permission notice:", error);
      }
    }),
  );

  removers.push(
    ctx.server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
      if (agent.background) return;
      // An allowed write or mkdir makes those files the thread's own.
      services.interrupts.settled(agent.id, requestId, resolution?.behavior === "allow");
      // 1.25: an allowed edit or command may change the tree: the hot tree caches read it again.
      if (resolution?.behavior === "allow" && agent.cwd) invalidateGitCache(agent.cwd);
      void services.waits.resolve(paseo, agent.id, requestId).catch((error) => console.error("Faro: waiting mark:", error));
    }),
  );

  return removers;
}
