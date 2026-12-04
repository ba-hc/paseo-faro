/**
 * Reading marks for the Changes list: which files you marked viewed and which diffs you opened,
 * each tied to the file's content when you did it. A file that changed since then reads "changed"
 * and counts as unviewed again, so a mark never vouches for text you didn't see. Kept on the
 * daemon, so a phone and the desktop agree. No model.
 */
import { isAbsolute } from "node:path";
import { git } from "./git";
import { faroState } from "./state";
import { changesSince, diffSince } from "./lastturn";
import { takeCheckpoint, type Checkpoint } from "./guard";
import { normPath } from "../shared/path";
import type { Mark } from "../shared/reviewfiles";

const STORE = "reviewMarks";
const KEEP = 300;
const CHUNK = 30;
const MAX_PATHS = 120;

type Marks = { viewed: Record<string, string>; opened: Record<string, string> };
type Store = Record<string, Marks>;

const stored = (): Store => ({ ...((faroState.get(STORE) as unknown as Store | undefined) ?? {}) });

/** A safe repo-relative path: no climbing out, no absolute path (a drive letter counts, on every system), no option-looking name. */
export function safePath(path: string): string | null {
  const p = path.replace(/\\/g, "/");
  if (!p || p.length > 500 || isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith("-") || p.split("/").includes("..") || p.includes("\u0000")) return null;
  return p;
}

/**
 * The git blob hash of each file as it is on disk now (the same for the same content, wherever the
 * file lives). A file that is gone has none (null). Hashed a few at a time; a chunk git refuses
 * is hashed one by one, so a single deleted path doesn't lose the others.
 */
export async function blobHashes(cwd: string, paths: readonly string[], run: typeof git = git): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const wanted = paths.map(safePath).filter((p): p is string => !!p).slice(0, MAX_PATHS);
  const one = async (p: string) => {
    try {
      out[p] = (await run(cwd, ["hash-object", "--", p])).trim() || null;
    } catch {
      out[p] = null;
    }
  };
  for (let i = 0; i < wanted.length; i += CHUNK) {
    const chunk = wanted.slice(i, i + CHUNK);
    try {
      const lines = (await run(cwd, ["hash-object", "--", ...chunk])).split(/\r?\n/).filter(Boolean);
      if (lines.length === chunk.length) chunk.forEach((p, j) => (out[p] = lines[j]!));
      else await Promise.all(chunk.map(one));
    } catch {
      await Promise.all(chunk.map(one));
    }
  }
  return out;
}

/** The marks of these files, against what is on disk now. */
export async function marksFor(cwd: string, paths: readonly string[], run: typeof git = git): Promise<Record<string, Mark>> {
  const mine = stored()[normPath(cwd)];
  const hashes = await blobHashes(cwd, paths, run);
  const out: Record<string, Mark> = {};
  for (const [p, hash] of Object.entries(hashes)) {
    const seen = mine?.viewed[p];
    out[p] = { viewed: !!hash && seen === hash, changed: !!seen && seen !== hash, opened: !!hash && mine?.opened[p] === hash };
  }
  return out;
}

/** Marks a file viewed (as it is now), takes the mark back, or notes that its diff was opened. */
export async function setMark(cwd: string, path: string, what: "view" | "unview" | "open", run: typeof git = git): Promise<Mark> {
  const p = safePath(path);
  if (!p) throw new Error("That isn't a file in this folder.");
  const hash = (await blobHashes(cwd, [p], run))[p] ?? null;
  const all = stored();
  const key = normPath(cwd);
  const mine: Marks = { viewed: { ...(all[key]?.viewed ?? {}) }, opened: { ...(all[key]?.opened ?? {}) } };
  // A file that no longer exists can't be viewed: only its mark goes.
  if (what === "unview" || !hash) delete mine.viewed[p];
  if (what === "view" && hash) mine.viewed[p] = hash;
  if (what === "open" && hash) mine.opened[p] = hash;
  for (const list of [mine.viewed, mine.opened]) {
    const keys = Object.keys(list);
    for (const old of keys.slice(0, Math.max(0, keys.length - KEEP))) delete list[old];
  }
  all[key] = mine;
  faroState.set(STORE, JSON.parse(JSON.stringify(all)));
  return { viewed: !!hash && mine.viewed[p] === hash, changed: false, opened: !!hash && mine.opened[p] === hash };
}

/** Tests. */
export function resetMarks(): void {
  faroState.set(STORE, {});
}

// ── "Since I looked" ───────────────────────────────────────────────────────────────────────────

type Look = { base: Checkpoint | null; seen: Checkpoint | null };
const LOOKS = "reviewLook";
const lookStored = (): Record<string, Look> => ({ ...((faroState.get(LOOKS) as unknown as Record<string, Look> | undefined) ?? {}) });

/**
 * You opened Changes: what you saw when you last left it becomes the point to compare with, so
 * "Since I looked" lists what moved while you were away. The first time there is nothing to compare
 * with. Returns when you looked, or null.
 */
export function lookEnter(cwd: string): string | null {
  const all = lookStored();
  const key = normPath(cwd);
  const mine = all[key] ?? { base: null, seen: null };
  if (mine.seen) {
    mine.base = mine.seen;
    mine.seen = null;
  }
  all[key] = mine;
  faroState.set(LOOKS, JSON.parse(JSON.stringify(all)));
  return mine.base?.at ?? null;
}

/**
 * You left Changes: the tree as you saw it is kept (HEAD, and the dirty tree as a dangling commit,
 * like Rewind's checkpoints). Taken at most every 10 s, so flicking between tabs costs nothing.
 */
export async function lookLeave(cwd: string, take: typeof takeCheckpoint = takeCheckpoint, now = Date.now()): Promise<void> {
  const all = lookStored();
  const key = normPath(cwd);
  const mine = all[key] ?? { base: null, seen: null };
  if (mine.seen && now - Date.parse(mine.seen.at) < 10_000) return;
  const snap = await take(cwd, new Date(now).toISOString());
  if (!snap) return;
  mine.seen = snap;
  all[key] = mine;
  faroState.set(LOOKS, JSON.parse(JSON.stringify(all)));
}

function sinceBase(cwd: string): { base: string; at: string } | null {
  const b = lookStored()[normPath(cwd)]?.base;
  if (!b) return null;
  const raw = b.stash ?? b.head;
  const sha = typeof raw === "string" ? raw.toLowerCase() : "";
  return /^[0-9a-f]{7,40}$/.test(sha) ? { base: sha, at: typeof b.at === "string" ? b.at : "" } : null;
}

export async function sinceChanges(cwd: string) {
  const b = sinceBase(cwd);
  if (!b) return { at: null as string | null, base: null as string | null, files: [], additions: 0, deletions: 0 };
  return { at: b.at, base: b.base.slice(0, 12), ...(await changesSince(cwd, b.base)) };
}

export async function sinceDiff(cwd: string, path: string): Promise<{ diff: string; cut: boolean }> {
  const b = sinceBase(cwd);
  if (!b) throw new Error("You haven't looked at this one before.");
  return diffSince(cwd, b.base, path);
}

/** Tests. */
export function resetLooks(): void {
  faroState.set(LOOKS, {});
}
