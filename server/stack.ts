/**
 * Faro 1.18 D, "Split into a stack", on the daemon: reads a big branch with git, plans a stack of small branches
 * (`shared/stack.ts` does the planning), checks on your tap that each piece builds on its own, and on your tap, after
 * you confirmed the names, makes the local branches. No model, no network.
 *
 * What it reads. The commits of the branch: the files that differ between where it forked from the default branch and
 * HEAD, never what isn't committed. The imports of the changed files, from git's own copy of them at HEAD (and, for
 * the files the branch deleted, at the base: whoever used a deleted file has to stop before the file goes), resolved
 * with the same import graph "Tests for this change" uses. The plan is kept for the pair of commits it is about.
 *
 * What it checks. For each piece k, a throwaway copy of the repository at the base (the lab's `createSandbox`), with
 * the files of pieces 1 to k laid over it as git has them at HEAD (a tree made for it, never your working files), and
 * the project's own check run there: `runnableCheck`, from a trusted .faro file or a check you allowed, never a
 * command a client sent. Each copy waits its turn at the lab's gate and is removed when its run ends. A piece that
 * fails where the next one passes is suggested to be merged into it. When the first piece fails, the check is run on
 * the base too, to tell a piece that breaks the build from a build that was already broken.
 *
 * What it makes. One commit per piece, with git's plumbing and a temporary index file in the system's temp folder:
 * `read-tree` of the base, `update-index --index-info` with the piece's files as HEAD has them (and mode 0 for the
 * ones the branch deleted), `write-tree`, `commit-tree` with the previous piece's commit as its parent, and at the end
 * one `update-ref` transaction that creates the branches and refuses if any of them exists. The last piece's tree must
 * be HEAD's tree, or nothing is made. Your working tree, your index, HEAD and every other branch are never written;
 * nothing is pushed, overwritten or deleted. No hook of your repository runs, and nothing is signed.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { MAX_FILE_BYTES, buildGraph, extractImports, isNamedTest, langOf, readsConfig, type Imp } from "../shared/affected";
import type { FaroValues } from "../shared/contracts";
import { failureTail } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import {
  MAX_COMMITS,
  MAX_FILES,
  branchNames,
  commitMessage,
  mergeAdvice,
  pairTests,
  parseChanges,
  planKey,
  planStack,
  stackWhy,
  type Advice,
  type Change,
  type CommitGroup,
  type Dep,
  type Plan,
  type Verdict,
} from "../shared/stack";
import { stackCheck, stackCheckRecord, stackMake, stackState, stackStop, type StackCheckRecord, type StackPieceView } from "../shared/stack-contracts";
import { checkCommand, runnableCheck } from "./check";
import { dirtyPaths, git } from "./git";
import { baseRef } from "./hardchecks";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, repoTop } from "./lab";
import { Stopped } from "./lab-run";
import { faroState } from "./state";
import { trustState } from "./trust";

// ── Running git ────────────────────────────────────────────────────────────────────────────────

/** The copy runs no hook of your repository, and neither does making a branch: Faro runs only what you trusted. */
const NO_HOOKS = ["-c", `core.hooksPath=${join(tmpdir(), "faro-lab-nohooks").replace(/\\/g, "/")}`];
/** The same safety options `git()` in server/git.ts uses (paths as they are, no colour), and no signing. */
const SAFE = ["-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "commit.gpgsign=false", ...NO_HOOKS];
const BIG = 64 * 1024 * 1024;
/** What of the files' text is read to find imports, in all. */
const READ_BUDGET = 48 * 1024 * 1024;

type Plumb = { cwd: string; env?: Record<string, string>; input?: string; timeout?: number; maxBuffer?: number };

/**
 * git with a few things `git()` doesn't do: an environment variable (the temporary index), text on its standard
 * input, and output of any size up to `maxBuffer`. Resolves with what git printed; rejects with its message.
 */
function plumb(args: string[], o: Plumb): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...SAFE, ...args], { cwd: o.cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...o.env }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let done = false;
    const max = o.maxBuffer ?? 4 * 1024 * 1024;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error("git took too long")));
    }, o.timeout ?? 60_000);
    (timer as { unref?: () => void }).unref?.();
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > max) {
        child.kill();
        finish(() => reject(new Error("git printed more than Faro reads")));
      } else out.push(b);
    });
    child.stderr.on("data", (b: Buffer) => {
      err = (err + b.toString("utf8")).slice(-4000);
    });
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => finish(() => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.trim() || `git exited with ${code}`)))));
    // A git that stops reading early is not an error of ours: its exit code says what happened.
    child.stdin.on("error", () => undefined);
    child.stdin.end(o.input ?? "");
  });
}

