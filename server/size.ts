/**
 * Faro 1.17 A, "Build size", over the sandbox in lab.ts. Agents add dependencies and code that quietly
 * make a web app heavier. This builds the project twice, each time in a throwaway copy: the old code
 * (where the branch forked) and your files as they are now (the old code with every change laid over
 * it, the way coverage's run and "New problems" do). It walks what each build wrote, gzips every file
 * the way a browser is sent it, and shared/size.ts pairs the files across the two builds by a name with
 * the hash taken out and says what grew. Both copies are always removed. Your own files are never written.
 *
 * Which command: `size` in the trusted `.faro/config.json` (the command, and up to 4 folders it
 * writes), else the package.json `build` script through the lockfile's package manager, with the
 * folders the framework writes (Vite, Next, CRA, Astro, SvelteKit, Angular, Remix) or, for any other,
 * the first of dist, build or out the build wrote into. The daemon finds it on your folder and shows it
 * before you tap; a client never sends one. Nothing is installed or fetched by Faro.
 *
 * What a build sees: NODE_ENV=production, CI=1 and telemetry off for the tools that ask. Each build has
 * 5 minutes. What it wrote is read from the folders it names: at most 5,000 files and 200 MB, no link is
 * followed, a file over 20 MB isn't measured, and a file the copy already had (a committed dist) counts
 * only if the build rewrote it. It starts only from a tap, one run per repository through the lab's gate.
 * The build's own caches may live in the dependency folders your folder shares with the copy.
 */
import { gzipSync } from "node:zlib";
import type { Dirent } from "node:fs";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import {
  AUTO_DIRS,
  counted,
  detectSize,
  diffBuilds,
  isCompressed,
  serverSibling,
  sizeTell,
  sizeVerdict,
  sizeWhy,
  type Built,
  type Change,
  type KindSum,
  type SizeSetup,
  type SizeVerdict,
  type Sum,
} from "../shared/size";
import { sizeRecord, sizeRun, sizeState, sizeStop, sizeTell as sizeTellRpc, type SizeResult } from "../shared/size-contracts";
import { failureTail, overlayOf, type Change as Changed } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { baseRef } from "./hardchecks";
import { LabGate, RUN_TIMEOUT_MS, createSandbox, repoTop, treeOf, type Sandbox } from "./lab";
import { Stopped, changesSince } from "./lab-run";
import { projectConfig } from "./project";
import { fixDepsOf } from "./review-wire";
import { runShell } from "./shell";
import { faroState } from "./state";
import { trustState } from "./trust";

export type SizeRecord = SizeResult;

/** A build may take as long as the lab's runs do, each. */
export const BUILD_TIMEOUT_MS = RUN_TIMEOUT_MS;
/** More changed files than this aren't copied into a throwaway folder (coverage's and Prove's limit too). */
const MAX_CHANGES = 2000;
/** What of a build's output is read: more files or bytes than this, or a file over the third, and it says so instead of guessing. */
export type Caps = { files: number; bytes: number; file: number };
export const CAPS: Caps = { files: 5000, bytes: 200 * 1024 * 1024, file: 20 * 1024 * 1024 };
/** The result keeps this many changed files, and the names of this many characters. */
const CHANGES_KEPT = 40;
/** What a build is told: production, CI, and no telemetry from the tools that ask. */
const BUILD_ENV = { NODE_ENV: "production", CI: "1", NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1", NUXT_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" };

const halt = (ctx: { stopped?: () => boolean; signal?: AbortSignal }): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

// ── The command ────────────────────────────────────────────────────────────────────────────────

async function text(path: string, max = 512 * 1024): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** The build the repo's own files describe, or null. Nothing but a package.json `build` script is guessed. */
export async function detectedSize(cwd: string): Promise<SizeSetup | null> {
  const packageJson = await text(join(cwd, "package.json"));
  if (!packageJson) return null;
  const lockfilesIn = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]) if (await exists(join(dir, name))) found.push(name);
    return found;
  };
  // A monorepo's lockfile is at the top, not in the package's folder.
  let lockfiles = await lockfilesIn(cwd);
  if (!lockfiles.length) {
    const top = (await repoTop(cwd))?.top;
    if (top && normPath(top) !== normPath(cwd)) lockfiles = await lockfilesIn(top);
  }
  const files = await readdir(cwd).catch(() => [] as string[]);
  return detectSize({ packageJson, lockfiles, files });
}

