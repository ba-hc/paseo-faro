import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const cache = new Map<string, string>();
let pluginDir: string | null | undefined;

/** The plugin's own folder, from the daemon config (the server bundle runs elsewhere). */
async function findPluginDir(): Promise<string | null> {
  if (pluginDir !== undefined) return pluginDir;
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  try {
    const config = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as {
      plugins?: Record<string, { path?: string }>;
    };
    pluginDir = config.plugins?.faro?.path ?? null;
  } catch {
    pluginDir = null;
  }
  return pluginDir;
}

/** A theme painting from assets/wallpapers, as a data URL. Null when it is missing. */
export async function readSceneryImage(key: string): Promise<string | null> {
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
