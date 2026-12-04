/**
 * Callers not updated (Faro 1.15 C), read with git and nothing else: no model, no network. The branch's
 * diff is read the way the hard checks read it (`branchDiffs`); `shared/ripple.ts` finds the public
 * functions whose shape changed; one `git grep` by name per function (12 at most) finds where the old
 * shape is still used. The answer is kept per base and per state of the folder (the commit, the branches
 * the base is taken from, and the size and time of every file git says changed), so a Changes tab that polls
 * doesn't search again until something changes.
 */
import { createHash } from "node:crypto";
import { lstat, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { git, parseStatus } from "./git";
import { branchDiffs } from "./hardchecks";
import { repoTop } from "./lab";
import { normPath } from "../shared/path";
import { relPath } from "../shared/hardchecks";
import { MAX_SYMBOLS, addedLines, changedSymbols, parseGrep, searchSpec, staleUses, wantsText, type FileText, type Hit, type RippleSymbol, type RippleView } from "../shared/ripple";
import type { FileDiff } from "../shared/hardchecks";

/** Files read whole, so a signature over several lines is seen as it is: the most files, and the largest. */
const MAX_TEXT_FILES = 80;
const MAX_TEXT_BYTES = 400 * 1024;
const GREP_TIMEOUT_MS = 8_000;
/** Searching stops here: what wasn't reached is reported as not searched. */
const BUDGET_MS = 30_000;
/** Most hits kept from one file: a name that is everywhere in one file is still one file. */
const PER_FILE = 60;
/** NUL, written as an escape so this file stays text. */
const NUL = "\u0000";

const CACHE_MAX = 30;
const cache = new Map<string, Promise<RippleView>>();
const running = new Map<string, Promise<RippleView>>();

const none = (now: number): RippleView => ({ symbols: [], more: 0, at: new Date(now).toISOString() });

/** Runs `job` over `items`, at most `n` at once. */
async function pool<T>(items: readonly T[], n: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await job(items[next++]!);
    }),
  );
}

/** The changed files whose definitions can be read whole, before (from git) and after (from the folder). Files that can't be read are left out: they are read from their changed lines instead. */
async function readTexts(top: string, target: string | null, files: readonly FileDiff[], run: typeof git): Promise<Map<string, FileText>> {
  const out = new Map<string, FileText>();
  const want = files.filter(wantsText).slice(0, MAX_TEXT_FILES);
  await pool(want, 6, async (f) => {
    try {
      let before: string | null = null;
      if (f.status !== "A") {
        if (!target) return;
        before = await run(top, ["show", `${target}:${f.from ?? f.path}`], { timeout: 8_000 });
        if (before.length > MAX_TEXT_BYTES || before.includes(NUL)) return;
      }
      let after: string | null = null;
      if (f.status !== "D") {
        const full = join(top, f.path);
        // lstat: a symlink is a path in the repository, not permission to read what it points at.
        const info = await lstat(full);
        if (!info.isFile() || info.size > MAX_TEXT_BYTES) return;
        after = await readFile(full, "utf8");
        if (after.includes(NUL)) return;
      }
      out.set(f.path, { before, after });
    } catch {
      // Unreadable (a path git doesn't know here, a file that went away): read from the diff.
    }
  });
  return out;
}

/** Every line of a tracked file of the symbol's language that has the name as a whole word. Null when git couldn't say. */
async function grep(top: string, name: string, spec: readonly string[], run: typeof git): Promise<Hit[] | null> {
  const base = ["grep", "-n", "-z", "-w", "-F", "-I"];
  const tail = ["-e", name, "--", ...spec];
  const ask = (extra: string[]) => run(top, [...base, ...extra, ...tail], { timeout: GREP_TIMEOUT_MS });
  try {
    try {
      return parseGrep(await ask(["-m", String(PER_FILE)]));
    } catch (error) {
      // A git too old to know `-m` says so with 129: ask again without it.
      if ((error as { code?: unknown }).code === 129) return parseGrep(await ask([]));
      throw error;
    }
  } catch (error) {
    // No line matched: git grep exits with 1.
    return (error as { code?: unknown }).code === 1 ? [] : null;
  }
}

/**
 * A fingerprint of the folder's state: the commit, the branches the base is taken from (`baseRef` looks at
 * these), and what git lists as changed, each with its size and time. Cheap (git's own stat cache answers)
 * and it changes whenever a changed file is written to. Null when git can't say. A file edited inside an
 * untracked folder, which git lists as one line, isn't seen.
 */
