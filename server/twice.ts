/**
 * "Written twice" (Faro 1.18 B), read with git and nothing else: no model, no network, nothing sent. The code that
 * existed before is every tracked source file at the commit the branch forked from, read with `git ls-tree` and a few
 * `git cat-file --batch` calls (never one call a file), tokenized and fingerprinted by `shared/twice.ts` into an index
 * kept in memory for that commit (the last three). The new code is the lines the branch adds: since it forked, what isn't
 * committed, and files git doesn't track yet. Each run of added lines that holds six meaningful lines is looked up in
 * the index, and in the other new runs of the branch. A match whose old lines this branch deleted is a move or an edit,
 * and isn't reported.
 *
 * The index is built in chunks that give the daemon back between them, in at most 20 seconds, and holds at most 15,000
 * files and 25 MB of source; when either runs out the view says so (`partial`, `capped`). The answer is kept per commit
 * and per state of the changed files, so a Changes tab that polls doesn't read again until something changes.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { git, gitCommonDir, HotTree, parseStatus } from "./git";
import { baseRef } from "./hardchecks";
import { repoTop } from "./lab";
import { fixDepsOf } from "./review-wire";
import { twiceTool, type TwiceToolWire } from "./twice-tool";
import { normPath } from "../shared/path";
import { isSecretPath, redactSecrets } from "../shared/redact";
import { twiceRead, twiceTell } from "../shared/twice-contracts";
import {
  Corpus,
  MAX_CORPUS_BYTES,
  MAX_FILES,
  MAX_FILE_BYTES,
  TOP,
  blocksOf,
  dialectOf,
  emptyView,
  guessDialect,
  hasLongLines,
  lineNow,
  looksGenerated,
  matchQuery,
  parseBranchDiff,
  queryOf,
  rank,
  removedIn,
  signatureOf,
  skipPath,
  sliceLines,
  snippetOf,
  streamOf,
  tellText,
  twiceShipText,
  type Block,
  type FileChange,
  type Place,
  type Query,
  type Region,
  type Similar,
  type TwiceMatch,
  type TwiceView,
} from "../shared/twice";
import type { FaroValues } from "../shared/contracts";

/** NUL, written as an escape so this file stays text. */
const NUL = "\u0000";
const CORPUS_BUDGET_MS = 20_000;
const MATCH_BUDGET_MS = 15_000;
const BATCH_BYTES = 2 * 1024 * 1024;
const BATCH_FILES = 400;
const SLICE_MS = 25;
const MAX_BLOCKS = 400;
const MAX_NEW_FILES = 300;
const MAX_BUFFER = 64 * 1024 * 1024;
/** How many file stats run at once when fingerprinting a branch: enough to hide the latency, not the whole list. */
const STAT_BATCH = 32;
const CORPUS_KEEP = 3;
const VIEW_KEEP = 20;
const TOLD_META = "faro.twice.told";

const slash = (p: string): string => p.replace(/\\/g, "/");
const yieldNow = (): Promise<void> => new Promise((done) => setImmediate(done));

/** The real path of each repository top, so a symlinked checkout (`/tmp` on macOS) compares equal. */
const realRoots = new Map<string, string>();

async function realRootOf(top: string): Promise<string | null> {
  const key = normPath(top);
  const hit = realRoots.get(key);
  if (hit !== undefined) return hit;
  const real = await realpath(top).catch(() => null);
  if (!real) return null;
  realRoots.set(key, real);
  while (realRoots.size > 8) realRoots.delete(realRoots.keys().next().value as string);
  return real;
}

/** Whether `path` is `top` or inside it. `normPath` folds Windows' drive case and backslashes. */
function inside(top: string, path: string): boolean {
  const root = normPath(top);
  const p = normPath(path);
  return p === root || p.startsWith(`${root}/`);
}

/** The real path of `path` when it is inside `top`, else null: a symlinked folder can't lead the read out. */
async function realInside(top: string, path: string): Promise<string | null> {
  const root = await realRootOf(top);
  if (!root) return null;
  const real = await realpath(path).catch(() => null);
  return real && inside(root, real) ? real : null;
}

// ── Git, for the calls that need more than `git()` gives ───────────────────────────────────────

