/**
 * The command that says "done" in a project, read from its own files with no model call.
 *
 * Faro's discipline asks agents to fix the check before editing. Naming the project's own command
 * up front saves the agent a search and keeps every agent in a workspace on the same bar.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { normPath } from "../shared/path";
import { vacuousRun } from "../shared/vacuous";
import { git } from "./git";
import { runShell } from "./shell";
import { CONFIG_FILE, parseProjectConfig, projectConfig, type ProjectConfig } from "./project";
import { allowedCheck, safeCommand, trustGeneration, trustState, type TrustState } from "./trust";

/**
 * `detected`: Faro found it in the repo's own build files (package.json, a Makefile, Cargo.toml…)
 * rather than in .faro files you trusted. Agents are told about it either way; Faro runs it on its
 * own only once you allowed it (`runnableCheck`).
 */
export type Check = { command: string; source: string; detected?: boolean };

const CACHE_MS = 2 * 60 * 1000;
/**
 * 1.24: an answer this young is checked against the trust generation and the three files people
 * and agents actually edit to change the check (`HOT`), not the ~30 `stat` calls of `stampOf`. A
 * turn calls `invalidateCheck` when it ends, so the rarer files can wait five seconds.
 */
const TRUST_MS = 5_000;
/** `stamp`: the size and mtime of every file detection reads, so an edit to one is seen at once. */
const cache = new Map<string, { at: number; stamp: string; hot: string; value: Check | null }>();
/** Whether a folder tracks test files (`hasTestFiles`), for a minute: gates call `runCheck` often. */
const TEST_FILES_MS = 60_000;
const testFiles = new Map<string, { at: number; has: boolean }>();

/** Scripts in the order that best means "the whole check". */
const SCRIPT_ORDER = ["verify", "check", "validate", "ci", "test", "typecheck"];
/**
 * In a monorepo `test` runs every package and can take minutes; a per-turn check should be the
 * fast one. `verify` and `check` still win when the repo names them.
 */
const MONOREPO_ORDER = ["verify", "check", "validate", "typecheck", "lint", "ci", "test"];
const MONOREPO_FILES = ["turbo.json", "nx.json", "pnpm-workspace.yaml", "lerna.json", "rush.json"];

/** Every file whose change can change the detected check. */
const WATCHED = [
  ".faro/check",
  CONFIG_FILE,
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Makefile",
  "makefile",
  "GNUmakefile",
  "justfile",
  "Justfile",
  ".justfile",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "pytest.ini",
  "uv.lock",
  "pubspec.yaml",
  "pom.xml",
  "gradlew",
  "build.gradle",
  "build.gradle.kts",
  "composer.json",
  ...MONOREPO_FILES,
];

/** The files a quick re-read still stats: a new script, a Verify template, a config. */
const HOT = [".faro/check", CONFIG_FILE, "package.json"];

async function hotStampOf(cwd: string): Promise<string> {
  const parts = await Promise.all(
    HOT.map((f) =>
      stat(join(cwd, f)).then(
        (info) => `${info.size}:${info.mtimeMs}`,
        () => "-",
      ),
    ),
  );
  return `${trustGeneration()}|${parts.join("|")}`;
}

async function stampOf(cwd: string): Promise<string> {
  const parts = await Promise.all(
    WATCHED.map(async (f) => {
      try {
        const info = await stat(join(cwd, f));
        return `${info.size}:${info.mtimeMs}`;
      } catch {
        return "-";
      }
    }),
  );
  return `${trustGeneration()}|${parts.join("|")}`;
}

/** Forget the cached check of `cwd` (or of every folder), so the next read detects it again. */
export function invalidateCheck(cwd?: string): void {
  if (cwd) {
    cache.delete(normPath(cwd));
    testFiles.delete(normPath(cwd));
  } else {
    cache.clear();
    testFiles.clear();
  }
}
const TARGET_ORDER = ["verify", "check", "test"];

async function text(path: string, max = 512 * 1024): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** npm's placeholder and other scripts that only fail or do nothing. */
function placeholder(script: string): boolean {
  return /no test specified/i.test(script) || /^\s*(?:echo\b[^&|;]*)?\s*$/.test(script) || /^\s*exit\s+\d+\s*$/.test(script);
}

