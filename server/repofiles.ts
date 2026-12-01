/**
 * The repo's own `.faro` files from the Overview panel: what the trust card would trust, shown
 * before you tap Trust, and "Configure repo", which writes a starting `.faro/config.json` with the
 * check Faro already found and trusts it in the same step. Nothing here overwrites a file.
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { recordFor } from "./bootstrap";
import { checkCommand, invalidateCheck } from "./check";
import { CONFIG_FILE, readProjectConfig } from "./project";
import { hashCommandFiles, oversizedCommandFiles, readCommandFiles, safeCommand, trustIfUnchanged, trustState, trustedHash } from "./trust";

/** Per file, so a long rules list still shows; the card is for reading, not for diffing. */
/** The trust card shows every byte the trust hash covers, so nothing trusted goes unseen. */
const PREVIEW_MAX = 64 * 1024;

export type RepoFile = { path: string; text: string; cut: boolean };

const exists = (path: string) => stat(path).then(() => true, () => false);

/**
 * Exactly the files the trust hash covers, as text: the ones the trust card counts, read once, so
 * a worktree with no .faro files of its own shows its main checkout's. `hasConfig` is true when
 * the folder has a config, or is a worktree whose source repo has one (worktrees use the source's).
 */
export async function trustPreview(cwd: string): Promise<{ files: RepoFile[]; hash: string | null; trusted: boolean; hasConfig: boolean; check: string | null }> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  const state = await trustState(cwd);
  const files = state.files.map(({ name, body }) => {
    const text = body.toString("utf8");
    return text.length > PREVIEW_MAX ? { path: name, text: text.slice(0, PREVIEW_MAX), cut: true } : { path: name, text, cut: false };
  });
  const source = recordFor(cwd)?.source;
  const hasConfig =
    state.files.some((f) => f.name === CONFIG_FILE) || (await exists(join(cwd, CONFIG_FILE))) || (!!source && !!(await readProjectConfig(source).catch(() => null)));
  const check = hasConfig ? null : safeCommand((await checkCommand(cwd).catch(() => null))?.command);
  return { files, hash: state.hash, trusted: state.trusted, hasConfig, check };
}

/** The starting config: the detected check and the schema's list fields, empty. Exported for tests. */
export function configTemplate(check: string | null): string {
  return `${JSON.stringify({ check, fullCheck: null, rules: [], snippets: [] }, null, 2)}\n`;
}

/**
 * Writes `.faro/config.json` and trusts it. Refuses when the file exists (never overwrites) and
 * when the repo has a `.faro/check` you haven't trusted, since trusting the config would trust
 * that file too. Trust covers only the contents written here: an edit in between leaves it untrusted.
 */
export async function configureRepo(cwd: string): Promise<{ path: string; check: string | null; trusted: string[] }> {
  if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
  if (!(await stat(cwd).then((s) => s.isDirectory(), () => false))) throw new Error("That folder doesn't exist.");
  const path = join(cwd, CONFIG_FILE);
  if (await exists(path)) throw new Error(`${CONFIG_FILE} already exists; Faro won't overwrite it.`);
  // One read decides both: what is already trusted is exactly what gets trusted again with the config.
  // A command file over 64 KB can't be trusted: refuse before writing, not after.
  const big = await oversizedCommandFiles(cwd);
  if (big.length) throw new Error(`${big.join(" and ")} ${big.length > 1 ? "are" : "is"} over 64 KB; Faro won't trust ${big.length > 1 ? "them" : "it"}. Shorten it first.`);
  const before = await readCommandFiles(cwd);
  if (before.length && (await trustedHash(cwd)) !== hashCommandFiles(before)) {
    throw new Error("This repo has a .faro/check you haven't trusted. Inspect and trust it first.");
  }
  const check = safeCommand((await checkCommand(cwd).catch(() => null))?.command);
  const body = configTemplate(check);
  await mkdir(join(cwd, ".faro"), { recursive: true });
  try {
    // "wx": fails if the file appeared since the check above, so it is never replaced.
    await writeFile(path, body, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${CONFIG_FILE} already exists; Faro won't overwrite it.`);
    throw error;
  }
  const expected = [...before.filter((f) => f.name !== CONFIG_FILE), { name: CONFIG_FILE, body: Buffer.from(body, "utf8") }];
  const trusted = (await trustIfUnchanged(cwd, hashCommandFiles(expected))) ?? [];
  invalidateCheck(cwd);
  return { path: CONFIG_FILE, check, trusted };
}
