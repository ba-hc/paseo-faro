/**
 * `faro_ripple` (Faro 1.15 C): the public functions an agent's changes renamed, removed or gave other
 * parameters, and the uses it hasn't updated, read from git by `server/ripple.ts`. Plain text, short.
 * The same file wires the Changes tab's two calls: `faro.ripple.read` (the card) and `faro.ripple.tell`
 * (queue the list to the lead, the way the lab's Tell does). Nothing here calls a model.
 */
import { defineAgentTool, type AgentToolDefinition, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { FaroValues } from "../shared/contracts";
import { redactSecrets } from "../shared/redact";
import { rippleRead, rippleTell } from "../shared/ripple-contracts";
import { rippleText, tellText } from "../shared/ripple";
import { readRipple } from "./ripple";
import { fixDepsOf } from "./review-wire";

/** The one static line added to an agent's instructions while the tool is on. */
export const RIPPLE_NOTE = "- `faro_ripple` lists the public functions your change renamed, removed or gave other parameters, and the uses still written for the old shape: call it before you finish a change like that.";

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => String(error instanceof Error ? error.message : error).split(/\r?\n/)[0]!.trim();

export type RippleToolDeps = {
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tool until it reopens. */
  enabled: () => Promise<boolean>;
  read?: typeof readRipple;
};

/** `faro_ripple`, for agents that work in a project. */
export function rippleTool(deps: RippleToolDeps): AgentToolDefinition {
  return defineAgentTool({
    name: "faro_ripple",
    title: "Which callers are not updated",
    description:
      "After you rename a public function or class, remove one, or change what it takes (a parameter fewer, a required one more): which uses of it elsewhere in this repository were not updated by your changes (file:line), found by name in the tracked files. Reads git; plain text, a line per function. 'No public function changed shape' when nothing did. It searches by name, so a different function with the same name can show up.",
    input: z.object({
      paths: z.array(z.string().min(1).max(300)).max(20).optional().describe("Only the functions defined in these files (relative to the project's root); leave out for everything this branch changed"),
    }),
    async execute({ paths }, { agent }) {
      if (!(await deps.enabled())) return { text: "The ripple check is turned off in Faro's settings." };
      try {
        const view = await (deps.read ?? readRipple)(agent.cwd, paths?.length ? { paths } : {});
        return { text: redactSecrets(rippleText(view)) };
      } catch {
        return { isError: true, text: "Couldn't read this repository's changes." };
      }
    },
  });
}

export type RippleDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export type RippleWire = {
  /** `faro_ripple`, for the `agent.open.before` hook to offer while Settings has it on. */
  tools(): AgentToolDefinition[];
  dispose(): void;
};

export function registerRipple(server: PluginServerContext, deps: RippleDeps): RippleWire {
  const tool = rippleTool({ enabled: async () => (await deps.values())?.rippleTool !== false });
  /** One Tell at a time per agent, so two taps can't both read an empty queue and add the same list twice. */
  const tells = new Map<string, Promise<unknown>>();
  const serialTell = <T>(agentId: string, job: () => Promise<T>): Promise<T> => {
    const run = (tells.get(agentId) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tells.set(agentId, tail);
    void tail.then(() => {
      if (tells.get(agentId) === tail) tells.delete(agentId);
    });
    return run;
  };

  // The card reads the same answer the tool gives, with the lists; it works whether or not the tool is on.
  server.handle(rippleRead, async ({ cwd, fresh }) => {
    const view = await readRipple(cwd, { fresh: fresh === true });
    return { symbols: view.symbols, more: view.more, at: view.at };
  });

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and
  // queue Fix uses. The text is built here from a fresh read; the client sends only whom to tell.
  server.handle(rippleTell, async ({ cwd, agentId }, { paseo }) =>
    serialTell(agentId, async () => {
      const via = fixDepsOf(paseo);
      try {
        const agent = await via.agent(agentId);
        if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
        const text = tellText(await readRipple(cwd, { fresh: true }));
        if (!text) return { ok: false, message: "Nothing to send: every use is already updated.", queued: false };
        const message = redactSecrets(text);
        if (!busy(agent.status)) {
          await via.send(agentId, message);
          return { ok: true, queued: false, message: "Sent to the agent." };
        }
        if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
        await via.queue.add(agentId, message);
        return { ok: true, queued: true, message: "Queued for when the turn ends." };
      } catch (error) {
        return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
      }
    }),
  );

  return {
    tools: () => [tool],
    dispose() {
      // The handlers live as long as the daemon's plugin does; there is nothing of its own to stop.
    },
  };
}
