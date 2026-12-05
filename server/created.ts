/**
 * Which files a turn created, and a way to take them out of the tree and back in.
 *
 * A checkpoint holds no untracked files, so a restore leaves the ones a turn created. To tell them
 * apart from yours, a checkpoint also keeps the list of untracked, non-ignored files that were there
 * before the turn: one blob in git's object database (pinned with the checkpoint), not agent
 * metadata, which the app receives with every update. What is untracked now and was not in that
 * list is what the turn (and any later one) created.
 *
 * Removing them is never a delete: each file is copied into `<git dir>/faro/trash/<time>-turn<n>/`
 * (inside .git, so it never shows in `git status` and `git clean` can't reach it), checked, and only
 * then unlinked. Undo copies them back and never overwrites a file that is there now. Only regular
 * files that are inside the folder, untracked, not ignored, not under a `.faro/` folder (the plan
 * and settings live there) and not older than the checkpoint (a file the turn created is newer)
 * are ever touched. A symlink, a folder and anything git tracks or ignores is left alone.
 *
 * Why not `git stash push --include-untracked -- <paths>`: with a pathspec it still drags staged
 * tracked changes into the same stash, so popping it later re-applies things unrelated to these files.
 */
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath, rm, rmdir, stat, unlink, utimes } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { run } from "./faro";
import { git } from "./git";

/** More untracked files than this and the list isn't kept: "unknown" beats a slow turn start or a huge blob. */
export const UNTRACKED_MAX = 20_000;
/** How many created paths a list answer names; the count is always the whole. */
export const CREATED_SHOWN = 20;
/** The most files one restore will take out: more is refused, whole, rather than half done. */
export const REMOVE_MAX = 2_000;
/** A turn start never waits longer than this for the list of untracked files. */
const LIST_MS = 1_500;
/** A file the turn created is newer than its checkpoint; the slack covers coarse file system clocks. */
const SLACK_MS = 2_000;
/** Trash folders older than this are removed the next time something is moved to the trash. */
export const TRASH_DAYS = 30;
const TRASH_NAME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-turn\d+$/;

const SHA = /^[0-9a-f]{7,40}$/i;

/** A path git printed that may be touched: relative, inside the folder, not a directory, not Faro's own. */
export function removable(path: string): boolean {
  if (!path || path.endsWith("/") || isAbsolute(path) || /^[a-z]:/i.test(path)) return false;
  return !path.split("/").some((part) => part === ".." || part.toLowerCase() === ".faro");
}

/**
 * The untracked files that aren't ignored, under `cwd` and relative to it (`git ls-files --others
 * --exclude-standard`). Null when git can't say, or there are more than UNTRACKED_MAX.
 */
export async function untrackedNow(cwd: string, timeout = 8_000): Promise<string[] | null> {
  if (!isAbsolute(cwd)) return null;
  try {
    const files = (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout })).split("\0").filter(Boolean);
    return files.length > UNTRACKED_MAX ? null : files;
  } catch {
    return null;
  }
}

