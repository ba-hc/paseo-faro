/**
 * Hard checks on a branch, read with git on the daemon and nothing else: no model, no network.
 * `shared/hardchecks.ts` does the parsing; this file asks git for the diff (the branch since it
 * forked, plus the working tree and new files), looks for helpers that may already exist, and keeps
 * the skips you decided to leave, with your reason.
 */
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { git } from "./git";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import {
  ciChecks,
  heldSkips,
  newHelpers,
  normalName,
  parseDiff,
  skipKey,
  skippedTests,
  testsWeakened,
  type FileDiff,
  type HardChecks,
  type Kept,
} from "../shared/hardchecks";

/** Where the branch forked from the default branch, or null (a plain folder, or no default branch to compare with). */
export async function baseRef(cwd: string, run: typeof git = git): Promise<string | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    try {
      const sha = (await run(cwd, ["merge-base", "HEAD", ref])).trim();
      if (/^[0-9a-f]{40}$/i.test(sha)) return sha;
    } catch {
      // This one isn't there; try the next.
    }
  }
  return null;
}

const MAX_UNTRACKED = 30;
const MAX_UNTRACKED_BYTES = 120 * 1024;
const LOCKS = [":(exclude)package-lock.json", ":(exclude)pnpm-lock.yaml", ":(exclude)yarn.lock", ":(exclude)bun.lock", ":(exclude)Cargo.lock"];

/** New files git doesn't track yet, as additions: a branch isn't clean just because nothing is staged. */
async function untrackedDiffs(cwd: string, run: typeof git): Promise<FileDiff[]> {
  const raw = await run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => "");
  const out: FileDiff[] = [];
  for (const path of raw.split("\0").filter(Boolean).slice(0, MAX_UNTRACKED)) {
    try {
      const info = await stat(join(cwd, path));
      if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) continue;
      const text = await readFile(join(cwd, path), "utf8");
      if (text.includes("\u0000")) continue;
      const added = text.split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t }));
      out.push({ path: path.replace(/\\/g, "/"), from: null, status: "A", added, removed: [], blocks: [{ removed: [], added }] });
    } catch {
      // Unreadable: skip it.
    }
  }
  return out;
}

/** The changes a PR from this branch would carry, as parsed diffs. */
export async function branchDiffs(cwd: string, run: typeof git = git): Promise<{ files: FileDiff[]; base: string | null }> {
  const base = await baseRef(cwd, run);
  const target = base ?? (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null));
  // A repo with no commit yet has no diff to read; its new files still count.
  const text = target ? await run(cwd, ["diff", "--no-color", "--unified=0", "-M", target, "--", ".", ...LOCKS], { timeout: 20_000 }).catch(() => "") : "";
  const files = parseDiff(text);
  const seen = new Set(files.map((f) => f.path));
  const fresh = (await untrackedDiffs(cwd, run)).filter((f) => !seen.has(f.path));
  return { files: [...files, ...fresh], base };
}

/** Where `name` (or its snake_case twin) is already defined in the repo, outside the files the branch touches. */
export async function findDuplicate(cwd: string, name: string, skip: readonly string[], run: typeof git = git): Promise<string | null> {
  const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const pattern = `(function|const|let|var|def|fn|func)[[:space:]*]+(${name}|${snake})([^A-Za-z0-9_]|$)`;
  const excludes = skip.slice(0, 40).map((p) => `:(exclude)${p}`);
  try {
    const out = await run(cwd, ["grep", "-n", "-i", "-E", "-m", "1", pattern, "--", ".", ":(exclude)*.test.*", ":(exclude)*.spec.*", ":(exclude)tests", ...excludes], { timeout: 6000 });
    const first = out.split(/\r?\n/).find(Boolean);
    const m = first ? /^(.+?):(\d+):/.exec(first) : null;
    return m ? `${m[1]}:${m[2]}` : null;
  } catch {
    // git grep exits 1 with no match.
    return null;
  }
}

// ── Skips you decided to keep ──────────────────────────────────────────────────────────────────

const KEPT_KEY = "hardKept";
const KEPT_MAX = 50;
type KeptStore = Record<string, Record<string, Kept>>;
const stored = (): KeptStore => ({ ...((faroState.get(KEPT_KEY) as unknown as KeptStore | undefined) ?? {}) });