const text = async (args: string[], o: Plumb): Promise<string> => (await plumb(args, o)).toString("utf8");
const nul = (raw: string): string[] => raw.split("\0").filter(Boolean);

/** The text of files as git has them (`<commit>:<path>`), by the spec asked for. A file over `max` bytes, a binary one or a missing one is null. */
async function readBlobs(top: string, specs: readonly string[], max: number, budget = { left: READ_BUDGET }): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const list = specs.filter((s) => !/[\r\n\0]/.test(s));
  for (const s of specs) if (!list.includes(s)) out.set(s, null);
  if (!list.length) return out;
  const sizes = (await text(["cat-file", "--batch-check"], { cwd: top, input: `${list.join("\n")}\n`, maxBuffer: BIG })).split("\n");
  const want: string[] = [];
  list.forEach((spec, i) => {
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(sizes[i] ?? "");
    const n = m ? Number(m[1]) : Infinity;
    if (n <= max && n <= budget.left) {
      budget.left -= n;
      want.push(spec);
    } else out.set(spec, null);
  });
  if (!want.length) return out;
  const buf = await plumb(["cat-file", "--batch"], { cwd: top, input: `${want.join("\n")}\n`, maxBuffer: BIG });
  let pos = 0;
  for (const spec of want) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(buf.toString("latin1", pos, nl));
    if (!m) {
      out.set(spec, null);
      pos = nl + 1;
      continue;
    }
    const n = Number(m[1]);
    const body = buf.subarray(nl + 1, nl + 1 + n);
    pos = nl + 1 + n + 1;
    out.set(spec, body.includes(0) ? null : body.toString("utf8"));
  }
  return out;
}

// ── What the branch changed, and what it imports ───────────────────────────────────────────────

/** Who imports `target`, as files: a Go package stands for the files that import it. */
function importersOf(rev: ReadonlyMap<string, readonly string[]>, target: string): string[] {
  const out: string[] = [];
  for (const i of rev.get(target) ?? []) {
    if (i.startsWith("\u0000")) out.push(...(rev.get(i) ?? []).filter((x) => !x.startsWith("\u0000")));
    else out.push(i);
  }
  return out;
}

/** The import graph of the repository as `rev` has it, with the imports read only for `targets`. */
async function graphAt(top: string, rev: string, targets: readonly string[]): Promise<ReturnType<typeof buildGraph>> {
  const files = nul(await text(["ls-tree", "-r", "--name-only", "-z", rev], { cwd: top, maxBuffer: BIG }));
  const have = new Set(files);
  const budget = { left: READ_BUDGET };
  const configs = new Map<string, string>();
  const cfgPaths = files.filter(readsConfig).slice(0, 300);
  const cfg = await readBlobs(top, cfgPaths.map((p) => `${rev}:${p}`), 256 * 1024, budget);
  for (const p of cfgPaths) {
    const body = cfg.get(`${rev}:${p}`);
    if (body != null) configs.set(p, body);
  }
  const sources = targets.filter((p) => langOf(p) && have.has(p));
  const src = await readBlobs(top, sources.map((p) => `${rev}:${p}`), MAX_FILE_BYTES, budget);
  const imports = new Map<string, Imp[]>();
  for (const p of sources) {
    const body = src.get(`${rev}:${p}`);
    if (body != null) imports.set(p, extractImports(p, body));
  }
  return buildGraph({ files, imports, configs });
}

/**
 * Which changed file uses which. At HEAD, a file that imports another changed file needs it to come first. For a file the
 * branch deleted, whoever imported it at the base has to stop first (the file that stopped is in the branch too).
 */
