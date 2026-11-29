/**
 * Faro's own state files (trust, state, insights) written whole or not at all: to a temp file
 * beside the target, then renamed over it. A crash or a full disk mid-write leaves the old file,
 * never half of a new one, and saves to one path run one at a time, in the order they were asked.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const chains = new Map<string, Promise<void>>();
let counter = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Windows refuses a rename while something (an antivirus, an editor) holds the file for a moment. */
async function renameRetrying(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw error;
      await sleep(40 * (attempt + 1));
    }
  }
}

export function writeFileAtomic(path: string, data: string): Promise<void> {
  const previous = chains.get(path) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.${(counter++).toString(36)}.tmp`;
      try {
        await writeFile(tmp, data, "utf8");
        await renameRetrying(tmp, path);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    });
  chains.set(path, next);
  next
    .finally(() => {
      if (chains.get(path) === next) chains.delete(path);
    })
    .catch(() => undefined);
  return next;
}