/**
 * What Compare builds would run here, and why there is nothing when there isn't. The same rule as the
 * project check and coverage: `.faro` files you haven't trusted mean no command at all (a detected one
 * would run something other than what the trust card shows). A trusted config's `size` beats a detected
 * build, and a `size` the config has but Faro refused means nothing runs.
 */
export async function sizeSetup(cwd: string): Promise<{ setup: SizeSetup | null; why: string | null }> {
  if (!cwd || !isAbsolute(cwd)) return { setup: null, why: sizeWhy.noBuild };
  const state = await trustState(cwd);
  if ((state.files.length || state.oversized.length) && !state.trusted) return { setup: null, why: sizeWhy.untrusted };
  const config = await projectConfig(cwd);
  if (config?.size) return { setup: { command: config.size.command, dirs: config.size.dirs, exact: config.size.dirs.length > 0, source: ".faro/config.json → size" }, why: null };
  if (config?.refused.some((r) => r.startsWith("size."))) return { setup: null, why: sizeWhy.badConfig };
  const found = await detectedSize(cwd);
  return found ? { setup: found, why: null } : { setup: null, why: sizeWhy.noBuild };
}

// ── Reading what a build wrote ─────────────────────────────────────────────────────────────────

/** The path under `base`, or null when a part of it that exists is a link: in a copy a link can lead into your folder. */
async function plainPath(base: string, rel: string): Promise<string | null> {
  if (isAbsolute(rel)) return null;
  let at = base;
  let gone = false;
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    // A caller's folder is inside the copy: `..` would read your folder instead of it.
    if (seg === "..") return null;
    at = join(at, seg);
    if (gone) continue;
    const info = await lstat(at).catch(() => null);
    if (!info) gone = true;
    else if (info.isSymbolicLink()) return null;
  }
  return at;
}

export type Listed = { path: string; size: number; mtimeMs: number };
type Budget = { files: number; bytes: number };
type WalkOpts = { halt?: () => void; caps?: Caps; budget?: Budget };

/**
 * The files under `dir` (relative to `root`) that count, in name order, never following a link: a link
 * in the output, or in the path to it, is skipped. `capped` when there are more files or bytes than
 * `caps` allow: what was listed is then not the whole, and the caller says so instead of adding it up.
 * Server-only output isn't walked, and nor is a `server` folder beside a `client` one.
 */
