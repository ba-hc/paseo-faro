/**
 * The proof lab's sandbox: a throwaway git worktree in the system's temp folder, at a commit, where
 * the project's check can run without touching your working tree, your index or your stash. Also
 * the content id of a folder (`treeOf`), the log of every check run Faro made, and the gate that
 * keeps at most one lab job per repository and two in all.
 *
 * What a copy holds: the commit as git checks it out, the git-ignored dependency folders of your
 * folder linked in (node_modules, .venv, venv, vendor) so the check can run, and whatever files an
 * overlay writes from your folder (never a secret). Nothing else is copied: no .env, no keys.
 *
 * A copy is removed as soon as its run ends. The links go first, by themselves, so removing the
 * copy can never reach into the folder they point at; a copy that can't be removed that way is left
 * for `cleanStale`, which runs once when Faro starts and takes copies older than an hour.
 */
import { randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, readlink, rm, rmdir, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { addRun, readRuns, safeRel, type RunRecord, type RunStore } from "../shared/lab";
import { normPath } from "../shared/path";
import { isSecretPath } from "../shared/redact";
import { run } from "./faro";
import { git } from "./git";
import { runShell, type ShellRun } from "./shell";
import { faroState } from "./state";

const HEX = /^[0-9a-f]{7,40}$/i;
const NAME = /^faro-lab-[0-9a-f]{12}$/;
/** Dependency folders a check needs and git ignores. Linked from your folder, never copied. */
const DEP_DIRS = ["node_modules", ".venv", "venv", "vendor"];
const OVERLAY_MAX_BYTES = 20 * 1024 * 1024;
const STALE_MS = 60 * 60_000;
export const RUN_TIMEOUT_MS = 5 * 60_000;
/** The copy runs no hook of your repository: Faro starts only commands from files you trusted. */
const NO_HOOKS = ["-c", `core.hooksPath=${join(tmpdir(), "faro-lab-nohooks").replace(/\\/g, "/")}`];

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** The repository a folder is in, and the folder's path inside it. Null outside a repository. */
export async function repoTop(cwd: string): Promise<{ top: string; prefix: string } | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    const [top = "", prefix = ""] = (await git(cwd, ["rev-parse", "--show-toplevel", "--show-prefix"])).split(/\r?\n/);
    return top.trim() ? { top: resolve(top.trim()), prefix: prefix.trim().replace(/\/+$/, "") } : null;
  } catch {
    return null;
  }
}

// ── The sandbox ────────────────────────────────────────────────────────────────────────────────

/** Sandboxes this process made and hasn't removed: the stale sweep leaves them alone. */
const live = new Set<string>();

/** Removes a link without following it. False when what is there isn't a link, or won't go. */
async function dropLink(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => null);
  if (!info) return true;
  if (!info.isSymbolicLink()) return false;
  try {
    await unlink(path);
    return true;
  } catch {
    try {
      await rmdir(path);
      return true;
    } catch {
      return false;
    }
  }
}

type Manifest = { repo: string; dir: string; links: string[]; at: string };

export class Sandbox {
  /** The links this copy holds into your folder, listed before they are made. */
  readonly links: string[] = [];
  private gone = false;
  /** The copy's folder. */
  readonly dir: string;
  /** Where to run: the same folder inside the copy as `cwd` is inside the repository. */
  readonly runDir: string;
  /** The repository the copy was made from, and where overlays read from. */
  readonly repo: string;
  private readonly manifest: string;

  // No parameter properties: the tests load this file with Node's type stripping, which has none.
  constructor(dir: string, runDir: string, repo: string, manifest: string) {
    this.dir = dir;
    this.runDir = runDir;
    this.repo = repo;
    this.manifest = manifest;
  }

  private async save(): Promise<void> {
    const body: Manifest = { repo: this.repo, dir: this.dir, links: this.links, at: new Date().toISOString() };
    await writeFile(this.manifest, JSON.stringify(body)).catch(() => undefined);
  }

