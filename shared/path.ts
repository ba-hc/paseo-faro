/**
 * A folder path as a key: forward slashes, no trailing slash, and lower case on Windows, where
 * `C:\Work\App\` and `c:/work/app` are the same folder.
 */
export function normPath(path: string): string {
  const slashed = path.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}
