/**
 * The command that says "done" in a project, read from its own files with no model call.
 *
 * Faro's discipline asks agents to fix the check before editing. Naming the project's own command
 * up front saves the agent a search and keeps every agent in a workspace on the same bar.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export type Check = { command: string; source: string };

const CACHE_MS = 2 * 60 * 1000;
const cache = new Map<string, { at: number; value: Check | null }>();

/** Scripts in the order that best means "the whole check". */
const SCRIPT_ORDER = ["verify", "check", "validate", "ci", "test", "typecheck"];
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

async function fromPackage(cwd: string): Promise<Check | null> {
  const raw = await text(join(cwd, "package.json"));
  if (!raw) return null;
  let pkg: { scripts?: Record<string, unknown>; packageManager?: unknown };
  try {
    pkg = JSON.parse(raw);
  } catch {
    return null;
  }
  const scripts = pkg.scripts ?? {};
  const name = SCRIPT_ORDER.find((s) => typeof scripts[s] === "string" && !placeholder(scripts[s] as string));
  if (!name) return null;
  return { command: runScript(await packageManager(cwd, pkg.packageManager), name), source: `package.json → ${name}` };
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

/** The project's check, or null when it has none Faro can name. Cached a couple of minutes per folder. */
export async function checkCommand(cwd: string, now = Date.now()): Promise<Check | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const hit = cache.get(cwd);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  let value: Check | null = null;
  try {
    if ((await stat(cwd)).isDirectory()) {
      value = (await fromFile(cwd)) ?? (await fromPackage(cwd)) ?? (await fromTargets(cwd)) ?? (await fromLanguage(cwd));
    }
  } catch {
    value = null;
  }
  cache.set(cwd, { at: now, value });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return value;
}

/** The system prompt section that names the check. */
export function checkNote(check: Check): string {
  return [
    "## Project check",
    `\`${check.command}\` (from ${check.source}). Run it before calling anything done and quote the result, unless the task asks for another check. If it fails for reasons unrelated to your change, say so.`,
  ].join("\n");
}

export type CheckRun = { command: string | null; ok: boolean; code: number | null; output: string; ms: number; timedOut: boolean };

const RUN_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_TAIL = 6000;
/** Output kept while it runs; only the tail is returned. */
const KEEP = 256 * 1024;
const running = new Map<string, Promise<CheckRun>>();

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
        const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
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
  })().finally(() => running.delete(cwd));
  running.set(cwd, job);
  return job;
}
