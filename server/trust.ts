/**
 * Repo files that carry commands or instructions (`.faro/check`, `.faro/config.json`) are only
 * used once you trust them. A cloned repo could otherwise put `npm test && curl … | sh` in
 * `.faro/check`, and agents in full-access mode would run it; or put prompt injection in the
 * rules. Trust is per folder and per content: the SHA-256 of both files. Any edit, by you or an
 * agent, asks again. Nothing is read from the repo to decide this, only from Faro's own file.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const TRUSTED_FILES = [".faro/check", ".faro/config.json"] as const;
const MAX_BYTES = 64 * 1024;

type Store = Record<string, { hash: string; at: string }>;

let file: string | null = null;
let store: Store = {};
let loaded: Promise<void> | null = null;

const key = (cwd: string) => {
  const slashed = cwd.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
};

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
  })();
  return loaded;
}

/** The repo's command files, as they are now; null when it has none. */
export async function repoFiles(cwd: string): Promise<{ files: string[]; hash: string } | null> {
  const hash = createHash("sha256");
  const files: string[] = [];
  for (const name of TRUSTED_FILES) {
    try {
      const body = await readFile(join(cwd, name));
      if (body.length > MAX_BYTES) continue;
      files.push(name);
      hash.update(`${name}\0`).update(body).update("\0");
    } catch {
      // Absent.
    }
  }
  return files.length ? { files, hash: hash.digest("hex") } : null;
}

/** True when the repo has no command files, or you trusted exactly these contents. */
export async function isTrusted(cwd: string): Promise<boolean> {
  await loaded;
  const now = await repoFiles(cwd);
  if (!now) return true;
  return store[key(cwd)]?.hash === now.hash;
}

/** Trust the repo's command files as they are now. Returns what was trusted. */
export async function trustRepo(cwd: string): Promise<string[]> {
  await loaded;
  const now = await repoFiles(cwd);
  if (!now) return [];
  store[key(cwd)] = { hash: now.hash, at: new Date().toISOString() };
  await save();
  return now.files;
}

export async function forgetTrust(cwd: string): Promise<void> {
  await loaded;
  delete store[key(cwd)];
  await save();
}

async function save(): Promise<void> {
  if (!file) return;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(store, null, 1), "utf8");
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
}
