/**
 * Worktree GC. The idle sweep never touches worktrees (archiving one deletes its files), so arenas
 * and the Worktree toggle leave them piling up. This lists them with their git state and archives
 * only the ones that lose nothing: no uncommitted change, no commit missing from the base branch,
 * and no agent working in them. Every archive re-checks right before it runs.
 */
import type { PaseoApi } from "./paseo";
import { isAbsolute } from "node:path";
import { git, gitSummary } from "./git";
import { inBatches } from "./batch";

const DAY_MS = 86400_000;

export type WorktreeInfo = {
  id: string;
  name: string;
  path: string;
  branch: string | null;
  changed: number;
  ahead: number;
  merged: boolean;
  idleDays: number;
  safe: boolean;
};

type Listed = {
  id: string;
  workspaceKind?: string;
  workspaceDirectory?: string;
  directory?: string;
  title?: string | null;
  name?: string;
  status?: string;
  archivingAt?: string | null;
  archivedAt?: string | null;
  activityAt?: string | null;
  createdAt?: string | null;
};

async function listWorktreeWorkspaces(paseo: PaseoApi): Promise<Listed[]> {
  const out: Listed[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const ws of page.entries as Listed[]) {
      if (ws.workspaceKind === "worktree" && !ws.archivingAt && !ws.archivedAt) out.push(ws);
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

/** The branch a worktree was cut from: origin's default, else main or master. */
async function baseRef(cwd: string): Promise<string | null> {
  try {
    const head = (await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])).trim();
    if (head) return head.replace(/^refs\/remotes\//, "");
  } catch {
    // No origin HEAD.
  }
  for (const name of ["main", "master", "origin/main", "origin/master"]) {
    try {
      await git(cwd, ["rev-parse", "--verify", "--quiet", name]);
      return name;
    } catch {
      // Next.
    }
  }
  return null;
}

async function inspect(ws: Listed, now: number): Promise<WorktreeInfo | null> {
  const path = ws.workspaceDirectory ?? ws.directory ?? "";
  if (!path || !isAbsolute(path)) return null;
  const summary = await gitSummary(path).catch(() => null);
  const last = Date.parse(ws.activityAt ?? ws.createdAt ?? "");
  const idleDays = Number.isFinite(last) ? Math.max(0, Math.floor((now - last) / DAY_MS)) : 0;
  const base: WorktreeInfo = {
    id: ws.id,
    name: String(ws.title ?? ws.name ?? ws.id),
    path,
    branch: summary?.branch ?? null,
    changed: summary?.files.length ?? 0,
    ahead: 0,
    merged: false,
    idleDays,
    safe: false,
  };
  // Folder already gone or not a repo: nothing in it to lose, but leave the call to the user.
  if (!summary?.isRepo) return base;
  const ref = await baseRef(path);
  if (ref) {
    // Unknown is not merged: a stale origin/HEAD or a pruned base makes rev-list fail, and an
    // empty answer must never read as "0 commits ahead, safe to delete".
    const raw = (await git(path, ["rev-list", "--count", `${ref}..HEAD`]).catch(() => "")).trim();
    const ahead = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (Number.isFinite(ahead)) {
      base.ahead = ahead;
      base.merged = ahead === 0;
    }
  }
  base.safe = base.changed === 0 && base.merged && ws.status !== "running" && ws.status !== "needs_input";
  return base;
}

export async function listWorktrees(paseo: PaseoApi, now = Date.now()): Promise<WorktreeInfo[]> {
  const found = await listWorktreeWorkspaces(paseo);
  const infos = await inBatches(
    found.map((ws) => () => inspect(ws, now).catch(() => null)),
    4,
  );
  return infos.filter((w): w is WorktreeInfo => !!w).sort((a, b) => Number(b.safe) - Number(a.safe) || b.idleDays - a.idleDays);
}

export async function archiveWorktrees(paseo: PaseoApi, ids: readonly string[]): Promise<{ archived: string[]; skipped: Array<{ id: string; why: string }> }> {
  const wanted = new Set(ids);
  const archived: string[] = [];
  const skipped: Array<{ id: string; why: string }> = [];
  const listed = (await listWorktreeWorkspaces(paseo)).filter((ws) => wanted.has(ws.id));
  for (const id of wanted) if (!listed.some((ws) => ws.id === id)) skipped.push({ id, why: "not an open worktree" });
  for (const ws of listed) {
    const info = await inspect(ws, Date.now()).catch(() => null);
    if (!info?.safe) {
      const why = !info
        ? "unreadable"
        : info.changed
          ? `${info.changed} uncommitted changes`
          : !info.merged
            ? `${info.ahead || "some"} commits not in the base branch`
            : "an agent is working in it";
      skipped.push({ id: ws.id, why });
      continue;
    }
    try {
      await paseo.workspaces.archive(ws.id);
      archived.push(ws.id);
    } catch (error) {
      skipped.push({ id: ws.id, why: error instanceof Error ? error.message : String(error) });
    }
  }
  return { archived, skipped };
}