  private throughLink(path: string): boolean {
    const p = normPath(path);
    return this.links.some((l) => p === normPath(l) || p.startsWith(`${normPath(l)}/`));
  }

  /** Links the git-ignored dependency folders of `cwd` (and of the repository's top) into the copy. */
  async linkDeps(cwd: string): Promise<void> {
    const bases = [resolve(cwd)];
    if (normPath(this.repo) !== normPath(cwd)) bases.push(this.repo);
    for (const base of bases) {
      for (const name of DEP_DIRS) {
        const from = join(base, name);
        if (!(await stat(from).then((s) => s.isDirectory(), () => false))) continue;
        const rel = relative(this.repo, from).split(sep).join("/");
        if (!safeRel(rel)) continue;
        const to = join(this.dir, rel);
        // A folder the commit carries (a vendor directory that is tracked) is already there.
        if (await exists(to)) continue;
        // Only what git ignores: a folder it doesn't would show in the copy's own status.
        if (!(await git(this.repo, ["check-ignore", "-q", "--", rel]).then(() => true, () => false))) continue;
        await mkdir(dirname(to), { recursive: true });
        this.links.push(to);
        await this.save();
        await symlink(from, to, process.platform === "win32" ? "junction" : "dir");
      }
    }
  }

  /**
   * Writes the current content of files from your folder into the copy, and deletes files from it.
   * Secrets, files over 20 MB, anything outside the repository and anything that would pass through
   * a link into your folder are skipped, and named in `skipped`.
   */
  async overlay(plan: { write: readonly string[]; remove: readonly string[] }): Promise<{ written: number; skipped: string[] }> {
    const skipped: string[] = [];
    let written = 0;
    for (const path of plan.remove) {
      const to = join(this.dir, path);
      if (!safeRel(path) || this.throughLink(to)) {
        skipped.push(path);
        continue;
      }
      await rm(to, { force: true }).catch(() => skipped.push(path));
    }
    for (const path of plan.write) {
      const from = join(this.repo, path);
      const to = join(this.dir, path);
      if (!safeRel(path) || isSecretPath(path) || this.throughLink(to)) {
        skipped.push(path);
        continue;
      }
      const info = await lstat(from).catch(() => null);
      if (!info || (!info.isFile() && !info.isSymbolicLink()) || (info.isFile() && info.size > OVERLAY_MAX_BYTES)) {
        skipped.push(path);
        continue;
      }
      try {
        await mkdir(dirname(to), { recursive: true });
        if (info.isSymbolicLink()) {
          await rm(to, { force: true });
          await symlink(await readlink(from), to);
        } else await copyFile(from, to);
        written++;
      } catch {
        skipped.push(path);
      }
    }
    return { written, skipped };
  }

  /**
   * The project's check, in the copy. The command is the caller's: detected on your folder, never sent by a client.
   * An abort `signal` stops the run at once (its process tree is killed) and the answer says `stopped`.
   */
  run(command: string, timeoutMs = RUN_TIMEOUT_MS, signal?: AbortSignal): Promise<ShellRun> {
    return runShell(this.runDir, command, { timeoutMs, keep: 256 * 1024, tail: 6000, ...(signal ? { signal } : {}) });
  }

  /**
   * The id of what is in the copy now (untracked files included), comparable with `treeOf` on your folder. The
   * dependency links are left out: git ignores them in your folder as folders, but on Linux and macOS they are
   * symlinks here, and a `node_modules/` pattern only matches a folder.
   */
  tree(): Promise<string | null> {
    return treeOf(this.runDir, undefined, this.links.map((l) => relative(this.dir, l).split(sep).join("/")));
  }