async function packageManager(cwd: string, declared: unknown): Promise<string> {
  if (typeof declared === "string") {
    const name = declared.split("@")[0]?.trim();
    if (name && ["pnpm", "yarn", "bun", "npm"].includes(name)) return name;
  }
  if (await exists(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (await exists(join(cwd, "yarn.lock"))) return "yarn";
  if ((await exists(join(cwd, "bun.lock"))) || (await exists(join(cwd, "bun.lockb")))) return "bun";
  return "npm";
}

function runScript(manager: string, script: string, args = ""): string {
  const base = script === "test" ? (manager === "bun" ? "bun run test" : `${manager} test`) : manager === "yarn" ? `yarn ${script}` : `${manager} run ${script}`;
  if (!args) return base;
  // npm needs `--` before the script's own flags; pnpm, yarn and bun pass them through.
  return manager === "npm" ? `${base} -- ${args}` : `${base} ${args}`;
}

/** A script that starts a watcher never exits: an agent running it waits until the timeout. */
export function watches(script: string): boolean {
  // An explicit "off" (`--watch=false`, `--watch false`, `--no-watch`) is not a watcher anywhere.
  const s = script.replace(/--watch(?:All)?(?:=|\s+)false\b|--no-watch\b/g, " ");
  if (/--watch(?:All)?\b/.test(s)) return true;
  return /(?:^|[\s&;|])(?:nodemon|chokidar|tsc\s+-w)\b/.test(s) || /\bwatch\b/.test(s);
}

/** Bare `vitest` watches when it thinks someone is looking; `--run` makes it run once. */
export function needsRunFlag(script: string): boolean {
  // Flags go to the end of the script, so only when vitest is its last command.
  const last = script.split(/&&|\|\||;/).pop()?.trim() ?? "";
  return /^(?:npx\s+)?vitest(?:\s|$)/.test(last) && !/^(?:npx\s+)?vitest\s+(?:run|bench|related)\b|--run\b|--watch\b/.test(last);
}

/** The first command line of a `.faro/check` body. */
function firstCommand(raw: string | null | undefined): string | null {
  return (
    raw
      ?.split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) ?? null
  );
}

const bodyOf = (state: TrustState, name: string): string | null => state.files.find((f) => f.name === name)?.body.toString("utf8") ?? null;

/** `.faro/check` from the bytes the trust decision read (never a second read of the file). */
function fromFile(state: TrustState): Check | null {
  if (!state.trusted) return null;
  const command = safeCommand(firstCommand(bodyOf(state, ".faro/check")));
  return command ? { command, source: ".faro/check" } : null;
}

async function fromConfig(cwd: string): Promise<Check | null> {
  const command = safeCommand((await projectConfig(cwd))?.check);
  return command ? { command, source: CONFIG_FILE } : null;
}

/** Every command (and the webhook) a config would run or call, one line each, for the trust card. */
export function configCommands(config: ProjectConfig | null): string[] {
  if (!config) return [];
  const out: string[] = [];
  for (const [event, command] of Object.entries(config.hooks)) if (command && event !== "webhook") out.push(`hooks.${event}: ${command}`);
  if (config.hooks.webhook) out.push(`hooks.webhook: ${config.hooks.webhook}`);
  if (config.worktree?.setup) out.push(`worktree.setup: ${config.worktree.setup}`);
  if (config.worktree?.teardown) out.push(`worktree.teardown: ${config.worktree.teardown}`);
  if (config.worktree?.copyFiles.length) out.push(`worktree.copyFiles: ${config.worktree.copyFiles.join(", ")}`);
  if (config.preview?.capture) out.push(`preview.capture: ${config.preview.capture}`);
  if (config.coverage) out.push(`coverage: ${config.coverage.command} (reads ${config.coverage.report})`);
  for (const command of config.problems) out.push(`problems: ${command}`);
  if (config.boot) out.push(`boot: ${config.boot.command}${config.boot.url ? ` (asks ${config.boot.url})` : ""}`);
  if (config.bench) out.push(`bench: ${config.bench.command} (${config.bench.rounds} rounds, ${config.bench.minChange} % is the smallest change that counts)`);
  if (config.size) out.push(`size: ${config.size.command} (reads ${config.size.dirs.join(", ") || "the folder the build writes"})`);
  return out;
}

export type PendingCommands = {
  check: string | null;
  fullCheck: string | null;
  rules: number;
  snippets: number;
  /** Hooks, worktree setup and teardown, preview capture, the webhook: everything else that runs. */
  commands: string[];
  /** Files over 64 KB, which Faro ignores until they are shorter. */
  tooBig: string[];
  /** Set when what waits is a check Faro detected (its source), not .faro files. */
  detected: string | null;
  /** The URL a UI turn would capture, when the config names a preview, so the trust card can show it. */
  preview?: { url: string; capture: string } | null;
  /** The same URL on its own, for callers that only need the address. */
  previewUrl?: string | null;
};

/**
 * What waits for your OK, shown on the repo's card so you see every command before saying yes:
 * untrusted .faro files (with each command they hold), or a check Faro detected and would run on
 * its own. Null when there is nothing waiting.
 */
export async function pendingRepoCommands(cwd: string): Promise<PendingCommands | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const state = await trustState(cwd);
  if (!state.trusted) {
    let config: ProjectConfig | null = null;
    try {
      const raw = bodyOf(state, CONFIG_FILE);
      config = raw ? parseProjectConfig(raw) : null;
    } catch {
      config = null;
    }
    return {
      check: config?.check ?? firstCommand(bodyOf(state, ".faro/check")),
      fullCheck: config?.fullCheck ?? null,
      rules: config?.rules.length ?? 0,
      snippets: config?.snippets.length ?? 0,
      commands: configCommands(config),
      tooBig: state.oversized,
      detected: null,
      ...(config?.preview ? { preview: config.preview, previewUrl: config.preview.url } : {}),
    };
  }
  // Trusted .faro files cover the repo; with none, a detected check still waits for your OK.
  if (state.files.length) return null;
  const check = await checkCommand(cwd);
  if (!check?.detected || (await allowedCheck(cwd)) === check.command) return null;
  return { check: check.command, fullCheck: null, rules: 0, snippets: 0, commands: [], tooBig: [], detected: check.source };
}

