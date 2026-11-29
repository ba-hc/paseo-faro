/**
 * "Last turn" in the Overview panel: the files changed since the lead's pre-turn checkpoint (the
 * `git stash create` commit Faro takes before each turn, or HEAD when the tree was clean), with
 * line counts and each file's diff against it. That is what Rewind would put back.
 * Untracked files are not in a checkpoint, so new files the turn left untracked don't show here,
 * and Rewind leaves them in place.
 */
import { isAbsolute } from "node:path";
import type { PaseoApi } from "./paseo";
import { CHECKPOINT_META, type GitFile } from "../shared/contracts";
import { stripAnsi } from "../shared/clean";
import { git, parseNumstat } from "./git";
import { readCheckpoint } from "./guard";
import { isSha } from "./handback";
import { normPath } from "../shared/path";

const DIFF_MAX = 12_000;
const MAX_FILES = 500;

const norm = normPath;

/**
 * Parses `git diff --name-status -z`: "M\0path\0", and for renames and copies "R087\0old\0new\0".
 * Exported for tests.
 */
export function parseNameStatus(raw: string): Array<{ status: string; path: string }> {
  const out: Array<{ status: string; path: string }> = [];
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const code = fields[i]!;
    if (!code) continue;
    const kind = code[0]!;
    if (kind === "R" || kind === "C") {
      const path = fields[i + 2];
      i += 2;
      if (path) out.push({ status: kind, path });
      continue;
    }
    const path = fields[i + 1];
    i += 1;
    if (path) out.push({ status: kind, path });
  }
  return out;
}

/** Files that differ between `base` and the working tree, largest first. `base` must be a sha. */
export async function changesSince(cwd: string, base: string): Promise<{ files: GitFile[]; additions: number; deletions: number }> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  if (!isSha(base)) throw new Error("Not a checkpoint.");
  const [names, numstat] = await Promise.all([git(cwd, ["diff", base, "--name-status", "-z", "-M", "--"]), git(cwd, ["diff", base, "--numstat", "-z", "-M", "--"])]);
  const counts = parseNumstat(numstat);
  const files = parseNameStatus(names).map(({ status, path }) => ({
    path,
    status,
    additions: counts.get(path)?.additions ?? 0,
    deletions: counts.get(path)?.deletions ?? 0,
  }));
  files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
  return {
    files: files.slice(0, MAX_FILES),
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
  };
}

/** One file's diff against `base`; only paths that changed since it can be read. */
export async function diffSince(cwd: string, base: string, path: string): Promise<{ diff: string; cut: boolean }> {
  const { files } = await changesSince(cwd, base);
  if (!files.some((f) => f.path === path)) throw new Error("That file has no changes since the checkpoint.");
  // As git prints it: cleanOutput would fold repeated or passing-looking lines of the diff into one.
  const diff = stripAnsi((await git(cwd, ["diff", "--no-color", base, "-M", "--", path]).catch(() => "")).trim()) || "(binary or mode change only)";
  return diff.length > DIFF_MAX ? { diff: diff.slice(0, DIFF_MAX), cut: true } : { diff, cut: false };
}

/** The lead's checkpoint for this folder, validated; null when there is none or it is for another folder. */
export function checkpointBase(metadata: Readonly<Record<string, unknown>> | null | undefined, cwd: string): { base: string; at: string } | null {
  const cp = readCheckpoint(metadata?.[CHECKPOINT_META]);
  if (!cp || norm(cp.cwd) !== norm(cwd)) return null;
  const base = (cp.stash ?? cp.head).toLowerCase();
  return isSha(base) ? { base, at: cp.at } : null;
}

async function baseFor(paseo: PaseoApi, agentId: string, cwd: string): Promise<{ base: string; at: string } | null> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  return checkpointBase(snap.metadata as Record<string, unknown> | null | undefined, cwd);
}

export async function turnChanges(paseo: PaseoApi, agentId: string, cwd: string) {
  const cp = await baseFor(paseo, agentId, cwd);
  if (!cp) return { at: null, base: null, files: [] as GitFile[], additions: 0, deletions: 0 };
  return { at: cp.at, base: cp.base.slice(0, 12), ...(await changesSince(cwd, cp.base)) };
}

export async function turnFileDiff(paseo: PaseoApi, agentId: string, cwd: string, path: string): Promise<{ diff: string; cut: boolean }> {
  const cp = await baseFor(paseo, agentId, cwd);
  if (!cp) throw new Error("No checkpoint for the last turn.");
  return diffSince(cwd, cp.base, path);
}
