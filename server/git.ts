import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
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

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, maxBuffer: 4 * 1024 * 1024, timeout: 8000, windowsHide: true });
  return stdout;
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

  const [status, numstat, log] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "--branch", "-uall"]).catch(() => ""),
    git(cwd, ["diff", "HEAD", "--numstat"]).catch(() => ""),
    git(cwd, ["log", "-6", "--pretty=format:%h%x1f%s%x1f%cr"]).catch(() => ""),
  ]);

  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const statusByPath = new Map<string, string>();
  for (const line of status.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("## ")) {
      const head = line.slice(3);
      const match = /^(?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.*)\])?/.exec(head);
      branch = match?.[1] ?? null;
      upstream = match?.[2] ?? null;
      const info = match?.[3] ?? "";
      ahead = Number(/ahead (\d+)/.exec(info)?.[1] ?? 0);
      behind = Number(/behind (\d+)/.exec(info)?.[1] ?? 0);
      continue;
    }
    const code = line.slice(0, 2).trim() || "M";
    const path = line.slice(3).split(" -> ").pop() ?? line.slice(3);
    statusByPath.set(path.replace(/^"|"$/g, ""), code);
  }

  const counts = new Map<string, { additions: number; deletions: number }>();
  for (const line of numstat.split(/\r?\n/)) {
    const [add, del, ...rest] = line.split("\t");
    if (!rest.length) continue;
    const path = rest.join("\t").split(" => ").pop()!.replace(/[{}]/g, "");
    counts.set(path, { additions: Number(add) || 0, deletions: Number(del) || 0 });
  }

  const files: GitFile[] = [...statusByPath.entries()].map(([path, code]) => ({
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
    branch,
    upstream,
    ahead,
    behind,
    files: files.slice(0, 200),
    additions: files.reduce((sum, f) => sum + f.additions, 0),
    deletions: files.reduce((sum, f) => sum + f.deletions, 0),
    commits,
  };
}