/**
 * The check Faro may run on its own here (subagent results, Auto-Run, Arena, Schedules): one from
 * .faro files you trusted, or a detected one in a repo you trusted or that you allowed by name.
 * A cloned repo's `npm test` is its own code: Faro doesn't run it unasked.
 */
export async function runnableCheck(cwd: string): Promise<Check | null> {
  const check = await checkCommand(cwd);
  if (!check?.detected) return check;
  const state = await trustState(cwd);
  if (state.files.length && state.trusted) return check;
  return (await allowedCheck(cwd)) === check.command ? check : null;
}

/**
 * Whether Faro may run this repo's own code on its own initiative (a reviewer's `npm test` repro):
 * the same rule as `runnableCheck`. A repo with no .faro files is not trusted by that alone, since
 * the command is model-written and the script behind it is the repo's.
 */
export async function mayRunRepoCode(cwd: string): Promise<boolean> {
  const state = await trustState(cwd);
  if (state.files.length && state.trusted) return true;
  return (await allowedCheck(cwd)) !== null;
}

async function isMonorepo(cwd: string, pkg: { workspaces?: unknown }): Promise<boolean> {
  if (Array.isArray(pkg.workspaces) || (pkg.workspaces && typeof pkg.workspaces === "object")) return true;
  for (const f of MONOREPO_FILES) if (await exists(join(cwd, f))) return true;
  return false;
}

async function fromPackage(cwd: string): Promise<Check | null> {
  const raw = await text(join(cwd, "package.json"));
  if (!raw) return null;
  let pkg: { scripts?: Record<string, unknown>; packageManager?: unknown; workspaces?: unknown };
  try {
    pkg = JSON.parse(raw);
  } catch {
    return null;
  }
  const scripts = pkg.scripts ?? {};
  const mono = await isMonorepo(cwd, pkg);
  const usable = (s: string) => typeof scripts[s] === "string" && !placeholder(scripts[s] as string) && !watches(scripts[s] as string);
  const name = (mono ? MONOREPO_ORDER : SCRIPT_ORDER).find(usable) ?? (usable("test:ci") ? "test:ci" : undefined);
  if (!name) return null;
  const fast = mono && !["verify", "check", "validate"].includes(name);
  const once = needsRunFlag(scripts[name] as string);
  return {
    command: runScript(await packageManager(cwd, pkg.packageManager), name, once ? "--run" : ""),
    source: `package.json → ${name}${fast ? " (monorepo: fast check)" : ""}${once ? " (vitest, run once)" : ""}`,
  };
}