/** Writes the list as one blob and returns its id, or null when git can't. The same list is the same blob. */
export async function saveUntracked(cwd: string, files: readonly string[], timeout = 5_000): Promise<string | null> {
  try {
    const child = run("git", ["hash-object", "-w", "--stdin"], { cwd, timeout, windowsHide: true, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    child.child.stdin?.on("error", () => undefined);
    child.child.stdin?.end(files.join("\0"));
    const sha = (await child).stdout.trim();
    return SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** The list a checkpoint takes at the start of a turn: the id of its blob, or null (then it reads "unknown"). */
export async function recordUntracked(cwd: string): Promise<string | null> {
  const files = await untrackedNow(cwd, LIST_MS);
  return files ? saveUntracked(cwd, files) : null;
}

/** A blob's content never changes, so what was read stays right: the last few lists are kept. */
const lists = new Map<string, Set<string>>();

export async function readUntracked(cwd: string, sha: string): Promise<Set<string> | null> {
  if (!SHA.test(sha)) return null;
  const hit = lists.get(sha);
  if (hit) return hit;
  try {
    const set = new Set((await git(cwd, ["cat-file", "blob", sha], { timeout: 5_000 })).split("\0").filter(Boolean));
    if (lists.size >= 24) lists.delete(lists.keys().next().value as string);
    lists.set(sha, set);
    return set;
  } catch {
    return null;
  }
}

/**
 * What a caller that asks about several checkpoints reads from the disk once: the folder's real path,
 * whether each folder really is inside it, and each file's time.
 */
export type Seen = { root: Promise<string | null>; folders: Map<string, Promise<boolean>>; files: Map<string, Promise<number | null>> };
export const seeing = (cwd: string): Seen => ({ root: realpath(cwd).catch(() => null), folders: new Map(), files: new Map() });

/** Whether a folder under `cwd` is really inside it: git follows a Windows junction, which can lead anywhere. */
function folderInside(cwd: string, dir: string, seen: Seen): Promise<boolean> {
  let hit = seen.folders.get(dir);
  if (!hit) {
    hit = seen.root.then(async (root) => root !== null && within(root, await realpath(join(cwd, dir)))).catch(() => false);
    seen.folders.set(dir, hit);
  }
  return hit;
}

/** The modification time of a regular file (not a symlink, not a folder) in a folder that is inside `cwd`, or null. */
function mtimeOf(cwd: string, path: string, seen: Seen): Promise<number | null> {
  let hit = seen.files.get(path);
  if (!hit) {
    hit = Promise.all([lstat(join(cwd, path)), folderInside(cwd, dirname(path), seen)]).then(([s, ok]) => (ok && s.isFile() ? s.mtimeMs : null), () => null);
    seen.files.set(path, hit);
  }
  return hit;
}

/**
 * The files created since the checkpoint taken at `at`, whose list of untracked files was `sha`:
 * untracked now, not in that list, regular files inside the folder, not older than the checkpoint. Null when unknown
 * (no list was kept for that checkpoint, or git can't say now). `now` and `seen` let a caller that
 * asks for several checkpoints read git and the disk once.
 */
export async function createdSince(cwd: string, at: string, sha: string | null | undefined, now?: readonly string[] | null, seen: Seen = seeing(cwd)): Promise<string[] | null> {
  if (!sha || !isAbsolute(cwd)) return null;
  const since = Date.parse(at);
  if (!Number.isFinite(since)) return null;
  const [before, files] = await Promise.all([readUntracked(cwd, sha), now === undefined ? untrackedNow(cwd) : Promise.resolve(now)]);
  if (!before || !files) return null;
  const fresh = files.filter((p) => !before.has(p) && removable(p));
  const times = await Promise.all(fresh.map((p) => mtimeOf(cwd, p, seen)));
  return fresh.filter((_, i) => {
    const t = times[i];
    return t !== null && t !== undefined && t >= since - SLACK_MS;
  });
}

/** The same turn's answer as a list row: how many, and the first few. */
export const summary = (created: readonly string[] | null): { count: number; paths: string[] } | null => (created ? { count: created.length, paths: created.slice(0, CREATED_SHOWN) } : null);

// ── The trash ──────────────────────────────────────────────────────────────────────────────────

/** Where the files went: the folder, and the paths in it (relative to the checkpoint's folder). */
export type Trash = { cwd: string; dir: string; files: string[] };

/** Strictly below `root`: the folder itself doesn't count (a sweep must never remove it). */
const inside = (root: string, path: string): boolean => {
  const r = relative(root, path);
  return r !== "" && r !== ".." && !r.startsWith("../") && !r.startsWith("..\\") && !isAbsolute(r);
};
/** `root` itself or anything below it: where a file's folder may be. */
const within = (root: string, path: string): boolean => relative(root, path) === "" || inside(root, path);

async function trashBase(cwd: string): Promise<string> {
  const common = (await git(cwd, ["rev-parse", "--git-common-dir"], { timeout: 5_000 })).trim();
  if (!common) throw new Error("No git folder.");
  return join(resolve(cwd, common), "faro", "trash");
}

/** Removes trash folders older than TRASH_DAYS. Only folders named as this module names them. */
async function prune(base: string, now: number): Promise<void> {
  for (const name of await readdir(base).catch(() => [] as string[])) {
    const m = TRASH_NAME.exec(name);
    if (!m) continue;
    const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7]));
    if (now - at > TRASH_DAYS * 86_400_000) await rm(join(base, name), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Takes empty folders off the end of each path, up to (never including) `stop`; a folder with anything in it stays. */
async function sweep(stop: string, folders: Iterable<string>): Promise<void> {
  for (let dir of [...new Set(folders)].sort((a, b) => b.length - a.length)) {
    while (inside(stop, dir)) {
      try {
        await rmdir(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }
}

/**
 * Moves files into the trash: copy, check the size, then unlink. A file that fails any step stays
 * where it is. Returns what moved, what didn't, and the folder (null when nothing was copied).
 */
export async function moveToTrash(cwd: string, files: readonly string[], label: string, at = new Date()): Promise<{ moved: string[]; failed: string[]; trash: Trash | null }> {
  const root = await realpath(cwd);
  const base = await trashBase(cwd);
  await prune(base, at.getTime());
  const dir = join(base, `${at.toISOString().replace(/[-:.]/g, "")}-${label}`);
  const moved: string[] = [];
  const failed: string[] = [];
  for (const path of files) {
    const abs = resolve(root, path);
    try {
      if (!removable(path) || !inside(root, abs)) throw new Error("not a file Faro may remove");
      const info = await lstat(abs);
      if (!info.isFile()) throw new Error("not a regular file");
      if (!within(root, await realpath(dirname(abs)))) throw new Error("outside the folder");
      const copy = join(dir, path);
      await mkdir(dirname(copy), { recursive: true });
      await copyFile(abs, copy, constants.COPYFILE_EXCL);
      if ((await stat(copy)).size !== info.size) throw new Error("the copy differs");
      await utimes(copy, info.atime, info.mtime).catch(() => undefined);
      await unlink(abs);
      moved.push(path);
    } catch {
      failed.push(path);
    }
  }
  await sweep(root, moved.map((p) => dirname(resolve(root, p))));
  return { moved, failed, trash: moved.length ? { cwd, dir, files: moved } : null };
}

/** Copies trashed files back, never over a file that is there now. Returns how many came back and which didn't. */
export async function putBack(trash: Trash): Promise<{ back: number; left: string[] }> {
  const root = await realpath(trash.cwd);
  const left: string[] = [];
  let back = 0;
  for (const path of trash.files) {
    const copy = join(trash.dir, path);
    const abs = resolve(root, path);
    try {
      if (!removable(path) || !inside(root, abs)) throw new Error("not a file Faro may put back");
      await mkdir(dirname(abs), { recursive: true });
      if (!within(root, await realpath(dirname(abs)))) throw new Error("outside the folder");
      await copyFile(copy, abs, constants.COPYFILE_EXCL);
      const info = await stat(copy);
      await utimes(abs, info.atime, info.mtime).catch(() => undefined);
      await unlink(copy);
      back++;
    } catch {
      left.push(path);
    }
  }
  await sweep(dirname(trash.dir), [trash.dir, ...trash.files.map((p) => dirname(join(trash.dir, p)))]);
  return { back, left };
}