export async function listFiles(root: string, dir: string, o: WalkOpts = {}): Promise<{ files: Listed[]; capped: boolean }> {
  const caps = o.caps ?? CAPS;
  const budget = o.budget ?? { files: 0, bytes: 0 };
  const start = await plainPath(root, dir);
  const out: Listed[] = [];
  const info = start ? await lstat(start).catch(() => null) : null;
  if (!start || !info?.isDirectory()) return { files: out, capped: false };
  const stack = [""];
  while (stack.length) {
    o.halt?.();
    const rel = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = await readdir(rel ? join(start, ...rel.split("/")) : start, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const skipServer = serverSibling(entries.filter((e) => e.isDirectory()).map((e) => e.name));
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!(skipServer && e.name === "server") && counted(`${dir}/${child}`)) stack.push(child);
      } else if (e.isFile() && counted(`${dir}/${child}`)) {
        const st = await lstat(join(start, ...child.split("/"))).catch(() => null);
        if (!st?.isFile()) continue;
        budget.files++;
        budget.bytes += st.size;
        if (budget.files > caps.files || budget.bytes > caps.bytes) return { files: out, capped: true };
        out.push({ path: child, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: out, capped: false };
}

/** Yields to the rest of the daemon: gzip at level 9 of a big file takes a moment and nothing else runs meanwhile. */
const breathe = (): Promise<void> => new Promise((done) => setImmediate(done));

/**
 * Each listed file's size and gzip size, as a browser is sent it: images and fonts that are compressed
 * already go as they are, and a file never grows by being compressed. A file over `caps.file` isn't
 * measured, and is counted in `skipped`. `prefix` puts the folder in front of each path.
 */
export async function measureFiles(root: string, dir: string, files: readonly Listed[], o: { halt?: () => void; caps?: Caps; prefix?: boolean } = {}): Promise<{ built: Built[]; skipped: number }> {
  const caps = o.caps ?? CAPS;
  const built: Built[] = [];
  let skipped = 0;
  for (const f of files) {
    o.halt?.();
    if (f.size > caps.file) {
      skipped++;
      continue;
    }
    let body: Buffer;
    try {
      body = await readFile(join(root, ...dir.split("/"), ...f.path.split("/")));
    } catch {
      // Gone since it was listed: the build's own cleanup.
      continue;
    }
    const gzip = isCompressed(f.path) ? body.length : Math.min(body.length, gzipSync(body, { level: 9 }).length);
    built.push({ path: o.prefix ? `${dir}/${f.path}` : f.path, raw: body.length, gzip });
    await breathe();
  }
  return { built, skipped };
}

/** The files already in the folders before the build ran, by `size:mtime`: only a file the build wrote or rewrote counts. Null when there are too many to tell. */
async function snapshot(root: string, dirs: readonly string[], halt: () => void): Promise<Map<string, string> | null> {
  const seen = new Map<string, string>();
  const budget = { files: 0, bytes: 0 };
  for (const dir of dirs) {
    const listed = await listFiles(root, dir, { halt, caps: { ...CAPS, files: 20_000, bytes: Number.MAX_SAFE_INTEGER }, budget });
    if (listed.capped) return null;
    for (const f of listed.files) seen.set(`${dir}/${f.path}`, `${f.size}:${f.mtimeMs}`);
  }
  return seen;
}

type Wrote = { built: Built[]; dirs: string[]; skipped: number };

/**
 * What the build wrote, from the folders the setup names. With exact folders, those. Otherwise the
 * framework's folders when the build wrote into one, else the first of dist, build or out it wrote into.
 * "none" when nothing it wrote counts, "big" when it wrote more than Faro compares.
 */
async function readWritten(setup: Pick<SizeSetup, "dirs" | "exact">, root: string, before: Map<string, string> | null, halt: () => void): Promise<Wrote | "none" | "big"> {
  const attempt = async (dirs: readonly string[]): Promise<Wrote | "none" | "big"> => {
    const budget = { files: 0, bytes: 0 };
    const found: Array<{ dir: string; files: Listed[] }> = [];
    for (const dir of dirs) {
      const listed = await listFiles(root, dir, { halt, budget });
      if (listed.capped) return "big";
      const files = before ? listed.files.filter((f) => before.get(`${dir}/${f.path}`) !== `${f.size}:${f.mtimeMs}`) : listed.files;
      if (files.length) found.push({ dir, files });
    }
    if (!found.length) return "none";
    const built: Built[] = [];
    let skipped = 0;
    for (const { dir, files } of found) {
      const m = await measureFiles(root, dir, files, { halt, prefix: found.length > 1 });
      built.push(...m.built);
      skipped += m.skipped;
    }
    return { built, dirs: found.map((f) => f.dir), skipped };
  };
  if (setup.exact) return attempt(setup.dirs);
  if (setup.dirs.length) {
    const preferred = await attempt(setup.dirs);
    if (preferred !== "none") return preferred;
  }
  for (const dir of AUTO_DIRS) {
    if (setup.dirs.includes(dir)) continue;
    const one = await attempt([dir]);
    if (one !== "none") return one;
  }
  return "none";
}

// ── One build ──────────────────────────────────────────────────────────────────────────────────

export type SizeCtx = {
  cwd: string;
  /** The commit to compare with: where the branch forked. */
  base: string;
  /** What builds, and the folders it writes: found on your folder, never sent by a client. */
  setup: Pick<SizeSetup, "command" | "dirs" | "exact">;
  /** What the job is doing now, as a code the client words: copy-old, build-old, read-old, copy-new, build-new, read-new. */
  step?: (code: string) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the build in progress is killed at once instead of being waited for. */
  signal?: AbortSignal;
  /** Each build's time limit. */
  timeoutMs?: number;
  /** The changes since `base`, when the caller read them already. */
  changes?: readonly Changed[];
};

type Side = { ok: true; wrote: Wrote; secs: number } | { ok: false; code: "build" | "slow" | "none" | "big"; tail: string; secs: number };

/** Where the copy was, in what the build printed, as `<copy>`: the lines say what failed, not where Faro put the copy. */
async function withoutCopy(output: string, dirs: readonly string[]): Promise<string> {
  const forms = new Set<string>();
  for (const dir of dirs) {
    const real = await realpath(dir).catch(() => "");
    for (const d of [dir, real]) {
      if (d.length < 4) continue;
      forms.add(d);
      forms.add(d.replace(/\\/g, "/"));
      forms.add(d.replace(/\//g, "\\"));
    }
  }
  let out = output;
  // The longest first: the folder it ran in is inside the copy's.
  for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), process.platform === "win32" ? "gi" : "g"), "<copy>");
  return out;
}

/** The build in one copy, and what it wrote. A Stop throws `Stopped`; a build that fails or runs out of time is a result, not an error. */
async function buildIn(ctx: SizeCtx, sandbox: Sandbox, side: "old" | "new"): Promise<Side> {
  const halting = (): void => halt(ctx);
  const watch = [...ctx.setup.dirs, ...(ctx.setup.exact ? [] : AUTO_DIRS.filter((d) => !ctx.setup.dirs.includes(d)))];
  // What the copy already holds there (a committed dist): only what the build writes counts.
  const before = await snapshot(sandbox.runDir, watch, halting);
  halt(ctx);
  ctx.step?.(`build-${side}`);
  const r = await runShell(sandbox.runDir, ctx.setup.command, { timeoutMs: ctx.timeoutMs ?? BUILD_TIMEOUT_MS, env: BUILD_ENV, keep: 256 * 1024, tail: 6000, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  if (r.stopped) throw new Stopped();
  const secs = Math.max(1, Math.round(r.ms / 1000));
  if (r.timedOut) return { ok: false, code: "slow", tail: "", secs };
  if (!r.ok) return { ok: false, code: "build", tail: await withoutCopy(failureTail(r.output), [sandbox.runDir, sandbox.dir]), secs };
  halt(ctx);
  ctx.step?.(`read-${side}`);
  const wrote = await readWritten(ctx.setup, sandbox.runDir, before, halting);
  if (wrote === "none" || wrote === "big") return { ok: false, code: wrote, tail: "", secs };
  return { ok: true, wrote, secs };
}

// ── The comparison ─────────────────────────────────────────────────────────────────────────────

export type SizeCore = {
  verdict: SizeVerdict;
  why: string;
  /** The commit the old code was read from (12 characters). */
  base: string;
  /** The folders that were read. */
  dirs: string[];
  old: Sum;
  now: Sum;
  kinds: KindSum[];
  /** Every file that differs, the biggest change first. */
  changes: Change[];
  counts: { grown: number; shrunk: number; added: number; removed: number };
  skipped: number;
  /** How long each build took, in seconds; null when it wasn't run. */
  secs: { old: number | null; now: number | null };
  failedOn: "old" | "now" | null;
  tail: string;
  /** The id of the files the build ran on (your files). */
  tree: string | null;
};

const zero = (): Sum => ({ files: 0, raw: 0, gzip: 0 });

const FAILED: Record<"old" | "now", Record<"build" | "slow" | "none" | "big", string>> = {
  old: { build: sizeWhy.oldFailed, slow: sizeWhy.oldSlow, none: sizeWhy.oldNone, big: sizeWhy.oldTooBig },
  now: { build: sizeWhy.nowFailed, slow: sizeWhy.nowSlow, none: sizeWhy.nowNone, big: sizeWhy.nowTooBig },
};

/**
 * The old code and your files, each in a copy of its own, the build in each. The setup is the caller's
 * (found on your folder, never from a client), so a test can bypass trust and a caller can't. A
 * build that fails on either side, or writes nothing that counts, is "Couldn't compare": the other
 * build isn't run when the first one already says so.
 */
export async function sizeWith(ctx: SizeCtx): Promise<SizeCore> {
  const base = ctx.base.slice(0, 12);
  const answer = (verdict: SizeVerdict, why: string, more: Partial<SizeCore> = {}): SizeCore => ({ verdict, why, base, dirs: [], old: zero(), now: zero(), kinds: [], changes: [], counts: { grown: 0, shrunk: 0, added: 0, removed: 0 }, skipped: 0, secs: { old: null, now: null }, failedOn: null, tail: "", tree: null, ...more });
  halt(ctx);
  const changes = ctx.changes ?? (await changesSince(ctx.cwd, ctx.base));
  if (!changes.length) return answer("same", sizeWhy.noChanges, { tree: await treeOf(ctx.cwd) });
  if (changes.length > MAX_CHANGES) return answer("unknown", sizeWhy.tooMany);

  // The old code, as it was.
  ctx.step?.("copy-old");
  let before: Side;
  const old = await createSandbox(ctx.cwd, ctx.base);
  try {
    before = await buildIn(ctx, old, "old");
  } finally {
    await old.dispose();
  }
  if (!before.ok) return answer("unknown", FAILED.old[before.code], { failedOn: "old", tail: before.tail, secs: { old: before.secs, now: null } });

  // Your files as they are: the old code with every change laid over it.
  halt(ctx);
  ctx.step?.("copy-new");
  let after: Side;
  let tree: string | null = null;
  const now = await createSandbox(ctx.cwd, ctx.base);
  try {
    await now.overlay(overlayOf(changes));
    // Its id is taken before the build runs, so what the build writes into the copy isn't in it.
    tree = await now.tree();
    after = await buildIn(ctx, now, "new");
  } finally {
    await now.dispose();
  }
  const secs = { old: before.secs, now: after.secs };
  if (!after.ok) return answer("unknown", FAILED.now[after.code], { failedOn: "now", tail: after.tail, secs, tree });

  if (before.wrote.dirs.join("\n") !== after.wrote.dirs.join("\n")) return answer("unknown", sizeWhy.differentDirs, { secs, tree, dirs: after.wrote.dirs });
  const diff = diffBuilds(before.wrote.built, after.wrote.built);
  const skipped = before.wrote.skipped + after.wrote.skipped;
  // Only maps, licenses and server output: the build wrote nothing a browser downloads.
  if (!diff.old.files) return answer("unknown", sizeWhy.oldNone, { failedOn: "old", secs, tree, skipped });
  if (!diff.now.files) return answer("unknown", sizeWhy.nowNone, { failedOn: "now", secs, tree, skipped });
  const verdict = sizeVerdict(diff.old, diff.now);
  const { grown, shrunk, added, removed } = diff.counts;
  return { ...answer(verdict, sizeWhy[verdict]), dirs: after.wrote.dirs, old: diff.old, now: diff.now, kinds: diff.kinds, changes: diff.changes, counts: { grown, shrunk, added, removed }, skipped, secs, tree };
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "sizeResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last compared. */
export function noteSize(cwd: string, record: SizeRecord): void {
  const all = stored();
  all[normPath(cwd)] = record;
  const keys = Object.keys(all);
  if (keys.length > FOLDERS_KEPT) {
    const at = (key: string): string => String((all[key] as { at?: unknown } | undefined)?.at ?? "");
    for (const key of keys.sort((a, b) => (at(a) < at(b) ? -1 : 1)).slice(0, keys.length - FOLDERS_KEPT)) delete all[key];
  }
  faroState.set(RESULTS_KEY, JSON.parse(JSON.stringify(all)));
}

/**
 * The last result for a folder, with `tree`: the id of the files it ran on (`treeOf` in lab.ts). The
 * result is about those files; compare `tree` with `treeOf(cwd)` to know whether they are still the
 * ones. For a "Checked by Faro" line: `verdict` is "same", "bigger", "smaller" or "unknown", `old.gzip`
 * and `now.gzip` are the two downloads in bytes, `changes` the files that differ (the biggest first),
 * and `sizeSummary(record)` in shared/size.ts is the line.
 */
export function latestSize(cwd: string): SizeRecord | null {
  const parsed = sizeRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; step: { code: string }; stopRequested: boolean; abort: AbortController };

export type SizeDeps = {
  /** The lab's gate, so a build comparison and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type SizeWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerSize(server: PluginServerContext, deps: SizeDeps = {}): SizeWire {
  const gate = deps.gate ?? new LabGate(1);
  const jobs = new Map<string, Job>();
  let disposed = false;

  /** Runs `work` as the folder's job: one per repository through the lab's gate, polled by the panel. */
  const start = async (cwd: string, work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already comparing builds here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), step: { code: "copy-old" }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: size:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Building your project twice, in throwaway copies. Your files aren't touched." };
  };

  /** A result, kept within the card's own limits so a long path or command can't make it unreadable. */
  const keep = (cwd: string, o: { setup: SizeSetup; at: string }, core: SizeCore): void => {
    const changes = core.changes.slice(0, CHANGES_KEPT).map((c) => ({ ...c, name: redactSecrets(c.name).slice(0, 400) }));
    const record: SizeRecord = {
      at: o.at,
      base: core.base,
      command: redactSecrets(o.setup.command).slice(0, 400),
      source: o.setup.source.slice(0, 200),
      dirs: core.dirs.slice(0, 4).map((d) => redactSecrets(d).slice(0, 200)),
      verdict: core.verdict,
      why: core.why.slice(0, 400),
      old: core.old,
      now: core.now,
      kinds: core.kinds.slice(0, 8),
      changes,
      changesTotal: core.changes.length,
      counts: core.counts,
      skipped: core.skipped,
      secs: core.secs,
      failedOn: core.failedOn,
      tail: redactSecrets(core.tail).slice(0, 3000),
      tree: core.tree,
      canTell: false,
    };
    record.canTell = sizeTell(record) !== null;
    try {
      noteSize(cwd, sizeRecord.parse(record));
    } catch (error) {
      console.error("Faro: size result:", error);
    }
  };

  const ctxOf = (cwd: string, base: string, setup: SizeSetup, job: Job): SizeCtx => ({
    cwd,
    base,
    setup,
    step: (code) => void (job.step = { code }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the build in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  server.handle(sizeRun, async ({ cwd }) => {
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    // You tapped Compare builds with the command in view on the Checks tab: it is found again here, on the daemon.
    const { setup, why } = await sizeSetup(cwd).catch(() => ({ setup: null as SizeSetup | null, why: sizeWhy.noBuild as string | null }));
    if (!setup) return { ok: false, message: why ?? sizeWhy.noBuild };
    const base = await baseRef(cwd);
    if (!base) return { ok: false, message: sizeWhy.noMain };
    return start(cwd, async (job) => {
      const meta = { setup, at: new Date().toISOString() };
      try {
        keep(cwd, meta, await sizeWith(ctxOf(cwd, base, setup, job)));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, meta, { verdict: "unknown", why: `Faro couldn't finish: ${firstLine(error) || sizeWhy.noCopy}`, base: base.slice(0, 12), dirs: [], old: zero(), now: zero(), kinds: [], changes: [], counts: { grown: 0, shrunk: 0, added: 0, removed: 0 }, skipped: 0, secs: { old: null, now: null }, failedOn: null, tail: "", tree: null });
        throw error;
      }
    });
  });

  server.handle(sizeStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The build in progress is killed now, its copy removed, and the run ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(sizeState, async ({ cwd }) => {
    const found = await sizeSetup(cwd).catch(() => ({ setup: null as SizeSetup | null, why: sizeWhy.noBuild as string | null }));
    const job = jobs.get(normPath(cwd)) ?? null;
    return {
      setup: found.setup ? { command: found.setup.command, dirs: found.setup.dirs, exact: found.setup.exact, source: found.setup.source } : null,
      why: found.setup ? null : found.why,
      job: job ? { startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null,
      result: latestSize(cwd),
    };
  });

  // Tell the agent: the files that grew, sent now or queued for the end of its turn, once.
  server.handle(sizeTellRpc, async ({ cwd, agentId }, { paseo }: { paseo: PaseoApi }) => {
    const result = latestSize(cwd);
    if (!result) return { ok: false, message: "There is no result to send.", queued: false };
    const body = sizeTell(result);
    if (!body) return { ok: false, message: "This result has nothing to tell the agent.", queued: false };
    // Through the same send and queue Fix and the lab's Tell use.
    const via = fixDepsOf(paseo);
    const message = redactSecrets(body);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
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
