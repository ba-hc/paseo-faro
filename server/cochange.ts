/**
 * The repository's history as a co-change index, read with git and nothing else (no model, no
 * network). `shared/cochange.ts` does the math; this file asks git for the last 500 commits and the
 * list of tracked files, and keeps the answer per repository and HEAD so a panel that polls never reads it twice.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { git, gitCommonDir, HotTree } from "./git";
import { SEP, buildIndex, parseLog, type CoIndex } from "../shared/cochange";

export type CoHistory = {
  head: string;
  index: CoIndex;
  /** Every tracked file, or null when git couldn't list them (a very large repository). */
  tracked: string[] | null;
};

const LRU_MAX = 20;
const cache = new Map<string, Promise<CoHistory | null>>();
/** 1.25: the key (common dir and HEAD) each folder was at a moment ago (bounded, dropped after a turn): skips the rev-parse in a burst. */
const hot = new HotTree<string>();

/**
 * The history behind HEAD. Cached per repository and commit (`${commonDir}@${head}`, about 20 kept):
 * 1.27: the main checkout and every linked worktree at one commit resolve to the same common git
 * folder, so N parallel worktrees share ONE co-change table; a branch that moves reads it again once.
 * Null when there is no commit yet or git fails: callers treat that as "no history", never as an error.
 */
export async function readCoHistory(cwd: string, run: typeof git = git): Promise<CoHistory | null> {
  const warmKey = hot.get(cwd);
  const warm = warmKey !== undefined ? cache.get(warmKey) : undefined;
  if (warm) return warm;
  let head: string;
  try {
    head = (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])).trim();
  } catch {
    return null;
  }
  if (!/^[0-9a-f]{40,64}$/i.test(head)) return null;
  // Outside a repository git can still be mocked (tests): no common dir is the commit alone, as before 1.27.
  const common = (await gitCommonDir(cwd).catch(() => null)) ?? "";
  const key = `${common}@${head.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes last.
    cache.delete(key);
    cache.set(key, hit);
    hot.set(cwd, key);
    return hit;
  }
  const pending = load(cwd, head, run);
  cache.set(key, pending);
  while (cache.size > LRU_MAX) cache.delete(cache.keys().next().value as string);
  const value = await pending;
  // A failure isn't worth remembering: the next read tries again.
  if (!value) {
    if (cache.get(key) === pending) cache.delete(key);
  } else hot.set(cwd, key);
  return value;
}

/** 1.27: how many histories are kept (the swarm bench: one per repository and commit, however many worktrees). */
export function coHistoryCount(): number {
  return cache.size;
}

async function load(cwd: string, head: string, run: typeof git): Promise<CoHistory | null> {
  const format = `--format=${SEP}%H${SEP}%ct`;
  let log = "";
  // A monorepo with huge commits can overflow git's output buffer: try again with fewer.
  for (const n of [500, 150]) {
    try {
      log = await run(cwd, ["log", "--no-merges", "-n", String(n), "--name-only", format], { timeout: 20_000 });
      break;
    } catch {
      log = "";
    }
  }
  if (!log) return null;
  const tracked = await run(cwd, ["ls-files", "--full-name", "-z"], { timeout: 10_000 }).then(
    (raw) => raw.split("\0").filter(Boolean),
    () => null,
  );
  return { head, index: buildIndex(parseLog(log)), tracked };
}

/** Files among `paths` that are still on disk, for the repository too large to list. */
export async function stillThere(cwd: string, paths: readonly string[]): Promise<Set<string>> {
  const there = new Set<string>();
  await Promise.all(
    paths.map(async (p) => {
      try {
        if ((await stat(join(cwd, p))).isFile()) there.add(p);
      } catch {
        // Gone.
      }
    }),
  );
  return there;
}

/** Tests. */
export function resetCoHistory(): void {
  cache.clear();
  hot.clear();
}
