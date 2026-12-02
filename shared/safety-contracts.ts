import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Cards and RPCs for the safety hard checks of Faro 1.13: secrets, hidden characters, new
 * dependencies, agent instruction files and "usually changes with". The findings travel inside
 * `faro.review.hard-checks`; these are the three things you can do about them.
 */

const kept = z.object({ reason: z.string(), at: z.string() }).nullable();

export const secretOut = z.object({ path: z.string(), line: z.number(), kind: z.string(), masked: z.string(), inTest: z.boolean(), key: z.string(), kept });
export const hiddenOut = z.object({ path: z.string(), line: z.number(), chars: z.array(z.string()), kinds: z.array(z.string()), shown: z.string(), key: z.string(), kept });
export const depOut = z.object({
  eco: z.enum(["npm", "pypi", "crates", "go"]),
  name: z.string(),
  /** An npm alias (`npm:other@1`): the package that is really installed. */
  real: z.string().optional(),
  spec: z.string(),
  section: z.string(),
  manifest: z.string(),
  how: z.enum(["new", "source"]),
  lookalike: z.string().nullable(),
  notInLock: z.boolean(),
  installScript: z.boolean(),
  unpinned: z.enum(["git", "tarball", "path"]).nullable(),
  key: z.string(),
  kept,
});
export const agentNoteOut = z.object({ line: z.number(), kind: z.string(), text: z.string() });
export const agentFileOut = z.object({ path: z.string(), status: z.enum(["A", "M", "D", "R"]), notes: z.array(agentNoteOut), hidden: z.number() });
export const coNoteOut = z.object({ file: z.string(), partner: z.string(), n: z.number(), of: z.number() });

/**
 * Keep a finding that holds the merge (a secret, hidden characters, a lookalike package) as it is,
 * with your reason: the reason goes to the PR as a comment. `undo` lets the hold back on. The
 * key is the one the finding came with; a skipped test goes through `faro.review.keep-skip`.
 */
export const safetyKeep = defineRpc({
  name: "faro.safety.keep",
  input: z.object({ cwd: z.string(), agentId: z.string().nullable().optional(), key: z.string().min(1).max(600), reason: z.string().max(400).optional(), undo: z.boolean().optional() }),
  output: z.object({ message: z.string(), commented: z.boolean() }),
});

/**
 * Ask npm's public registry about a package the branch adds: does it exist, when was it first
 * published, where is its repository. Only on your tap: it sends the package name off the machine.
 * npm only; for other ecosystems `checked` is false and the message says so.
 */
export const registryCheck = defineRpc({
  name: "faro.safety.registry",
  input: z.object({ cwd: z.string(), name: z.string().min(1).max(214), eco: z.string().max(12) }),
  output: z.object({
    checked: z.boolean(),
    exists: z.boolean().nullable(),
    created: z.string().nullable(),
    ageDays: z.number().nullable(),
    fresh: z.boolean(),
    repository: z.string().nullable(),
    message: z.string(),
  }),
});

/** Scan the agent instruction files as they are at HEAD (not only what the branch changed) for the same patterns. Reads files only. */
export const agentFilesScan = defineRpc({
  name: "faro.safety.agent-files",
  input: z.object({ cwd: z.string() }),
  output: z.object({ files: z.array(z.string()), findings: z.array(z.object({ path: z.string() }).extend(agentNoteOut.shape)), at: z.string() }),
});
