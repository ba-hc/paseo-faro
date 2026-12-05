/**
 * Repo files that carry commands or instructions (`.faro/check`, `.faro/config.json`) are only
 * used once you trust them. A cloned repo could otherwise put `npm test && curl … | sh` in
 * `.faro/check`, and agents in full-access mode would run it; or put prompt injection in the
 * rules. Trust is per folder and per content: the SHA-256 of both files. Any edit, by you or an
 * agent, asks again. Nothing is read from the repo to decide this, only from Faro's own file.
 *
 * Trust is decided on the bytes that are then used: `trustState` reads the files once, and the
 * caller parses that same buffer, so a file swapped between the hash and the read can't slip in.
 * A worktree shares its repo's decision when its files are the same (or it has none and the main
 * checkout has them). And a check Faro found itself (package.json, a Makefile, Cargo.toml) runs
 * on the daemon only after you allowed that command for the repo: `allowCheck`.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { writeFileAtomic } from "./atomic";
import { normPath } from "../shared/path";

export const TRUSTED_FILES = [".faro/check", ".faro/config.json"] as const;
/** The most Faro reads of a command file, here and in check.ts / project.ts. A bigger one is never trusted. */
export const COMMAND_FILE_MAX_BYTES = 64 * 1024;
const MAX_BYTES = COMMAND_FILE_MAX_BYTES;

/** `check`: a detected check you allowed Faro to run here; `hash` is "" when the repo has no .faro files. */
type Store = Record<string, { hash: string; at: string; check?: string }>;

let file: string | null = null;
let store: Store = {};
let loaded: Promise<void> | null = null;

const key = normPath;

let generation = 0;

const canon = new Map<string, string>();
/** The OS's own resolution: on Windows it expands 8.3 names, which the JS realpath leaves alone. */
const realpathNative = promisify(realpath.native);

/**
 * The real path of `path`, resolving the deepest folder that exists and keeping the rest: a file
 * that doesn't exist yet still gets its parent's real path, so a symlinked parent can't hide an
 * escape. Falls back to the lexical path when even the root can't be resolved.
 */
export async function realOf(path: string): Promise<string> {
  let at = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await realpathNative(at);
      return rest.length ? join(real, ...rest) : real;
    } catch {
      const up = dirname(at);
      if (up === at) return resolve(path);
      rest.unshift(basename(at));
      at = up;
    }
  }
}

/** `path` under `root` after resolving symlinks, or null when its real path leaves root. */
export async function realUnder(root: string, path: string): Promise<string | null> {
  const base = resolve(root);
  const full = resolve(base, path);
  // Prefix with a separator, case-insensitive on Windows: a sibling with the same prefix is outside.
  const inside = (parent: string, target: string): boolean => {
    const p = normPath(parent);
    const t = normPath(target);
    return t === p || t.startsWith(`${p}/`);
  };
  if (!inside(base, full)) return null;
  const [realBase, real] = await Promise.all([realOf(base), realOf(full)]);
  return inside(realBase, real) ? real : null;
}

/**
 * A folder's key in the store: its real path, so one folder is one entry however it's named. On
 * Windows a temp folder can come as `C:\Users\RUNNER~1\…` while git reports the long name; a
 * symlinked folder (macOS's /var → /private/var) has two names too. Resolved once per name.
 */
async function keyOf(cwd: string): Promise<string> {
  const given = key(cwd);
  const hit = canon.get(given);
  if (hit) return hit;
  const real = key(await realpathNative(cwd).catch(() => cwd));
  if (canon.size > 500) canon.clear();
  canon.set(given, real);
  return real;
}

type Entry = Store[string];

/** The decision for a folder; one an older Faro saved under the name it was given still counts. */
async function entryOf(cwd: string): Promise<Entry | undefined> {
  return store[await keyOf(cwd)] ?? store[key(cwd)];
}

