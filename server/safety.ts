/**
 * What the safety checks need from the machine, read with git and the file system: both versions
 * of the manifests a branch changed (and the lockfile and installed packages to compare a new
 * dependency with), the agent instruction files at HEAD, and, only when you tap it, npm's public
 * registry. Parsing is in shared/safety.ts and shared/deps.ts; nothing here starts a model or
 * sends anything off the machine except that one tap.
 */
import { lstat, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git } from "./git";
import { runShell, type ShellRun } from "./shell";
import { LOCKFILES, describeDep, hasInstallScript, lockMentions, manifestEco, newDeps, parseManifest, parseNpmView, validNpmName, type DepFinding, type RegistryAnswer } from "../shared/deps";
import { agentFilesOf, isAgentFile, scanAgentText, type AgentFile, type AgentNote } from "../shared/safety";
import type { FileDiff } from "../shared/hardchecks";

const MAX_BYTES = 400 * 1024;
const MAX_MANIFESTS = 10;
const MAX_DEPS = 60;

const posix = (path: string): string => path.replace(/\\/g, "/");

/** `path` inside `root`, or null for one that climbs out with `..` or names another drive. */
function under(root: string, path: string): string | null {
  const base = resolve(root);
  const full = resolve(base, path);
  const rel = relative(base, full);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) ? full : null;
}

/** `path` inside `root` with every symlink resolved, or null when it leaves the project. */
async function realUnder(root: string, path: string): Promise<string | null> {
  const full = under(root, path);
  if (!full) return null;
  try {
    const base = await realpath(root);
    const real = await realpath(full);
    const rel = relative(base, real);
    return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) ? real : null;
  } catch {
    return null;
  }
}

/**
 * A file's text from disk, or "" when it isn't there, is too big to be a manifest, or is a symlink.
 * When `root` is given, a symlinked parent folder or file that points outside it is refused too:
 * `lstat` alone only checks the last component.
 */
async function diskText(path: string, max = MAX_BYTES, root?: string): Promise<string> {
  try {
    const real = root ? await realUnder(root, path) : path;
    if (!real) return "";
    const info = await lstat(real);
    if (!info.isFile() || info.size > max) return "";
    return await readFile(real, "utf8");
  } catch {
    return "";
  }
}

/** A file as it was at `ref`, or "" when it wasn't there (a new file). */
async function gitText(cwd: string, ref: string | null, path: string, run: typeof git): Promise<string> {
  if (!ref) return "";
  try {
    const text = await run(cwd, ["show", `${ref}:${path}`], { timeout: 8000 });
    return text.length > MAX_BYTES ? "" : text;
  } catch {
    return "";
  }
}

/** The repository's top folder, where a diff's paths start; the folder itself when git can't say. */
async function topOf(cwd: string, run: typeof git): Promise<string> {
  try {
    const top = (await run(cwd, ["rev-parse", "--show-toplevel"])).trim();
    return top || cwd;
  } catch {
    return cwd;
  }
}

/** The commit a file's "before" is read from: the fork point, or HEAD when the branch has none. */
async function beforeRef(cwd: string, base: string | null, run: typeof git): Promise<string | null> {
  if (base) return base;
  try {
    const head = (await run(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])).trim();
    return head || null;
  } catch {
    return null;
  }
}

// ── 3. New dependencies ────────────────────────────────────────────────────────────────────────

/**
 * A diff can mix two conventions: `git diff` writes paths from the repository's top, while
 * `git ls-files --others` (the untracked files) writes them from the folder git ran in. When the
 * agent works in a subfolder, a bare `package.json` is that folder's, not the root's.
 */
function cwdPrefix(top: string, cwd: string): string {
  const rel = posix(relative(resolve(top), resolve(cwd)));
  return rel && rel !== "." && rel !== ".." && !rel.startsWith("../") ? `${rel}/` : "";
}

/** Whether a diff path came from an untracked file, which is relative to `cwd` rather than `top`. */
function fromCwd(path: string, prefix: string): boolean {
  if (!prefix) return false;
  const p = posix(path);
  return process.platform === "win32" ? !p.toLowerCase().startsWith(prefix.toLowerCase()) : !p.startsWith(prefix);
}