async function fromTargets(cwd: string): Promise<Check | null> {
  for (const [file, tool] of [
    ["Makefile", "make"],
    ["makefile", "make"],
    ["GNUmakefile", "make"],
    ["justfile", "just"],
    ["Justfile", "just"],
    [".justfile", "just"],
  ] as const) {
    const raw = await text(join(cwd, file));
    if (!raw) continue;
    const target = TARGET_ORDER.find((t) => new RegExp(`^${t}(?:[ \\t][^=\\n]*)?:(?!=)`, "m").test(raw));
    if (target) return { command: `${tool} ${target}`, source: `${file} → ${target}` };
  }
  return null;
}

async function fromLanguage(cwd: string): Promise<Check | null> {
  if (await exists(join(cwd, "Cargo.toml"))) return { command: "cargo test", source: "Cargo.toml" };
  if (await exists(join(cwd, "go.mod"))) return { command: "go test ./...", source: "go.mod" };
  const pubspec = await text(join(cwd, "pubspec.yaml"));
  if (pubspec !== null) return /^\s*flutter\s*:/m.test(pubspec) ? { command: "flutter test", source: "pubspec.yaml" } : { command: "dart test", source: "pubspec.yaml" };
  if (await exists(join(cwd, "gradlew"))) return { command: process.platform === "win32" ? "gradlew.bat test" : "./gradlew test", source: "gradlew" };
  if (await exists(join(cwd, "pom.xml"))) return { command: "mvn -q test", source: "pom.xml" };
  if ((await exists(join(cwd, "build.gradle"))) || (await exists(join(cwd, "build.gradle.kts")))) return { command: "gradle test", source: "build.gradle" };
  const composer = await text(join(cwd, "composer.json"));
  if (composer !== null) {
    try {
      const scripts = (JSON.parse(composer) as { scripts?: Record<string, unknown> }).scripts ?? {};
      if (scripts.test) return { command: "composer test", source: "composer.json → test" };
    } catch {
      // Malformed: no check from it.
    }
  }
  let names: string[] = [];
  try {
    names = await readdir(cwd);
  } catch {
    // Unreadable folder.
  }
  if (names.some((n) => /\.(?:sln|csproj|fsproj)$/i.test(n))) return { command: "dotnet test", source: names.find((n) => /\.(?:sln|csproj|fsproj)$/i.test(n))! };
  const pyproject = await text(join(cwd, "pyproject.toml"));
  const pytestConfig = (await exists(join(cwd, "pytest.ini"))) || /\[tool\.pytest/.test(pyproject ?? "") || /\bpytest\b/.test(pyproject ?? "");
  const testsDir = names.some((n) => n === "tests" || n === "test");
  if (pyproject !== null || pytestConfig) {
    if (!pytestConfig && !testsDir) return null;
    const uv = await exists(join(cwd, "uv.lock"));
    const poetry = /\[tool\.poetry\]/.test(pyproject ?? "");
    return { command: uv ? "uv run pytest" : poetry ? "poetry run pytest" : "pytest", source: pyproject !== null ? "pyproject.toml" : "pytest.ini" };
  }
  return null;
}

/**
 * The project's check, or null when it has none Faro can name. Cached a couple of minutes per
 * folder, and dropped as soon as one of the files it reads changes (a new `verify` script, a
 * `.faro/check` written by the Verify script template).
 */
export async function checkCommand(cwd: string, now = Date.now()): Promise<Check | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  // One key per folder: `C:\Repo` and `c:\repo` are the same folder on Windows, and an edit's
  // invalidation must reach every spelling.
  const key = normPath(cwd);
  const hit = cache.get(key);
  if (hit && now >= hit.at && now - hit.at < TRUST_MS && (await hotStampOf(cwd)) === hit.hot) return hit.value;
  const stamp = hit && now - hit.at < CACHE_MS ? await stampOf(cwd) : null;
  if (hit && stamp !== null && stamp === hit.stamp) return hit.value;
  let value: Check | null = null;
  const [fresh, hot] = await Promise.all([stamp ?? stampOf(cwd), hotStampOf(cwd)]);
  try {
    if ((await stat(cwd)).isDirectory()) {
      const state = await trustState(cwd);
      // .faro files you haven't trusted mean no check at all: falling through to package.json
      // would run something other than what the trust card shows.
      if ((state.files.length || state.oversized.length) && !state.trusted) value = null;
      else {
        const found = (await fromConfig(cwd)) ?? fromFile(state);
        const detected = found ? null : ((await fromPackage(cwd)) ?? (await fromTargets(cwd)) ?? (await fromLanguage(cwd)));
        value = found ?? (detected ? { ...detected, detected: true } : null);
      }
    }
  } catch {
    value = null;
  }
  cache.set(key, { at: now, stamp: fresh, hot, value });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return value;
}

