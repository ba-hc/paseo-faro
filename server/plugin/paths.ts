/** Where Faro keeps its own files, and whether a folder is outside any project. */

import { homedir } from "node:os";
import { join } from "node:path";
import type { FaroValues } from "../../shared/contracts";
import { normPath } from "../../shared/path";
import * as faro from "../faro";

/** The daemon's home: Paseo sets it for every plugin process. Read when the plugin loads. */
export function faroHomePath(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

/** The folder quick chats open in, or a folder inside it: no project, so no project tooling. */
export function inChatsFolder(cwd: string, values: FaroValues | null): boolean {
  if (!values || !cwd) return false;
  try {
    const chats = faro.chatsFolder(values);
    const norm = normPath;
    const a = norm(cwd);
    const b = norm(chats);
    return a === b || a.startsWith(`${b}/`);
  } catch {
    return false;
  }
}
