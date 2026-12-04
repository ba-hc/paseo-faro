/**
 * `faro_inspect` (Faro 1.24): one compact tool in place of six. `context`, `why`, `ripple`, `affected`,
 * `breaking` and `similar` run the very same tool definitions the wires register (`faro_context`,
 * `faro_why`, `faro_ripple`, `faro_affected`, `faro_contract_changes`, `faro_similar_code`): the input
 * is checked against that tool's own schema and handed to its own `execute`, so nothing is answered
 * twice. `capsule` builds the zero-exploration context capsule (server/capsule.ts). One schema on every
 * turn instead of six; Script Mode (`ops`, up to six) runs several at once and answers in one JSON.
 * Nothing here calls a model or leaves this computer.
 */
import { defineAgentTool, type AgentToolContext, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import { CAPSULE_TOKENS_MAX, buildCapsule, type CapsuleNote } from "./capsule";
import { projectPath } from "./context-tool";

export const INSPECT_OPS = ["context", "why", "ripple", "affected", "breaking", "similar", "capsule"] as const;
export type InspectOp = (typeof INSPECT_OPS)[number];
/** Script Mode's ceiling: more than this in one call is refused. */
export const INSPECT_MAX_OPS = 6;
/** Each op's answer in a batch is cut to this many characters. */
const BATCH_TEXT_MAX = 4000;

/** The one static line for the lead's instructions while the tool is on. */
export const INSPECT_NOTE =
  "- `faro_inspect` reads this repo locally (no model): `capsule` (likeliest files + their exports for a query), `context`, `why`, `ripple`, `affected`, `breaking`, `similar`. Batch independent reads in one call: `{ ops: [...] }`.";

/** The tools `faro_inspect` delegates to, by op. A missing one is an op that is off. */
export type InspectTools = Partial<Record<Exclude<InspectOp, "capsule">, AgentToolDefinition>>;

export type InspectDeps = {
  tools: InspectTools;
  /** Whether `capsule` is offered. */
  capsule?: boolean;
  /** Project notes for the capsule, scoped by the capsule itself. */
  memoryNotes?: (cwd: string) => Promise<readonly CapsuleNote[]>;
  /** Tests: the capsule builder. */
  build?: typeof buildCapsule;
};

/** Which op runs which named tool, for picking them out of the wires' `tools()`. */
export const INSPECT_TOOL_NAMES: Readonly<Record<Exclude<InspectOp, "capsule">, string>> = {
  context: "faro_context",
  why: "faro_why",
  ripple: "faro_ripple",
  affected: "faro_affected",
  breaking: "faro_contract_changes",
  similar: "faro_similar_code",
};

/** The tool called `name` among `tools`, or undefined. */
export const toolNamed = (tools: readonly AgentToolDefinition[], name: string): AgentToolDefinition | undefined => tools.find((t) => t.name === name);

const pathArg = z.string().min(1).max(300);
const opFields = {
  paths: z.array(pathArg).max(40).optional().describe("context (1-8), ripple, affected, breaking: files relative to the project root"),
  path: pathArg.optional().describe("why, similar: one file"),
  line: z.number().int().min(1).max(10_000_000).optional().describe("why: 1-based line"),
  code: z.string().min(1).max(40_000).optional().describe("similar: the code to look for"),
  startLine: z.number().int().min(1).optional().describe("similar: range start"),
  endLine: z.number().int().min(1).optional().describe("similar: range end"),
  query: z.string().max(300).optional().describe("capsule: what you are looking for"),
  files: z.array(pathArg).max(12).optional().describe("capsule: seed files"),
  maxTokens: z.number().int().min(200).max(CAPSULE_TOKENS_MAX).optional().describe("capsule: size cap (default 2000)"),
};
type OpInput = { op?: string } & { [K in keyof typeof opFields]?: z.output<(typeof opFields)[K]> };
export type InspectInput = OpInput & { ops?: OpInput[] };
export type InspectAnswer = { op: string; ok: boolean; text: string };

const OUTSIDE = "That path is outside this project. Give a path relative to the project's root.";

/** Every path an op names, checked against the project's folder: the first one that climbs out, or null. */
function outsidePath(input: OpInput, cwd: string): string | null {
  const all = [...(input.paths ?? []), ...(input.files ?? []), ...(input.path === undefined ? [] : [input.path])];
  for (const p of all) if (typeof p !== "string" || !projectPath(p, cwd)) return String(p).slice(0, 200);
  return null;
}

/** The fields of an op that its tool takes, nothing else: the tool's own schema checks them. */
function argsFor(op: Exclude<InspectOp, "capsule">, input: OpInput): Record<string, unknown> {
  const pick = (keys: Array<keyof OpInput>) => Object.fromEntries(keys.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
  switch (op) {
    case "context":
    case "ripple":
    case "affected":
    case "breaking":
      return pick(["paths"]);
    case "why":
      return pick(["path", "line"]);
    case "similar":
      return pick(["code", "path", "startLine", "endLine"]);
  }
}

/** The zod issues as one short line an agent can act on. */
const issuesText = (error: z.ZodError) =>
  error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
    .join("; ");

/** One op, never throwing: an op that is off, bad input or a path outside the project is an answer with ok false. */
async function runOp(input: OpInput, deps: InspectDeps, context: AgentToolContext): Promise<InspectAnswer> {
  const op = String(input.op ?? "");
  const cwd = context.agent.cwd;
  if (!(INSPECT_OPS as readonly string[]).includes(op)) return { op, ok: false, text: `Unknown op "${op.slice(0, 40)}". Use one of: ${INSPECT_OPS.join(", ")}.` };
  if (!cwd) return { op, ok: false, text: "This agent has no project folder." };
  const outside = outsidePath(input, cwd);
  if (outside !== null) return { op, ok: false, text: `${OUTSIDE} (${outside})` };
  if (op === "capsule") {
    if (!deps.capsule) return { op, ok: false, text: "The capsule is turned off for this agent." };
    const memoryNotes = deps.memoryNotes ? await deps.memoryNotes(cwd).catch(() => [] as CapsuleNote[]) : [];
    const capsule = await (deps.build ?? buildCapsule)({ cwd, query: input.query, files: input.files, maxTokens: input.maxTokens, memoryNotes: [...memoryNotes] });
    return { op, ok: true, text: capsule.text };
  }
  const key = op as Exclude<InspectOp, "capsule">;
  const tool = deps.tools[key];
  if (!tool) return { op, ok: false, text: `"${op}" is turned off for this agent.` };
  const parsed = tool.input.safeParse(argsFor(key, input));
  if (!parsed.success) return { op, ok: false, text: `Bad input for "${op}": ${issuesText(parsed.error)}` };
  const result: AgentToolResult = await tool.execute(parsed.data, context);
  return { op, ok: !result.isError, text: String(result.text ?? "") };
}

/** The ops this tool offers, in the fixed order. */
export function inspectOps(deps: Pick<InspectDeps, "tools" | "capsule">): InspectOp[] {
  return INSPECT_OPS.filter((op) => (op === "capsule" ? !!deps.capsule : !!deps.tools[op]));
}

/** `faro_inspect`, offering only the ops in `deps` (the schema names them, nothing else). */
export function inspectTool(deps: InspectDeps): AgentToolDefinition {
  const offered = inspectOps(deps);
  const names = (offered.length ? offered : ["capsule"]) as [InspectOp, ...InspectOp[]];
  const one = z.object({ op: z.enum(names), ...opFields });
  const input = z
    .object({
      op: z.enum(names).optional(),
      ...opFields,
      ops: z.array(one).min(1).max(INSPECT_MAX_OPS).optional().describe(`Script Mode: up to ${INSPECT_MAX_OPS} independent ops run in parallel; the answer is one JSON`),
    });
  return defineAgentTool({
    name: "faro_inspect",
    title: "Inspect this repository",
    description: `Local, model-free reads of this repository. Ops: ${offered.join(", ")}. capsule: likeliest files for \`query\`/\`files\` with their exported symbols and project notes, within \`maxTokens\`. context: what changes with \`paths\` and which tests cover them. why: which thread made \`path\`:\`line\`. ripple: callers your change left on an old signature. affected: tests that import what changed. breaking: API contract changes that break clients. similar: code like \`code\` (or \`path\` + lines) already here. Batch independent reads with \`ops\` (max ${INSPECT_MAX_OPS}).`,
    input,
    async execute(raw, context) {
      const value = raw as InspectInput;
      if (value.ops !== undefined) {
        if (!Array.isArray(value.ops) || value.ops.length === 0 || value.ops.length > INSPECT_MAX_OPS) {
          return { isError: true, text: `Script Mode takes 1 to ${INSPECT_MAX_OPS} ops in one call.` };
        }
        const settled = await Promise.allSettled(value.ops.map((op) => runOp(op, deps, context)));
        const results = settled.map((s, i): InspectAnswer => {
          if (s.status === "fulfilled") return { ...s.value, text: s.value.text.length > BATCH_TEXT_MAX ? `${s.value.text.slice(0, BATCH_TEXT_MAX - 1)}…` : s.value.text };
          return { op: String(value.ops![i]?.op ?? ""), ok: false, text: "Couldn't read this repository." };
        });
        const structured = { results };
        return { text: JSON.stringify(structured), structuredContent: structured, isError: results.every((r) => !r.ok) };
      }
      if (value.op === undefined) return { isError: true, text: "Give `op` for one read, or `ops` for several." };
      try {
        const answer = await runOp(value, deps, context);
        return answer.ok ? { text: answer.text } : { isError: true, text: answer.text };
      } catch {
        return { isError: true, text: "Couldn't read this repository." };
      }
    },
  });
}