/** Runs git and returns its whole output, for the few calls with a lot to say or a list to read from stdin. Never a shell. */
function gitRaw(cwd: string, args: string[], input: string | null, timeout: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      child.kill();
      fail(new Error("git took too long"));
    }, timeout);
    (timer as { unref?: () => void }).unref?.();
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > MAX_BUFFER) {
        over = true;
        child.kill();
        clearTimeout(timer);
        fail(new Error("git said too much"));
        return;
      }
      chunks.push(b);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (over) return;
      if (code === 0) done(Buffer.concat(chunks, size));
      else fail(new Error(`git exited ${code}`));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });
}

// ── The code that was there before ─────────────────────────────────────────────────────────────

type Built = { corpus: Corpus; files: number; bytes: number; capped: boolean; partial: boolean; ms: number };
type Entry = { path: string; size: number; sha: string };

/** The source files of a commit worth reading, in the tree's order, up to the caps. */
async function listFiles(top: string, sha: string): Promise<{ entries: Entry[]; capped: boolean }> {
  const text = (await gitRaw(top, ["ls-tree", "-r", "-l", "-z", "--full-tree", sha], null, 30_000)).toString("utf8");
  const entries: Entry[] = [];
  let bytes = 0;
  let capped = false;
  for (const record of text.split(NUL)) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const meta = record.slice(0, tab).trim().split(/\s+/);
    const path = record.slice(tab + 1);
    // A blob that isn't a link; a submodule is a commit.
    if (meta[1] !== "blob" || meta[0] === "120000") continue;
    const size = Number(meta[3]);
    if (!(size >= 200 && size <= MAX_FILE_BYTES)) continue;
    if (!dialectOf(path) || skipPath(path) || isSecretPath(path)) continue;
    if (entries.length >= MAX_FILES || bytes + size > MAX_CORPUS_BYTES) {
      capped = true;
      break;
    }
    entries.push({ path, size, sha: meta[2]! });
    bytes += size;
  }
  return { entries, capped };
}

/** The text of blobs, in the order asked, with null for one that is missing or binary. One git call for the lot. */
async function readBlobs(top: string, shas: readonly string[]): Promise<Array<string | null>> {
  const buf = await gitRaw(top, ["cat-file", "--batch"], `${shas.join("\n")}\n`, 30_000);
  const out: Array<string | null> = [];
  let p = 0;
  for (let k = 0; k < shas.length; k++) {
    const nl = buf.indexOf(10, p);
    if (nl < 0) {
      out.push(null);
      continue;
    }
    const head = buf.toString("latin1", p, nl).split(" ");
    if (head.length < 3 || head[1] !== "blob") {
      out.push(null);
      p = nl + 1;
      continue;
    }
    const start = nl + 1;
    const end = start + Number(head[2]);
    p = end + 1;
    out.push(buf.subarray(start, Math.min(end, start + 8000)).includes(0) ? null : buf.toString("utf8", start, end));
  }
  return out;
}

async function buildCorpus(top: string, sha: string, budgetMs: number): Promise<Built> {
  const started = Date.now();
  const { entries, capped } = await listFiles(top, sha);
  const corpus = new Corpus();
  let files = 0;
  let bytes = 0;
  let partial = false;
  let slice = Date.now();
  for (let i = 0; i < entries.length; ) {
    if (Date.now() - started > budgetMs) {
      partial = true;
      break;
    }
    const batch: Entry[] = [];
    let size = 0;
    while (i < entries.length && batch.length < BATCH_FILES && size < BATCH_BYTES) {
      batch.push(entries[i]!);
      size += entries[i]!.size;
      i++;
    }
    const blobs = await readBlobs(top, batch.map((e) => e.sha));
    for (let k = 0; k < batch.length; k++) {
      const text = blobs[k];
      if (text == null || looksGenerated(text) || hasLongLines(text)) continue;
      if (corpus.add(batch[k]!.path, text)) {
        files++;
        bytes += text.length;
      }
      if (Date.now() - slice > SLICE_MS) {
        await yieldNow();
        slice = Date.now();
      }
    }
  }
  corpus.seal();
  return { corpus, files, bytes, capped, partial, ms: Date.now() - started };
}

const corpora = new Map<string, { promise: Promise<Built>; built: Built | null }>();

/**
 * The index for a commit: kept, or being built (asks that arrive meanwhile share it), or started now. 1.27: keyed
 * `${commonDir}@${sha}`: a commit's files are the same wherever it is checked out, so the main checkout and every
 * linked worktree of one repository share ONE immutable base index; each worktree's own changes are only its view's
 * small per-branch corpus, built per look and never kept in the index.
 */
