/**
 * Collision radar (1.13), measured with git and nothing else: no model, no network. A workspace's
 * state (its commit plus everything uncommitted, new files too) becomes a throwaway commit made
 * through a temporary index, so its own index and files are never touched; `git merge-tree
 * --write-tree` then says whether two states would merge. `shared/radar.ts` reads the answers and
 * orders the merges; `server/radar-wire.ts` connects this to the daemon.
 *
 * The throwaway commits are unreachable (nothing points at them) and carry a fixed identity and date,
 * so the same files always give the same commit: nothing piles up, and the answers cache by commit.
 * Git removes them with its normal garbage collection.
 */
import { copyFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { inBatches } from "./batch";
import { run } from "./faro";
import { git } from "./git";
import { normPath } from "../shared/path";
import { isSecretPath, redactSecrets } from "../shared/redact";
import {
  MAX_PER_REPO,
  bothChanged,
  gitAtLeast,
  mergeOrder,
  numstatLines,
  pairFiles,
  pairKey,
  pairKind,
  parseMergeTree,
  pickPairs,
  recentFirst,
  trimDiff,
  type Conflict,
  type ConflictKind,
  type Merge,
  type Order,
} from "../shared/radar";
import type { RadarView } from "../shared/radar-contracts";

// ── Git, keeping the exit code ────────────────────────────────────────────────────────────────

type Out = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

/** Runs git and keeps the exit code: `merge-tree` answers 1 for "there are conflicts", which is not a failure. */
export async function gitx(cwd: string, args: string[], opts: { timeout?: number; env?: Record<string, string> } = {}): Promise<Out> {
  try {
    const { stdout, stderr } = await run("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
      cwd,
      maxBuffer: 8 * 1024 * 1024,
      timeout: opts.timeout ?? 10_000,
      windowsHide: true,
      ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
    });
    return { code: 0, stdout, stderr, timedOut: false };
  } catch (error) {
    const e = error as { code?: unknown; stdout?: unknown; stderr?: unknown; killed?: boolean };
    return { code: typeof e.code === "number" ? e.code : null, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? ""), timedOut: e.killed === true };
  }
}

/** True when this machine's git can do `merge-tree --write-tree` (2.38). */
export async function gitReady(): Promise<{ ok: boolean; version: string }> {
  const out = await gitx(tmpdir(), ["--version"], { timeout: 5000 });
  const version = out.stdout.trim();
  return { ok: out.code === 0 && gitAtLeast(version), version };
}

/** The repository a folder belongs to: the common git dir, the same for every worktree of one clone. Null outside a repo. */
export async function repoOf(dir: string): Promise<string | null> {
  if (!isAbsolute(dir)) return null;
  const out = await gitx(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 6000 });
  const line = out.code === 0 ? out.stdout.trim().split(/\r?\n/)[0] : "";
  return line ? normPath(line) : null;
}

/** The default branch's tip (origin/HEAD, origin/main, origin/master, main, master: the order the hard checks use). */
export async function defaultTip(dir: string): Promise<{ ref: string; sha: string } | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    const out = await gitx(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { timeout: 6000 });
    const sha = out.stdout.trim();
    if (out.code === 0 && /^[0-9a-f]{40,64}$/i.test(sha)) return { ref: ref === "origin/HEAD" ? "main" : ref.replace(/^origin\//, ""), sha };
  }
  return null;
}

// ── One workspace's state, as a commit ────────────────────────────────────────────────────────

export type Snap = { ok: true; sha: string; head: string; dirty: boolean; branch: string | null; at: number } | { ok: false; why: string; timedOut: boolean; at: number };

/** The same identity and date for every throwaway commit: equal files give an equal commit. */
export const FIXED = {
  GIT_AUTHOR_NAME: "faro-radar",
  GIT_AUTHOR_EMAIL: "radar@faro.invalid",
  GIT_COMMITTER_NAME: "faro-radar",
  GIT_COMMITTER_EMAIL: "radar@faro.invalid",
  GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
};

let sequence = 0;

/** Temporary indexes a crashed daemon left behind (a snapshot removes its own): the ones over ten minutes old. */
export async function sweepTemp(): Promise<void> {
  try {
    const old = Date.now() - 10 * 60_000;
    for (const name of await readdir(tmpdir())) {
      if (!/^faro-radar-\d+-.+\.idx(?:\.lock)?$/.test(name)) continue;
      const path = join(tmpdir(), name);
      if ((await stat(path)).mtimeMs < old) await rm(path, { force: true });
    }
  } catch {
    // Nothing to clean, or not ours to remove.
  }
}