/** Updates a folder's decision under its real path, moving one saved under another name. */
async function put(cwd: string, change: { hash?: string; check?: string }): Promise<void> {
  const k = await keyOf(cwd);
  const given = key(cwd);
  const prev = store[k] ?? store[given];
  if (given !== k) delete store[given];
  store[k] = { ...prev, hash: change.hash ?? prev?.hash ?? "", at: new Date().toISOString(), ...(change.check !== undefined ? { check: change.check } : {}) };
}

/** Forgets a folder's decision under every name it may be saved as. */
async function drop(cwd: string): Promise<void> {
  delete store[await keyOf(cwd)];
  delete store[key(cwd)];
}

/** Persist decisions to `path` (Faro's own folder, never the repo). Until then they live in memory. */
export function enableTrust(path: string): Promise<void> {
  if (file === path && loaded) return loaded;
  file = path;
  loaded = (async () => {
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as Store;
      if (raw && typeof raw === "object") store = { ...raw, ...store };
    } catch {
      // No file yet.
    }
    generation++;
  })();
  return loaded;
}

/**
 * One command file, read with a hard cap: `null` when it is absent (or not a regular file), `"big"`
 * when it is over 64 KB. A clone can put a sparse file of any size at `.faro/check`; reading it
 * whole first and checking its length after would let that file decide how much memory the daemon
 * uses. The cap is applied to the bytes actually read, not to a `stat` that a symlink or another
 * process can change in between, so a file that grew after the check is still never trusted.
 */