function corpusFor(top: string, sha: string, common: string, fresh = false): { key: string; promise: Promise<Built>; built: Built | null } {
  const key = `${common}@${sha}`;
  let hit = corpora.get(key);
  // The old code at a commit never changes: only one that ran out of time is read again, when asked to.
  if (hit && fresh && hit.built?.partial) hit = undefined;
  if (hit) {
    // Most recently used goes last.
    corpora.delete(key);
    corpora.set(key, hit);
    return { key, ...hit };
  }
  const entry: { promise: Promise<Built>; built: Built | null } = { promise: buildCorpus(top, sha, CORPUS_BUDGET_MS), built: null };
  corpora.set(key, entry);
  entry.promise.then(
    (b) => {
      entry.built = b;
    },
    () => {
      // A failure isn't worth remembering.
      if (corpora.get(key) === entry) corpora.delete(key);
    },
  );
  while (corpora.size > CORPUS_KEEP) corpora.delete(corpora.keys().next().value as string);
  return { key, ...entry };
}

/** The repository's shared git folder, or "" when it can't be read (the commit alone is then the key, as before 1.27). */
async function commonOf(top: string): Promise<string> {
  return (await gitCommonDir(top).catch(() => null)) ?? "";
}

/** 1.27: how many base indexes are kept and the bytes their typed arrays hold (the swarm bench). */
export function twiceCorpusStats(): { corpora: number; bytes: number } {
  let bytes = 0;
  for (const e of corpora.values()) bytes += e.built?.corpus.bytes ?? 0;
  return { corpora: corpora.size, bytes };
}

// ── The code that is new ───────────────────────────────────────────────────────────────────────

type News = {
  blocks: Block[];
  /** The text of the files the blocks are in, for the snippets. */
  texts: Map<string, string>;
  changes: FileChange[];
  partial: boolean;
};

/** A source file as it is on disk, or null when it is too big, binary, generated, minified, a link or gone. */
async function readSource(top: string, path: string): Promise<string | null> {
  try {
    const full = join(top, path);
    // lstat: the file itself must be one, not a link that points somewhere else.
    const info = await lstat(full);
    if (!info.isFile() || info.size > MAX_FILE_BYTES || info.size < 120) return null;
    // A regular file under a symlinked folder is still outside the repository: its folder must be
    // inside too, or a repository with a link could make Faro read a file anywhere on this computer.
    if (!(await realInside(top, dirname(full)))) return null;
    const text = await readFile(full, "utf8");
    if (text.includes(NUL) || looksGenerated(text) || hasLongLines(text)) return null;
    return text;
  } catch {
    return null;
  }
}

/** What the branch changed since `target`, and what git doesn't track yet. */
async function readChanges(top: string, target: string): Promise<{ changes: FileChange[]; fresh: string[]; failed: boolean }> {
  let failed = false;
  const diff = await gitRaw(top, ["diff", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "--unified=0", "-M", target, "--", "."], null, 30_000).then(
    (b) => b.toString("utf8"),
    () => {
      // A branch with more change than this reads in the time (or the memory) it has: said, not hidden.
      failed = true;
      return "";
    },
  );
  const others = await git(top, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: 10_000 }).catch(() => {
    failed = true;
    return "";
  });
  return { changes: parseBranchDiff(diff), fresh: others.split(NUL).filter(Boolean).map(slash), failed };
}

const wanted = (path: string): boolean => !!dialectOf(path) && !skipPath(path) && !isSecretPath(path);

/** Every run of added lines that holds enough to matter, as blocks to look up. */
async function readNews(top: string, target: string, minLines?: number): Promise<News> {
  const { changes, fresh, failed } = await readChanges(top, target);
  const blocks: Block[] = [];
  const texts = new Map<string, string>();
  let partial = failed;
  const files: Array<{ path: string; added: Array<[number, number]> | null }> = [];
  const seen = new Set<string>();
  for (const c of changes) {
    if (c.status === "D" || !wanted(c.path) || seen.has(c.path)) continue;
    seen.add(c.path);
    const added = c.hunks.filter((h) => h.newCount > 0).map((h): [number, number] => [h.newStart, h.newStart + h.newCount - 1]);
    if (added.length) files.push({ path: c.path, added });
  }
  for (const path of fresh) if (wanted(path) && !seen.has(path)) files.push({ path, added: null });
  if (files.length > MAX_NEW_FILES) partial = true;
  let slice = Date.now();
  for (const f of files.slice(0, MAX_NEW_FILES)) {
    const text = await readSource(top, f.path);
    const d = dialectOf(f.path);
    if (text == null || !d) continue;
    const stream = streamOf(text, d);
    const added = f.added ?? [[1, text.split("\n").length] as [number, number]];
    const found = blocksOf(f.path, stream, added, minLines);
    if (!found.length) continue;
    if (blocks.length + found.length > MAX_BLOCKS) {
      partial = true;
      break;
    }
    blocks.push(...found);
    texts.set(f.path, text);
    if (Date.now() - slice > SLICE_MS) {
      await yieldNow();
      slice = Date.now();
    }
  }
  return { blocks, texts, changes, partial };
}

