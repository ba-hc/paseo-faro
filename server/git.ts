import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { GitFile } from "../shared/contracts";
import { run } from "./faro";

const EMPTY = {
  isRepo: false,
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [] as GitFile[],
  additions: 0,
  deletions: 0,
  commits: [] as { hash: string; subject: string; relative: string }[],
};

/** Git's empty tree: what a repo with no commit yet is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export async function git(cwd: string, args: string[]): Promise<string> {
  // Paths as they are (no octal escapes for "diseño.ts"), and no pager or colour.
  const { stdout } = await run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
    cwd,
    maxBuffer: 4 * 1024 * 1024,
    timeout: 8000,
    windowsHide: true,
  });
  return stdout;
}

export type StatusEntry = { path: string; code: string };
export type StatusHead = { branch: string | null; upstream: string | null; ahead: number; behind: number };

/**
 * Parses `git status --porcelain=v1 --branch -z`. NUL-separated, so spaces, quotes and accents in
 * paths need no unescaping; a rename carries its old path as the next field, which is skipped.
 */
export function parseStatus(raw: string): { head: StatusHead; entries: StatusEntry[] } {
  const head: StatusHead = { branch: null, upstream: null, ahead: 0, behind: 0 };
  const entries: StatusEntry[] = [];
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    if (field.startsWith("## ")) {
      const line = field.slice(3);
      const match = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(line);
      head.branch = match?.[1] && !match[1].startsWith("HEAD (no branch)") ? match[1] : null;
      head.upstream = match?.[2] ?? null;
      const info = match?.[3] ?? "";
      head.ahead = Number(/ahead (\d+)/.exec(info)?.[1] ?? 0);
      head.behind = Number(/behind (\d+)/.exec(info)?.[1] ?? 0);
      continue;
    }
    const code = field.slice(0, 2);
    const path = field.slice(3);
    entries.push({ path, code: code.trim() || "M" });
    // Renames and copies: the original path follows as its own field.
    if (code[0] === "R" || code[0] === "C") i++;
  }
  return { head, entries };
}

/**
 * Parses `git diff --numstat -z`. A plain entry is "add\tdel\tpath"; a rename is "add\tdel\t"
 * followed by the old and the new path as separate fields, so `src/{old => new}/a.ts` is never
 * folded into a path.
 */
export function parseNumstat(raw: string): Map<string, { additions: number; deletions: number }> {
  const counts = new Map<string, { additions: number; deletions: number }>();
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    const parts = field.split("\t");
    if (parts.length < 3) continue;
    const [add, del] = parts;
    let path = parts.slice(2).join("\t");
    if (!path) {
      // Rename: old path, then new path.
      path = fields[i + 2] ?? "";
      i += 2;
    }
    if (!path) continue;
    // Binary files show "-": no line counts.
    counts.set(path, { additions: Number(add) || 0, deletions: Number(del) || 0 });
  }
  return counts;
}

/** Lines in a new, untracked text file, so it doesn't show as +0. Large or binary files count 0. */
async function lineCount(cwd: string, path: string): Promise<number> {
  try {
    const full = join(cwd, path);
    const info = await stat(full);
    if (!info.isFile() || info.size > 512 * 1024) return 0;
    const data = await readFile(full);
    if (data.includes(0)) return 0;
    let n = 0;
    for (const byte of data) if (byte === 10) n++;
    return data.length && data[data.length - 1] !== 10 ? n + 1 : n;
  } catch {
    return 0;
  }
}

async function hasHead(cwd: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

/** The current commit, or null in a repo with none yet or outside a repo. */
export async function gitHead(cwd: string): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    return (await git(cwd, ["rev-parse", "--short=12", "HEAD"])).trim() || null;
  } catch {
    return null;
  }
}

/** Paths with uncommitted changes, untracked included. Empty outside a repo. */
export async function dirtyPaths(cwd: string): Promise<string[]> {
  if (!isAbsolute(cwd)) return [];
  try {
    return parseStatus(await git(cwd, ["status", "--porcelain=v1", "-z", "-unormal"])).entries.map((e) => e.path);
  } catch {
    return [];
  }
}

/** Branch, divergence, changed files with line counts, and the latest commits of `cwd`. */
export async function gitSummary(cwd: string) {
  if (!isAbsolute(cwd)) return EMPTY;
  try {
    if (!(await stat(cwd)).isDirectory()) return EMPTY;
    await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return EMPTY;
  }

  // A repo made by "New" has no commit yet: compare against the empty tree instead of HEAD.
  const base = (await hasHead(cwd)) ? "HEAD" : EMPTY_TREE;
  // -unormal: an untracked folder is one line ("dist/"), not every file in it. With -uall a
  // missing .gitignore for a build or dataset folder made status walk it until the timeout.
  const [status, numstat, log] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]).catch(() => ""),
    git(cwd, ["diff", base, "--numstat", "-z", "-M"]).catch(() => ""),
    base === "HEAD" ? git(cwd, ["log", "-6", "--pretty=format:%h%x1f%s%x1f%cr"]).catch(() => "") : Promise.resolve(""),
  ]);

  const { head, entries } = parseStatus(status);
  const counts = parseNumstat(numstat);
  const untracked = entries.filter((e) => e.code === "??" && !counts.has(e.path)).slice(0, 40);
  await Promise.all(untracked.map(async (e) => counts.set(e.path, { additions: await lineCount(cwd, e.path), deletions: 0 })));

  const files: GitFile[] = entries.map(({ path, code }) => ({
    path,
    status: code === "??" ? "A" : code[0] ?? "M",
    additions: counts.get(path)?.additions ?? 0,
    deletions: counts.get(path)?.deletions ?? 0,
  }));
  files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));

  const commits = log
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = "", subject = "", relative = ""] = line.split("\x1f");
      return { hash, subject, relative };
    });

  return {
    isRepo: true,
    branch: head.branch,
    upstream: head.upstream,
    ahead: head.ahead,
    behind: head.behind,
    files: files.slice(0, 500),
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    commits,
  };
}