export function keptSkips(cwd: string): Record<string, Kept> {
  return { ...(stored()[normPath(cwd)] ?? {}) };
}

/** Keeps a skip, with why. The reason is yours: trimmed and capped, never empty. */
export function keepSkip(cwd: string, key: string, reason: string, now = new Date().toISOString()): void {
  const why = reason.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!why) throw new Error("Say why it stays skipped: it goes in the pull request.");
  const all = stored();
  const mine = { ...(all[normPath(cwd)] ?? {}), [key]: { reason: why, at: now } };
  const keys = Object.keys(mine);
  for (const old of keys.slice(0, Math.max(0, keys.length - KEPT_MAX))) delete mine[old];
  all[normPath(cwd)] = mine;
  faroState.set(KEPT_KEY, JSON.parse(JSON.stringify(all)));
  cache.delete(normPath(cwd));
}

export function unkeepSkip(cwd: string, key: string): void {
  const all = stored();
  const mine = { ...(all[normPath(cwd)] ?? {}) };
  delete mine[key];
  all[normPath(cwd)] = mine;
  faroState.set(KEPT_KEY, JSON.parse(JSON.stringify(all)));
  cache.delete(normPath(cwd));
}

// ── The whole read ─────────────────────────────────────────────────────────────────────────────

const CACHE_MS = 8_000;
const cache = new Map<string, { at: number; value: HardChecks; blind: string }>();

/**
 * Every hard check of the folder's branch. Read at most every 8 s per folder (the panel polls),
 * and dropped when a skip is kept or let go. `blind` comes from the agent's own record.
 */
export async function readHardChecks(cwd: string, opts: { blind?: readonly string[]; run?: typeof git; now?: number; fresh?: boolean } = {}): Promise<HardChecks> {
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  const key = normPath(cwd);
  const blind = [...(opts.blind ?? [])].slice(0, 40);
  const hit = cache.get(key);
  if (!opts.fresh && hit && now - hit.at < CACHE_MS && hit.blind === blind.join("\n")) return hit.value;
  const empty: HardChecks = {
    base: null,
    files: 0,
    skipped: [],
    tests: { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] },
    ci: { touched: [], weakened: [] },
    duplicates: [],
    blind,
    at: new Date(now).toISOString(),
  };
  if (!isAbsolute(cwd)) return empty;
  let diffs: { files: FileDiff[]; base: string | null };
  try {
    diffs = await branchDiffs(cwd, run);
  } catch {
    return empty;
  }
  const kept = keptSkips(cwd);
  const skipped = skippedTests(diffs.files).map((s) => ({ ...s, kept: kept[skipKey(s)] ?? null }));
  const touched = diffs.files.map((f) => f.path);
  const duplicates: HardChecks["duplicates"] = [];
  for (const h of newHelpers(diffs.files, 6)) {
    const other = await findDuplicate(cwd, h.name, touched, run);
    if (other && normalName(h.name).length >= 6) duplicates.push({ name: h.name, path: `${h.path}:${h.line}`, other });
  }
  const value: HardChecks = {
    base: diffs.base,
    files: diffs.files.length,
    skipped: skipped.slice(0, 20),
    tests: testsWeakened(diffs.files),
    ci: ciChecks(diffs.files),
    duplicates,
    blind,
    at: new Date(now).toISOString(),
  };
  cache.set(key, { at: now, value, blind: blind.join("\n") });
  if (cache.size > 50) cache.delete(cache.keys().next().value as string);
  return value;
}

/** Skipped tests nobody decided about, for a merge to refuse on. Never throws: no git, no hold. */
export async function mergeHold(cwd: string, run: typeof git = git): Promise<{ n: number; items: string[] }> {
  try {
    const h = await readHardChecks(cwd, { run, fresh: true });
    const open = h.skipped.filter((s) => !s.kept);
    return { n: heldSkips(h), items: open.map((s) => `${s.path}:${s.line}`) };
  } catch {
    return { n: 0, items: [] };
  }
}

/** Tests. */
export function resetHardChecks(): void {
  cache.clear();
}
