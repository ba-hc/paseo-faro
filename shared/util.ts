/**
 * Small pure helpers that several modules had their own copy of. No imports, so any module (client,
 * server or shared) can use them without adding an import cycle.
 */

/** Backslashes to forward slashes; nothing else about the path changes. */
export const toSlash = (path: string): string => path.replace(/\\/g, "/");

/** Every run of whitespace to one space, trimmed. */
export const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The text with every regular-expression metacharacter escaped. */
export const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Accents off: "acción" → "accion". */
export const stripAccents = (text: string): string => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** "1 file", "3 files"; `many` for an irregular plural. */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** A plain object (not null, not an array). */
export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Lenient readers for parsed JSON: the value when it has the type, else an empty one. */
export const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
export const asString = (value: unknown): string => (typeof value === "string" ? value : "");
export const asNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** A command word's program name: no folder, no Windows extension, lower case ("C:\\x\\Git.EXE" → "git"). */
export const programName = (word: string): string => (word.split(/[\\/]/).pop() ?? word).replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();

/** An agent status that means it is still working. */
export const isAgentBusy = (status: unknown): boolean => status === "running" || status === "initializing";

/** One key for an unordered pair: the same whichever way round the two come. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The package manager a project uses: what package.json declares, else the lockfile, else npm. */
export function packageManagerOf(pkg: Record<string, unknown>, lockfiles: readonly string[]): string {
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0]?.trim() : "";
  if (declared && ["pnpm", "yarn", "bun", "npm"].includes(declared)) return declared;
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun";
  return "npm";
}

/** Forward-slash path parts, for repo-relative paths: the folder ("" at the top), the last name, and a join. */
export const posixDir = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};
export const posixBase = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const posixJoin = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
