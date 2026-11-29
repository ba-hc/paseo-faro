import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const cache = new Map<string, string>();
let pluginDir: { path: string | null; at: number } | null = null;
/** A failed lookup is retried after this long, so a config written later is still found. */
const RETRY_MS = 60_000;
const KEY = /^[a-z0-9-]{1,40}$/i;

/** The plugin's own folder, from the daemon config (the server bundle runs elsewhere). */
async function findPluginDir(): Promise<string | null> {
  if (pluginDir && (pluginDir.path || Date.now() - pluginDir.at < RETRY_MS)) return pluginDir.path;
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  let path: string | null = null;
  try {
    const config = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
      plugins?: Record<string, { path?: string }>;
    };
    path = config.plugins?.faro?.path ?? null;
  } catch {
    path = null;
  }
  pluginDir = { path, at: Date.now() };
  return path;
}

/** A theme painting from assets/wallpapers, as a data URL. Null when it is missing. */
export async function readSceneryImage(key: string): Promise<string | null> {
  // The key becomes a file name: letters, digits and dashes only, never a path.
  if (!KEY.test(key)) return null;
  const hit = cache.get(key);
  if (hit) return hit;
  const dir = await findPluginDir();
  if (!dir) return null;
  try {
    const data = await readFile(join(dir, "assets", "wallpapers", `${key}.jpg`));
    const url = `data:image/jpeg;base64,${data.toString("base64")}`;
    cache.set(key, url);
    return url;
  } catch {
    return null;
  }
}
