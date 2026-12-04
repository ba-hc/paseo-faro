/**
 * How much spec a request carries, to tell a small task from a big one before any model runs.
 *
 * The 1.23 DeepSeek bench (14 katas, Faro vs one plain agent) found the checks track pays for itself
 * on big specs (-15% time, +6% cost) but not on small ones (+17% time, x2.2 cost): every small loss was
 * a spec of at most 1.5 KB, every win 1.9 KB or more. A request that names spec files in its folder
 * ("the task in TASK.md") is measured by those files; one that names none is its own spec.
 */

import { statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

/** At or under this many bytes of spec, a parallel checks writer costs more than it saves. */
export const SMALL_SPEC_BYTES = 1700;

const SPEC_FILE = /(?:^|[\s`'"(\[])((?:[\w.-]+\/)*[\w.-]+\.(?:md|markdown|txt|rst))(?=$|[\s`'")\],.:;!?])/gi;
const MAX_NAMED = 8;

/** Spec files the request names, as paths inside `cwd` that exist; never a path outside it. */
export function namedSpecFiles(request: string, cwd: string): string[] {
  const found: string[] = [];
  for (const m of request.matchAll(SPEC_FILE)) {
    const name = m[1]!;
    if (isAbsolute(name)) continue;
    const full = resolve(cwd, name);
    const rel = relative(cwd, full);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    if (found.includes(full)) continue;
    try {
      if (!statSync(full).isFile()) continue;
    } catch {
      continue;
    }
    found.push(full);
    if (found.length >= MAX_NAMED) break;
  }
  return found;
}

/** Bytes of spec behind a request: the files it names in `cwd`, or the request itself when it names none. */
export function specBytes(request: string, cwd: string | null | undefined): number {
  const files = cwd ? namedSpecFiles(request, cwd) : [];
  if (files.length === 0) return Buffer.byteLength(request.trim(), "utf8");
  let total = 0;
  for (const f of files) {
    try {
      total += statSync(f).size;
    } catch {
      /* gone since it was found */
    }
  }
  return total;
}

/** True when the spec is small enough that the lead should work alone, without a checks track. */
export function smallSpec(request: string, cwd: string | null | undefined): boolean {
  return specBytes(request, cwd) <= SMALL_SPEC_BYTES;
}
