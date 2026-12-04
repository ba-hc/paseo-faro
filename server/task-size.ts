/**
 * How much spec a request carries, to tell a small task from a big one before any model runs.
 *
 * The 1.23 DeepSeek bench (14 katas, Faro vs one plain agent) found the checks track pays for itself
 * on big specs (-15% time, +6% cost) but not on small ones (+17% time, x2.2 cost): every small loss was
 * a spec of at most 1.5 KB, every win 1.9 KB or more. A request that names spec files in its folder
 * ("the task in TASK.md") is measured by those files; one that names none is its own spec.
 */

import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

/** At or under this many bytes of spec, a parallel checks writer costs more than it saves. */
export const SMALL_SPEC_BYTES = 1700;

const SPEC_FILE = /(?:^|[\s`'"(\[])((?:[\w.-]+\/)*[\w.-]+\.(?:md|markdown|txt|rst))(?=$|[\s`'")\],.:;!?])/gi;
const MAX_NAMED = 8;

/** The paths inside `cwd` the request names as spec files, before any is looked at; never a path outside it. */
function candidates(request: string, cwd: string): string[] {
  const out: string[] = [];
  for (const m of request.matchAll(SPEC_FILE)) {
    const name = m[1]!;
    if (isAbsolute(name)) continue;
    const full = resolve(cwd, name);
    const rel = relative(cwd, full);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    if (!out.includes(full)) out.push(full);
  }
  return out;
}

type SpecFile = { path: string; size: number };

/** Each named file that exists, with its size from the same `stat` (one per file, not two). */
function specFiles(request: string, cwd: string): SpecFile[] {
  const found: SpecFile[] = [];
  for (const full of candidates(request, cwd)) {
    try {
      const info = statSync(full);
      if (!info.isFile()) continue;
      found.push({ path: full, size: info.size });
    } catch {
      continue;
    }
    if (found.length >= MAX_NAMED) break;
  }
  return found;
}

/** `specFiles` without blocking the daemon: the stats run at once, the order stays the request's. */
async function specFilesAsync(request: string, cwd: string): Promise<SpecFile[]> {
  const found: SpecFile[] = [];
  const all = candidates(request, cwd);
  const infos = await Promise.all(all.map((full) => stat(full).catch(() => null)));
  for (let i = 0; i < all.length && found.length < MAX_NAMED; i++) {
    const info = infos[i];
    if (info?.isFile()) found.push({ path: all[i]!, size: info.size });
  }
  return found;
}

/** Spec files the request names, as paths inside `cwd` that exist; never a path outside it. */
export function namedSpecFiles(request: string, cwd: string): string[] {
  return specFiles(request, cwd).map((f) => f.path);
}

const bytesOf = (request: string, files: readonly SpecFile[]): number =>
  files.length === 0 ? Buffer.byteLength(request.trim(), "utf8") : files.reduce((n, f) => n + f.size, 0);

/** Bytes of spec behind a request: the files it names in `cwd`, or the request itself when it names none. */
export function specBytes(request: string, cwd: string | null | undefined): number {
  return bytesOf(request, cwd ? specFiles(request, cwd) : []);
}

/** True when the spec is small enough that the lead should work alone, without a checks track. */
export function smallSpec(request: string, cwd: string | null | undefined): boolean {
  return specBytes(request, cwd) <= SMALL_SPEC_BYTES;
}

/** `smallSpec` for hooks: the same answer without a synchronous `stat` on the daemon's thread. */
export async function smallSpecAsync(request: string, cwd: string | null | undefined): Promise<boolean> {
  return bytesOf(request, cwd ? await specFilesAsync(request, cwd) : []) <= SMALL_SPEC_BYTES;
}
