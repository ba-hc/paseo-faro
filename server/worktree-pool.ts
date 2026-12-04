/**
 * Pre-warmed worktrees (1.24). Creating a worktree checks out the whole tree, which on a large repo
 * is most of a step's start-up time. The pool keeps a few clean, detached worktrees per repository
 * ready (two by default): `acquire` turns one into the step's branch with a checkout and a clean,
 * instead of a fresh `git worktree add`, and `release` cleans it and puts it back, or removes it
 * when the pool is full. `dispose` removes every standby worktree, so none is left behind.
 *
 * Pool folders live under one managed directory (the system temp folder by default), never inside
 * the repository. Nothing here pushes, and nothing touches the repository's own working tree.
 */
import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git } from "./git";
import { normPath } from "../shared/path";

export type GitRun = (cwd: string, args: string[], opts?: { timeout?: number }) => Promise<string>;

export type WorktreePoolOptions = {
  /** Standby worktrees kept per repository (default 2). */
  max?: number;
  /** Where pool folders are made (default: `<temp>/faro-worktree-pool`). */
  root?: string;
  /** Git, for tests. */
  run?: GitRun;
};

export type Acquired = { dir: string; branch: string; pooled: boolean };

/** Long enough for a checkout of a big tree. */
const ADD_TIMEOUT_MS = 120_000;
const STEP_TIMEOUT_MS = 60_000;

export class WorktreePool {
  readonly max: number;
  readonly root: string;
  private readonly run: GitRun;
  /** Standby worktrees per repository key. */
  private readonly standby = new Map<string, string[]>();
  /** The repository each standby folder belongs to, by key (for dispose). */
  private readonly repoOf = new Map<string, string>();
  /** One warm-up at a time per repository. */
  private readonly warming = new Map<string, Promise<void>>();
  private seq = 0;
  private disposed = false;

  constructor(opts: WorktreePoolOptions = {}) {
    this.max = Math.max(0, Math.floor(opts.max ?? 2));
    this.root = resolve(opts.root ?? join(tmpdir(), "faro-worktree-pool"));
    this.run = opts.run ?? ((cwd, args, o) => git(cwd, args, { timeout: o?.timeout ?? STEP_TIMEOUT_MS }));
  }

  private key(repoRoot: string): string {
    return normPath(resolve(repoRoot));
  }

  private folderFor(repoRoot: string): string {
    const hash = createHash("sha1").update(this.key(repoRoot)).digest("hex").slice(0, 12);
    return join(this.root, hash, `wt-${process.pid}-${Date.now().toString(36)}-${++this.seq}`);
  }

  /** Standby worktrees ready for a repository now. */
  size(repoRoot: string): number {
    return this.standby.get(this.key(repoRoot))?.length ?? 0;
  }

  /** Fills the pool for a repository up to `max` clean, detached worktrees at its HEAD. Never throws. */
  warm(repoRoot: string): Promise<void> {
    const key = this.key(repoRoot);
    const pending = this.warming.get(key);
    if (pending) return pending;
    const job = (async () => {
      while (!this.disposed && this.size(repoRoot) < this.max) {
        const dir = this.folderFor(repoRoot);
        try {
          await mkdir(join(dir, ".."), { recursive: true });
          await this.run(repoRoot, ["worktree", "add", "-q", "--detach", dir, "HEAD"], { timeout: ADD_TIMEOUT_MS });
        } catch {
          // No commit yet, not a repository, a disk that refuses: the pool stays as it is.
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
          break;
        }
        if (this.disposed) {
          await this.remove(repoRoot, dir);
          break;
        }
        this.push(key, repoRoot, dir);
      }
    })().finally(() => this.warming.delete(key));
    this.warming.set(key, job);
    return job;
  }

  private push(key: string, repoRoot: string, dir: string): void {
    const list = this.standby.get(key) ?? [];
    list.push(dir);
    this.standby.set(key, list);
    this.repoOf.set(normPath(dir), repoRoot);
  }

  private take(key: string): string | null {
    const list = this.standby.get(key);
    const dir = list?.shift() ?? null;
    if (dir) this.repoOf.delete(normPath(dir));
    return dir;
  }

  /** The commit `baseRef` names in the repository itself (a standby worktree's HEAD may be older). */
  private async commitOf(repoRoot: string, baseRef: string): Promise<string> {
    if (baseRef.startsWith("-")) throw new Error(`Not a ref: ${baseRef}`);
    return (await this.run(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`])).trim();
  }

  /**
   * A worktree on `branch` at `baseRef` (HEAD by default). From the pool when one is ready: a
   * checkout of the branch and a clean, no new tree. Otherwise a fresh `git worktree add`.
   */
  async acquire(repoRoot: string, branch: string, baseRef = "HEAD"): Promise<Acquired> {
    if (!branch || branch.startsWith("-")) throw new Error(`Not a branch name: ${branch}`);
    const key = this.key(repoRoot);
    const base = await this.commitOf(repoRoot, baseRef);
    for (let dir = this.take(key); dir; dir = this.take(key)) {
      try {
        await this.run(dir, ["checkout", "-q", "-f", "-B", branch, base]);
        await this.run(dir, ["clean", "-fdq"]);
        return { dir, branch, pooled: true };
      } catch {
        // A standby that went bad (deleted, locked) is dropped; the next one, or a new worktree, is used.
        await this.remove(repoRoot, dir);
      }
    }
    const dir = this.folderFor(repoRoot);
    await mkdir(join(dir, ".."), { recursive: true });
    try {
      await this.run(repoRoot, ["worktree", "add", "-q", "-B", branch, dir, base], { timeout: ADD_TIMEOUT_MS });
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return { dir, branch, pooled: false };
  }

  /**
   * A worktree handed back: cleaned and detached into the pool while it has room, removed with
   * `git worktree remove --force` otherwise. Never throws.
   */
  async release(repoRoot: string, dir: string): Promise<void> {
    const key = this.key(repoRoot);
    if (!this.disposed && this.size(repoRoot) < this.max) {
      try {
        await this.run(dir, ["reset", "-q", "--hard"]);
        await this.run(dir, ["clean", "-fdq"]);
        await this.run(dir, ["checkout", "-q", "--detach"]);
        this.push(key, repoRoot, dir);
        return;
      } catch {
        // Can't be cleaned: removed below.
      }
    }
    await this.remove(repoRoot, dir);
  }

  /** Removes a worktree and its folder, and prunes git's record of it. Never throws. */
  private async remove(repoRoot: string, dir: string): Promise<void> {
    await this.run(repoRoot, ["worktree", "remove", "--force", dir]).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await this.run(repoRoot, ["worktree", "prune"]).catch(() => undefined);
  }

  /** Removes every standby worktree (a repository that was deleted is skipped quietly). Never throws. */
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.warming.values()].map((p) => p.catch(() => undefined)));
    const all: Array<[string, string]> = [];
    for (const [key, list] of this.standby) {
      for (const dir of list) all.push([this.repoOf.get(normPath(dir)) ?? key, dir]);
    }
    this.standby.clear();
    this.repoOf.clear();
    for (const [repo, dir] of all) await this.remove(repo, dir);
  }
}
