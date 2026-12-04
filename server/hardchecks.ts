/**
 * Hard checks on a branch, read with git on the daemon and nothing else: no model, no network.
 * `shared/hardchecks.ts` does the parsing; this file asks git for the diff (the branch since it
 * forked, plus the working tree and new files), looks for helpers that may already exist, and keeps
 * the skips you decided to leave, with your reason. Faro 1.13 adds the safety checks (secrets,
 * hidden characters, new dependencies, agent instruction files, "usually changes with") to the same
 * read, and lets you keep any of the three that hold the merge, with a reason, the same way. Faro 1.17
 * adds the data checks (a migration or schema change that drops, truncates or rewrites data) to it,
 * held and kept the same way.
 */
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { git } from "./git";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { readAgentFiles, readDeps } from "./safety";
import { readCoHistory, stillThere } from "./cochange";
import { coChange } from "../shared/cochange";
import { findHidden, findSecrets } from "../shared/safety";
import { findData, wantsContents } from "../shared/data";
import {
  ciChecks,
  heldCounts,
  heldItems,
  heldTotal,
  newHelpers,
  normalName,
  parseDiff,
  skipKey,
  skippedTests,
  testsWeakened,
  type FileDiff,
  type HardChecks,
  type HeldCounts,
  type Kept,
} from "../shared/hardchecks";
import type { FaroValues } from "../shared/contracts";

/** `path` inside `root`, or null for one that climbs out with `..` or names another drive. */
function under(root: string, path: string): string | null {
  const base = resolve(root);
  const full = resolve(base, path);
  const rel = relative(base, full);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) ? full : null;
}

/** The repository's top folder, where a diff's paths start; the folder itself when git can't say. */
async function topOf(cwd: string, run: typeof git): Promise<string> {
  try {
    const top = (await run(cwd, ["rev-parse", "--show-toplevel"])).trim();
    return top && isAbsolute(top) ? resolve(top) : cwd;
  } catch {
    return cwd;
  }
}

/** The few files worth reading whole (a migration, a schema), as they are on disk: findData reads a down function or a comment that began above a hunk from them. */
async function dataContents(top: string, files: readonly FileDiff[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const f of files.filter(wantsContents).slice(0, 12)) {
    try {
      const abs = under(top, f.path);
      if (!abs) continue;
      // lstat, not stat: a repository's symlink must not make Faro read a file outside it.
      const info = await lstat(abs);
      if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES * 2) continue;
      const text = await readFile(abs, "utf8");
      if (!text.includes("\u0000")) out.set(f.path, text);
    } catch {
      // Unreadable or gone: the diff's own lines are read instead.
    }
  }
  return out;
}

/** Where the branch forked from the default branch, or null (a plain folder, or no default branch to compare with). */
export async function baseRef(cwd: string, run: typeof git = git): Promise<string | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    try {
      const sha = (await run(cwd, ["merge-base", "HEAD", ref])).trim();
      if (/^[0-9a-f]{40,64}$/i.test(sha)) return sha;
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
async function untrackedDiffs(cwd: string, run: typeof git, top: string): Promise<FileDiff[]> {
  // --full-name: paths from the repository's top, the same convention `git diff` and the parser use,
  // wherever in the repo `cwd` is.
  const raw = await run(cwd, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"]).catch(() => "");
  const out: FileDiff[] = [];
  for (const path of raw.split("\0").filter(Boolean).slice(0, MAX_UNTRACKED)) {
    try {
      const abs = under(top, path);
      if (!abs) continue;
      // lstat: an untracked symlink is a path, not permission to read what it points at.
      const info = await lstat(abs);
      if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) continue;
      const text = await readFile(abs, "utf8");
      if (text.includes("\u0000")) continue;
      const added = text.split(/\r?\n/).map((t, i) => ({ line: i + 1, text: t }));
      out.push({ path: path.replace(/\\/g, "/"), from: null, status: "A", added, removed: [], blocks: [{ removed: [], added }] });
    } catch {
      // Unreadable: skip it.
    }
  }
  return out;
}

/** The changes a PR from this branch would carry, as parsed diffs. `from`: compare with this commit instead of the fork from the default branch (a swarm step's own fork). */
export async function branchDiffs(cwd: string, run: typeof git = git, from: string | null = null): Promise<{ files: FileDiff[]; base: string | null }> {
  const top = await topOf(cwd, run);
  const base = from && /^[0-9a-f]{40,64}$/i.test(from) ? from : await baseRef(cwd, run);
  const target = base ?? (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null));
  // A repo with no commit yet has no diff to read; its new files still count.
  // The prefixes are named so a git set to `diff.mnemonicPrefix` (c/ w/ i/) or `diff.noprefix` reads the same as any other.
  const text = target ? await run(cwd, ["diff", "--no-color", "--unified=0", "-M", target, "--src-prefix=a/", "--dst-prefix=b/", "--", ".", ...LOCKS], { timeout: 20_000 }).catch(() => "") : "";
  const files = parseDiff(text);
  const seen = new Set(files.map((f) => f.path));
  const fresh = (await untrackedDiffs(cwd, run, top)).filter((f) => !seen.has(f.path));
  return { files: [...files, ...fresh], base };
}