/**
 * The folder's state as a commit, without touching its index or tree. The real index is copied (so
 * git already knows which files are unchanged and only hashes the ones that moved), `git add -A`
 * brings the copy up to the folder (new files too, .gitignore respected), `write-tree` and
 * `commit-tree` make the commit on top of HEAD. A clean folder is just HEAD. Slow or unreadable
 * folders (a huge tree with no .gitignore) are left out rather than waited for.
 */
export async function snapshot(dir: string, opts: { addTimeoutMs?: number } = {}): Promise<Snap> {
  const at = Date.now();
  const skip = (why: string, timedOut = false): Snap => ({ ok: false, why, timedOut, at });
  if (!isAbsolute(dir)) return skip("Not a folder.");
  // One call: where the index is, HEAD, HEAD's tree, and the branch's full name ("HEAD" when detached).
  const info = await gitx(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index", "HEAD", "HEAD^{tree}", "--symbolic-full-name", "HEAD"], { timeout: 8000 });
  if (info.code !== 0) return skip("No commit yet.");
  const [indexPath = "", head = "", headTree = "", ref = ""] = info.stdout.trim().split(/\r?\n/);
  if (!/^[0-9a-f]{40,64}$/i.test(head) || !/^[0-9a-f]{40,64}$/i.test(headTree)) return skip("No commit yet.");
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;

  const tmp = join(tmpdir(), `faro-radar-${process.pid}-${(sequence++).toString(36)}-${Date.now().toString(36)}.idx`);
  // Nothing the radar runs may start a background process or sign anything.
  const env = { GIT_INDEX_FILE: tmp, GIT_OPTIONAL_LOCKS: "0", ...FIXED };
  const quiet = ["-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false"];
  try {
    let seeded = false;
    try {
      await copyFile(indexPath, tmp);
      seeded = true;
    } catch {
      // No index yet, or it is busy for a moment: start from HEAD instead (slower: every file is read).
    }
    if (!seeded && (await gitx(dir, [...quiet, "read-tree", "HEAD"], { env, timeout: 15_000 })).code !== 0) return skip("Couldn't read the files.");
    const add = await gitx(dir, [...quiet, "add", "-A"], { env, timeout: opts.addTimeoutMs ?? 30_000 });
    if (add.code !== 0) return skip(add.timedOut ? "Too many changes to read quickly." : "Couldn't read the files.", add.timedOut);
    const written = await gitx(dir, [...quiet, "write-tree"], { env, timeout: 15_000 });
    const tree = written.stdout.trim();
    if (written.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(tree)) return skip("Couldn't read the files.");
    if (tree === headTree) return { ok: true, sha: head, head, dirty: false, branch, at };
    const made = await gitx(dir, [...quiet, "commit-tree", tree, "-p", head, "-m", "faro-radar"], { env, timeout: 15_000 });
    const sha = made.stdout.trim();
    if (made.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(sha)) return skip("Couldn't read the files.");
    return { ok: true, sha, head, dirty: true, branch, at };
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
    await rm(`${tmp}.lock`, { force: true }).catch(() => undefined);
  }
}

// ── Two states: do they merge? ────────────────────────────────────────────────────────────────

const LOCKS = [":(exclude)package-lock.json", ":(exclude)pnpm-lock.yaml", ":(exclude)yarn.lock", ":(exclude)bun.lock", ":(exclude)Cargo.lock"];

type PairResult =
  | { kind: "skip" }
  | { kind: "error" }
  | { kind: "ok"; base: string; merge: Merge; linesA: number; linesB: number };

/** Asks git whether `a` and `b` (commits in one repository) merge, and how big each side's change is. */
export async function compare(dir: string, a: string, b: string): Promise<PairResult> {
  const base = await gitx(dir, ["merge-base", a, b], { timeout: 12_000 });
  // 1 is "no common ancestor": two unrelated histories have nothing to merge.
  if (base.code === 1) return { kind: "skip" };
  const baseSha = base.stdout.trim().split(/\r?\n/)[0] ?? "";
  if (base.code !== 0 || !/^[0-9a-f]{40,64}$/i.test(baseSha)) return { kind: "error" };
  const trees = await gitx(dir, ["rev-parse", `${a}^{tree}`, `${b}^{tree}`, `${baseSha}^{tree}`], { timeout: 8000 });
  const [ta, tb, tbase] = trees.stdout.trim().split(/\r?\n/);
  if (trees.code !== 0 || !ta || !tb || !tbase) return { kind: "error" };
  if (!bothChanged({ base: tbase, a: ta, b: tb })) return { kind: "skip" };
  const merged = await gitx(dir, ["merge-tree", "--write-tree", "--name-only", "-z", a, b], { timeout: 30_000 });
  const merge = parseMergeTree(merged.stdout, merged.code);
  if (merge.error) return { kind: "error" };
  if (merge.clean) return { kind: "ok", base: baseSha, merge, linesA: 0, linesB: 0 };
  const lines = (sha: string) => git(dir, ["diff", "--numstat", baseSha, sha, "--", ".", ...LOCKS], { timeout: 15_000 }).then(numstatLines, () => 0);
  const [linesA, linesB] = await Promise.all([lines(a), lines(b)]);
  return { kind: "ok", base: baseSha, merge, linesA, linesB };
}

// ── The radar ─────────────────────────────────────────────────────────────────────────────────

/** A workspace, as the daemon lists it, with what the radar needs of its threads. */
export type WorkspaceIn = {
  id: string;
  dir: string;
  title: string;
  /** Epoch ms of its latest activity: the most recent ones are compared first. */
  activityAt: number;
  /** A thread is mid-turn here: its files may still change. */
  running: boolean;
  /** The thread you work with here: what a tap opens, and who gets the note. */
  lead: { id: string; title: string; /** Pair ids the daemon told this thread about, with when (kept on the thread, so a restart doesn't repeat itself). */ told?: Record<string, string> } | null;
};

export type Side = { key: string; workspaceId: string | null; main: boolean; title: string; branch: string | null; agentId: string | null; running: boolean; lines: number };

export type Collision = {
  id: string;
  repo: string;
  /** A folder of the repository, to run git in. */
  dir: string;
  base: string;
  a: Side;
  b: Side;
  aSha: string;
  bSha: string;
  conflicts: Conflict[];
  kind: ConflictKind | "mixed";
  since: number;
  order: Order;
};

/** Two sides that merge cleanly and both changed something: what "Check together" can build and check (server/together.ts). */
export type CleanPair = {
  id: string;
  repo: string;
  /** A workspace folder of the pair: the project's check is detected here, and the merge's copy is made from it. */
  dir: string;
  /** Each side's own folder (null for main): a side run alone gets its own dependency folders. */
  aDir: string | null;
  bDir: string | null;
  a: Side;
  b: Side;
  aSha: string;
  bSha: string;
  /** Epoch ms of each workspace side's latest activity (0 for main). */
  aAt: number;
  bAt: number;
};

export type RadarState = {
  at: number;
  needsGit: string | null;
  /** Branches that were compared with at least one other. */
  checked: number;
  collisions: Collision[];
  /** Pairs that merge cleanly (both changed something): what can be checked together. */
  cleans: CleanPair[];
  /** Collisions that appeared in this look (not in the one before). */
  appeared: string[];
  skipped: number;
  /** A thread is working somewhere: the five-minute tick looks again. */
  running: boolean;
};

type Part = { key: string; repo: string; sha: string | null; main: boolean; ws: WorkspaceIn | null; tip: string | null; snap: Snap | null };

const MAX_TOTAL = 40;
const PAIR_CACHE = 500;

export class Radar {
  private readonly now: () => number;
  private readonly ttlRunningMs: number;
  private readonly ttlIdleMs: number;
  private readonly addTimeoutMs: number;
  private readonly snaps = new Map<string, Snap>();
  private readonly backoff = new Map<string, number>();
  private readonly repos = new Map<string, { repo: string | null; at: number }>();
  private readonly tips = new Map<string, { tip: { ref: string; sha: string } | null; at: number }>();
  private readonly pairs = new Map<string, PairResult>();
  private readonly since = new Map<string, { at: number; a: string; b: string }>();
  private readonly tells = new Map<string, Set<string>>();
  private gitInfo: { ok: boolean; version: string; at: number } | null = null;
  private last: RadarState | null = null;
  private swept = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: { now?: () => number; ttlRunningMs?: number; ttlIdleMs?: number; addTimeoutMs?: number } = {}) {
    this.now = opts.now ?? Date.now;
    this.ttlRunningMs = opts.ttlRunningMs ?? 60_000;
    this.ttlIdleMs = opts.ttlIdleMs ?? 5 * 60_000;
    this.addTimeoutMs = opts.addTimeoutMs ?? 30_000;
  }

  /** The state of the latest look, or null before the first. */
  get state(): RadarState | null {
    return this.last;
  }

  private async ready(): Promise<{ ok: boolean; version: string }> {
    if (!this.gitInfo || this.now() - this.gitInfo.at > 10 * 60_000) this.gitInfo = { ...(await gitReady()), at: this.now() };
    return this.gitInfo;
  }

  private async repo(dir: string): Promise<string | null> {
    const key = normPath(dir);
    const hit = this.repos.get(key);
    if (hit && this.now() - hit.at < (hit.repo ? 10 * 60_000 : 2 * 60_000)) return hit.repo;
    const repo = await repoOf(dir);
    this.repos.set(key, { repo, at: this.now() });
    return repo;
  }

  /** The default branch's tip, asked for again after 30 s (or when a turn just ended somewhere): finding it takes up to five lookups. */
  private async tip(repo: string, dir: string, fresh: boolean, now: number): Promise<{ ref: string; sha: string } | null> {
    const hit = this.tips.get(repo);
    if (hit && !fresh && now - hit.at < 30_000) return hit.tip;
    const tip = await defaultTip(dir);
    this.tips.set(repo, { tip, at: now });
    return tip;
  }

  private async snap(ws: WorkspaceIn, fresh: boolean, now: number): Promise<Snap> {
    const key = normPath(ws.dir);
    const old = this.snaps.get(key);
    if (old && !fresh && now - old.at < (ws.running ? this.ttlRunningMs : this.ttlIdleMs)) return old;
    // A tree that was too big to read is not tried again for a while, unless something moved on its own.
    const until = this.backoff.get(key);
    if (old && !fresh && until && now < until) return old;
    const s = await snapshot(ws.dir, { addTimeoutMs: this.addTimeoutMs });
    this.snaps.set(key, s);
    if (!s.ok && s.timedOut) this.backoff.set(key, now + 15 * 60_000);
    else this.backoff.delete(key);
    return s;
  }

  private async pair(dir: string, a: string, b: string): Promise<PairResult> {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const hit = this.pairs.get(key);
    if (hit) {
      // The sides' sizes follow the order of the key: swap them back when asked the other way round.
      return hit.kind === "ok" && a > b ? { ...hit, linesA: hit.linesB, linesB: hit.linesA } : hit;
    }
    const result = await compare(dir, a < b ? a : b, a < b ? b : a);
    // An error is asked again next time; an answer is kept (the commits can't change).
    if (result.kind !== "error") {
      this.pairs.set(key, result);
      if (this.pairs.size > PAIR_CACHE) this.pairs.delete(this.pairs.keys().next().value as string);
    }
    return result.kind === "ok" && a > b ? { ...result, linesA: result.linesB, linesB: result.linesA } : result;
  }

  /**
   * Looks at every workspace: its state as a commit, then each pair of the same repository (and the
   * default branch) that both changed something. One look at a time; a second asked meanwhile waits for it.
   * `fresh`: workspaces to read again now, whatever the cache says (a turn just ended there).
   */
  check(input: readonly WorkspaceIn[], opts: { fresh?: ReadonlySet<string> } = {}): Promise<RadarState> {
    const job = this.chain.then(() => this.look(input, opts.fresh ?? new Set()));
    this.chain = job.catch(() => undefined);
    return job;
  }

  private async look(input: readonly WorkspaceIn[], fresh: ReadonlySet<string>): Promise<RadarState> {
    const now = this.now();
    const ready = await this.ready();
    if (!ready.ok) {
      return (this.last = { at: now, needsGit: "Collision radar needs git 2.38 or newer.", checked: 0, collisions: [], cleans: [], appeared: [], skipped: 0, running: false });
    }
    const running = input.some((w) => w.running);
    if (!this.swept) {
      this.swept = true;
      void sweepTemp();
    }

    // Which repository each workspace belongs to; the most recent few of each, and no more than 40 in all.
    const placed = (await inBatches(input.map((ws) => async () => ({ ws, repo: await this.repo(ws.dir) })), 4)).filter((p): p is { ws: WorkspaceIn; repo: string } => !!p.repo);
    const byRepo = new Map<string, WorkspaceIn[]>();
    for (const p of placed) byRepo.set(p.repo, [...(byRepo.get(p.repo) ?? []), p.ws]);
    const chosen = recentFirst([...byRepo.values()].flatMap((list) => recentFirst(list, MAX_PER_REPO)), MAX_TOTAL);
    const repoOfWs = new Map(placed.map((p) => [p.ws.id, p.repo]));

    const parts: Part[] = chosen.map((ws) => ({ key: ws.id, repo: repoOfWs.get(ws.id)!, sha: null, main: false, ws, tip: null, snap: null }));
    await inBatches(
      parts.map((p) => async () => {
        p.snap = await this.snap(p.ws!, fresh.has(p.ws!.id), now);
        p.sha = p.snap.ok ? p.snap.sha : null;
      }),
      3,
    );
    // The default branch of each repository is a side too: never asked to move, but it can move under you.
    const repos = [...new Set(parts.map((p) => p.repo))];
    for (const repo of repos) {
      const dir = parts.find((p) => p.repo === repo)!.ws!.dir;
      const tip = await this.tip(repo, dir, fresh.size > 0, now);
      if (tip) parts.push({ key: `main:${repo}`, repo, sha: tip.sha, main: true, ws: null, tip: tip.ref, snap: null });
    }

    // What is no longer listed (archived, or beyond the cap) is forgotten.
    const dirs = new Set(chosen.map((w) => normPath(w.dir)));
    for (const key of this.snaps.keys()) if (!dirs.has(key)) this.snaps.delete(key);
    for (const key of this.backoff.keys()) if (!dirs.has(key)) this.backoff.delete(key);
    const known = new Set(parts.map((p) => p.key));
    const decided = new Set<string>();
    const collisions: Collision[] = [];
    const cleans: CleanPair[] = [];
    const appeared: string[] = [];
    const evaluated = new Set<string>();
    const sideOf = (p: Part, lines: number): Side => ({
      key: p.key,
      workspaceId: p.main ? null : p.ws!.id,
      main: p.main,
      title: p.main ? "main" : p.ws!.lead?.title || p.ws!.title || (p.snap?.ok ? p.snap.branch : null) || "Untitled",
      branch: p.main ? p.tip : p.snap?.ok ? p.snap.branch : null,
      agentId: p.main ? null : (p.ws!.lead?.id ?? null),
      running: p.main ? false : p.ws!.running,
      lines,
    });
    const todo = pickPairs(parts);
    const results = await inBatches(
      todo.map(([a, b]) => async () => {
        // Main is always the second side ("Add cache ↔ main"); two workspaces keep one order whatever the listing says.
        const [x, y] = a.main ? [b, a] : b.main ? [a, b] : a.key < b.key ? [a, b] : [b, a];
        const dir = (x.ws ?? y.ws)!.dir;
        return { x, y, dir, result: await this.pair(dir, x.sha!, y.sha!) };
      }),
      3,
    );
    for (const { x, y, dir, result } of results) {
      const id = pairKey(x.key, y.key);
      if (result.kind === "error") continue;
      decided.add(id);
      if (result.kind === "skip") {
        this.since.delete(id);
        continue;
      }
      evaluated.add(x.key);
      evaluated.add(y.key);
      if (result.merge.clean) {
        this.since.delete(id);
        cleans.push({ id, repo: x.repo, dir, aDir: x.ws?.dir ?? null, bDir: y.ws?.dir ?? null, a: sideOf(x, 0), b: sideOf(y, 0), aSha: x.sha!, bSha: y.sha!, aAt: x.ws?.activityAt ?? 0, bAt: y.ws?.activityAt ?? 0 });
        continue;
      }
      let first = this.since.get(id);
      if (!first) {
        first = { at: now, a: x.key, b: y.key };
        this.since.set(id, first);
        appeared.push(id);
      }
      const a = sideOf(x, result.linesA);
      const b = sideOf(y, result.linesB);
      const files = pairFiles(result.merge.conflicts);
      collisions.push({
        id,
        repo: x.repo,
        dir,
        base: result.base,
        a,
        b,
        aSha: x.sha!,
        bSha: y.sha!,
        conflicts: files,
        kind: pairKind(result.merge.conflicts),
        since: first.at,
        order: mergeOrder(a, b),
      });
    }

    // A pair that isn't there any more (merged, or a workspace archived) forgets its time and what it was told.
    for (const [id, first] of this.since) {
      if (decided.has(id)) continue;
      if (!known.has(first.a) || !known.has(first.b)) this.since.delete(id);
    }
    const live = new Set(collisions.map((c) => c.id));
    for (const id of this.tells.keys()) if (!live.has(id)) this.tells.delete(id);

    collisions.sort((p, q) => q.since - p.since || p.id.localeCompare(q.id));
    cleans.sort((p, q) => Math.max(q.aAt, q.bAt) - Math.max(p.aAt, p.bAt) || p.id.localeCompare(q.id));
    return (this.last = {
      at: this.now(),
      needsGit: null,
      checked: evaluated.size,
      collisions,
      cleans,
      appeared,
      skipped: parts.filter((p) => !p.main && p.snap && !p.snap.ok && p.snap.timedOut).length,
      running,
    });
  }

  /** What `side` changed in the clashing files since the two forked, trimmed and with secrets masked: what the other agent is told. */
  async diffOf(c: Collision, side: "a" | "b"): Promise<string> {
    const sha = side === "a" ? c.aSha : c.bSha;
    const shown = c.conflicts.filter((f) => !isSecretPath(f.path)).slice(0, 10);
    const hidden = c.conflicts.length - shown.length;
    const raw = shown.length
      ? await git(c.dir, ["--literal-pathspecs", "diff", "--no-color", "--unified=3", c.base, sha, "--", ...shown.map((f) => f.path)], { timeout: 20_000 }).catch(() => "")
      : "";
    const text = trimDiff(raw);
    const note = hidden > 0 ? `# ${hidden} ${hidden === 1 ? "file is" : "files are"} not shown: ${hidden === 1 ? "it looks" : "they look"} like secrets.` : "";
    return redactSecrets([text, note].filter(Boolean).join("\n"));
  }

  /** Both sides were told about these files. The note stands while the pair keeps colliding; a new clashing file makes it fresh again. */
  markTold(id: string, paths: readonly string[]): void {
    this.tells.set(id, new Set([...(this.tells.get(id) ?? []), ...paths]));
  }

  isTold(c: Collision): boolean {
    const told = this.tells.get(c.id);
    return !!told && c.conflicts.every((f) => told.has(f.path));
  }

  /** Forgets a workspace's snapshot (it was archived). */
  forget(dir: string): void {
    this.snaps.delete(normPath(dir));
    this.backoff.delete(normPath(dir));
  }
}