  /** Removes the copy: links first, then the worktree, then git's record of it. Safe to call twice. */
  async dispose(): Promise<void> {
    if (this.gone) return;
    this.gone = true;
    let clear = true;
    for (const link of this.links) if (!(await dropLink(link))) clear = false;
    // A link that is still there could lead a removal into your folder: leave the copy for the sweep.
    if (!clear) {
      console.error(`Faro: lab copy ${this.dir} kept: a link in it couldn't be removed safely.`);
      return;
    }
    live.delete(this.dir);
    await git(this.repo, [...NO_HOOKS, "worktree", "remove", "--force", this.dir], { timeout: 120_000 }).catch(() => undefined);
    if (await exists(this.dir)) await rm(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }).catch(() => undefined);
    await git(this.repo, ["worktree", "prune"]).catch(() => undefined);
    // A copy something still holds open (a process that outlived the check) stays on the sweep's list.
    if (!(await exists(this.dir))) await rm(this.manifest, { force: true }).catch(() => undefined);
  }
}

/** Makes a copy of the repository `cwd` is in, at `commit`, with the dependency folders linked. */
export async function createSandbox(cwd: string, commit: string): Promise<Sandbox> {
  if (!HEX.test(commit)) throw new Error("That isn't a commit.");
  const at = await repoTop(cwd);
  if (!at) throw new Error("This folder isn't in a git repository.");
  const dir = join(tmpdir(), `faro-lab-${randomBytes(6).toString("hex")}`);
  const sandbox = new Sandbox(dir, at.prefix ? join(dir, ...at.prefix.split("/")) : dir, at.top, `${dir}.json`);
  live.add(dir);
  await writeFile(`${dir}.json`, JSON.stringify({ repo: at.top, dir, links: [], at: new Date().toISOString() } satisfies Manifest)).catch(() => undefined);
  try {
    await git(at.top, [...NO_HOOKS, "worktree", "add", "--detach", "--quiet", dir, commit], { timeout: 180_000 });
    await mkdir(sandbox.runDir, { recursive: true });
    await sandbox.linkDeps(cwd);
    return sandbox;
  } catch (error) {
    await sandbox.dispose();
    throw error;
  }
}

/** Links found in a copy that has no manifest: top levels only, never followed. */
async function findLinks(dir: string, depth = 0): Promise<string[]> {
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isSymbolicLink()) out.push(full);
    else if (e.isDirectory() && e.name !== ".git" && depth < 3) out.push(...(await findLinks(full, depth + 1)));
  }
  return out;
}

/** Removes copies a crashed or killed daemon left behind. Run once at startup. Returns how many went. */
export async function cleanStale(opts: { now?: number; tmp?: string; maxAgeMs?: number } = {}): Promise<number> {
  const now = opts.now ?? Date.now();
  const tmp = opts.tmp ?? tmpdir();
  const maxAge = opts.maxAgeMs ?? STALE_MS;
  let removed = 0;
  let names: string[] = [];
  try {
    names = await readdir(tmp);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!NAME.test(name)) continue;
    const dir = join(tmp, name);
    if (live.has(dir)) continue;
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory() || now - info.mtimeMs < maxAge) continue;
    const manifest = `${dir}.json`;
    let meta: Partial<Manifest> | null = null;
    try {
      meta = JSON.parse(await readFile(manifest, "utf8")) as Partial<Manifest>;
    } catch {
      meta = null;
    }
    const links = Array.isArray(meta?.links) ? meta.links.filter((l): l is string => typeof l === "string" && resolve(l).startsWith(dir)) : await findLinks(dir);
    let clear = true;
    for (const link of links) if (!(await dropLink(link))) clear = false;
    if (!clear) continue;
    if (meta?.repo && isAbsolute(meta.repo)) await git(meta.repo, [...NO_HOOKS, "worktree", "remove", "--force", dir], { timeout: 120_000 }).catch(() => undefined);
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }).catch(() => undefined);
    if (meta?.repo && isAbsolute(meta.repo)) await git(meta.repo, ["worktree", "prune"]).catch(() => undefined);
    await rm(manifest, { force: true }).catch(() => undefined);
    if (!(await exists(dir))) removed++;
  }
  return removed;
}

// ── The content id of a folder ─────────────────────────────────────────────────────────────────