/** The check to run before a PR: `fullCheck` in .faro/config.json, else none beyond the usual one. */
export async function fullCheckCommand(cwd: string): Promise<string | null> {
  return safeCommand((await projectConfig(cwd))?.fullCheck);
}

/** The system prompt section that names the check (and the full one before a PR, when set). */
export function checkNote(check: Check, full: string | null = null): string {
  return [
    "## Project check",
    `\`${check.command}\` (from ${check.source}). Run it before calling anything done and quote the result, unless the task asks for another check. If it fails for reasons unrelated to your change, say so.`,
    "Run checks non-interactively (CI=1, no watch mode or pager).",
    ...(full && full !== check.command ? [`Before a PR, also run the full check: \`${full}\`.`] : []),
  ].join("\n");
}

/** `vacuous`: why a check that exited 0 doesn't count as green: its test runner ran no tests, in a repo that has test files. */
export type CheckRun = { command: string | null; ok: boolean; code: number | null; output: string; ms: number; timedOut: boolean; vacuous?: string };

/**
 * Files whose names say "test" (a runner may find none of them, which `vacuousRun` reads). Glob
 * pathspecs below the folder, case-insensitive as `Tests/` is common. Prose and data under `spec/` or
 * `test/` (a Markdown spec, a JSON fixture) are not tests, so a greenfield repo with only those is not
 * held to "ran no tests".
 */
const TEST_FILE_PATHSPECS = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/*_test.*",
  "**/test_*.py",
  "**/tests/**",
  "**/test/**",
  "**/__tests__/**",
  "**/spec/**",
  ...["md", "mdx", "txt", "json", "jsonc", "yml", "yaml", "toml", "snap", "html", "csv", "svg", "png", "jpg", "jpeg", "gif"].map((ext) => `:(exclude,icase,glob)**/*.${ext}`),
].map((p) => (p.startsWith(":") ? p : `:(icase,glob)${p}`));

/**
 * Whether the folder tracks any test file (`git ls-files`, so staged work counts and the repo's
 * ignore rules apply), or null when git can't say: not a repository, a failure, an enormous answer.
 * Null is never a reason to fail a check. Cached a minute; `invalidateCheck` drops it.
 */
export async function hasTestFiles(cwd: string, now = Date.now()): Promise<boolean | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const key = normPath(cwd);
  const hit = testFiles.get(key);
  if (hit && now >= hit.at && now - hit.at < TEST_FILES_MS) return hit.has;
  let has: boolean;
  try {
    has = (await git(cwd, ["ls-files", "--", ...TEST_FILE_PATHSPECS])).trim().length > 0;
  } catch {
    return null;
  }
  testFiles.set(key, { at: now, has });
  if (testFiles.size > 100) testFiles.delete(testFiles.keys().next().value as string);
  return has;
}

/**
 * A check that exited 0 but whose test runner ran no tests is not green, when the repo has tests:
 * every gate trusts `ok`, and an empty run (a misconfigured glob, a filter that matched nothing, test
 * files deleted) would pass them all. A repo with no test files yet (a swarm scaffolding a project)
 * and an answer that can't be trusted are left as they were: `raw` is null when not all of the output
 * was kept, and `hasTests` null means git couldn't say. `hasTests` is only asked when the output looks
 * vacuous, so a normal green run costs no git call. Pure apart from that call, for tests.
 */
