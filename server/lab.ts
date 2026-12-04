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
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, rmdir, stat, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { addRun, readRuns, safeRel, type RunRecord, type RunStore } from "../shared/lab";
import { normPath } from "../shared/path";
import { isSecretPath } from "../shared/redact";
import { run } from "./faro";
import { git } from "./git";
import { runShell, type ShellRun } from "./shell";
import { faroState } from "./state";

const HEX = /^[0-9a-f]{40,64}$/i;
const NAME = /^faro-lab-[0-9a-f]{12}$/;
/** Temp files a crashed lab or stack read left behind: a private index or a stack's scratch file. */
const TEMP_FILE = /^faro-(?:idx|stack)-[0-9a-f]{12}(?:\.lock)?$/;
/** Dependency folders a check needs and git ignores. Linked from your folder, never copied. */
const DEP_DIRS = ["node_modules", ".venv", "venv", "vendor"];
const OVERLAY_MAX_BYTES = 20 * 1024 * 1024;
const STALE_MS = 60 * 60_000;
export const RUN_TIMEOUT_MS = 5 * 60_000;
/** The copy runs no hook of your repository: Faro starts only commands from files you trusted. */
const NO_HOOKS = ["-c", `core.hooksPath=${join(tmpdir(), "faro-lab-nohooks").replace(/\\/g, "/")}`];

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** The Stop error a cancelled copy throws; lab-run turns it into its own `Stopped`. */
function stopped(): Error {
  const error = new Error("Stopped.");
  error.name = "AbortError";
  return error;
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw stopped();
}

/**
 * `path` under `root` with the deepest folder that exists resolved, or null when the real path
 * leaves root. A repo can carry a symlink where an ordinary folder sits in your checkout, and
 * writing or reading below it must not reach outside the copy or the repository.
 */