async function readCapped(path: string): Promise<Buffer | "big" | null> {
  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    // A folder, a FIFO or a device is not a command file Faro can hash and show.
    if (!info.isFile()) return null;
    if (info.size > MAX_BYTES) return "big";
    const body = Buffer.allocUnsafe(MAX_BYTES + 1);
    let read = 0;
    while (read <= MAX_BYTES) {
      const { bytesRead } = await handle.read(body, read, MAX_BYTES + 1 - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return read > MAX_BYTES ? "big" : body.subarray(0, read);
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

type TrustedFiles = { files: Array<{ name: string; body: Buffer }>; oversized: string[] };

/** The command files of one folder, read once: their bytes when they fit, and the ones too big to trust. */
async function readTrustedFiles(cwd: string): Promise<TrustedFiles> {
  const files: TrustedFiles["files"] = [];
  const oversized: string[] = [];
  for (const name of TRUSTED_FILES) {
    const body = await readCapped(join(cwd, name));
    if (body === "big") oversized.push(name);
    else if (body) files.push({ name, body });
  }
  return { files, oversized };
}

/** The command files the trust hash covers, with their bytes: present and at most 64 KB. */
export async function readCommandFiles(cwd: string): Promise<Array<{ name: string; body: Buffer }>> {
  return (await readTrustedFiles(cwd)).files;
}

/**
 * Command files that exist but are over 64 KB. The hash can't cover them, so they are never
 * trusted: otherwise a 65 KB `.faro/check` (a command on line 1, padding after) would look like
 * "no command files" and pass as trusted.
 */
export async function oversizedCommandFiles(cwd: string): Promise<string[]> {
  return (await readTrustedFiles(cwd)).oversized;
}

const tooBig = (names: string[]) => new Error(`${names.join(" and ")} ${names.length > 1 ? "are" : "is"} over 64 KB; Faro won't trust ${names.length > 1 ? "them" : "it"}. Shorten it first.`);

/**
 * The bytes a file is trusted by. A Windows worktree with core.autocrlf=true reads the same file as
 * CRLF while its main checkout has LF; trust is about what the file says, not which checkout wrote it.
 */
const trustedBody = (body: Buffer): Buffer => (body.includes("\r\n") ? Buffer.from(body.toString("utf8").replace(/\r\n/g, "\n"), "utf8") : body);

/**
 * The trust hash of a set of command files, in TRUSTED_FILES order. Line endings don't count. Each
 * file is `name\0<byte length>\0body`: the length says where the body ends, so no body can carry
 * another file's header inside it and hash the same as the two files apart.
 */
export function hashCommandFiles(files: ReadonlyArray<{ name: string; body: Buffer }>): string {
  const hash = createHash("sha256");
  for (const name of TRUSTED_FILES) {
    const f = files.find((x) => x.name === name);
    if (!f) continue;
    const body = trustedBody(f.body);
    hash.update(`${name}\0${body.length}\0`).update(body);
  }
  return hash.digest("hex");
}

/** What Faro hashed up to 2.0: `name\0body\0` with no length. A body holding a NUL could pass for two files. */
function legacyHash(files: ReadonlyArray<{ name: string; body: Buffer }>): string {
  const hash = createHash("sha256");
  for (const name of TRUSTED_FILES) {
    const f = files.find((x) => x.name === name);
    if (f) hash.update(`${name}\0`).update(trustedBody(f.body)).update("\0");
  }
  return hash.digest("hex");
}

/** The repo's command files, as they are now; null when it has none. */
export async function repoFiles(cwd: string): Promise<{ files: string[]; hash: string } | null> {
  const read = await readCommandFiles(cwd);
  return read.length ? { files: read.map((f) => f.name), hash: hashCommandFiles(read) } : null;
}

const exec = promisify(execFile);
const homes = new Map<string, string | null>();

/**
 * The main checkout of a linked worktree (where its `.git` common dir lives), or null for a main
 * checkout, a plain folder or a bare-repo setup. Asked once per folder: a worktree stays one.
 */
export async function mainCheckout(cwd: string): Promise<string | null> {
  const k = key(cwd);
  if (homes.has(k)) return homes.get(k)!;
  let main: string | null = null;
  try {
    const { stdout } = await exec("git", ["rev-parse", "--git-common-dir", "--git-dir"], { cwd, timeout: 5000, windowsHide: true });
    const [common, dir] = stdout.trim().split(/\r?\n/).map((p) => resolve(cwd, p.trim()));
    if (common && dir && key(common) !== key(dir) && basename(common) === ".git") main = dirname(common);
  } catch {
    // Not a repo, or no git: a folder of its own.
  }
  if (homes.size > 500) homes.clear();
  homes.set(k, main);
  return main;
}

export type TrustState = {
  /** The command files that count, read once: Faro uses these bytes, never a second read. */
  files: Array<{ name: string; body: Buffer }>;
  /** Command files over 64 KB: never trusted. */
  oversized: string[];
  /** Where `files` came from: the folder itself, or a worktree's main checkout when it has none of its own. */
  home: string;
  hash: string | null;
  trusted: boolean;
};

/**
 * The folder's command files and whether you trusted them, from one read. A worktree with no
 * .faro files of its own reads its main checkout's; one with its own is trusted when the main
 * checkout's identical files are.
 */
export async function trustState(cwd: string): Promise<TrustState> {
  await loaded;
  const { home, files, oversized, main } = await commandHome(cwd);
  const hash = files.length ? hashCommandFiles(files) : null;
  const trusted = oversized.length === 0 && (hash === null || (await holds(home, files, hash)) || (!!main && (await holds(main, files, hash))));
  return { files, oversized, home, hash, trusted };
}

/**
 * Whether a folder's saved decision covers these files. A decision saved by an older Faro holds the
 * old, unframed hash: it still counts when these files hash to it that way and none holds a NUL
 * byte (the only way two different file sets share that hash), and is saved again under the new
 * one, so nobody is asked twice. With a NUL in any file it counts for nothing.
 */
async function holds(at: string, files: ReadonlyArray<{ name: string; body: Buffer }>, hash: string): Promise<boolean> {
  const saved = (await entryOf(at))?.hash;
  if (!saved) return false;
  if (saved === hash) return true;
  if (saved !== legacyHash(files) || files.some((f) => f.body.includes(0))) return false;
  await put(at, { hash });
  await save();
  return true;
}

/**
 * Where a folder's command files come from, read once: the folder itself, or, for a worktree with
 * none of its own, its main checkout's. The trust card, Inspect files and Trust all read this, so
 * what you trust from a worktree's panel is what its card showed.
 */
async function commandHome(cwd: string): Promise<{ home: string; files: Array<{ name: string; body: Buffer }>; oversized: string[]; main: string | null }> {
  // One read: the same bytes decide what the card shows, what the hash covers and whether an
  // oversized file makes the repo untrusted.
  const own = await readTrustedFiles(cwd);
  const main = await mainCheckout(cwd);
  if (main && !own.files.length && !own.oversized.length) {
    const theirs = await readTrustedFiles(main);
    if (theirs.files.length || theirs.oversized.length) return { home: main, ...theirs, main };
  }
  return { home: cwd, ...own, main };
}

/** True when the repo has no command files, or you trusted exactly these contents. Fails closed on a file over 64 KB. */
export async function isTrusted(cwd: string): Promise<boolean> {
  return (await trustState(cwd)).trusted;
}

/**
 * Trust the repo's command files as they are now. Returns what was trusted. From a worktree with
 * no .faro files of its own, that is its main checkout's, the ones its card shows.
 */
export async function trustRepo(cwd: string): Promise<string[]> {
  await loaded;
  const { home, files, oversized } = await commandHome(cwd);
  if (oversized.length) throw tooBig(oversized);
  if (!files.length) return [];
  await put(home, { hash: hashCommandFiles(files) });
  await save();
  return files.map((f) => f.name);
}

/**
 * The detected check (`npm test`, `make check`, `cargo test`…) you allowed Faro to run in this
 * repo, if any. Shared by the repo's worktrees.
 */
export async function allowedCheck(cwd: string): Promise<string | null> {
  await loaded;
  const main = await mainCheckout(cwd);
  return (await entryOf(cwd))?.check ?? (main ? (await entryOf(main))?.check : undefined) ?? null;
}

/** Lets Faro run `command`, the check it detected, here and in this repo's worktrees. */
export async function allowCheck(cwd: string, command: string): Promise<void> {
  await loaded;
  await put((await mainCheckout(cwd)) ?? cwd, { check: command });
  await save();
}

/**
 * Trust the command files only while they still hash to `hash`: the contents the caller wrote or
 * showed. Anything edited in between stays untrusted. Returns what was trusted, or null.
 */
export async function trustIfUnchanged(cwd: string, hash: string): Promise<string[] | null> {
  await loaded;
  const { home, files, oversized } = await commandHome(cwd);
  if (oversized.length) throw tooBig(oversized);
  if (!files.length || hashCommandFiles(files) !== hash) return null;
  await put(home, { hash });
  await save();
  return files.map((f) => f.name);
}

/** The hash you last trusted for this folder, if any. */
export async function trustedHash(cwd: string): Promise<string | null> {
  await loaded;
  return (await entryOf(cwd))?.hash || null;
}

/** Stop trusting this folder: its .faro files and any check you allowed (for the whole repo, from a worktree). */
export async function forgetTrust(cwd: string): Promise<void> {
  await loaded;
  await drop(cwd);
  const main = await mainCheckout(cwd);
  if (main) await drop(main);
  await save();
}

/** Bumped on every trust change, so caches of what trust decides (the check) drop at once. */
export function trustGeneration(): number {
  return generation;
}

async function save(): Promise<void> {
  generation++;
  if (!file) return;
  try {
    await writeFileAtomic(file, JSON.stringify(store, null, 1));
  } catch (error) {
    console.error("Faro: trust:", error);
  }
}

/**
 * A command safe to put in a system prompt and run: one line, no backticks or control characters,
 * at most 400 characters. Anything else is refused rather than rewritten, since rewriting would
 * change what runs.
 */
export function safeCommand(command: string | null | undefined): string | null {
  if (!command) return null;
  const line = command.trim();
  // eslint-disable-next-line no-control-regex
  if (!line || line.length > 400 || /[`\u0000-\u001f\u007f]/.test(line)) return null;
  return line;
}

/** Tests. */
export function resetTrust(): void {
  store = {};
  file = null;
  loaded = null;
  homes.clear();
  canon.clear();
  generation++;
}
