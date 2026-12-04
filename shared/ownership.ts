/**
 * Who may write what in a swarm (1.23). A step claims the files it names while it runs; a second
 * step that wants one of them waits or is refused, even if a planner wrote a stale plan. Pure: no
 * Node builtins, no I/O, so the runner and the tests share exactly the same rules.
 *
 * Paths are compared with `planPath` (forward slashes, no `./`, case-insensitive on Windows), and a
 * folder owns everything below it, the same rule `shared/plan.ts` uses to keep steps apart.
 */
import { planPath, overlapPaths } from "./plan";

/** owner → the files and folders it may write. A step is an owner: "hv-1:step-2", or a lane. */
export type Ownership = Readonly<Record<string, readonly string[]>>;

/** One writer that blocks a claim. `path` is the path the newcomer wanted. */
export type OwnershipConflict = { owner: string; path: string; files: readonly string[] };

/** The result of claiming files: a new map when it fits, or the owners already in the way. */
export type OwnershipClaim = { ok: true; ownership: Ownership } | { ok: false; conflicts: OwnershipConflict[] };

/** Normalise a list of paths, dropping blanks and duplicates. */
export function ownershipPaths(files: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of files) {
    const p = planPath(raw);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** Just the normalized paths of one owner ([] when it owns nothing). */
export function ownedFiles(ownership: Ownership, owner: string): readonly string[] {
  return ownership[owner] ?? [];
}

/** Everyone who owns any part of `files`, with the path that caused it. Pure, for the UI and tests. */
export function conflictsFor(ownership: Ownership, files: readonly string[], except?: string | ReadonlySet<string>): OwnershipConflict[] {
  const skip = typeof except === "string" ? new Set([except]) : except;
  const want = ownershipPaths(files);
  const out: OwnershipConflict[] = [];
  for (const [owner, owned] of Object.entries(ownership)) {
    if (skip?.has(owner)) continue;
    const clash = want.find((p) => overlapPaths([p], owned));
    if (clash) out.push({ owner, path: clash, files: owned });
  }
  return out;
}

/**
 * Claims `files` for `owner`. A folder overlap counts: `src/lib` blocks `src/lib/x.ts`. Claiming
 * again for the same owner extends its claim instead of conflicting with itself.
 */
export function claimFiles(ownership: Ownership, owner: string, files: readonly string[]): OwnershipClaim {
  const want = ownershipPaths([...ownedFiles(ownership, owner), ...files]);
  const conflicts = conflictsFor(ownership, want, owner);
  if (conflicts.length) return { ok: false, conflicts };
  return { ok: true, ownership: { ...ownership, [owner]: want } };
}

/** Gives an owner's files back. An unknown owner is a no-op. */
export function releaseOwner(ownership: Ownership, owner: string): Ownership {
  if (!(owner in ownership)) return ownership;
  const next = { ...ownership };
  delete next[owner];
  return next;
}

/** The first owner whose claim covers `path`, or null. */
export function ownerOf(ownership: Ownership, path: string): string | null {
  const p = planPath(path);
  if (!p) return null;
  for (const [owner, owned] of Object.entries(ownership)) if (overlapPaths([p], owned)) return owner;
  return null;
}

/** A flat "path → owner" view for a card that shows who is writing what. Folders stay folders. */
export function ownersOf(ownership: Ownership): Array<{ path: string; owner: string }> {
  return Object.entries(ownership)
    .flatMap(([owner, files]) => files.map((path) => ({ path, owner })))
    .sort((a, b) => a.path.localeCompare(b.path) || a.owner.localeCompare(b.owner));
}

/**
 * Changes a step made outside its own claim. Used by the micro rung: a worktree that wandered is
 * not merged without a model, even when its check happens to pass.
 */
export function unownedChanges(ownership: Ownership, owner: string, changed: readonly string[]): string[] {
  const mine = ownedFiles(ownership, owner);
  return changed.filter((raw) => {
    const p = planPath(raw);
    return !!p && !overlapPaths([p], mine);
  });
}

/** True when every changed path is inside the owner's claim. */
export function ownsAll(ownership: Ownership, owner: string, changed: readonly string[]): boolean {
  return unownedChanges(ownership, owner, changed).length === 0;
}