export async function judgeVacuous(run: CheckRun, raw: string | null, hasTests: () => Promise<boolean | null>): Promise<CheckRun> {
  if (!run.ok || raw === null) return run;
  const reason = vacuousRun(raw);
  if (!reason) return run;
  const tests = await hasTests().catch((): null => null);
  if (!tests) return run;
  const note = `Faro: the check passed but ran no tests (${reason}), though this repo has test files, so it doesn't count as green.`;
  return { ...run, ok: false, vacuous: reason, output: `${note}\n${run.output}` };
}

const RUN_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL = 6000;
/** Output kept while it runs; only the tail is returned. */
const KEEP = 256 * 1024;
const running = new Map<string, Promise<CheckRun>>();
/** The latest finished run per folder, for "Attach last check failure". */
const lastRuns = new Map<string, CheckRun & { at: string }>();

export function lastCheckRun(cwd: string): (CheckRun & { at: string }) | null {
  return lastRuns.get(normPath(cwd)) ?? null;
}

/**
 * Whoever wants to know that a check ran: `start` is called as it begins (its answer, which may be
 * a promise, comes back to `done`), `done` when it ends. Faro's "flaky here" log uses it to note
 * which files each run saw. An observer that throws is ignored; it never changes the run.
 */
export type CheckObserver = { start?: (cwd: string) => unknown; done: (cwd: string, run: CheckRun, started: unknown) => void };
const observers = new Set<CheckObserver>();

export function observeChecks(observer: CheckObserver): () => void {
  observers.add(observer);
  return () => void observers.delete(observer);
}

/**
 * Runs the project's check right here, without a model. The command is detected again on the
 * daemon, never taken from the client, and one run per folder at a time. `asked`: you pressed
 * Run check or Verify with the command in view. Anything Faro starts on its own runs only a check
 * from trusted files or one you allowed; otherwise it reports no check (command null).
 */
export function runCheck(cwd: string, opts: { asked?: boolean } = {}): Promise<CheckRun> {
  const key = normPath(cwd);
  const flight = `${opts.asked ? "asked" : "auto"}\u0000${key}`;
  const inFlight = running.get(flight);
  if (inFlight) return inFlight;
  const job = (async (): Promise<CheckRun> => {
    cache.delete(key);
    const found = await checkCommand(cwd);
    const check = opts.asked ? found : await runnableCheck(cwd);
    if (found && !check) {
      return { command: null, ok: false, code: null, output: `Faro found \`${found.command}\` (${found.source}) but won't run it on its own until you allow it on the repo's card in Faro's panel.`, ms: 0, timedOut: false };
    }
    if (!check) return { command: null, ok: false, code: null, output: "No check found. Add one line with the command to .faro/check.", ms: 0, timedOut: false };
    const watching = [...observers];
    const started = watching.map((o) => {
      try {
        const answer = o.start?.(cwd);
        // An observer that answers with a promise that rejects is ignored too: `done` gets a
        // promise that resolves to undefined, never an unhandled rejection on the daemon.
        return answer && typeof (answer as PromiseLike<unknown>).then === "function" ? Promise.resolve(answer).catch(() => undefined) : answer;
      } catch {
        return undefined;
      }
    });
    // runShell: its own process tree, stopped whole on timeout, only the cleaned tail kept. The raw
    // output comes along only for `judgeVacuous`: the cleaned tail folds a runner's summary away.
    const { raw, ...run } = await runShell(cwd, check.command, { timeoutMs: RUN_TIMEOUT_MS, keep: KEEP, tail: OUTPUT_TAIL, withRaw: true });
    // Over KEEP bytes the start was cut off: a package's summary may be missing, so no verdict.
    const result = await judgeVacuous({ ...run, command: check.command }, raw !== undefined && raw.length < KEEP ? raw : null, () => hasTestFiles(cwd));
    watching.forEach((o, i) => {
      try {
        o.done(cwd, result, started[i]);
      } catch {
        // An observer never changes what a run says.
      }
    });
    return result;
  })()
    .then((result) => {
      if (result.command) {
        lastRuns.set(key, { ...result, at: new Date().toISOString() });
        if (lastRuns.size > 100) lastRuns.delete(lastRuns.keys().next().value as string);
      }
      return result;
    })
    .finally(() => running.delete(flight));
  running.set(flight, job);
  return job;
}
