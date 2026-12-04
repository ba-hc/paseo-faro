/**
 * MemGuard (Faro 1.24): a note about a file is only as good as the file it describes. A note can
 * keep the content hash of each file it names (taken by the server when it was written); when
 * it is recalled, the server hashes those files again and a note whose file changed since is
 * tagged `[stale: file changed]` and ranked below the fresh ones, or left out when only fresh
 * notes are asked for. A stale instruction read as current is how memory rots a context.
 *
 * Pure: no `node:*` here (the client bundles `shared/`). The hashes come from the server.
 */

export type MemGuardMeta = {
  /** Files the note is about, relative to the project. */
  files?: string[];
  /** The content hash of each file when the note was written (sha256 hex from the server). */
  hashes?: Record<string, string>;
  /** One fingerprint over every file's hash, for comparing notes at a glance. */
  hash?: string;
  /** When the hashes were taken (epoch ms). */
  verifiedAt?: number;
};

/** What the server found now: a hash, or null when the file is gone or unreadable. Files left out weren't checked. */
export type CurrentHashes = Readonly<Record<string, string | null | undefined>>;

export const STALE_TAG = "[stale: file changed]";
/** A stale note keeps this share of its score, and is placed after every fresh one. */
export const STALE_WEIGHT = 0.5;

const HEX = /^[a-f0-9]{8,128}$/i;
const MAX_FILES = 12;

/** Only well-formed hashes for files the note names, at most twelve; anything else is dropped. */
export function cleanHashes(hashes: unknown, files?: readonly string[]): Record<string, string> | undefined {
  if (!hashes || typeof hashes !== "object" || Array.isArray(hashes)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [file, hash] of Object.entries(hashes as Record<string, unknown>)) {
    // "__proto__" can't be stored as a key of a plain object: counting it returned {} instead of undefined.
    if (typeof hash !== "string" || !HEX.test(hash) || !file || file.length > 200 || file === "__proto__") continue;
    if (files && !files.includes(file)) continue;
    out[file] = hash.toLowerCase();
    if (++n >= MAX_FILES) break;
  }
  return n ? out : undefined;
}

/** A short stable fingerprint over `file:hash` pairs (FNV-1a, 32-bit, hex): the same files at the same content give the same one. */
export function combinedHash(hashes: Readonly<Record<string, string>>): string {
  let h = 0x811c9dc5;
  const text = Object.keys(hashes)
    .sort()
    .map((f) => `${f}:${hashes[f]}`)
    .join("\n");
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The files of a note whose content differs from what it was when the note was written (a removed file counts). */
export function changedFiles(entry: MemGuardMeta, current: CurrentHashes): string[] {
  const kept = entry.hashes;
  if (!kept) return [];
  const out: string[] = [];
  for (const [file, hash] of Object.entries(kept)) {
    if (!Object.prototype.hasOwnProperty.call(current, file)) continue;
    const now = current[file];
    if (now === undefined) continue;
    if (now === null || now.toLowerCase() !== hash.toLowerCase()) out.push(file);
  }
  return out;
}

/** Whether a note describes a file that has changed since. A note without hashes is never stale. */
export function isNoteStale(entry: MemGuardMeta, current: CurrentHashes): boolean {
  return changedFiles(entry, current).length > 0;
}

export type Guarded<T> = { entry: T; stale: boolean; changed: string[] };

/**
 * Every entry with whether it is stale. Fresh entries keep their order and come first; stale ones
 * follow in their own order, or are dropped with `freshOnly`. `meta` reads the note out of an
 * entry that wraps it (a search hit); by default the entry is the note.
 */
export function annotateStaleNotes<T>(
  entries: readonly T[],
  current: CurrentHashes,
  opts: { freshOnly?: boolean; meta?: (entry: T) => MemGuardMeta } = {},
): Array<Guarded<T>> {
  const metaOf = opts.meta ?? ((e: T) => e as unknown as MemGuardMeta);
  const fresh: Array<Guarded<T>> = [];
  const stale: Array<Guarded<T>> = [];
  for (const entry of entries) {
    const changed = changedFiles(metaOf(entry) ?? {}, current);
    (changed.length ? stale : fresh).push({ entry, stale: changed.length > 0, changed });
  }
  return opts.freshOnly ? fresh : [...fresh, ...stale];
}

/** Every file whose hash a set of notes holds, once each, for the server to hash again. */
export function filesToVerify(entries: ReadonlyArray<MemGuardMeta>): string[] {
  const out = new Set<string>();
  for (const e of entries) for (const f of Object.keys(e.hashes ?? {})) out.add(f);
  return [...out];
}
