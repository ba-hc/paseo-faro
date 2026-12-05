/**
 * The repo's own `.faro` files from the Review panel: what the trust card would trust, shown
 * before you tap Trust, and "Configure repo", which writes a starting `.faro/config.json` with the
 * check Faro already found and trusts it in the same step. Nothing here overwrites a file.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { addToConfig, type ProposedCheck } from "../shared/house";
import { writeFileAtomic } from "./atomic";
import { recordFor } from "./bootstrap";
import { checkCommand, invalidateCheck } from "./check";
import { CONFIG_FILE, readProjectConfig } from "./project";
import { COMMAND_FILE_MAX_BYTES, hashCommandFiles, safeCommand, trustIfUnchanged, trustState, trustedHash } from "./trust";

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
  const state = await trustState(cwd);
  const big = state.oversized;
  if (big.length) throw new Error(`${big.join(" and ")} ${big.length > 1 ? "are" : "is"} over 64 KB; Faro won't trust ${big.length > 1 ? "them" : "it"}. Shorten it first.`);
  // Only files in this folder are being kept trusted beside the new config: a worktree that uses
  // its main checkout's files has none of its own. The trust state already covers a copy of the
  // main checkout's files when they are byte for byte the ones trusted there.
  const before = state.home === cwd ? state.files : [];
  if (before.length && !state.trusted) {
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

// ── A rule you accepted, written into the config (Faro 1.17 D, house checks) ───────────────────

export type RuleTarget = { ok: true; existing: Buffer | null; before: Array<{ name: string; body: Buffer }> } | { ok: false; why: string };

/**
 * Whether `.faro/config.json` in this folder can take a new rule now, and what it holds. It can when the file isn't
 * there yet (and no `.faro/check` waits for your trust), or is there and still exactly what you trusted. A file that
 * is untrusted, or changed since you trusted it, is refused: writing to it would trust what you haven't read. A
 * worktree that uses its main checkout's files is refused too: a file of its own would hide them.
 */
export async function ruleTarget(cwd: string): Promise<RuleTarget> {
  if (!isAbsolute(cwd)) return { ok: false, why: "The folder must be an absolute path." };
  if (!(await stat(cwd).then((s) => s.isDirectory(), () => false))) return { ok: false, why: "That folder doesn't exist." };
  const state = await trustState(cwd);
  if (state.oversized.length) return { ok: false, why: "A .faro file is over 64 KB; Faro won't trust it. Shorten it first." };
  if (state.files.length && state.home !== cwd) return { ok: false, why: "This folder uses the .faro files of its main checkout. Add the rule there." };
  const existing = state.files.find((f) => f.name === CONFIG_FILE)?.body ?? null;
  if (!state.trusted) {
    if (!existing) return { ok: false, why: "This repo has a .faro/check you haven't trusted. Inspect and trust it first." };
    const was = await trustedHash(cwd);
    return { ok: false, why: was && was !== state.hash ? "The .faro files in this repo changed since you trusted them. Review them in the Review panel and trust them again first." : "The .faro files in this repo aren't trusted yet. Trust them in the Review panel first." };
  }
  return { ok: true, existing, before: state.files };
}

/**
 * Adds a rule (and a check) to `.faro/config.json` and trusts the file again in the same step, the way "Configure repo"
 * does: the rest of the file stays as it was, two-space indented, and the trust covers exactly the bytes written, so an
 * edit in between leaves it untrusted. Never written over a file that isn't valid JSON or that changed since it was read.
 */
export async function addRuleToConfig(cwd: string, add: { rule: string; check: ProposedCheck | null }): Promise<{ ok: boolean; message: string; trusted: boolean; rule: boolean; check: boolean }> {
  const no = (message: string) => ({ ok: false, message, trusted: false, rule: false, check: false });
  const target = await ruleTarget(cwd);
  if (!target.ok) return no(target.why);
  const edit = addToConfig(target.existing ? target.existing.toString("utf8") : null, add);
  if (!edit.ok) return no(edit.why);
  if (!edit.rule && !edit.check) return { ok: true, message: "That is already in .faro/config.json.", trusted: true, rule: false, check: false };
  const body = Buffer.from(edit.text, "utf8");
  if (body.length > COMMAND_FILE_MAX_BYTES) return no("The file would be over 64 KB; Faro won't trust it.");
  const path = join(cwd, CONFIG_FILE);
  if (target.existing) {
    // The edit was made from these bytes; if the file is something else now, it is left alone.
    const now = await readFile(path).catch(() => null);
    if (!now || !now.equals(target.existing)) return no("The file changed while Faro was working. Look at it and try again.");
    await writeFileAtomic(path, edit.text);
  } else {
    await mkdir(join(cwd, ".faro"), { recursive: true });
    try {
      // "wx": fails if the file appeared since the check above, so it is never replaced.
      await writeFile(path, body, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return no("The file changed while Faro was working. Look at it and try again.");
      throw error;
    }
  }
  const expected = [...target.before.filter((f) => f.name !== CONFIG_FILE), { name: CONFIG_FILE, body }];
  const trusted = await trustIfUnchanged(cwd, hashCommandFiles(expected));
  invalidateCheck(cwd);
  return {
    ok: true,
    message: trusted ? "Added to .faro/config.json and trusted it." : "Added to .faro/config.json, but Faro couldn't trust the file because it changed again. Review it in the Review panel.",
    trusted: !!trusted,
    rule: edit.rule,
    check: edit.check,
  };
}