async function fingerprint(cwd: string, run: typeof git): Promise<string | null> {
  const [at, head, refs, status] = await Promise.all([
    repoTop(cwd).catch(() => null),
    run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => ""),
    run(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]).catch(() => ""),
    run(cwd, ["status", "--porcelain=v1", "-z", "-unormal"], { timeout: 10_000 }).catch(() => null),
  ]);
  if (!at || status === null) return null;
  const hash = createHash("sha1").update(`${head}${NUL}${refs}${NUL}`);
  const prefix = at.prefix ? `${at.prefix}/` : "";
  // `git status` from a subfolder still lists the whole repository with root-relative paths:
  // changes outside this folder say nothing about this folder's ripple.
  const entries = parseStatus(status)
    .entries.filter((e) => !prefix || e.path === at.prefix || e.path.startsWith(prefix))
    .slice(0, 400);
  // Stat in batches instead of one await after another: a change list of 400 files is common.
  const infos = new Array<Awaited<ReturnType<typeof stat>> | null>(entries.length);
  await pool(
    entries.map((e, i) => ({ e, i })),
    32,
    async ({ e, i }) => {
      infos[i] = await stat(join(at.top, e.path)).catch(() => null);
    },
  );
  entries.forEach((e, i) => {
    const info = infos[i];
    hash.update(`${e.code}${NUL}${e.path}${NUL}${info ? `${info.size}:${info.mtimeMs}` : "gone"}\n`);
  });
  return hash.digest("hex");
}

async function compute(cwd: string, run: typeof git, now: number): Promise<RippleView> {
  const diffs = await branchDiffs(cwd, run);
  if (!diffs.files.length) return none(now);
  const at = await repoTop(cwd).catch(() => null);
  const top = at?.top ?? cwd;
  const target = diffs.base ?? (await run(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null));
  const texts = await readTexts(top, target, diffs.files, run);
  const found = changedSymbols(diffs.files, texts);
  const symbols = found.slice(0, MAX_SYMBOLS);
  const touched = addedLines(diffs.files);
  const deadline = Date.now() + BUDGET_MS;
  // One search per name: two functions with the same name are looked for once.
  const searches = new Map<string, Promise<Hit[] | null>>();
  const search = (s: RippleSymbol): Promise<Hit[] | null> => {
    const key = `${s.lang}${NUL}${s.name}`;
    let hit = searches.get(key);
    if (!hit) {
      hit = Date.now() > deadline ? Promise.resolve(null) : grep(top, s.name, searchSpec(s.lang), run);
      searches.set(key, hit);
    }
    return hit;
  };
  const views: RippleView["symbols"] = new Array(symbols.length);
  await pool(symbols.map((s, i) => ({ s, i })), 3, async ({ s, i }) => {
    const hits = await search(s);
    views[i] = { name: s.name, owner: s.owner, path: s.path, how: s.how, uses: hits ? staleUses(s, hits, touched) : null };
  });
  return { symbols: views, more: Math.max(0, found.length - symbols.length), at: new Date(now).toISOString() };
}

/**
 * The public functions this branch changed the shape of, and where their old shape is still used. Never
 * throws: a folder that isn't a repository, or a git that fails, has no symbols. `paths` (relative to the
 * project) keeps the symbols defined in those files. Kept per base and per state of the folder; `fresh` reads again.
 */
export async function readRipple(cwd: string, opts: { run?: typeof git; paths?: readonly string[]; fresh?: boolean; now?: number } = {}): Promise<RippleView> {
  const run = opts.run ?? git;
  const now = opts.now ?? Date.now();
  if (!isAbsolute(cwd)) return none(now);
  let view: RippleView;
  try {
    const state = opts.fresh ? null : await fingerprint(cwd, run);
    const key = state ? `${normPath(cwd)}${NUL}${state}` : null;
    let pending = key ? cache.get(key) : undefined;
    if (key && pending) {
      // Most recently used goes last.
      cache.delete(key);
      cache.set(key, pending);
    } else {
      // Asks that arrive while one is being read share it.
      const same = `${normPath(cwd)}${NUL}${key ?? "fresh"}`;
      pending = running.get(same);
      if (!pending) {
        pending = compute(cwd, run, now).finally(() => running.delete(same));
        running.set(same, pending);
        if (key) {
          cache.set(key, pending);
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
          // A failure isn't worth remembering.
          pending.catch(() => cache.delete(key));
        }
      }
    }
    view = await pending;
  } catch {
    return none(now);
  }
  if (!opts.paths?.length) return view;
  const want = new Set(opts.paths.map((p) => relPath(p.trim(), cwd).replace(/^\.\//, "")));
  return { ...view, symbols: view.symbols.filter((s) => want.has(s.path)) };
}

/** Tests. */
export function resetRipple(): void {
  cache.clear();
  running.clear();
}