/** The folders from the manifest's own up to the top, nearest first: a monorepo keeps one lockfile at the root. */
function ancestors(top: string, manifest: string): string[] {
  const full = under(top, manifest);
  if (!full) return [];
  const root = resolve(top);
  const dirs: string[] = [];
  let dir = dirname(full);
  for (let i = 0; i < 12; i++) {
    dirs.push(dir);
    if (posix(dir).toLowerCase() === posix(root).toLowerCase()) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return dirs;
}

type Lock = { kind: (typeof LOCKFILES)[number]["kind"]; text: string };

async function lockFor(dirs: readonly string[], root: string): Promise<Lock | null> {
  for (const dir of dirs) {
    for (const { file, kind } of LOCKFILES) {
      const text = await diskText(join(dir, file), 12 * 1024 * 1024, root);
      if (text) return { kind, text };
    }
  }
  return null;
}

async function installedScripts(dirs: readonly string[], name: string, root: string): Promise<boolean> {
  // The name comes from the branch's manifest: only npm's grammar may become path segments.
  if (!validNpmName(name)) return false;
  for (const dir of dirs) {
    const text = await diskText(join(dir, "node_modules", ...name.split("/"), "package.json"), 256 * 1024, root);
    if (text) return hasInstallScript(text);
  }
  return false;
}

/**
 * The packages the branch adds to its manifests, each with what is odd about it. Both versions of
 * every changed manifest are read (the fork point and the working tree), so a package that moved
 * between sections isn't new. `light` skips the lockfile and node_modules reads: enough to decide
 * whether a lookalike holds the merge.
 */
export async function readDeps(cwd: string, files: readonly FileDiff[], base: string | null, run: typeof git = git, opts: { light?: boolean } = {}): Promise<DepFinding[]> {
  const manifests = files.filter((f) => f.status !== "D" && manifestEco(f.path)).slice(0, MAX_MANIFESTS);
  if (!manifests.length) return [];
  const top = await topOf(cwd, run);
  const ref = await beforeRef(cwd, base, run);
  const prefix = cwdPrefix(top, cwd);
  const out: DepFinding[] = [];
  const seen = new Set<string>();
  for (const f of manifests) {
    const path = posix(f.path);
    // Untracked paths are relative to `cwd`; a tracked diff path is relative to the top.
    const untracked = fromCwd(path, prefix);
    const repoPath = untracked ? `${prefix}${path}` : path;
    const cwdPath = prefix && repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : path;
    const atTop = under(top, repoPath);
    const atCwd = under(cwd, cwdPath);
    const now = untracked
      ? (atCwd && (await diskText(atCwd, MAX_BYTES, cwd))) || (atTop && (await diskText(atTop, MAX_BYTES, top))) || ""
      : (atTop && (await diskText(atTop, MAX_BYTES, top))) || (atCwd && (await diskText(atCwd, MAX_BYTES, cwd))) || "";
    if (!now) continue;
    // A new file has no earlier version; a rename's is under its old name.
    const beforePath = posix(f.from ?? f.path);
    const before = f.status === "A" ? "" : await gitText(cwd, ref, fromCwd(beforePath, prefix) ? `${prefix}${beforePath}` : beforePath, run);
    const added = newDeps(parseManifest(repoPath, before), parseManifest(repoPath, now));
    if (!added.length) continue;
    const dirs = ancestors(top, repoPath);
    const lock = opts.light ? null : await lockFor(dirs, top);
    for (const dep of added) {
      const info = describeDep(dep, repoPath);
      if (seen.has(info.key)) continue;
      seen.add(info.key);
      const npm = dep.eco === "npm";
      // Only a package the registry is expected to serve can be "never installed": not a path, not a workspace.
      const fromRegistry = npm && !info.unpinned && !/^workspace:/.test(dep.spec) && dep.how === "new";
      out.push({
        ...info,
        notInLock: !!lock && fromRegistry && !lockMentions(lock.kind, lock.text, dep.real ?? dep.name),
        installScript: npm && !opts.light ? await installedScripts(dirs, dep.real ?? dep.name, top) : false,
      });
      if (out.length >= MAX_DEPS) return out;
    }
  }
  return out;
}

// ── Check the registry (npm only, on a tap) ────────────────────────────────────────────────────

export type RegistryResult = RegistryAnswer & { checked: boolean; message: string };

/**
 * npm's public registry on one package: `npm view <name> name time.created repository.url --json`.
 * The name is checked against npm's grammar first (it can't start with `-` or hold anything a shell
 * reads), so the command line is fixed words and one safe name. Run from a neutral folder so a
 * repository's own .npmrc can't point it somewhere else. Sends the package name to the registry:
 * only ever started by a tap.
 */
export async function registryLookup(name: string, eco: string, run: (cwd: string, command: string, o: { timeoutMs: number; env: Record<string, string> }) => Promise<ShellRun> = runShell, now = Date.now()): Promise<RegistryResult> {
  const none = { exists: null, created: null, ageDays: null, fresh: false, repository: null, error: null } as const;
  if (eco !== "npm") return { ...none, checked: false, message: "Only npm packages can be checked for now." };
  const trimmed = name.trim();
  if (!validNpmName(trimmed)) return { ...none, checked: false, message: "That isn't a valid npm package name." };
  const result = await run(tmpdir(), `npm view ${trimmed} name time.created repository.url --json`, {
    timeoutMs: 25_000,
    env: { npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_loglevel: "error" },
  });
  const answer = parseNpmView(result.output, now);
  if (result.timedOut) return { ...none, checked: true, message: "The registry took too long." };
  if (answer.error) return { ...answer, checked: true, message: answer.error };
  if (answer.exists === false) return { ...answer, checked: true, message: "It isn't on the npm registry: it may not exist." };
  if (answer.exists === null) return { ...answer, checked: true, message: "The registry didn't answer." };
  const when = answer.created ? answer.created.slice(0, 10) : "an unknown date";
  const message = answer.fresh ? `Exists, first published ${when}: new on the registry.` : `Exists, first published ${when}.`;
  return { ...answer, checked: true, message };
}

// ── 4. Agent instruction files ─────────────────────────────────────────────────────────────────

/** The instruction files among the branch's files, each with what is notable in what it added (JSON ones compared with how they were). */
export async function readAgentFiles(cwd: string, files: readonly FileDiff[], base: string | null, hiddenPaths: ReadonlySet<string>, run: typeof git = git): Promise<AgentFile[]> {
  const mine = files.filter((f) => isAgentFile(f.path));
  if (!mine.length) return [];
  const top = await topOf(cwd, run);
  const ref = await beforeRef(cwd, base, run);
  const prefix = cwdPrefix(top, cwd);
  const texts = new Map<string, { before: string; after: string }>();
  for (const f of mine.slice(0, 12)) {
    if (f.status === "D" || !/\.json$/i.test(f.path)) continue;
    const path = posix(f.path);
    const untracked = fromCwd(path, prefix);
    const repoPath = untracked ? `${prefix}${path}` : path;
    const cwdPath = prefix && repoPath.startsWith(prefix) ? repoPath.slice(prefix.length) : path;
    const atTop = under(top, repoPath);
    const atCwd = under(cwd, cwdPath);
    const after = untracked
      ? (atCwd && (await diskText(atCwd, 200 * 1024, cwd))) || (atTop && (await diskText(atTop, 200 * 1024, top))) || ""
      : (atTop && (await diskText(atTop, 200 * 1024, top))) || (atCwd && (await diskText(atCwd, 200 * 1024, cwd))) || "";
    const beforePath = posix(f.from ?? f.path);
    const before = f.status === "A" ? "" : await gitText(cwd, ref, fromCwd(beforePath, prefix) ? `${prefix}${beforePath}` : beforePath, run);
    texts.set(f.path, { before, after });
  }
  return agentFilesOf(mine, hiddenPaths, texts);
}

export type AgentScan = { files: string[]; findings: Array<AgentNote & { path: string }>; at: string };

const SCAN_FILES = 40;

/** Every agent instruction file at HEAD, read with git, scanned for the same patterns as the diff. Reads only. */
export async function scanAgentFiles(cwd: string, run: typeof git = git, now = new Date()): Promise<AgentScan> {
  let listed = "";
  try {
    listed = await run(cwd, ["ls-tree", "-r", "--name-only", "--full-tree", "-z", "HEAD"], { timeout: 10_000 });
  } catch {
    return { files: [], findings: [], at: now.toISOString() };
  }
  const paths = listed.split("\0").filter((p) => p && isAgentFile(p)).slice(0, SCAN_FILES);
  const findings: AgentScan["findings"] = [];
  for (const path of paths) {
    const text = await gitText(cwd, "HEAD", path, run);
    for (const n of scanAgentText(path, text.slice(0, 200 * 1024))) findings.push({ ...n, path });
  }
  return { files: paths, findings: findings.slice(0, 80), at: now.toISOString() };
}