// ── Putting it together ────────────────────────────────────────────────────────────────────────

/** What a change did to each file that existed before, by the name it had before. */
function byOldName(changes: readonly FileChange[]): Map<string, FileChange> {
  const out = new Map<string, FileChange>();
  for (const c of changes) {
    if (c.status === "A") continue;
    out.set(c.from ?? c.path, c);
  }
  return out;
}

const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 <= b1 && b0 <= a1;
const idOf = (...parts: Array<string | number>): string => createHash("sha1").update(parts.join(NUL)).digest("hex").slice(0, 12);

/**
 * Whether a place in the old code is one this branch moved or rewrote, or one that is the very place being compared:
 * half of its lines gone, or its file gone. The old code is then not a second copy of anything.
 */
function dropper(corpus: Corpus, olds: Map<string, FileChange>, b: Block | null): (r: Region) => boolean {
  return (r) => {
    const f = corpus.files[r.file]!;
    const change = olds.get(f.path);
    const a = corpus.lineAt(r.file, r.cs);
    const z = corpus.lineAt(r.file, r.ce - 1);
    if (change && removedIn(change, a, z) * 2 >= z - a + 1) return true;
    if (b) {
      // In the files as they are now, the old stretch can't lie on the new one.
      const s = b.query.stream;
      if ((change?.path ?? f.path) === b.path && overlaps(lineNow(change, a), lineNow(change, z), s.line[r.qs]!, s.line[r.qe - 1]!)) return true;
    }
    return false;
  };
}

type Found = { block: Block; region: Region; where: "repo" | "branch"; other: Block | null };

function placeOf(b: Block, r: Region): { path: string; start: number; end: number } {
  const s = b.query.stream;
  return { path: b.path, start: s.line[r.qs]!, end: s.line[r.qe - 1]! };
}

/** The first lines of a stretch of the old code, as the commit had them. */
async function oldLines(top: string, target: string, path: string, start: number, end: number, max: number, cache: Map<string, string[] | null>): Promise<string[]> {
  let lines = cache.get(path);
  if (lines === undefined) {
    lines = await git(top, ["show", `${target}:${path}`], { timeout: 6_000 }).then((t) => t.split(/\r?\n/), () => null);
    cache.set(path, lines);
  }
  return lines ? snippetOf(lines, start, end, max).map(redactSecrets) : [];
}

const linesOf = (text: string | undefined): string[] => (text ?? "").split(/\r?\n/);