/** Where `name` (or its snake_case twin) is already defined in the repo, outside the files the branch touches. */
export async function findDuplicate(cwd: string, name: string, skip: readonly string[], run: typeof git = git): Promise<string | null> {
  // A name comes from a diff, but only an identifier belongs in a regex handed to git grep.
  if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(name)) return null;
  const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const pattern = `(function|const|let|var|def|fn|func)[[:space:]*]+(${name}|${snake})([^A-Za-z0-9_]|$)`;
  const excludes = skip.slice(0, 40).map((p) => `:(exclude)${p}`);
  try {
    const out = await run(cwd, ["grep", "--full-name", "-n", "-i", "-E", "-m", "1", pattern, "--", ".", ":(exclude)*.test.*", ":(exclude)*.spec.*", ":(exclude)tests", ...excludes], { timeout: 6000 });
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
const KEPT_MAX = 80;
const KEPT_KEY_MAX = 600;
type KeptStore = Record<string, Record<string, Kept>>;
const stored = (): KeptStore => {
  const raw = faroState.get(KEPT_KEY) as unknown;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as KeptStore) } : {};
};
const keptFor = (all: KeptStore, cwd: string): Record<string, Kept> => {
  const raw = all[normPath(cwd)] as unknown;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, Kept>) } : {};
};

export function keptSkips(cwd: string): Record<string, Kept> {
  return keptFor(stored(), cwd);
}

/**
 * Keeps a decision, with why: a skipped test (its key is `path\0text`) or one of the 1.13
 * findings (`secret:`, `hidden:`, `dep:`) or 1.17's (`data:`). The reason is yours: trimmed and capped, never empty.
 */
export function keepDecision(cwd: string, key: string, reason: string, now = new Date().toISOString(), empty = "Say why you are keeping it: it goes in the pull request."): void {
  // The reason is stored and goes to the PR: a key pasted into it is masked first.
  const why = redactSecrets(reason.replace(/\s+/g, " ")).trim().slice(0, 300);
  if (!why) throw new Error(empty);
  const id = key.slice(0, KEPT_KEY_MAX);
  if (!id) throw new Error(empty);
  const all = stored();
  const mine = { ...keptFor(all, cwd), [id]: { reason: why, at: now } };
  const keys = Object.keys(mine);
  for (const old of keys.slice(0, Math.max(0, keys.length - KEPT_MAX))) delete mine[old];
  all[normPath(cwd)] = mine;
  faroState.set(KEPT_KEY, JSON.parse(JSON.stringify(all)));
  cache.delete(normPath(cwd));
}

/** Keeps a skip, with why. */
export function keepSkip(cwd: string, key: string, reason: string, now = new Date().toISOString()): void {
  keepDecision(cwd, key, reason, now, "Say why it stays skipped: it goes in the pull request.");
}

/** Lets the hold back on: for a skip or any other kept finding, by its key. */
export function unkeepSkip(cwd: string, key: string): void {
  const all = stored();
  const mine = keptFor(all, cwd);
  delete mine[key.slice(0, KEPT_KEY_MAX)];
  all[normPath(cwd)] = mine;
  faroState.set(KEPT_KEY, JSON.parse(JSON.stringify(all)));
  cache.delete(normPath(cwd));
}

// ── The whole read ─────────────────────────────────────────────────────────────────────────────

const CACHE_MS = 8_000;
const cache = new Map<string, { at: number; value: HardChecks; blind: string }>();

/**
 * Faro's settings, for the two things this file needs from them: whether secrets, hidden characters
 * and lookalike packages hold the merge (Settings → Safety), and whether data at risk does
 * (`dataHolds`). The daemon hands them over once; a merge path that has no settings in hand still
 * reads them here. Without them the holds are on.
 */
let readSettings: (() => Promise<FaroValues | null>) | null = null;
export function setSafetySettings(read: (() => Promise<FaroValues | null>) | null): void {
  readSettings = read;
}
async function holdsOn(): Promise<{ safety: boolean; data: boolean }> {
  try {
    const values = await readSettings?.();
    return { safety: values?.safetyHolds !== false, data: values?.dataHolds !== false };
  } catch {
    return { safety: true, data: true };
  }
}

/** What changed with the changed files in the history, as notes: the files that existed before the branch, and partners still there. */
async function coNotes(cwd: string, files: readonly FileDiff[], nowMs: number, run: typeof git, top: string) {
  const changed = files.filter((f) => f.status === "M").map((f) => f.path);
  if (!changed.length) return [];
  const history = await readCoHistory(cwd, run);
  if (!history) return [];
  const tracked = history.tracked ? new Set(history.tracked) : null;
  const notes = coChange(history.index, changed, {
    skip: new Set(files.map((f) => f.path)),
    exists: tracked ? (p) => tracked.has(p) : undefined,
    halfLifeDays: 180,
    now: Math.floor(nowMs / 1000),
    // Without a file list, ask the disk about a few more than will be shown.
    max: tracked ? 6 : 20,
  });
  if (tracked) return notes;
  const there = await stillThere(top, notes.map((n) => n.partner));
  return notes.filter((n) => there.has(n.partner)).slice(0, 6);
}