export async function importDeps(top: string, head: string, base: string, changes: readonly Change[]): Promise<Dep[]> {
  const changed = new Set(changes.map((c) => c.path));
  const deps: Dep[] = [];
  const seen = new Set<string>();
  const add = (d: Dep): void => {
    const k = `${d.kind}\u0000${d.path}\u0000${d.needs}`;
    if (d.path === d.needs || seen.has(k)) return;
    seen.add(k);
    deps.push(d);
  };
  const deleted = changes.filter((c) => c.status === "D");
  // The base's own names for what the branch changed: a renamed file is its old path there.
  const key = new Map<string, string>();
  if (deleted.length) for (const c of changes) if (c.status !== "A") key.set(c.was ?? c.path, c.path);
  // HEAD's graph and the base's are independent: read them together instead of one git burst after another.
  const [now, before] = await Promise.all([
    graphAt(top, head, changes.filter((c) => c.status !== "D").map((c) => c.path)),
    deleted.length ? graphAt(top, base, [...key.keys()]) : Promise.resolve(null),
  ]);
  for (const c of changes) {
    if (c.status === "D") continue;
    for (const importer of importersOf(now.rev, c.path)) if (changed.has(importer)) add({ path: importer, needs: c.path, kind: "import" });
  }
  if (before) {
    for (const d of deleted) {
      for (const importer of importersOf(before.rev, d.path)) {
        const user = key.get(importer);
        if (user && user !== d.path) add({ path: d.path, needs: user, kind: "removal" });
      }
    }
  }
  return deps;
}

/** The branch's commits and the changed files each touched, oldest first; null when a merge is in it or there are too many (or too few) to be pieces. */
async function commitGroups(top: string, base: string, head: string): Promise<CommitGroup[] | null> {
  const merges = Number((await git(top, ["rev-list", "--merges", "--count", `${base}..${head}`])).trim());
  if (merges > 0) return null;
  const log = (await git(top, ["log", "--reverse", "--no-merges", "--format=%H%x1f%s", `${base}..${head}`, "--"])).split(/\r?\n/).filter(Boolean);
  if (log.length < 2 || log.length > MAX_COMMITS) return null;
  return Promise.all(
    log.map(async (line) => {
      const [sha = "", subject = ""] = line.split("\u001f");
      const raw = await git(top, ["diff-tree", "-r", "--no-commit-id", "--name-only", "-z", "--no-renames", "--no-ext-diff", sha], { timeout: 20_000 });
      return { sha, subject, paths: nul(raw) };
    }),
  );
}

// ── The plan for a branch ─────────────────────────────────────────────────────────────────────

type Read =
  | { kind: "none"; why: string | null }
  | { kind: "toobig"; files: number; branch: string; base: string; head: string }
  | { kind: "plan"; top: string; branch: string; head: string; base: string; plan: Plan; note: string | null };

const CACHE_MAX = 6;
const cache = new Map<string, Promise<Read>>();

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--ignore-submodules=none", "-M"];

/** The plan has its pieces' titles with secrets masked, so a branch name and a commit message never carry one. */
function cleanPlan(plan: Plan): Plan {
  return { ...plan, pieces: plan.pieces.map((p) => ({ ...p, title: redactSecrets(p.title) })) };
}

async function compute(top: string, branch: string, head: string, base: string): Promise<Read> {
  const [ns, num] = await Promise.all([git(top, [...DIFF, "--name-status", "-z", base, head, "--"], { timeout: 30_000 }), git(top, [...DIFF, "--numstat", "-z", base, head, "--"], { timeout: 30_000 })]);
  const changes = parseChanges(ns, num);
  if (changes.length > MAX_FILES) return { kind: "toobig", files: changes.length, branch, base, head };
  const quick = planStack({ changes });
  if (quick.status === "small") return { kind: "plan", top, branch, head, base, plan: quick, note: null };
  let note: string | null = null;
  let deps: Dep[] = [];
  // The commits and the import graph are independent git reads; one may take seconds on a large branch.
  const commitsP = commitGroups(top, base, head).catch(() => null);
  try {
    deps = await importDeps(top, head, base, changes);
  } catch {
    // Without the imports the order is only by folder, and the card says so.
    note = stackWhy.noImports;
  }
  const commits = await commitsP;
  const plan = cleanPlan(planStack({ changes, deps, tests: pairTests(changes, deps, isNamedTest), commits }));
  return { kind: "plan", top, branch, head, base, plan, note };
}