async function compute(top: string, target: string, opts: { wait: boolean; fresh: boolean }, now: number): Promise<TwiceView> {
  const at = new Date(now).toISOString();
  const base = target.slice(0, 12);
  const news = await readNews(top, target);
  if (!news.blocks.length) return { ...emptyView(at), base, partial: news.partial };
  const entry = corpusFor(top, target, await commonOf(top), opts.fresh);
  if (!opts.wait && !entry.built) {
    // The first look at a commit takes a while: it goes on in the background and the card asks again soon.
    entry.promise.catch(() => undefined);
    return { ...emptyView(at, false), base };
  }
  const built = await entry.promise;
  const corpus = built.corpus;
  const olds = byOldName(news.changes);
  const started = Date.now();
  let partial = built.partial || news.partial;
  const found: Found[] = [];

  // Against the code that was already here.
  let slice = Date.now();
  for (const block of news.blocks) {
    if (Date.now() - started > MATCH_BUDGET_MS) {
      partial = true;
      break;
    }
    for (const region of matchQuery(corpus, block.query, { max: 4, drop: dropper(corpus, olds, block) })) found.push({ block, region, where: "repo", other: null });
    if (Date.now() - slice > SLICE_MS) {
      await yieldNow();
      slice = Date.now();
    }
  }

  // Against each other: code the branch writes twice.
  const mini = new Corpus();
  const index = news.blocks.map((b) => mini.addStream(b.path, b.query.stream));
  mini.seal();
  news.blocks.forEach((block, i) => {
    if (index[i]! < 0) return;
    for (const region of matchQuery(mini, block.query, { self: index[i], max: 3 })) {
      const other = news.blocks[region.file];
      if (other) found.push({ block, region, where: "branch", other });
    }
  });

  // A pair of new blocks that both repeat the same old code is said once, for the old code.
  const covered = (path: string, a: number, z: number): boolean =>
    found.some((f) => {
      if (f.where !== "repo") return false;
      const p = placeOf(f.block, f.region);
      return p.path === path && Math.min(z, p.end) - Math.max(a, p.start) + 1 >= (z - a + 1) / 2;
    });
  const keep = found.filter((f) => {
    if (f.where === "repo") return true;
    const mine = placeOf(f.block, f.region);
    const os = f.other!.query.stream;
    return !(covered(mine.path, mine.start, mine.end) || covered(f.other!.path, os.line[f.region.cs]!, os.line[f.region.ce - 1]!));
  });

  const matches: TwiceMatch[] = [];
  /** Where each match's old stretch is in the commit, to read its first lines for the matches that are kept. */
  const oldAt = new Map<string, [string, number, number]>();
  for (const f of keep) {
    const r = f.region;
    const place = placeOf(f.block, r);
    let like: Place;
    let likeText: string[] = [];
    let tests: boolean;
    let id: string;
    if (f.where === "repo") {
      const file = corpus.files[r.file]!;
      const change = olds.get(file.path);
      const a = corpus.lineAt(r.file, r.cs);
      const z = corpus.lineAt(r.file, r.ce - 1);
      like = { path: change?.path ?? file.path, start: lineNow(change, a), end: lineNow(change, z) };
      tests = f.block.query.test && file.test;
      id = idOf(f.where, place.path, place.start, like.path, like.start);
      oldAt.set(id, [file.path, a, z]);
    } else {
      const o = f.other!;
      const os = o.query.stream;
      like = { path: o.path, start: os.line[r.cs]!, end: os.line[r.ce - 1]! };
      tests = f.block.query.test && o.query.test;
      id = idOf(f.where, place.path, place.start, like.path, like.start);
      likeText = snippetOf(linesOf(news.texts.get(o.path)), like.start, like.end, 6).map(redactSecrets);
    }
    matches.push({
      id,
      where: f.where,
      at: place,
      like,
      kind: r.kind,
      similarity: Math.round(r.similarity * 100),
      tokens: r.matched,
      lines: r.lines,
      others: r.alts.length,
      tests,
      atText: snippetOf(linesOf(news.texts.get(f.block.path)), place.start, place.end, 6).map(redactSecrets),
      likeText,
    });
  }
  const kept = rank(matches).slice(0, TOP);
  const cache = new Map<string, string[] | null>();
  for (let i = 0; i < kept.length; i += 4) {
    await Promise.all(
      kept.slice(i, i + 4).map(async (m) => {
        const old = oldAt.get(m.id);
        if (old) m.likeText = await oldLines(top, target, old[0], old[1], old[2], 6, cache);
      }),
    );
  }
  return { matches: kept, total: matches.length, partial, capped: built.capped, ready: true, files: built.files, base, at };
}

// ── What a folder's branch repeats ─────────────────────────────────────────────────────────────

const views = new Map<string, Promise<TwiceView>>();
const running = new Map<string, Promise<TwiceView>>();
/**
 * 1.25: the view key each folder had a moment ago (bounded, dropped when a turn ends or an edit is
 * allowed): a burst of asks skips the four git reads and the stats of the fingerprint.
 */
const hot = new HotTree<string>();

/**
 * A fingerprint of the folder's state as far as new code goes: the commit, the branches the base is taken from, and the
 * size and time of every changed or new file. Null when git can't say.
 */
