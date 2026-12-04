/**
 * Handover between you and an agent. When a turn ends, Faro notes where the tree stood (a
 * `git stash create` snapshot, or HEAD when clean). After you edit by hand, "Hand back to agent"
 * sends only what you changed since then, so the agent builds on your edit instead of rereading
 * the repo or quietly reverting it.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { TURN_END_META } from "../shared/contracts";
import { git } from "./git";

const MAX_DIFF = 12_000;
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

/** Records the snapshot on the agent when its turn ends. */
export async function recordTurnEnd(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void> {
  if (!agent.cwd) return;
  const snap = await snapshotTree(agent.cwd);
  if (snap) await paseo.agents.ref(agent.id).setMetadata({ [TURN_END_META]: snap });
}

/** The message for the agent. Exported for tests. */
export function handbackPrompt(diff: string, added: readonly string[], note: string | undefined): string {
  const cut = diff.length > MAX_DIFF;
  return [
    "I edited the code by hand since your last turn. These are my changes:",
    "",
    "```diff",
    cut ? `${diff.slice(0, MAX_DIFF)}\n… (cut)` : diff || "(no changes to tracked files)",
    "```",
    ...(added.length ? ["", `New files: ${added.join(", ")}.`] : []),
    ...(note?.trim() ? ["", note.trim()] : []),
    "",
    "Keep my edits: build on them, don't revert or reformat them. If one conflicts with what you were doing, say so before changing it.",
  ].join("\n");
}

/** Sends the edits made since the agent's last turn. */
export async function handBack(paseo: PaseoApi, agentId: string, note?: string): Promise<{ message: string; files: number }> {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const snap = handle.current();
  if (!snap) throw new Error("Agent not found.");
  const end = readSnapshot((snap.metadata as Record<string, unknown> | null | undefined)?.[TURN_END_META]);
  if (!end) throw new Error("Faro has no record of where its last turn ended.");
  const cwd = snap.cwd;
  // The full diff and the list of changed files are independent: read them together.
  const [raw, changed] = await Promise.all([
    git(cwd, ["diff", "--no-color", end.sha, "--"]).catch(() => ""),
    changedSinceSnapshot(cwd, end),
  ]);
  const diff = raw.trimEnd();
  const { tracked: files, added } = changed;
  if (!diff && !added.length) return { message: "Nothing changed since its last turn.", files: 0 };
  await handle.send(handbackPrompt(diff, added, note), { activeTurnBehavior: "steer" } as never);
  const n = files.length + added.length;
  return { message: `Handed back ${n} file${n === 1 ? "" : "s"}.`, files: n };
}