/** A side as the wire carries it: its title and branch masked. */
export const wireSide = (x: Side) => ({ ...x, title: redactSecrets(x.title).slice(0, 120), branch: x.branch ? redactSecrets(x.branch).slice(0, 120) : null });

/**
 * The state as the wire carries it: titles and branches masked, the files capped, times as ISO.
 * `together`: the clean pairs with what "Check together" found for them (server/together.ts builds them).
 */
export function viewOf(radar: Radar, enabled: boolean, computing: boolean, together: RadarView["together"] = []): RadarView {
  const s = radar.state;
  if (!enabled) return { enabled: false, needsGit: null, checked: 0, collisions: [], at: null, computing: false, skipped: 0, together: [] };
  if (!s) return { enabled: true, needsGit: null, checked: 0, collisions: [], at: null, computing, skipped: 0, together: [] };
  const side = wireSide;
  return {
    enabled: true,
    needsGit: s.needsGit,
    checked: s.checked,
    together,
    collisions: s.collisions.slice(0, 60).map((c) => ({
      id: c.id,
      a: side(c.a),
      b: side(c.b),
      files: c.conflicts.slice(0, 40),
      total: c.conflicts.length,
      kind: c.kind,
      since: new Date(c.since).toISOString(),
      first: c.order.first,
      why: c.order.why,
      told: radar.isTold(c),
    })),
    at: new Date(s.at).toISOString(),
    computing,
    skipped: s.skipped,
  };
}