async function fingerprint(top: string): Promise<string | null> {
  const [head, refs, status, others] = await Promise.all([
    git(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim(), () => ""),
    git(top, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]).catch(() => ""),
    git(top, ["status", "--porcelain=v1", "-z", "-unormal"], { timeout: 10_000 }).catch(() => null),
    git(top, ["ls-files", "--others", "--exclude-standard", "-z"], { timeout: 10_000 }).catch(() => null),
  ]);
  if (status === null || others === null) return null;
  const hash = createHash("sha1").update(`${head}${NUL}${refs}${NUL}`);
  const paths = [...parseStatus(status).entries.filter((e) => e.code !== "??").map((e) => e.path), ...others.split(NUL).filter(Boolean)].filter((p) => dialectOf(p));
  const checked = paths.slice(0, 600);
  // Stats in batches, in order: one await per file made a large branch's poll take a second.
  const infos: Array<{ size: number; mtimeMs: number } | null> = [];
  for (let i = 0; i < checked.length; i += STAT_BATCH) {
    const batch = checked.slice(i, i + STAT_BATCH);
    const found = await Promise.all(batch.map((p) => lstat(join(top, p)).catch(() => null)));
    for (let k = 0; k < found.length; k++) infos[i + k] = found[k] ?? null;
  }
  for (let i = 0; i < checked.length; i++) {
    const info = infos[i];
    hash.update(`${checked[i]}${NUL}${info ? `${info.size}:${info.mtimeMs}` : "gone"}\n`);
  }
  return hash.digest("hex");
}

/** The commit new code is compared with: where the branch forked, or the last commit when there is no default branch. */
async function targetOf(top: string): Promise<string | null> {
  const base = await baseRef(top);
  if (base) return base;
  return git(top, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null);
}

/**
 * The new code of a folder's branch that repeats old code or other new code. Never throws: a folder that isn't a
 * repository, or a git that fails, has none. `wait: false` (the card) doesn't wait for the old code to be indexed: it
 * starts that in the background and says `ready: false`. `fresh` reads again.
 */
export async function readTwice(cwd: string, opts: { fresh?: boolean; wait?: boolean; now?: number } = {}): Promise<TwiceView> {
  const now = opts.now ?? Date.now();
  const nothing = emptyView(new Date(now).toISOString());
  if (!isAbsolute(cwd)) return nothing;
  try {
    if (!opts.fresh) {
      const warmKey = hot.get(cwd);
      const warm = warmKey !== undefined ? views.get(warmKey) : undefined;
      if (warm) {
        const v = await warm;
        if (v.ready || opts.wait === false) return v;
      }
    }
    const at = await repoTop(cwd);
    if (!at) return nothing;
    const target = await targetOf(at.top);
    if (!target) return nothing;
    const state = opts.fresh ? null : await fingerprint(at.top);
    const key = state ? `${normPath(at.top)}${NUL}${target}${NUL}${state}` : null;
    const cached = key ? views.get(key) : undefined;
    if (key && cached) {
      const v = await cached;
      // An answer that said "not ready" is for asking again, not for a caller that waits.
      if (v.ready || opts.wait === false) {
        views.delete(key);
        views.set(key, cached);
        if (v.ready) hot.set(cwd, key);
        return v;
      }
    }
    // Asks that arrive while one is being read share it.
    const same = `${normPath(at.top)}${NUL}${target}${NUL}${key ?? "fresh"}${NUL}${opts.wait === false ? "soon" : "wait"}`;
    let pending = running.get(same);
    if (!pending) {
      pending = compute(at.top, target, { wait: opts.wait !== false, fresh: !!opts.fresh }, now).finally(() => running.delete(same));
      running.set(same, pending);
      if (key) {
        const mine = pending;
        views.set(key, mine);
        while (views.size > VIEW_KEEP) views.delete(views.keys().next().value as string);
        mine.then(
          (v) => {
            if (!v.ready && views.get(key) === mine) views.delete(key);
          },
          () => {
            if (views.get(key) === mine) views.delete(key);
          },
        );
      }
    }
    const view = await pending;
    if (key && view.ready && views.get(key) === pending) hot.set(cwd, key);
    return view;
  } catch {
    return nothing;
  }
}

/** "New code repeating code already in the repo: 2 blocks (…)" for Checked by Faro, as of now. Null when there is none. */
export async function twiceEvidence(cwd: string): Promise<string | null> {
  try {
    return twiceShipText(await readTwice(cwd, { wait: true }));
  } catch {
    return null;
  }
}

// ── For an agent: is there something like this already? ────────────────────────────────────────

