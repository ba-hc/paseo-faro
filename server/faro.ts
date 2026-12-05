import { execFile, type ExecFileOptions } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PaseoApi } from "./paseo";
import type { FaroProfile, FaroValues } from "../shared/contracts";
import { fallbackProfiles, usableLanes } from "../shared/router";
import { slugify } from "../shared/slug";
import { withToolPath } from "./shell";

export { slugify };

const execFileAsync = promisify(execFile);
/**
 * `execFile` as a promise, for `git` and other tools, with Homebrew's folders on PATH on macOS
 * (`withToolPath`): Paseo Desktop opened from Finder has launchd's bare PATH.
 */
export const run = ((file: string, args?: readonly string[] | null, options?: ExecFileOptions) =>
  execFileAsync(file, args ?? [], { ...options, env: withToolPath(options?.env ?? process.env) })) as unknown as typeof execFileAsync;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Only plain folders: archiving a Paseo worktree or checkout deletes its files. */
const ARCHIVABLE_KINDS = new Set(["directory", "local_checkout"]);

export function expand(path: string, fallback: string): string {
  const value = path.trim() || fallback;
  const expanded = value.startsWith("~/") || value.startsWith("~\\") ? join(homedir(), value.slice(2)) : value;
  if (!isAbsolute(expanded)) throw new Error(`The path must be absolute: ${value}`);
  return resolve(expanded);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export const CHATS_DEFAULT = "~/Paseo/Chats";
export const PROJECTS_DEFAULT = "~/Work";

/** The folder quick chats with no project open in. */
export function chatsFolder(values: Pick<FaroValues, "chatsDir"> | null): string {
  return expand(values?.chatsDir ?? "", CHATS_DEFAULT);
}

export async function prepareFolder(values: FaroValues, kind: "chat" | "project", name: string | undefined) {
  if (kind === "chat") {
    const path = chatsFolder(values);
    const existed = await isDirectory(path);
    await mkdir(path, { recursive: true });
    return { path, created: !existed };
  }
  const slug = slugify(name ?? "");
  if (!slug) throw new Error("Name the project.");
  const path = join(expand(values.projectsDir, PROJECTS_DEFAULT), slug);
  if (await isDirectory(path)) return { path, created: false };
  await mkdir(path, { recursive: true });
  // No console window flashing up on Windows, as with every other git call.
  await run("git", ["init", "-q"], { cwd: path, windowsHide: true });
  return { path, created: true };
}

/**
 * Tags in a Paseo profile's notes that Faro reads: `[faro:hidden]` keeps a profile a router hands
 * work to out of the pickers (`[subagent]` too), `[faro:default]` makes it the one new chats start
 * with.
 */
const HIDDEN_TAG = /\[(?:faro:hidden|subagent|subagente)\]/i;
const DEFAULT_TAG = /\[faro:default\]/i;

export async function readProfiles(paseo: PaseoApi): Promise<{ profiles: FaroProfile[]; defaultId: string | null; configured: boolean }> {
  const { config } = (await paseo.config.get()) as { config?: Record<string, any> };
  const source = config?.agentProfiles ?? config?.daemon?.agentProfiles;
  const raw: any[] = Array.isArray(source) ? source : [];
  const usable = raw.filter((p) => typeof p?.id === "string" && typeof p?.provider === "string" && typeof p?.model === "string");
  const notes = (p: any) => String(p?.notes ?? "");
  const tagged = (tag: RegExp) => (usable.find((p) => tag.test(notes(p)))?.id as string | undefined) ?? null;
  const profiles: FaroProfile[] = usable
    // Profiles a router hands work to are not for starting a chat by hand.
    .filter((p) => !HIDDEN_TAG.test(notes(p)))
    .map((p) => ({
      id: p.id as string,
      name: typeof p.name === "string" ? p.name : p.id,
      provider: `${p.provider}/${p.model}`,
      thinkingOptionId: typeof p.thinkingOptionId === "string" ? p.thinkingOptionId : null,
      modeId: typeof p.modeId === "string" ? p.modeId : null,
    }));
  const configured = profiles.length > 0;
  if (!configured) {
    // Built from the models the host runs now; loaded lazily so this module stays import-light.
    const { readFleet } = await import("./fleet");
    const fleet = await readFleet(paseo).catch(() => null);
    profiles.push(...fallbackProfiles(fleet ? usableLanes(fleet.providers, {}) : []));
  }
  // Paseo has no default profile of its own: the tagged one, else the first in its list.
  const marked = tagged(DEFAULT_TAG);
  const preferred = profiles.find((p) => p.id === marked) ?? profiles[0];
  return { profiles, defaultId: preferred?.id ?? null, configured };
}

export async function sweep(paseo: PaseoApi, values: FaroValues, dryRun: boolean) {
  const cutoff = Date.now() - values.archiveAfterDays * DAY_MS;
  const archived: { id: string; name: string; idleDays: number }[] = [];
  let kept = 0;
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({
      sort: [{ key: "activity_at", direction: "asc" }],
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const ws of page.entries as any[]) {
      const last = Date.parse(ws.activityAt ?? ws.lastUserMessageAt ?? ws.createdAt ?? "");
      const eligible =
        ARCHIVABLE_KINDS.has(ws.workspaceKind) &&
        ws.status === "done" &&
        !ws.pinnedAt &&
        !ws.internal &&
        !ws.background &&
        !ws.archivingAt &&
        Number.isFinite(last) &&
        last < cutoff;
      if (!eligible) {
        kept++;
        continue;
      }
      const name = String(ws.title ?? ws.name ?? ws.id);
      const idleDays = Math.floor((Date.now() - last) / DAY_MS);
      if (!dryRun) {
        try {
          await paseo.workspaces.archive(ws.id);
        } catch (error) {
          console.error(`Faro: sweep: couldn't archive ${ws.id}:`, error);
          kept++;
          continue;
        }
      }
      archived.push({ id: ws.id, name, idleDays });
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return { archived, kept };
}
