/**
 * `faro_why` (Faro 1.14 C): why a line is the way it is, read from git's blame and from what Faro
 * recorded when each turn ended (server/provenance.ts) and remembered about it (project memory).
 * The same words answer the "Why" screen. Git is only read; no model, no network.
 *
 * This file has no runtime import from provenance.ts (that one imports this): the way to get a
 * commit's patch-id comes in with the dependencies.
 */
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { projectPath } from "./context-tool";
import { git } from "./git";
import { projectOf, type ProjectId } from "./memory";
import { hashId, type MemoryRecord } from "../shared/memory";
import { findProv, historyAnswer, lineAnswer, parseBlame, parseLog, threadView, turnOf, type Found, type ProvRecord, type ThreadView } from "../shared/provenance";

/** The one static line added to an agent's instructions while the tool is on. */
export const WHY_NOTE = "- `faro_why` says which thread and model made a line of a file, what it was asked and what it found: call it before you change a line whose reason you can't see.";

export type WhyDeps = {
  prov: { records(): Promise<readonly ProvRecord[]> };
  memory: { records(): Promise<readonly MemoryRecord[]> };
  /** `git patch-id --stable` of each commit (by the hash as given), from server/provenance.ts; missing ones have none. */
  patchIds: (cwd: string, hashes: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  project?: (cwd: string) => Promise<ProjectId>;
  run?: typeof git;
};

export type WhyResult = { ok: boolean; text: string; commit: string | null; thread: ThreadView | null };

const OUTSIDE = "That path is outside this project. Give a path relative to the project's root.";

/** The thread of each commit (hashes in full or short): by hash, else by the change when it was rebased or cherry-picked. */
export async function foundFor(cwd: string, hashes: readonly string[], deps: Pick<WhyDeps, "prov" | "patchIds" | "project">): Promise<Map<string, Found>> {
  const project = (await (deps.project ?? projectOf)(cwd).catch(() => null))?.project ?? null;
  const records = await deps.prov.records();
  const out = new Map<string, Found>();
  const missing: string[] = [];
  for (const raw of hashes) {
    const hash = raw.toLowerCase();
    const found = findProv(records, { sha: hash, project });
    out.set(hash, found);
    if (!found.how) missing.push(hash);
  }
  // Not recorded under that hash: a rebased or cherry-picked copy has another hash and the same change.
  if (missing.length && records.length) {
    const patches = await deps.patchIds(cwd, missing).catch(() => new Map<string, string>());
    for (const hash of missing) {
      const patch = patches.get(hash);
      if (patch) out.set(hash, findProv(records, { sha: hash, patch, project }));
    }
  }
  return out;
}

/** What git said when it couldn't answer, in words an agent can act on. */
function explain(error: unknown, path: string, line: number | null): string {
  const said = `${(error as { stderr?: unknown })?.stderr ?? ""} ${error instanceof Error ? error.message : ""}`;
  if (/has only \d+ lines?/i.test(said)) return `${path} has fewer than ${line ?? "that many"} lines.`;
  if (/no such path|no such file|does not exist|not in the working tree|pathspec/i.test(said)) return `Git has no history for ${path} (a new file, or one it doesn't track).`;
  if (/not a git repository/i.test(said)) return "This folder isn't a git repository, so there is no history to read.";
  return "Couldn't read this repository's history.";
}

/**
 * The answer for a file, in plain text of at most 3,000 characters, secrets masked: with a line, the
 * commit that last changed it and the thread that made it; without, the file's last five commits.
 * Never throws; a path outside the project is refused.
 */
export async function whyFor(cwd: string, rawPath: string, line: number | null, deps: WhyDeps): Promise<WhyResult> {
  const run = deps.run ?? git;
  const path = /[\0\r\n]/.test(rawPath) ? null : projectPath(rawPath, cwd);
  if (!path) return { ok: false, text: OUTSIDE, commit: null, thread: null };
  try {
    if (line === null) {
      const out = await run(cwd, ["--literal-pathspecs", "log", "--no-merges", "--follow", "-n", "5", "--format=%H%x09%at%x09%s", "--", path], { timeout: 15_000 });
      const commits = parseLog(out);
      const found = await foundFor(cwd, commits.map((c) => c.sha), deps);
      const entries = commits.map((commit) => ({ commit, found: found.get(commit.sha) ?? { records: [], how: null } }));
      return { ok: true, text: historyAnswer({ path, entries }), commit: commits[0] ? commits[0].sha.slice(0, 7) : null, thread: null };
    }
    const blamed = parseBlame(await run(cwd, ["blame", "--porcelain", "-L", `${line},${line}`, "--", path], { timeout: 15_000 }));
    if (!blamed) return { ok: false, text: `Couldn't read who changed line ${line} of ${path}.`, commit: null, thread: null };
    if (blamed.uncommitted) return { ok: true, text: lineAnswer({ path, line, commit: null, found: { records: [], how: null }, turn: null }), commit: null, thread: null };
    const found = (await foundFor(cwd, [blamed.sha], deps)).get(blamed.sha) ?? { records: [], how: null };
    const first = found.records[0];
    const turn = first ? turnOf(await deps.memory.records().catch(() => []), first, (agentId, turnId) => `t-${hashId(agentId, turnId)}`) : null;
    const text = lineAnswer({ path, line, commit: { sha: blamed.sha, subject: blamed.subject, time: blamed.time }, found, turn });
    return { ok: true, text, commit: blamed.sha.slice(0, 7), thread: threadView(found) };
  } catch (error) {
    return { ok: false, text: explain(error, path, line), commit: null, thread: null };
  }
}

/** For each commit hash (short or full) the thread that made it, or null. Never throws. */
export async function commitThreads(cwd: string, hashes: readonly string[], deps: Pick<WhyDeps, "prov" | "patchIds" | "project">): Promise<Array<{ hash: string; thread: ThreadView | null }>> {
  try {
    const found = await foundFor(cwd, [...new Set(hashes.map((h) => h.toLowerCase()))], deps);
    return hashes.map((hash) => ({ hash, thread: threadView(found.get(hash.toLowerCase()) ?? { records: [], how: null }) }));
  } catch {
    return hashes.map((hash) => ({ hash, thread: null }));
  }
}

export type WhyToolDeps = WhyDeps & {
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tool until it reopens. */
  enabled: () => Promise<boolean>;
};

/** `faro_why`, for agents that work in a project. */
export function whyTool(deps: WhyToolDeps): AgentToolDefinition {
  return defineAgentTool({
    name: "faro_why",
    title: "Why is this line here",
    description:
      "Before you change a line whose reason you can't see: which commit last changed it, and, when Faro recorded it, the thread and model that made that commit, what that turn was asked and what it found. With no line, the file's last 5 commits and their threads. Reads git and Faro's own records; plain text, at most 3,000 characters. A commit with no record was not made in a Faro thread (or was made before Faro recorded commits).",
    input: z.object({
      path: z.string().min(1).max(300).describe("A file in this project, relative to its root"),
      line: z.number().int().min(1).max(10_000_000).optional().describe("The line number (1-based); leave it out for the file's recent commits"),
    }),
    async execute({ path, line }, { agent }) {
      if (!(await deps.enabled())) return { text: "Provenance is turned off in Faro's settings." };
      const result = await whyFor(agent.cwd, path, line ?? null, deps);
      return result.ok ? { text: result.text } : { text: result.text, isError: true };
    },
  });
}
