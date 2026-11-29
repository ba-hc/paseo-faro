import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PaseoApi } from "./paseo";
import type { FaroProfile, FaroValues } from "../shared/contracts";
import { fallbackProfiles, usableLanes } from "../shared/router";

export const run = promisify(execFile);
const DAY_MS = 24 * 60 * 60 * 1000;
/** Only plain folders: archiving a Paseo worktree or checkout deletes its files. */
const ARCHIVABLE_KINDS = new Set(["directory", "local_checkout"]);

function expand(path: string, fallback: string): string {
  const value = path.trim() || fallback;
  const expanded = value.startsWith("~/") || value.startsWith("~\\") ? join(homedir(), value.slice(2)) : value;
  if (!isAbsolute(expanded)) throw new Error(`The path must be absolute: ${value}`);
  return resolve(expanded);
}

export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function prepareFolder(values: FaroValues, kind: "chat" | "project", name: string | undefined) {
  if (kind === "chat") {
    const path = expand(values.chatsDir, "~/Paseo/Chats");
    const existed = await isDirectory(path);
    await mkdir(path, { recursive: true });
    return { path, created: !existed };
  }
  const slug = slugify(name ?? "");
  if (!slug) throw new Error("Name the project.");
  const path = join(expand(values.projectsDir, "~/Work"), slug);
  if (await isDirectory(path)) return { path, created: false };
  await mkdir(path, { recursive: true });
  await run("git", ["init", "-q"], { cwd: path });
  return { path, created: true };
}

export async function readProfiles(paseo: PaseoApi): Promise<{ profiles: FaroProfile[]; defaultId: string | null; configured: boolean }> {
  const { config } = (await paseo.config.get()) as { config?: Record<string, any> };
  const source = config?.agentProfiles ?? config?.daemon?.agentProfiles;
  const raw: any[] = Array.isArray(source) ? source : [];
  const profiles: FaroProfile[] = raw
    .filter((p) => typeof p?.id === "string" && typeof p?.provider === "string" && typeof p?.model === "string")
    // Profiles a router hands work to are not for starting a chat by hand.
    .filter((p) => !String(p?.notes ?? "").startsWith("[SUBAGENTE]"))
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
  const preferred = profiles.find((p) => p.id === "claude-opus-medium") ?? profiles[0];
  return { profiles, defaultId: preferred?.id ?? null, configured };
}

const CAPTAIN_PROFILES = ["claude-orquestador", "claude-capitan", "captain"];

/** The captain gets a folder of its own, so its sessions never mix with a project's. */
export async function captainHome(paseo: PaseoApi): Promise<{ path: string; profile: FaroProfile | null }> {
  const path = join(homedir(), "Paseo", "Orquestador");
  const { profiles, defaultId } = await readProfiles(paseo);
  const profile =
    profiles.find((p) => CAPTAIN_PROFILES.includes(p.id)) ?? profiles.find((p) => p.id === defaultId) ?? profiles[0] ?? null;
  if (profile) await mkdir(path, { recursive: true });
  return { path, profile };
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
          console.error(`No se pudo archivar ${ws.id}:`, error);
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

// ── Wallpaper ─────────────────────────────────────────────────────────────────────────────────

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};
const MAX_WALLPAPER_BYTES = 8 * 1024 * 1024;

async function resolveWallpaper(values: FaroValues) {
  if (!values.wallpaperPath.trim()) return null;
  const path = await realpath(expand(values.wallpaperPath, ""));
  const type = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type) throw new Error("Use a PNG, JPEG, WebP, GIF or AVIF image.");
  const info = await stat(path);
  if (info.size > MAX_WALLPAPER_BYTES) throw new Error("Image is over 8 MB.");
  return { path, type, size: info.size, mtimeMs: info.mtimeMs };
}

export async function wallpaperKey(values: FaroValues): Promise<{ key: string | null }> {
  try {
    const file = await resolveWallpaper(values);
    return { key: file ? `${file.path}:${file.size}:${file.mtimeMs}:${values.wallpaperOpacity}` : null };
  } catch {
    return { key: null };
  }
}

export async function readWallpaper(values: FaroValues) {
  const opacity = values.wallpaperOpacity;
  try {
    const file = await resolveWallpaper(values);
    if (!file) return { dataUrl: null, opacity, error: null };
    const data = await readFile(file.path);
    return { dataUrl: `data:${file.type};base64,${data.toString("base64")}`, opacity, error: null };
  } catch (error) {
    return { dataUrl: null, opacity, error: error instanceof Error ? error.message : String(error) };
  }
}
