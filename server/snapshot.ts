/**
 * A small, deterministic picture of a repo, built once on the daemon with no model call: the
 * folder tree two levels deep, git state, the project's check and the files a question names.
 *
 * Every member of a council (and a critic) used to rediscover the same things with ls, git
 * status, grep and reads, each paying for them. Handed over up front, they start on the question.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, normalize, relative } from "node:path";
import { isSecretPath, redactSecrets } from "../shared/redact";
import { checkCommand } from "./check";
import { gitSummary } from "./git";

const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "target",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  ".DS_Store",
]);
const TREE_MAX = 80;
const FILE_LINES = 60;
const FILES_MAX = 3;
const TOTAL_MAX = 9000;

async function tree(cwd: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number, indent: string) => {
    let names: Array<{ name: string; isDirectory(): boolean }>;
    try {
      names = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = names
      .filter((d) => !SKIP.has(d.name) && !(d.name.startsWith(".") && d.name !== ".faro" && d.name !== ".github"))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const d of sorted) {
      if (out.length >= TREE_MAX) return;
      out.push(`${indent}${d.name}${d.isDirectory() ? "/" : ""}`);
      if (d.isDirectory() && depth < 2) await walk(join(dir, d.name), depth + 1, `${indent}  `);
    }
  };
  await walk(cwd, 1, "");
  return out;
}

/** Relative paths a question names that exist in the repo (never outside it). */
async function mentioned(cwd: string, question: string): Promise<string[]> {
  const found: string[] = [];
  for (const m of question.matchAll(/(?:^|[\s`"'(])((?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]{1,8})(?::\d+)?(?=$|[\s`"'),:;?!.])/g)) {
    const rel = normalize(m[1]!);
    if (isAbsolute(rel) || rel.startsWith("..") || found.includes(rel)) continue;
    // .env.local and keys stay on disk: the snapshot goes to other vendors' models.
    if (isSecretPath(rel)) continue;
    const full = join(cwd, rel);
    if (relative(cwd, full).startsWith("..")) continue;
    try {
      const info = await stat(full);
      if (info.isFile() && info.size < 512 * 1024) found.push(rel);
    } catch {
      // Not a file here.
    }
    if (found.length >= FILES_MAX) break;
  }
  return found;
}

async function head(cwd: string, rel: string): Promise<string> {
  try {
    const text = await readFile(join(cwd, rel), "utf8");
    if (text.includes("\0")) return `### ${rel}\n(binary)`;
    const lines = text.split(/\r?\n/);
    const shown = redactSecrets(lines.slice(0, FILE_LINES).join("\n"));
    return `### ${rel} (${lines.length} lines${lines.length > FILE_LINES ? `, first ${FILE_LINES}` : ""})\n\`\`\`\n${shown}\n\`\`\``;
  } catch {
    return "";
  }
}

/**
 * The snapshot as Markdown, or null when `cwd` is not a project (no repo and no check), so a
 * council convened from a plain chat folder gets nothing extra.
 */
export async function repoSnapshot(cwd: string | null | undefined, question = ""): Promise<string | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  try {
    if (!(await stat(cwd)).isDirectory()) return null;
  } catch {
    return null;
  }
  const [git, check, entries, files] = await Promise.all([
    gitSummary(cwd).catch(() => null),
    checkCommand(cwd).catch(() => null),
    tree(cwd),
    mentioned(cwd, question),
  ]);
  if (!git?.isRepo && !check) return null;
  const parts: string[] = [`Folder: ${cwd}`];
  if (git?.isRepo) {
    const changed = git.files.slice(0, 15).map((f) => `${f.status} ${f.path} (+${f.additions} −${f.deletions})`);
    parts.push(
      `Branch: ${git.branch ?? "(detached)"}${git.upstream ? ` → ${git.upstream} (↑${git.ahead} ↓${git.behind})` : ""}`,
      changed.length ? `Uncommitted (${git.files.length}):\n${changed.join("\n")}${git.files.length > 15 ? "\n…" : ""}` : "Working tree clean.",
      ...(git.commits.length ? [`Recent commits:\n${git.commits.slice(0, 3).map((c) => `${c.hash} ${c.subject}`).join("\n")}`] : []),
    );
  }
  if (check) parts.push(`Check: \`${check.command}\` (from ${check.source})`);
  if (entries.length) parts.push(`Tree (2 levels${entries.length >= TREE_MAX ? ", cut" : ""}):\n\`\`\`\n${entries.join("\n")}\n\`\`\``);
  for (const rel of files) {
    const body = await head(cwd, rel);
    if (body) parts.push(body);
  }
  const text = parts.join("\n\n");
  return text.length > TOTAL_MAX ? `${text.slice(0, TOTAL_MAX)}\n…(cut)` : text;
}