/**
 * The plan for this folder's branch: its commits since it forked from the default branch. Kept for the pair of commits,
 * so a Changes tab that polls reads git a few times and the imports once. Never throws; anything git can't say is "none".
 */
export async function readPlan(cwd: string): Promise<Read> {
  try {
    if (!isAbsolute(cwd)) return { kind: "none", why: null };
    const at = await repoTop(cwd);
    if (!at) return { kind: "none", why: stackWhy.notRepo };
    const ref = (await git(at.top, ["symbolic-ref", "-q", "HEAD"]).catch(() => "")).trim();
    const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : "";
    if (!branch) return { kind: "none", why: stackWhy.noBranch };
    const head = (await git(at.top, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
    if (!/^[0-9a-f]{40,64}$/i.test(head)) return { kind: "none", why: stackWhy.nothing };
    const base = await baseRef(cwd);
    if (!base) return { kind: "none", why: stackWhy.noBase };
    if (base === head) return { kind: "plan", top: at.top, branch, head, base, plan: planStack({ changes: [] }), note: null };
    const key = `${normPath(at.top)}\u0000${branch}\u0000${head}\u0000${base}`;
    let pending = cache.get(key);
    if (pending) {
      cache.delete(key);
      cache.set(key, pending);
    } else {
      pending = compute(at.top, branch, head, base);
      cache.set(key, pending);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
      pending.catch(() => cache.delete(key));
    }
    return await pending;
  } catch {
    return { kind: "none", why: null };
  }
}

/** Tests. */
export function resetStack(): void {
  cache.clear();
}

// ── Trees, one for each piece ──────────────────────────────────────────────────────────────────

/** Why Faro refused to make or check something, in a sentence for the card. Nothing was changed. */
export class Refused extends Error {
  readonly vars: Record<string, string | number>;
  constructor(message: string, vars: Record<string, string | number> = {}) {
    super(message);
    this.name = "Refused";
    this.vars = vars;
  }
}

export type PiecePaths = { n: number; title: string; paths: readonly string[] };

type Raw = { mode: string; sha: string };

/** `git diff-tree -r -z --no-renames`: `:100644 100644 old new M\0path\0`. By path, what the path is at the second commit. */
function parseRaw(raw: string): Map<string, Raw> {
  const out = new Map<string, Raw>();
  const fields = raw.split("\0");
  for (let i = 0; i + 1 < fields.length; i++) {
    const head = fields[i]!;
    if (!head.startsWith(":")) continue;
    const [, mode = "", , sha = ""] = head.slice(1).split(" ");
    out.set(fields[++i]!, { mode, sha });
  }
  return out;
}

/** A private index file in the system's temp folder, removed afterwards: the real index is never read or written. */
async function withTempIndex<T>(work: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const file = join(tmpdir(), `faro-stack-${randomBytes(6).toString("hex")}`);
  try {
    return await work({ GIT_INDEX_FILE: file });
  } finally {
    await rm(file, { force: true }).catch(() => undefined);
    await rm(`${file}.lock`, { force: true }).catch(() => undefined);
  }
}

/**
 * The tree of each piece: the base's tree with the files of pieces 1 to k as HEAD has them, deletions applied. Made in
 * `env`'s temporary index. The last one must be HEAD's own tree: when it isn't, the plan missed a file.
 */
async function treesOf(top: string, base: string, head: string, pieces: readonly PiecePaths[], env: Record<string, string>, onTree?: (tree: string, k: number) => Promise<void>): Promise<string[]> {
  await plumb(["read-tree", base], { cwd: top, env });
  const raw = parseRaw(await text(["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", base, head], { cwd: top, maxBuffer: BIG }));
  const trees: string[] = [];
  for (let k = 0; k < pieces.length; k++) {
    const gone: string[] = [];
    const put: string[] = [];
    for (const path of pieces[k]!.paths) {
      const r = raw.get(path);
      if (!r) throw new Refused(stackWhy.missed);
      // A deleted path has mode 0; the removals go first so a file that became a folder makes room for it.
      if (/^0+$/.test(r.mode)) gone.push(`0 ${"0".repeat(r.sha.length)}\t${path}\0`);
      else put.push(`${r.mode} ${r.sha}\t${path}\0`);
    }
    await plumb(["update-index", "-z", "--index-info"], { cwd: top, env, input: [...gone, ...put].join("") });
    const tree = (await text(["write-tree"], { cwd: top, env })).trim();
    trees.push(tree);
    if (onTree) await onTree(tree, k);
  }
  const want = (await text(["rev-parse", `${head}^{tree}`], { cwd: top })).trim();
  if (trees.at(-1) !== want) throw new Refused(stackWhy.missed);
  return trees;
}

const piecePaths = (p: { n: number; title: string; files: ReadonlyArray<{ path: string; was: string | null }> }): PiecePaths => ({ n: p.n, title: p.title, paths: p.files.flatMap((f) => (f.was ? [f.path, f.was] : [f.path])) });

// ── Making the branches ────────────────────────────────────────────────────────────────────────

export type Made = { n: number; name: string; commit: string; title: string };

const have = async (top: string): Promise<Set<string>> => {
  const raw = await git(top, ["for-each-ref", "--format=%(refname)", "refs/heads"], { timeout: 20_000 }).catch(() => "");
  // A folder that doesn't tell upper from lower case does the same for branch files.
  return new Set(raw.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean));
};

/**
 * One commit for each piece and one branch for each commit, or nothing. Every name is checked first: it must be one git
 * accepts and must not exist. The branches are made last, by one `update-ref` transaction that creates each only if it
 * isn't there, so a branch that appeared meanwhile leaves everything as it was.
 */
export async function createStack(i: { top: string; branch: string; base: string; head: string; pieces: readonly PiecePaths[]; names: readonly string[] }): Promise<Made[]> {
  if (i.names.length !== i.pieces.length) throw new Refused(stackWhy.moved);
  const existing = await have(i.top);
  for (const name of i.names) {
    try {
      await plumb(["check-ref-format", `refs/heads/${name}`], { cwd: i.top });
    } catch {
      throw new Refused(stackWhy.badName, { name });
    }
    if (existing.has(`refs/heads/${name}`.toLowerCase())) throw new Refused(stackWhy.exists, { name });
  }
  const commits: string[] = [];
  await withTempIndex(async (env) => {
    let parent = i.base;
    await treesOf(i.top, i.base, i.head, i.pieces, env, async (tree, k) => {
      const p = i.pieces[k]!;
      try {
        parent = (await text(["commit-tree", tree, "-p", parent], { cwd: i.top, input: `${commitMessage(p.title, p.n, i.pieces.length, i.branch)}\n` })).trim();
      } catch (error) {
        // "Author identity unknown", "empty ident name" and "unable to auto-detect email address" all mean the same.
        if (/ident|who you are|auto-detect/i.test(String((error as Error).message))) throw new Refused(stackWhy.noIdentity);
        throw error;
      }
      commits.push(parent);
    });
  });
  const lines = i.names.map((name, k) => `create refs/heads/${name} ${commits[k]}\n`).join("");
  try {
    await plumb(["update-ref", "-m", "faro: split into a stack", "--stdin"], { cwd: i.top, input: lines });
  } catch {
    throw new Refused(stackWhy.raced);
  }
  return i.pieces.map((p, k) => ({ n: p.n, name: i.names[k]!, commit: commits[k]!, title: p.title }));
}

// ── Checking each piece ────────────────────────────────────────────────────────────────────────

export type PieceResult = { n: number; verdict: Verdict; secs: number; tail: string };
export type CheckCore = { results: PieceResult[]; baseBuilds: boolean | null; advice: Advice[] };

export type CheckCtx = {
  cwd: string;
  top: string;
  base: string;
  head: string;
  /** The project's check: found on your folder, never sent by a client. Null when there is none. */
  command: string | null;
  pieces: readonly PiecePaths[];
  /** What the job is doing now: copy and run for piece n of `of`, base for the check on the base itself. */
  step?: (code: "copy" | "run" | "base", n: number, of: number) => void;
  /** A piece's result, as soon as there is one. */
  done?: (r: PieceResult) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the check in progress is killed at once. */
  signal?: AbortSignal;
  timeoutMs?: number;
};

const halt = (ctx: Pick<CheckCtx, "stopped" | "signal">): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

const FIRST_LINES = 12;

/** Where the copy was, in what the check printed, as `<copy>`: the lines say what failed, not where Faro put the copy. */
function withoutCopy(output: string, dirs: readonly string[]): string {
  let out = output;
  for (const dir of [...new Set(dirs.flatMap((d) => [d, d.replace(/\\/g, "/"), d.replace(/\//g, "\\")]))].sort((a, b) => b.length - a.length)) {
    if (dir.length < 4) continue;
    out = out.replace(new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), process.platform === "win32" ? "gi" : "g"), "<copy>");
  }
  return out;
}

/** The first lines of the part of a failed run that matters, secrets and the copy's folder out. */
function firstLines(output: string, dirs: readonly string[]): string {
  const lines = withoutCopy(failureTail(output, 2000), dirs)
    .split(/\r?\n/)
    .filter((l) => l.trim());
  return redactSecrets(lines.slice(0, FIRST_LINES).join("\n")).slice(0, 2500);
}

/**
 * The project's check on each piece, each in a copy of its own: the base with the files of pieces 1 to k laid over it.
 * Throws `Stopped` when a Stop was asked (the copy in progress is removed first). A check that fails or runs out of
 * time is a result, not an error.
 */
export async function checkPieces(ctx: CheckCtx): Promise<CheckCore> {
  halt(ctx);
  const of = ctx.pieces.length;
  if (!ctx.command) {
    const results = ctx.pieces.map((p): PieceResult => ({ n: p.n, verdict: "none", secs: 0, tail: "" }));
    return { results, baseBuilds: null, advice: [] };
  }
  const command = ctx.command;
  const trees = await withTempIndex((env) => treesOf(ctx.top, ctx.base, ctx.head, ctx.pieces, env));
  const limit = ctx.timeoutMs ?? RUN_TIMEOUT_MS;

  /** One copy at the base, `tree` laid over it when there is one, the check run in it. */
  const runIn = async (tree: string | null, n: number, code: "run" | "base"): Promise<{ ok: boolean; slow: boolean; secs: number; tail: string }> => {
    halt(ctx);
    ctx.step?.("copy", n, of);
    const sandbox = await createSandbox(ctx.cwd, ctx.base);
    try {
      if (tree) await plumb(["read-tree", "--reset", "-u", tree], { cwd: sandbox.dir, timeout: 180_000 });
      halt(ctx);
      ctx.step?.(code, n, of);
      const r = await sandbox.run(command, limit, ctx.signal);
      if (r.stopped) throw new Stopped();
      const secs = Math.max(1, Math.round(r.ms / 1000));
      return { ok: r.ok && !r.timedOut, slow: r.timedOut, secs, tail: r.ok ? "" : r.timedOut ? "" : firstLines(r.output, [sandbox.runDir, sandbox.dir]) };
    } finally {
      await sandbox.dispose();
    }
  };

  const results: PieceResult[] = [];
  let baseBuilds: boolean | null = null;
  for (let k = 0; k < of; k++) {
    const piece = ctx.pieces[k]!;
    const r = await runIn(trees[k]!, piece.n, "run");
    const result: PieceResult = { n: piece.n, verdict: r.slow ? "slow" : r.ok ? "builds" : "fails", secs: r.secs, tail: r.tail };
    results.push(result);
    ctx.done?.(result);
    // When the first piece fails, is it the piece or was the build broken before?
    if (k === 0 && result.verdict === "fails") baseBuilds = (await runIn(null, 0, "base")).ok;
  }
  return { results, baseBuilds, advice: baseBuilds === false ? [] : mergeAdvice(results) };
}

// ── The last check for each folder ─────────────────────────────────────────────────────────────

const RESULTS_KEY = "stackResults";
const FOLDERS_KEPT = 20;
/** Failed checks kept for the card, like the results: a long-running daemon doesn't keep every folder's error. */
const ERRORS_KEPT = 50;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a check for the folder. Only the latest is kept, for the 20 folders last checked. */
export function noteStack(cwd: string, record: StackCheckRecord): void {
  const all = stored();
  all[normPath(cwd)] = record;
  const keys = Object.keys(all);
  if (keys.length > FOLDERS_KEPT) {
    const at = (k: string): string => String((all[k] as { at?: unknown } | undefined)?.at ?? "");
    for (const k of keys.sort((a, b) => (at(a) < at(b) ? -1 : 1)).slice(0, keys.length - FOLDERS_KEPT)) delete all[k];
  }
  faroState.set(RESULTS_KEY, JSON.parse(JSON.stringify(all)));
}

/**
 * The last check of each piece for a folder, with `head` (the commit it was made for, in full) and `key` (`planKey` of the
 * pieces): it is about those commits and those pieces, so compare them with the folder's now before saying anything from
 * it. For a "Checked by Faro" line: `results[i].verdict` is "builds", "fails", "slow" or "none", and `stackSummary` in
 * shared/stack.ts is the line.
 */
export function latestStack(cwd: string): StackCheckRecord | null {
  const parsed = stackCheckRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; step: { code: "copy" | "run" | "base"; n: number; of: number }; stopRequested: boolean; abort: AbortController; done: PieceResult[] };

export type StackDeps = {
  /** Faro's settings, for `stackCard`. Without it the card is on. */
  values?: () => Promise<FaroValues | null>;
  /** The lab's gate, so checking pieces and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type StackWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);

/** What Check each piece would run here, and why there is nothing when there isn't. */
export async function checkInfo(cwd: string): Promise<{ command: string | null; source: string | null; why: string | null }> {
  const found = await checkCommand(cwd).catch(() => null);
  const run = await runnableCheck(cwd).catch(() => null);
  if (run) return { command: run.command, source: run.source, why: null };
  if (found) return { command: null, source: found.source, why: `Faro found ${found.command} (${found.source}) but won't run it on its own until you allow it on the repo's card in Faro's panel.` };
  const state = await trustState(cwd).catch(() => null);
  if (state && (state.files.length || state.oversized.length) && !state.trusted) return { command: null, source: null, why: stackWhy.untrusted };
  return { command: null, source: null, why: stackWhy.noCheck };
}

const EMPTY_STATE = {
  base: null,
  head: null,
  files: 0,
  lines: 0,
  additions: 0,
  deletions: 0,
  target: 0,
  fromCommits: false,
  pieces: [] as StackPieceView[],
  uncommitted: 0,
  check: { command: null, source: null, why: null },
  job: null,
  result: null,
  error: null,
};

export function registerStack(server: PluginServerContext, deps: StackDeps = {}): StackWire {
  const gate = deps.gate ?? new LabGate(1);
  const jobs = new Map<string, Job>();
  const making = new Set<string>();
  const lastError = new Map<string, string>();
  let disposed = false;
  const on = async (): Promise<boolean> => (await deps.values?.().catch(() => null))?.stackCard !== false;

  server.handle(stackState, async ({ cwd }) => {
    if (!(await on())) return { ...EMPTY_STATE, enabled: false, status: "none" as const, why: null, branch: null };
    const read = await readPlan(cwd);
    const key = normPath(cwd);
    if (read.kind === "none") return { ...EMPTY_STATE, enabled: true, status: "none" as const, why: read.why, branch: null };
    if (read.kind === "toobig") return { ...EMPTY_STATE, enabled: true, status: "toobig" as const, why: stackWhy.tooBig, files: read.files, branch: read.branch, base: read.base.slice(0, 12), head: read.head.slice(0, 12) };
    const { plan } = read;
    const quiet = { branch: read.branch, base: read.base.slice(0, 12), head: read.head.slice(0, 12), files: plan.files, lines: plan.lines, additions: plan.additions, deletions: plan.deletions, target: plan.target, fromCommits: plan.fromCommits };
    if (plan.status === "small") return { ...EMPTY_STATE, ...quiet, enabled: true, status: "small" as const, why: null };
    const names = branchNames(read.branch, plan.pieces);
    const taken = await have(read.top);
    const pieces: StackPieceView[] = plan.pieces.map((p, i) => ({
      n: p.n,
      title: p.title,
      files: p.files.slice(0, 60),
      filesTotal: p.files.length,
      additions: p.additions,
      deletions: p.deletions,
      lines: p.lines,
      bulk: p.bulk,
      large: p.large,
      reasons: p.reasons.slice(0, 12),
      uses: p.uses,
      commit: p.commit,
      name: names[i]!,
      exists: taken.has(`refs/heads/${names[i]!}`.toLowerCase()),
    }));
    const job = jobs.get(key) ?? null;
    const kept = latestStack(cwd);
    const result = kept && kept.head === read.head && kept.key === planKey(plan) ? kept : null;
    return {
      ...quiet,
      enabled: true,
      status: plan.status === "stack" ? ("stack" as const) : ("whole" as const),
      why: plan.status === "whole" ? plan.why : read.note,
      pieces: plan.status === "stack" ? pieces : [],
      uncommitted: (await dirtyPaths(cwd)).length,
      check: plan.status === "stack" ? await checkInfo(cwd) : EMPTY_STATE.check,
      job: job ? { startedAt: job.startedAt, step: job.step, stopping: job.stopRequested, done: job.done } : null,
      result,
      error: lastError.get(key) ?? null,
    };
  });

  server.handle(stackCheck, async ({ cwd }) => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!(await on())) return { ok: false, message: stackWhy.off };
    const read = await readPlan(cwd);
    if (read.kind !== "plan" || read.plan.status !== "stack") return { ok: false, message: "There is no stack to check on this branch." };
    const info = await checkInfo(cwd);
    if (!info.command) return { ok: false, message: info.why ?? stackWhy.noCheck };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: stackWhy.busy };
    const release = gate.acquire(read.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), step: { code: "copy", n: 1, of: read.plan.pieces.length }, stopRequested: false, abort: new AbortController(), done: [] };
    jobs.set(key, job);
    lastError.delete(key);
    const command = info.command;
    const plan = read.plan;
    void (async () => {
      const core = await checkPieces({
        cwd,
        top: read.top,
        base: read.base,
        head: read.head,
        command,
        pieces: plan.pieces.map(piecePaths),
        step: (code, n, of) => void (job.step = { code, n, of }),
        done: (r) => void job.done.push(r),
        stopped: () => job.stopRequested || disposed,
        // A Stop kills the check in progress; it doesn't wait for it.
        signal: job.abort.signal,
      });
      noteStack(cwd, stackCheckRecord.parse({ at: new Date().toISOString(), head: read.head, base: read.base, key: planKey(plan), command: redactSecrets(command).slice(0, 400), source: info.source?.slice(0, 200) ?? null, results: core.results, baseBuilds: core.baseBuilds, advice: core.advice }));
    })()
      .catch((error) => {
        if (error instanceof Stopped) return;
        lastError.delete(key);
        lastError.set(key, `Faro couldn't finish checking the pieces: ${firstLine(error)}`);
        while (lastError.size > ERRORS_KEPT) lastError.delete(lastError.keys().next().value as string);
        console.error("Faro: stack:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Checking each piece in a throwaway copy. Your files aren't touched." };
  });

  server.handle(stackStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(stackMake, async ({ cwd, head, names }) => {
    const none = (message: string, vars: Record<string, string | number> = {}) => ({ ok: false, message, vars, branches: [] as Made[] });
    if (disposed) return none("Faro is restarting.");
    if (!(await on())) return none(stackWhy.off);
    const key = normPath(cwd);
    if (making.has(key)) return none(stackWhy.busy);
    making.add(key);
    try {
      // The plan is made again, here: what you confirmed is checked against it, never taken as it came.
      const read = await readPlan(cwd);
      if (read.kind !== "plan" || read.plan.status !== "stack") return none(stackWhy.moved);
      if (!read.head.toLowerCase().startsWith(head.toLowerCase())) return none(stackWhy.moved);
      const mine = branchNames(read.branch, read.plan.pieces);
      if (mine.length !== names.length || mine.some((m, i) => m !== names[i])) return none(stackWhy.moved);
      const branches = await createStack({ top: read.top, branch: read.branch, base: read.base, head: read.head, pieces: read.plan.pieces.map(piecePaths), names: mine });
      return { ok: true, message: stackWhy.made, vars: { n: branches.length }, branches };
    } catch (error) {
      if (error instanceof Refused) return none(error.message, error.vars);
      return none(`Faro couldn't make the branches: ${firstLine(error)}`);
    } finally {
      making.delete(key);
    }
  });

  return {
    dispose() {
      disposed = true;
      for (const job of jobs.values()) {
        job.stopRequested = true;
        job.abort.abort();
      }
    },
  };
}