/**
 * Every hard check of the folder's branch. Read at most every 8 s per folder (the panel polls),
 * and dropped when a decision is kept or let go. `blind` comes from the agent's own record.
 * `holdsOnly` reads just what can hold a merge (skips, secrets, hidden characters, lookalike
 * packages, data at risk) and doesn't touch the cache: it is what a merge asks for. `base` reads the
 * changes since that commit instead (a swarm step since its fork); it never touches the cache either.
 */
export async function readHardChecks(cwd: string, opts: { blind?: readonly string[]; run?: typeof git; now?: number; fresh?: boolean; holdsOnly?: boolean; base?: string | null } = {}): Promise<HardChecks> {
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  const key = normPath(cwd);
  // Paths come from agent metadata: cap them, and keep the cache key unambiguous (a path can hold a newline on Unix).
  const blind = (opts.blind ?? []).filter((p): p is string => typeof p === "string").slice(0, 40).map((p) => p.slice(0, 500));
  const blindKey = JSON.stringify(blind);
  const hit = cache.get(key);
  if (!opts.fresh && !opts.base && hit && now - hit.at < CACHE_MS && hit.blind === blindKey) return hit.value;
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
  let top = cwd;
  try {
    diffs = await branchDiffs(cwd, run, opts.base ?? null);
    top = await topOf(cwd, run);
  } catch {
    return empty;
  }
  const kept = keptSkips(cwd);
  const skipped = skippedTests(diffs.files).map((s) => ({ ...s, kept: kept[skipKey(s)] ?? null }));
  const touched = diffs.files.map((f) => f.path);
  // Each finding carries the decision kept for it, by its key.
  const decided = <T extends { key: string }>(list: T[]) => list.map((x) => ({ ...x, kept: kept[x.key] ?? null }));
  const secrets = decided(findSecrets(diffs.files));
  const hidden = decided(findHidden(diffs.files));
  const hiddenPaths = new Set(hidden.map((h) => h.path));
  const safe = <T>(job: Promise<T>, none: T): Promise<T> => job.catch(() => none);
  // Data at risk is read from the same diff; the few files that gain from being read whole are read from disk.
  // A failure there must not take the other holds with it: a merge that can't be read holds nothing.
  const dataRisks = async () => findData(diffs.files, { contents: await dataContents(top, diffs.files) });
  const [deps, agentFiles, coNote, holdFlags, dataFound] = await Promise.all([
    safe(readDeps(cwd, diffs.files, diffs.base, run, { light: opts.holdsOnly }), []),
    opts.holdsOnly ? Promise.resolve([]) : safe(readAgentFiles(cwd, diffs.files, diffs.base, hiddenPaths, run), []),
    opts.holdsOnly ? Promise.resolve([]) : safe(coNotes(cwd, diffs.files, now, run, top), []),
    holdsOn(),
    safe(dataRisks(), []),
  ]);
  const data = decided(dataFound);
  const duplicates: HardChecks["duplicates"] = [];
  if (!opts.holdsOnly) {
    for (const h of newHelpers(diffs.files, 6)) {
      const other = await findDuplicate(cwd, h.name, touched, run);
      if (other && normalName(h.name).length >= 6) duplicates.push({ name: h.name, path: `${h.path}:${h.line}`, other });
    }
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
    safetyHolds: holdFlags.safety,
    secrets,
    hidden,
    deps: decided(deps),
    agentFiles,
    coChange: coNote,
    dataHolds: holdFlags.data,
    data,
  };
  if (opts.holdsOnly || opts.base) return value;
  cache.set(key, { at: now, value, blind: blindKey });
  if (cache.size > 50) cache.delete(cache.keys().next().value as string);
  return value;
}

const NO_HOLD: HeldCounts = { secrets: 0, hidden: 0, deps: 0, skipped: 0 };

/**
 * What nobody decided about and holds a merge: skipped tests, and (unless Settings → Safety turned
 * them off) secrets, hidden characters and lookalike packages, and (unless `dataHolds` is off) data at
 * risk in a migration or schema. `n` is all of them, `items` says where,
 * and `counts` says which kind, for `heldWords`. Never throws: no git, no hold.
 */
export async function mergeHold(cwd: string, run: typeof git = git): Promise<{ n: number; items: string[]; counts: HeldCounts }> {
  try {
    const h = await readHardChecks(cwd, { run, fresh: true, holdsOnly: true });
    const counts = heldCounts(h);
    return { n: heldTotal(counts), items: heldItems(h), counts };
  } catch {
    return { n: 0, items: [], counts: NO_HOLD };
  }
}

/** Tests. */
export function resetHardChecks(): void {
  cache.clear();
}
