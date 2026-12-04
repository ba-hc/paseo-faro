/**
 * Small shared helpers for the analyzer flow bench. Flow modules are plain ESM with no npm
 * dependencies; this file is only the seed-repo plumbing, the plain arm's prompt wording and the
 * pure scoring arithmetic. Every hidden answer stays in the flow module that owns it.
 */

/** The one fixture every analyzer flow starts from. Each setup writes the real seed files, then commits them. */
export const BASE_FIXTURE = "analyzers/base";

/** The only model the bench runs. Recorded in meta; never called by a Faro analyzer arm. */
export const BENCH_MODEL = "opencode-go/deepseek-v4.1-flash";

export const slash = (path) => String(path ?? "").replace(/\\/g, "/").replace(/^\.\//, "");

/** `path:line`, with one spelling of the slash. */
export const at = (path, line) => `${slash(path)}:${line}`;

const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** Write every `[path, text]` pair; a null text removes the file. */
export async function writeFiles(ctx, cwd, files) {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      await ctx.sh(`git rm -q -f --ignore-unmatch -- ${quote(path)}`, { cwd });
      continue;
    }
    const cut = path.lastIndexOf("/");
    if (cut > 0) await ctx.sh(`mkdir -p ${quote(path.slice(0, cut))}`, { cwd });
    await ctx.writeFile(cwd, path, text);
  }
}

/** The fixture copy, with the branch it starts on named `main` (the ref the analyzers use as the fork point). */
export async function initRepo(ctx, item) {
  const cwd = await ctx.workdir(item.id, BASE_FIXTURE);
  await ctx.sh("git branch -M main", { cwd });
  return cwd;
}

/** Stage everything and commit it. A date is fixed when a flow needs a history the clock can read. */
export async function commitAll(ctx, cwd, message, date = null) {
  await ctx.sh("git add -A", { cwd });
  const env = date ? `GIT_AUTHOR_DATE=${quote(date)} GIT_COMMITTER_DATE=${quote(date)} ` : "";
  await ctx.sh(`${env}git -c user.name=bench -c user.email=bench@example.com commit -q -m ${quote(message)}`, { cwd });
}

/**
 * The ordinary seed: base files are committed on main, a feature branch is made, and the working
 * tree change is left uncommitted (the shape every Changes-tab analyzer reads).
 */
export async function setupRepo(ctx, item, { base, change }) {
  const cwd = await initRepo(ctx, item);
  await writeFiles(ctx, cwd, base);
  await commitAll(ctx, cwd, "base");
  await ctx.sh("git checkout -q -b feature", { cwd });
  await writeFiles(ctx, cwd, change);
  return cwd;
}

/** The question a plain arm gets: the same job, the same answer format, no ground truth. */
export function plainPrompt(task, shape) {
  return [
    task,
    "",
    "You are in a git repository. Read its files and history and run commands if that helps. Do not change any file.",
    "Answer with one JSON object and nothing else: no prose, no code fences.",
    `Shape: ${shape}`,
  ].join("\n");
}

function balancedEnd(text, start) {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

/** The first JSON object or array in an answer, fences and prose around it allowed. Null when none parses. */
export function jsonOf(text) {
  if (typeof text !== "string") return null;
  const clean = text.replace(/```(?:json)?/gi, "").trim();
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch !== "{" && ch !== "[") continue;
    const end = balancedEnd(clean, i);
    if (end < 0) continue;
    try {
      return JSON.parse(clean.slice(i, end + 1));
    } catch {
      // Try the next opening bracket.
    }
  }
  return null;
}

/** A string list from an answer, whatever key a model chose to put it under. */
export function strings(value) {
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string").map((v) => v.trim()).filter(Boolean);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

const unique = (list) => [...new Set(list.filter((v) => typeof v === "string" && v.trim()))];

/** The F1 of two sets of units. An empty truth is perfect only for an empty answer. */
export function f1(truth, pred) {
  const want = unique(truth);
  const got = unique(pred);
  if (!want.length) return got.length ? 0 : 1;
  if (!got.length) return 0;
  const hit = got.filter((unit) => want.includes(unit)).length;
  return (2 * hit) / (want.length + got.length);
}

/** Every flow's score: F1 against the units the fixture's ground truth names. */
export function scoreOf(truth, pred, label) {
  const want = unique(truth);
  const got = unique(pred);
  const score = Math.round(f1(want, got) * 1000) / 1000;
  const hit = got.filter((unit) => want.includes(unit)).length;
  return {
    score,
    max: 1,
    details: `${label}: F1 ${score} (${hit}/${want.length} expected, ${got.length} answered)`,
  };
}

/** A Faro arm result: the RPCs are local, so no model tokens were spent. */
export const faroMeta = (rpc) => ({ arm: "faro", usedModel: false, model: null, modelTokens: 0, rpc });

/** A plain arm result: one model answered, with no subagents. */
export const plainMeta = () => ({ arm: "plain", usedModel: true, model: BENCH_MODEL, modelTokens: null, rpc: null });
