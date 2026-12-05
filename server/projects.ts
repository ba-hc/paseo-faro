/**
 * The daemon side of "Add project": open a folder, clone a repository as a background job whose
 * progress the client polls, or create an empty project with git. Clones land in the projects folder.
 */
import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { FaroValues } from "../shared/contracts";
import { cloneUrl, isOptionLike, repoName, sourceKind } from "../shared/project-contracts";
import { PROJECTS_DEFAULT, expand, prepareFolder, run } from "./faro";
import { withToolPath } from "./shell";

type Job = { state: "running" | "done" | "failed"; path: string; progress: string | null; error: string | null; at: number };

const jobs = new Map<string, Job>();
const JOB_TTL_MS = 30 * 60_000;
const CLONE_TIMEOUT_MS = 20 * 60_000;

function prune(now = Date.now()): void {
  for (const [id, job] of jobs) if (job.state !== "running" && now - job.at > JOB_TTL_MS) jobs.delete(id);
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isEmptyDir(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0;
  } catch {
    return true;
  }
}

/** The remote a checkout fetches from, or null. */
async function originOf(path: string): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["remote", "get-url", "origin"], { cwd: path, windowsHide: true, timeout: 5_000 });
    return String(stdout).trim() || null;
  } catch {
    return null;
  }
}

const sameRemote = (a: string, b: string) => a.replace(/\.git$/i, "").toLowerCase() === b.replace(/\.git$/i, "").toLowerCase();

/** The `git clone` arguments: `--` ends the options, so the address and the folder can only be operands. */
export function cloneArgs(url: string, path: string): string[] {
  return ["clone", "--progress", "--", url, path];
}

export async function addProject(values: FaroValues, source: string, create: boolean): Promise<{ kind: "opened" | "cloning" | "created"; path: string; jobId: string | null }> {
  prune();
  // Never reaches git or the folder code: `--upload-pack=cmd` would run `cmd` as a clone option.
  if (isOptionLike(source)) throw new Error("A folder, repository or project name can't start with a dash.");
  const kind = create ? "name" : sourceKind(source);
  if (kind === "name") {
    const made = await prepareFolder(values, "project", source);
    return { kind: made.created ? "created" : "opened", path: made.path, jobId: null };
  }
  if (kind === "path") {
    const path = expand(source, source);
    if (!(await isDir(path))) throw new Error(`No folder at ${path}`);
    return { kind: "opened", path, jobId: null };
  }
  const url = cloneUrl(source);
  const root = expand(values.projectsDir ?? "", PROJECTS_DEFAULT);
  const base = repoName(source);
  let path = join(root, base);
  // The same repository cloned before opens as it is; another folder of that name gets a suffix.
  for (let i = 2; await isDir(path); i++) {
    const origin = await originOf(path);
    if (origin && sameRemote(origin, url)) return { kind: "opened", path, jobId: null };
    if (await isEmptyDir(path)) break;
    path = join(root, `${base}-${i}`);
  }
  const jobId = `clone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const job: Job = { state: "running", path, progress: null, error: null, at: Date.now() };
  jobs.set(jobId, job);
  const child = spawn("git", cloneArgs(url, path), { windowsHide: true, env: withToolPath({ ...process.env, GIT_TERMINAL_PROMPT: "0" }) });
  let tail = "";
  const timer = setTimeout(() => child.kill(), CLONE_TIMEOUT_MS);
  timer.unref?.();
  child.stderr.on("data", (chunk: Buffer) => {
    tail = (tail + chunk.toString("utf8")).slice(-4000);
    const lines = tail.split(/[\r\n]+/).filter((l) => l.trim());
    const line = lines[lines.length - 1]?.trim() ?? null;
    if (line) job.progress = line.slice(0, 160);
  });
  child.on("error", (error) => {
    clearTimeout(timer);
    job.state = "failed";
    job.error = error.message;
    job.at = Date.now();
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    if (job.state === "failed") return;
    job.state = code === 0 ? "done" : "failed";
    if (code !== 0) job.error = (tail.split(/[\r\n]+/).filter((l) => /fatal|error|denied|not found/i.test(l)).pop() ?? `git clone exited with ${code}`).trim().slice(0, 300);
    job.at = Date.now();
  });
  return { kind: "cloning", path, jobId };
}

export function readJob(jobId: string): Job {
  const job = jobs.get(jobId);
  if (!job) return { state: "failed", path: "", progress: null, error: "That clone is no longer tracked.", at: Date.now() };
  return job;
}

let reposCache: { at: number; repos: Array<{ name: string; description: string | null; private: boolean }> } | null = null;

/** `gh repo list` for the signed-in user, cached five minutes; empty when gh is missing or signed out. */
export async function listRepos(): Promise<Array<{ name: string; description: string | null; private: boolean }>> {
  if (reposCache && Date.now() - reposCache.at < 5 * 60_000) return reposCache.repos;
  try {
    const { stdout } = await run("gh", ["repo", "list", "--limit", "30", "--json", "nameWithOwner,description,isPrivate"], { windowsHide: true, timeout: 10_000 });
    const parsed = JSON.parse(String(stdout)) as Array<{ nameWithOwner: string; description: string | null; isPrivate: boolean }>;
    const repos = parsed.map((r) => ({ name: r.nameWithOwner, description: r.description || null, private: !!r.isPrivate }));
    reposCache = { at: Date.now(), repos };
    return repos;
  } catch {
    reposCache = { at: Date.now(), repos: [] };
    return [];
  }
}
