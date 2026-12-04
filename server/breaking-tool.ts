/**
 * `faro_contract_changes` (Faro 1.17 C): which changes to this repository's API contract (OpenAPI or Swagger, GraphQL
 * schema, protobuf) break clients built for the old one, read from git by `server/breaking.ts`. Plain text, short.
 * The same file wires the Changes tab's two calls: `faro.breaking.read` (the card) and `faro.breaking.tell` (queue the
 * breaking changes to the lead, once, the way the lab's Tell does). Nothing here calls a model, and nothing is sent
 * anywhere but to the agent you tap Tell for.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { defineAgentTool, type AgentToolDefinition, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { breakingRead, breakingTell } from "../shared/breaking-contracts";
import { breakingText, onlyPaths, signatureOf, tellText } from "../shared/breaking";
import { READ_ONLY_ROLES, type FaroValues } from "../shared/contracts";
import { redactSecrets } from "../shared/redact";
import { gitTopOf } from "./git";
import { readBreaking } from "./breaking";
import { fixDepsOf } from "./review-wire";

/** The one static line added to an agent's instructions while the tool is on. */
export const BREAKING_NOTE = "- `faro_contract_changes` lists the changes to this repository's API contract (OpenAPI, GraphQL, protobuf) that break clients built for the old one: call it before you finish a change to such a file.";

/** The key on the agent that remembers which list it was last told, so the same list isn't sent twice. */
const TOLD_META = "faro.breaking.told";

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => redactSecrets(String(error instanceof Error ? error.message : error).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

export type BreakingToolDeps = {
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tool until it reopens. */
  enabled: () => Promise<boolean>;
  read?: typeof readBreaking;
};

/** `faro_contract_changes`, for agents that work in a git project. */
export function breakingTool(deps: BreakingToolDeps): AgentToolDefinition {
  return defineAgentTool({
    name: "faro_contract_changes",
    title: "Which contract changes break clients",
    description:
      "After you change an OpenAPI or Swagger spec, a GraphQL schema or a .proto file: which of the changes break clients built for the old contract (a mobile app, partners, other services, which can't be found by searching this repository). Compares each contract file this branch changed with its version where the branch forked, read from git: an operation, type, field or rpc removed, a required parameter, argument or property added, a type changed, an enum value removed, credentials added. Plain text; breaking changes first, the safe ones folded. 'No API contract file changed' when none did. A file it can't read (YAML anchors, for one) is named, never guessed at.",
    input: z.object({
      paths: z.array(z.string().min(1).max(300)).max(20).optional().describe("Only these contract files (relative to the project's root); leave out for everything this branch changed"),
    }),
    async execute({ paths }, { agent }) {
      if (!(await deps.enabled())) return { text: "The contract check is turned off in Faro's settings." };
      try {
        const view = await (deps.read ?? readBreaking)(agent.cwd, {});
        return { text: redactSecrets(breakingText(onlyPaths(view, paths))) };
      } catch {
        return { isError: true, text: "Couldn't read this repository's changes." };
      }
    },
  });
}

export type BreakingDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export type BreakingWire = {
  /** `faro_contract_changes`, for the `agent.open.before` hook to offer while Settings has it on. */
  tools(): AgentToolDefinition[];
  /** Whether an agent that is being opened should get the tool: a git project, not a read-only helper. */
  wants(o: { cwd: string; role: string | undefined; kind: string | null }): Promise<boolean>;
  dispose(): void;
};

export function registerBreaking(server: PluginServerContext, deps: BreakingDeps): BreakingWire {
  const tool = breakingTool({ enabled: async () => (await deps.values())?.breakingTool !== false });
  /** One Tell at a time per agent, so two taps can't both read the old mark and send the same list twice. */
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
  server.handle(breakingRead, async ({ cwd, fresh }) => readBreaking(cwd, { fresh: fresh === true }));

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue Fix uses.
  // The text is built here from a fresh read; the client sends only whom to tell. Once for each list of changes.
  server.handle(breakingTell, async ({ cwd, agentId }, { paseo }) =>
    serialTell(agentId, async () => {
      const via = fixDepsOf(paseo);
      try {
        const agent = await via.agent(agentId);
        if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
        const view = await readBreaking(cwd, { fresh: true });
        const text = tellText(view);
        if (!text) return { ok: false, message: "Nothing to send: no change breaks a client.", queued: false };
        const sig = createHash("sha1").update(signatureOf(view)).digest("hex").slice(0, 16);
        if (agent.metadata?.[TOLD_META] === sig) return { ok: true, queued: false, message: "The agent already has this list." };
        const mark = (): Promise<void> => paseo.agents.ref(agentId).setMetadata({ [TOLD_META]: sig } as never).then(() => undefined, () => undefined);
        const message = redactSecrets(text);
        if (!busy(agent.status)) {
          await via.send(agentId, message);
          await mark();
          return { ok: true, queued: false, message: "Sent to the agent." };
        }
        if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
        await via.queue.add(agentId, message);
        await mark();
        return { ok: true, queued: true, message: "Queued for when the turn ends." };
      } catch (error) {
        return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
      }
    }),
  );

  return {
    tools: () => [tool],
    async wants({ cwd, role, kind }) {
      // Council seats, critics, judges and side questions only read; a quick or explore task keeps its tools few.
      if ((role && READ_ONLY_ROLES.has(role)) || kind === "explore" || kind === "quick") return false;
      if (!cwd || !isAbsolute(cwd)) return false;
      // A project is a git repository: a folder with no `.git` has no history to compare with.
      return !!(await gitTopOf(cwd));
    },
    dispose() {
      // The handlers live as long as the daemon's plugin does; there is nothing of its own to stop.
    },
  };
}
