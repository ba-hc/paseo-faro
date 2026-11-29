/**
 * The command that says "done" in a project, read from its own files with no model call.
 *
 * Faro's discipline asks agents to fix the check before editing. Naming the project's own command
 * up front saves the agent a search and keeps every agent in a workspace on the same bar.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { cleanOutput } from "../shared/clean";
import { CONFIG_FILE, projectConfig } from "./project";

export type Check = { command: string; source: string };

const CACHE_MS = 2 * 60 * 1000;
/** `stamp`: the size and mtime of every file detection reads, so an edit to one is seen at once. */
const cache = new Map<string, { at: number; stamp: string; value: Check | null }>();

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
  ...MONOREPO_FILES,
];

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
  return parts.join("|");
}

/** Forget the cached check of `cwd` (or of every folder), so the next read detects it again. */
export function invalidateCheck(cwd?: string): void {
  if (cwd) cache.delete(cwd);
  else cache.clear();
}
const TARGET_ORDER = ["verify", "check", "test"];

async function text(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 512 * 1024) return null;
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

function runScript(manager: string, script: string): string {
  if (script === "test") return manager === "bun" ? "bun run test" : `${manager} test`;
  return manager === "yarn" ? `yarn ${script}` : `${manager} run ${script}`;
}

async function fromFile(cwd: string): Promise<Check | null> {
  const raw = await text(join(cwd, ".faro", "check"));
  const line = raw
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  return line ? { command: line, source: ".faro/check" } : null;
}

async function fromConfig(cwd: string): Promise<Check | null> {
  const config = await projectConfig(cwd);
  return config?.check ? { command: config.check, source: CONFIG_FILE } : null;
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
  const name = (mono ? MONOREPO_ORDER : SCRIPT_ORDER).find((s) => typeof scripts[s] === "string" && !placeholder(scripts[s] as string));
  if (!name) return null;
  const fast = mono && !["verify", "check", "validate"].includes(name);
  return {
    command: runScript(await packageManager(cwd, pkg.packageManager), name),
    source: `package.json → ${name}${fast ? " (monorepo: fast check)" : ""}`,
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
  const pyproject = await text(join(cwd, "pyproject.toml"));
  const pytestConfig = (await exists(join(cwd, "pytest.ini"))) || /\[tool\.pytest/.test(pyproject ?? "") || /\bpytest\b/.test(pyproject ?? "");
  let testsDir = false;
  try {
    testsDir = (await readdir(cwd)).some((n) => n === "tests" || n === "test");
  } catch {
    // Unreadable folder: no tests dir.
  }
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
  const hit = cache.get(cwd);
  const stamp = hit && now - hit.at < CACHE_MS ? await stampOf(cwd) : null;
  if (hit && stamp !== null && stamp === hit.stamp) return hit.value;
  let value: Check | null = null;
  const fresh = stamp ?? (await stampOf(cwd));
  try {
    if ((await stat(cwd)).isDirectory()) {
      value = (await fromConfig(cwd)) ?? (await fromFile(cwd)) ?? (await fromPackage(cwd)) ?? (await fromTargets(cwd)) ?? (await fromLanguage(cwd));
    }
  } catch {
    value = null;
  }
  cache.set(cwd, { at: now, stamp: fresh, value });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return value;
}

/** The check to run before a PR: `fullCheck` in .faro/config.json, else none beyond the usual one. */
export async function fullCheckCommand(cwd: string): Promise<string | null> {
  return (await projectConfig(cwd))?.fullCheck ?? null;
}

/** The system prompt section that names the check (and the full one before a PR, when set). */
export function checkNote(check: Check, full: string | null = null): string {
  return [
    "## Project check",
    `\`${check.command}\` (from ${check.source}). Run it before calling anything done and quote the result, unless the task asks for another check. If it fails for reasons unrelated to your change, say so.`,
    ...(full && full !== check.command ? [`Before a PR, also run the full check: \`${full}\`.`] : []),
  ].join("\n");
}

export type CheckRun = { command: string | null; ok: boolean; code: number | null; output: string; ms: number; timedOut: boolean };

const RUN_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL = 6000;
/** Output kept while it runs; only the tail is returned. */
const KEEP = 256 * 1024;
const running = new Map<string, Promise<CheckRun>>();
/** The latest finished run per folder, for "Attach last check failure" and Insights. */
const lastRuns = new Map<string, CheckRun & { at: string }>();

export function lastCheckRun(cwd: string): (CheckRun & { at: string }) | null {
  return lastRuns.get(cwd) ?? null;
}

/** Stops a check and everything it started: taskkill /T on Windows, the process group elsewhere. */
function killTree(pid: number | undefined, win: boolean): void {
  if (!pid) return;
  if (win) {
    void import("node:child_process")
      .then(({ spawn }) => spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined))
      .catch(() => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Runs the project's check right here, without a model: the user pressed "Run check". The command
 * is detected again on the daemon, never taken from the client, and one run per folder at a time.
 */
export function runCheck(cwd: string): Promise<CheckRun> {
  const inFlight = running.get(cwd);
  if (inFlight) return inFlight;
  const job = (async (): Promise<CheckRun> => {
    cache.delete(cwd);
    const check = await checkCommand(cwd);
    if (!check) return { command: null, ok: false, code: null, output: "No check found. Add one line with the command to .faro/check.", ms: 0, timedOut: false };
    const started = Date.now();
    const { spawn } = await import("node:child_process");
    const win = process.platform === "win32";
    return await new Promise<CheckRun>((done) => {
      // Its own process group off Windows, so a timeout can stop the whole tree, not just the shell.
      const child = spawn(check.command, {
        cwd,
        shell: true,
        detached: !win,
        windowsHide: true,
        env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      });
      let raw = "";
      const add = (chunk: Buffer) => {
        raw += chunk.toString("utf8");
        if (raw.length > KEEP) raw = raw.slice(-KEEP);
      };
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      let settled = false;
      let grace: ReturnType<typeof setTimeout> | null = null;
      const finish = (code: number | null, timedOut: boolean, failure?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (grace) clearTimeout(grace);
        // A process the check left running may still hold the pipes; stop reading them.
        child.stdout?.destroy();
        child.stderr?.destroy();
        const clean = cleanOutput(raw);
        const output = clean.length > OUTPUT_TAIL ? `…\n${clean.slice(-OUTPUT_TAIL)}` : clean;
        const ok = code === 0 && !timedOut && !failure;
        done({ command: check.command, ok, code, output: output.trim() || failure || (ok ? "(no output)" : `Exited with code ${code ?? "?"}`), ms: Date.now() - started, timedOut });
      };
      const timer = setTimeout(() => {
        killTree(child.pid, win);
        finish(null, true);
      }, RUN_TIMEOUT_MS);
      child.on("error", (error) => finish(null, false, error.message));
      // "close" waits for the pipes; a grandchild holding them would stall it, so "exit" settles too.
      child.on("exit", (code) => {
        grace = setTimeout(() => finish(code, false), 500);
      });
      child.on("close", (code) => finish(code, false));
    });
  })()
    .then((result) => {
      if (result.command) {
        lastRuns.set(cwd, { ...result, at: new Date().toISOString() });
        if (lastRuns.size > 100) lastRuns.delete(lastRuns.keys().next().value as string);
      }
      return result;
    })
    .finally(() => running.delete(cwd));
  running.set(cwd, job);
  return job;
}
