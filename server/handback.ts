/**
 * Where the tree stood, and what changed since. A subagent's thread notes the tree when it starts
 * (a `git stash create` snapshot, or HEAD when clean: server/hooks/threads.ts) and the fleet reads
 * back only the files it touched. (2.0: the per-turn note on the main agent, `faro.turnEnd`, went:
 * nothing read it.)
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git";

const MAX_UNTRACKED = 200;
const MAX_UNTRACKED_BYTES = 256 * 1024;
/** Files hashed at once at a turn's end: a few, so 200 untracked files aren't 200 waits in a row. */
const HASH_BATCH = 16;

export type TurnEnd = { sha: string; at: string; untracked: Record<string, string> };

/** A commit id, never something git could read as an option. Exported for tests. */
export const isSha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{7,64}$/.test(v);

/** A snapshot read back from metadata, or null when it isn't one. */
export function readSnapshot(v: unknown): TurnEnd | null {
  const o = v as Partial<TurnEnd> | null | undefined;
  if (!o || !isSha(o.sha)) return null;
  const untracked = o.untracked && typeof o.untracked === "object" ? (o.untracked as Record<string, string>) : {};
  return { sha: o.sha, at: typeof o.at === "string" ? o.at : "", untracked };
}

/** Files changed since a snapshot: tracked ones against its tree, untracked ones new or edited since. */
export async function changedSinceSnapshot(cwd: string, snap: TurnEnd): Promise<{ tracked: string[]; added: string[] }> {
  const [raw, now] = await Promise.all([
    git(cwd, ["diff", "--name-only", snap.sha, "--"]).catch(() => ""),
    untrackedHashes(cwd),
  ]);
  const tracked = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const added = Object.keys(now).filter((p) => now[p] !== snap.untracked[p]);
  return { tracked, added };
}

async function untrackedHashes(cwd: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const list = (await git(cwd, ["ls-files", "--others", "--exclude-standard"]).catch(() => ""))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, MAX_UNTRACKED);
  for (let i = 0; i < list.length; i += HASH_BATCH) {
    const batch = list.slice(i, i + HASH_BATCH);
    const hashed = await Promise.all(
      batch.map(async (rel): Promise<[string, string] | null> => {
        try {
          const info = await stat(join(cwd, rel));
          if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) return [rel, `size:${info.size}:${info.mtimeMs}`];
          return [rel, createHash("sha1").update(await readFile(join(cwd, rel))).digest("hex")];
        } catch {
          // Gone between listing and reading.
          return null;
        }
      }),
    );
    for (const hit of hashed) if (hit) out[hit[0]] = hit[1];
  }
  return out;
}

/** Where the tree stands now. Null outside a git repo. */
export async function snapshotTree(cwd: string): Promise<TurnEnd | null> {
  const head = (await git(cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
  if (!head) return null;
  // The stash commit and what git doesn't track are independent: one wait, not two.
  const [stash, untracked] = await Promise.all([
    git(cwd, ["stash", "create"]).catch(() => ""),
    untrackedHashes(cwd),
  ]);
  return { sha: stash.trim() || head, at: new Date().toISOString(), untracked };
}
