/**
 * `faro_similar_code` (Faro 1.18 B): before you write a helper, a function or a block, whether the repository already has
 * code like it. Give it the code (up to about 300 lines) or a file and a range of lines; it answers with up to five
 * places, as `path:lines`, how alike each is, whether it is the same code or the same shape with names or values
 * changed, and the first three lines of each. The index is built by `server/twice.ts` from git; this file is the tool
 * and the one line it adds to an agent's instructions. Nothing here calls a model, and nothing leaves this computer.
 */
import { isAbsolute } from "node:path";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { READ_ONLY_ROLES } from "../shared/contracts";
import { redactSecrets } from "../shared/redact";
import { similarText } from "../shared/twice";
import { git } from "./git";
import type { SimilarAnswer, SimilarInput } from "./twice";

/** The one static line added to an agent's instructions while the tool is on. */
export const TWICE_NOTE = "- `faro_similar_code` looks for code like some code you give it in this repository: call it before you write a helper, to see whether one exists.";

export type TwiceToolDeps = {
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tool until it reopens. */
  enabled: () => Promise<boolean>;
  /** The search (`similarTo` in `server/twice.ts`), passed in so this file doesn't depend on that one. */
  similar: (cwd: string, input: SimilarInput) => Promise<SimilarAnswer>;
};

export type TwiceToolWire = {
  /** `faro_similar_code`, for the `agent.open.before` hook to offer while Settings has it on. */
  tools(): AgentToolDefinition[];
  /** Whether an agent that is being opened should get the tool: a git project, not a read-only helper. */
  wants(o: { cwd: string; role: string | undefined; kind: string | null }): Promise<boolean>;
  dispose(): void;
};

/** `faro_similar_code`, for agents that work in a git project. */
export function similarTool(deps: TwiceToolDeps): AgentToolDefinition {
  return defineAgentTool({
    name: "faro_similar_code",
    title: "Is there code like this already?",
    description:
      "Before you write a helper, a function or a block: whether this repository already has code like it. Give `code` (up to about 300 lines, six or more) or `path` with `startLine` and `endLine`. Compares it with every source file at the commit this branch forked from, and with the new code this branch has added since, read from git on this computer. Names and values do not matter: the same steps with other names are found. Returns up to five places as path:lines, how alike each is, whether it is the same code or the same shape, and the first three lines of each. Reuse a place that does what you need instead of writing a second one. Nothing is sent anywhere and no model reads it.",
    input: z.object({
      code: z.string().min(1).max(40_000).optional().describe("The code you are about to write or have written, up to about 300 lines"),
      path: z.string().min(1).max(300).optional().describe("A file of this project, to look for code like a range of its lines (give startLine and endLine)"),
      startLine: z.number().int().min(1).optional().describe("First line of the range, 1-based"),
      endLine: z.number().int().min(1).optional().describe("Last line of the range (at most 300 lines after the first)"),
    }),
    async execute(input, { agent }) {
      if (!(await deps.enabled())) return { text: "The similar-code search is turned off in Faro's settings." };
      try {
        const answer = await deps.similar(agent.cwd, input);
        if (answer.problem) return { text: answer.problem };
        return { text: redactSecrets(similarText(answer.found, answer.note)) };
      } catch {
        return { isError: true, text: "Couldn't search this repository." };
      }
    },
  });
}

/** `faro_similar_code` and the rule for who gets it. */
export function twiceTool(deps: TwiceToolDeps): TwiceToolWire {
  const tool = similarTool(deps);
  return {
    tools: () => [tool],
    async wants({ cwd, role, kind }) {
      // Council seats, critics, judges and side questions only read; a quick or explore task keeps its tools few.
      if ((role && READ_ONLY_ROLES.has(role)) || kind === "explore" || kind === "quick") return false;
      if (!cwd || !isAbsolute(cwd)) return false;
      // A project is a git repository: a folder with no `.git` has no history to compare with.
      return git(cwd, ["rev-parse", "--show-toplevel"]).then(() => true, () => false);
    },
    dispose() {
      // The handlers live as long as the daemon's plugin does; there is nothing of its own to stop.
    },
  };
}