export type SimilarInput = { code?: string; path?: string; startLine?: number; endLine?: number };
export type SimilarAnswer = { found: Similar[]; note: string | null; problem: string | null };

const QUERY_LINES = 300;
const SIMILAR_MAX = 5;

/** The block asked about: code as sent, or lines of a file, as a stream. A problem in words when it can't be read. */
async function askedAbout(top: string, cwd: string, input: SimilarInput): Promise<{ query: Query; path: string | null; lines: [number, number] | null } | string> {
  if (typeof input.code === "string" && input.code.trim()) {
    const lines = input.code.split(/\r?\n/);
    if (lines.length > QUERY_LINES + 20) return `Send at most about ${QUERY_LINES} lines.`;
    return { query: queryOf("", streamOf(input.code, guessDialect(input.code))), path: null, lines: null };
  }
  if (!input.path) return "Send either `code` or a `path` with `startLine` and `endLine`.";
  const start = input.startLine ?? 1;
  const end = Math.min(input.endLine ?? start + QUERY_LINES - 1, start + QUERY_LINES - 1);
  if (!(start >= 1 && end >= start)) return "`startLine` and `endLine` must be line numbers, the first before the last.";
  const d = dialectOf(input.path);
  if (!d) return "Faro doesn't read this kind of file.";
  let found: string | null = null;
  let relative = slash(input.path);
  for (const root of [resolve(cwd), top]) {
    const full = resolve(root, input.path);
    // Case-insensitive on Windows, and never fooled by `C:\repo` vs `C:\repo-other`.
    if (!inside(top, full)) continue;
    const rel = slash(full.slice(top.length + 1));
    if (isSecretPath(rel)) return "Faro doesn't read that file.";
    found = await readSource(top, rel);
    if (found != null) {
      relative = rel;
      break;
    }
  }
  if (found == null) return `Couldn't read ${slash(input.path)} here.`;
  const s = sliceLines(streamOf(found, d), start, end);
  return { query: queryOf(relative, s), path: relative, lines: [start, end] };
}

/**
 * Places in this repository with code like some code: the code that was there when the branch forked and what the
 * branch has added since, each with how alike it is, whether it is the same code or the same shape, and its first
 * lines. The code being asked about is never its own answer. Local: git and files, no model, nothing sent.
 */