async function realUnder(root: string, path: string): Promise<string | null> {
  const base = resolve(root);
  const full = resolve(base, path);
  const rel = relative(base, full);
  if (!(rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)))) return null;
  try {
    const realBase = await realpath(base);
    let at = full;
    const rest: string[] = [];
    for (;;) {
      try {
        const real = rest.length ? join(await realpath(at), ...rest) : await realpath(at);
        const inside = relative(realBase, real);
        return inside === "" || (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`)) ? real : null;
      } catch {
        const up = dirname(at);
        if (up === at) return null;
        rest.unshift(basename(at));
        at = up;
      }
    }
  } catch {
    return null;
  }
}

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

  /**
   * Whether a link is one of `path`'s parent folders in the copy. The copy is a checkout of a commit,
   * and a commit can carry a symlink where your folder has a real folder (a `src` that became a link,
   * say): writing or deleting below it would reach wherever it points, outside the copy. The path
   * itself may be a link, since removing or replacing it touches only the link.
   */
  private async viaParentLink(path: string): Promise<boolean> {
    const rel = relative(this.dir, path);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return true;
    const parts = rel.split(sep).filter((p) => p && p !== ".");
    let at = this.dir;
    for (let i = 0; i < parts.length - 1; i++) {
      at = join(at, parts[i]!);
      const info = await lstat(at).catch(() => null);
      if (!info) return false;
      if (info.isSymbolicLink()) return true;
    }
    return false;
  }

  /** Whether `path`'s parent folder, resolved through its real path, is still inside the copy. */
  private async realParent(path: string): Promise<boolean> {
    const parent = dirname(path);
    const rel = relative(this.dir, parent);
    if (!rel) return true;
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
    return (await realUnder(this.dir, rel)) !== null;
  }

  /** Links the git-ignored dependency folders of `cwd` (and of the repository's top) into the copy. */
  async linkDeps(cwd: string, signal?: AbortSignal): Promise<void> {
    throwIfStopped(signal);
    const bases = [resolve(cwd)];
    if (normPath(this.repo) !== normPath(cwd)) bases.push(this.repo);
    for (const base of bases) {
      for (const name of DEP_DIRS) {
        throwIfStopped(signal);
        const from = join(base, name);
        if (!(await stat(from).then((s) => s.isDirectory(), () => false))) continue;
        const rel = relative(this.repo, from).split(sep).join("/");
        if (!safeRel(rel)) continue;
        const to = join(this.dir, rel);
        // A folder the commit carries (a vendor directory that is tracked) is already there.
        if (await exists(to)) continue;
        // Only what git ignores: a folder it doesn't would show in the copy's own status.
        if (!(await git(this.repo, ["check-ignore", "-q", "--", rel], { ...(signal ? { signal } : {}) }).then(() => true, () => false))) continue;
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
      if (!safeRel(path) || this.throughLink(to) || (await this.viaParentLink(to)) || !(await this.realParent(to))) {
        skipped.push(path);
        continue;
      }
      await rm(to, { force: true }).catch(() => skipped.push(path));
    }
    for (const path of plan.write) {
      const from = join(this.repo, path);
      const to = join(this.dir, path);
      if (!safeRel(path) || isSecretPath(path) || this.throughLink(to) || (await this.viaParentLink(to)) || !(await this.realParent(to))) {
        skipped.push(path);
        continue;
      }
      // A symlink from your checkout is only copied when what it really points at is in the repo:
      // a link out of it (a secret, a config in your home) must not be recreated in the copy.
      if (!(await realUnder(this.repo, path))) {
        skipped.push(path);
        continue;
      }
      const info = await lstat(from).catch(() => null);
      if (!info || (!info.isFile() && !info.isSymbolicLink()) || (info.isFile() && info.size > OVERLAY_MAX_BYTES)) {
        skipped.push(path);
        continue;
      }
      try {
        // A link at the destination is replaced, never written through: the commit's own symlink
        // may point anywhere, and copyFile would follow it out of the copy.
        const at = await lstat(to).catch(() => null);
        if (at?.isSymbolicLink() && !(await dropLink(to))) {
          skipped.push(path);
          continue;
        }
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
export async function createSandbox(cwd: string, commit: string, signal?: AbortSignal): Promise<Sandbox> {
  if (!HEX.test(commit)) throw new Error("That isn't a commit.");
  throwIfStopped(signal);
  const at = await repoTop(cwd);
  if (!at) throw new Error("This folder isn't in a git repository.");
  const dir = join(tmpdir(), `faro-lab-${randomBytes(6).toString("hex")}`);
  const sandbox = new Sandbox(dir, at.prefix ? join(dir, ...at.prefix.split("/")) : dir, at.top, `${dir}.json`);
  live.add(dir);
  await writeFile(`${dir}.json`, JSON.stringify({ repo: at.top, dir, links: [], at: new Date().toISOString() } satisfies Manifest)).catch(() => undefined);
  try {
    await git(at.top, [...NO_HOOKS, "worktree", "add", "--detach", "--quiet", dir, commit], { timeout: 180_000, ...(signal ? { signal } : {}) });
    throwIfStopped(signal);
    await mkdir(sandbox.runDir, { recursive: true });
    await sandbox.linkDeps(cwd, signal);
    throwIfStopped(signal);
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
    // lstat: a link named like a copy is not one. stat would follow it, and the sweep would then
    // read (and remove links in) whatever it points at.
    const info = await lstat(dir).catch(() => null);
    if (!info?.isDirectory() || now - info.mtimeMs < maxAge) continue;
    const root = resolve(dir);
    /** A link the copy's manifest names is only dropped when it is really inside the copy. */
    const inside = (path: string): boolean => {
      const p = resolve(path);
      return p === root || p.startsWith(`${root}${sep}`);
    };
    const manifest = `${dir}.json`;
    let meta: Partial<Manifest> | null = null;
    try {
      meta = JSON.parse(await readFile(manifest, "utf8")) as Partial<Manifest>;
    } catch {
      meta = null;
    }
    const links = Array.isArray(meta?.links) ? meta.links.filter((l): l is string => typeof l === "string" && inside(l)) : await findLinks(dir);
    let clear = true;
    for (const link of links) if (!(await dropLink(link))) clear = false;
    if (!clear) continue;
    if (meta?.repo && isAbsolute(meta.repo)) await git(meta.repo, [...NO_HOOKS, "worktree", "remove", "--force", dir], { timeout: 120_000 }).catch(() => undefined);
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 }).catch(() => undefined);
    if (meta?.repo && isAbsolute(meta.repo)) await git(meta.repo, ["worktree", "prune"]).catch(() => undefined);
    await rm(manifest, { force: true }).catch(() => undefined);
    if (!(await exists(dir))) removed++;
  }
  // A crash between writing a manifest and making its copy leaves the manifest behind: the copy
  // never existed, so the loop above never sees it. Old orphan manifests go too.
  for (const name of names) {
    if (!name.endsWith(".json") || !NAME.test(name.slice(0, -5))) continue;
    const manifest = join(tmp, name);
    const dir = join(tmp, name.slice(0, -5));
    if (live.has(dir) || (await exists(dir))) continue;
    const info = await stat(manifest).catch(() => null);
    if (info?.isFile() && now - info.mtimeMs >= maxAge) await rm(manifest, { force: true }).catch(() => undefined);
  }
  // The private indexes (`faro-idx-*`) and scratch files (`faro-stack-*`) a killed read left behind:
  // they are never a folder, and only an old one is touched. lstat keeps a link here from being
  // followed into something else.
  for (const name of names) {
    if (!TEMP_FILE.test(name)) continue;
    const leftover = join(tmp, name);
    if (live.has(leftover)) continue;
    const info = await lstat(leftover).catch(() => null);
    if (!info || info.isDirectory() || now - info.mtimeMs < maxAge) continue;
    await rm(leftover, { force: true }).catch(() => undefined);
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