/**
 * An id for everything git would see in the folder, untracked files included: `git add -A` into a
 * private copy of the index, then `git write-tree`. Your real index is only read, never written;
 * the objects it makes are ordinary loose blobs that git collects later. Null outside a
 * repository or when it takes too long. Two folders with the same files have the same id. `skip` lists paths
 * from the repository's top to leave out (a copy's links into your folder).
 */
export async function treeOf(cwd: string, timeout = 60_000, skip: readonly string[] = []): Promise<string | null> {
  if (!isAbsolute(cwd)) return null;
  const tmpIndex = join(tmpdir(), `faro-idx-${randomBytes(6).toString("hex")}`);
  try {
    const rel = (await git(cwd, ["rev-parse", "--git-path", "index"])).trim();
    if (!rel) return null;
    // Starting from a copy keeps git's stat cache, so unchanged files aren't read again. The copy keeps the index's
    // own time: git trusts a cached entry only for a file older than the index, and a fresh time would hide an edit
    // of the same size made within the same second (git on Linux compares whole seconds). Without that time, no cache.
    const index = isAbsolute(rel) ? rel : resolve(cwd, rel);
    try {
      await copyFile(index, tmpIndex);
      const st = await stat(index);
      await utimes(tmpIndex, st.atime, st.mtime);
    } catch {
      await rm(tmpIndex, { force: true }).catch(() => undefined);
    }
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    const base = ["-c", "core.quotepath=false", "-c", "color.ui=false"];
    const opts = { cwd, env, maxBuffer: 4 * 1024 * 1024, timeout, windowsHide: true };
    await run("git", [...base, "add", "-A"], opts);
    // Taken out of the private index afterwards: naming a path git ignores in `add` (even to exclude it) is an error.
    const only = skip.filter((p) => p && !p.startsWith("..") && !isAbsolute(p));
    if (only.length) await run("git", [...base, "rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...only.map((p) => `:(top,literal)${p}`)], opts);
    const { stdout } = await run("git", [...base, "write-tree"], opts);
    const id = String(stdout).trim();
    return /^[0-9a-f]{40,64}$/i.test(id) ? id : null;
  } catch {
    return null;
  } finally {
    await rm(tmpIndex, { force: true }).catch(() => undefined);
    await rm(`${tmpIndex}.lock`, { force: true }).catch(() => undefined);
  }
}

/** The tree a commit holds. */
export async function treeOfCommit(cwd: string, commit: string): Promise<string | null> {
  if (!HEX.test(commit)) return null;
  const id = (await git(cwd, ["rev-parse", `${commit}^{tree}`]).catch(() => "")).trim();
  return /^[0-9a-f]{40,64}$/i.test(id) ? id : null;
}

// ── Every check run Faro made ──────────────────────────────────────────────────────────────────

const RUNS_KEY = "labRuns";
const stored = (): RunStore => readRuns(faroState.get(RUNS_KEY));

/** Notes a run for the folder: its files' id, the command, how it ended. Timeouts say nothing and aren't kept. */
export function recordRun(cwd: string, entry: RunRecord): void {
  faroState.set(RUNS_KEY, JSON.parse(JSON.stringify(addRun(stored(), normPath(cwd), entry))));
}

export function runsOf(cwd: string): RunRecord[] {
  return stored()[normPath(cwd)] ?? [];
}

// ── At most one job per repository, two in all ─────────────────────────────────────────────────

export class LabGate {
  private readonly repos = new Set<string>();
  private readonly max: number;

  constructor(max = 2) {
    this.max = max;
  }

  /** A release function, or the reason to refuse. */
  acquire(repo: string): (() => void) | string {
    const key = normPath(repo);
    if (this.repos.has(key)) return "The lab is already running in this repository. It takes one job at a time.";
    if (this.repos.size >= this.max) return `The lab is busy with ${this.max} jobs in other repositories. Try again when one finishes.`;
    this.repos.add(key);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.repos.delete(key);
    };
  }

  get size(): number {
    return this.repos.size;
  }
}