export async function similarTo(cwd: string, input: SimilarInput): Promise<SimilarAnswer> {
  const none = (problem: string): SimilarAnswer => ({ found: [], note: null, problem });
  if (!isAbsolute(cwd)) return none("This folder isn't a git project.");
  try {
    const at = await repoTop(cwd);
    const target = at ? await targetOf(at.top) : null;
    if (!at || !target) return none("This folder isn't a git project with a commit.");
    const asked = await askedAbout(at.top, cwd, input);
    if (typeof asked === "string") return none(asked);
    const { query } = asked;
    if (query.norm.length < 30) return none("Too little to compare: send about six lines or more.");
    const entry = corpusFor(at.top, target, await commonOf(at.top));
    const built = await entry.promise;
    const news = await readNews(at.top, target, 3);
    const olds = byOldName(news.changes);
    const gate = { minTokens: 30, minLines: 4, minSimilarity: 0.6, max: SIMILAR_MAX + 3 };
    const out: Array<{ s: Similar; score: number; old?: [string, number, number] }> = [];
    const pickRegions = (list: Region[]): Region[] => list.flatMap((r) => [r, ...r.alts]);

    const here = asked.path;
    const lines = asked.lines;
    const drop = (r: Region): boolean => {
      const f = built.corpus.files[r.file]!;
      const change = olds.get(f.path);
      const a = built.corpus.lineAt(r.file, r.cs);
      const z = built.corpus.lineAt(r.file, r.ce - 1);
      if (change && removedIn(change, a, z) * 2 >= z - a + 1) return true;
      return !!here && !!lines && (change?.path ?? f.path) === here && overlaps(lineNow(change, a), lineNow(change, z), lines[0], lines[1]);
    };
    for (const r of pickRegions(matchQuery(built.corpus, query, { ...gate, drop }))) {
      const f = built.corpus.files[r.file]!;
      const change = olds.get(f.path);
      const a = built.corpus.lineAt(r.file, r.cs);
      const z = built.corpus.lineAt(r.file, r.ce - 1);
      out.push({ s: { path: change?.path ?? f.path, start: lineNow(change, a), end: lineNow(change, z), similarity: Math.round(r.similarity * 100), kind: r.kind, where: "repo", text: [] }, score: r.matched * r.similarity, old: [f.path, a, z] });
    }
    // The branch's own new code, written since the fork.
    if (news.blocks.length) {
      const mini = new Corpus();
      const owners: Block[] = [];
      for (const b of news.blocks) if (mini.addStream(b.path, b.query.stream) >= 0) owners.push(b);
      mini.seal();
      const skip = (r: Region): boolean => {
        const b = owners[r.file]!;
        const s = b.query.stream;
        return !!here && !!lines && b.path === here && overlaps(s.line[r.cs]!, s.line[Math.min(r.ce, s.n) - 1]!, lines[0], lines[1]);
      };
      for (const r of pickRegions(matchQuery(mini, query, { ...gate, drop: skip }))) {
        const b = owners[r.file]!;
        const s = b.query.stream;
        const start = s.line[r.cs]!;
        const end = s.line[r.ce - 1]!;
        out.push({ s: { path: b.path, start, end, similarity: Math.round(r.similarity * 100), kind: r.kind, where: "branch", text: snippetOf(linesOf(news.texts.get(b.path)), start, end, 3).map(redactSecrets) }, score: r.matched * r.similarity });
      }
    }
    out.sort((x, y) => y.score - x.score || Number(x.s.where === "branch") - Number(y.s.where === "branch") || (x.s.path < y.s.path ? -1 : 1));
    const seen = new Set<string>();
    const top5: typeof out = [];
    for (const o of out) {
      const k = `${o.s.path}:${o.s.start}`;
      if (seen.has(k)) continue;
      seen.add(k);
      top5.push(o);
      if (top5.length >= SIMILAR_MAX) break;
    }
    const cache = new Map<string, string[] | null>();
    // A handful, and independent: read them together rather than one git process after another.
    await Promise.all(
      top5.map(async (o) => {
        if (o.old) o.s.text = await oldLines(at.top, target, o.old[0], o.old[1], o.old[2], 3, cache);
      }),
    );
    const notes: string[] = [];
    if (built.partial) notes.push("The search covered only part of the repository: it took too long to read it all.");
    else if (built.capped) notes.push("The repository is large: only its first 15,000 source files (25 MB) were searched.");
    return { found: top5.map((o) => o.s), note: notes.join(" ") || null, problem: null };
  } catch {
    return none("Couldn't read this repository.");
  }
}

// ── Wiring ─────────────────────────────────────────────────────────────────────────────────────

export type TwiceDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

const busy = (status: unknown): boolean => status === "running" || status === "initializing";
const firstLine = (error: unknown): string => redactSecrets(String(error instanceof Error ? error.message : error).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

/**
 * The Changes tab's two calls, and `faro_similar_code` for agents. `faro.twice.read` is the card (it doesn't wait for the
 * index of the old code); `faro.twice.tell` queues the best few repeats to the lead, once for each list, from your tap.
 */
export function registerTwice(server: PluginServerContext, deps: TwiceDeps): TwiceToolWire {
  const wire = twiceTool({ enabled: async () => (await deps.values())?.twiceTool !== false, similar: similarTo });

  server.handle(twiceRead, async ({ cwd, fresh }) => readTwice(cwd, { fresh: fresh === true, wait: false }));

  // Sent now, or queued for the end of the turn when the agent is working, through the same send and queue Fix uses. The text is
  // built here from a fresh read; the client sends only whom to tell.
  server.handle(twiceTell, async ({ cwd, agentId }, { paseo }) => {
    const via = fixDepsOf(paseo);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      const view = await readTwice(cwd, { fresh: true, wait: true });
      const text = tellText(view);
      if (!text) return { ok: false, message: "Nothing to send: no new code repeats old code.", queued: false };
      const sig = createHash("sha1").update(signatureOf(view)).digest("hex").slice(0, 16);
      if (agent.metadata?.[TOLD_META] === sig) return { ok: true, queued: false, message: "The agent already has this list." };
      const mark = (): Promise<void> => paseo.agents.ref(agentId).setMetadata({ [TOLD_META]: sig } as never).then(() => undefined, () => undefined);
      const message = redactSecrets(text);
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        await mark();
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      await mark();
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });
  return wire;
}

/** Tests. */
export function resetTwice(): void {
  hot.clear();
  corpora.clear();
  views.clear();
  running.clear();
  realRoots.clear();
}
